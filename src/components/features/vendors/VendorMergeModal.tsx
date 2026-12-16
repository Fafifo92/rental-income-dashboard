import { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import type { PropertyRow, SharedBillRow, VendorPropertyRow } from '@/types/database';
import { mergeVendors, type Vendor } from '@/services/vendors';
import { updateVendorAccountReferences } from '@/services/vendorProperties';
import { formatCurrency } from '@/lib/utils';
import { makeBackdropHandlers } from '@/lib/useBackdropClose';
import { toast } from '@/lib/toast';
import { kindIcon, kindLabel } from './vendorTypes';

/**
 * Unifica proveedores repetidos (p.ej. «Cens» creado una vez por apartamento)
 * en uno solo cuyas cuentas son los apartamentos, cada uno con su referencia
 * de pago. Se conservan facturas, gastos y estados de pago.
 */
export default function VendorMergeModal({
  initialIds, candidates, vps, properties, bills, onClose, onMerged,
}: {
  /** Proveedores detectados como repetidos (preseleccionados). */
  initialIds: string[];
  /** Proveedores del mismo tipo que se pueden sumar a la unificación. */
  candidates: Vendor[];
  vps: VendorPropertyRow[];
  properties: PropertyRow[];
  bills: SharedBillRow[];
  onClose: () => void;
  onMerged: () => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set(initialIds));
  const billCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const b of bills) m.set(b.vendor_id, (m.get(b.vendor_id) ?? 0) + 1);
    return m;
  }, [bills]);
  // Por defecto se conserva el que más historial tiene
  const [keepId, setKeepId] = useState<string>(() =>
    [...initialIds].sort((a, b) => (billCount.get(b) ?? 0) - (billCount.get(a) ?? 0))[0] ?? initialIds[0]);
  const [refs, setRefs] = useState<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    for (const vp of vps) if (initialIds.includes(vp.vendor_id) && vp.reference_code) out[vp.property_id] = vp.reference_code;
    return out;
  });
  const [saving, setSaving] = useState(false);

  const propName = (id: string) => properties.find(p => p.id === id)?.name ?? id.slice(0, 8);
  const vendorById = new Map(candidates.map(v => [v.id, v]));
  const chosen = candidates.filter(v => selected.has(v.id));
  const keep = vendorById.get(keepId) ?? chosen[0];

  // Cuentas resultantes: un apartamento por fila, con el proveedor del que viene
  const accounts = useMemo(() => {
    const byProp = new Map<string, { propertyId: string; from: Vendor[]; amount: number | null }>();
    for (const vp of vps) {
      if (!selected.has(vp.vendor_id)) continue;
      const v = vendorById.get(vp.vendor_id);
      if (!v) continue;
      const single = vps.filter(x => x.vendor_id === v.id).length === 1;
      const row = byProp.get(vp.property_id) ?? { propertyId: vp.property_id, from: [], amount: null };
      row.from.push(v);
      row.amount = row.amount ?? (vp.fixed_amount != null ? Number(vp.fixed_amount) : single && v.default_amount != null ? Number(v.default_amount) : null);
      byProp.set(vp.property_id, row);
    }
    return [...byProp.values()].sort((a, b) => propName(a.propertyId).localeCompare(propName(b.propertyId)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vps, selected, candidates, properties]);

  const toggle = (id: string) => setSelected(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    if (!next.has(keepId)) setKeepId([...next][0] ?? '');
    return next;
  });

  const handleMerge = async () => {
    if (!keep || chosen.length < 2) return;
    const drop = chosen.filter(v => v.id !== keep.id).map(v => v.id);
    if (!confirm(`Unificar ${chosen.length} registros en «${keep.name}»? Los otros ${drop.length} se eliminan; sus apartamentos, facturas y gastos pasan a «${keep.name}».`)) return;
    setSaving(true);
    try {
      const res = await mergeVendors(keep.id, drop);
      if (res.error) { toast.error(res.error); return; }
      const refRes = await updateVendorAccountReferences(
        keep.id,
        Object.fromEntries(accounts.map(a => [a.propertyId, refs[a.propertyId] ?? null])),
      );
      if (refRes.error) toast.error(`Unificado, pero no se guardaron las referencias: ${refRes.error}`);
      else toast.success(`«${keep.name}» ahora tiene ${accounts.length} cuenta(s).`);
      onMerged();
    } catch (e) {
      toast.error(`No se pudo unificar: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSaving(false);
    }
  };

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
        className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl p-6 max-h-[calc(100dvh-2rem)] overflow-y-auto space-y-4"
      >
        <div>
          <h3 className="text-xl font-bold text-slate-800">Unificar proveedor</h3>
          <p className="text-sm text-slate-500 mt-1">
            Un solo proveedor con una cuenta por apartamento (cada una con su referencia de pago). Se conservan
            todas las facturas, gastos y meses pagados.
          </p>
        </div>

        <div>
          <p className="text-xs font-semibold text-slate-600 mb-1.5">Registros a unificar</p>
          <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-48 overflow-y-auto">
            {candidates.map(v => {
              const props = vps.filter(vp => vp.vendor_id === v.id);
              return (
                <label key={v.id} className="flex items-center gap-2 px-3 py-2 text-sm cursor-pointer hover:bg-slate-50">
                  <input type="checkbox" checked={selected.has(v.id)} onChange={() => toggle(v.id)} className="w-4 h-4" />
                  <span className="flex-1 min-w-0 truncate">
                    {kindIcon(v.kind)} <span className="font-medium text-slate-800">{v.name}</span>
                    <span className="text-slate-400"> · {props.map(p => propName(p.property_id)).join(', ') || 'sin apartamentos'}</span>
                  </span>
                  <span className="text-[11px] text-slate-400 shrink-0">{billCount.get(v.id) ?? 0} pago(s)</span>
                  {selected.has(v.id) && (
                    <button
                      type="button"
                      onClick={e => { e.preventDefault(); setKeepId(v.id); }}
                      className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                        keepId === v.id ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-slate-500 border-slate-200 hover:border-emerald-300'
                      }`}
                    >
                      {keepId === v.id ? 'Se conserva' : 'Conservar este'}
                    </button>
                  )}
                </label>
              );
            })}
          </div>
          <p className="text-[11px] text-slate-400 mt-1">
            Se conserva el nombre, tipo ({kind(keep)}) y configuración del marcado; los demás se eliminan.
          </p>
        </div>

        <div>
          <p className="text-xs font-semibold text-slate-600 mb-1.5">Cuentas resultantes · referencia de pago de cada apartamento</p>
          {accounts.length === 0 ? (
            <p className="text-xs text-slate-400">Ningún registro seleccionado tiene apartamentos.</p>
          ) : (
            <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-64 overflow-y-auto">
              {accounts.map(a => {
                const hints = a.from.map(v => [v.contact, v.notes].filter(Boolean).join(' · ')).filter(Boolean).join(' | ');
                return (
                  <div key={a.propertyId} className="px-3 py-2 grid grid-cols-1 sm:grid-cols-[1fr_180px_110px] gap-2 items-center">
                    <div className="min-w-0">
                      <p className="text-sm text-slate-700 truncate">{propName(a.propertyId)}</p>
                      {hints && <p className="text-[10px] text-slate-400 truncate" title={hints}>Notas: {hints}</p>}
                    </div>
                    <input
                      type="text"
                      value={refs[a.propertyId] ?? ''}
                      onChange={e => setRefs(r => ({ ...r, [a.propertyId]: e.target.value }))}
                      placeholder="N° contrato / referencia"
                      aria-label={`Referencia de ${propName(a.propertyId)}`}
                      className="px-2 py-1 text-xs border border-slate-200 rounded font-mono focus:ring-1 focus:ring-blue-400 outline-none"
                    />
                    <span className="text-[11px] text-slate-500 text-right">
                      {a.amount != null ? `≈ ${formatCurrency(a.amount)}/mes` : '—'}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
          <button onClick={onClose} className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg">Cancelar</button>
          <button
            onClick={handleMerge}
            disabled={saving || chosen.length < 2 || !keep}
            className="px-4 py-2 bg-emerald-600 text-white rounded-lg text-sm font-semibold hover:bg-emerald-700 disabled:opacity-50"
          >
            {saving ? 'Unificando…' : `Unificar ${chosen.length} en uno`}
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}

const kind = (v: Vendor | undefined) => (v ? kindLabel(v.kind) : '—');
