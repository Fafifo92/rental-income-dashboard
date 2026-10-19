'use client';
import { useState } from 'react';
import { motion } from 'framer-motion';
import type { VendorKind } from '@/types/database';
import { kindIcon } from '../vendors/vendorTypes';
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
}

export default function PropertyCard({ property, index, isDemo, group, tags, utilities = [], onEdit }: Props) {
  const colorClass = CATEGORY_COLORS[index % CATEGORY_COLORS.length];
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
      className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm hover:shadow-md transition-shadow"
    >
      <div className={`h-2 bg-gradient-to-r ${colorClass}`} />

      <div className="p-6">
        <div className="flex-1 min-w-0">
          <div className="flex items-start gap-2">
            <h3 className="font-bold text-slate-800 text-lg leading-tight truncate flex-1">{property.name}</h3>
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
      </div>
    </motion.div>
  );
}
