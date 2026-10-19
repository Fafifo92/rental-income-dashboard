import Papa from 'papaparse';
import readXlsxFile from 'read-excel-file';

// ═══════════════════════════════════════════════════════════════════════════
// Importador Airbnb — soporta DOS plantillas:
//
//  1. «Reservaciones» (formato antiguo): una fila por reserva con Estado,
//     huéspedes (adultos/niños), fechas e «Ingresos».
//  2. «Historial de transacciones» (formato nuevo, desde 2026): filas
//     intercaladas por tipo — `Payout` (la transferencia al banco) seguida de
//     las filas que la componen: `Reservación`, `Pago de la resolución`,
//     `Ajuste de la resolución`, `Varios tipos de crédito`. Una reserva puede
//     aparecer en VARIAS filas `Reservación` (estadías largas que Airbnb paga
//     por partes, o payouts divididos entre dos cuentas).
//
// El formato nuevo NO trae: Estado, número de adultos/niños/bebés, contacto.
// El estado se deriva de fechas + monto neto; los huéspedes se pueden
// ingresar a mano en la vista previa del importador.
// ═══════════════════════════════════════════════════════════════════════════

export type ImportSourceFormat = 'airbnb_reservations' | 'airbnb_transactions';

export interface RawAirbnbRow {
  'Código de confirmación': string;
  'Estado': string;
  'Nombre del huésped': string;
  'Fecha de inicio': string;
  'Hasta': string;
  'Número de noches': string | number;
  'Anuncio': string;
  'Ingresos': string | number;
  'Número de adultos'?: string | number;
  'Número de niños'?: string | number;
  'Reservado'?: string;
}

/** Una fila de ingreso (Reservación / Ajuste de la resolución) ligada a una reserva. */
export interface ParsedPayoutLine {
  /** Clave estable para deduplicar entre importaciones que se solapan. */
  key: string;
  kind: 'reservation' | 'adjustment';
  /** Fecha de la transacción (columna «Fecha»), ISO. */
  date: string;
  /** Fecha en que llega el dinero al banco (fila Payout «Llega en esta fecha»). */
  arrival_date: string | null;
  /** Identificador del payout (agrupa las líneas de una misma transferencia). */
  payout_group: string | null;
  /** Monto neto al anfitrión en la moneda de la reserva (COP). Puede ser negativo. */
  amount: number;
  /** Ingresos brutos (antes de la tarifa por servicio de Airbnb). */
  gross: number;
  service_fee: number;
  fast_pay_fee: number;
  cleaning_fee: number;
  pet_fee: number;
  taxes: number;
  /** Moneda en que Airbnb transfirió el payout (COP o USD). */
  payout_currency: string | null;
  /** Porción de esta línea en la moneda del payout (USD → prorrateado). */
  payout_amount: number | null;
  /** Últimos 4 dígitos de la cuenta destino («Savings 7840 (COP)» → 7840). */
  account_mask: string | null;
  /** Texto completo de la cuenta destino tal como lo da Airbnb. */
  account_label: string | null;
  payout_reference: string | null;
  details: string | null;
  /** Rellenado al importar: id del booking_payment creado (o 'manual'/'skip'). */
  payment_id?: string | null;
}

/** Datos extra que trae el formato de transacciones, agregados por reserva. */
export interface AirbnbTransactionData {
  lines: ParsedPayoutLine[];
  gross: number;
  service_fee: number;
  fast_pay_fee: number;
  cleaning_fee: number;
  pet_fee: number;
  taxes: number;
}

export interface ParsedBooking {
  confirmation_code: string;
  status: string;
  guest_name: string;
  start_date: string;
  end_date: string;
  num_nights: number;
  listing_name: string;
  revenue: number;
  /** Fecha en que se hizo la reservación (ISO) — antes no se guardaba. */
  booked_at?: string | null;
  /** null/undefined → no viene en el archivo (formato nuevo). */
  num_adults?: number | null;
  num_children?: number | null;
  source_format?: ImportSourceFormat;
  airbnb?: AirbnbTransactionData;
}

/** «Pago de la resolución»: cobro al huésped o reembolso AirCover ligado a una reserva. */
export interface ParsedResolution {
  key: string;
  confirmation_code: string;
  listing_name: string;
  guest_name: string;
  date: string;
  arrival_date: string | null;
  amount: number;
  kind: 'damage_charge' | 'platform_refund';
  description: string;
  account_mask: string | null;
  payout_currency: string | null;
  payout_amount: number | null;
}

/** «Varios tipos de crédito»: bonos de referidos, compensaciones… sin reserva. */
export interface ParsedOtherCredit {
  date: string;
  description: string;
  amount: number;
  currency: string;
}

export interface PayoutAccountRef {
  mask: string;
  label: string;
  currencies: string[];
  lines: number;
}

export interface ParsedImport {
  format: ImportSourceFormat;
  bookings: ParsedBooking[];
  resolutions: ParsedResolution[];
  otherCredits: ParsedOtherCredit[];
  accounts: PayoutAccountRef[];
}

// ─── Normalizadores ─────────────────────────────────────────────────────────

/**
 * Normaliza un código de confirmación: sin espacios y en mayúsculas.
 * Antes el importador guardaba el código tal cual venía (" HMABC123" ≠
 * "HMABC123"), lo que dejaba pasar duplicados silenciosos por la restricción
 * UNIQUE de la BD.
 */
export const normalizeConfirmationCode = (code: string | null | undefined): string =>
  String(code ?? '').replace(/\s+/g, '').toUpperCase();

/** Compara nombres de huésped ignorando tildes, mayúsculas y espacios extra. */
export const normalizeGuestName = (name: string | null | undefined): string =>
  String(name ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** true si los dos nombres comparten al menos una palabra significativa. */
export const guestNamesLookAlike = (a: string | null | undefined, b: string | null | undefined): boolean => {
  const na = normalizeGuestName(a);
  const nb = normalizeGuestName(b);
  if (!na || !nb) return false;
  if (na === nb || na.includes(nb) || nb.includes(na)) return true;
  const wa = new Set(na.split(' ').filter(w => w.length >= 3));
  return nb.split(' ').some(w => w.length >= 3 && wa.has(w));
};

export const cleanCurrency = (val: string | number): number => {
  if (typeof val === 'number') return val;
  if (!val) return 0;

  // Strip currency symbols and whitespace
  const s = String(val).replace(/[$\s]/g, '').trim();
  if (!s || !/\d/.test(s)) return 0;

  const dotCount   = (s.match(/\./g) ?? []).length;
  const commaCount = (s.match(/,/g) ?? []).length;

  // Multiple dots → Colombian/EU: "1.520.000" or "1.520.000,50"
  if (dotCount > 1) {
    return parseFloat(s.replace(/\./g, '').replace(',', '.')) || 0;
  }

  // Multiple commas → US with cents: "1,520,000.50"
  if (commaCount > 1) {
    return parseFloat(s.replace(/,/g, '')) || 0;
  }

  // Single separator — use digit-count heuristic to decide if it's thousands or decimal
  const lastDot   = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  const lastSep   = Math.max(lastDot, lastComma);
  const afterSep  = s.substring(lastSep + 1);

  if (afterSep.length === 3) {
    // Exactly 3 digits after separator → thousands ("380,000" or "380.000")
    return parseFloat(s.replace(/[.,]/g, '')) || 0;
  }

  // 0, 1, 2, or other digit count → treat last separator as decimal
  const isCommaDec = lastComma > lastDot;
  if (isCommaDec) {
    return parseFloat(s.replace(/\./g, '').replace(',', '.')) || 0;
  }
  return parseFloat(s.replace(/,/g, '')) || 0;
};

/** Números del historial de transacciones: siempre formato US ("1,093,782.54"). */
const parseUSNumber = (val: string | number | null | undefined): number => {
  if (typeof val === 'number') return val;
  const s = String(val ?? '').replace(/[$\s,]/g, '');
  if (!s) return 0;
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
};

const round2 = (n: number): number => Math.round(n * 100) / 100;

// ─── Fechas ─────────────────────────────────────────────────────────────────

export type DateOrder = 'dmy' | 'mdy';

const SLASH_DATE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/;

/**
 * Decide si las fechas "a/b/yyyy" de un archivo son día/mes o mes/día mirando
 * las que no son ambiguas (algún componente > 12).
 *
 * Bug histórico: `parseCSVDate` probaba siempre 'd/M/yyyy' primero, así que
 * "10/09/2026" (9 oct en el export nuevo, formato US) se leía como 10 sep.
 */
export const detectDateOrder = (samples: string[], fallback: DateOrder): DateOrder => {
  for (const raw of samples) {
    const m = SLASH_DATE.exec(String(raw ?? '').trim());
    if (!m) continue;
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a > 12 && b <= 12) return 'dmy';
    if (b > 12 && a <= 12) return 'mdy';
  }
  return fallback;
};

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** Convierte un valor de fecha (string, Date de Excel) a ISO 'YYYY-MM-DD' sin pasar por zonas horarias. */
export const parseDateWithOrder = (value: string | Date | null | undefined, order: DateOrder): string => {
  if (value === null || value === undefined || value === '') return '';
  if (value instanceof Date) {
    if (isNaN(value.getTime())) return '';
    // read-excel-file entrega las fechas a medianoche UTC.
    return value.toISOString().slice(0, 10);
  }
  const s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = SLASH_DATE.exec(s);
  if (!m) return '';
  const a = Number(m[1]);
  const b = Number(m[2]);
  const year = Number(m[3]);
  const [day, month] = order === 'dmy' ? [a, b] : [b, a];
  if (month < 1 || month > 12 || day < 1 || day > 31) return '';
  return `${year}-${pad2(month)}-${pad2(day)}`;
};

/** Compat: parser genérico (día/mes primero, formato del export antiguo en español). */
export const parseCSVDate = (dateStr: string): string => {
  if (!dateStr) return '';
  const parsed = parseDateWithOrder(dateStr, detectDateOrder([dateStr], 'dmy'));
  return parsed || dateStr;
};

// ─── Estado derivado ────────────────────────────────────────────────────────

/**
 * El formato nuevo no trae «Estado». Lo derivamos:
 *   - neto < 1            → Cancelada (p.ej. Reservación + Ajuste que la anula)
 *   - check-out ≤ hoy     → Completada
 *   - check-in ≤ hoy      → En curso (Airbnb paga 24 h después del check-in,
 *                            así que es normal ver reservas PAGADAS en curso)
 *   - futura              → Reservada
 */
export const deriveImportedStatus = (
  revenue: number,
  startDate: string,
  endDate: string,
  today: string,
): string => {
  // < 1 y no ≤ 0: los ajustes de cancelación a veces dejan centavos de redondeo
  // (HMP85WYPJ4: +636.434,25 − 636.434,20).
  if (revenue < 1) return 'Cancelada';
  if (endDate && endDate <= today) return 'Completada';
  if (startDate && startDate <= today) return 'En curso';
  return 'Reservada';
};

const localTodayISO = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

// ─── Formato antiguo (Reservaciones) ────────────────────────────────────────

const toIntOrNull = (v: string | number | undefined | null): number | null => {
  if (v === undefined || v === null || v === '') return null;
  const n = typeof v === 'number' ? v : parseInt(String(v), 10);
  return Number.isFinite(n) ? n : null;
};

export const transformRow = (row: RawAirbnbRow, order: DateOrder = 'dmy'): ParsedBooking => ({
  confirmation_code: normalizeConfirmationCode(row['Código de confirmación']),
  status: String(row['Estado'] ?? '').trim(),
  guest_name: String(row['Nombre del huésped'] ?? '').trim(),
  start_date: parseDateWithOrder(row['Fecha de inicio'] as string | Date, order),
  end_date: parseDateWithOrder(row['Hasta'] as string | Date, order),
  num_nights: typeof row['Número de noches'] === 'number'
    ? row['Número de noches']
    : parseInt(String(row['Número de noches'] ?? '0')) || 0,
  listing_name: String(row['Anuncio'] ?? '').trim(),
  revenue: cleanCurrency(row['Ingresos'] ?? '0'),
  booked_at: row['Reservado'] ? parseDateWithOrder(row['Reservado'] as string | Date, order) || null : null,
  num_adults: toIntOrNull(row['Número de adultos']),
  num_children: toIntOrNull(row['Número de niños']),
  source_format: 'airbnb_reservations',
});

const transformLegacyRows = (rows: RawAirbnbRow[]): ParsedBooking[] => {
  const samples = rows.flatMap(r => [String(r['Fecha de inicio'] ?? ''), String(r['Hasta'] ?? '')]);
  const order = detectDateOrder(samples, 'dmy');
  return rows
    .filter(r => String(r['Código de confirmación'] ?? '').trim() || String(r['Nombre del huésped'] ?? '').trim())
    .map(r => transformRow(r, order));
};

// ─── Formato nuevo (Historial de transacciones) ─────────────────────────────

type TxRow = Record<string, string>;

const TX = {
  date: 'Fecha',
  arrival: 'Llega en esta fecha',
  type: 'Tipo',
  code: 'Código de confirmación',
  bookedAt: 'Fecha de la reservación',
  start: 'Fecha de inicio',
  end: 'Fecha de finalización',
  nights: 'Noches',
  guest: 'Huésped',
  listing: 'Anuncio',
  details: 'Detalles',
  reference: 'Código de referencia',
  currency: 'Moneda',
  amount: 'Monto',
  paidOut: 'Total pagado',
  serviceFee: 'Tarifa por servicio',
  fastPayFee: 'Tarifa de Pago rápido',
  cleaningFee: 'Tarifa de limpieza',
  petFee: 'Tarifa por mascotas',
  gross: 'Ingresos brutos',
  taxes: 'Impuestos liquidados por Airbnb',
} as const;

const isTransactionsHeader = (headers: string[]): boolean =>
  headers.includes(TX.type) && headers.includes(TX.amount) && headers.includes(TX.code);

/** "Transferir a Juan Pérez, Savings 7840 (COP)" → { mask: '7840', currency: 'COP' } */
export const parsePayoutAccount = (details: string): { mask: string | null; currency: string | null } => {
  const currency = /\(([A-Z]{3})\)\s*$/.exec(details)?.[1] ?? null;
  const digits = details.match(/(\d{4})(?!.*\d{4})/);
  return { mask: digits?.[1] ?? null, currency };
};

const typeOf = (row: TxRow): string => String(row[TX.type] ?? '').trim().toLowerCase();

/** Convierte las filas del historial de transacciones a reservas + líneas de payout. */
export const parseTransactionRows = (rows: TxRow[], today: string = localTodayISO()): ParsedImport => {
  const dateSamples = rows.flatMap(r => [r[TX.date], r[TX.start], r[TX.end], r[TX.arrival]]).filter(Boolean);
  const order = detectDateOrder(dateSamples, 'mdy');
  const d = (v: string | undefined) => parseDateWithOrder(v ?? '', order);

  interface PayoutCtx {
    group: string;
    arrival: string | null;
    currency: string | null;
    total: number;
    mask: string | null;
    label: string | null;
    reference: string | null;
    itemsCop: number;
  }

  // 1) Agrupar: cada fila Payout abre un grupo con las filas siguientes.
  const ctxByIndex = new Map<number, PayoutCtx>();
  let current: PayoutCtx | null = null;
  let payoutIdx = 0;
  rows.forEach((row, i) => {
    const t = typeOf(row);
    if (t === 'payout') {
      const details = String(row[TX.details] ?? '').trim();
      const acc = parsePayoutAccount(details);
      payoutIdx++;
      current = {
        group: `${d(row[TX.date])}|${row[TX.reference] || `#${payoutIdx}`}|${acc.mask ?? ''}`,
        arrival: d(row[TX.arrival]) || null,
        currency: String(row[TX.currency] ?? '').trim() || acc.currency,
        total: parseUSNumber(row[TX.paidOut]),
        mask: acc.mask,
        label: details.replace(/^Transferir a\s*/i, '') || null,
        reference: String(row[TX.reference] ?? '').trim() || null,
        itemsCop: 0,
      };
      return;
    }
    if (current) {
      ctxByIndex.set(i, current);
      current.itemsCop += parseUSNumber(row[TX.amount]);
    }
  });

  const bookingsByCode = new Map<string, ParsedBooking>();
  const resolutions: ParsedResolution[] = [];
  const otherCredits: ParsedOtherCredit[] = [];
  const accounts = new Map<string, PayoutAccountRef>();
  const keyCount = new Map<string, number>();

  const uniqueKey = (base: string): string => {
    const n = (keyCount.get(base) ?? 0) + 1;
    keyCount.set(base, n);
    return n === 1 ? base : `${base}#${n}`;
  };

  const payoutShare = (ctx: PayoutCtx | undefined, amount: number): number | null => {
    if (!ctx) return null;
    if (!ctx.currency || ctx.currency === 'COP') return round2(amount);
    if (ctx.itemsCop === 0) return null;
    return round2((ctx.total * amount) / ctx.itemsCop);
  };

  const trackAccount = (ctx: PayoutCtx | undefined) => {
    if (!ctx?.mask) return;
    const acc = accounts.get(ctx.mask) ?? { mask: ctx.mask, label: ctx.label ?? ctx.mask, currencies: [], lines: 0 };
    acc.lines++;
    if (ctx.currency && !acc.currencies.includes(ctx.currency)) acc.currencies.push(ctx.currency);
    accounts.set(ctx.mask, acc);
  };

  rows.forEach((row, i) => {
    const t = typeOf(row);
    if (t === 'payout' || !t) return;
    const ctx = ctxByIndex.get(i);
    const code = normalizeConfirmationCode(row[TX.code]);
    const amount = parseUSNumber(row[TX.amount]);
    const date = d(row[TX.date]);
    const details = String(row[TX.details] ?? '').trim();

    if (t.startsWith('reservaci') || t.startsWith('ajuste')) {
      if (!code) return;
      const kind: ParsedPayoutLine['kind'] = t.startsWith('ajuste') ? 'adjustment' : 'reservation';
      trackAccount(ctx);
      const line: ParsedPayoutLine = {
        key: uniqueKey(`${kind}|${code}|${date}|${amount.toFixed(2)}|${ctx?.mask ?? ''}`),
        kind,
        date,
        arrival_date: ctx?.arrival ?? null,
        payout_group: ctx?.group ?? null,
        amount: round2(amount),
        gross: parseUSNumber(row[TX.gross]),
        service_fee: parseUSNumber(row[TX.serviceFee]),
        fast_pay_fee: parseUSNumber(row[TX.fastPayFee]),
        cleaning_fee: parseUSNumber(row[TX.cleaningFee]),
        pet_fee: parseUSNumber(row[TX.petFee]),
        taxes: parseUSNumber(row[TX.taxes]),
        payout_currency: ctx?.currency ?? null,
        payout_amount: payoutShare(ctx, amount),
        account_mask: ctx?.mask ?? null,
        account_label: ctx?.label ?? null,
        payout_reference: ctx?.reference ?? null,
        details: details || null,
      };

      let b = bookingsByCode.get(code);
      if (!b) {
        b = {
          confirmation_code: code,
          status: '',
          guest_name: String(row[TX.guest] ?? '').trim(),
          start_date: d(row[TX.start]),
          end_date: d(row[TX.end]),
          num_nights: parseInt(String(row[TX.nights] ?? '0'), 10) || 0,
          listing_name: String(row[TX.listing] ?? '').trim(),
          revenue: 0,
          booked_at: null,
          num_adults: null,
          num_children: null,
          source_format: 'airbnb_transactions',
          airbnb: { lines: [], gross: 0, service_fee: 0, fast_pay_fee: 0, cleaning_fee: 0, pet_fee: 0, taxes: 0 },
        };
        bookingsByCode.set(code, b);
      }
      if (kind === 'reservation') {
        const bookedAt = d(row[TX.bookedAt]);
        if (bookedAt && (!b.booked_at || bookedAt < b.booked_at)) b.booked_at = bookedAt;
        if (!b.listing_name) b.listing_name = String(row[TX.listing] ?? '').trim();
      }
      b.airbnb!.lines.push(line);
      return;
    }

    if (t.startsWith('pago de la resoluci')) {
      if (!code) return;
      trackAccount(ctx);
      const isAirCover = /aircover|reembolso/i.test(details);
      resolutions.push({
        key: uniqueKey(`resolution|${code}|${date}|${amount.toFixed(2)}|${ctx?.mask ?? ''}`),
        confirmation_code: code,
        listing_name: String(row[TX.listing] ?? '').trim(),
        guest_name: String(row[TX.guest] ?? '').trim(),
        date,
        arrival_date: ctx?.arrival ?? null,
        amount: round2(amount),
        kind: isAirCover ? 'platform_refund' : 'damage_charge',
        description: details || 'Pago de la resolución (Airbnb)',
        account_mask: ctx?.mask ?? null,
        payout_currency: ctx?.currency ?? null,
        payout_amount: payoutShare(ctx, amount),
      });
      return;
    }

    // Varios tipos de crédito u otros tipos desconocidos sin reserva
    otherCredits.push({
      date,
      description: details || String(row[TX.type] ?? ''),
      amount: round2(amount),
      currency: String(row[TX.currency] ?? '').trim() || 'COP',
    });
  });

  const bookings = [...bookingsByCode.values()].map(b => recomputeAirbnbTotals(b, today));
  return {
    format: 'airbnb_transactions',
    bookings,
    resolutions,
    otherCredits,
    accounts: [...accounts.values()].sort((a, b) => b.lines - a.lines),
  };
};

/** Recalcula ingresos, tarifas y estado de una reserva a partir de sus líneas de payout. */
export const recomputeAirbnbTotals = (b: ParsedBooking, today: string = localTodayISO()): ParsedBooking => {
  if (!b.airbnb) return b;
  const sum = (f: (l: ParsedPayoutLine) => number) => round2(b.airbnb!.lines.reduce((s, l) => s + f(l), 0));
  const revenue = sum(l => l.amount);
  return {
    ...b,
    revenue,
    status: deriveImportedStatus(revenue, b.start_date, b.end_date, today),
    airbnb: {
      ...b.airbnb,
      gross: sum(l => l.gross),
      service_fee: sum(l => l.service_fee),
      fast_pay_fee: sum(l => l.fast_pay_fee),
      cleaning_fee: sum(l => l.cleaning_fee),
      pet_fee: sum(l => l.pet_fee),
      taxes: sum(l => l.taxes),
    },
  };
};

/** Une líneas existentes (BD) con las del archivo, sin duplicar por `key`. */
export const mergePayoutLines = (
  existing: ParsedPayoutLine[],
  incoming: ParsedPayoutLine[],
): ParsedPayoutLine[] => {
  // Copias: el importador marca `payment_id` sobre estas líneas.
  const byKey = new Map(existing.map(l => [l.key, { ...l }]));
  for (const l of incoming) {
    const prev = byKey.get(l.key);
    // Conserva payment_id ya asignado; refresca el resto (p.ej. fecha de llegada).
    byKey.set(l.key, { ...l, payment_id: prev?.payment_id ?? l.payment_id ?? null });
  }
  return [...byKey.values()].sort((a, b) => a.date.localeCompare(b.date));
};

// ─── Lectura de archivos ────────────────────────────────────────────────────

const cleanHeader = (h: string): string => String(h ?? '').replace(/^\uFEFF/, '').trim();

const emptyImport = (format: ImportSourceFormat, bookings: ParsedBooking[]): ParsedImport => ({
  format, bookings, resolutions: [], otherCredits: [], accounts: [],
});

const parseCSVImport = (file: File): Promise<ParsedImport> =>
  new Promise((resolve, reject) => {
    Papa.parse<Record<string, string>>(file, {
      header: true,
      skipEmptyLines: true,
      transformHeader: cleanHeader,
      complete: (results) => {
        const headers = (results.meta.fields ?? []).map(cleanHeader);
        if (isTransactionsHeader(headers)) {
          resolve(parseTransactionRows(results.data));
        } else {
          resolve(emptyImport('airbnb_reservations', transformLegacyRows(results.data as unknown as RawAirbnbRow[])));
        }
      },
      error: reject,
    });
  });

const parseXLSXImport = async (file: File): Promise<ParsedImport> => {
  const rows = await readXlsxFile(file);
  // Algunos Excel traen filas de totales/notas encima del encabezado real
  // (p.ej. el archivo histórico tiene sumas en la fila 1): buscamos la fila
  // que contiene «Código de confirmación».
  const headerIdx = rows.findIndex(r => r.some(c => cleanHeader(String(c ?? '')) === 'Código de confirmación'));
  if (headerIdx < 0) return emptyImport('airbnb_reservations', []);
  const headers = rows[headerIdx].map(h => cleanHeader(String(h ?? '')));
  const objects = rows.slice(headerIdx + 1).map(row => {
    const obj: Record<string, string | number | Date> = {};
    headers.forEach((h, i) => {
      if (!h) return;
      const v = row[i];
      obj[h] = v === null || v === undefined ? '' : (typeof v === 'number' || v instanceof Date ? v : String(v));
    });
    return obj;
  });
  if (isTransactionsHeader(headers)) {
    const asText = objects.map(o => Object.fromEntries(Object.entries(o).map(([k, v]) => [
      k, v instanceof Date ? `${pad2(v.getUTCMonth() + 1)}/${pad2(v.getUTCDate())}/${v.getUTCFullYear()}` : String(v),
    ])));
    return parseTransactionRows(asText);
  }
  return emptyImport('airbnb_reservations', transformLegacyRows(objects as unknown as RawAirbnbRow[]));
};

/** Lee un CSV/XLSX de Airbnb (cualquiera de las dos plantillas). */
export const parseAirbnbImport = (file: File): Promise<ParsedImport> => {
  const ext = file.name.split('.').pop()?.toLowerCase();
  if (ext === 'xlsx' || ext === 'xls') return parseXLSXImport(file);
  return parseCSVImport(file);
};

/** Compat: sólo las reservas. */
export const parseAirbnbFile = async (file: File): Promise<ParsedBooking[]> =>
  (await parseAirbnbImport(file)).bookings;

export const parseCSVFile = parseAirbnbFile;
export const parseXLSXFile = parseAirbnbFile;

// ── Conflict detection ────────────────────────────────────────────────────────

export interface ConflictEntry {
  id: string;
  type: 'within_file' | 'with_db';
  listingName: string;
  incoming: ParsedBooking;
  opponent: {
    confirmation_code: string;
    guest_name: string | null;
    start_date: string;
    end_date: string;
    num_nights: number;
    source: 'file' | 'db';
  };
}

export type ConflictAction = 'skip' | 'import' | 'import_opponent';
export type ConflictResolutions = Record<string, ConflictAction>;

// ── Duplicate detection (same confirmation_code) ──────────────────────────────

export interface DuplicateExisting {
  /** id en BD (sólo para with_db / similar_db). */
  id?: string;
  confirmation_code: string;
  status: string;
  guest_name: string | null;
  start_date: string;
  end_date: string;
  num_nights: number;
  listing_name: string;
  revenue: number;
  has_payout?: boolean;
  has_notes?: boolean;
  source: 'file' | 'db';
  /** Reference to the original ParsedBooking — only set for within_file duplicates. */
  _fileRef?: ParsedBooking;
}

export interface DuplicateEntry {
  id: string;
  confirmation_code: string;
  /**
   * - within_file: mismo código repetido en el archivo
   * - with_db:     el código ya existe en la BD
   * - similar_db:  código DISTINTO pero misma propiedad + mismas fechas
   *                (reserva creada a mano o con el código mal escrito).
   *                Antes se insertaba en silencio → duplicado «Sin verificar».
   */
  type: 'within_file' | 'with_db' | 'similar_db';
  incoming: ParsedBooking;
  existing: DuplicateExisting;
  differingFields: string[];
}

/**
 * - use_incoming / keep_existing / merge: para mismo código
 * - link_existing: (similar_db) la reserva existente adopta el código del
 *   archivo y se actualiza — conserva aseo, pagos, notas, etc.
 * - import_new:    (similar_db) crear igualmente una reserva nueva
 */
export type DuplicateAction = 'use_incoming' | 'keep_existing' | 'merge' | 'link_existing' | 'import_new';
export type DuplicateResolutions = Record<string, DuplicateAction>;

/**
 * Builds a merged booking for the 'merge' duplicate action.
 * `incomingFields` lists which fields should come from `incoming`;
 * all other comparable fields are taken from `existing`.
 */
export const buildMergedBooking = (
  incoming: ParsedBooking,
  existing: DuplicateExisting,
  incomingFields: string[],
): ParsedBooking => {
  const merged: ParsedBooking = { ...incoming };
  const incomingSet = new Set(incomingFields);
  const comparableFields = ['status', 'guest_name', 'start_date', 'end_date', 'num_nights', 'listing_name', 'revenue'] as const;
  for (const field of comparableFields) {
    if (!incomingSet.has(field)) {
      const exVal = existing[field as keyof typeof existing];
      if (exVal !== undefined) {
        (merged as unknown as Record<string, unknown>)[field] = exVal;
      }
    }
  }
  return merged;
};

const DUPLICATE_COMPARE_FIELDS = ['status', 'guest_name', 'start_date', 'end_date', 'num_nights', 'listing_name', 'revenue'] as const;

/**
 * Finds rows within a single file that share the same confirmation_code.
 * Returns ONE entry per duplicated code: first occurrence = "existing", last = "incoming".
 * (En el formato de transacciones las filas ya vienen agrupadas por código,
 *  así que aquí sólo aparecen duplicados del formato antiguo.)
 */
export const detectWithinFileDuplicates = (bookings: ParsedBooking[]): DuplicateEntry[] => {
  const firstSeen = new Map<string, ParsedBooking>();
  const lastSeen = new Map<string, ParsedBooking>();

  for (const b of bookings) {
    if (!b.confirmation_code) continue;
    if (!firstSeen.has(b.confirmation_code)) firstSeen.set(b.confirmation_code, b);
    lastSeen.set(b.confirmation_code, b);
  }

  const duplicates: DuplicateEntry[] = [];
  for (const [code, last] of lastSeen.entries()) {
    const first = firstSeen.get(code)!;
    if (first === last) continue;

    const differingFields = DUPLICATE_COMPARE_FIELDS.filter(
      f => String(last[f] ?? '') !== String(first[f] ?? ''),
    );

    duplicates.push({
      id: `file-dup-${code}`,
      confirmation_code: code,
      type: 'within_file',
      incoming: last,
      existing: {
        confirmation_code: first.confirmation_code,
        status: first.status,
        guest_name: first.guest_name,
        start_date: first.start_date,
        end_date: first.end_date,
        num_nights: first.num_nights,
        listing_name: first.listing_name,
        revenue: first.revenue,
        source: 'file',
        _fileRef: first,
      },
      differingFields,
    });
  }

  return duplicates;
};

/** True iff date ranges [s1,e1) and [s2,e2) overlap. Back-to-back (s1===e2) is NOT an overlap. */
export const datesOverlap = (s1: string, e1: string, s2: string, e2: string): boolean =>
  s1 < e2 && s2 < e1;

/** Detects bookings within the same listing that have overlapping dates.
 *  Cancelled bookings are excluded. Returns ONE entry per conflicting pair. */
export const detectWithinFileConflicts = (bookings: ParsedBooking[]): ConflictEntry[] => {
  const byListing = new Map<string, ParsedBooking[]>();
  for (const b of bookings) {
    // Cancelled bookings don't occupy dates — skip them
    if (b.status?.toLowerCase().includes('cancel')) continue;
    const key = b.listing_name || '__no_listing__';
    const list = byListing.get(key) ?? [];
    list.push(b);
    byListing.set(key, list);
  }

  const conflicts: ConflictEntry[] = [];
  for (const [listingName, rows] of byListing.entries()) {
    for (let i = 0; i < rows.length; i++) {
      for (let j = i + 1; j < rows.length; j++) {
        const a = rows[i], b = rows[j];
        if (!a.start_date || !a.end_date || !b.start_date || !b.end_date) continue;
        if (a.confirmation_code && a.confirmation_code === b.confirmation_code) continue;
        if (!datesOverlap(a.start_date, a.end_date, b.start_date, b.end_date)) continue;

        // ONE entry per pair: a is the "incoming" side, b is the "opponent"
        conflicts.push({
          id: `file-${a.confirmation_code}-${b.confirmation_code}`,
          type: 'within_file',
          listingName,
          incoming: a,
          opponent: {
            confirmation_code: b.confirmation_code,
            guest_name: b.guest_name,
            start_date: b.start_date,
            end_date: b.end_date,
            num_nights: b.num_nights,
            source: 'file' as const,
          },
        });
      }
    }
  }
  return conflicts;
};
