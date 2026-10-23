import { supabase } from '@/lib/supabase/client';
import type { ServiceResult } from './expenses';
import type { BookingRow, DepositStatus } from '@/types/database';
import {
  datesOverlap, guestNamesLookAlike, mergePayoutLines, recomputeAirbnbTotals,
  type ParsedBooking, type ConflictEntry, type DuplicateEntry, type ParsedPayoutLine, type ParsedResolution,
} from './etl';
import { findOrCreateListing } from './listings';
import { listPropertiesSlim } from './properties';
import { isPropertyArchived } from '@/lib/propertyStatus';
import { inferOperationalFlags, isCancelled } from '@/lib/bookingStatus';
import { todayISO } from '@/lib/dateUtils';
import { isDemoMode } from '@/lib/demoMode';
import { demoBlockWrite, demoWriteBlockedResult } from '@/lib/demoGuard';
import { DEMO_BOOKINGS, DEMO_LISTINGS, DEMO_PROPERTIES, DEMO_BOOKING_ADJUSTMENTS } from './demo/fixtures';

// ─── Public Types ────────────────────────────────────────────────────────────

export interface ImportResult {
  upserted: number;
  skipped: number;
  errors: string[];
  inserted?: number;
  updated?: number;
  /** Reservas existentes (creadas a mano) que adoptaron el código del archivo. */
  linked?: number;
  /** Pagos (booking_payments) creados a partir de los payouts de Airbnb. */
  paymentsCreated?: number;
  /** Ajustes creados a partir de «Pago de la resolución». */
  adjustmentsCreated?: number;
  /** Reservas que ya tenían un pago registrado a mano: no se tocó su payout. */
  manualPayoutKept?: number;
  /** Payouts aún en camino o sin cuenta vinculada (quedan como pendientes). */
  payoutsPending?: number;
  notes?: string[];
}

export interface ImportOptions {
  /** Últimos 4 dígitos de la cuenta en Airbnb → id de bank_accounts. */
  accountMap?: Record<string, string>;
  /** Código del archivo → id de una reserva existente que debe adoptar ese código. */
  links?: Record<string, string>;
  resolutions?: ParsedResolution[];
  today?: string;
}

/** Forma de `bookings.raw_data` para reservas importadas del historial de transacciones. */
export interface BookingRawData {
  source?: string;
  imported_at?: string;
  airbnb?: {
    lines: ParsedPayoutLine[];
    gross: number;
    service_fee: number;
    fast_pay_fee: number;
    cleaning_fee: number;
    pet_fee: number;
    taxes: number;
    /** Claves de «Pago de la resolución» ya convertidas en ajustes. */
    resolutions?: Array<{ key: string; adjustment_id: string | null }>;
  };
  [key: string]: unknown;
}

/** Prefijo de las notas de los pagos que crea el importador (para distinguirlos de los manuales). */
export const AIRBNB_PAYMENT_NOTE_PREFIX = 'Airbnb payout';

const chunk = <T,>(arr: T[], size = 150): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

const round2 = (n: number): number => Math.round(n * 100) / 100;

export interface BookingFilters {
  listingId?: string;
  /** @deprecated usar `propertyIds`. Si ambos están, gana `propertyIds`. */
  propertyId?: string;
  propertyIds?: string[];
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  channel?: string;
  /** 1-indexed page number for server-side pagination. Requires `pageSize`. */
  page?: number;
  /** Rows per page for server-side pagination. Requires `page`. */
  pageSize?: number;
}

export interface BookingKPIs {
  totalBookings: number;
  totalRevenue: number;
  totalNights: number;
  avgRevenuePerNight: number;
  avgBookingValue: number;
  completedCount: number;
  cancelledCount: number;
}

// ─── Demo / localStorage helpers ─────────────────────────────────────────────

const DEMO_KEY = 'str_demo_bookings';

const isBrowser = () => typeof window !== 'undefined';

export const getDemoBookings = (): ParsedBooking[] => {
  if (!isBrowser()) return [];
  try {
    const raw = localStorage.getItem(DEMO_KEY);
    return raw ? (JSON.parse(raw) as ParsedBooking[]) : [];
  } catch {
    return [];
  }
};

export const saveDemoBookings = (incoming: ParsedBooking[]): ImportResult => {
  const existing = getDemoBookings();
  const existingCodes = new Set(existing.map(b => b.confirmation_code));
  const newRows = incoming.filter(b => b.confirmation_code && !existingCodes.has(b.confirmation_code));
  const skipped = incoming.length - newRows.length;
  if (isBrowser()) {
    localStorage.setItem(DEMO_KEY, JSON.stringify([...newRows, ...existing]));
  }
  return { upserted: newRows.length, skipped, errors: [] };
};

export const clearDemoBookings = (): void => {
  if (isBrowser()) localStorage.removeItem(DEMO_KEY);
};

// ─── Supabase operations ──────────────────────────────────────────────────────

/**
 * Persist parsed bookings to Supabase.
 * @param bookings   Rows from the ETL parser
 * @param listingMap mapping of listing_name → property_id
 * @param options    (historial de transacciones) cuentas, vínculos con
 *                   reservas existentes y resoluciones a registrar.
 *
 * Idempotente: las líneas de payout se guardan en `raw_data.airbnb.lines` con
 * una clave estable, así que reimportar un archivo (o uno que se solapa con el
 * anterior) no duplica ingresos, pagos ni ajustes.
 */
export const upsertBookings = async (
  bookings: ParsedBooking[],
  listingMap: Record<string, string>,
  options: ImportOptions = {},
): Promise<ServiceResult<ImportResult>> => {
  if (demoBlockWrite('importar reservas')) return demoWriteBlockedResult<ImportResult>();
  const today = options.today ?? todayISO();
  const accountMap = options.accountMap ?? {};
  const errors: string[] = [];
  const notes: string[] = [];
  const skippedCodes: string[] = [];
  let linked = 0;

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { data: null, error: 'No autenticado' };

  // 1. Resolve listing_name → listing_id (create listings if needed)
  const listingIdCache: Record<string, string> = {};
  for (const [listingName, propertyId] of Object.entries(listingMap)) {
    if (!propertyId) continue;
    const result = await findOrCreateListing(propertyId, listingName);
    if (result.error) {
      errors.push(`Anuncio "${listingName}": ${result.error}`);
    } else if (result.data) {
      listingIdCache[listingName] = result.data.id;
    }
  }

  // 2. Reservas existentes que adoptan el código del archivo (posibles duplicados
  //    con otro código). Se renombran ANTES de buscar por código para que el
  //    resto del flujo las trate como "ya existentes" y conserve sus datos.
  for (const [code, bookingId] of Object.entries(options.links ?? {})) {
    const { error } = await supabase.from('bookings').update({ confirmation_code: code }).eq('id', bookingId);
    if (error) errors.push(`${code}: no se pudo vincular con la reserva existente (${error.message})`);
    else linked++;
  }

  // 3. Filas existentes por código
  type ExistingRow = Pick<BookingRow,
    'id' | 'confirmation_code' | 'raw_data' | 'total_revenue' | 'checkin_done' | 'checkout_done' |
    'net_payout' | 'payout_bank_account_id'>;
  const valid = bookings.filter(b => {
    if (!b.confirmation_code) { skippedCodes.push('(sin código)'); return false; }
    if (!listingIdCache[b.listing_name]) { skippedCodes.push(b.confirmation_code); return false; }
    return true;
  });
  const existingByCode = new Map<string, ExistingRow>();
  for (const codes of chunk([...new Set(valid.map(b => b.confirmation_code))])) {
    const { data, error } = await supabase
      .from('bookings')
      .select('id, confirmation_code, raw_data, total_revenue, checkin_done, checkout_done, net_payout, payout_bank_account_id')
      .in('confirmation_code', codes);
    if (error) return { data: null, error: error.message };
    for (const r of (data ?? []) as ExistingRow[]) existingByCode.set(r.confirmation_code, r);
  }

  // 4. Construir filas (fusionando líneas de payout con las ya guardadas)
  type BookingInsert = Omit<BookingRow, 'id' | 'created_at'>;
  interface Prepared {
    booking: ParsedBooking;
    existing: ExistingRow | undefined;
    row: BookingInsert;
    raw: BookingRawData | null;
  }
  const prepared: Prepared[] = [];

  for (const incoming of valid) {
    const existing = existingByCode.get(incoming.confirmation_code);
    const existingRaw = (existing?.raw_data ?? null) as BookingRawData | null;
    let b = incoming;
    let raw: BookingRawData | null = existingRaw;

    if (incoming.airbnb) {
      const storedLines = existingRaw?.airbnb?.lines ?? [];
      const lines = mergePayoutLines(storedLines, incoming.airbnb.lines);
      b = recomputeAirbnbTotals({ ...incoming, airbnb: { ...incoming.airbnb, lines } }, today);
      // Primera vez que esta reserva llega por el formato nuevo: si el archivo
      // sólo cubre parte de sus payouts (estadía larga), no bajamos el ingreso
      // que ya tenía (importado con el formato antiguo o a mano).
      const hasAdjustment = lines.some(l => l.kind === 'adjustment');
      if (existing && storedLines.length === 0 && !hasAdjustment && Number(existing.total_revenue) > b.revenue + 1) {
        notes.push(`${b.confirmation_code}: el archivo trae ${lines.length} payout(s) por ${b.revenue.toLocaleString('es-CO')}; se conserva el ingreso registrado (${Number(existing.total_revenue).toLocaleString('es-CO')}).`);
        b = { ...b, revenue: Number(existing.total_revenue), status: b.status === 'Cancelada' ? 'Completada' : b.status };
      }
      raw = {
        ...(existingRaw ?? {}),
        source: 'airbnb_transactions',
        imported_at: new Date().toISOString(),
        airbnb: {
          ...b.airbnb!,
          resolutions: existingRaw?.airbnb?.resolutions ?? [],
        },
      };
    }

    const inferred = isCancelled({ status: b.status })
      ? { checkin_done: false, checkout_done: false }
      : inferOperationalFlags(b.start_date, b.end_date, today);
    // Nunca "desmarcar" un check-in/out que ya estaba hecho (salida anticipada, etc.).
    const flags = existing && !isCancelled({ status: b.status })
      ? { checkin_done: existing.checkin_done || inferred.checkin_done, checkout_done: existing.checkout_done || inferred.checkout_done }
      : inferred;

    prepared.push({
      booking: b,
      existing,
      raw,
      row: {
        listing_id: listingIdCache[b.listing_name],
        confirmation_code: b.confirmation_code,
        guest_name: b.guest_name || null,
        start_date: b.start_date,
        end_date: b.end_date,
        booked_at: b.booked_at ?? null,
        num_nights: b.num_nights,
        num_adults: b.num_adults ?? 1,
        num_children: b.num_children ?? 0,
        total_revenue: b.revenue,
        status: b.status || null,
        raw_data: raw as Record<string, unknown> | null,
        channel: 'airbnb',
        gross_revenue: b.revenue,
        channel_fees: null,
        taxes_withheld: b.airbnb ? b.airbnb.taxes : null,
        net_payout: null,
        payout_bank_account_id: null,
        payout_date: null,
        currency: 'COP',
        exchange_rate: null,
        notes: null,
        checkin_done: flags.checkin_done,
        checkout_done: flags.checkout_done,
        inventory_checked: false,
        operational_notes: null,
        security_deposit: null,
        deposit_bank_account_id: null,
        deposit_status: 'none',
        deposit_returned_amount: null,
        deposit_return_date: null,
      },
    });
  }

  if (prepared.length === 0 && (options.resolutions ?? []).length === 0) {
    return { data: { upserted: 0, skipped: skippedCodes.length, errors, linked, notes }, error: null };
  }

  // 5. Insertar nuevas
  const idByCode = new Map<string, string>();
  for (const p of prepared) if (p.existing) idByCode.set(p.booking.confirmation_code, p.existing.id);
  const inserts = prepared.filter(p => !p.existing);
  let inserted = 0;
  for (const part of chunk(inserts, 100)) {
    const { data, error } = await supabase
      .from('bookings')
      .insert(part.map(p => p.row))
      .select('id, confirmation_code');
    if (error) return { data: null, error: error.message };
    for (const r of data ?? []) idByCode.set(r.confirmation_code, r.id);
    inserted += data?.length ?? 0;
  }

  // 6. Payouts → booking_payments (sólo historial de transacciones)
  let paymentsCreated = 0;
  let manualPayoutKept = 0;
  let payoutsPending = 0;
  const payoutPatch = new Map<string, Partial<BookingInsert>>();
  const txPrepared = prepared.filter(p => p.booking.airbnb && p.raw?.airbnb);
  const txIds = txPrepared.map(p => idByCode.get(p.booking.confirmation_code)).filter((x): x is string => !!x);

  const paymentsByBooking = new Map<string, Array<{ amount: number; bank_account_id: string | null; payment_date: string | null; notes: string | null }>>();
  for (const ids of chunk(txIds)) {
    const { data, error } = await supabase
      .from('booking_payments')
      .select('booking_id, amount, bank_account_id, payment_date, notes')
      .in('booking_id', ids);
    if (error) return { data: null, error: error.message };
    for (const p of data ?? []) {
      const arr = paymentsByBooking.get(p.booking_id) ?? [];
      arr.push({ amount: Number(p.amount), bank_account_id: p.bank_account_id, payment_date: p.payment_date, notes: p.notes });
      paymentsByBooking.set(p.booking_id, arr);
    }
  }

  interface PendingPayment {
    bookingId: string;
    lines: ParsedPayoutLine[];
    insert: { booking_id: string; owner_id: string; amount: number; bank_account_id: string; payment_date: string; notes: string };
  }
  const pendingPayments: PendingPayment[] = [];

  for (const p of txPrepared) {
    const bookingId = idByCode.get(p.booking.confirmation_code);
    if (!bookingId || !p.raw?.airbnb) continue;
    const existingPays = paymentsByBooking.get(bookingId) ?? [];
    const hasManual =
      existingPays.some(x => !(x.notes ?? '').startsWith(AIRBNB_PAYMENT_NOTE_PREFIX)) ||
      (existingPays.length === 0 && p.existing?.payout_bank_account_id != null && p.existing?.net_payout != null);
    const open = p.raw.airbnb.lines.filter(l => !l.payment_id);
    if (hasManual) {
      // Ya conciliada a mano: no duplicamos el ingreso en la cuenta.
      if (open.length > 0) manualPayoutKept++;
      for (const l of open) l.payment_id = 'manual';
      continue;
    }
    const groups = new Map<string, ParsedPayoutLine[]>();
    for (const l of open) {
      if (!l.payout_group) { payoutsPending++; continue; }
      const arr = groups.get(l.payout_group) ?? [];
      arr.push(l);
      groups.set(l.payout_group, arr);
    }
    for (const lines of groups.values()) {
      const first = lines[0];
      const net = round2(lines.reduce((s, l) => s + l.amount, 0));
      if (net < 1) { for (const l of lines) l.payment_id = 'skip'; continue; }
      const accountId = first.account_mask ? accountMap[first.account_mask] : undefined;
      if (!first.arrival_date || first.arrival_date > today || !accountId) { payoutsPending++; continue; }
      const usd = first.payout_currency && first.payout_currency !== 'COP'
        ? lines.reduce((s, l) => s + (l.payout_amount ?? 0), 0)
        : 0;
      const usdNote = usd > 0
        ? ` · ${first.payout_currency} ${usd.toFixed(2)} (TRM implícita ${(net / usd).toFixed(2)})`
        : '';
      pendingPayments.push({
        bookingId,
        lines,
        insert: {
          booking_id: bookingId,
          owner_id: user.id,
          amount: net,
          bank_account_id: accountId,
          payment_date: first.arrival_date,
          notes: `${AIRBNB_PAYMENT_NOTE_PREFIX} ${first.date}${first.payout_reference ? ` · ${first.payout_reference}` : ''}${usdNote}`,
        },
      });
    }
  }

  for (const part of chunk(pendingPayments, 100)) {
    const { data, error } = await supabase
      .from('booking_payments')
      .insert(part.map(x => x.insert))
      .select('id, booking_id, amount, bank_account_id, payment_date, notes');
    if (error) { errors.push(`Pagos: ${error.message}`); continue; }
    // PostgREST devuelve las filas en el orden de inserción.
    (data ?? []).forEach((row, i) => {
      const pp = part[i];
      if (!pp || row.booking_id !== pp.bookingId) return;
      for (const l of pp.lines) l.payment_id = row.id;
      const arr = paymentsByBooking.get(pp.bookingId) ?? [];
      arr.push({ amount: Number(row.amount), bank_account_id: row.bank_account_id, payment_date: row.payment_date, notes: row.notes });
      paymentsByBooking.set(pp.bookingId, arr);
      paymentsCreated++;
    });
  }

  // Resumen de payout en la reserva (mismo modelo que BookingPayoutModal:
  // net_payout = Σ pagos, channel_fees = bruto − neto).
  for (const p of txPrepared) {
    const bookingId = idByCode.get(p.booking.confirmation_code);
    if (!bookingId) continue;
    const pays = (paymentsByBooking.get(bookingId) ?? []);
    if (pays.length === 0 || pays.some(x => !(x.notes ?? '').startsWith(AIRBNB_PAYMENT_NOTE_PREFIX))) continue;
    const net = round2(pays.reduce((s, x) => s + x.amount, 0));
    const latest = [...pays].sort((a, b) => (b.payment_date ?? '').localeCompare(a.payment_date ?? ''))[0];
    const usdLines = p.raw!.airbnb!.lines.filter(l => l.payout_currency && l.payout_currency !== 'COP' && (l.payout_amount ?? 0) > 0);
    const usdTotal = usdLines.reduce((s, l) => s + (l.payout_amount ?? 0), 0);
    const copOfUsd = usdLines.reduce((s, l) => s + l.amount, 0);
    payoutPatch.set(bookingId, {
      net_payout: net,
      channel_fees: round2(Math.max(0, p.booking.revenue - net)),
      payout_bank_account_id: latest?.bank_account_id ?? null,
      payout_date: latest?.payment_date ?? null,
      ...(usdTotal > 0 ? { exchange_rate: round2(copOfUsd / usdTotal) } : {}),
    });
  }

  // 7. «Pago de la resolución» → booking_adjustments
  let adjustmentsCreated = 0;
  const resolutions = options.resolutions ?? [];
  const rawByBookingId = new Map<string, BookingRawData>();
  for (const p of prepared) {
    const id = idByCode.get(p.booking.confirmation_code);
    if (id && p.raw) rawByBookingId.set(id, p.raw);
  }
  if (resolutions.length > 0) {
    // Reservas que no venían en el archivo pero sí existen en BD
    const missing = [...new Set(resolutions.map(r => r.confirmation_code))].filter(c => !idByCode.has(c));
    for (const codes of chunk(missing)) {
      const { data } = await supabase.from('bookings').select('id, confirmation_code, raw_data').in('confirmation_code', codes);
      for (const r of data ?? []) {
        idByCode.set(r.confirmation_code, r.id);
        rawByBookingId.set(r.id, (r.raw_data ?? {}) as BookingRawData);
      }
    }
    const resBookingIds = [...new Set(resolutions.map(r => idByCode.get(r.confirmation_code)).filter((x): x is string => !!x))];
    const adjByBooking = new Map<string, Array<{ kind: string; amount: number }>>();
    for (const ids of chunk(resBookingIds)) {
      const { data } = await supabase.from('booking_adjustments').select('booking_id, kind, amount').in('booking_id', ids);
      for (const a of data ?? []) {
        const arr = adjByBooking.get(a.booking_id) ?? [];
        arr.push({ kind: a.kind, amount: Number(a.amount) });
        adjByBooking.set(a.booking_id, arr);
      }
    }
    let unmatched = 0;
    for (const r of resolutions) {
      const bookingId = idByCode.get(r.confirmation_code);
      if (!bookingId) { unmatched++; continue; }
      const raw = rawByBookingId.get(bookingId) ?? {};
      const airbnb = raw.airbnb ?? { lines: [], gross: 0, service_fee: 0, fast_pay_fee: 0, cleaning_fee: 0, pet_fee: 0, taxes: 0 };
      const done = airbnb.resolutions ?? [];
      if (done.some(x => x.key === r.key)) continue;
      // ¿Ya registrado a mano? (mismo tipo y monto)
      const existingAdj = adjByBooking.get(bookingId) ?? [];
      const manualIdx = existingAdj.findIndex(a => a.kind === r.kind && Math.abs(a.amount - r.amount) < 1);
      let adjustmentId: string | null = null;
      if (manualIdx >= 0) {
        existingAdj.splice(manualIdx, 1);
      } else {
        const arrived = !!r.arrival_date && r.arrival_date <= today;
        const { data, error } = await supabase
          .from('booking_adjustments')
          .insert({
            booking_id: bookingId,
            kind: r.kind,
            amount: r.amount,
            description: `${r.description} (Airbnb)`,
            date: r.date,
            bank_account_id: arrived && r.account_mask ? accountMap[r.account_mask] ?? null : null,
          })
          .select('id')
          .single();
        if (error) { errors.push(`Resolución ${r.confirmation_code}: ${error.message}`); continue; }
        adjustmentId = data.id;
        adjustmentsCreated++;
      }
      rawByBookingId.set(bookingId, { ...raw, airbnb: { ...airbnb, resolutions: [...done, { key: r.key, adjustment_id: adjustmentId }] } });
    }
    if (unmatched > 0) notes.push(`${unmatched} pago(s) de resolución no se registraron: su reserva no está en el archivo ni en la base de datos.`);
  }

  // 8. Actualizar existentes + guardar raw_data/payout en todas las del formato nuevo
  let updated = 0;
  const preparedIds = new Set<string>();
  for (const p of prepared) {
    const id = idByCode.get(p.booking.confirmation_code);
    if (!id) continue;
    preparedIds.add(id);
    const r = p.row;
    const patch: Partial<BookingInsert> = {
      ...(p.existing ? {
        listing_id: r.listing_id,
        guest_name: r.guest_name,
        start_date: r.start_date,
        end_date: r.end_date,
        num_nights: r.num_nights,
        total_revenue: r.total_revenue,
        gross_revenue: r.gross_revenue,
        status: r.status,
        checkin_done: r.checkin_done,
        checkout_done: r.checkout_done,
        ...(p.booking.booked_at ? { booked_at: p.booking.booked_at } : {}),
        // Huéspedes: sólo si vienen en el archivo o se escribieron en la vista previa
        ...(p.booking.num_adults != null ? { num_adults: p.booking.num_adults } : {}),
        ...(p.booking.num_children != null ? { num_children: p.booking.num_children } : {}),
        ...(p.booking.airbnb ? { taxes_withheld: r.taxes_withheld } : {}),
      } : {}),
      ...(p.booking.airbnb ? { raw_data: (rawByBookingId.get(id) ?? p.raw) as Record<string, unknown> | null } : {}),
      ...(payoutPatch.get(id) ?? {}),
    };
    if (Object.keys(patch).length === 0) continue;
    const { error } = await supabase.from('bookings').update(patch).eq('id', id);
    if (error) errors.push(`${p.booking.confirmation_code}: ${error.message}`);
    else if (p.existing) updated++;
  }
  // Reservas tocadas sólo por resoluciones
  for (const [id, raw] of rawByBookingId) {
    if (preparedIds.has(id)) continue;
    const { error } = await supabase.from('bookings').update({ raw_data: raw as Record<string, unknown> }).eq('id', id);
    if (error) errors.push(`raw_data ${id}: ${error.message}`);
  }

  return {
    data: {
      upserted: inserted + updated,
      inserted,
      updated,
      skipped: skippedCodes.length,
      errors,
      linked,
      paymentsCreated,
      adjustmentsCreated,
      manualPayoutKept,
      payoutsPending,
      notes,
    },
    error: null,
  };
};

/** BookingRow enriched with its parent listing (joined via listing_id FK). */
export type BookingWithListingRow = BookingRow & {
  listings?: {
    id: string;
    external_name: string;
    property_id: string;
    properties?: { id: string; name: string } | null;
  } | null;
  booking_adjustments?: Array<{ kind: string; amount: number; bank_account_id: string | null }> | null;
  booking_deposit_applications?: Array<{ kind: string; amount: number }> | null;
};

export const getBooking = async (
  id: string,
): Promise<ServiceResult<BookingWithListingRow>> => {
  if (isDemoMode()) {
    const enriched = demoBookingsWithListings().find(b => b.id === id);
    return enriched ? { data: enriched, error: null } : { data: null, error: 'No encontrada' };
  }
  const { data, error } = await supabase
    .from('bookings')
    .select('*, listings(id, external_name, property_id, properties(id, name))')
    .eq('id', id)
    .single();
  if (error) return { data: null, error: error.message };
  return { data: data as unknown as BookingWithListingRow, error: null };
};

// ── Demo helper: enrich DEMO_BOOKINGS with listing+property nested objects ──
const demoBookingsWithListings = (): BookingWithListingRow[] => {
  return DEMO_BOOKINGS.map(b => {
    const listing = DEMO_LISTINGS.find(l => l.id === b.listing_id);
    const property = listing ? DEMO_PROPERTIES.find(p => p.id === listing.property_id) : undefined;
    const adjustments = DEMO_BOOKING_ADJUSTMENTS
      .filter(a => a.booking_id === b.id)
      .map(a => ({ kind: a.kind, amount: a.amount, bank_account_id: a.bank_account_id }));
    return {
      ...b,
      listings: listing ? {
        id: listing.id,
        external_name: listing.external_name,
        property_id: listing.property_id,
        properties: property ? { id: property.id, name: property.name } : null,
      } : null,
      booking_adjustments: adjustments,
      booking_deposit_applications: null,
    };
  });
};

export const listBookings = async (
  filters?: BookingFilters,
): Promise<ServiceResult<BookingWithListingRow[]>> => {
  if (isDemoMode()) {
    let rows = demoBookingsWithListings();
    const propIds: string[] | undefined =
      filters?.propertyIds && filters.propertyIds.length > 0
        ? filters.propertyIds
        : filters?.propertyId ? [filters.propertyId] : undefined;
    if (propIds) {
      rows = rows.filter(b => b.listings?.property_id && propIds.includes(b.listings.property_id));
    }
    if (filters?.listingId) rows = rows.filter(b => b.listing_id === filters.listingId);
    if (filters?.status) rows = rows.filter(b => b.status === filters.status);
    if (filters?.channel) rows = rows.filter(b => b.channel === filters.channel);
    if (filters?.dateFrom) rows = rows.filter(b => b.start_date >= filters.dateFrom!);
    if (filters?.dateTo) rows = rows.filter(b => b.start_date <= filters.dateTo!);
    if (filters?.search) {
      const s = filters.search.toLowerCase();
      rows = rows.filter(b =>
        (b.guest_name?.toLowerCase().includes(s) ?? false) ||
        b.confirmation_code.toLowerCase().includes(s)
      );
    }
    rows.sort((a, b) => b.start_date.localeCompare(a.start_date));
    if (filters?.page && filters?.pageSize) {
      const from = (filters.page - 1) * filters.pageSize;
      rows = rows.slice(from, from + filters.pageSize);
    }
    return { data: rows, error: null };
  }
  // If filtering by property, resolve listing IDs first
  let allowedListingIds: string[] | undefined;
  const propIds: string[] | undefined =
    filters?.propertyIds && filters.propertyIds.length > 0
      ? filters.propertyIds
      : filters?.propertyId
        ? [filters.propertyId]
        : undefined;
  if (propIds) {
    const { data: listingsData, error } = await supabase
      .from('listings')
      .select('id')
      .in('property_id', propIds);
    if (error) return { data: null, error: error.message };
    if (!listingsData || listingsData.length === 0) return { data: [], error: null };
    allowedListingIds = listingsData.map((l: { id: string }) => l.id);
  }

  // Join listing + property so each row carries external_name, property_id and property name inline.
  let query = supabase
    .from('bookings')
    .select('*, listings(id, external_name, property_id, properties(id, name)), booking_adjustments(kind, amount, bank_account_id), booking_deposit_applications(kind, amount)')
    .order('start_date', { ascending: false });

  if (allowedListingIds) query = query.in('listing_id', allowedListingIds);
  if (filters?.listingId) query = query.eq('listing_id', filters.listingId);
  if (filters?.status) query = query.eq('status', filters.status);
  if (filters?.channel) query = query.eq('channel', filters.channel);

  if (filters?.dateFrom) query = query.gte('start_date', filters.dateFrom);
  if (filters?.dateTo) query = query.lte('start_date', filters.dateTo);

  // Search: server-side ilike (avoids fetching all rows for JS filter)
  if (filters?.search) {
    const q = `%${filters.search}%`;
    query = query.or(`guest_name.ilike.${q},confirmation_code.ilike.${q}`);
  }

  // Pagination: use range when requested, otherwise safety cap at 1 000 rows
  if (filters?.page && filters?.pageSize) {
    const from = (filters.page - 1) * filters.pageSize;
    query = query.range(from, from + filters.pageSize - 1);
  } else {
    query = query.limit(1000);
  }

  const { data, error } = await query;
  if (error) return { data: null, error: error.message };

  const rows = (data ?? []) as unknown as BookingWithListingRow[];

  return { data: rows, error: null };
};

export const getBookingKPIs = async (): Promise<ServiceResult<BookingKPIs>> => {
  const result = await listBookings();
  if (result.error) return { data: null, error: result.error };

  const all = result.data ?? [];
  const completed = all.filter(
    b => b.status && !b.status.toLowerCase().includes('cancel'),
  );
  const cancelled = all.filter(
    b => b.status?.toLowerCase().includes('cancel'),
  );

  const totalRevenue = completed.reduce((s, b) => s + Number(b.total_revenue), 0);
  const totalNights = completed.reduce((s, b) => s + b.num_nights, 0);

  return {
    data: {
      totalBookings: all.length,
      totalRevenue,
      totalNights,
      avgRevenuePerNight: totalNights > 0 ? totalRevenue / totalNights : 0,
      avgBookingValue: completed.length > 0 ? totalRevenue / completed.length : 0,
      completedCount: completed.length,
      cancelledCount: cancelled.length,
    },
    error: null,
  };
};

// ─── Booking alerts ──────────────────────────────────────────────────────────

export type BookingAlertIssue = 'checkout' | 'inventory' | 'payout' | 'cleaning';

export interface BookingAlert {
  id: string;
  confirmation_code: string;
  guest_name: string | null;
  end_date: string;
  property_id: string | null;
  issues: BookingAlertIssue[];
}

/**
 * Devuelve reservas finalizadas (end_date <= hoy) con tareas operativas pendientes.
 *
 * Issues checkout / inventory / payout → cualquier reserva dentro de la ventana `daysBack`.
 *
 * Issue "cleaning" → SOLO la última reserva completada por propiedad que no tenga
 * ningún booking_cleaning con status 'done' o 'paid'.
 * Máximo 1 alerta de aseo por propiedad, independientemente de cuántas reservas
 * hayan ocurrido en el período.
 */
export const listBookingAlerts = async (
  daysBack = 45,
): Promise<ServiceResult<BookingAlert[]>> => {
  if (isDemoMode()) {
    // Generar 3 alertas demo coherentes
    const enriched = demoBookingsWithListings();
    const today = todayISO();
    const past = enriched.filter(b => b.end_date < today && b.status !== 'Cancelada').slice(0, 3);
    const alerts: BookingAlert[] = past.map((b, i) => ({
      id: b.id,
      confirmation_code: b.confirmation_code,
      guest_name: b.guest_name,
      end_date: b.end_date,
      property_id: b.listings?.property_id ?? null,
      issues: i === 0 ? ['payout'] : i === 1 ? ['inventory'] : ['cleaning'],
    }));
    return { data: alerts, error: null };
  }
  const today = todayISO();
  const [ty, tm, td] = today.split('-').map(Number);
  const fromDate = new Date(ty, tm - 1, td - daysBack);
  const from = `${fromDate.getFullYear()}-${String(fromDate.getMonth() + 1).padStart(2, '0')}-${String(fromDate.getDate()).padStart(2, '0')}`;

  // ── A. Bookings en la ventana (para checkout / inventory / payout) ──────────
  const [windowRes, listingsRes] = await Promise.all([
    supabase
      .from('bookings')
      .select('id, confirmation_code, guest_name, end_date, checkout_done, inventory_checked, payout_bank_account_id, status, listing_id')
      .lte('end_date', today)
      .gte('end_date', from)
      .order('end_date', { ascending: false }),
    supabase
      .from('listings')
      .select('id, property_id'),
  ]);

  if (windowRes.error) return { data: null, error: windowRes.error.message };

  // Propiedades que ya no se administran: sin alertas operativas
  const propsRes = await listPropertiesSlim();
  const archivedPropIds = new Set(
    (propsRes.data ?? []).filter(p => isPropertyArchived(p)).map(p => p.id),
  );

  const listingToProperty = new Map(
    (listingsRes.data ?? []).map((l: { id: string; property_id: string }) => [l.id, l.property_id]),
  );
  const isArchivedListing = (listingId: string | null | undefined) =>
    !!listingId && archivedPropIds.has(listingToProperty.get(listingId) ?? '');
  const windowRows = (windowRes.data ?? []).filter(b => !isCancelled(b) && !isArchivedListing(b.listing_id));

  // ── B. Última reserva completada por propiedad (para cleaning) ──────────────
  // Busca en los últimos 2 años para cubrir propiedades con baja rotación.
  const twoYearsAgo = `${ty - 2}-${String(tm).padStart(2, '0')}-${String(td).padStart(2, '0')}`;
  const { data: allCompleted } = await supabase
    .from('bookings')
    .select('id, listing_id, end_date, status')
    .lte('end_date', today)
    .gte('end_date', twoYearsAgo)
    .order('end_date', { ascending: false })
    .limit(2000);

  // Por propiedad: la primera que aparezca (ordenado DESC) = la más reciente
  const lastBookingIdByProperty = new Map<string, string>();
  for (const b of (allCompleted ?? [])) {
    if (isCancelled(b) || isArchivedListing(b.listing_id)) continue;
    const propId = listingToProperty.get(b.listing_id);
    if (propId && !lastBookingIdByProperty.has(propId)) {
      lastBookingIdByProperty.set(propId, b.id);
    }
  }

  const lastBookingIds = new Set(lastBookingIdByProperty.values());

  // ── C. Qué "últimas reservas" ya tienen cleaning done/paid ──────────────────
  let cleanedIds = new Set<string>();
  if (lastBookingIds.size > 0) {
    const { data: cleaningsData } = await supabase
      .from('booking_cleanings')
      .select('booking_id')
      .in('booking_id', [...lastBookingIds])
      .in('status', ['done', 'paid']);
    cleanedIds = new Set((cleaningsData ?? []).map((c: { booking_id: string }) => c.booking_id));
  }

  // IDs de reservas con aseo pendiente (última de su propiedad, sin cleaning registrado)
  const pendingCleaningIds = new Set(
    [...lastBookingIds].filter(id => !cleanedIds.has(id)),
  );

  // ── D. Construir alertas ────────────────────────────────────────────────────
  const alertMap = new Map<string, BookingAlert>();

  // Procesar reservas en la ventana (checkout / inventory / payout + cleaning si aplica)
  for (const b of windowRows) {
    const issues: BookingAlertIssue[] = [
      ...(b.checkout_done ? [] : ['checkout' as const]),
      ...(b.inventory_checked ? [] : ['inventory' as const]),
      ...(b.payout_bank_account_id ? [] : ['payout' as const]),
      ...(pendingCleaningIds.has(b.id) ? ['cleaning' as const] : []),
    ];
    if (issues.length > 0) {
      alertMap.set(b.id, {
        id: b.id,
        confirmation_code: b.confirmation_code,
        guest_name: b.guest_name,
        end_date: b.end_date,
        property_id: listingToProperty.get(b.listing_id) ?? null,
        issues,
      });
    }
  }

  // Si la última reserva con cleaning pendiente está FUERA de la ventana,
  // igual la mostramos (solo como cleaning, sin los otros flags).
  const outsideWindow = [...pendingCleaningIds].filter(id => !alertMap.has(id));
  if (outsideWindow.length > 0) {
    const { data: extraRows } = await supabase
      .from('bookings')
      .select('id, confirmation_code, guest_name, end_date, listing_id')
      .in('id', outsideWindow);
    for (const b of (extraRows ?? [])) {
      alertMap.set(b.id, {
        id: b.id,
        confirmation_code: b.confirmation_code,
        guest_name: b.guest_name,
        end_date: b.end_date,
        property_id: listingToProperty.get(b.listing_id) ?? null,
        issues: ['cleaning'],
      });
    }
  }

  return { data: [...alertMap.values()].sort((a, b) => b.end_date.localeCompare(a.end_date)), error: null };
};

// ─── Today's check-in / check-out ────────────────────────────────────────────

export interface TodayActivity {
  checkins: BookingWithListingRow[];
  checkouts: BookingWithListingRow[];
}

/**
 * Returns bookings that check in today (start_date = today) and
 * bookings that check out today (end_date = today), excluding cancelled ones.
 */
export const listTodayActivity = async (
  propertyIds?: string[],
): Promise<ServiceResult<TodayActivity>> => {
  const today = todayISO();

  if (isDemoMode()) {
    let rows = demoBookingsWithListings().filter(b => !isCancelled(b));
    if (propertyIds?.length) {
      rows = rows.filter(b => b.listings?.property_id && propertyIds.includes(b.listings.property_id));
    }
    return {
      data: {
        checkins: rows.filter(b => b.start_date === today),
        checkouts: rows.filter(b => b.end_date === today),
      },
      error: null,
    };
  }

  let allowedListingIds: string[] | undefined;
  if (propertyIds && propertyIds.length > 0) {
    const { data: listingsData, error } = await supabase
      .from('listings')
      .select('id')
      .in('property_id', propertyIds);
    if (error) return { data: null, error: error.message };
    if (!listingsData || listingsData.length === 0)
      return { data: { checkins: [], checkouts: [] }, error: null };
    allowedListingIds = listingsData.map((l: { id: string }) => l.id);
  }

  const baseSelect = '*, listings(id, external_name, property_id, properties(id, name))';

  let checkinQ = supabase
    .from('bookings')
    .select(baseSelect)
    .eq('start_date', today)
    .order('start_date', { ascending: true });

  let checkoutQ = supabase
    .from('bookings')
    .select(baseSelect)
    .eq('end_date', today)
    .order('end_date', { ascending: true });

  if (allowedListingIds) {
    checkinQ  = checkinQ.in('listing_id', allowedListingIds);
    checkoutQ = checkoutQ.in('listing_id', allowedListingIds);
  }

  const [cinRes, coutRes] = await Promise.all([checkinQ, checkoutQ]);
  if (cinRes.error)  return { data: null, error: cinRes.error.message };
  if (coutRes.error) return { data: null, error: coutRes.error.message };

  const notCancelled = (b: { status?: string | null }) =>
    !isCancelled(b);

  return {
    data: {
      checkins:  ((cinRes.data  ?? []) as unknown as BookingWithListingRow[]).filter(notCancelled),
      checkouts: ((coutRes.data ?? []) as unknown as BookingWithListingRow[]).filter(notCancelled),
    },
    error: null,
  };
};

// ─── Import conflict detection ────────────────────────────────────────────────

interface PropertyBookingRow {
  id: string;
  confirmation_code: string;
  guest_name: string | null;
  start_date: string;
  end_date: string;
  listing_id: string;
  num_nights: number;
  status: string | null;
  total_revenue: number | null;
  channel: string | null;
  notes: string | null;
  payout_date: string | null;
  payout_bank_account_id: string | null;
  listings?: { external_name: string | null; property_id: string } | null;
}

/** Todas las reservas de las propiedades destino del import (de CUALQUIER anuncio/canal). */
const fetchBookingsForProperties = async (
  propertyIds: string[],
): Promise<ServiceResult<{ rows: PropertyBookingRow[]; listingToProperty: Map<string, string> }>> => {
  if (propertyIds.length === 0) return { data: { rows: [], listingToProperty: new Map() }, error: null };
  const { data: listings, error: lErr } = await supabase
    .from('listings')
    .select('id, property_id')
    .in('property_id', propertyIds);
  if (lErr) return { data: null, error: lErr.message };
  const listingToProperty = new Map((listings ?? []).map(l => [l.id, l.property_id]));
  const listingIds = [...listingToProperty.keys()];
  const rows: PropertyBookingRow[] = [];
  for (const ids of chunk(listingIds)) {
    const { data, error } = await supabase
      .from('bookings')
      .select('id, confirmation_code, guest_name, start_date, end_date, listing_id, num_nights, status, total_revenue, channel, notes, payout_date, payout_bank_account_id, listings(external_name, property_id)')
      .in('listing_id', ids);
    if (error) return { data: null, error: error.message };
    rows.push(...((data ?? []) as unknown as PropertyBookingRow[]));
  }
  return { data: { rows, listingToProperty }, error: null };
};

/**
 * Detects bookings in the uploaded file that overlap with existing DB bookings
 * of the same PROPERTY (any listing / channel). Same confirmation_code = upsert
 * (not a conflict). Cancelled bookings on either side are excluded.
 *
 * Antes sólo se comparaba contra el anuncio con el mismo nombre exacto, así que
 * una reserva manual en otro anuncio de la misma propiedad (canal directo,
 * anuncio renombrado) nunca se detectaba y quedaba duplicada.
 *
 * @param ignoreBookingIds reservas existentes que se van a vincular al archivo
 *                         (no cuentan como conflicto).
 */
export const detectDbConflicts = async (
  bookings: ParsedBooking[],
  listingNameToPropertyId: Record<string, string>,
  ignoreBookingIds: string[] = [],
): Promise<ServiceResult<ConflictEntry[]>> => {
  const propertyIds = [...new Set(Object.values(listingNameToPropertyId).filter(Boolean))];
  const res = await fetchBookingsForProperties(propertyIds);
  if (res.error || !res.data) return { data: null, error: res.error ?? 'Error' };
  const { rows: existing, listingToProperty } = res.data;
  const ignore = new Set(ignoreBookingIds);
  const incomingCodes = new Set(bookings.map(b => b.confirmation_code));

  const conflicts: ConflictEntry[] = [];
  const seen = new Set<string>();

  for (const incoming of bookings) {
    if (!incoming.start_date || !incoming.end_date) continue;
    if (incoming.status?.toLowerCase().includes('cancel')) continue;
    const propertyId = listingNameToPropertyId[incoming.listing_name];
    if (!propertyId) continue;

    for (const ex of existing) {
      if (ignore.has(ex.id)) continue;
      if (listingToProperty.get(ex.listing_id) !== propertyId) continue;
      if (ex.confirmation_code === incoming.confirmation_code) continue;
      // Si el otro código también viene en el archivo, el conflicto ya se ve como within_file
      if (incomingCodes.has(ex.confirmation_code)) continue;
      if ((ex.status as string | null)?.toLowerCase().includes('cancel')) continue;
      if (!ex.start_date || !ex.end_date) continue;

      if (datesOverlap(incoming.start_date, incoming.end_date, ex.start_date, ex.end_date)) {
        const key = [incoming.confirmation_code, ex.confirmation_code].sort().join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        conflicts.push({
          id: `db-${incoming.confirmation_code}-${ex.confirmation_code}`,
          type: 'with_db',
          listingName: ex.listings?.external_name ?? incoming.listing_name,
          incoming,
          opponent: {
            confirmation_code: ex.confirmation_code,
            guest_name: ex.guest_name,
            start_date: ex.start_date,
            end_date: ex.end_date,
            num_nights: ex.num_nights,
            source: 'db',
          },
        });
      }
    }
  }

  return { data: conflicts, error: null };
};

/** Código con forma de Airbnb (HM + 8 caracteres). */
export const isAirbnbStyleCode = (code: string | null | undefined): boolean =>
  /^HM[A-Z0-9]{8}$/.test(String(code ?? '').toUpperCase());

/**
 * Posibles duplicados con OTRO código: misma propiedad y mismas fechas (o
 * fechas que se cruzan con el mismo huésped). Es el origen de los duplicados
 * silenciosos «Sin verificar»: reservas creadas a mano (MANUAL-…, DIR-…,
 * código aleatorio o mal escrito) que luego llegaban de Airbnb con su código
 * real y se insertaban como una reserva nueva.
 */
export const detectSimilarDbBookings = async (
  bookings: ParsedBooking[],
  listingNameToPropertyId: Record<string, string>,
): Promise<ServiceResult<DuplicateEntry[]>> => {
  if (isDemoMode()) return { data: [], error: null };
  const propertyIds = [...new Set(Object.values(listingNameToPropertyId).filter(Boolean))];
  const res = await fetchBookingsForProperties(propertyIds);
  if (res.error || !res.data) return { data: null, error: res.error ?? 'Error' };
  const { rows: existing, listingToProperty } = res.data;

  const dbCodes = new Set(existing.map(e => e.confirmation_code));
  const incomingCodes = new Set(bookings.map(b => b.confirmation_code));
  const used = new Set<string>();
  const out: DuplicateEntry[] = [];

  for (const b of bookings) {
    if (!b.start_date || !b.end_date || dbCodes.has(b.confirmation_code)) continue;
    const propertyId = listingNameToPropertyId[b.listing_name];
    if (!propertyId) continue;

    const candidates = existing.filter(ex =>
      !used.has(ex.id) &&
      !incomingCodes.has(ex.confirmation_code) &&
      listingToProperty.get(ex.listing_id) === propertyId &&
      !(ex.status ?? '').toLowerCase().includes('cancel') &&
      (
        (ex.start_date === b.start_date && ex.end_date === b.end_date) ||
        (datesOverlap(ex.start_date, ex.end_date, b.start_date, b.end_date) && guestNamesLookAlike(ex.guest_name, b.guest_name))
      ),
    );
    if (candidates.length === 0) continue;
    // Preferir: mismas fechas exactas + mismo huésped
    const score = (ex: PropertyBookingRow) =>
      (ex.start_date === b.start_date && ex.end_date === b.end_date ? 2 : 0) +
      (guestNamesLookAlike(ex.guest_name, b.guest_name) ? 1 : 0);
    const best = [...candidates].sort((x, y) => score(y) - score(x))[0];
    used.add(best.id);

    const differingFields: string[] = [];
    if ((b.guest_name ?? '') !== (best.guest_name ?? '')) differingFields.push('guest_name');
    if (b.start_date !== best.start_date) differingFields.push('start_date');
    if (b.end_date !== best.end_date) differingFields.push('end_date');
    if (b.num_nights !== Number(best.num_nights ?? 0)) differingFields.push('num_nights');
    if (Math.abs(b.revenue - Number(best.total_revenue ?? 0)) >= 1) differingFields.push('revenue');
    if ((b.status ?? '') !== (best.status ?? '')) differingFields.push('status');

    out.push({
      id: `sim-${b.confirmation_code}-${best.id}`,
      confirmation_code: b.confirmation_code,
      type: 'similar_db',
      incoming: b,
      existing: {
        id: best.id,
        confirmation_code: best.confirmation_code,
        status: best.status ?? '',
        guest_name: best.guest_name,
        start_date: best.start_date,
        end_date: best.end_date,
        num_nights: Number(best.num_nights ?? 0),
        listing_name: best.listings?.external_name ?? '',
        revenue: Number(best.total_revenue ?? 0),
        has_payout: !!(best.payout_date || best.payout_bank_account_id),
        has_notes: !!best.notes,
        source: 'db',
      },
      differingFields,
    });
  }
  return { data: out, error: null };
};

/**
 * Fetches existing DB rows for any confirmation_code in the incoming list.
 * Returns one DuplicateEntry per code that already exists in the DB.
 */
export const detectDbDuplicates = async (
  bookings: ParsedBooking[],
): Promise<ServiceResult<DuplicateEntry[]>> => {
  const codes = [...new Set(bookings.map(b => b.confirmation_code).filter(Boolean))];
  if (codes.length === 0) return { data: [], error: null };

  const dbMap = new Map<string, Record<string, unknown>>();
  for (const part of chunk(codes)) {
    const { data, error } = await supabase
      .from('bookings')
      .select('id, confirmation_code, status, guest_name, start_date, end_date, num_nights, total_revenue, payout_date, payout_bank_account_id, notes, listings(external_name)')
      .in('confirmation_code', part);
    if (error) return { data: null, error: error.message };
    for (const row of (data ?? []) as Record<string, unknown>[]) {
      dbMap.set(row.confirmation_code as string, row);
    }
  }

  const duplicates: DuplicateEntry[] = [];
  for (const b of bookings) {
    const row = dbMap.get(b.confirmation_code);
    if (!row) continue;

    const dbRevenue = Number(row.total_revenue ?? 0);
    const differingFields: string[] = [];
    if ((b.status ?? '') !== String(row.status ?? '')) differingFields.push('status');
    if ((b.guest_name ?? '') !== String(row.guest_name ?? '')) differingFields.push('guest_name');
    if ((b.start_date ?? '') !== String(row.start_date ?? '')) differingFields.push('start_date');
    if ((b.end_date ?? '') !== String(row.end_date ?? '')) differingFields.push('end_date');
    if (b.num_nights !== Number(row.num_nights ?? 0)) differingFields.push('num_nights');
    if (Math.abs(b.revenue - dbRevenue) >= 1) differingFields.push('revenue');

    const listingRow = row.listings as { external_name?: string } | null | undefined;

    duplicates.push({
      id: `db-dup-${b.confirmation_code}`,
      confirmation_code: b.confirmation_code,
      type: 'with_db',
      incoming: b,
      existing: {
        id: String(row.id ?? ''),
        confirmation_code: b.confirmation_code,
        status: String(row.status ?? ''),
        guest_name: (row.guest_name as string | null) ?? null,
        start_date: String(row.start_date ?? ''),
        end_date: String(row.end_date ?? ''),
        num_nights: Number(row.num_nights ?? 0),
        listing_name: listingRow?.external_name ?? '',
        revenue: dbRevenue,
        has_payout: !!(row.payout_date || row.payout_bank_account_id),
        has_notes: !!row.notes,
        source: 'db',
      },
      differingFields,
    });
  }

  return { data: duplicates, error: null };
};

export type OccupancyBooking = Pick<BookingRow, 'id' | 'listing_id' | 'confirmation_code' | 'guest_name' | 'start_date' | 'end_date' | 'status' | 'channel'>;

/**
 * Fetches bookings overlapping [from, to] for given listing IDs.
 * Used by occupancy charts/grid — applies an optional cancelled-status filter.
 */
export const listBookingsForOccupancy = async (opts: {
  from: string;
  to: string;
  listingIds: string[];
  excludeCancelled?: boolean;
}): Promise<ServiceResult<OccupancyBooking[]>> => {
  if (!opts.listingIds.length) return { data: [], error: null };
  if (isDemoMode()) {
    let rows = DEMO_BOOKINGS.filter(b =>
      opts.listingIds.includes(b.listing_id) &&
      b.end_date >= opts.from && b.start_date <= opts.to
    );
    if (opts.excludeCancelled) rows = rows.filter(b => !(b.status ?? '').toLowerCase().includes('cancel'));
    return {
      data: rows.map(b => ({
        id: b.id, listing_id: b.listing_id, confirmation_code: b.confirmation_code,
        guest_name: b.guest_name, start_date: b.start_date, end_date: b.end_date,
        status: b.status, channel: b.channel,
      })),
      error: null,
    };
  }
  let q = supabase
    .from('bookings')
    .select('id, listing_id, confirmation_code, guest_name, start_date, end_date, status, channel')
    .gte('end_date', opts.from)
    .lte('start_date', opts.to)
    .in('listing_id', opts.listingIds);
  if (opts.excludeCancelled) q = q.not('status', 'ilike', '%cancel%');
  const { data, error } = await q;
  if (error) return { data: null, error: error.message };
  return { data: (data ?? []) as OccupancyBooking[], error: null };
};

export type OverlapCheck = {
  /** No hay solape ni colindancia. */
  ok: true;
  warning?: never;
} | {
  /** Solape duro: NO se puede guardar. */
  ok: false;
  error: string;
} | {
  /** Misma fecha de check-in que el check-out de otra reserva. Permitido con aviso. */
  ok: true;
  warning: string;
};

/**
 * Devuelve si una reserva propuesta solapa con otras del MISMO listing.
 * Se permite el "turnover": end_date de una == start_date de la otra.
 */
export const checkBookingOverlap = async (
  listingId: string,
  startDate: string,
  endDate: string,
  excludeBookingId?: string,
): Promise<OverlapCheck> => {
  // (a.start < b.end) && (a.end > b.start) → solape estricto
  let q = supabase
    .from('bookings')
    .select('id, start_date, end_date, guest_name, status')
    .eq('listing_id', listingId)
    .lt('start_date', endDate)
    .gt('end_date', startDate);
  if (excludeBookingId) q = q.neq('id', excludeBookingId);
  const { data, error } = await q;
  if (error) return { ok: false, error: error.message };
  const conflicts = (data ?? []).filter(b => {
    const s = (b.status ?? '').toLowerCase();
    return !s.includes('cancel');
  });
  if (conflicts.length > 0) {
    const c = conflicts[0];
    return {
      ok: false,
      error: `Esta reserva se solapa con otra del ${c.start_date} al ${c.end_date}${c.guest_name ? ` (${c.guest_name})` : ''}.`,
    };
  }
  // Turnover: alguna reserva termina exactamente cuando esta empieza,
  // o esta termina exactamente cuando otra empieza.
  let qAdj = supabase
    .from('bookings')
    .select('id, start_date, end_date, guest_name, status')
    .eq('listing_id', listingId)
    .or(`end_date.eq.${startDate},start_date.eq.${endDate}`);
  if (excludeBookingId) qAdj = qAdj.neq('id', excludeBookingId);
  const { data: adj } = await qAdj;
  const adjActive = (adj ?? []).filter(b => !((b.status ?? '').toLowerCase().includes('cancel')));
  if (adjActive.length > 0) {
    return {
      ok: true,
      warning: '⚠️ Hay otra reserva el mismo día (check-out/check-in). Coordina el aseo con prioridad.',
    };
  }
  return { ok: true };
};

export const insertBooking = async (
  listingId: string,
  data: {
    confirmation_code: string;
    guest_name?: string;
    start_date: string;
    end_date: string;
    num_nights: number;
    total_revenue: number;
    status?: string;
    channel?: string;
    num_adults?: number;
    num_children?: number;
    notes?: string;
    checkin_done?: boolean;
    checkout_done?: boolean;
    security_deposit?: number | null;
  },
): Promise<ServiceResult<BookingRow>> => {
  if (demoBlockWrite('crear reserva')) return demoWriteBlockedResult<BookingRow>();
  const { data: row, error } = await supabase
    .from('bookings')
    .insert({
      listing_id: listingId,
      confirmation_code: data.confirmation_code,
      guest_name: data.guest_name ?? null,
      start_date: data.start_date,
      end_date: data.end_date,
      booked_at: null,
      num_nights: data.num_nights,
      num_adults: data.num_adults ?? 1,
      num_children: data.num_children ?? 0,
      total_revenue: data.total_revenue,
      gross_revenue: data.total_revenue,
      status: data.status ?? null,
      channel: data.channel ?? null,
      channel_fees: null,
      taxes_withheld: null,
      net_payout: null,
      payout_bank_account_id: null,
      payout_date: null,
      currency: null,
      exchange_rate: null,
      notes: data.notes ?? null,
      raw_data: null,
      checkin_done: data.checkin_done ?? false,
      checkout_done: data.checkout_done ?? false,
      inventory_checked: false,
      operational_notes: null,
      security_deposit: data.security_deposit ?? null,
      deposit_status: 'none',
      deposit_bank_account_id: null,
      deposit_returned_amount: null,
      deposit_return_date: null,
    })
    .select()
    .single();
  if (error) return { data: null, error: error.message };
  return { data: row, error: null };
};

/** Update basic booking fields (edit flow). */
export const updateBooking = async (
  bookingId: string,
  patch: {
    guest_name?: string | null;
    start_date?: string;
    end_date?: string;
    num_nights?: number;
    total_revenue?: number;
    gross_revenue?: number | null;
    status?: string | null;
    channel?: string | null;
    num_adults?: number;
    num_children?: number;
    notes?: string | null;
    listing_id?: string | null;
    security_deposit?: number | null;
    confirmation_code?: string;
  },
): Promise<ServiceResult<BookingRow>> => {
  if (demoBlockWrite('editar reserva')) return demoWriteBlockedResult<BookingRow>();
  const dbPatch: Partial<Omit<BookingRow, 'id' | 'created_at'>> = { ...patch } as Partial<Omit<BookingRow, 'id' | 'created_at'>>;
  // mantener gross_revenue en sync con total_revenue
  if (patch.total_revenue !== undefined && patch.gross_revenue === undefined) {
    dbPatch.gross_revenue = patch.total_revenue;
  }
  const { data, error } = await supabase
    .from('bookings')
    .update(dbPatch)
    .eq('id', bookingId)
    .select()
    .single();
  if (error) return { data: null, error: error.message };
  return { data, error: null };
};

export const deleteBooking = async (bookingId: string): Promise<ServiceResult<null>> => {
  if (demoBlockWrite('eliminar reserva')) return demoWriteBlockedResult<null>();
  const { error } = await supabase.from('bookings').delete().eq('id', bookingId);
  if (error) return { data: null, error: error.message };
  return { data: null, error: null };
};

/** Update the real payout fields of a booking (what actually arrived in the bank). */
export const updateBookingPayout = async (
  bookingId: string,
  patch: {
    net_payout?: number | null;
    channel_fees?: number | null;
    taxes_withheld?: number | null;
    payout_bank_account_id?: string | null;
    payout_date?: string | null;
    gross_revenue?: number | null;
    exchange_rate?: number | null;
    notes?: string | null;
  },
): Promise<ServiceResult<BookingRow>> => {
  if (demoBlockWrite('actualizar payout')) return demoWriteBlockedResult<BookingRow>();
  // Si se modifica el bruto, también sincronizamos total_revenue
  // (campo legado que alimenta KPIs históricos).
  const dbPatch: Partial<Omit<BookingRow, 'id' | 'created_at'>> = { ...patch } as Partial<Omit<BookingRow, 'id' | 'created_at'>>;
  if (patch.gross_revenue !== undefined && patch.gross_revenue !== null) {
    dbPatch.total_revenue = patch.gross_revenue;
  }
  const { data, error } = await supabase
    .from('bookings')
    .update(dbPatch)
    .eq('id', bookingId)
    .select()
    .single();
  if (error) return { data: null, error: error.message };
  return { data, error: null };
};

/** Update the deposit-related fields of a booking. */
export const updateBookingDeposit = async (
  bookingId: string,
  patch: {
    security_deposit?: number | null;
    deposit_bank_account_id?: string | null;
    deposit_status?: DepositStatus;
    deposit_returned_amount?: number | null;
    deposit_return_date?: string | null;
  },
): Promise<ServiceResult<BookingRow>> => {
  if (demoBlockWrite('actualizar depósito')) return demoWriteBlockedResult<BookingRow>();
  const { data, error } = await supabase
    .from('bookings')
    .update(patch)
    .eq('id', bookingId)
    .select()
    .single();
  if (error) return { data: null, error: error.message };
  return { data, error: null };
};

/** Generate a unique code for direct-channel bookings: DIR-YYYY-XXXXX */
export const generateDirectBookingCode = (): string => {
  const year = new Date().getFullYear();
  const rand = Math.floor(Math.random() * 99999).toString().padStart(5, '0');
  return `DIR-${year}-${rand}`;
};

/**
 * Random code for bookings created manually SIN código de confirmación.
 * Sólo se usa como fallback: si el usuario escribe un código, se respeta tal cual.
 * Alfabeto sin caracteres ambiguos (0/O, 1/I/L).
 */
export const generateRandomBookingCode = (): string => {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 10; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
};
export const getDemoKPIs = (bookings: ParsedBooking[]): BookingKPIs => {
  const completed = bookings.filter(b => !b.status.toLowerCase().includes('cancel'));
  const cancelled = bookings.filter(b => b.status.toLowerCase().includes('cancel'));
  const totalRevenue = completed.reduce((s, b) => s + b.revenue, 0);
  const totalNights = completed.reduce((s, b) => s + b.num_nights, 0);
  return {
    totalBookings: bookings.length,
    totalRevenue,
    totalNights,
    avgRevenuePerNight: totalNights > 0 ? totalRevenue / totalNights : 0,
    avgBookingValue: completed.length > 0 ? totalRevenue / completed.length : 0,
    completedCount: completed.length,
    cancelledCount: cancelled.length,
  };
};
