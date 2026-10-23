'use client';
/**
 * Tabla de detalle de «Ingresos vs Egresos»: los movimientos del período que
 * cumplen los filtros activos, con orden, paginación, total y descarga CSV.
 */

import { useMemo, useState } from 'react';
import type { ExpenseDetailRow, IncomeDetailRow, ExpenseGroupKey } from '@/services/financial';
import { EXPENSE_SUBCATEGORY_META } from '@/types/database';
import { formatCurrency } from '@/lib/utils';
import { formatDateDisplay } from '@/lib/dateUtils';

interface Props {
  expenses: ExpenseDetailRow[];
  income: IncomeDetailRow[];
  vendorKindLabel: (k: string) => string;
  channelLabel: (k: string) => string;
  /** Texto para el nombre del archivo CSV (p.ej. el período). */
  fileTag?: string;
}

type Tab = 'expenses' | 'income';
type SortKey = 'date' | 'amount';

const PAGE = 25;

const groupLabel = (k: ExpenseGroupKey) => (k === 'other' ? 'Otros' : EXPENSE_SUBCATEGORY_META[k].label);

const csvCell = (v: string | number): string => {
  const s = String(v ?? '');
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const downloadCsv = (rows: (string | number)[][], name: string) => {
  const content = '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\n');
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
};

export default function IncomeExpenseDetailTable({ expenses, income, vendorKindLabel, channelLabel, fileTag = 'periodo' }: Props) {
  const [tab, setTab] = useState<Tab>('expenses');
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'date', dir: 'desc' });
  const [page, setPage] = useState(0);

  const rows = tab === 'expenses' ? expenses : income;
  const sorted = useMemo(() => {
    const list = [...rows] as Array<ExpenseDetailRow | IncomeDetailRow>;
    list.sort((a, b) => {
      const d = sort.key === 'date' ? a.date.localeCompare(b.date) : a.amount - b.amount;
      return sort.dir === 'asc' ? d : -d;
    });
    return list;
  }, [rows, sort]);
  const total = rows.reduce((s, r) => s + r.amount, 0);
  const pages = Math.max(1, Math.ceil(sorted.length / PAGE));
  const current = Math.min(page, pages - 1);
  const visible = sorted.slice(current * PAGE, current * PAGE + PAGE);

  const toggleSort = (key: SortKey) =>
    setSort(s => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'desc' }));
  const arrow = (key: SortKey) => (sort.key === key ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : '');

  const exportCsv = () => {
    if (tab === 'expenses') {
      downloadCsv([
        ['Fecha', 'Categoría', 'Grupo', 'Proveedor', 'Tipo de proveedor', 'Propiedad', 'Descripción', 'Recurrente', 'Monto'],
        ...expenses.map(e => [e.date, e.category, groupLabel(e.group), e.vendor, vendorKindLabel(e.vendorKind), e.property, e.description, e.recurring ? 'Sí' : 'No', e.amount]),
        ['TOTAL', '', '', '', '', '', '', '', expenses.reduce((s, e) => s + e.amount, 0)],
      ], `egresos-${fileTag}.csv`);
    } else {
      downloadCsv([
        ['Fecha', 'Tipo', 'Concepto', 'Canal', 'Propiedad', 'Estado', 'Monto'],
        ...income.map(i => [i.date, i.source === 'booking' ? 'Reserva' : 'Ajuste', i.concept, i.channel ? channelLabel(i.channel) : '', i.property, i.confirmed ? 'Confirmado' : 'Por cobrar', i.amount]),
        ['TOTAL', '', '', '', '', '', income.reduce((s, i) => s + i.amount, 0)],
      ], `ingresos-${fileTag}.csv`);
    }
  };

  return (
    <div className="bg-white border border-slate-100 rounded-2xl shadow-sm overflow-hidden">
      <div className="px-4 sm:px-5 py-3 border-b border-slate-100 flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h4 className="text-sm font-bold text-slate-800">Detalle filtrado del período</h4>
          <p className="text-[11px] text-slate-500">Sólo los movimientos que cumplen los filtros de arriba.</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden" role="group" aria-label="Tipo de movimiento">
            {([['expenses', `Egresos (${expenses.length})`], ['income', `Ingresos (${income.length})`]] as const).map(([t, label]) => (
              <button
                key={t}
                type="button"
                aria-pressed={tab === t}
                onClick={() => { setTab(t); setPage(0); }}
                className={`px-3 py-1.5 text-xs font-semibold ${tab === t ? 'bg-slate-800 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={exportCsv}
            disabled={rows.length === 0}
            className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
          >
            ⬇ CSV
          </button>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-500 uppercase text-[10px] tracking-wider">
            {tab === 'expenses' ? (
              <tr>
                <th className="text-left px-3 py-2 cursor-pointer select-none whitespace-nowrap" onClick={() => toggleSort('date')}>Fecha{arrow('date')}</th>
                <th className="text-left px-3 py-2">Categoría</th>
                <th className="text-left px-3 py-2">Proveedor</th>
                <th className="text-left px-3 py-2">Propiedad</th>
                <th className="text-left px-3 py-2">Descripción</th>
                <th className="text-right px-3 py-2 cursor-pointer select-none whitespace-nowrap" onClick={() => toggleSort('amount')}>Monto{arrow('amount')}</th>
              </tr>
            ) : (
              <tr>
                <th className="text-left px-3 py-2 cursor-pointer select-none whitespace-nowrap" onClick={() => toggleSort('date')}>Fecha{arrow('date')}</th>
                <th className="text-left px-3 py-2">Concepto</th>
                <th className="text-left px-3 py-2">Canal</th>
                <th className="text-left px-3 py-2">Propiedad</th>
                <th className="text-left px-3 py-2">Estado</th>
                <th className="text-right px-3 py-2 cursor-pointer select-none whitespace-nowrap" onClick={() => toggleSort('amount')}>Monto{arrow('amount')}</th>
              </tr>
            )}
          </thead>
          <tbody className="divide-y divide-slate-100">
            {visible.length === 0 && (
              <tr><td colSpan={6} className="px-3 py-8 text-center text-slate-400">Sin movimientos con estos filtros.</td></tr>
            )}
            {tab === 'expenses'
              ? (visible as ExpenseDetailRow[]).map(e => (
                <tr key={e.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 whitespace-nowrap text-slate-500">{formatDateDisplay(e.date)}</td>
                  <td className="px-3 py-2">
                    <span className="font-medium text-slate-700">{e.category}</span>
                    {e.recurring && <span className="ml-1 text-[10px] px-1 py-0.5 rounded bg-purple-50 text-purple-700 border border-purple-200">fijo</span>}
                  </td>
                  <td className="px-3 py-2">
                    <span className="text-slate-700">{e.vendor}</span>
                    {e.vendorKind !== 'none' && (
                      <span className="block text-[10px] text-slate-400">{vendorKindLabel(e.vendorKind)}</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-slate-600 whitespace-nowrap">{e.property}</td>
                  <td className="px-3 py-2 text-slate-500 max-w-[260px] truncate" title={e.description}>{e.description || '—'}</td>
                  <td className="px-3 py-2 text-right tabular-nums font-semibold text-rose-700 whitespace-nowrap">{formatCurrency(e.amount)}</td>
                </tr>
              ))
              : (visible as IncomeDetailRow[]).map(i => (
                <tr key={i.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 whitespace-nowrap text-slate-500">{formatDateDisplay(i.date)}</td>
                  <td className="px-3 py-2 text-slate-700">
                    {i.concept}
                    {i.source === 'adjustment' && <span className="ml-1 text-[10px] px-1 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">ajuste</span>}
                  </td>
                  <td className="px-3 py-2 text-slate-600">{i.source === 'booking' ? channelLabel(i.channel) : '—'}</td>
                  <td className="px-3 py-2 text-slate-600 whitespace-nowrap">{i.property}</td>
                  <td className="px-3 py-2">
                    <span className={`text-[10px] px-1.5 py-0.5 rounded font-semibold ${i.confirmed ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                      {i.confirmed ? 'Confirmado' : 'Por cobrar'}
                    </span>
                  </td>
                  <td className={`px-3 py-2 text-right tabular-nums font-semibold whitespace-nowrap ${i.amount < 0 ? 'text-rose-700' : 'text-emerald-700'}`}>{formatCurrency(i.amount)}</td>
                </tr>
              ))}
          </tbody>
          {rows.length > 0 && (
            <tfoot>
              <tr className="bg-slate-50 border-t">
                <td colSpan={5} className="px-3 py-2 text-xs font-semibold text-slate-600">
                  Total · {rows.length} movimiento{rows.length !== 1 ? 's' : ''}
                </td>
                <td className="px-3 py-2 text-right tabular-nums font-bold text-slate-900 whitespace-nowrap">{formatCurrency(total)}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {pages > 1 && (
        <div className="px-4 py-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
          <span>Página {current + 1} de {pages}</span>
          <div className="flex gap-1">
            <button type="button" disabled={current === 0} onClick={() => setPage(current - 1)} className="px-2 py-1 rounded border border-slate-200 disabled:opacity-40">←</button>
            <button type="button" disabled={current >= pages - 1} onClick={() => setPage(current + 1)} className="px-2 py-1 rounded border border-slate-200 disabled:opacity-40">→</button>
          </div>
        </div>
      )}
    </div>
  );
}
