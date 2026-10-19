import { useState, useEffect, useMemo, useCallback, lazy, Suspense } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import DashboardSummary, { KPISkeleton } from './DashboardSummary';
import RevenueChart from './RevenueChart';
import OccupancyGrid from './OccupancyGrid';
import OccupancyByProperty from './OccupancyByProperty';
import PeriodSelector from './PeriodSelector';
import CSVUploader from './CSVUploader';
import ExportMenu from './ExportMenu';
import AlertsPanel from './AlertsPanel';
import IncomeExpenseTab from './IncomeExpenseTab';
import ActiveBookingsWidget from './ActiveBookingsWidget';
import TodayCheckInOutWidget from './TodayCheckInOutWidget';
const BookingDetailModal = lazy(() => import('./BookingDetailModal'));
const BookingPayoutModal = lazy(() => import('./BookingPayoutModal'));
import PropertyMultiSelect from '@/components/PropertyMultiSelectFilter';
import { resolvePeriodRange, type Period, type FinancialKPIs } from '@/services/financial';
import type { ParsedBooking } from '@/services/etl';
import { useAuth } from '@/lib/useAuth';
import { usePropertyFilter } from '@/lib/usePropertyFilter';
import { useDashboardData } from '@/lib/hooks/useDashboardData';
import { useReferenceData } from '@/lib/hooks/useReferenceData';
import { formatCurrency } from '@/lib/utils';
import { formatDateDisplay } from '@/lib/dateUtils';
import { listInventoryItems, getDamageReconciliations, computeInventoryKpis, STATUS_LABEL, type DamageReconciliation } from '@/services/inventory';
import type { InventoryItemRow, PropertyRow } from '@/types/database';
import { getBooking, type BookingWithListingRow, listBookingAlerts, type BookingAlert } from '@/services/bookings';
import { listProperties } from '@/services/properties';
import { listPendingRecurringForOwner } from '@/services/recurringPeriods';
import { listPendingSharedBills } from '@/services/sharedBills';
import { listPendingDepositReturns, type PendingDepositReturn } from '@/services/deposits';
import RecurringPendingPanel from './RecurringPendingPanel';
import SharedBillsPendingPanel from './SharedBillsPendingPanel';

// ─── Break-even Alert ─────────────────────────────────────────────────────────

// ─── P&L Waterfall panel ──────────────────────────────────────────────────────

function PLPanel({ kpis }: { kpis: FinancialKPIs }) {
  const bookingRevenue = kpis.grossRevenue - (kpis.netAdjustmentIncome ?? 0) - (kpis.cancelledRevenue ?? 0);
  const rows: Array<{ label: string; value: number; variant: 'revenue' | 'expense' | 'total' | 'adj' | 'info' }> = [
    { label: 'Ingresos por reservas', value: bookingRevenue,               variant: 'revenue' },
    ...(kpis.cancelledRevenue && kpis.cancelledRevenue > 0
      ? [{ label: 'Ingresos por cancelación', value: kpis.cancelledRevenue, variant: 'adj' as const }]
      : []),
    ...(kpis.netAdjustmentIncome && kpis.netAdjustmentIncome !== 0
      ? [{ label: 'Ajustes (daños cobrados, extras, etc.)', value: kpis.netAdjustmentIncome, variant: 'adj' as const }]
      : []),
    { label: 'Ingreso Bruto Total',  value: kpis.grossRevenue,            variant: 'total' },
    ...(kpis.totalChannelFees && kpis.totalChannelFees > 0
      ? [{ label: '↳ Fees de canal (referencia)', value: kpis.totalChannelFees, variant: 'info' as const }]
      : []),
    { label: 'Gastos Variables',     value: -kpis.totalVariableExpenses,   variant: 'expense' },
    ...(kpis.cancelledFines && kpis.cancelledFines > 0
      ? [{ label: '  · incl. multas por cancelación', value: -kpis.cancelledFines, variant: 'adj' as const }]
      : []),
    { label: 'Margen Contribución',  value: kpis.contributionMargin,      variant: 'total' },
    { label: 'Gastos Fijos',         value: -kpis.totalFixedExpenses,     variant: 'expense' },
    { label: 'Utilidad Neta',        value: kpis.netProfit,               variant: 'total' },
  ];
  return (
    <div className="p-6 bg-white border rounded-xl shadow-sm">
      <h3 className="font-bold text-slate-800 mb-4">Análisis de Rentabilidad</h3>
      <div className="space-y-2">
        {rows.map((row, i) => (
          <motion.div
            key={row.label}
            initial={{ opacity: 0, x: 8 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: 0.1 + i * 0.07 }}
            className={`flex items-center justify-between px-3 py-2 rounded-lg text-sm ${
              row.variant === 'total'
                ? row.value >= 0
                  ? 'bg-green-50 font-bold text-green-800'
                  : 'bg-red-50 font-bold text-red-800'
                : row.variant === 'expense'
                  ? 'text-red-700'
                  : row.variant === 'adj'
                    ? row.value >= 0 ? 'text-emerald-700 text-xs' : 'text-rose-700 text-xs'
                    : row.variant === 'info'
                      ? 'text-slate-500 text-xs italic'
                      : 'text-blue-700 font-medium'
            }`}
          >
            <span>{row.label}</span>
            <span className={
              row.variant === 'expense' ? 'text-red-600'
              : row.variant === 'adj' ? (row.value >= 0 ? 'text-emerald-600' : 'text-rose-600')
              : row.variant === 'info' ? 'text-slate-400'
              : undefined
            }>
              {row.variant === 'expense' ? '−' : row.variant === 'adj' && row.value >= 0 ? '+' : ''}
              {formatCurrency(Math.abs(row.value))}
            </span>
          </motion.div>
        ))}
      </div>
      <div className="mt-4 pt-4 border-t text-xs text-slate-400 space-y-1">
        <p>Break-even: <strong className="text-slate-500">{kpis.breakEvenNights} noches / {kpis.breakEvenOccupancy}%</strong></p>
        <p>ADR: <strong className="text-slate-500">{formatCurrency(kpis.adr)}</strong> · RevPAR: <strong className="text-slate-500">{formatCurrency(kpis.revpar)}</strong></p>
      </div>
    </div>
  );
}

// ─── Pending count hook (drives the badge on the Pendientes tab) ──────────────

function usePendingCount(refreshKey: number): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let mounted = true;
    Promise.all([
      listBookingAlerts(60),
      listInventoryItems({}),
      getDamageReconciliations(),
      listPendingRecurringForOwner(6),
      listPendingSharedBills(6),
      listPendingDepositReturns(),
    ]).then(([alerts, invItems, recon, recurring, sharedBills, pendingDeposits]) => {
      if (!mounted) return;
      const cleanings   = (alerts.data  ?? []).filter(a => a.issues.includes('cleaning')).length;
      const invProblems = (invItems.data ?? []).filter(it =>
        it.status === 'damaged' || it.status === 'needs_maintenance' || it.status === 'depleted'
      ).length;
      const openRecon   = (recon.data ?? []).filter(r =>
        r.status === 'pending_recovery' || r.status === 'overpaid' || r.status === 'no_charge'
      ).length;
      const recurringN  = (recurring.data    ?? []).length;
      const sharedN     = (sharedBills.data  ?? []).length;
      const depositN    = (pendingDeposits.data ?? []).length;
      setCount(cleanings + invProblems + openRecon + recurringN + sharedN + depositN);
    });
    return () => { mounted = false; };
  }, [refreshKey]);
  return count;
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function DashboardClient() {
  const authStatus = useAuth();
  const { properties, propertyIds, setPropertyIds, groups, tags, tagAssigns } = usePropertyFilter();
  const [period, setPeriod]               = useState<Period>('current-month');
  const [customRange, setCustomRange]     = useState<{ from: string; to: string } | undefined>(undefined);
  const [activeTab, setActiveTab]         = useState<'resumen' | 'hoy' | 'pendientes' | 'ingresos-egresos' | 'en-curso' | 'calendario'>('resumen');
  const [showUploader, setShowUploader]   = useState(false);
  const [importedBookings, setImportedBookings] = useState<ParsedBooking[]>([]);
  const [calendarDetailBooking, setCalendarDetailBooking] = useState<BookingWithListingRow | null>(null);
  const [calendarDetailLoading, setCalendarDetailLoading] = useState(false);
  const [calendarPayoutBooking, setCalendarPayoutBooking] = useState<BookingWithListingRow | null>(null);
  const [pendingRefreshKey, setPendingRefreshKey] = useState(0);

  const pendingCount = usePendingCount(pendingRefreshKey);

  const { properties: allProperties, bankAccounts: allBankAccounts } = useReferenceData({
    authStatus, withProperties: true, withBankAccounts: true,
  });

  const { kpis, monthlyPnL, exportMonthly, exportMonthlyByBookings, channelBreakdown, payoutBreakdown, payoutAnalysis, granularity, transactions, loading, txLoading } =
    useDashboardData({ period, authStatus, propertyIds, customRange });

  const handleCalendarBookingClick = useCallback(async (bookingId: string) => {
    setCalendarDetailLoading(true);
    const res = await getBooking(bookingId);
    setCalendarDetailLoading(false);
    if (!res.error && res.data) setCalendarDetailBooking(res.data);
  }, []);

  const { from: chartFrom, to: chartTo } = useMemo(
    () => resolvePeriodRange(period, customRange),
    [period, customRange],
  );

  if (authStatus === 'checking') {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <motion.div animate={{ rotate: 360 }} transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}
          className="w-8 h-8 border-2 border-blue-200 border-t-blue-600 rounded-full" />
      </div>
    );
  }

  return (
    <>
      <main className="px-4 sm:px-6 lg:px-8 py-5 sm:py-7 lg:py-8 max-w-7xl mx-auto space-y-6 sm:space-y-8">
        {/* Header */}
        <motion.div
          initial={{ opacity: 0, y: -12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4 }}
          className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4"
        >
          <div data-tour="dashboard-kpis">
            <h2 className="text-3xl font-extrabold text-slate-900 tracking-tight">Panel de Control</h2>
            <div className="flex items-center gap-2 mt-1">
              <p className="text-slate-500">Análisis de tus rentas de corta estancia.</p>
              {kpis?.isDemo && (
                <span className="text-xs px-2 py-0.5 bg-amber-100 text-amber-700 rounded-full font-medium">
                  Modo demo
                </span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            <PropertyMultiSelect properties={properties} value={propertyIds} onChange={setPropertyIds} groups={groups} tags={tags} tagAssigns={tagAssigns} />
            {activeTab !== 'pendientes' && activeTab !== 'hoy' && (
              <span data-tour="period-selector">
                <PeriodSelector value={period} onChange={setPeriod} customRange={customRange} onCustomRangeChange={setCustomRange} />
              </span>
            )}
            {activeTab !== 'pendientes' && activeTab !== 'hoy' && !loading && kpis && (
              <ExportMenu kpis={kpis} monthly={exportMonthly} monthlyByBookings={exportMonthlyByBookings} channels={channelBreakdown} period={period} customRange={customRange} propertyIds={propertyIds} />
            )}
          </div>
        </motion.div>

        {/* Tabs */}
        <div className="flex gap-1 p-1 bg-slate-100 rounded-xl w-fit flex-wrap">
          {(['resumen', 'hoy', 'pendientes', 'ingresos-egresos', 'en-curso', 'calendario'] as const).map(tab => (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              className={`relative px-4 py-2 text-sm font-semibold rounded-lg transition-colors ${
                activeTab === tab
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              {tab === 'resumen'          ? 'Resumen'
                : tab === 'hoy'          ? 'Check-in / Check-out hoy'
                : tab === 'pendientes'   ? 'Pendientes'
                : tab === 'ingresos-egresos' ? 'Ingresos vs Egresos'
                : tab === 'en-curso'     ? 'Reservas en curso'
                : 'Calendario de ocupacion'}
              {tab === 'pendientes' && pendingCount > 0 && (
                <span className="ml-1.5 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 text-[10px] font-bold rounded-full bg-rose-500 text-white leading-none">
                  {pendingCount > 99 ? '99+' : pendingCount}
                </span>
              )}
            </button>
          ))}
        </div>

        {activeTab === 'ingresos-egresos' && kpis && payoutBreakdown ? (
          <IncomeExpenseTab payout={payoutBreakdown} kpis={kpis} granularity={granularity} transactions={transactions} txLoading={txLoading} analysis={payoutAnalysis} />
        ) : activeTab === 'hoy' ? (
          <TodayCheckInOutWidget propertyIds={propertyIds} />
        ) : activeTab === 'pendientes' ? (
          <div className="space-y-6">
            <DepositReturnPendingWidget propertyIds={propertyIds.length > 0 ? propertyIds : null} />
            <RecurringPendingPanel
              propertyIds={propertyIds.length > 0 ? propertyIds : null}
              onChanged={() => setPendingRefreshKey(k => k + 1)}
            />
            <SharedBillsPendingPanel
              propertyIds={propertyIds.length > 0 ? propertyIds : null}
              onChanged={() => setPendingRefreshKey(k => k + 1)}
            />
            <PendingCleaningsWidget propertyIds={propertyIds.length > 0 ? propertyIds : null} />
            <InventoryProblemsWidget propertyIds={propertyIds.length > 0 ? propertyIds : null} />
            {!loading && (
              <p className="text-xs text-slate-400 text-center py-2">
                Los ítems desaparecen de esta vista cuando son resueltos.
              </p>
            )}
          </div>
        ) : activeTab === 'en-curso' ? (
          <ActiveBookingsWidget propertyIds={propertyIds} />
        ) : activeTab === 'calendario' ? (
          <div className="space-y-4">
            {calendarDetailLoading && (
              <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/20 backdrop-blur-sm">
                <div className="bg-white rounded-xl px-6 py-4 shadow-xl flex items-center gap-3">
                  <motion.div animate={{ rotate: 360 }} transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}
                    className="w-5 h-5 border-2 border-blue-200 border-t-blue-600 rounded-full" />
                  <span className="text-sm text-slate-600 font-medium">Cargando reserva…</span>
                </div>
              </div>
            )}
            <OccupancyGrid
                  from={chartFrom}
                  to={chartTo}
                  propertyIds={propertyIds}
                  totalNights={kpis?.totalNights ?? 0}
                  availableNights={kpis?.availableNights ?? 0}
                  occupancyRate={kpis?.occupancyRate ?? 0}
                  breakEvenOccupancy={kpis?.breakEvenOccupancy ?? 0}
                  onBookingClick={handleCalendarBookingClick}
                />
          </div>
        ) : (
          <>
        {/* KPI Grid */}
        <section>
          {loading || !kpis ? <KPISkeleton /> : <DashboardSummary kpis={kpis} />}
        </section>

        {/* Alerts */}
        {!loading && kpis && <AlertsPanel kpis={kpis} monthly={monthlyPnL} />}

        {/* Empty state for new authenticated users */}
        {!loading && authStatus === 'authed' && kpis && kpis.totalBookings === 0 && (
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            className="bg-gradient-to-br from-blue-50 to-indigo-50 border border-blue-200 rounded-2xl p-10 text-center"
          >
          <div className="text-4xl mb-4 text-slate-300">
            <svg xmlns="http://www.w3.org/2000/svg" className="w-12 h-12 mx-auto" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 12l9-9 9 9M5 10v10a1 1 0 001 1h4a1 1 0 001-1v-5h2v5a1 1 0 001 1h4a1 1 0 001-1V10" />
            </svg>
          </div>
            <h3 className="text-xl font-bold text-slate-800 mb-2">¡Bienvenido a STR Analytics!</h3>
            <p className="text-slate-500 mb-8 max-w-md mx-auto">
              Tu cuenta está lista. Comienza importando tus reservas de Airbnb para ver tus métricas financieras en tiempo real.
            </p>
            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              <button
                onClick={() => setShowUploader(true)}
                className="px-6 py-3 bg-blue-600 text-white font-semibold rounded-xl hover:bg-blue-700 transition-colors shadow-sm"
              >
                Importar reservas de Airbnb
              </button>
              <a
                href="/properties"
                className="px-6 py-3 bg-white text-blue-600 font-semibold rounded-xl border border-blue-200 hover:bg-blue-50 transition-colors"
              >
                Crear propiedad
              </a>
            </div>
          </motion.div>
        )}

        {/* Charts + Sidebar */}
        <section className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-6 min-w-0">
            <div data-tour="pnl-chart"><RevenueChart data={monthlyPnL} /></div>
            <div data-tour="occupancy"><OccupancyByProperty
                  granularity={granularity}
                  from={chartFrom}
                  to={chartTo}
                  propertyIds={propertyIds}
                  breakEvenOccupancy={kpis?.breakEvenOccupancy ?? 0}
                /></div>
          </div>

          <motion.aside
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: 0.3, duration: 0.4 }}
            className="space-y-6"
          >
            {/* Quick Actions */}
            <div className="p-6 bg-white border rounded-xl shadow-sm">
              <h3 className="font-bold text-slate-800 mb-4">Acciones Rápidas</h3>
              <div className="grid gap-3">
                {[
                  { label: 'Importar CSV / XLSX de Airbnb', onClick: () => setShowUploader(true) },
                  { label: 'Ver Reservas', href: '/bookings' },
                  { label: 'Registrar Gasto', href: '/expenses' },
                  { label: 'Ver Propiedades', href: '/properties' },
                ].map(item => (
                  item.href ? (
                    <motion.a
                      key={item.label}
                      href={item.href}
                      data-tour={
                        item.href === '/bookings' ? 'nav-bookings'
                        : item.href === '/expenses' ? 'nav-expenses'
                        : item.href === '/properties' ? 'nav-properties'
                        : undefined
                      }
                      whileHover={{ scale: 1.02 }}
                      whileTap={{ scale: 0.98 }}
                      className="w-full text-left px-4 py-3 text-sm font-medium rounded-lg bg-slate-50 text-slate-700 hover:bg-slate-100 transition-colors"
                    >
                      {item.label}
                    </motion.a>
                  ) : (
                    <motion.button
                      key={item.label}
                      type="button"
                      onClick={item.onClick}
                      whileHover={{ scale: 1.02 }}
                      whileTap={{ scale: 0.98 }}
                      className="w-full text-left px-4 py-3 text-sm font-medium rounded-lg bg-blue-50 text-blue-700 hover:bg-blue-100 transition-colors"
                    >
                      {item.label}
                    </motion.button>
                  )
                ))}
              </div>
            </div>

            {/* P&L Waterfall */}
            {!loading && kpis && <PLPanel kpis={kpis} />}

            {/* Import summary */}
            {importedBookings.length > 0 && (
              <motion.div
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                className="p-6 bg-green-50 border border-green-200 rounded-xl"
              >
                <p className="text-sm font-semibold text-green-800 mb-3">✅ Datos importados</p>
                <div className="space-y-2 text-sm">
                  <div className="flex justify-between">
                    <span className="text-green-700">Reservas</span>
                    <span className="font-bold text-green-900">{importedBookings.length}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-green-700">Ingresos</span>
                    <span className="font-bold text-green-900">
                      {formatCurrency(importedBookings.reduce((s, b) => s + b.revenue, 0))}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-green-700">Noches</span>
                    <span className="font-bold text-green-900">
                      {importedBookings.reduce((s, b) => s + b.num_nights, 0)}
                    </span>
                  </div>
                </div>
              </motion.div>
            )}
          </motion.aside>
        </section>

        {/* Imported bookings table */}
        <AnimatePresence>
          {importedBookings.length > 0 && (
            <motion.section
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
            >
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-xl font-bold text-slate-900">Reservas Importadas</h3>
                <span className="text-sm text-slate-500">{importedBookings.length} reservas</span>
              </div>
              <div className="bg-white border rounded-xl shadow-sm overflow-hidden">
                <div className="overflow-x-auto max-h-[400px]">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-slate-50 border-b">
                      <tr>
                        {['Código', 'Estado', 'Huésped', 'Check-in', 'Check-out', 'Noches', 'Anuncio', 'Ingresos'].map(h => (
                          <th key={h} className="text-left px-4 py-3 font-semibold text-slate-500 text-xs uppercase tracking-wider whitespace-nowrap">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {importedBookings.map((b, i) => (
                        <motion.tr
                          key={b.confirmation_code || i}
                          initial={{ opacity: 0, x: -8 }}
                          animate={{ opacity: 1, x: 0 }}
                          transition={{ delay: Math.min(i * 0.02, 0.8) }}
                          className="hover:bg-slate-50 transition-colors"
                        >
                          <td className="px-4 py-3 font-mono text-xs text-slate-500">{b.confirmation_code}</td>
                          <td className="px-4 py-3">
                            <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                              b.status.toLowerCase().includes('complet') ? 'bg-green-100 text-green-700' :
                              b.status.toLowerCase().includes('cancel') ? 'bg-red-100 text-red-700' :
                              'bg-yellow-100 text-yellow-700'
                            }`}>{b.status}</span>
                          </td>
                          <td className="px-4 py-3 font-medium text-slate-800">{b.guest_name}</td>
                          <td className="px-4 py-3 text-slate-500">{formatDateDisplay(b.start_date)}</td>
                          <td className="px-4 py-3 text-slate-500">{formatDateDisplay(b.end_date)}</td>
                          <td className="px-4 py-3 text-center">{b.num_nights}</td>
                          <td className="px-4 py-3 text-slate-600 max-w-[160px] truncate">{b.listing_name}</td>
                          <td className="px-4 py-3 text-right font-semibold text-slate-800">{formatCurrency(b.revenue)}</td>
                        </motion.tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </motion.section>
          )}
        </AnimatePresence>
          </>
        )}
      </main>

      <AnimatePresence>
        {showUploader && (
          <CSVUploader
            onClose={() => setShowUploader(false)}
            onImport={setImportedBookings}
          />
        )}
      </AnimatePresence>

      {calendarDetailBooking && (
        <Suspense fallback={null}>
          <BookingDetailModal
            booking={{
              ...calendarDetailBooking,
              listing_id: calendarDetailBooking.listing_id,
              property_id: calendarDetailBooking.listings?.property_id ?? null,
            }}
            properties={allProperties}
            bankAccounts={allBankAccounts}
            onClose={() => setCalendarDetailBooking(null)}
            onPayout={() => {
              const target = calendarDetailBooking;
              setCalendarDetailBooking(null);
              setCalendarPayoutBooking(target);
            }}
          />
        </Suspense>
      )}

      {calendarPayoutBooking && (
        <Suspense fallback={null}>
          <BookingPayoutModal
            booking={{
              ...calendarPayoutBooking,
              guest_name: calendarPayoutBooking.guest_name ?? '—',
            }}
            bankAccounts={allBankAccounts}
            onClose={() => setCalendarPayoutBooking(null)}
            onSaved={() => setCalendarPayoutBooking(null)}
          />
        </Suspense>
      )}
    </>
  );
}

// ---------- Widget "Depósitos pendientes de devolución" ----------
function DepositReturnPendingWidget({ propertyIds }: { propertyIds?: string[] | null }): JSX.Element | null {
  const [items, setItems] = useState<PendingDepositReturn[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    listPendingDepositReturns().then(res => {
      if (!mounted) return;
      if (!res.error) setItems(res.data ?? []);
      setLoading(false);
    });
    return () => { mounted = false; };
  }, []);

  if (loading) return null;

  const visible = propertyIds && propertyIds.length > 0
    ? items.filter(({ booking }) => booking.property_id && propertyIds.includes(booking.property_id))
    : items;

  if (visible.length === 0) return null;

  const totalToReturn = visible.reduce((s, { balance }) => s + balance.available, 0);

  return (
    <motion.section
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      className="bg-orange-50 rounded-2xl border border-orange-200 p-5 sm:p-6"
    >
      <header className="flex items-start justify-between gap-3 mb-4">
        <div>
          <h2 className="text-lg font-bold text-slate-800 flex items-center gap-2">
            💰 Depósitos pendientes de devolución
            <span className="text-sm font-semibold px-2 py-0.5 rounded-full bg-orange-100 text-orange-700 border border-orange-200">
              {visible.length}
            </span>
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Reservas con depósito de seguridad retenido y saldo pendiente por devolver al huésped.
          </p>
        </div>
        <a href="/bookings" className="text-xs text-orange-700 hover:underline font-medium whitespace-nowrap">
          Ver reservas →
        </a>
      </header>

      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="text-[10px] uppercase text-slate-500 bg-orange-100/60">
            <tr>
              <th className="text-left py-1.5 px-2">Huésped</th>
              <th className="text-left py-1.5 px-2">Checkout</th>
              <th className="text-left py-1.5 px-2">Propiedad</th>
              <th className="text-right py-1.5 px-2">Monto a devolver</th>
              <th className="text-left py-1.5 px-2">Acción</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-orange-100">
            {visible.slice(0, 10).map(({ booking, balance }) => (
              <tr key={booking.id}>
                <td className="py-1.5 px-2 font-medium text-slate-800">
                  {booking.guest_name ?? booking.confirmation_code}
                </td>
                <td className="py-1.5 px-2 text-slate-500 whitespace-nowrap">
                  {formatDateDisplay(booking.end_date)}
                </td>
                <td className="py-1.5 px-2 text-slate-500">
                  {booking.property_name ?? '—'}
                </td>
                <td className="py-1.5 px-2 text-right font-bold text-orange-700 whitespace-nowrap">
                  {formatCurrency(balance.available)}
                </td>
                <td className="py-1.5 px-2">
                  <a
                    href={`/bookings?booking=${booking.id}`}
                    className="text-orange-700 hover:underline font-medium whitespace-nowrap"
                  >
                    Registrar devolución →
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {visible.length > 10 && (
          <p className="text-xs text-slate-400 text-center mt-3">
            +{visible.length - 10} más — ve a{' '}
            <a href="/bookings" className="text-orange-700 hover:underline">reservas</a> para verlos todos.
          </p>
        )}
      </div>

      <div className="mt-4 pt-3 border-t border-orange-200 flex items-center justify-between">
        <span className="text-xs text-slate-500">Total por devolver:</span>
        <span className="text-sm font-bold text-orange-700">{formatCurrency(totalToReturn)}</span>
      </div>
    </motion.section>
  );
}

// ---------- Widget "Aseos pendientes" ----------
function PendingCleaningsWidget({ propertyIds }: { propertyIds?: string[] | null }): JSX.Element | null {
  const [alerts, setAlerts] = useState<BookingAlert[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    listBookingAlerts(60).then(res => {
      if (!mounted) return;
      if (!res.error) {
        setAlerts((res.data ?? []).filter(a => a.issues.includes('cleaning')));
      }
      setLoading(false);
    });
    return () => { mounted = false; };
  }, []);

  if (loading) return null;

  const visible = propertyIds && propertyIds.length > 0
    ? alerts.filter(a => a.property_id && propertyIds.includes(a.property_id))
    : alerts;

  if (visible.length === 0) return null;

  const fmt = (iso: string) => formatDateDisplay(iso);

  return (
    <motion.section
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      className="bg-white rounded-2xl border border-cyan-200 p-5 sm:p-6"
    >
      <header className="flex items-start justify-between gap-3 mb-4">
        <div>
          <h2 className="text-lg font-bold text-slate-800 flex items-center gap-2">
            🧹 Aseos pendientes
            <span className="text-sm font-semibold px-2 py-0.5 rounded-full bg-cyan-100 text-cyan-700">
              {visible.length}
            </span>
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Reservas finalizadas sin aseo registrado como hecho o pagado.
          </p>
        </div>
        <a href="/bookings" className="text-xs text-blue-600 hover:underline whitespace-nowrap">
          Ver reservas →
        </a>
      </header>

      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="text-[10px] uppercase text-slate-500 bg-slate-50">
            <tr>
              <th className="text-left py-1.5 px-2">Huésped</th>
              <th className="text-left py-1.5 px-2">Checkout</th>
              <th className="text-left py-1.5 px-2">Otros pendientes</th>
              <th className="text-left py-1.5 px-2">Acción</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {visible.slice(0, 10).map(a => {
              const otherIssues = a.issues.filter(i => i !== 'cleaning');
              return (
                <tr key={a.id}>
                  <td className="py-1.5 px-2 font-medium text-slate-800">
                    {a.guest_name ?? a.confirmation_code}
                  </td>
                  <td className="py-1.5 px-2 text-slate-500 whitespace-nowrap">{fmt(a.end_date)}</td>
                  <td className="py-1.5 px-2">
                    {otherIssues.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {otherIssues.map(issue => {
                          const labels: Record<string, string> = {
                            checkout: 'Checkout', inventory: 'Inventario', payout: 'Liquidación',
                          };
                          return (
                            <span key={issue} className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 text-[10px] font-semibold">
                              {labels[issue] ?? issue}
                            </span>
                          );
                        })}
                      </div>
                    ) : (
                      <span className="text-slate-300">—</span>
                    )}
                  </td>
                  <td className="py-1.5 px-2">
                    <a
                      href={`/bookings?booking=${a.id}`}
                      className="text-blue-600 hover:underline font-medium whitespace-nowrap"
                    >
                      Registrar aseo →
                    </a>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {visible.length > 10 && (
          <p className="text-xs text-slate-400 text-center mt-3">
            +{visible.length - 10} más — ve a{' '}
            <a href="/bookings" className="text-blue-600 hover:underline">reservas</a> para verlos todos.
          </p>
        )}
      </div>
    </motion.section>
  );
}

// ---------- Bloque 16 — Widget "Items con problemas" ----------
function InventoryProblemsWidget({ propertyIds }: { propertyIds?: string[] | null }): JSX.Element | null {
  const [items, setItems] = useState<InventoryItemRow[]>([]);
  const [recon, setRecon] = useState<DamageReconciliation[]>([]);
  const [propMap, setPropMap] = useState<Map<string, string>>(new Map());
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    Promise.all([listInventoryItems({}), getDamageReconciliations(), listProperties()]).then(([i, r, p]) => {
      if (!mounted) return;
      setItems(i.data ?? []);
      setRecon(r.data ?? []);
      if (p.data) setPropMap(new Map(p.data.map((pr: PropertyRow) => [pr.id, pr.name])));
      setLoading(false);
    });
    return () => { mounted = false; };
  }, []);

  if (loading) return null;

  const filteredItems = propertyIds && propertyIds.length > 0
    ? items.filter(it => propertyIds.includes(it.property_id))
    : items;
  const filteredRecon = propertyIds && propertyIds.length > 0
    ? recon.filter(r => r.property_id && propertyIds.includes(r.property_id))
    : recon;

  const kpis = computeInventoryKpis(filteredItems);
  const openRecon = filteredRecon.filter(r =>
    r.status === 'pending_recovery' || r.status === 'overpaid' || r.status === 'no_charge',
  );
  const totalProblems = kpis.damaged + kpis.needsMaintenance + kpis.lowStock + kpis.depleted;

  if (totalProblems === 0 && openRecon.length === 0) return null;

  const problemItems = filteredItems
    .filter(it => it.status === 'damaged' || it.status === 'needs_maintenance' || it.status === 'depleted')
    .slice(0, 12);
  const totalUnreconciled = openRecon
    .filter(r => r.status === 'pending_recovery')
    .reduce((s, r) => s + Math.abs(r.diff), 0);

  const reconMap = new Map(recon.map(r => [r.item_id, r]));

  function getResolveHref(it: InventoryItemRow): string {
    if (it.status === 'damaged') {
      const r = reconMap.get(it.id);
      if (r?.expense_id && r.expense_status === 'pending') {
        return `/expenses?damage_expense=${r.expense_id}`;
      }
      return `/inventory?item_damage=${it.id}`;
    }
    return `/inventory?item=${it.id}`;
  }

  return (
    <motion.section
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6"
    >
      <header className="flex items-start justify-between gap-3 mb-4">
        <div>
          <h2 className="text-lg font-bold text-slate-800 flex items-center gap-2">📦 Items con problemas</h2>
          <p className="text-xs text-slate-500">Inventario que requiere atención y daños sin reconciliar.</p>
        </div>
        <a href="/inventory" className="text-xs text-blue-600 hover:underline whitespace-nowrap">Ver inventario →</a>
      </header>

      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 mb-4">
        <ProblemKPI label="Dañados" value={kpis.damaged} tone="red" />
        <ProblemKPI label="Mantenimiento" value={kpis.needsMaintenance} tone="amber" />
        <ProblemKPI label="Stock bajo" value={kpis.lowStock} tone="orange" />
        <ProblemKPI label="Agotados" value={kpis.depleted} tone="rose" />
        <ProblemKPI label="Sin reconciliar" value={openRecon.length} tone="slate" />
      </div>

      {totalUnreconciled > 0 && (
        <div className="bg-rose-50 border border-rose-200 rounded-lg px-3 py-2 mb-3 text-xs text-rose-800">
          ⚠ Falta recuperar <strong>{formatCurrency(totalUnreconciled)}</strong> en daños cobrados de menos al huésped/plataforma.
        </div>
      )}

      {problemItems.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="text-[10px] uppercase text-slate-500 bg-slate-50">
              <tr>
                <th className="text-left py-1.5 px-2">Item</th>
                <th className="text-left py-1.5 px-2">Propiedad</th>
                <th className="text-left py-1.5 px-2">Estado</th>
                <th className="text-left py-1.5 px-2">Acción</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {problemItems.map(it => (
                <tr key={it.id}>
                  <td className="py-1.5 px-2 font-medium text-slate-800">{it.name}</td>
                  <td className="py-1.5 px-2 text-slate-500">{propMap.get(it.property_id) ?? '—'}</td>
                  <td className="py-1.5 px-2 text-slate-600">{STATUS_LABEL[it.status]}</td>
                  <td className="py-1.5 px-2"><a href={getResolveHref(it)} className="text-blue-600 hover:underline font-medium whitespace-nowrap text-xs">Resolver →</a></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </motion.section>
  );
}

function ProblemKPI({ label, value, tone }: { label: string; value: number; tone: 'red' | 'amber' | 'orange' | 'rose' | 'slate' }) {
  const toneClass = {
    red:    'bg-red-50 text-red-700 border-red-100',
    amber:  'bg-amber-50 text-amber-700 border-amber-100',
    orange: 'bg-orange-50 text-orange-700 border-orange-100',
    rose:   'bg-rose-50 text-rose-700 border-rose-100',
    slate:  'bg-slate-50 text-slate-700 border-slate-200',
  }[tone];
  return (
    <div className={`border rounded-lg px-3 py-2 ${toneClass}`}>
      <div className="text-[10px] uppercase font-semibold opacity-80">{label}</div>
      <div className="text-xl font-bold tabular-nums">{value}</div>
    </div>
  );
}
