import { supabase } from '@/lib/supabase/client';
import type { VendorRow, VendorKind } from '@/types/database';
import { isDemoMode } from '@/lib/demoMode';
import { demoBlockWrite, demoWriteBlockedResult } from '@/lib/demoGuard';
import { DEMO_VENDORS } from './demo/fixtures';

export type ServiceResult<T> =
  | { data: T; error: null }
  | { data: null; error: string };

export interface Vendor {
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
  /** Formato 'YYYY-MM'. Si está seteado, no se generarán periodos previos. */
  start_year_month: string | null;
}

const toVendor = (row: VendorRow): Vendor => ({
  id: row.id,
  owner_id: row.owner_id,
  name: row.name,
  kind: row.kind,
  contact: row.contact,
  notes: row.notes,
  active: row.active,
  created_at: row.created_at,
  category: row.category,
  default_amount: row.default_amount,
  day_of_month: row.day_of_month,
  is_variable: row.is_variable ?? false,
  start_year_month: row.start_year_month ?? null,
});

export const listVendors = async (
  kind?: VendorKind,
): Promise<ServiceResult<Vendor[]>> => {
  if (isDemoMode()) {
    const filtered = kind ? DEMO_VENDORS.filter(v => v.kind === kind) : DEMO_VENDORS;
    return { data: filtered.map(toVendor), error: null };
  }
  let q = supabase.from('vendors').select('id, owner_id, name, kind, contact, notes, active, created_at, category, default_amount, day_of_month, is_variable, start_year_month').order('name', { ascending: true });
  if (kind) q = q.eq('kind', kind);
  const { data, error } = await q;
  if (error) return { data: null, error: error.message };
  return { data: (data ?? []).map(toVendor), error: null };
};

export const createVendor = async (
  input: Omit<Vendor, 'id' | 'created_at' | 'owner_id'>,
): Promise<ServiceResult<Vendor>> => {
  if (demoBlockWrite('crear vendedor')) return demoWriteBlockedResult<Vendor>();
  const { data: userData } = await supabase.auth.getUser();
  const owner_id = userData.user?.id;
  if (!owner_id) return { data: null, error: 'No autenticado.' };

  const { data, error } = await supabase
    .from('vendors')
    .insert({ ...input, owner_id })
    .select('id, owner_id, name, kind, contact, notes, active, created_at, category, default_amount, day_of_month, is_variable, start_year_month')
    .single();
  if (error) return { data: null, error: error.message };
  return { data: toVendor(data as VendorRow), error: null };
};

export const updateVendor = async (
  id: string,
  patch: Partial<Omit<Vendor, 'id' | 'created_at' | 'owner_id'>>,
): Promise<ServiceResult<Vendor>> => {
  if (demoBlockWrite('actualizar vendedor')) return demoWriteBlockedResult<Vendor>();
  const { data, error } = await supabase
    .from('vendors')
    .update(patch)
    .eq('id', id)
    .select('id, owner_id, name, kind, contact, notes, active, created_at, category, default_amount, day_of_month, is_variable, start_year_month')
    .single();
  if (error) return { data: null, error: error.message };
  return { data: toVendor(data as VendorRow), error: null };
};

export const deleteVendor = async (id: string): Promise<ServiceResult<true>> => {
  if (demoBlockWrite('eliminar vendedor')) return demoWriteBlockedResult<true>();
  const { error } = await supabase.from('vendors').delete().eq('id', id);
  if (error) return { data: null, error: error.message };
  return { data: true, error: null };
};

// ─── Proveedores repetidos ──────────────────────────────────────────────────

/** Nombre normalizado para detectar repetidos: sin tildes, mayúsculas ni espacios extra. */
export const normalizeVendorName = (name: string): string =>
  name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export interface DuplicateVendorGroup {
  key: string;
  name: string;
  kind: Vendor['kind'];
  vendors: Vendor[];
}

/**
 * Proveedores con el mismo nombre y tipo (p.ej. «Cens» creado una vez por
 * apartamento). El aseo va por su módulo y no se agrupa aquí.
 */
export const findDuplicateVendorGroups = (vendors: Vendor[]): DuplicateVendorGroup[] => {
  const map = new Map<string, Vendor[]>();
  for (const v of vendors) {
    if (v.kind === 'cleaner') continue;
    const key = `${v.kind}::${normalizeVendorName(v.name)}`;
    const arr = map.get(key) ?? [];
    arr.push(v);
    map.set(key, arr);
  }
  return [...map.entries()]
    .filter(([, arr]) => arr.length > 1)
    .map(([key, arr]) => ({ key, name: arr[0].name, kind: arr[0].kind, vendors: arr }))
    .sort((a, b) => b.vendors.length - a.vendors.length || a.name.localeCompare(b.name));
};

/**
 * Unifica proveedores repetidos en `keepId` (migration_061): sus apartamentos
 * pasan a ser cuentas del que se conserva, se juntan las facturas del mismo
 * mes y se mueven gastos, rubros recurrentes y bolsas. Borra los repetidos.
 */
export const mergeVendors = async (
  keepId: string,
  dropIds: string[],
): Promise<ServiceResult<{ accounts: number; bills: number; expenses: number }>> => {
  if (demoBlockWrite('unificar proveedores')) return demoWriteBlockedResult<{ accounts: number; bills: number; expenses: number }>();
  // Llamada en línea (no `const call = supabase.rpc`): rpc usa `this` y
  // separado del cliente lanza «Cannot read properties of undefined».
  const { data, error } = await (supabase.rpc as unknown as (
    fn: string, params: Record<string, unknown>,
  ) => Promise<{ data: { accounts: number; bills: number; expenses: number } | null; error: { message: string } | null }>)(
    'rpc_merge_vendors', { p_keep: keepId, p_drop: dropIds },
  );
  if (error) {
    const hint = /rpc_merge_vendors|could not find the function/i.test(error.message)
      ? ' — aplica supabase/migration_061_vendor_accounts.sql'
      : '';
    return { data: null, error: error.message + hint };
  }
  return { data: data ?? { accounts: 0, bills: 0, expenses: 0 }, error: null };
};
