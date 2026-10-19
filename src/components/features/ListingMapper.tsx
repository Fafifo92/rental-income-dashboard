import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { listProperties } from '@/services/properties';
import { listListings } from '@/services/listings';
import { listBankAccounts } from '@/services/bankAccounts';
import type { PayoutAccountRef } from '@/services/etl';
import type { BankAccountRow, PropertyRow } from '@/types/database';

interface Props {
  uniqueNames: string[];
  /** Cuentas destino detectadas en los payouts (sólo historial de transacciones). */
  accounts?: PayoutAccountRef[];
  onConfirm(map: Record<string, string>, isDemo: boolean, accountMap: Record<string, string>): void;
  onBack(): void;
}

/** Busca la cuenta bancaria cuyo número enmascarado o nombre contiene los 4 dígitos. */
const guessAccount = (mask: string, banks: BankAccountRow[]): string => {
  const hit = banks.find(b => (b.account_number_mask ?? '').replace(/\D/g, '').endsWith(mask))
    ?? banks.find(b => `${b.name} ${b.notes ?? ''}`.includes(mask));
  return hit?.id ?? '';
};

export default function ListingMapper({ uniqueNames, accounts = [], onConfirm, onBack }: Props) {
  const [properties, setProperties] = useState<PropertyRow[]>([]);
  const [banks, setBanks] = useState<BankAccountRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [map, setMap] = useState<Record<string, string>>({});
  const [accountMap, setAccountMap] = useState<Record<string, string>>({});
  const [knownNames, setKnownNames] = useState<Set<string>>(new Set());

  useEffect(() => {
    Promise.all([listProperties(), listListings(), listBankAccounts()]).then(([pRes, lRes, bRes]) => {
      if (!pRes.error) setProperties(pRes.data ?? []);
      // Pre-seleccionar anuncios ya vinculados en importaciones anteriores
      const known: Record<string, string> = {};
      for (const l of lRes.data ?? []) {
        if (uniqueNames.includes(l.external_name)) known[l.external_name] = l.property_id;
      }
      setKnownNames(new Set(Object.keys(known)));
      setMap(prev => ({ ...known, ...prev }));
      const activeBanks = (bRes.data ?? []).filter(b => b.is_active && !b.is_cash);
      setBanks(activeBanks);
      setAccountMap(prev => ({
        ...Object.fromEntries(accounts.map(a => [a.mask, guessAccount(a.mask, activeBanks)])),
        ...prev,
      }));
      setLoading(false);
    });
  }, [uniqueNames, accounts]);

  const isDemo = !loading && properties.length === 0;
  const anyMapped = Object.values(map).some(v => !!v);

  // Varios anuncios → misma propiedad es válido cuando Airbnb renombró el
  // anuncio (el historial trae el nombre de cada época). Sólo avisamos.
  const sharedWith = (propertyId: string, currentName: string): string[] =>
    Object.entries(map).filter(([n, v]) => n !== currentName && v === propertyId).map(([n]) => n);

  const handleConfirm = () => {
    if (isDemo) {
      const demoMap = Object.fromEntries(uniqueNames.map(n => [n, 'demo']));
      onConfirm(demoMap, true, {});
    } else {
      // Only pass entries that have been assigned; unmapped will be skipped
      const cleanAccounts = Object.fromEntries(Object.entries(accountMap).filter(([, v]) => !!v));
      onConfirm(map, false, cleanAccounts);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, x: 20 }}
      animate={{ opacity: 1, x: 0 }}
      className="space-y-4"
    >
      <div className={`rounded-xl p-4 border ${isDemo ? 'bg-amber-50 border-amber-200' : 'bg-blue-50 border-blue-200'}`}>
        <p className={`text-sm font-semibold ${isDemo ? 'text-amber-900' : 'text-blue-900'}`}>
          {isDemo ? 'Sin propiedades — Modo demo' : 'Vincula anuncios a propiedades'}
        </p>
        <p className={`text-xs mt-1 ${isDemo ? 'text-amber-700' : 'text-blue-700'}`}>
          {isDemo
            ? 'No hay propiedades en la base de datos. Las reservas se guardarán localmente en el navegador.'
            : `Encontramos ${uniqueNames.length} anuncio(s) único(s). Asigna los que quieras importar — los que dejes sin seleccionar serán omitidos.`}
        </p>
      </div>

      {loading ? (
        <div className="space-y-3">
          {uniqueNames.map((_, i) => (
            <div key={i} className="h-14 bg-slate-100 rounded-lg animate-pulse" />
          ))}
        </div>
      ) : (
        <div className="space-y-3 max-h-64 overflow-y-auto">
          <AnimatePresence>
            {uniqueNames.map((name, i) => {
              const shared = map[name] ? sharedWith(map[name], name) : [];
              return (
                <motion.div
                  key={name}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: i * 0.06 }}
                  className="p-4 bg-slate-50 rounded-xl border"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-slate-800 truncate">{name}</p>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Anuncio de Airbnb{knownNames.has(name) ? ' · ya vinculado antes' : ''}
                      </p>
                    </div>
                    <span className="hidden sm:inline text-slate-300 font-bold">→</span>
                    <div className="w-full sm:w-56 flex-shrink-0">
                      {isDemo ? (
                        <span className="block w-full text-xs text-amber-700 bg-amber-50 border border-amber-200 px-3 py-2 rounded-lg">
                          Demo: guardado localmente
                        </span>
                      ) : (
                        <select
                          value={map[name] ?? ''}
                          onChange={e => setMap(prev => ({ ...prev, [name]: e.target.value }))}
                          className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none"
                        >
                          <option value="">— Omitir este anuncio</option>
                          {properties.map(p => (
                            <option key={p.id} value={p.id}>{p.name}</option>
                          ))}
                        </select>
                      )}
                    </div>
                  </div>
                  {shared.length > 0 && (
                    <p className="text-[11px] text-amber-700 mt-2">
                      ⚠️ Esta propiedad también está vinculada a «{shared.join('», «')}». Está bien si es el mismo
                      apartamento con otro nombre de anuncio; si son apartamentos distintos, corrígelo.
                    </p>
                  )}
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
      )}

      {/* Cuentas destino de los payouts */}
      {!isDemo && !loading && accounts.length > 0 && (
        <div className="space-y-2">
          <div className="rounded-xl p-3 border bg-emerald-50 border-emerald-200">
            <p className="text-sm font-semibold text-emerald-900">Cuentas donde Airbnb transfirió los payouts</p>
            <p className="text-xs text-emerald-700 mt-0.5">
              Con la cuenta vinculada, cada payout que ya llegó se registra como pago recibido en esa cuenta.
              Si no la vinculas, la reserva queda con el ingreso pero el pago como pendiente.
            </p>
          </div>
          {accounts.map(a => (
            <div key={a.mask} className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 p-3 bg-slate-50 rounded-xl border">
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-slate-800 truncate">•••• {a.mask}</p>
                <p className="text-xs text-slate-400 truncate">{a.label} · {a.currencies.join('/')} · {a.lines} línea(s)</p>
              </div>
              <select
                value={accountMap[a.mask] ?? ''}
                onChange={e => setAccountMap(prev => ({ ...prev, [a.mask]: e.target.value }))}
                className="w-full sm:w-56 px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:ring-2 focus:ring-emerald-500 outline-none"
              >
                <option value="">— Sin vincular (pago pendiente)</option>
                {banks.map(b => (
                  <option key={b.id} value={b.id}>
                    {b.name}{b.account_number_mask ? ` · ${b.account_number_mask}` : ''}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </div>
      )}

      <div className="flex gap-3 pt-2">
        <button
          onClick={onBack}
          className="px-5 py-2.5 text-sm font-medium text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors"
        >
          ← Atrás
        </button>
        <motion.button
          whileHover={{ scale: 1.02 }}
          whileTap={{ scale: 0.97 }}
          onClick={handleConfirm}
          disabled={!isDemo && !anyMapped}
          className="flex-1 py-2.5 text-sm font-semibold bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {isDemo ? '💾 Guardar en modo demo →' : `Confirmar y persistir →`}
        </motion.button>
      </div>
    </motion.div>
  );
}
