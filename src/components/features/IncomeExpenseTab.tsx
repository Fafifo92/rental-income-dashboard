'use client';
/**
 * Pestaña "Ingresos vs Egresos" del Dashboard.
 *
 * Muestra:
 *  - Filtros: fuentes de ingreso (reservas / ajustes), canal, grupos de egreso
 *    (servicios públicos, aseo, mantenimiento…) y naturaleza (fijos/variables)
 *  - 4 KPIs: Payout confirmado, Por cobrar, Total egresos, Utilidad real
 *  - Gráfica con 3 vistas:
 *      · Ingresos vs egresos (confirmado, esperado, egresos, utilidad)
 *      · Solo ingresos
 *      · Solo egresos, apilados por grupo
 *  - Desglose por grupo de egreso y por canal (clic = filtrar)
 *  - Banner de reservas con datos incompletos
 *  - Nota metodológica
 */

import { useEffect, useMemo, useState } from 'react';
import {
  ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip,
  Legend, ResponsiveContainer, ReferenceLine,
} from 'recharts';
import {
  buildFilteredIncomeExpense, summarizeExpenseGroups, summarizeIncomeChannels,
  DEFAULT_INCOME_EXPENSE_FILTERS,
  type PayoutBreakdown, type FinancialKPIs, type ChartGranularity, type PayoutAnalysisInput,
  type IncomeExpenseFilters, type ExpenseGroupKey,
} from '@/services/financial';
import type { FinancialTransaction } from '@/services/transactions';
import { EXPENSE_SUBCATEGORY_META } from '@/types/database';
import { formatCurrency } from '@/lib/utils';
import FinancialLedger from './FinancialLedger';

// ── Tipos ─────────────────────────────────────────────────────────────────────

interface Props {
  payout: PayoutBreakdown;
  kpis: FinancialKPIs;
  granularity?: ChartGranularity;
  transactions?: FinancialTransaction[];
  txLoading?: boolean;
  /** Datos crudos para filtrar en el cliente. Sin ellos la pestaña se muestra sin filtros. */
  analysis?: PayoutAnalysisInput | null;
}

type View = 'both' | 'income' | 'expense';

const FILTERS_KEY = 'dashboard_income_expense_filters_v1';

const GROUP_COLORS: Record<ExpenseGroupKey, string> = {
  utilities: '#f59e0b',
  administration: '#6366f1',
  maintenance: '#0ea5e9',
  stock: '#14b8a6',
  cleaning: '#22c55e',
  damage: '#ef4444',
  guest_amenities: '#ec4899',
  penalty: '#78716c',
  other: '#94a3b8',
};

const groupLabel = (k: ExpenseGroupKey): string =>
  k === 'other' ? 'Otros' : EXPENSE_SUBCATEGORY_META[k].label;
const groupIcon = (k: ExpenseGroupKey): string =>
  k === 'other' ? '📌' : EXPENSE_SUBCATEGORY_META[k].icon;

const CHANNEL_LABEL: Record<string, string> = {
  airbnb: 'Airbnb', booking: 'Booking.com', vrbo: 'Vrbo', direct: 'Directo', directo: 'Directo', other: 'Otro', '': 'Sin canal',
};
const channelLabel = (k: string) => CHANNEL_LABEL[k] ?? k;

const loadFilters = (): IncomeExpenseFilters => {
  try {
    const raw = localStorage.getItem(FILTERS_KEY);
    if (!raw) return DEFAULT_INCOME_EXPENSE_FILTERS;
    return { ...DEFAULT_INCOME_EXPENSE_FILTERS, ...(JSON.parse(raw) as Partial<IncomeExpenseFilters>) };
  } catch {
    return DEFAULT_INCOME_EXPENSE_FILTERS;
  }
};

const filtersAreDefault = (f: IncomeExpenseFilters): boolean =>
  f.includeBookings && f.includeAdjustments && f.channels === null && f.expenseGroups === null && f.expenseNature === 'all';

/**
 * Alterna un valor en una lista "null = todos". Con todo seleccionado, el
 * primer clic aísla ese valor (p.ej. sólo servicios públicos); después suma
 * o quita valores, y al vaciarse vuelve a "todos".
 */
const toggleInList = <T,>(current: T[] | null, value: T, all: T[]): T[] | null => {
  if (current === null) return [value];
  const next = current.includes(value) ? current.filter(v => v !== value) : [...current, value];
  return next.length === 0 || next.length === all.length ? null : next;
};

// ── Tooltip personalizado ─────────────────────────────────────────────────────

function CustomTooltip({ active, payload, label }: {
  active?: boolean; payload?: Array<{ name: string; value: number; color: string }>; label?: string;
}) {
  if (!active || !payload?.length) return null;
  const rows = payload.filter(p => p.value);
  return (
    <div className="bg-white border border-slate-200 rounded-xl shadow-lg px-4 py-3 text-sm min-w-[180px]">
      <p className="font-bold text-slate-700 mb-2">{label}</p>
      {(rows.length ? rows : payload).map(p => (
        <div key={p.name} className="flex justify-between gap-4">
          <span className="text-slate-500">{p.name}</span>
          <span className="font-semibold tabular-nums" style={{ color: p.color }}>
            {formatCurrency(p.value)}
          </span>
        </div>
      ))}
    </div>
  );
}

// ── KPI mini-card ─────────────────────────────────────────────────────────────

function KpiCard({
  label, value, sub, tone,
}: { label: string; value: string; sub?: string | null; tone: 'green' | 'amber' | 'red' | 'purple' }) {
  const colors: Record<typeof tone, string> = {
    green:  'bg-green-50  border-green-100  text-green-700',
    amber:  'bg-amber-50  border-amber-100  text-amber-700',
    red:    'bg-rose-50   border-rose-100   text-rose-700',
    purple: 'bg-violet-50 border-violet-100 text-violet-700',
  };
  return (
    <div className={`p-5 border rounded-xl shadow-sm ${colors[tone]}`}>
      <p className="text-xs font-semibold uppercase tracking-wider opacity-70">{label}</p>
      <p className="text-2xl font-extrabold mt-1 tabular-nums">{value}</p>
      {sub && <p className="text-xs mt-1 opacity-70">{sub}</p>}
    </div>
  );
}

function Chip({
  active, onClick, children, color, title,
}: { active: boolean; onClick: () => void; children: React.ReactNode; color?: string; title?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-pressed={active}
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold transition-colors ${
        active ? 'bg-slate-800 text-white border-slate-800' : 'bg-white text-slate-500 border-slate-200 hover:border-slate-300'
      }`}
    >
      {color && <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: color }} />}
      {children}
    </button>
  );
}

// ── Componente principal ──────────────────────────────────────────────────────

export default function IncomeExpenseTab({
  payout, kpis, granularity = 'month', transactions = [], txLoading = false, analysis = null,
}: Props) {
  const [filters, setFilters] = useState<IncomeExpenseFilters>(DEFAULT_INCOME_EXPENSE_FILTERS);
  const [view, setView] = useState<View>('both');

  useEffect(() => { setFilters(loadFilters()); }, []);
  useEffect(() => {
    try { localStorage.setItem(FILTERS_KEY, JSON.stringify(filters)); } catch { /* sin storage */ }
  }, [filters]);

  const groupRows = useMemo(() => (analysis ? summarizeExpenseGroups(analysis) : []), [analysis]);
  const channelRows = useMemo(() => (analysis ? summarizeIncomeChannels(analysis) : []), [analysis]);
  const allGroups = useMemo(() => groupRows.map(r => r.key), [groupRows]);
  const allChannels = useMemo(() => channelRows.map(r => r.key), [channelRows]);

  // Filtros que apuntan a grupos/canales que no existen en este período se ignoran
  const effective = useMemo<IncomeExpenseFilters>(() => ({
    ...filters,
    channels: filters.channels ? filters.channels.filter(c => allChannels.includes(c)) : null,
    expenseGroups: filters.expenseGroups ? filters.expenseGroups.filter(g => allGroups.includes(g)) : null,
  }), [filters, allChannels, allGroups]);
  const isFiltered = !!analysis && !filtersAreDefault(filters);

  const filtered = useMemo(
    () => (analysis && isFiltered ? buildFilteredIncomeExpense(analysis, effective) : null),
    [analysis, effective, isFiltered],
  );

  // Egresos apilados por grupo (vista «Solo egresos»)
  const stackedGroups = useMemo(() => {
    if (!analysis || view !== 'expense') return null;
    const groups = effective.expenseGroups ?? allGroups;
    const base = (filtered?.chart ?? payout).monthlyBreakdown.map(m => ({ month: m.month } as Record<string, number | string>));
    for (const g of groups) {
      const r = buildFilteredIncomeExpense(analysis, {
        ...effective, includeBookings: false, includeAdjustments: false, expenseGroups: [g],
      });
      r.chart.monthlyBreakdown.forEach((m, i) => { if (base[i]) base[i][g] = m.expenses; });
    }
    return { data: base, groups };
  }, [analysis, view, effective, allGroups, filtered, payout]);

  const chartPayout = filtered?.chart ?? payout;
  const periodPayout = filtered?.period ?? payout;
  const { incompleteCount } = payout;
  const received = isFiltered ? periodPayout.received : payout.received;
  const expected = isFiltered ? periodPayout.expected : payout.expected;
  const totalExpenses = filtered ? filtered.totalExpenses : kpis.totalExpenses;
  const fixedExpenses = filtered ? filtered.fixedExpenses : kpis.totalFixedExpenses;
  const variableExpenses = filtered ? filtered.variableExpenses : kpis.totalVariableExpenses;
  const netConfirmed = received - totalExpenses;
  const completenessRate = received + expected > 0
    ? Math.round((received / (received + expected)) * 100)
    : 0;

  const granularityLabel: Record<ChartGranularity, string> = {
    day: 'por día', week: 'por semana', month: 'por mes',
  };

  const maxGroup = Math.max(1, ...groupRows.map(r => r.total));
  const maxChannel = Math.max(1, ...channelRows.map(r => r.total));
  const groupSelected = (g: ExpenseGroupKey) => !effective.expenseGroups || effective.expenseGroups.includes(g);
  const channelSelected = (c: string) => !effective.channels || effective.channels.includes(c);

  const chartData: Array<Record<string, string | number>> = view === 'expense' && stackedGroups
    ? stackedGroups.data
    : chartPayout.monthlyBreakdown.map(m => ({ ...m }));

  const viewTitle = view === 'income' ? 'Ingresos' : view === 'expense' ? 'Egresos por grupo' : 'Ingresos vs Egresos';

  return (
    <div className="space-y-6">
      {/* Banner incompletos */}
      {incompleteCount > 0 && (
        <div className="flex items-start gap-3 px-4 py-3 bg-amber-50 border border-amber-200 rounded-xl text-sm">
          <div className="w-2 h-2 mt-1 rounded-full bg-amber-500 shrink-0" />
          <div>
            <p className="font-semibold text-amber-800 mb-0.5">
              {incompleteCount} reserva{incompleteCount !== 1 ? 's' : ''} con datos incompletos
            </p>
            <p className="text-amber-700 text-xs">
              Son reservas pasadas sin cuenta bancaria de payout asignada.
              Su ingreso aparece como <strong>Esperado</strong> (dato aproximado) hasta que
              confirmes el payout desde la sección Reservas.
              El {completenessRate}% de tus ingresos del periodo están contabilizados.
            </p>
          </div>
        </div>
      )}

      {/* Filtros */}
      {analysis && (
        <div className="bg-white border border-slate-100 rounded-2xl p-4 sm:p-5 shadow-sm space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <h3 className="font-bold text-slate-800 text-sm">Filtros</h3>
              {isFiltered && (
                <span className="text-[10px] font-bold uppercase tracking-wide px-2 py-0.5 rounded-full bg-blue-100 text-blue-700">
                  activos
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden" role="group" aria-label="Vista del gráfico">
                {([['both', 'Ingresos vs egresos'], ['income', 'Solo ingresos'], ['expense', 'Solo egresos']] as const).map(([v, label]) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setView(v)}
                    aria-pressed={view === v}
                    className={`px-3 py-1.5 text-xs font-semibold ${view === v ? 'bg-blue-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {isFiltered && (
                <button
                  type="button"
                  onClick={() => setFilters(DEFAULT_INCOME_EXPENSE_FILTERS)}
                  className="text-xs font-semibold text-slate-500 hover:text-slate-800 underline"
                >
                  Limpiar filtros
                </button>
              )}
            </div>
          </div>

          <div className="grid lg:grid-cols-2 gap-4">
            <div className="space-y-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-green-700">Ingresos</p>
              <div className="flex flex-wrap gap-1.5">
                <Chip active={filters.includeBookings} onClick={() => setFilters(f => ({ ...f, includeBookings: !f.includeBookings }))}>
                  🏠 Reservas
                </Chip>
                <Chip
                  active={filters.includeAdjustments}
                  onClick={() => setFilters(f => ({ ...f, includeAdjustments: !f.includeAdjustments }))}
                  title="Cobros por daños, reembolsos AirCover, ingresos extra y descuentos con cuenta bancaria"
                >
                  🔧 Ajustes y daños
                </Chip>
              </div>
              {allChannels.length > 1 && (
                <div className="flex flex-wrap gap-1.5">
                  {channelRows.map(r => (
                    <Chip
                      key={r.key || 'none'}
                      active={channelSelected(r.key)}
                      onClick={() => setFilters(f => ({ ...f, channels: toggleInList(f.channels, r.key, allChannels) }))}
                    >
                      {channelLabel(r.key)} <span className="opacity-60 font-normal">{formatCurrency(r.total)}</span>
                    </Chip>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-rose-700">Egresos</p>
              <div className="flex flex-wrap gap-1.5">
                {groupRows.length === 0 && <span className="text-xs text-slate-400">Sin egresos en el período.</span>}
                {groupRows.map(r => (
                  <Chip
                    key={r.key}
                    active={groupSelected(r.key)}
                    color={GROUP_COLORS[r.key]}
                    onClick={() => setFilters(f => ({ ...f, expenseGroups: toggleInList(f.expenseGroups, r.key, allGroups) }))}
                  >
                    {groupIcon(r.key)} {groupLabel(r.key)} <span className="opacity-60 font-normal">{formatCurrency(r.total)}</span>
                  </Chip>
                ))}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {([['all', 'Todos'], ['fixed', 'Fijos y recurrentes'], ['variable', 'Variables']] as const).map(([v, label]) => (
                  <Chip key={v} active={filters.expenseNature === v} onClick={() => setFilters(f => ({ ...f, expenseNature: v }))}>
                    {label}
                  </Chip>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          tone="green"
          label="Payout confirmado"
          value={formatCurrency(received)}
          sub={isFiltered ? 'Según filtros de ingreso' : 'Ingreso real recibido'}
        />
        <KpiCard
          tone="amber"
          label="Por cobrar / sin confirmar"
          value={formatCurrency(expected)}
          sub={incompleteCount > 0 && !isFiltered ? `${incompleteCount} reservas sin banco asignado` : undefined}
        />
        <KpiCard
          tone="red"
          label={isFiltered ? 'Egresos filtrados' : 'Total egresos'}
          value={formatCurrency(totalExpenses)}
          sub={`Fijos: ${formatCurrency(fixedExpenses)} · Variables: ${formatCurrency(variableExpenses)}`}
        />
        <KpiCard
          tone="purple"
          label="Utilidad confirmada"
          value={formatCurrency(netConfirmed)}
          sub={netConfirmed >= 0 ? `${Math.round((netConfirmed / Math.max(received, 1)) * 100)}% margen sobre recibido` : 'Gastos superan ingresos confirmados'}
        />
      </div>

      {/* Chart */}
      <div className="bg-white border border-slate-100 rounded-2xl p-4 sm:p-6 shadow-sm">
        <div className="flex items-center justify-between flex-wrap gap-2 mb-4">
          <div>
            <h3 className="font-bold text-slate-800">{viewTitle} {granularityLabel[granularity]}</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {view === 'expense'
                ? 'Cada color es un grupo de egreso. Usa los filtros para aislar servicios públicos, aseo, mantenimiento…'
                : view === 'income'
                  ? 'Verde sólido = confirmado · Verde rayado = esperado (sin confirmar)'
                  : 'Verde sólido = confirmado · Verde rayado = esperado (sin confirmar) · Rojo = egresos · Línea = utilidad real'}
            </p>
          </div>
        </div>

        <ResponsiveContainer width="100%" height={340} minWidth={0}>
          <ComposedChart
            data={chartData}
            margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
            barCategoryGap="22%"
          >
            <defs>
              {/* Patrón de rayas para ingresos esperados */}
              <pattern id="stripeExpected" patternUnits="userSpaceOnUse" width="6" height="6" patternTransform="rotate(45)">
                <rect width="6" height="6" fill="#86efac" />
                <line x1="0" y1="0" x2="0" y2="6" stroke="#16a34a" strokeWidth="2" />
              </pattern>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
            <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
            <YAxis
              tickFormatter={v => Math.abs(v) >= 1_000_000 ? `$${(v / 1_000_000).toFixed(1)}M` : `$${Math.round(v / 1000)}k`}
              tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} width={55}
            />
            <Tooltip content={<CustomTooltip />} />
            <Legend
              formatter={(value) => <span style={{ color: '#475569', fontSize: 12 }}>{value}</span>}
              wrapperStyle={{ paddingTop: 8 }}
            />
            {view !== 'expense' && (
              <>
                <Bar dataKey="received" name="Ingreso confirmado" fill="#16a34a" radius={[3, 3, 0, 0]} maxBarSize={40} stackId="income" />
                <Bar dataKey="expected" name="Ingreso esperado" fill="url(#stripeExpected)" radius={[3, 3, 0, 0]} maxBarSize={40} stackId="income" />
              </>
            )}
            {view === 'both' && (
              <Bar dataKey="expenses" name="Egresos" fill="#ef4444" radius={[3, 3, 0, 0]} maxBarSize={40} opacity={0.85} />
            )}
            {view === 'expense' && stackedGroups && stackedGroups.groups.map((g, i) => (
              <Bar
                key={g}
                dataKey={g}
                name={groupLabel(g)}
                stackId="expenses"
                fill={GROUP_COLORS[g]}
                maxBarSize={44}
                radius={i === stackedGroups.groups.length - 1 ? [3, 3, 0, 0] : [0, 0, 0, 0]}
              />
            ))}
            {view === 'expense' && !stackedGroups && (
              <Bar dataKey="expenses" name="Egresos" fill="#ef4444" radius={[3, 3, 0, 0]} maxBarSize={40} />
            )}
            {view === 'both' && (
              <Line
                type="monotone"
                dataKey="netConfirmed"
                name="Utilidad confirmada"
                stroke="#7c3aed"
                strokeWidth={2.5}
                dot={{ r: 3, fill: '#7c3aed' }}
                activeDot={{ r: 5 }}
              />
            )}
            <ReferenceLine y={0} stroke="#94a3b8" strokeWidth={1} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      {/* Desglose */}
      {analysis && (groupRows.length > 0 || channelRows.length > 0) && (
        <div className="grid md:grid-cols-2 gap-4">
          <div className="bg-white border border-slate-100 rounded-2xl p-4 sm:p-5 shadow-sm">
            <h4 className="text-sm font-bold text-slate-800 mb-1">Egresos por grupo</h4>
            <p className="text-[11px] text-slate-500 mb-3">Clic en un grupo para verlo solo (clic de nuevo para volver a todos).</p>
            <div className="space-y-2">
              {groupRows.map(r => {
                const only = effective.expenseGroups?.length === 1 && effective.expenseGroups[0] === r.key;
                return (
                  <button
                    key={r.key}
                    type="button"
                    onClick={() => setFilters(f => ({ ...f, expenseGroups: only ? null : [r.key] }))}
                    className={`w-full text-left group ${groupSelected(r.key) ? '' : 'opacity-40'}`}
                  >
                    <div className="flex items-center justify-between text-xs mb-0.5">
                      <span className="font-semibold text-slate-700">{groupIcon(r.key)} {groupLabel(r.key)} <span className="font-normal text-slate-400">· {r.count}</span></span>
                      <span className="tabular-nums font-semibold text-slate-800">{formatCurrency(r.total)}</span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                      <div className="h-full rounded-full group-hover:opacity-80" style={{ width: `${(r.total / maxGroup) * 100}%`, backgroundColor: GROUP_COLORS[r.key] }} />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="bg-white border border-slate-100 rounded-2xl p-4 sm:p-5 shadow-sm">
            <h4 className="text-sm font-bold text-slate-800 mb-1">Ingresos por canal</h4>
            <p className="text-[11px] text-slate-500 mb-3">Reservas no canceladas con check-in en el período (neto si hay payout).</p>
            <div className="space-y-2">
              {channelRows.map(r => {
                const only = effective.channels?.length === 1 && effective.channels[0] === r.key;
                return (
                  <button
                    key={r.key || 'none'}
                    type="button"
                    onClick={() => setFilters(f => ({ ...f, channels: only ? null : [r.key] }))}
                    className={`w-full text-left group ${channelSelected(r.key) ? '' : 'opacity-40'}`}
                  >
                    <div className="flex items-center justify-between text-xs mb-0.5">
                      <span className="font-semibold text-slate-700">{channelLabel(r.key)} <span className="font-normal text-slate-400">· {r.count} reservas</span></span>
                      <span className="tabular-nums font-semibold text-slate-800">{formatCurrency(r.total)}</span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                      <div className="h-full rounded-full bg-green-500 group-hover:opacity-80" style={{ width: `${(r.total / maxChannel) * 100}%` }} />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Nota metodológica */}
      <div className="px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-500 space-y-1">
        <p>
          <strong className="text-slate-600">¿Cómo se calcula?</strong>{' '}
          &quot;Payout confirmado&quot; = suma de <code>net_payout</code> de reservas con cuenta bancaria asignada
          {' '}+ ajustes de reserva que tengan cuenta bancaria.
          &quot;Por cobrar&quot; = suma de <code>total_revenue</code> de reservas activas sin banco asignado.
          Asignar la cuenta en cada reserva (botón de payout) mueve el ingreso de &quot;esperado&quot; a &quot;confirmado&quot;.
        </p>
        <p>
          Los egresos incluyen todos los gastos del periodo (fijos, variables y comisiones de canal).
          Los grupos de egreso usan la subcategoría del gasto (servicios públicos, administración, mantenimiento, stock,
          aseo, daños, atenciones, multas). «Fijos y recurrentes» = gastos de tipo fijo, rubros recurrentes y facturas de proveedor.
          La utilidad confirmada refleja lo que realmente tienes: lo recibido menos lo gastado.
        </p>
      </div>

      {/* Movimientos detallados */}
      <FinancialLedger transactions={transactions} loading={txLoading} />
    </div>
  );
}
