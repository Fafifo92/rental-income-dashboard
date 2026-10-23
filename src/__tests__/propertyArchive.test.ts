import { describe, it, expect } from 'vitest';
import { isPropertyArchived, sortActiveFirst, selectableProperties, wasManagedInMonth } from '@/lib/propertyStatus';
import { __testables } from '@/services/financial';

const { computeCore, buildMonthlyPnL } = __testables;

describe('propertyStatus', () => {
  const props = [
    { id: 'a', name: 'A', archived_at: null },
    { id: 'b', name: 'B', archived_at: '2026-06-01' },
    { id: 'c', name: 'C', archived_at: '2099-01-01' }, // archivo programado a futuro: hoy sigue activa
  ];

  it('detecta archivadas a una fecha', () => {
    expect(isPropertyArchived(props[0], '2026-10-22')).toBe(false);
    expect(isPropertyArchived(props[1], '2026-10-22')).toBe(true);
    expect(isPropertyArchived(props[1], '2026-05-31')).toBe(false);
    expect(isPropertyArchived(props[2], '2026-10-22')).toBe(false);
  });

  it('ordena activas primero y filtra seleccionables conservando la elegida', () => {
    expect(sortActiveFirst(props).map(p => p.id)).toEqual(['a', 'c', 'b']);
    expect(selectableProperties(props).map(p => p.id)).toEqual(['a', 'c']);
    expect(selectableProperties(props, ['b']).map(p => p.id)).toEqual(['a', 'b', 'c']);
  });

  it('sabe si se administraba en un mes', () => {
    expect(wasManagedInMonth(props[1], '2026-05')).toBe(true);
    expect(wasManagedInMonth(props[1], '2026-06')).toBe(false);
    expect(wasManagedInMonth(props[0], '2030-01')).toBe(true);
  });
});

describe('ocupación con propiedades archivadas', () => {
  const june = { from: new Date('2026-06-01T00:00:00'), to: new Date('2026-06-30T00:00:00') };
  const bookings = [
    // Reserva de la propiedad archivada ANTES de su archivo: su ingreso sigue contando
    { id: 'b1', start_date: '2026-06-02', end_date: '2026-06-05', num_nights: 3, revenue: 600_000, status: 'Completada' },
  ];

  it('una archivada a mitad de mes sólo suma sus días administrados', () => {
    const cap = [{ archived_at: null }, { archived_at: '2026-06-16' }];
    const k = computeCore(bookings, [], [], june, cap);
    expect(k.availableNights).toBe(30 + 15);
    expect(k.grossRevenue).toBe(600_000);
  });

  it('una archivada antes del período no suma noches disponibles', () => {
    const k = computeCore([], [], [], june, [{ archived_at: null }, { archived_at: '2026-01-01' }]);
    expect(k.availableNights).toBe(30);
  });

  it('con un número se mantiene el cálculo histórico', () => {
    expect(computeCore([], [], [], june, 2).availableNights).toBe(60);
  });

  it('el P&L mensual reparte la capacidad por mes', () => {
    const range = { from: new Date('2026-05-01T00:00:00'), to: new Date('2026-07-31T00:00:00') };
    const rows = buildMonthlyPnL([], [], [], range, 'month', [{ archived_at: null }, { archived_at: '2026-06-16' }]);
    expect(rows.map(r => r.availableNights)).toEqual([31 + 31, 30 + 15, 31]);
  });
});
