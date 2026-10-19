import { useState } from 'react';
import { motion } from 'framer-motion';
import type { Vendor } from '@/services/vendors';
import type { BookingCleaning, CleaningDetailsPatch } from '@/services/cleanings';
import MoneyInput from '@/components/MoneyInput';
import { formatCurrency } from '@/lib/utils';
import { makeBackdropHandlers } from '@/lib/useBackdropClose';

/**
 * Edita un aseo ya asignado: persona, tarifa (cambio de tarifa), insumos,
 * reembolso, fecha y notas. Si el aseo ya está pagado, el servicio también
 * ajusta los gastos contables ligados.
 */
export default function CleaningEditModal({
  cleaning, cleaners, onClose, onSave,
}: {
  cleaning: BookingCleaning;
  cleaners: Vendor[];
  onClose: () => void;
  onSave: (patch: CleaningDetailsPatch) => Promise<void>;
}) {
  const [cleanerId, setCleanerId] = useState<string>(cleaning.cleaner_id ?? '');
  const [fee, setFee] = useState<number | null>(cleaning.fee);
  const [suppliesAmount, setSuppliesAmount] = useState<number | null>(cleaning.supplies_amount || null);
  const [reimburse, setReimburse] = useState<boolean>(cleaning.reimburse_to_cleaner);
  const [doneDate, setDoneDate] = useState<string>(cleaning.done_date ?? '');
  const [notes, setNotes] = useState<string>(cleaning.notes ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isPaid = cleaning.status === 'paid';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!cleanerId) { setError('Selecciona la persona de aseo.'); return; }
    if (fee == null || fee < 0) { setError('Tarifa inválida.'); return; }
    const supplies = suppliesAmount ?? 0;
    if (supplies < 0) { setError('Monto de insumos inválido.'); return; }
    setSaving(true);
    await onSave({
      cleaner_id: cleanerId,
      fee,
      supplies_amount: supplies,
      reimburse_to_cleaner: supplies > 0 && reimburse,
      notes: notes.trim() || null,
      ...(cleaning.status !== 'pending' ? { done_date: doneDate || null } : {}),
    });
    setSaving(false);
  };

  const activeCleaners = cleaners.filter(c => c.active || c.id === cleaning.cleaner_id);

  return (
    <motion.div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      {...makeBackdropHandlers(onClose)}
    >
      <motion.div
        initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }}
        className="bg-white rounded-2xl shadow-2xl w-full max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto"
      >
        <div className="px-6 py-4 border-b border-slate-100">
          <h3 className="text-lg font-bold text-slate-800">🧹 Editar aseo</h3>
          <p className="text-xs text-slate-500">Cambia la tarifa, agrega insumos o corrige quién hizo el turno.</p>
        </div>
        <form onSubmit={handleSubmit} className="p-6 space-y-3">
          {isPaid && (
            <p className="text-[11px] text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
              Este aseo ya está pagado: al guardar se actualizan también los gastos «Aseo» e «Insumos de aseo»
              registrados para esta reserva (misma fecha y cuenta de pago).
            </p>
          )}
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Persona de aseo *</label>
            <select
              value={cleanerId}
              onChange={e => setCleanerId(e.target.value)}
              className="w-full px-3 py-2 text-sm border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white"
            >
              <option value="">— Selecciona —</option>
              {activeCleaners.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Tarifa *</label>
            <MoneyInput value={fee} onChange={setFee} placeholder="Ej: 50.000" />
            {fee !== cleaning.fee && (
              <p className="text-[11px] text-slate-500 mt-1">Antes: {formatCurrency(cleaning.fee)}</p>
            )}
          </div>
          <div className="border-t border-slate-100 pt-3 space-y-2">
            <p className="text-xs font-semibold text-slate-700">Insumos del turno</p>
            <MoneyInput
              value={suppliesAmount}
              onChange={setSuppliesAmount}
              placeholder="0 si no hubo gasto en insumos"
            />
            <label className={`flex items-center gap-2 text-xs ${(suppliesAmount ?? 0) > 0 ? 'text-slate-700' : 'text-slate-400'}`}>
              <input
                type="checkbox"
                checked={reimburse}
                onChange={e => setReimburse(e.target.checked)}
                disabled={!((suppliesAmount ?? 0) > 0)}
                className="rounded"
              />
              <span>Reembolsar al aseador (los insumos los puso él/ella)</span>
            </label>
          </div>
          {cleaning.status !== 'pending' && (
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Fecha realización</label>
              <input
                type="date"
                value={doneDate}
                onChange={e => setDoneDate(e.target.value)}
                className="w-full px-3 py-2 text-sm border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
              />
            </div>
          )}
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Notas</label>
            <textarea
              value={notes}
              onChange={e => setNotes(e.target.value)}
              rows={2}
              placeholder="Ej: cambio de tarifa por aseo profundo"
              className="w-full px-3 py-2 text-sm border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none resize-none"
            />
          </div>
          {error && (
            <p className="text-xs text-rose-600 bg-rose-50 border border-rose-200 rounded px-2 py-1.5">{error}</p>
          )}
          <div className="flex gap-2 pt-4 border-t border-slate-100">
            <button type="button" onClick={onClose}
              className="flex-1 py-2.5 border border-slate-200 text-slate-700 rounded-lg text-sm font-medium hover:bg-slate-50">
              Cancelar
            </button>
            <button type="submit" disabled={saving || fee == null}
              className="flex-1 py-2.5 bg-blue-600 text-white rounded-lg text-sm font-semibold hover:bg-blue-700 disabled:opacity-50">
              {saving ? 'Guardando…' : 'Guardar cambios'}
            </button>
          </div>
        </form>
      </motion.div>
    </motion.div>
  );
}
