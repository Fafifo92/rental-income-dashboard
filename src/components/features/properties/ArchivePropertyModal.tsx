import { useState } from 'react';
import { motion } from 'framer-motion';
import { makeBackdropHandlers } from '@/lib/useBackdropClose';
import { todayISO } from '@/lib/dateUtils';

/**
 * Confirma el archivo de una propiedad («ya no se administra») y pide desde
 * qué fecha. No borra nada: sólo marca `archived_at`.
 */
export default function ArchivePropertyModal({
  propertyName, onClose, onConfirm,
}: {
  propertyName: string;
  onClose: () => void;
  onConfirm: (archivedAt: string) => Promise<void>;
}) {
  const [date, setDate] = useState(todayISO());
  const [saving, setSaving] = useState(false);

  return (
    <motion.div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      {...makeBackdropHandlers(onClose)}
    >
      <motion.div
        initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }}
        className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-6 space-y-4"
      >
        <div>
          <h3 className="text-lg font-bold text-slate-800">Archivar «{propertyName}»</h3>
          <p className="text-sm text-slate-500 mt-1">Marca la propiedad como que ya no se administra.</p>
        </div>
        <ul className="text-xs text-slate-600 space-y-1.5 bg-slate-50 border border-slate-200 rounded-xl p-3">
          <li>✅ <strong>No se borra nada</strong>: reservas, gastos, aseos e inventario siguen guardados.</li>
          <li>📊 Sigue apareciendo en los informes y en el dashboard para las fechas en que se operó.</li>
          <li>🚫 Desde la fecha elegida deja de sumar noches disponibles (ocupación, RevPAR), no aparece al crear
            reservas o gastos nuevos y no se le reparten facturas de servicios.</li>
          <li>↩️ Puedes reactivarla cuando quieras.</li>
        </ul>
        <div>
          <label htmlFor="archive-date" className="block text-xs font-semibold text-slate-600 mb-1">
            Ya no se administra desde
          </label>
          <input
            id="archive-date"
            type="date"
            value={date}
            onChange={e => setDate(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
          />
          <p className="text-[11px] text-slate-400 mt-1">Primer día en que ya no está a tu cargo (puede ser una fecha pasada).</p>
        </div>
        <div className="flex gap-2 pt-2 border-t border-slate-100">
          <button type="button" onClick={onClose} className="flex-1 py-2.5 border border-slate-200 text-slate-700 rounded-lg text-sm font-medium hover:bg-slate-50">
            Cancelar
          </button>
          <button
            type="button"
            disabled={!date || saving}
            onClick={async () => { setSaving(true); await onConfirm(date); setSaving(false); }}
            className="flex-1 py-2.5 bg-slate-800 text-white rounded-lg text-sm font-semibold hover:bg-slate-900 disabled:opacity-50"
          >
            {saving ? 'Archivando…' : 'Archivar propiedad'}
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
