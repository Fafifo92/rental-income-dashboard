import { supabase } from '@/lib/supabase/client';
import type { ServiceResult } from './expenses';
import type { PropertyRow } from '@/types/database';
import { isDemoMode } from '@/lib/demoMode';
import { demoBlockWrite, demoWriteBlockedResult } from '@/lib/demoGuard';
import { DEMO_PROPERTIES } from './demo/fixtures';
import { sortActiveFirst } from '@/lib/propertyStatus';

const PROPERTY_COLUMNS = 'id, owner_id, name, address, base_currency, estrato, bedrooms, max_guests, notes, created_at, default_cleaning_fee, rnt, group_id';

/** true si el error de PostgREST es porque falta `archived_at` (BD sin migration_060). */
const missingArchiveColumn = (msg: string | undefined): boolean => !!msg && /archived_at/.test(msg);

let archiveColumnAvailable: boolean | null = null;

/**
 * Lista propiedades del dueño. Activas primero y archivadas («ya no se
 * administran») al final. Si la BD aún no tiene `archived_at`, funciona igual
 * (todas activas).
 */
export const listProperties = async (): Promise<ServiceResult<PropertyRow[]>> => {
  if (isDemoMode()) return { data: DEMO_PROPERTIES, error: null };
  const { data: authData, error: authErr } = await supabase.auth.getUser();
  if (authErr || !authData?.user) return { data: null, error: 'No autenticado' };
  const query = (cols: string) => supabase
    .from('properties')
    .select(cols)
    .eq('owner_id', authData.user.id)
    .order('name');
  let res = await query(archiveColumnAvailable === false ? PROPERTY_COLUMNS : `${PROPERTY_COLUMNS}, archived_at`);
  if (res.error && missingArchiveColumn(res.error.message)) {
    archiveColumnAvailable = false;
    res = await query(PROPERTY_COLUMNS);
  } else if (!res.error) {
    archiveColumnAvailable = archiveColumnAvailable ?? true;
  }
  if (res.error) return { data: null, error: res.error.message };
  return { data: sortActiveFirst((res.data ?? []) as unknown as PropertyRow[]), error: null };
};

/** Slim projection used by occupancy charts — only id, name, group_id. */
export const listPropertiesSlim = async (
  propertyIds?: string[],
): Promise<ServiceResult<Array<{ id: string; name: string; group_id: string | null; archived_at?: string | null }>>> => {
  if (isDemoMode()) {
    const filtered = propertyIds?.length
      ? DEMO_PROPERTIES.filter(p => propertyIds.includes(p.id))
      : DEMO_PROPERTIES;
    return { data: filtered.map(p => ({ id: p.id, name: p.name, group_id: p.group_id, archived_at: p.archived_at ?? null })), error: null };
  }
  const run = (cols: string) => {
    let query = supabase.from('properties').select(cols).order('name');
    if (propertyIds?.length) query = query.in('id', propertyIds);
    return query;
  };
  let res = await run(archiveColumnAvailable === false ? 'id, name, group_id' : 'id, name, group_id, archived_at');
  if (res.error && missingArchiveColumn(res.error.message)) {
    archiveColumnAvailable = false;
    res = await run('id, name, group_id');
  }
  if (res.error) return { data: null, error: res.error.message };
  return { data: (res.data ?? []) as unknown as Array<{ id: string; name: string; group_id: string | null; archived_at?: string | null }>, error: null };
};

export const getProperty = async (id: string): Promise<ServiceResult<PropertyRow>> => {
  if (isDemoMode()) {
    const p = DEMO_PROPERTIES.find(x => x.id === id);
    return p ? { data: p, error: null } : { data: null, error: 'No encontrada' };
  }
  const one = (cols: string) => supabase.from('properties').select(cols).eq('id', id).single();
  let res = await one(archiveColumnAvailable === false ? PROPERTY_COLUMNS : `${PROPERTY_COLUMNS}, archived_at`);
  if (res.error && missingArchiveColumn(res.error.message)) {
    archiveColumnAvailable = false;
    res = await one(PROPERTY_COLUMNS);
  }
  if (res.error) return { data: null, error: res.error.message };
  return { data: res.data as unknown as PropertyRow, error: null };
};

/**
 * Archiva (o reactiva con `null`) una propiedad. `archivedAt` = primer día en
 * que ya no se administra. No borra ni mueve datos.
 */
export const setPropertyArchived = async (
  id: string,
  archivedAt: string | null,
): Promise<ServiceResult<true>> => {
  if (demoBlockWrite('archivar propiedad')) return demoWriteBlockedResult<true>();
  const { error } = await supabase.from('properties').update({ archived_at: archivedAt }).eq('id', id);
  if (error) {
    return {
      data: null,
      error: missingArchiveColumn(error.message)
        ? 'Para archivar propiedades aplica primero supabase/migration_060_property_archive.sql en Supabase.'
        : error.message,
    };
  }
  return { data: true, error: null };
};

export const createProperty = async (
  name: string,
  address?: string,
  baseCurrency = 'COP',
  rnt?: string | null,
): Promise<ServiceResult<PropertyRow>> => {
  if (demoBlockWrite('crear propiedad')) return demoWriteBlockedResult<PropertyRow>();
  const { data: authData, error: authErr } = await supabase.auth.getUser();
  if (authErr || !authData?.user) return { data: null, error: 'No autenticado — inicia sesión primero' };
  const user = authData.user;

  const { data, error } = await supabase
    .from('properties')
    .insert({
      owner_id: user.id,
      name,
      address: address ?? null,
      base_currency: baseCurrency,
      estrato: null,
      bedrooms: null,
      max_guests: null,
      notes: null,
      default_cleaning_fee: null,
      rnt: rnt ?? null,
      group_id: null,
    })
    .select()
    .single();

  if (error) return { data: null, error: error.message };
  return { data, error: null };
};

export const updateProperty = async (
  id: string,
  patch: Partial<Omit<PropertyRow, 'id' | 'owner_id' | 'created_at'>>,
): Promise<ServiceResult<PropertyRow>> => {
  if (demoBlockWrite('actualizar propiedad')) return demoWriteBlockedResult<PropertyRow>();
  const { data, error } = await supabase
    .from('properties')
    .update(patch)
    .eq('id', id)
    .select()
    .single();
  if (error) return { data: null, error: error.message };
  return { data, error: null };
};

