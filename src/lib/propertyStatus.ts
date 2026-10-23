/**
 * Propiedades archivadas («ya no se administran»).
 *
 * `archived_at` es el primer día en que la propiedad deja de administrarse.
 * Archivar no borra nada: sus reservas y gastos siguen en los informes de las
 * fechas en que se operó. Sólo sale de los formularios de registros nuevos y
 * deja de sumar noches disponibles desde esa fecha.
 */

import { todayISO } from '@/lib/dateUtils';

export interface ArchivableProperty {
  id: string;
  name: string;
  archived_at?: string | null;
}

/** true si la propiedad ya no se administra en `onDate` (por defecto hoy). */
export const isPropertyArchived = (
  p: { archived_at?: string | null } | null | undefined,
  onDate: string = todayISO(),
): boolean => !!p?.archived_at && p.archived_at <= onDate;

/** Activas primero (orden original), archivadas al final. */
export const sortActiveFirst = <T extends { archived_at?: string | null }>(list: T[]): T[] => {
  const active = list.filter(p => !isPropertyArchived(p));
  const archived = list.filter(p => isPropertyArchived(p));
  return [...active, ...archived];
};

/**
 * Propiedades que se pueden elegir al CREAR o EDITAR un registro: las activas,
 * más las que ya estén elegidas (p.ej. al editar una reserva antigua de una
 * propiedad archivada) para no perder el valor.
 */
export const selectableProperties = <T extends { id: string; archived_at?: string | null }>(
  list: T[],
  keepIds: Array<string | null | undefined> = [],
): T[] => {
  const keep = new Set(keepIds.filter((x): x is string => !!x));
  return list.filter(p => !isPropertyArchived(p) || keep.has(p.id));
};

/** ¿La propiedad se administraba durante el mes 'YYYY-MM'? (activa al menos el día 1). */
export const wasManagedInMonth = (
  p: { archived_at?: string | null } | null | undefined,
  yearMonth: string,
): boolean => !p?.archived_at || p.archived_at > `${yearMonth}-01`;
