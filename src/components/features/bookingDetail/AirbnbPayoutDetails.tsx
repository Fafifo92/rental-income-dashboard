import { useState } from 'react';
import { formatCurrency } from '@/lib/utils';
import { formatDateDisplay, todayISO } from '@/lib/dateUtils';
import type { BookingRawData } from '@/services/bookings';

interface Props {
  rawData: Record<string, unknown> | null;
  bookedAt: string | null;
}

/**
 * Detalle del historial de transacciones de Airbnb guardado en
 * `bookings.raw_data.airbnb`: tarifas que Airbnb cobra/retiene y cada payout.
 * Sólo aparece en reservas importadas con el formato nuevo.
 */
export default function AirbnbPayoutDetails({ rawData, bookedAt }: Props) {
  const [open, setOpen] = useState(false);
  const airbnb = (rawData as BookingRawData | null)?.airbnb;
  if (!airbnb || !Array.isArray(airbnb.lines) || airbnb.lines.length === 0) return null;
  const today = todayISO();

  const lineState = (paymentId: string | null | undefined, arrival: string | null): { label: string; tone: string } => {
    if (paymentId === 'manual') return { label: 'Pago manual', tone: 'bg-slate-100 text-slate-600' };
    if (paymentId === 'skip') return { label: 'Anulado', tone: 'bg-red-50 text-red-600' };
    if (paymentId) return { label: 'Registrado', tone: 'bg-emerald-50 text-emerald-700' };
    if (!arrival || arrival > today) return { label: 'En camino', tone: 'bg-amber-50 text-amber-700' };
    return { label: 'Sin cuenta', tone: 'bg-amber-50 text-amber-700' };
  };

  return (
    <div className="px-4 sm:px-7 py-3 sm:py-4 border-b border-slate-100">
      <div className="flex items-center justify-between gap-2 mb-2">
        <p className="text-[11px] uppercase tracking-wider text-rose-600 font-semibold">
          Airbnb · historial de transacciones
        </p>
        <button onClick={() => setOpen(o => !o)} className="text-xs text-slate-500 hover:text-slate-700">
          {open ? 'Ocultar payouts' : `Ver ${airbnb.lines.length} payout(s)`}
        </button>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
        <div>
          <p className="text-slate-500">Bruto huésped</p>
          <p className="font-semibold text-slate-800 tabular-nums">{formatCurrency(airbnb.gross)}</p>
        </div>
        <div>
          <p className="text-slate-500">Tarifa servicio Airbnb</p>
          <p className="font-semibold text-rose-700 tabular-nums">−{formatCurrency(airbnb.service_fee)}</p>
        </div>
        <div>
          <p className="text-slate-500">Tarifa limpieza cobrada</p>
          <p className="font-semibold text-slate-800 tabular-nums">{formatCurrency(airbnb.cleaning_fee)}</p>
        </div>
        <div>
          <p className="text-slate-500">Tarifa mascotas</p>
          <p className="font-semibold text-slate-800 tabular-nums">{airbnb.pet_fee ? formatCurrency(airbnb.pet_fee) : '—'}</p>
        </div>
        <div>
          <p className="text-slate-500">Reservada el</p>
          <p className="font-semibold text-slate-800">{bookedAt ? formatDateDisplay(bookedAt) : '—'}</p>
        </div>
      </div>
      {(airbnb.taxes > 0 || airbnb.fast_pay_fee > 0) && (
        <p className="text-[11px] text-slate-500 mt-2">
          {airbnb.taxes > 0 && <>Impuestos liquidados por Airbnb: {formatCurrency(airbnb.taxes)}. </>}
          {airbnb.fast_pay_fee > 0 && <>Tarifa de pago rápido: {formatCurrency(airbnb.fast_pay_fee)}.</>}
        </p>
      )}
      {open && (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-400 uppercase text-[10px] tracking-wider">
                <th className="py-1 pr-2">Fecha</th>
                <th className="py-1 pr-2">Llega</th>
                <th className="py-1 pr-2 text-right">Neto COP</th>
                <th className="py-1 pr-2 text-right">Transferido</th>
                <th className="py-1 pr-2">Cuenta</th>
                <th className="py-1">Estado</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {airbnb.lines.map(l => {
                const st = lineState(l.payment_id, l.arrival_date);
                return (
                  <tr key={l.key}>
                    <td className="py-1.5 pr-2 whitespace-nowrap">
                      {formatDateDisplay(l.date)}
                      {l.kind === 'adjustment' && <span className="ml-1 text-[10px] text-red-600">ajuste</span>}
                    </td>
                    <td className="py-1.5 pr-2 whitespace-nowrap text-slate-500">{l.arrival_date ? formatDateDisplay(l.arrival_date) : '—'}</td>
                    <td className={`py-1.5 pr-2 text-right tabular-nums ${l.amount < 0 ? 'text-red-600' : 'text-slate-800'}`}>{formatCurrency(l.amount)}</td>
                    <td className="py-1.5 pr-2 text-right tabular-nums text-slate-500 whitespace-nowrap">
                      {l.payout_currency && l.payout_currency !== 'COP' && l.payout_amount != null
                        ? `${l.payout_currency} ${l.payout_amount.toFixed(2)}`
                        : '—'}
                    </td>
                    <td className="py-1.5 pr-2 text-slate-500 whitespace-nowrap">{l.account_mask ? `•••• ${l.account_mask}` : '—'}</td>
                    <td className="py-1.5">
                      <span className={`px-1.5 py-0.5 rounded font-medium ${st.tone}`}>{st.label}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
