import { useCallback, useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import {
  type BankAccountRow, type VendorRow, type VendorPropertyRow, type PropertyRow, type SharedBillRow,
  EXPENSE_CATEGORIES,
} from '@/types/database';
import { listVendorProperties, computeShares } from '@/services/vendorProperties';
import { wasManagedInMonth } from '@/lib/propertyStatus';
import { listProperties } from '@/services/properties';
import {
  payVendorAccounts, unpayVendorAccount, listSharedBills, listBillPayments, deleteSharedBill,
  type BillPayment,
} from '@/services/sharedBills';
import { formatCurrency } from '@/lib/utils';
import { formatDateDisplay } from '@/lib/dateUtils';
import { makeBackdropHandlers } from '@/lib/useBackdropClose';
import { addMoney } from '@/lib/money';
import { toast } from '@/lib/toast';
import MoneyInput from '@/components/MoneyInput';

const ymLabel = (ym: string): string => {
  const [y, m] = ym.split('-');
  const names = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  return `${names[Number(m) - 1]} ${y.slice(2)}`;
};

const CATEGORIES = EXPENSE_CATEGORIES;

/**
 * Pago mensual de un proveedor.
 *
 * - «Por apartamento»: cada cuenta (apartamento) tiene su propia factura y
 *   referencia; se pagan todas o sólo algunas, en días distintos si hace
 *   falta. Las ya pagadas aparecen marcadas y se pueden anular una a una.
 * - «Factura única repartida»: un solo total que se reparte entre los
 *   apartamentos (p.ej. un internet compartido).
 */
export default function SharedBillPayModal({
  vendor, yearMonth, estimatedAmount, banks, onClose, onSaved,
}: {
  vendor: VendorRow;
  yearMonth: string;
  estimatedAmount: number;
  banks: BankAccountRow[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [vps, setVps] = useState<VendorPropertyRow[]>([]);
  const [properties, setProperties] = useState<PropertyRow[]>([]);
  const [bill, setBill] = useState<SharedBillRow | null>(null);
  const [payments, setPayments] = useState<BillPayment[]>([]);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<'accounts' | 'split'>(vendor.is_variable ? 'accounts' : 'split');
  const [amount, setAmount] = useState<number | null>(estimatedAmount || null);
  const [perProp, setPerProp] = useState<Record<string, number | null>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [date, setDate] = useState(() => {
    const [y, m] = yearMonth.split('-').map(Number);
    const today = new Date();
    const day = (today.getFullYear() === y && today.getMonth() + 1 === m)
      ? today.getDate()
      : new Date(y, m, 0).getDate();
    return `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  });
  const [bankId, setBankId] = useState<string>('');
  const [category, setCategory] = useState<string>(() => {
    if (vendor.kind === 'utility') return 'Servicios públicos';
    if (vendor.kind === 'admin') return 'Administración';
    if (vendor.kind === 'maintenance') return 'Mantenimiento';
    if (vendor.kind === 'insurance') return 'Administración';
    return 'Otros';
  });
  const [notes, setNotes] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [working, setWorking] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [vpRes, pRes, bRes] = await Promise.all([
      listVendorProperties(vendor.id),
      listProperties(),
      listSharedBills(vendor.id),
    ]);
    const archivedIds = new Set((pRes.data ?? []).filter(p => !wasManagedInMonth(p, yearMonth)).map(p => p.id));
    const accounts = (vpRes.data ?? []).filter(vp => !archivedIds.has(vp.property_id));
    setVps(accounts);
    if (pRes.data) setProperties(pRes.data);
    const monthBill = (bRes.data ?? []).find(b => b.year_month === yearMonth) ?? null;
    setBill(monthBill);
    let pays: BillPayment[] = [];
    if (monthBill) {
      const payRes = await listBillPayments([monthBill.id]);
      pays = payRes.data?.get(monthBill.id) ?? [];
    }
    setPayments(pays);
    const paidIds = new Set(pays.map(p => p.propertyId));
    // Monto típico por cuenta: el fijo de la cuenta, o el estimado repartido
    const typical = (vp: VendorPropertyRow) =>
      vp.fixed_amount != null ? Number(vp.fixed_amount) : (estimatedAmount > 0 ? Math.round(estimatedAmount / Math.max(1, accounts.length)) : null);
    setPerProp(prev => {
      const next: Record<string, number | null> = { ...prev };
      for (const vp of accounts) if (!(vp.property_id in next)) next[vp.property_id] = typical(vp);
      return next;
    });
    setSelected(new Set(accounts.filter(vp => !paidIds.has(vp.property_id)).map(vp => vp.property_id)));
    if (monthBill || accounts.length === 1) setMode('accounts');
    setLoading(false);
  }, [vendor.id, yearMonth, estimatedAmount]);

  useEffect(() => { load(); }, [load]);

  const propName = (id: string | null) => (id ? properties.find(p => p.id === id)?.name ?? id.slice(0, 8) : '—');
  const paidByProp = useMemo(() => new Map(payments.map(p => [p.propertyId, p])), [payments]);
  const pendingVps = vps.filter(vp => !paidByProp.has(vp.property_id));
  // Factura registrada con el flujo anterior (sin detalle por apartamento) = mes completo
  const legacyFullBill = !!bill && payments.length === 0;

  const selectedSum = useMemo(
    () => addMoney(...pendingVps.filter(vp => selected.has(vp.property_id)).map(vp => perProp[vp.property_id] ?? 0)),
    [pendingVps, selected, perProp],
  );
  const preview = useMemo(
    () => (mode === 'split' ? computeShares(amount ?? 0, vps) : new Map<string, number>()),
    [mode, amount, vps],
  );

  const toggle = (id: string) => setSelected(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const handleSave = async () => {
    setErr(null);
    if (!date) { setErr('Fecha requerida.'); return; }
    if (!bankId) { setErr('Indica de qué cuenta bancaria salió el dinero.'); return; }
    let lines: Array<{ propertyId: string; amount: number }>;
    if (mode === 'split') {
      if ((amount ?? 0) <= 0) { setErr('El monto total debe ser mayor a 0.'); return; }
      lines = [...preview.entries()].map(([propertyId, a]) => ({ propertyId, amount: a })).filter(l => l.amount > 0);
    } else {
      const chosen = pendingVps.filter(vp => selected.has(vp.property_id));
      if (chosen.length === 0) { setErr('Marca al menos un apartamento a pagar.'); return; }
      for (const vp of chosen) {
        const v = perProp[vp.property_id];
        if (v == null || !Number.isFinite(v) || v <= 0) { setErr(`Falta el monto de «${propName(vp.property_id)}».`); return; }
      }
      lines = chosen.map(vp => ({ propertyId: vp.property_id, amount: perProp[vp.property_id] as number }));
    }
    setSaving(true);
    let res: Awaited<ReturnType<typeof payVendorAccounts>>;
    try {
      res = await payVendorAccounts({
        vendorId: vendor.id, yearMonth, paidDate: date, bankAccountId: bankId,
        category, notes: notes.trim() || null, lines,
      });
    } catch (e) {
      res = { data: null, error: e instanceof Error ? e.message : String(e) };
    } finally {
      setSaving(false);
    }
    if (res.error) { setErr(res.error); return; }
    toast.success(`${res.data?.paid ?? lines.length} apartamento(s) pagado(s) · ${vendor.name} ${ymLabel(yearMonth)}`);
    window.dispatchEvent(new CustomEvent('recurring-period-changed'));
    onSaved();
  };

  const handleUnpay = async (p: BillPayment) => {
    if (!confirm(`¿Anular el pago de «${propName(p.propertyId)}» (${formatCurrency(p.amount)})? Se borra su gasto.`)) return;
    setWorking(p.expenseId);
    let res: Awaited<ReturnType<typeof unpayVendorAccount>>;
    try {
      res = await unpayVendorAccount(p.expenseId);
    } catch (e) {
      res = { data: null, error: e instanceof Error ? e.message : String(e) };
    } finally {
      setWorking(null);
    }
    if (res.error) { toast.error(res.error); return; }
    window.dispatchEvent(new CustomEvent('recurring-period-changed'));
    await load();
  };

  const handleDeleteMonth = async () => {
    if (!bill) return;
    if (!confirm(`¿Anular TODO el pago de ${vendor.name} en ${ymLabel(yearMonth)} (${formatCurrency(Number(bill.total_amount))})? Se borran sus gastos.`)) return;
    setWorking('bill');
    const res = await deleteSharedBill(bill.id);
    setWorking(null);
    if (res.error) { toast.error(res.error); return; }
    window.dispatchEvent(new CustomEvent('recurring-period-changed'));
    onSaved();
  };

  const allPaid = !loading && (legacyFullBill || (vps.length > 0 && pendingVps.length === 0));

  return (
    <motion.div
      className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      {...makeBackdropHandlers(onClose)}
    >
      <motion.div
        initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }}
        onClick={e => e.stopPropagation()}
        onMouseDown={e => e.stopPropagation()}
        onMouseUp={e => e.stopPropagation()}
        className="bg-white rounded-2xl shadow-2xl w-full max-w-xl p-6 max-h-[calc(100dvh-2rem)] overflow-y-auto"
      >
        <h3 className="text-xl font-bold text-slate-800 mb-1">Pagar {vendor.name}</h3>
        <p className="text-sm text-slate-500 mb-4">
          {ymLabel(yearMonth)} · {vps.length} apartamento{vps.length !== 1 ? 's' : ''}
          {payments.length > 0 && (
            <span className="ml-2 text-[10px] uppercase tracking-wider bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full">
              {payments.length}/{vps.length} pagado{payments.length !== 1 ? 's' : ''}
            </span>
          )}
        </p>

        {err && <p className="text-xs text-red-600 mb-3 bg-red-50 border border-red-200 p-2 rounded">{err}</p>}

        {loading ? (
          <div className="space-y-2">{[0, 1, 2].map(i => <div key={i} className="h-10 bg-slate-100 rounded animate-pulse" />)}</div>
        ) : vps.length === 0 ? (
          <p className="text-sm text-slate-500">Este proveedor no tiene apartamentos asignados. Edítalo en /vendors y marca sus apartamentos.</p>
        ) : (
          <div className="space-y-4">
            {/* Modo */}
            {!bill && vps.length > 1 && (
              <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden" role="group" aria-label="Cómo se paga">
                {([['accounts', 'Por apartamento (cada uno su factura)'], ['split', 'Factura única repartida']] as const).map(([m, label]) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={mode === m}
                    onClick={() => setMode(m)}
                    className={`px-3 py-1.5 text-xs font-semibold ${mode === m ? 'bg-slate-800 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}

            {legacyFullBill ? (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
                Mes pagado: {formatCurrency(Number(bill!.total_amount))} el {formatDateDisplay(bill!.paid_date)}.
              </div>
            ) : mode === 'accounts' ? (
              <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-72 overflow-y-auto">
                {vps.map(vp => {
                  const paid = paidByProp.get(vp.property_id);
                  const ref = vp.reference_code?.trim();
                  return (
                    <div key={vp.property_id} className={`flex items-center gap-2 px-3 py-2 ${paid ? 'bg-emerald-50/50' : ''}`}>
                      {paid ? (
                        <span className="w-4 text-emerald-600 text-sm" aria-label="Pagado">✓</span>
                      ) : (
                        <input
                          type="checkbox"
                          checked={selected.has(vp.property_id)}
                          onChange={() => toggle(vp.property_id)}
                          aria-label={`Pagar ${propName(vp.property_id)}`}
                          className="w-4 h-4"
                        />
                      )}
                      <div className="flex-1 min-w-0">
                        <p className="text-sm text-slate-700 truncate">{propName(vp.property_id)}</p>
                        <p className="text-[11px] text-slate-400 font-mono truncate">{ref || 'sin referencia'}</p>
                      </div>
                      {paid ? (
                        <div className="text-right">
                          <p className="text-sm font-semibold text-emerald-700">{formatCurrency(paid.amount)}</p>
                          <p className="text-[10px] text-slate-400">
                            {formatDateDisplay(paid.date)} ·{' '}
                            <button
                              type="button"
                              disabled={working === paid.expenseId}
                              onClick={() => handleUnpay(paid)}
                              className="text-rose-600 hover:underline disabled:opacity-50"
                            >
                              anular
                            </button>
                          </p>
                        </div>
                      ) : (
                        <MoneyInput
                          value={perProp[vp.property_id] ?? null}
                          onChange={v => setPerProp(p => ({ ...p, [vp.property_id]: v }))}
                          placeholder="0"
                          className="w-36"
                          inputClassName="text-right"
                        />
                      )}
                    </div>
                  );
                })}
                {pendingVps.length > 0 && (
                  <div className="flex justify-between items-center px-3 py-2 bg-slate-50 font-semibold text-sm">
                    <span className="text-slate-700">A pagar ahora ({pendingVps.filter(vp => selected.has(vp.property_id)).length})</span>
                    <span className="text-slate-900">{formatCurrency(selectedSum)}</span>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Monto total de la factura</label>
                  <MoneyInput value={amount} onChange={setAmount} />
                  {estimatedAmount > 0 && <p className="text-[11px] text-slate-500 mt-1">Estimado: {formatCurrency(estimatedAmount)}</p>}
                </div>
                <ul className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-40 overflow-y-auto">
                  {vps.map(vp => (
                    <li key={vp.property_id} className="flex justify-between items-center px-3 py-1.5 text-sm">
                      <span className="text-slate-700 truncate">{propName(vp.property_id)}</span>
                      <span className="text-slate-800 font-semibold">{formatCurrency(preview.get(vp.property_id) ?? 0)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {!allPaid && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">Fecha de pago</label>
                    <input
                      type="date"
                      value={date}
                      onChange={e => setDate(e.target.value)}
                      className="w-full px-3 py-2 text-sm border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">Categoría</label>
                    <select
                      value={category}
                      onChange={e => setCategory(e.target.value)}
                      className="w-full px-3 py-2 text-sm border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white"
                    >
                      {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Cuenta bancaria <span className="text-rose-600">*</span></label>
                  <select
                    value={bankId}
                    onChange={e => setBankId(e.target.value)}
                    className={`w-full px-3 py-2 text-sm border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white ${!bankId ? 'border-rose-300' : ''}`}
                  >
                    <option value="">— Selecciona la cuenta —</option>
                    {banks.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Notas</label>
                  <textarea
                    value={notes}
                    onChange={e => setNotes(e.target.value)}
                    rows={2}
                    className="w-full px-3 py-2 text-sm border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none resize-none"
                  />
                </div>
                <p className="text-[11px] text-slate-500">Se crea un gasto «pagado» por apartamento, vinculado a la factura del mes.</p>
              </>
            )}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 mt-5 pt-4 border-t border-slate-100">
          <div>
            {bill && (
              <button
                type="button"
                onClick={handleDeleteMonth}
                disabled={working === 'bill'}
                className="text-xs font-semibold text-rose-600 hover:underline disabled:opacity-50"
              >
                Anular todo el mes
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <button onClick={onClose} className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg">
              {allPaid ? 'Cerrar' : 'Cancelar'}
            </button>
            {!allPaid && !loading && vps.length > 0 && (
              <button
                onClick={handleSave}
                disabled={saving}
                className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-semibold hover:bg-blue-700 disabled:opacity-50"
              >
                {saving ? 'Guardando…' : 'Registrar pago'}
              </button>
            )}
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}
