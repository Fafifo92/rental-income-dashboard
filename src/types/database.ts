// Mirror of the Supabase PostgreSQL schema — no `any` allowed.

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type Database = {
  __InternalSupabase: {
    PostgrestVersion: '12';
  };
  public: {
    Tables: {
      profiles: {
        Row: ProfileRow;
        Insert: Omit<ProfileRow, 'created_at'>;
        Update: Partial<Omit<ProfileRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      properties: {
        Row: PropertyRow;
        Insert: Omit<PropertyRow, 'id' | 'created_at'>;
        Update: Partial<Omit<PropertyRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      listings: {
        Row: ListingRow;
        Insert: Omit<ListingRow, 'id' | 'created_at'>;
        Update: Partial<Omit<ListingRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      bookings: {
        Row: BookingRow;
        Insert: Omit<BookingRow, 'id' | 'created_at'>;
        Update: Partial<Omit<BookingRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      expenses: {
        Row: ExpenseRow;
        Insert: Omit<ExpenseRow, 'id' | 'created_at'>;
        Update: Partial<Omit<ExpenseRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      property_recurring_expenses: {
        Row: PropertyRecurringExpenseRow;
        Insert: Omit<PropertyRecurringExpenseRow, 'id' | 'created_at'>;
        Update: Partial<Omit<PropertyRecurringExpenseRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      bank_accounts: {
        Row: BankAccountRow;
        Insert: Omit<BankAccountRow, 'id' | 'created_at'>;
        Update: Partial<Omit<BankAccountRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      booking_payments: {
        Row: BookingPaymentRow;
        Insert: Omit<BookingPaymentRow, 'id' | 'created_at'>;
        Update: Partial<Omit<BookingPaymentRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      booking_adjustments: {
        Row: BookingAdjustmentRow;
        Insert: Omit<BookingAdjustmentRow, 'id' | 'created_at'>;
        Update: Partial<Omit<BookingAdjustmentRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      vendors: {
        Row: VendorRow;
        Insert: Omit<VendorRow, 'id' | 'created_at'>;
        Update: Partial<Omit<VendorRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      booking_cleanings: {
        Row: BookingCleaningRow;
        Insert: Omit<BookingCleaningRow, 'id' | 'created_at'>;
        Update: Partial<Omit<BookingCleaningRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      recurring_expense_periods: {
        Row: RecurringExpensePeriodRow;
        Insert: Omit<RecurringExpensePeriodRow, 'id' | 'created_at'>;
        Update: Partial<Omit<RecurringExpensePeriodRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      user_notification_settings: {
        Row: UserNotificationSettingsRow;
        Insert: Omit<UserNotificationSettingsRow, 'updated_at'> & { updated_at?: string };
        Update: Partial<Omit<UserNotificationSettingsRow, 'user_id'>>;
        Relationships: [];
      };
      vendor_properties: {
        Row: VendorPropertyRow;
        Insert: Omit<VendorPropertyRow, 'id' | 'created_at'>;
        Update: Partial<Omit<VendorPropertyRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      cleaner_groups: {
        Row: CleanerGroupRow;
        Insert: Omit<CleanerGroupRow, 'id' | 'created_at'>;
        Update: Partial<Omit<CleanerGroupRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      cleaner_group_members: {
        Row: CleanerGroupMemberRow;
        Insert: CleanerGroupMemberRow;
        Update: Partial<CleanerGroupMemberRow>;
        Relationships: [];
      };
      inventory_categories: {
        Row: InventoryCategoryRow;
        Insert: Omit<InventoryCategoryRow, 'id' | 'created_at'>;
        Update: Partial<Omit<InventoryCategoryRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      inventory_items: {
        Row: InventoryItemRow;
        Insert: Omit<InventoryItemRow, 'id' | 'created_at' | 'updated_at'>;
        Update: Partial<Omit<InventoryItemRow, 'id' | 'created_at' | 'updated_at'>>;
        Relationships: [];
      };
      inventory_movements: {
        Row: InventoryMovementRow;
        Insert: Omit<InventoryMovementRow, 'id' | 'created_at'>;
        Update: Partial<Omit<InventoryMovementRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      inventory_maintenance_schedules: {
        Row: MaintenanceScheduleRow;
        Insert: Omit<MaintenanceScheduleRow, 'id' | 'created_at' | 'updated_at'>;
        Update: Partial<Omit<MaintenanceScheduleRow, 'id' | 'created_at' | 'updated_at'>>;
        Relationships: [];
      };
      audit_log: {
        Row: AuditLogRow;
        Insert: never;  // sólo vía trigger SECURITY DEFINER
        Update: never;  // append-only
        Relationships: [];
      };
      credit_pools: {
        Row: CreditPoolRow;
        Insert: Omit<CreditPoolRow, 'id' | 'created_at'>;
        Update: Partial<Omit<CreditPoolRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      credit_pool_consumptions: {
        Row: CreditPoolConsumptionRow;
        Insert: Omit<CreditPoolConsumptionRow, 'id' | 'created_at'>;
        Update: Partial<Omit<CreditPoolConsumptionRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      credit_pool_properties: {
        Row: CreditPoolPropertyRow;
        Insert: Omit<CreditPoolPropertyRow, 'created_at'>;
        Update: Partial<Omit<CreditPoolPropertyRow, 'created_at'>>;
        Relationships: [];
      };
      shared_bills: {
        Row: SharedBillRow;
        Insert: Omit<SharedBillRow, 'id' | 'created_at'>;
        Update: Partial<Omit<SharedBillRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      property_groups: {
        Row: PropertyGroupRow;
        Insert: Omit<PropertyGroupRow, 'id' | 'created_at'>;
        Update: Partial<Omit<PropertyGroupRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      property_tags: {
        Row: PropertyTagRow;
        Insert: Omit<PropertyTagRow, 'id' | 'created_at'>;
        Update: Partial<Omit<PropertyTagRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      property_tag_assignments: {
        Row: PropertyTagAssignmentRow;
        Insert: Omit<PropertyTagAssignmentRow, 'created_at'> & { created_at?: string };
        Update: Partial<PropertyTagAssignmentRow>;
        Relationships: [];
      };
      account_deposits: {
        Row: AccountDepositRow;
        Insert: Omit<AccountDepositRow, 'id' | 'created_at'>;
        Update: Partial<Omit<AccountDepositRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      booking_deposit_applications: {
        Row: BookingDepositApplicationRow;
        Insert: Omit<BookingDepositApplicationRow, 'id' | 'created_at'>;
        Update: Partial<Omit<BookingDepositApplicationRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      admin_set_account_status: {
        Args: { target_id: string; new_status: string };
        Returns: void;
      };
      admin_delete_user: {
        Args: { target_id: string };
        Returns: void;
      };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

export type AccountStatus = 'pending' | 'approved' | 'suspended';

export type ProfileRow = {
  id: string;
  email: string;
  full_name: string | null;
  role: 'admin' | 'owner';
  status: AccountStatus;
  approved_at: string | null;
  approved_by: string | null;
  created_at: string;
};

export type PropertyRow = {
  id: string;
  owner_id: string;
  name: string;
  address: string | null;
  base_currency: string;
  estrato: number | null;
  bedrooms: number | null;
  max_guests: number | null;
  notes: string | null;
  created_at: string;
  default_cleaning_fee: number | null;
  /** Registro Nacional de Turismo (Colombia). */
  rnt: string | null;
  group_id: string | null;
  /** Primer día en que ya no se administra (NULL = activa). migration_060. */
  archived_at?: string | null;
};

export type PropertyGroupRow = {
  id: string;
  owner_id: string;
  name: string;
  color: string;
  sort_order: number;
  created_at: string;
};

export type PropertyTagRow = {
  id: string;
  owner_id: string;
  name: string;
  color: string;
  created_at: string;
};

export type PropertyTagAssignmentRow = {
  property_id: string;
  tag_id: string;
  owner_id: string;
  created_at: string;
};

export type PropertyRecurringExpenseRow = {
  id: string;
  property_id: string;
  category: string;
  amount: number;
  is_active: boolean;
  day_of_month: number | null;
  description: string | null;
  created_at: string;
  valid_from: string;
  valid_to: string | null;
  vendor: string | null;
  person_in_charge: string | null;
  vendor_id: string | null;
  is_shared: boolean;
};

export type BankAccountRow = {
  id: string;
  owner_id: string;
  name: string;
  bank: string | null;
  account_type: 'ahorros' | 'corriente' | 'billetera' | 'crédito' | 'otro' | null;
  account_number_mask: string | null;
  currency: string;
  opening_balance: number;
  is_active: boolean;
  notes: string | null;
  created_at: string;
  is_credit: boolean;
  credit_limit: number | null;
  /** Cuenta especial de efectivo: existe siempre, no se puede crear ni eliminar. */
  is_cash: boolean;
};

/** Depósito manual en una cuenta bancaria (fuera de la contabilidad de reservas). */
export type AccountDepositRow = {
  id: string;
  owner_id: string;
  account_id: string;
  amount: number;
  deposit_date: string;
  notes: string | null;
  created_at: string;
};

/** Pago parcial o total registrado contra una reserva. */
export type BookingPaymentRow = {
  id: string;
  owner_id: string;
  booking_id: string;
  amount: number;
  bank_account_id: string | null;
  payment_date: string | null;
  notes: string | null;
  created_at: string;
};

export type BookingAdjustmentKind = 'extra_income' | 'discount' | 'damage_charge' | 'platform_refund' | 'extra_guest_fee';

export type BookingAdjustmentRow = {
  id: string;
  booking_id: string;
  kind: BookingAdjustmentKind;
  amount: number;
  description: string | null;
  date: string;
  created_at: string;
  bank_account_id: string | null;
};

export type ListingRow = {
  id: string;
  property_id: string;
  external_name: string;
  source: string;
  created_at: string;
};

export type BookingRow = {
  id: string;
  listing_id: string;
  confirmation_code: string;
  guest_name: string | null;
  start_date: string;
  end_date: string;
  booked_at: string | null;
  num_nights: number;
  num_adults: number;
  num_children: number;
  total_revenue: number;
  status: string | null;
  raw_data: Record<string, unknown> | null;
  created_at: string;
  channel: string | null;
  gross_revenue: number | null;
  channel_fees: number | null;
  taxes_withheld: number | null;
  net_payout: number | null;
  payout_bank_account_id: string | null;
  payout_date: string | null;
  currency: string | null;
  exchange_rate: number | null;
  notes: string | null;
  checkin_done: boolean;
  checkout_done: boolean;
  inventory_checked: boolean;
  operational_notes: string | null;
  /** Monto del depósito de seguridad cobrado al huésped (si aplica). */
  security_deposit: number | null;
  /** Cuenta bancaria donde se recibió el depósito de seguridad. */
  deposit_bank_account_id: string | null;
  /** Estado agregado del depósito.
   *  - none:               no se cobró depósito
   *  - received:           recibido, sin devoluciones ni aplicaciones
   *  - applied_to_damage:  parte/total se usó para daños (sin devolución al huésped)
   *  - partial_return:     se devolvió al huésped solo una parte
   *  - mixed:              hubo aplicación a daño + devolución al huésped
   *  - returned:           ya no queda nada retenido al huésped (cerrado)
   *  Este campo es DERIVADO de booking_deposit_applications via trigger. */
  deposit_status: DepositStatus;
  /** Monto devuelto al huésped (sumatoria de filas returned_to_guest). LEGACY: derivado. */
  deposit_returned_amount: number | null;
  /** Fecha de la última devolución (max de applied_date en returned_to_guest). LEGACY: derivado. */
  deposit_return_date: string | null;
};

export type DepositStatus =
  | 'none'
  | 'received'
  | 'partial_return'
  | 'returned'
  | 'applied_to_damage'
  | 'mixed';

export type BookingDepositApplicationKind =
  | 'applied_to_damage'
  | 'surplus_to_income'
  | 'returned_to_guest';

/** Aplicación individual del depósito de seguridad de una reserva. */
export type BookingDepositApplicationRow = {
  id: string;
  owner_id: string;
  booking_id: string;
  /** Gasto de reparación al que se aplicó (solo para kind='applied_to_damage'). */
  expense_id: string | null;
  kind: BookingDepositApplicationKind;
  amount: number;
  applied_date: string;
  notes: string | null;
  created_at: string;
};

export type ExpenseRow = {
  id: string;
  owner_id: string;
  property_id: string | null;
  category: string;
  type: 'fixed' | 'variable';
  amount: number;
  currency: string;
  date: string;
  description: string | null;
  status: 'pending' | 'paid' | 'partial';
  created_at: string;
  bank_account_id: string | null;
  booking_id: string | null;
  vendor: string | null;
  person_in_charge: string | null;
  adjustment_id: string | null;
  vendor_id: string | null;
  shared_bill_id: string | null;
  subcategory: string | null;
  expense_group_id: string | null;
};

export type VendorKind = 'utility' | 'admin' | 'business_service' | 'maintenance' | 'cleaner' | 'insurance' | 'tax' | 'other';

// ── Taxonomía Fase 16 (4+3) ──
export type ExpenseSection = 'property' | 'booking';

export type ExpenseSubcategory =
  // Sección 1: sobre propiedades
  | 'utilities'         // 1.1 Servicios públicos
  | 'administration'    // 1.2 Administración (admin, predial, seguros inmueble, valorización)
  | 'maintenance'       // 1.3 Mantenimiento (reparaciones, mejoras)
  | 'stock'             // 1.4 Stock e inventario (compras a granel)
  // Sección 2: sobre reservas
  | 'cleaning'          // 2.1 Aseo y lavandería del turn
  | 'damage'            // 2.2 Daños del huésped
  | 'guest_amenities'   // 2.3 Atenciones al huésped (welcome kit, regalos)
  | 'penalty';          // 2.4 Multas por cancelación

export const EXPENSE_SUBCATEGORY_META: Record<ExpenseSubcategory, {
  section: ExpenseSection; label: string; icon: string; description: string;
}> = {
  utilities:       { section: 'property', label: 'Servicios públicos',      icon: '⚡', description: 'Luz, agua, gas, internet, basura' },
  administration:  { section: 'property', label: 'Administración',          icon: '📋', description: 'Admin edificio, predial, seguros, valorización' },
  maintenance:     { section: 'property', label: 'Mantenimiento',           icon: '🔧', description: 'Reparaciones, mejoras, pintura' },
  stock:           { section: 'property', label: 'Stock e inventario',      icon: '📦', description: 'Compras a granel: papel, jabón, sábanas nuevas' },
  cleaning:        { section: 'booking',  label: 'Aseo y lavandería',       icon: '🧹', description: 'Pago al cleaner del turn + insumos usados' },
  damage:          { section: 'booking',  label: 'Daños del huésped',       icon: '⚠️', description: 'Daños causados durante la reserva' },
  guest_amenities: { section: 'booking',  label: 'Atenciones al huésped',   icon: '🎁', description: 'Welcome kit, regalos, snacks específicos' },
  penalty:         { section: 'booking',  label: 'Multas por cancelación',  icon: '🚫', description: 'Penalizaciones y multas por cancelación de reservas' },
};

export type ExpenseCategory =
  | 'Servicios públicos'
  | 'Administración'
  | 'Mantenimiento'
  | 'Stock e inventario'
  | 'Aseo y lavandería'
  | 'Aseo'
  | 'Insumos de aseo'
  | 'Daños del huésped'
  | 'Atenciones al huésped'
  | 'Multas por cancelación'
  | 'Otros';

export const EXPENSE_CATEGORIES: ExpenseCategory[] = [
  'Servicios públicos',
  'Administración',
  'Mantenimiento',
  'Stock e inventario',
  'Aseo y lavandería',
  'Aseo',
  'Insumos de aseo',
  'Daños del huésped',
  'Atenciones al huésped',
  'Multas por cancelación',
  'Otros',
];

/** Mapea categoría visible ↔ subcategoría canónica (id estable). */
export const SUBCATEGORY_TO_CATEGORY: Record<ExpenseSubcategory, ExpenseCategory> = {
  utilities:       'Servicios públicos',
  administration:  'Administración',
  maintenance:     'Mantenimiento',
  stock:           'Stock e inventario',
  cleaning:        'Aseo y lavandería',
  damage:          'Daños del huésped',
  guest_amenities: 'Atenciones al huésped',
  penalty:         'Multas por cancelación',
};

export type VendorRow = {
  id: string;
  owner_id: string;
  name: string;
  kind: VendorKind;
  contact: string | null;
  notes: string | null;
  active: boolean;
  created_at: string;
  category: string | null;
  default_amount: number | null;
  day_of_month: number | null;
  is_variable: boolean;
  start_year_month: string | null;
};

export type VendorPropertyRow = {
  id: string;
  vendor_id: string;
  property_id: string;
  share_percent: number | null;
  fixed_amount: number | null;
  /** N° de contrato / referencia de pago del servicio para esta propiedad (migration_059). */
  reference_code?: string | null;
  created_at: string;
};

export type SharedBillRow = {
  id: string;
  vendor_id: string;
  year_month: string;
  total_amount: number;
  paid_date: string;
  bank_account_id: string | null;
  category: string | null;
  notes: string | null;
  created_at: string;
};

export type CleaningStatus = 'pending' | 'done' | 'paid';

export type BookingCleaningRow = {
  id: string;
  booking_id: string;
  cleaner_id: string | null;
  fee: number;
  status: CleaningStatus;
  done_date: string | null;
  paid_date: string | null;
  notes: string | null;
  created_at: string;
  supplies_amount: number;
  reimburse_to_cleaner: boolean;
};

export type RecurringPeriodStatus = 'paid' | 'skipped';

export type RecurringExpensePeriodRow = {
  id: string;
  recurring_id: string;
  year_month: string;   // 'YYYY-MM'
  status: RecurringPeriodStatus;
  expense_id: string | null;
  paid_at: string | null;
  amount: number | null;
  note: string | null;
  created_at: string;
};

export type NotificationCadence = 'daily' | 'every_2_days' | 'weekly';

export type UserNotificationSettingsRow = {
  user_id: string;
  reminders_enabled: boolean;
  email_enabled: boolean;
  lead_days: number;
  repeat_cadence: NotificationCadence;
  send_hour: number;
  notify_recurring: boolean;
  notify_maintenance: boolean;
  notify_shared_bills: boolean;
  notify_damage: boolean;
  notify_cleaner: boolean;
  timezone: string;
  updated_at: string;
};

export type CleanerGroupRow = {
  id: string;
  owner_id: string;
  name: string;
  color: string | null;
  created_at: string;
};

export type CleanerGroupMemberRow = {
  group_id: string;
  cleaner_id: string;
};

export type InventoryItemStatus = 'good' | 'needs_maintenance' | 'damaged' | 'lost' | 'depleted' | 'end_of_life';

export type InventoryMovementType =
  | 'added'
  | 'used'
  | 'damaged'
  | 'repaired'
  | 'restocked'
  | 'discarded'
  | 'lost'
  | 'status_change';

export type InventoryCategoryRow = {
  id: string;
  owner_id: string;
  name: string;
  icon: string | null;
  created_at: string;
};

export type InventoryItemRow = {
  id: string;
  owner_id: string;
  property_id: string;
  category_id: string | null;
  name: string;
  description: string | null;
  location: string | null;
  status: InventoryItemStatus;
  quantity: number;
  unit: string | null;
  min_stock: number | null;
  is_consumable: boolean;
  purchase_date: string | null;
  purchase_price: number | null;
  expected_lifetime_months: number | null;
  photo_url: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
};

export type InventoryMovementRow = {
  id: string;
  owner_id: string;
  item_id: string;
  type: InventoryMovementType;
  quantity_delta: number;
  new_status: InventoryItemStatus | null;
  notes: string | null;
  related_booking_id: string | null;
  related_expense_id: string | null;
  created_at: string;
};

// ─── Credit pools (seguros por créditos / bolsas) ───────────────────────────

export type CreditPoolConsumptionRule =
  | 'per_person_per_night'
  | 'per_person_per_booking'
  | 'per_booking';

export type CreditPoolStatus = 'active' | 'depleted' | 'archived';

export type CreditPoolRow = {
  id: string;
  owner_id: string;
  vendor_id: string | null;
  name: string;
  credits_total: number;
  credits_used: number;
  total_price: number;
  consumption_rule: CreditPoolConsumptionRule;
  credits_per_unit: number;
  child_weight: number;
  activated_at: string;
  expires_at: string | null;
  status: CreditPoolStatus;
  notes: string | null;
  /** Liga la bolsa al expense de compra/recarga (null = creada manualmente). */
  expense_id: string | null;
  created_at: string;
};

export type CreditPoolConsumptionRow = {
  id: string;
  owner_id: string;
  pool_id: string;
  booking_id: string;
  units: number;
  credits_used: number;
  occurred_at: string;
  notes: string | null;
  /** Precio/crédito congelado al momento del consumo. Blinda reportes. */
  unit_price_snapshot: number | null;
  created_at: string;
};

/**
 * Cobertura por propiedad SOLO cuando la bolsa no tiene vendor_id.
 * Si la bolsa tiene vendor, la cobertura sale de vendor_properties.
 */
export type CreditPoolPropertyRow = {
  pool_id: string;
  property_id: string;
  created_at: string;
};

// ─── Inventory maintenance schedules ─────────────────────────────────────────

export type MaintenanceScheduleStatus = 'pending' | 'done' | 'cancelled';

export type MaintenanceScheduleRow = {
  id: string;
  owner_id: string;
  item_id: string;
  property_id: string;
  title: string;
  description: string | null;
  scheduled_date: string; // ISO date 'YYYY-MM-DD'
  status: MaintenanceScheduleStatus;
  notify_before_days: number;
  email_notify: boolean;
  is_recurring: boolean;
  recurrence_days: number | null;
  expense_registered: boolean;
  created_at: string;
  updated_at: string;
};

// ─── Audit log (migration_039) ────────────────────────────────────────────────

export type AuditLogAction = 'insert' | 'update' | 'delete';

/** Registro append-only de cambios en entidades críticas.
 *  Sólo lectura desde el cliente — escritura exclusivamente vía trigger. */
export type AuditLogRow = {
  id: number;           // BIGSERIAL
  user_id: string | null;
  table_name: string;
  record_id: string;
  action: AuditLogAction;
  old_data: Record<string, unknown> | null;
  new_data: Record<string, unknown> | null;
  occurred_at: string;
};
