import { describe, it, expect } from 'vitest';
import {
  buildFilteredIncomeExpense, summarizeExpenseGroups, summarizeIncomeChannels,
  summarizeVendorKinds, summarizeExpenseVendors, listFilteredExpenses, listFilteredIncome,
  DEFAULT_INCOME_EXPENSE_FILTERS, type PayoutAnalysisInput,
} from '@/services/financial';
import type { Expense } from '@/types';

const range = { from: new Date('2026-01-01T00:00:00'), to: new Date('2026-02-28T23:59:59') };

const input: PayoutAnalysisInput = {
  range,
  chartRange: range,
  granularity: 'month',
  bookings: [
    { id: 'b1', start_date: '2026-01-05', end_date: '2026-01-08', num_nights: 3, revenue: 900_000, status: 'Completada', channel: 'airbnb', payout_bank_account_id: 'acc', net_payout: 900_000 },
    { id: 'b2', start_date: '2026-02-03', end_date: '2026-02-05', num_nights: 2, revenue: 500_000, status: 'Completada', channel: 'direct', payout_bank_account_id: null, net_payout: null },
    { id: 'b3', start_date: '2026-02-10', end_date: '2026-02-12', num_nights: 2, revenue: 300_000, status: 'Cancelada', channel: 'airbnb', payout_bank_account_id: null, net_payout: null },
  ],
  adjustments: [
    { kind: 'damage_charge', amount: 50_000, date: '2026-01-20', bank_account_id: 'acc' },
  ],
  expenses: [
    { id: 'e1', category: 'Servicios públicos', subcategory: 'utilities', type: 'fixed', amount: 120_000, date: '2026-01-15', description: 'Luz', status: 'paid', property_id: 'p1' },
    { id: 'e2', category: 'Aseo', subcategory: 'cleaning', type: 'variable', amount: 60_000, date: '2026-01-08', description: null, status: 'paid', property_id: 'p1' },
    { id: 'e3', category: 'Mantenimiento', subcategory: 'maintenance', type: 'variable', amount: 200_000, date: '2026-02-11', description: null, status: 'paid', property_id: 'p1' },
  ] as Expense[],
};

describe('buildFilteredIncomeExpense', () => {
  it('sin filtros reproduce el cálculo original', () => {
    const r = buildFilteredIncomeExpense(input, DEFAULT_INCOME_EXPENSE_FILTERS);
    expect(r.period.received).toBe(950_000);   // payout + ajuste con cuenta
    expect(r.period.expected).toBe(500_000);   // reserva sin cuenta (la cancelada no cuenta)
    expect(r.totalExpenses).toBe(380_000);
    expect(r.fixedExpenses).toBe(120_000);
    expect(r.chart.monthlyBreakdown.map(m => m.expenses)).toEqual([180_000, 200_000]);
  });

  it('filtra egresos por grupo (servicios públicos) y por naturaleza', () => {
    const onlyUtilities = buildFilteredIncomeExpense(input, { ...DEFAULT_INCOME_EXPENSE_FILTERS, expenseGroups: ['utilities'] });
    expect(onlyUtilities.totalExpenses).toBe(120_000);
    const variable = buildFilteredIncomeExpense(input, { ...DEFAULT_INCOME_EXPENSE_FILTERS, expenseNature: 'variable' });
    expect(variable.totalExpenses).toBe(260_000);
  });

  it('filtra ingresos por canal y fuente', () => {
    const direct = buildFilteredIncomeExpense(input, { ...DEFAULT_INCOME_EXPENSE_FILTERS, channels: ['direct'], includeAdjustments: false });
    expect(direct.period.received).toBe(0);
    expect(direct.period.expected).toBe(500_000);
    const onlyAdj = buildFilteredIncomeExpense(input, { ...DEFAULT_INCOME_EXPENSE_FILTERS, includeBookings: false });
    expect(onlyAdj.period.received).toBe(50_000);
  });

  it('filtra por tipo de proveedor, proveedor, categoría y texto', () => {
    const withVendors: PayoutAnalysisInput = {
      ...input,
      vendors: [
        { id: 'v-luz', name: 'Air-e', kind: 'utility' },
        { id: 'v-aseo', name: 'Dora', kind: 'cleaner' },
      ],
      expenses: input.expenses.map(e =>
        e.id === 'e1' ? { ...e, vendor_id: 'v-luz' } : e.id === 'e2' ? { ...e, vendor_id: 'v-aseo' } : e,
      ),
    };
    const base = DEFAULT_INCOME_EXPENSE_FILTERS;
    expect(buildFilteredIncomeExpense(withVendors, { ...base, vendorKinds: ['utility'] }).totalExpenses).toBe(120_000);
    expect(buildFilteredIncomeExpense(withVendors, { ...base, vendorKinds: ['none'] }).totalExpenses).toBe(200_000);
    expect(buildFilteredIncomeExpense(withVendors, { ...base, vendors: ['id:v-aseo'] }).totalExpenses).toBe(60_000);
    expect(buildFilteredIncomeExpense(withVendors, { ...base, categories: ['Mantenimiento'] }).totalExpenses).toBe(200_000);
    expect(buildFilteredIncomeExpense(withVendors, { ...base, search: 'LUZ' }).totalExpenses).toBe(120_000);

    const kinds = summarizeVendorKinds(withVendors);
    expect(kinds.map(k => k.key)).toEqual(['none', 'utility', 'cleaner']);
    const vendors = summarizeExpenseVendors(withVendors);
    expect(vendors.find(v => v.key === 'id:v-luz')?.label).toBe('Air-e');

    const rows = listFilteredExpenses({ ...withVendors, properties: [{ id: 'p1', name: 'Apto 811' }] }, { ...base, vendorKinds: ['utility'] });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ vendor: 'Air-e', property: 'Apto 811', recurring: true, amount: 120_000 });
    const income = listFilteredIncome(withVendors, base);
    expect(income.map(i => i.amount).sort((a, b) => a - b)).toEqual([50_000, 500_000, 900_000]);
  });

  it('resume grupos y canales del período', () => {
    expect(summarizeExpenseGroups(input).map(g => g.key)).toEqual(['maintenance', 'utilities', 'cleaning']);
    const channels = summarizeIncomeChannels(input);
    expect(channels.find(c => c.key === 'airbnb')?.count).toBe(1); // la cancelada no cuenta
    expect(channels.find(c => c.key === 'direct')?.total).toBe(500_000);
  });
});
