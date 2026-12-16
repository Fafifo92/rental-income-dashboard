import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Regresión: «Unificar» y «Pagar» se quedaban en «Unificando…/Guardando…».
 * supabase.rpc usa `this` internamente; si se guarda en una variable suelta
 * (`const call = supabase.rpc`) lanza antes de llegar a la BD. Este cliente
 * simulado reproduce esa dependencia de `this`.
 */
const calls: Array<{ fn: string; params: Record<string, unknown> }> = [];

vi.mock('@/lib/supabase/client', () => {
  class FakeClient {
    rest = {
      rpc: (fn: string, params: Record<string, unknown>) => {
        calls.push({ fn, params });
        if (fn === 'rpc_merge_vendors') return Promise.resolve({ data: { accounts: 2, bills: 1, expenses: 3 }, error: null });
        if (fn === 'rpc_pay_vendor_accounts') return Promise.resolve({ data: { bill_id: 'b1', paid: 1 }, error: null });
        return Promise.resolve({ data: { remaining: 0 }, error: null });
      },
    };
    rpc(fn: string, params: Record<string, unknown>) {
      return this.rest.rpc(fn, params);
    }
    from() {
      const q = {
        select: () => q,
        eq: () => q,
        single: () => Promise.resolve({ data: { kind: 'insurance', name: 'Manillas' }, error: null }),
      };
      return q;
    }
  }
  return { supabase: new FakeClient() };
});

describe('llamadas RPC de proveedores', () => {
  beforeEach(() => { calls.length = 0; });

  it('mergeVendors llega a la BD y devuelve el resultado', async () => {
    const { mergeVendors } = await import('@/services/vendors');
    const res = await mergeVendors('keep', ['a', 'b']);
    expect(res).toEqual({ data: { accounts: 2, bills: 1, expenses: 3 }, error: null });
    expect(calls[0]).toEqual({ fn: 'rpc_merge_vendors', params: { p_keep: 'keep', p_drop: ['a', 'b'] } });
  });

  it('payVendorAccounts llega a la BD y devuelve el resultado', async () => {
    const { payVendorAccounts } = await import('@/services/sharedBills');
    const res = await payVendorAccounts({
      vendorId: 'v1', yearMonth: '2026-11', paidDate: '2026-12-11', bankAccountId: 'bank',
      category: 'Administración', notes: null, lines: [{ propertyId: 'p1', amount: 39000 }],
    });
    expect(res).toEqual({ data: { billId: 'b1', paid: 1 }, error: null });
    expect(calls[0].fn).toBe('rpc_pay_vendor_accounts');
    expect(calls[0].params.p_lines).toEqual([{ property_id: 'p1', amount: 39000 }]);
  });

  it('unpayVendorAccount llega a la BD', async () => {
    const { unpayVendorAccount } = await import('@/services/sharedBills');
    const res = await unpayVendorAccount('e1');
    expect(res).toEqual({ data: true, error: null });
    expect(calls[0]).toEqual({ fn: 'rpc_unpay_vendor_account', params: { p_expense_id: 'e1' } });
  });
});
