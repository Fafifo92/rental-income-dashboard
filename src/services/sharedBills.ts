import { supabase } from '@/lib/supabase/client';
import type { SharedBillRow, VendorPropertyRow, VendorRow, ExpenseRow } from '@/types/database';
import type { ServiceResult } from './vendors';
import { listVendorProperties, computeShares } from './vendorProperties';
import { currentYearMonth, yearMonthRange } from './recurringPeriods';
import { isDemoMode } from '@/lib/demoMode';
import { demoBlockWrite, demoWriteBlockedResult } from '@/lib/demoGuard';

/**
 * Crea una factura compartida + N expenses (uno por propiedad cubierta),
 * divididos según share_percent. Todo en una sola transacción "manual":
 * si falla la creación de algún expense, se hace rollback borrando lo creado.
 */
export const createSharedBill = async (args: {
  vendorId: string;
  yearMonth: string;
  totalAmount: number;
  paidDate: string;
  bankAccountId: string | null;
  category: string;
  notes: string | null;
  /** Si se provee, fuerza estos montos por propiedad (ignora computeShares).
   *  Útil para vendors con monto variable (luz, gas) donde el usuario
   *  ingresa exactamente cuánto le tocó a cada apto. La suma debe
   *  coincidir con totalAmount (validado en cliente). */
  perPropertyAmounts?: Map<string, number> | null;
}): Promise<ServiceResult<SharedBillRow>> => {
  if (demoBlockWrite('crear factura compartida')) return demoWriteBlockedResult<SharedBillRow>();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { data: null, error: 'No autenticado' };

  const vpRes = await listVendorProperties(args.vendorId);
  if (!vpRes.data) return { data: null, error: vpRes.error };
  const vps = vpRes.data;
  if (vps.length === 0) {
    return { data: null, error: 'Este proveedor no tiene propiedades asignadas. Configúralo en /vendors.' };
  }

  const { data: bill, error: billErr } = await supabase
    .from('shared_bills')
    .insert({
      vendor_id: args.vendorId,
      year_month: args.yearMonth,
      total_amount: args.totalAmount,
      paid_date: args.paidDate,
      bank_account_id: args.bankAccountId,
      category: args.category,
      notes: args.notes,
    })
    .select()
    .single();
  if (billErr || !bill) return { data: null, error: billErr?.message ?? 'No se pudo crear la factura' };

  // Carga el vendor para inferir la subcategory canónica del expense y
  // construir una descripción enriquecida (nombre proveedor + periodo).
  const { data: vendor } = await supabase
    .from('vendors')
    .select('kind, name')
    .eq('id', args.vendorId)
    .single();
  const meta = vendorExpenseMeta(vendor, args.yearMonth);
  const subcategoryFromVendor = meta.subcategory;
  const richDescription = args.notes ? `${meta.description} · ${args.notes}` : meta.description;

  const shares = args.perPropertyAmounts && args.perPropertyAmounts.size > 0
    ? args.perPropertyAmounts
    : computeShares(args.totalAmount, vps);
  const expensesPayload = [...shares.entries()].map(([propertyId, amount]) => ({
    owner_id:         user.id,
    property_id:      propertyId,
    category:         args.category,
    type:             'fixed' as const,
    amount,
    currency:         'COP',
    date:             args.paidDate,
    description:      richDescription,
    status:           'paid' as const,
    bank_account_id:  args.bankAccountId,
    vendor:           null,
    person_in_charge: null,
    booking_id:       null,
    adjustment_id:    null,
    vendor_id:        args.vendorId,
    shared_bill_id:   (bill as SharedBillRow).id,
    subcategory:      subcategoryFromVendor,
    expense_group_id: null,
  }));

  const { error: expErr } = await supabase.from('expenses').insert(expensesPayload);
  if (expErr) {
    await supabase.from('shared_bills').delete().eq('id', (bill as SharedBillRow).id);
    return { data: null, error: `Factura creada pero fallaron los gastos: ${expErr.message}` };
  }

  return { data: bill as SharedBillRow, error: null };
};

const KIND_TO_SUBCATEGORY: Record<string, string | null> = {
  utility:          'utilities',
  admin:            'administration',
  business_service: 'administration',
  tax:              'administration',
  insurance:        'administration',
  maintenance:      'maintenance',
  other:            null,
  cleaner:          'cleaning',
};

const KIND_LABEL: Record<string, string> = {
  utility:          'Servicios públicos',
  admin:            'Administración',
  business_service: 'Plataforma / SaaS',
  tax:              'Predial / Impuestos',
  insurance:        'Seguro',
  maintenance:      'Mantenimiento',
  cleaner:          'Aseo',
  other:            'Otros',
};

/** Subcategoría y descripción de los gastos que genera el pago a un proveedor. */
export const vendorExpenseMeta = (
  vendor: { kind?: string | null; name?: string | null } | null | undefined,
  yearMonth: string,
): { subcategory: string | null; description: string } => {
  const [y, m] = yearMonth.split('-');
  const months = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const ymLabel = y && m ? `${months[Number(m) - 1]} ${y.slice(2)}` : yearMonth;
  const kind = vendor?.kind ?? null;
  return {
    subcategory: kind ? (KIND_TO_SUBCATEGORY[kind] ?? null) : null,
    // "Pago proveedor · Servicios públicos · Cens · ene 26"
    description: ['Pago proveedor', kind ? (KIND_LABEL[kind] ?? kind) : null, vendor?.name, ymLabel].filter(Boolean).join(' · '),
  };
};

const missingRpc = (msg: string | undefined, fn: string): boolean =>
  !!msg && (msg.includes(fn) || /could not find the function/i.test(msg));

/**
 * Paga una o varias cuentas (apartamentos) de un proveedor en un mes. Si la
 * factura del mes ya existe, las agrega (pagos en días distintos); si no, la
 * crea. Un gasto por apartamento. Requiere migration_061; sin ella sólo se
 * puede pagar el mes completo de una vez (flujo anterior).
 */
export const payVendorAccounts = async (args: {
  vendorId: string;
  yearMonth: string;
  paidDate: string;
  bankAccountId: string | null;
  category: string;
  notes: string | null;
  lines: Array<{ propertyId: string; amount: number }>;
}): Promise<ServiceResult<{ billId: string; paid: number }>> => {
  if (demoBlockWrite('pagar proveedor')) return demoWriteBlockedResult<{ billId: string; paid: number }>();
  if (args.lines.length === 0) return { data: null, error: 'Elige al menos un apartamento a pagar.' };
  const { data: vendor } = await supabase.from('vendors').select('kind, name').eq('id', args.vendorId).single();
  const meta = vendorExpenseMeta(vendor, args.yearMonth);
  // Llamada en línea: supabase.rpc necesita su `this` (ver mergeVendors).
  const { data, error } = await (supabase.rpc as unknown as (
    fn: string, params: Record<string, unknown>,
  ) => Promise<{ data: { bill_id: string; paid: number } | null; error: { message: string } | null }>)('rpc_pay_vendor_accounts', {
    p_vendor_id: args.vendorId,
    p_year_month: args.yearMonth,
    p_paid_date: args.paidDate,
    p_bank_account_id: args.bankAccountId,
    p_category: args.category,
    p_subcategory: meta.subcategory,
    p_description: meta.description,
    p_notes: args.notes,
    p_lines: args.lines.map(l => ({ property_id: l.propertyId, amount: l.amount })),
  });
  if (error) {
    if (missingRpc(error.message, 'rpc_pay_vendor_accounts')) {
      // BD sin migration_061: flujo anterior (factura completa de una vez).
      const legacy = await createSharedBill({
        vendorId: args.vendorId,
        yearMonth: args.yearMonth,
        totalAmount: args.lines.reduce((s, l) => s + l.amount, 0),
        paidDate: args.paidDate,
        bankAccountId: args.bankAccountId,
        category: args.category,
        notes: args.notes,
        perPropertyAmounts: new Map(args.lines.map(l => [l.propertyId, l.amount])),
      });
      if (legacy.error || !legacy.data) {
        return { data: null, error: `${legacy.error ?? 'Error'} — para pagar apartamento por apartamento aplica supabase/migration_061_vendor_accounts.sql.` };
      }
      return { data: { billId: legacy.data.id, paid: args.lines.length }, error: null };
    }
    return { data: null, error: error.message };
  }
  return { data: { billId: data?.bill_id ?? '', paid: data?.paid ?? 0 }, error: null };
};

/** Anula el pago de UNA cuenta (su gasto) y recalcula la factura del mes. */
export const unpayVendorAccount = async (expenseId: string): Promise<ServiceResult<true>> => {
  if (demoBlockWrite('anular pago')) return demoWriteBlockedResult<true>();
  const { error } = await (supabase.rpc as unknown as (
    fn: string, params: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message: string } | null }>)('rpc_unpay_vendor_account', { p_expense_id: expenseId });
  if (error) {
    return {
      data: null,
      error: missingRpc(error.message, 'rpc_unpay_vendor_account')
        ? 'Para anular el pago de un solo apartamento aplica supabase/migration_061_vendor_accounts.sql (o anula la factura completa).'
        : error.message,
    };
  }
  return { data: true, error: null };
};

export interface BillPayment {
  expenseId: string;
  billId: string;
  propertyId: string | null;
  amount: number;
  date: string;
  bankAccountId: string | null;
}

/** Pagos (gastos) de cada factura: qué apartamentos ya se pagaron. */
export const listBillPayments = async (
  billIds: string[],
): Promise<ServiceResult<Map<string, BillPayment[]>>> => {
  const out = new Map<string, BillPayment[]>();
  if (isDemoMode() || billIds.length === 0) return { data: out, error: null };
  for (let i = 0; i < billIds.length; i += 150) {
    const { data, error } = await supabase
      .from('expenses')
      .select('id, shared_bill_id, property_id, amount, date, bank_account_id')
      .in('shared_bill_id', billIds.slice(i, i + 150));
    if (error) return { data: null, error: error.message };
    for (const e of data ?? []) {
      if (!e.shared_bill_id) continue;
      const arr = out.get(e.shared_bill_id) ?? [];
      arr.push({
        expenseId: e.id, billId: e.shared_bill_id, propertyId: e.property_id,
        amount: Number(e.amount), date: e.date, bankAccountId: e.bank_account_id,
      });
      out.set(e.shared_bill_id, arr);
    }
  }
  return { data: out, error: null };
};

export const listSharedBills = async (
  vendorId?: string,
): Promise<ServiceResult<SharedBillRow[]>> => {
  if (isDemoMode()) return { data: [], error: null };
  let q = supabase.from('shared_bills').select('*').order('year_month', { ascending: false });
  if (vendorId) q = q.eq('vendor_id', vendorId);
  const { data, error } = await q;
  if (error) return { data: null, error: error.message };
  return { data: (data ?? []) as SharedBillRow[], error: null };
};

export const deleteSharedBill = async (id: string): Promise<ServiceResult<true>> => {
  if (demoBlockWrite('eliminar factura compartida')) return demoWriteBlockedResult<true>();
  // Los expenses vinculados quedan con shared_bill_id=NULL por ON DELETE SET NULL.
  // Decisión: borrar la factura compartida borra también los expenses asociados,
  // porque son derivados (no tenían vida propia).
  const { error: delExp } = await supabase.from('expenses').delete().eq('shared_bill_id', id);
  if (delExp) return { data: null, error: delExp.message };
  const { error } = await supabase.from('shared_bills').delete().eq('id', id);
  if (error) return { data: null, error: error.message };
  return { data: true, error: null };
};

/** Expenses derivados de una factura compartida (uno por propiedad). */
export const listSharedBillExpenses = async (
  billId: string,
): Promise<ServiceResult<ExpenseRow[]>> => {
  if (isDemoMode()) return { data: [], error: null };
  const { data, error } = await supabase
    .from('expenses')
    .select('*')
    .eq('shared_bill_id', billId);
  if (error) return { data: null, error: error.message };
  return { data: (data ?? []) as ExpenseRow[], error: null };
};

/**
 * Facturas compartidas pendientes:
 * Para cada vendor activo (no cleaner) con propiedades asignadas y default_amount > 0,
 * por cada mes en [now-monthsBack, now] donde NO exista shared_bill,
 * generamos un PendingSharedBill con estimatedAmount = default_amount.
 * Solo se considera "pendiente" desde el mes en que el vendor adquirió propiedades
 * (o desde la fecha más antigua si no hay rastro: empezamos desde monthsBack).
 */
export type PendingSharedBill = {
  vendor: VendorRow;
  yearMonth: string;
  /** Apartamentos que FALTAN por pagar ese mes. */
  propertiesCount: number;
  propertyIds: string[];
  propertyNames: string[];
  estimatedAmount: number;
  isCurrentMonth: boolean;
  /** Apartamentos ya pagados ese mes (pago parcial). */
  paidCount?: number;
};

export const listPendingSharedBills = async (
  monthsBack = 6,
): Promise<ServiceResult<PendingSharedBill[]>> => {
  if (isDemoMode()) return { data: [], error: null };
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { data: null, error: 'No autenticado' };

  const [vRes, vpRes, billsRes, propRes] = await Promise.all([
    supabase.from('vendors').select('*').eq('owner_id', user.id).eq('active', true),
    supabase.from('vendor_properties').select('*'),
    supabase.from('shared_bills').select('id, vendor_id, year_month'),
    supabase.from('properties').select('id, name').eq('owner_id', user.id),
  ]);
  if (vRes.error)     return { data: null, error: vRes.error.message };
  if (vpRes.error)    return { data: null, error: vpRes.error.message };
  if (billsRes.error) return { data: null, error: billsRes.error.message };

  const vendors = (vRes.data  ?? []) as VendorRow[];
  const vps     = (vpRes.data ?? []) as VendorPropertyRow[];
  const bills = (billsRes.data ?? []) as Array<{ id: string; vendor_id: string; year_month: string }>;
  const billByKey = new Map(bills.map(b => [`${b.vendor_id}::${b.year_month}`, b.id]));
  // Apartamentos ya pagados en cada factura (para meses pagados a medias)
  const paymentsRes = await listBillPayments(bills.map(b => b.id));
  const paidPropsByBill = new Map<string, Set<string>>();
  for (const [billId, pays] of paymentsRes.data ?? new Map<string, BillPayment[]>()) {
    paidPropsByBill.set(billId, new Set(pays.map(x => x.propertyId).filter((x): x is string => !!x)));
  }
  const propNameMap = new Map<string, string>(
    ((propRes.data ?? []) as { id: string; name: string }[]).map(p => [p.id, p.name]),
  );

  const vpsByVendor = new Map<string, VendorPropertyRow[]>();
  for (const vp of vps) {
    const arr = vpsByVendor.get(vp.vendor_id) ?? [];
    arr.push(vp);
    vpsByVendor.set(vp.vendor_id, arr);
  }

  const nowYm = currentYearMonth();
  const [cy, cm] = nowYm.split('-').map(Number);
  let sy = cy, sm = cm - monthsBack;
  while (sm <= 0) { sm += 12; sy -= 1; }
  const fromYm = `${sy}-${String(sm).padStart(2, '0')}`;
  const months = yearMonthRange(fromYm, nowYm);

  const out: PendingSharedBill[] = [];
  for (const v of vendors) {
    if (v.kind === 'cleaner') continue;
    const props = vpsByVendor.get(v.id) ?? [];
    if (props.length === 0) continue;
    const estimated = Number(v.default_amount ?? 0);
    if (estimated <= 0) continue;

    for (const ym of months) {
      // No generar periodos previos a start_year_month si el vendor lo define.
      const start = (v as VendorRow & { start_year_month?: string | null }).start_year_month;
      if (start && ym < start) continue;
      const billId = billByKey.get(`${v.id}::${ym}`);
      let pending = props;
      if (billId) {
        const paid = paidPropsByBill.get(billId);
        // Factura sin detalle por apartamento (flujo anterior) = mes completo pagado
        if (!paid || paid.size === 0) continue;
        pending = props.filter(vp => !paid.has(vp.property_id));
        if (pending.length === 0) continue;
      }
      const perAccount = (vp: VendorPropertyRow) => Number(vp.fixed_amount ?? 0) || estimated / props.length;
      out.push({
        vendor: v,
        yearMonth: ym,
        propertiesCount: pending.length,
        propertyIds: pending.map(vp => vp.property_id),
        propertyNames: pending.map(vp => propNameMap.get(vp.property_id) ?? vp.property_id),
        estimatedAmount: billId ? Math.round(pending.reduce((s, vp) => s + perAccount(vp), 0)) : estimated,
        isCurrentMonth: ym === nowYm,
        paidCount: props.length - pending.length,
      });
    }
  }

  out.sort((a, b) => a.yearMonth.localeCompare(b.yearMonth) || a.vendor.name.localeCompare(b.vendor.name));
  return { data: out, error: null };
};
