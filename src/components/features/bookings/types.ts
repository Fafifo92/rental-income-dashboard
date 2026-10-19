import type { BookingFilters } from '@/services/bookings';

export interface DisplayBooking {
  id: string;
  confirmation_code: string;
  guest_name: string;
  start_date: string;
  end_date: string;
  num_nights: number;
  total_revenue: number;
  status: string;
  listing_name: string;
  property_name?: string | null;
  listing_id?: string | null;
  /** Resolved from listings join — available without needing the separate listings cache. */
  property_id?: string | null;
  channel?: string | null;
  gross_revenue?: number | null;
  channel_fees?: number | null;
  net_payout?: number | null;
  payout_bank_account_id?: string | null;
  payout_date?: string | null;
  notes?: string | null;
  num_adults?: number | null;
  num_children?: number | null;
  checkin_done?: boolean;
  checkout_done?: boolean;
  inventory_checked?: boolean;
  operational_notes?: string | null;
  isDemo?: boolean;
  /** Depósito de seguridad cobrado al huésped (si aplica). */
  security_deposit?: number | null;
  deposit_bank_account_id?: string | null;
  deposit_status?: 'none' | 'received' | 'partial_return' | 'returned' | 'applied_to_damage' | 'mixed';
  deposit_returned_amount?: number | null;
  deposit_return_date?: string | null;
  /** Cuánto del depósito se aplicó a daños (derivado de booking_deposit_applications). */
  deposit_applied_amount?: number;
  /** Cuánto del depósito se convirtió en ingreso (excedente). */
  deposit_surplus_amount?: number;
  /** Saldo del depósito aún retenido al huésped = security_deposit − returned − applied − surplus. */
  deposit_available?: number;
  /** Bruto base ± ajustes: +ingresos adicionales −descuentos. */
  adjusted_gross?: number;
  /** Ajustes de reserva que ya entraron/salieron por cuenta bancaria. */
  banked_adjustments_total?: number;
  /** Neto al banco = net_payout + ajustes bancarizados. */
  net_to_bank?: number | null;
  /** Fecha en que se hizo la reservación (import Airbnb). */
  booked_at?: string | null;
  /** Datos crudos del import (raw_data.airbnb: payouts, tarifas). */
  raw_data?: Record<string, unknown> | null;
}

export interface BookingForm {
  guest_name: string;
  confirmation_code: string;
  start_date: string;
  end_date: string;
  num_nights: string;
  total_revenue: string;
  status: string;
  listing_name: string;
  property_id: string;
  channel: string;
  num_adults: string;
  num_children: string;
  notes: string;
  /** Depósito de seguridad cobrado al huésped (opcional). */
  security_deposit: string;
}

export const EMPTY_FORM: BookingForm = {
  guest_name: '', confirmation_code: '', start_date: '', end_date: '',
  num_nights: '', total_revenue: '', status: 'Reservada', listing_name: '', property_id: '',
  channel: '', num_adults: '1', num_children: '0', notes: '', security_deposit: '',
};

export const EMPTY_FILTERS: BookingFilters = {};
