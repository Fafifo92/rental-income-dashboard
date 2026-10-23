'use client';
import { useState } from 'react';
import { motion } from 'framer-motion';
import type { VendorKind } from '@/types/database';
import { kindIcon } from '../vendors/vendorTypes';
import { isPropertyArchived } from '@/lib/propertyStatus';
import { formatDateDisplay } from '@/lib/dateUtils';
import { CATEGORY_COLORS, resolveColor, type Property, type PropertyGroupRow, type PropertyTagRow } from './propertyTypes';

/** Servicio (público u otro proveedor) asignado a la propiedad con su referencia de pago. */
export interface PropertyUtilityRef {
  vendorId: string;
  vendorName: string;
  kind: VendorKind;
  code: string | null;
  dayOfMonth: number | null;
}

interface Props {
  property: Property;
  index: number;
  isDemo: boolean;
  group?: PropertyGroupRow;
  tags?: PropertyTagRow[];
  utilities?: PropertyUtilityRef[];
  onEdit?: () => void;
  /** Archivar («ya no se administra»). */
  onArchive?: () => void;
  /** Reactivar una propiedad archivada. */
  onRestore?: () => void;
}

export default function PropertyCard({ property, index, isDemo, group, tags, utilities = [], onEdit, onArchive, onRestore }: Props) {
  const archived = isPropertyArchived(property);
  const colorClass = archived ? 'from-slate-300 to-slate-400' : CATEGORY_COLORS[index % CATEGORY_COLORS.length];
  const [copied, setCopied] = useState<string | null>(null);

  const copy = async (key: string, code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(key);
      setTimeout(() => setCopied(c => (c === key ? null : c)), 1500);
    } catch {
      // portapapeles no disponible: no hacemos nada
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.04, duration: 0.3 }}
      className={`border rounded-2xl overflow-hidden shadow-sm hover:shadow-md transition-shadow ${
        archived ? 'bg-slate-50 border-slate-200 opacity-80' : 'bg-white border-slate-200'
      }`}
    >
      <div className={`h-2 bg-gradient-to-r ${colorClass}`} />

      <div className="p-6">
        <div className="flex-1 min-w-0">
          <div className="flex items-start gap-2">
            <h3 className={`font-bold text-lg leading-tight truncate flex-1 ${archived ? 'text-slate-500' : 'text-slate-800'}`}>{property.name}</h3>
            {!isDemo && (
              archived ? (
                <span className="shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border bg-slate-200 text-slate-600 border-slate-300" title="Ya no se administra">
                  Archivada
                </span>
              ) : (
                <span className="shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border bg-emerald-50 text-emerald-700 border-emerald-200">
                  Activa
                </span>
              )
            )}
            {group && (
              <span
                className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full border"
                style={{
                  backgroundColor: resolveColor(group.color) + '18',
                  borderColor: resolveColor(group.color) + '50',
                  color: resolveColor(group.color),
                }}
              >
                <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: resolveColor(group.color) }} />
                {group.name}
              </span>
            )}
          </div>
          {property.address && (
            <p className="text-slate-500 text-sm mt-1 truncate">{property.address}</p>
          )}
          {archived && property.archived_at && (
            <p className="text-[11px] text-slate-500 mt-1">
              Ya no se administra desde {formatDateDisplay(property.archived_at)}. Sus datos siguen en los informes.
            </p>
          )}
          {tags && tags.length > 0 && (
            <div className="flex flex-wrap gap-1 mt-2">
              {tags.map(t => (
                <span
                  key={t.id}
                  className="px-1.5 py-0.5 text-[10px] font-medium rounded border"
                  style={{
                    backgroundColor: resolveColor(t.color) + '18',
                    borderColor: resolveColor(t.color) + '50',
                    color: resolveColor(t.color),
                  }}
                >
                  {t.name}
                </span>
              ))}
            </div>
          )}
          {isDemo && (
            <span className="inline-block mt-2 px-2 py-0.5 bg-amber-100 text-amber-700 text-xs font-medium rounded-full">
              Datos demo
            </span>
          )}
        </div>

        {/* Servicios públicos y referencias de pago */}
        {utilities.length > 0 && (
          <div className="mt-4 rounded-xl border border-slate-100 bg-slate-50/60 px-3 py-2">
            <p className="text-[10px] uppercase tracking-wider font-semibold text-slate-400 mb-1">Servicios · referencia de pago</p>
            <ul className="space-y-1">
              {utilities.map(u => {
                const key = `${u.vendorId}-${u.code ?? ''}`;
                return (
                  <li key={key} className="flex items-center gap-2 text-xs min-w-0">
                    <span className="shrink-0" aria-hidden>{kindIcon(u.kind)}</span>
                    <span className="text-slate-600 truncate" title={u.vendorName}>{u.vendorName}</span>
                    {u.dayOfMonth != null && (
                      <span className="shrink-0 text-[10px] text-slate-400" title="Día de pago">día {u.dayOfMonth}</span>
                    )}
                    <span className="flex-1" />
                    {u.code ? (
                      <button
                        type="button"
                        onClick={() => copy(key, u.code!)}
                        title="Copiar referencia"
                        className="shrink-0 max-w-[55%] truncate font-mono text-slate-800 bg-white border border-slate-200 rounded px-1.5 py-0.5 hover:border-blue-300 hover:text-blue-700"
                      >
                        {copied === key ? '✓ copiado' : u.code}
                      </button>
                    ) : (
                      <a href="/vendors" className="shrink-0 text-[10px] text-amber-700 hover:underline">sin referencia</a>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        <div className="mt-4 pt-4 border-t border-slate-100 grid grid-cols-4 gap-2">
          {!isDemo && (
            <a
              href={`/property-detail?id=${property.id}`}
              className="text-center text-xs font-medium text-blue-600 hover:text-blue-800 py-2 px-1 rounded-lg hover:bg-blue-50 transition-colors"
            >
              Config.
            </a>
          )}
          {!isDemo && onEdit && (
            <button
              onClick={onEdit}
              title="Asignar grupo y etiquetas"
              className="text-center text-xs font-medium text-violet-600 hover:text-violet-800 py-2 px-1 rounded-lg hover:bg-violet-50 transition-colors"
            >
              Organizar
            </button>
          )}
          <a
            href={`/bookings?property=${property.id}`}
            className="text-center text-xs font-medium text-slate-600 hover:text-slate-800 py-2 px-1 rounded-lg hover:bg-slate-50 transition-colors"
          >
            Reservas
          </a>
          <a
            href={`/expenses?property=${property.id}`}
            className="text-center text-xs font-medium text-slate-600 hover:text-slate-800 py-2 px-1 rounded-lg hover:bg-slate-50 transition-colors"
          >
            Gastos
          </a>
        </div>

        {!isDemo && (onArchive || onRestore) && (
          <div className="mt-2 text-right">
            {archived ? (
              onRestore && (
                <button type="button" onClick={onRestore} className="text-[11px] font-semibold text-emerald-700 hover:underline">
                  ↩ Reactivar propiedad
                </button>
              )
            ) : (
              onArchive && (
                <button type="button" onClick={onArchive} className="text-[11px] font-medium text-slate-400 hover:text-slate-700 hover:underline">
                  Archivar (ya no se administra)
                </button>
              )
            )}
          </div>
        )}
      </div>
    </motion.div>
  );
}
