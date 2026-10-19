import { describe, it, expect } from 'vitest';
import Papa from 'papaparse';
import {
  parseTransactionRows,
  detectDateOrder,
  parseDateWithOrder,
  normalizeConfirmationCode,
  guestNamesLookAlike,
  mergePayoutLines,
  recomputeAirbnbTotals,
  parsePayoutAccount,
} from '@/services/etl';

const HEADER =
  '\uFEFFFecha,Llega en esta fecha,Tipo,Código de confirmación,Fecha de la reservación,Fecha de inicio,Fecha de finalización,Noches,Huésped,Anuncio,Detalles,Código de referencia,Moneda,Monto,Total pagado,Tarifa por servicio,Tarifa de Pago rápido,Tarifa de limpieza,Tarifa por mascotas,Ingresos brutos,Impuestos liquidados por Airbnb,Ingresos del año';

// Filas reales (anonimizadas en nombres de cuenta) del historial de transacciones.
const ROWS = [
  // Payout en COP con una reserva + mascota
  '10/07/2026,10/15/2026,Payout,,,,,,,,"Transferir a Ana Pérez, Savings 9625 (COP)",,COP,,1035748.50,,,,,,,',
  '10/07/2026,,Reservación,HM5PH8W2YK,10/05/2026,10/06/2026,10/11/2026,5,Alex Sánchez,"Central, Acogedor | Silver Park",,,COP,1035748.50,,"234,251.50",,61000.00,37000.00,1270000.00,0.00,2026',
  // Payout que agrupa una resolución + dos reservas
  '06/07/2026,06/12/2026,Payout,,,,,,,,"Transferir a Juan Gómez, Savings 7840 (COP)",0MS2iEISFNcob46ichl8tWYlAoC,COP,,1143584.65,,,,,,,',
  '06/07/2026,,Pago de la resolución,HMBJAHXJ5X,,06/06/2026,06/09/2026,3,Rudyar Saavedra,Vista panorámica,Cobro de la resolución CLA-CPBKDWPJCA de la reservación HMBJAHXJ5X,,COP,29989.40,,,,,,29989.40,,2026',
  '06/07/2026,,Reservación,HMBJAHXJ5X,06/05/2026,06/06/2026,06/09/2026,3,Rudyar Saavedra,Vista panorámica,,,COP,597936.34,,"129,921.91",,60864.00,0.00,727864.00,0.00,2026',
  '06/07/2026,,Reservación,HMNHNXKJXD,06/06/2026,06/06/2026,06/10/2026,4,Laura Diaz,Ubicación Central,,,COP,515658.91,,"112,052.06",,60864.00,0.00,627725.00,0.00,2026',
  // Payout en USD
  '05/25/2026,06/01/2026,Payout,,,,,,,,"Transferir a JUAN GOMEZ, 7840 (USD)",G-BVRBA5XOWSCGZ,USD,,133.03,,,,,,,',
  '05/25/2026,,Reservación,HMZACZDYNF,05/18/2026,05/22/2026,05/24/2026,2,Andres Paez,Vista panorámica,,,COP,490000.11,,"106,469.89",,60864.00,0.00,596470.00,0.00,2026',
  // Reserva cancelada: Reservación + Ajuste que la anula en el mismo payout
  '03/02/2026,03/10/2026,Payout,,,,,,,,"Transferir a JUAN GOMEZ, 7840 (USD)",,USD,,0.00,,,,,,,',
  '03/02/2026,,Reservación,HM9EXBCPP4,03/01/2026,03/01/2026,03/06/2026,5,Lauren ,Ubicación Central,,,COP,672081.62,,"146,033.56",,60864.00,0.00,818115.18,0.00,2026',
  '03/02/2026,,Ajuste de la resolución,HM9EXBCPP4,,03/01/2026,03/06/2026,5,Lauren ,Ubicación Central,Ajuste para la resolución 17723915680572,,COP,-672081.62,,,,,,-672081.62,,2026',
  // Estadía larga pagada en dos payouts
  '11/12/2025,11/19/2025,Payout,,,,,,,,"Transferir a JUAN GOMEZ, 7840 (USD)",0GG2i2pmGRSQeqZGa5bvvPpsYSF,USD,,45.27,,,,,,,',
  '11/12/2025,,Reservación,HMWZ22EKXK,11/05/2025,11/06/2025,11/13/2025,7,Igor Grcman,Vista panorámica,,,COP,169958.39,,"6,292.35",,0.00,0.00,176250.00,0.00,2025',
  '11/10/2025,11/17/2025,Payout,,,,,,,,"Transferir a JUAN GOMEZ, 7840 (USD)",0GG2i3Et6U5AraNMgUbE94GSiX1,USD,,408.98,,,,,,,',
  '11/10/2025,,Reservación,HMWZ22EKXK,11/05/2025,11/06/2025,11/13/2025,7,Igor Grcman,Vista panorámica,,,COP,754098.74,,"27,918.92",,50000.00,0.00,782000.00,0.00,2025',
  // Payout dividido en dos cuentas: líneas idénticas salvo la cuenta
  '04/30/2024,05/08/2024,Payout,,,,,,,,"Transferir a CLAUDIA WOLFF, 7052 (USD)",,USD,,105.73,,,,,,,',
  '04/30/2024,,Reservación,HMB2NB3PKZ,03/27/2024,04/28/2024,05/01/2024,3,Steven Rivera,Acogedor,,,COP,412240.54,,"15,262.55",,22500.00,0.00,427500.00,0.00,2024',
  '04/30/2024,05/08/2024,Payout,,,,,,,,"Transferir a Juan Gomez, 6532 (USD)",,USD,,105.73,,,,,,,',
  '04/30/2024,,Reservación,HMB2NB3PKZ,03/27/2024,04/28/2024,05/01/2024,3,Steven Rivera,Acogedor,,,COP,412240.54,,"15,262.55",,22500.00,0.00,427500.00,0.00,2024',
  // Crédito sin reserva
  '07/23/2024,07/30/2024,Payout,,,,,,,,"Transferir a JUAN GOMEZ, 7840 (USD)",0GG2i2WZ6hmhX4KKf2lrdWyaVx7,USD,,76.00,,,,,,,',
  '07/23/2024,,Varios tipos de crédito,,,,,,,,Thank you for participating in the Host Referral program!,,USD,76.00,,,,,,76.00,,2024',
];

const parse = (today = '2026-10-18') => {
  const res = Papa.parse<Record<string, string>>([HEADER, ...ROWS].join('\n'), {
    header: true,
    skipEmptyLines: true,
    transformHeader: h => h.replace(/^\uFEFF/, '').trim(),
  });
  return parseTransactionRows(res.data, today);
};

describe('parseTransactionRows (historial de transacciones Airbnb)', () => {
  it('lee las fechas como MM/DD/YYYY', () => {
    const { bookings } = parse();
    const b = bookings.find(x => x.confirmation_code === 'HM5PH8W2YK')!;
    expect(b.start_date).toBe('2026-10-06');
    expect(b.end_date).toBe('2026-10-11');
    expect(b.booked_at).toBe('2026-10-05');
    expect(b.num_nights).toBe(5);
  });

  it('usa el Monto (neto al anfitrión) como ingreso y guarda tarifas', () => {
    const b = parse().bookings.find(x => x.confirmation_code === 'HM5PH8W2YK')!;
    expect(b.revenue).toBe(1035748.5);
    expect(b.airbnb?.gross).toBe(1270000);
    expect(b.airbnb?.service_fee).toBe(234251.5);
    expect(b.airbnb?.cleaning_fee).toBe(61000);
    expect(b.airbnb?.pet_fee).toBe(37000);
    expect(b.airbnb?.lines[0].arrival_date).toBe('2026-10-15');
    expect(b.airbnb?.lines[0].account_mask).toBe('9625');
  });

  it('deriva el estado: completada, en curso y cancelada por ajuste', () => {
    const { bookings } = parse('2026-10-08');
    expect(bookings.find(x => x.confirmation_code === 'HM5PH8W2YK')!.status).toBe('En curso');
    expect(bookings.find(x => x.confirmation_code === 'HMNHNXKJXD')!.status).toBe('Completada');
    const cancelled = bookings.find(x => x.confirmation_code === 'HM9EXBCPP4')!;
    expect(cancelled.revenue).toBe(0);
    expect(cancelled.status).toBe('Cancelada');
    expect(cancelled.guest_name).toBe('Lauren');
  });

  it('agrupa una estadía larga pagada en varios payouts', () => {
    const b = parse().bookings.find(x => x.confirmation_code === 'HMWZ22EKXK')!;
    expect(b.airbnb?.lines).toHaveLength(2);
    expect(b.revenue).toBeCloseTo(169958.39 + 754098.74, 2);
    expect(b.airbnb?.cleaning_fee).toBe(50000);
  });

  it('no colapsa líneas idénticas de un payout dividido entre dos cuentas', () => {
    const b = parse().bookings.find(x => x.confirmation_code === 'HMB2NB3PKZ')!;
    expect(b.airbnb?.lines).toHaveLength(2);
    expect(new Set(b.airbnb?.lines.map(l => l.account_mask))).toEqual(new Set(['7052', '6532']));
    expect(b.revenue).toBeCloseTo(824481.08, 2);
  });

  it('prorratea el payout en USD y conserva la moneda', () => {
    const line = parse().bookings.find(x => x.confirmation_code === 'HMZACZDYNF')!.airbnb!.lines[0];
    expect(line.payout_currency).toBe('USD');
    expect(line.payout_amount).toBe(133.03);
    // En un payout con varias líneas el USD se reparte por peso en COP
    const group = parse().bookings.find(x => x.confirmation_code === 'HMNHNXKJXD')!.airbnb!.lines[0];
    expect(group.payout_currency).toBe('COP');
    expect(group.payout_amount).toBe(515658.91);
  });

  it('separa resoluciones y créditos sin reserva', () => {
    const { resolutions, otherCredits, accounts } = parse();
    expect(resolutions).toHaveLength(1);
    expect(resolutions[0]).toMatchObject({ confirmation_code: 'HMBJAHXJ5X', kind: 'damage_charge', amount: 29989.4 });
    expect(otherCredits).toHaveLength(1);
    expect(otherCredits[0].currency).toBe('USD');
    expect(accounts.map(a => a.mask).sort()).toEqual(['6532', '7052', '7840', '9625']);
  });
});

describe('helpers del importador', () => {
  it('detecta el orden de fechas por valores no ambiguos', () => {
    expect(detectDateOrder(['05/04/2026', '10/13/2026'], 'dmy')).toBe('mdy');
    expect(detectDateOrder(['18/12/2025'], 'mdy')).toBe('dmy');
    expect(detectDateOrder(['05/04/2026'], 'dmy')).toBe('dmy');
    expect(parseDateWithOrder('10/09/2026', 'mdy')).toBe('2026-10-09');
    expect(parseDateWithOrder('10/09/2026', 'dmy')).toBe('2026-09-10');
    expect(parseDateWithOrder(new Date(Date.UTC(2025, 11, 18)), 'dmy')).toBe('2025-12-18');
  });

  it('normaliza códigos y compara nombres', () => {
    expect(normalizeConfirmationCode(' hmabc 123 ')).toBe('HMABC123');
    expect(guestNamesLookAlike('Josué Sánchez', 'josue sanchez')).toBe(true);
    expect(guestNamesLookAlike('Igor Grcman', 'Grcman')).toBe(true);
    expect(guestNamesLookAlike('Ana Pérez', 'Luis Gómez')).toBe(false);
  });

  it('extrae la cuenta destino del payout', () => {
    expect(parsePayoutAccount('Transferir a Juan Gómez, Savings 7840 (COP)')).toEqual({ mask: '7840', currency: 'COP' });
    expect(parsePayoutAccount('Transferir a JUAN GOMEZ, 7840 (USD)')).toEqual({ mask: '7840', currency: 'USD' });
  });

  it('mezcla líneas de importaciones solapadas sin duplicar y recalcula', () => {
    const first = parse().bookings.find(x => x.confirmation_code === 'HMWZ22EKXK')!;
    const [a, b] = first.airbnb!.lines;
    const stored = [{ ...a, payment_id: 'pay-1' }];
    const merged = mergePayoutLines(stored, [a, b]);
    expect(merged).toHaveLength(2);
    expect(merged.find(l => l.key === a.key)?.payment_id).toBe('pay-1');
    const re = recomputeAirbnbTotals({ ...first, airbnb: { ...first.airbnb!, lines: merged } }, '2026-10-18');
    expect(re.revenue).toBeCloseTo(924057.13, 2);
    expect(re.status).toBe('Completada');
  });
});
