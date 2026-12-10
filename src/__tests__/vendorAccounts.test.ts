import { describe, it, expect } from 'vitest';
import { findDuplicateVendorGroups, normalizeVendorName, type Vendor } from '@/services/vendors';
import { vendorExpenseMeta } from '@/services/sharedBills';

const v = (id: string, name: string, kind: Vendor['kind'] = 'utility'): Vendor => ({
  id, owner_id: 'o', name, kind, contact: null, notes: null, active: true, created_at: '2026-01-01',
  category: null, default_amount: null, day_of_month: null, is_variable: false, start_year_month: null,
});

describe('proveedores repetidos', () => {
  it('normaliza nombres', () => {
    expect(normalizeVendorName('  Veolia Aguas del Norte ')).toBe('veolia aguas del norte');
    expect(normalizeVendorName('CENS')).toBe(normalizeVendorName('Cens'));
    expect(normalizeVendorName('Gases del Oriente S.A.')).toBe('gases del oriente s a');
  });

  it('agrupa por nombre y tipo, sin aseo ni únicos', () => {
    const groups = findDuplicateVendorGroups([
      v('1', 'Cens'), v('2', 'CENS'), v('3', 'Cens '),
      v('4', 'Tigo', 'business_service'), v('5', 'Tigo', 'business_service'),
      v('6', 'Tigo', 'utility'),
      v('7', 'Dora', 'cleaner'), v('8', 'Dora', 'cleaner'),
      v('9', 'Colgas'),
    ]);
    expect(groups.map(g => [g.name, g.vendors.length])).toEqual([['Cens', 3], ['Tigo', 2]]);
    expect(groups[1].kind).toBe('business_service');
  });
});

describe('vendorExpenseMeta', () => {
  it('arma subcategoría y descripción del gasto', () => {
    expect(vendorExpenseMeta({ kind: 'utility', name: 'Cens' }, '2026-01')).toEqual({
      subcategory: 'utilities',
      description: 'Pago proveedor · Servicios públicos · Cens · ene 26',
    });
    expect(vendorExpenseMeta(null, '2026-12').subcategory).toBeNull();
  });
});
