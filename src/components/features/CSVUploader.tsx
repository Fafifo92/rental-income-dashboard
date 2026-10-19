import { useState, useRef, useCallback, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  parseAirbnbImport, detectWithinFileConflicts, detectWithinFileDuplicates,
  type ParsedBooking, type ConflictEntry, type DuplicateEntry, type ParsedImport,
} from '@/services/etl';
import {
  upsertBookings, saveDemoBookings, detectDbConflicts, detectDbDuplicates, detectSimilarDbBookings,
  type ImportResult,
} from '@/services/bookings';
import ListingMapper from './ListingMapper';
import ConflictResolver from './ConflictResolver';
import DuplicateResolver from './DuplicateResolver';
import { formatCurrency } from '@/lib/utils';
import { formatDateDisplay, todayISO } from '@/lib/dateUtils';
import { makeBackdropHandlers } from '@/lib/useBackdropClose';

type Step = 'idle' | 'dragging' | 'parsing' | 'preview' | 'mapping' | 'checking_dupes' | 'dupes' | 'checking' | 'conflicts' | 'importing' | 'complete' | 'error';

interface Props {
  onClose: () => void;
  onImport?: (bookings: ParsedBooking[]) => void;
}

const STATUS_COLORS: Record<string, string> = {
  completada: 'bg-green-100 text-green-700',
  cancelada: 'bg-red-100 text-red-700',
  pendiente: 'bg-yellow-100 text-yellow-700',
  'en curso': 'bg-violet-100 text-violet-700',
  reservada: 'bg-blue-100 text-blue-700',
};
const statusColor = (s: string) =>
  STATUS_COLORS[s.toLowerCase()] ?? 'bg-slate-100 text-slate-600';

/** Estado del payout de una reserva del historial de transacciones. */
const payoutState = (b: ParsedBooking, today: string): { label: string; tone: string } | null => {
  const lines = b.airbnb?.lines ?? [];
  if (lines.length === 0) return null;
  if (b.revenue < 1) return { label: 'Anulado', tone: 'bg-red-50 text-red-600' };
  const inTransit = lines.some(l => !l.arrival_date || l.arrival_date > today);
  if (inTransit) return { label: 'En camino', tone: 'bg-amber-50 text-amber-700' };
  const usd = lines.some(l => l.payout_currency && l.payout_currency !== 'COP');
  return { label: usd ? 'Recibido · USD' : 'Recibido', tone: 'bg-emerald-50 text-emerald-700' };
};

export default function CSVUploader({ onClose, onImport }: Props) {
  const [step, setStep] = useState<Step>('idle');
  const [bookings, setBookings] = useState<ParsedBooking[]>([]);
  const [parsed, setParsed] = useState<ParsedImport | null>(null);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);
  const [withinFileConflicts, setWithinFileConflicts] = useState<ConflictEntry[]>([]);
  const [dbConflicts, setDbConflicts] = useState<ConflictEntry[]>([]);
  const [withinFileDupes, setWithinFileDupes] = useState<DuplicateEntry[]>([]);
  const [dbDupes, setDbDupes] = useState<DuplicateEntry[]>([]);
  const [pendingListingMap, setPendingListingMap] = useState<Record<string, string>>({});
  const [pendingAccountMap, setPendingAccountMap] = useState<Record<string, string>>({});
  const [pendingLinks, setPendingLinks] = useState<Record<string, string>>({});
  const inputRef = useRef<HTMLInputElement>(null);
  const today = todayISO();

  const isTx = parsed?.format === 'airbnb_transactions';

  const allConflicts = useMemo(
    () => [...withinFileConflicts, ...dbConflicts],
    [withinFileConflicts, dbConflicts],
  );
  const allDuplicates = useMemo(
    () => [...withinFileDupes, ...dbDupes],
    [withinFileDupes, dbDupes],
  );

  // Set of confirmation_codes involved in within-file conflicts (for highlighting preview table)
  const conflictCodesInFile = useMemo(
    () => new Set([
      ...withinFileConflicts.flatMap(c => [c.incoming.confirmation_code, c.opponent.confirmation_code]),
    ]),
    [withinFileConflicts],
  );

  const hasConflictStep = allConflicts.length > 0 || step === 'checking' || step === 'conflicts';
  const hasDupesStep = allDuplicates.length > 0 || step === 'checking_dupes' || step === 'dupes';

  const STEP_LABELS = useMemo((): Partial<Record<Step, string>> => {
    const labels: Partial<Record<Step, string>> = { preview: '1. Vista previa', mapping: '2. Vincular' };
    let n = 3;
    if (hasDupesStep) { labels.dupes = `${n}. Duplicados`; n++; }
    if (hasConflictStep) { labels.conflicts = `${n}. Conflictos`; n++; }
    labels.importing = `${n}. Importando…`;
    labels.complete = `${n}. Completado`;
    return labels;
  }, [hasDupesStep, hasConflictStep]);

  const uniqueListingNames = useMemo(
    () => [...new Set([
      ...bookings.map(b => b.listing_name),
      ...(parsed?.resolutions ?? []).map(r => r.listing_name),
    ].filter(Boolean))],
    [bookings, parsed],
  );

  const totalRevenue = bookings.reduce((s, b) => s + b.revenue, 0);
  const totalNights = bookings.reduce((s, b) => s + (b.revenue >= 1 || !isTx ? b.num_nights : 0), 0);

  // ── Resumen de lo que trae (y no trae) el historial de transacciones ──────
  const txSummary = useMemo(() => {
    if (!parsed || parsed.format !== 'airbnb_transactions') return null;
    const lines = bookings.flatMap(b => b.airbnb?.lines ?? []);
    const multi = bookings.filter(b => (b.airbnb?.lines.filter(l => l.kind === 'reservation').length ?? 0) > 1);
    const usdLines = lines.filter(l => l.payout_currency && l.payout_currency !== 'COP');
    const inTransit = bookings.filter(b => b.airbnb?.lines.some(l => !l.arrival_date || l.arrival_date > today));
    const paidInProgress = bookings.filter(b => b.status === 'En curso');
    const cancelled = bookings.filter(b => b.status === 'Cancelada');
    const resTotal = parsed.resolutions.reduce((s, r) => s + r.amount, 0);
    const cleaning = bookings.reduce((s, b) => s + (b.airbnb?.cleaning_fee ?? 0), 0);
    const pets = bookings.filter(b => (b.airbnb?.pet_fee ?? 0) > 0);
    return { multi, usdLines, inTransit, paidInProgress, cancelled, resTotal, cleaning, pets };
  }, [parsed, bookings, today]);

  const setGuests = (code: string, field: 'num_adults' | 'num_children', raw: string) => {
    const n = raw === '' ? null : Math.max(0, parseInt(raw, 10) || 0);
    setBookings(prev => prev.map(b => b.confirmation_code === code ? { ...b, [field]: n } : b));
  };

  const runImport = useCallback(async (
    booksToImport: ParsedBooking[],
    listingMap: Record<string, string>,
    accountMap: Record<string, string>,
    links: Record<string, string>,
  ) => {
    setStep('importing');
    const resolutions = (parsed?.resolutions ?? []).filter(r => !!listingMap[r.listing_name]);
    const res = await upsertBookings(booksToImport, listingMap, { accountMap, links, resolutions });
    if (res.error) {
      setError(res.error);
      setStep('error');
      return;
    }
    setResult(res.data);
    setStep('complete');
    onImport?.(booksToImport);
  }, [onImport, parsed]);

  const processFile = useCallback(async (file: File) => {
    setStep('parsing');
    setError('');
    setWithinFileConflicts([]);
    setDbConflicts([]);
    setWithinFileDupes([]);
    setDbDupes([]);
    setPendingLinks({});
    try {
      const imp = await parseAirbnbImport(file);
      if (imp.bookings.length === 0) {
        throw new Error('El archivo no contiene reservas válidas. Usa el export de Airbnb «Reservaciones» o «Historial de transacciones».');
      }
      setParsed(imp);
      setBookings(imp.bookings);
      setWithinFileConflicts(detectWithinFileConflicts(imp.bookings));
      setWithinFileDupes(detectWithinFileDuplicates(imp.bookings));
      setStep('preview');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al procesar el archivo.');
      setStep('error');
    }
  }, []);

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setStep('idle');
    const file = e.dataTransfer.files[0];
    if (file) processFile(file);
  }, [processFile]);

  const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) processFile(file);
  };

  const checkConflictsAndImport = useCallback(async (
    booksToCheck: ParsedBooking[],
    listingMap: Record<string, string>,
    accountMap: Record<string, string>,
    links: Record<string, string>,
  ) => {
    setStep('checking');
    const res = await detectDbConflicts(booksToCheck, listingMap, Object.values(links));
    if (res.error) {
      setError(res.error);
      setStep('error');
      return;
    }
    const dbc = res.data ?? [];
    setDbConflicts(dbc);
    const keptCodes = new Set(booksToCheck.map(b => b.confirmation_code));
    const fileConflicts = withinFileConflicts.filter(c =>
      keptCodes.has(c.incoming.confirmation_code) && keptCodes.has(c.opponent.confirmation_code));
    setWithinFileConflicts(fileConflicts);
    if (fileConflicts.length + dbc.length > 0) {
      setStep('conflicts');
    } else {
      await runImport(booksToCheck, listingMap, accountMap, links);
    }
  }, [withinFileConflicts, runImport]);

  const handleMappingConfirm = useCallback(async (
    listingMap: Record<string, string>,
    isDemo: boolean,
    accountMap: Record<string, string>,
  ) => {
    if (isDemo) {
      const importResult = saveDemoBookings(bookings);
      setResult(importResult);
      setStep('complete');
      onImport?.(bookings);
      return;
    }

    setPendingListingMap(listingMap);
    setPendingAccountMap(accountMap);
    setStep('checking_dupes');

    const mapped = bookings.filter(b => !!listingMap[b.listing_name]);
    const [dupRes, simRes] = await Promise.all([
      detectDbDuplicates(mapped),
      detectSimilarDbBookings(mapped, listingMap),
    ]);
    if (dupRes.error || simRes.error) {
      setError(dupRes.error ?? simRes.error ?? 'Error');
      setStep('error');
      return;
    }

    // Duplicados de mismo código SIN diferencias no necesitan revisión: se
    // actualizan en silencio (p.ej. para sumar los payouts nuevos).
    const newDbDupes = [
      ...(dupRes.data ?? []).filter(d => d.differingFields.length > 0),
      ...(simRes.data ?? []),
    ];
    setDbDupes(newDbDupes);
    const allDupes = [...withinFileDupes, ...newDbDupes];

    if (allDupes.length > 0) {
      setStep('dupes');
    } else {
      await checkConflictsAndImport(bookings, listingMap, accountMap, {});
    }
  }, [bookings, withinFileDupes, checkConflictsAndImport, onImport]);

  const handleDupesResolved = useCallback(async (resolvedBookings: ParsedBooking[], links: Record<string, string>) => {
    setBookings(resolvedBookings);
    setPendingLinks(links);
    await checkConflictsAndImport(resolvedBookings, pendingListingMap, pendingAccountMap, links);
  }, [pendingListingMap, pendingAccountMap, checkConflictsAndImport]);

  const isDropZone = step === 'idle' || step === 'dragging' || step === 'error';
  // Map transient steps to their indicator tab
  const displayStep = (step === 'checking_dupes' ? 'dupes' : step === 'checking' ? 'conflicts' : step) as Step;
  const currentStepLabel =
    ['preview', 'mapping', 'checking_dupes', 'dupes', 'checking', 'conflicts', 'importing', 'complete'].includes(step)
      ? (Object.keys(STEP_LABELS) as Step[]).map(k => ({ key: k, label: STEP_LABELS[k]! }))
      : [];

  const headers = isTx
    ? ['Código', 'Estado', 'Huésped', 'Check-in', 'Check-out', 'Noches', 'Anuncio', 'Ingreso neto', 'Payout', 'Limpieza', 'Adultos', 'Niños']
    : ['Código', 'Estado', 'Huésped', 'Check-in', 'Check-out', 'Noches', 'Anuncio', 'Ingresos'];

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm"
      {...makeBackdropHandlers(onClose)}
    >
      <motion.div
        initial={{ scale: 0.95, opacity: 0, y: 20 }}
        animate={{ scale: 1, opacity: 1, y: 0 }}
        exit={{ scale: 0.95, opacity: 0, y: 20 }}
        transition={{ type: 'spring', stiffness: 300, damping: 25 }}
        className="bg-white rounded-2xl shadow-2xl w-full max-w-5xl max-h-[calc(100dvh-2rem)] overflow-hidden flex flex-col"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-5 border-b">
          <div>
            <h2 className="text-xl font-bold text-slate-900">Importar desde Airbnb</h2>
            <p className="text-sm text-slate-500 mt-0.5">
              {parsed
                ? parsed.format === 'airbnb_transactions'
                  ? 'Formato detectado: Historial de transacciones (payouts)'
                  : 'Formato detectado: Reservaciones'
                : 'CSV o XLSX · Reservaciones o Historial de transacciones'}
            </p>
          </div>
          {/* Step indicators */}
          {currentStepLabel.length > 0 && (
            <div className="hidden sm:flex items-center gap-2 mr-8">
              {currentStepLabel.map(({ key, label }) => (
                <span
                  key={key}
                  className={`text-xs font-medium px-3 py-1 rounded-full transition-colors ${
                    displayStep === key
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-100 text-slate-400'
                  }`}
                >
                  {label}
                </span>
              ))}
            </div>
          )}
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition-colors text-lg"
          >
            ✕
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* STEP: Drop zone */}
          <AnimatePresence mode="wait">
            {isDropZone && (
              <motion.div
                key="dropzone"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onDragOver={(e) => { e.preventDefault(); setStep('dragging'); }}
                onDragLeave={() => setStep(s => s === 'dragging' ? 'idle' : s)}
                onDrop={onDrop}
                style={{
                  borderColor: step === 'dragging' ? '#3b82f6' : '#e2e8f0',
                  backgroundColor: step === 'dragging' ? '#eff6ff' : '#f8fafc',
                }}
                className="border-2 border-dashed rounded-xl p-12 text-center cursor-pointer transition-colors"
                onClick={() => inputRef.current?.click()}
              >
                <input ref={inputRef} type="file" accept=".csv,.xlsx,.xls" className="hidden" onChange={onFileChange} />
                {step === 'error' ? (
                  <div className="space-y-2">
                    <p className="font-semibold text-red-600">{error}</p>
                    <p className="text-sm text-slate-400">Haz clic o arrastra otro archivo</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <svg xmlns="http://www.w3.org/2000/svg" className="w-12 h-12 mx-auto text-slate-300" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3" />
                    </svg>
                    <p className="font-semibold text-slate-700 text-lg">
                      {step === 'dragging' ? 'Suelta el archivo aquí' : 'Arrastra tu archivo aquí'}
                    </p>
                    <p className="text-sm text-slate-400">o haz clic para buscar</p>
                    <div className="inline-flex gap-2">
                      <span className="px-2.5 py-1 text-xs font-medium bg-blue-50 text-blue-600 rounded-md">.csv</span>
                      <span className="px-2.5 py-1 text-xs font-medium bg-green-50 text-green-600 rounded-md">.xlsx</span>
                    </div>
                  </div>
                )}
              </motion.div>
            )}

            {/* STEP: Parsing */}
            {step === 'parsing' && (
              <motion.div key="parsing" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex flex-col items-center gap-4 py-16">
                <div className="w-12 h-12 border-4 border-blue-200 border-t-blue-600 rounded-full animate-spin" />
                <p className="text-sm font-medium text-slate-500">Procesando archivo…</p>
              </motion.div>
            )}

            {/* STEP: Checking duplicates */}
            {step === 'checking_dupes' && (
              <motion.div key="checking_dupes" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex flex-col items-center gap-4 py-16">
                <div className="w-12 h-12 border-4 border-purple-200 border-t-purple-600 rounded-full animate-spin" />
                <p className="text-sm font-medium text-slate-500">Verificando duplicados…</p>
              </motion.div>
            )}

            {/* STEP: Checking conflicts */}
            {step === 'checking' && (
              <motion.div key="checking" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex flex-col items-center gap-4 py-16">
                <div className="w-12 h-12 border-4 border-amber-200 border-t-amber-600 rounded-full animate-spin" />
                <p className="text-sm font-medium text-slate-500">Verificando conflictos de fechas…</p>
              </motion.div>
            )}

            {/* STEP: Importing */}
            {step === 'importing' && (
              <motion.div key="importing" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex flex-col items-center gap-4 py-16">
                <div className="w-12 h-12 border-4 border-green-200 border-t-green-600 rounded-full animate-spin" />
                <p className="text-sm font-medium text-slate-500">Guardando en base de datos…</p>
              </motion.div>
            )}

            {/* STEP: Preview */}
            {step === 'preview' && (
              <motion.div key="preview" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="space-y-4">
                <div className={`grid gap-2 sm:gap-4 ${isTx ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}>
                  {[
                    { label: 'Reservas', value: bookings.length.toString(), color: 'text-blue-600' },
                    { label: isTx ? 'Ingreso neto (payouts)' : 'Ingresos brutos', value: formatCurrency(totalRevenue), color: 'text-green-600' },
                    { label: 'Noches totales', value: totalNights.toString(), color: 'text-purple-600' },
                    ...(isTx && parsed ? [{ label: 'Resoluciones / AirCover', value: `${parsed.resolutions.length} · ${formatCurrency(txSummary?.resTotal ?? 0)}`, color: 'text-amber-600' }] : []),
                  ].map((kpi, i) => (
                    <motion.div
                      key={kpi.label}
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: i * 0.08 }}
                      className="p-4 bg-slate-50 rounded-xl border"
                    >
                      <p className="text-xs font-medium text-slate-500">{kpi.label}</p>
                      <p className={`text-lg sm:text-xl font-bold mt-1 ${kpi.color}`}>{kpi.value}</p>
                    </motion.div>
                  ))}
                </div>

                {/* Qué trae / qué falta (formato nuevo) */}
                {isTx && txSummary && parsed && (
                  <div className="grid sm:grid-cols-2 gap-3">
                    <div className="bg-slate-50 border rounded-xl p-3 text-xs text-slate-600 space-y-1">
                      <p className="font-semibold text-slate-800">Lo que se importa</p>
                      <p>• Ingreso neto por reserva (suma de sus payouts) y fecha de la reservación.</p>
                      <p>• Cada payout como pago recibido en la cuenta vinculada (fecha de llegada al banco).</p>
                      <p>• Tarifa por servicio de Airbnb, tarifa de limpieza ({formatCurrency(txSummary.cleaning)}) y mascotas ({txSummary.pets.length} reserva/s) — visibles en el detalle de la reserva.</p>
                      <p>• Cobros de resolución y reembolsos AirCover como ajustes de la reserva.</p>
                    </div>
                    <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-800 space-y-1">
                      <p className="font-semibold text-amber-900">Lo que este formato NO trae</p>
                      <p>• <strong>Adultos / niños</strong>: escríbelos abajo si los necesitas (bolsas de seguros por persona). Vacío = se conserva lo que ya tenga la reserva.</p>
                      <p>• <strong>Estado</strong>: se deriva de las fechas (Completada / En curso) y de los ajustes (Cancelada).</p>
                      <p>• <strong>Reservas futuras sin pagar</strong>: Airbnb sólo las lista cuando paga (24 h después del check-in). Para verlas antes usa el export «Reservaciones».</p>
                    </div>
                  </div>
                )}

                {isTx && txSummary && parsed && (
                  <div className="space-y-1.5">
                    {txSummary.multi.length > 0 && (
                      <p className="text-xs bg-blue-50 border border-blue-200 text-blue-800 rounded-lg px-3 py-2">
                        🧾 <strong>{txSummary.multi.length}</strong> reserva(s) pagadas en varios payouts (estadías largas que Airbnb paga por partes, o payouts divididos entre cuentas). Se suman en una sola reserva; reimportar no los duplica.
                      </p>
                    )}
                    {txSummary.paidInProgress.length > 0 && (
                      <p className="text-xs bg-violet-50 border border-violet-200 text-violet-800 rounded-lg px-3 py-2">
                        🏠 <strong>{txSummary.paidInProgress.length}</strong> reserva(s) ya pagadas pero todavía en curso. Quedan «En curso» con el pago registrado; el check-out se marca al terminar.
                      </p>
                    )}
                    {txSummary.inTransit.length > 0 && (
                      <p className="text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2">
                        🚚 <strong>{txSummary.inTransit.length}</strong> payout(s) aún en camino (llegan después de hoy). Se guarda el ingreso; el pago queda pendiente hasta que reimportes cuando haya llegado.
                      </p>
                    )}
                    {txSummary.usdLines.length > 0 && (
                      <p className="text-xs bg-sky-50 border border-sky-200 text-sky-800 rounded-lg px-3 py-2">
                        💱 <strong>{txSummary.usdLines.length}</strong> línea(s) pagadas en USD. Se registra el equivalente en COP de Airbnb y la TRM implícita; si tu banco abonó otro valor, ajústalo en el payout de la reserva.
                      </p>
                    )}
                    {txSummary.cancelled.length > 0 && (
                      <p className="text-xs bg-red-50 border border-red-200 text-red-700 rounded-lg px-3 py-2">
                        ✖ <strong>{txSummary.cancelled.length}</strong> reserva(s) anuladas por un ajuste de resolución (neto $0): se importan como Canceladas.
                      </p>
                    )}
                    {parsed.otherCredits.length > 0 && (
                      <p className="text-xs bg-slate-50 border text-slate-600 rounded-lg px-3 py-2">
                        🎁 <strong>{parsed.otherCredits.length}</strong> crédito(s) sin reserva (programa de referidos, compensaciones): {parsed.otherCredits.map(c => `${c.currency} ${c.amount.toLocaleString('es-CO')}`).join(', ')}. No se importan; regístralos como depósito manual en la cuenta si quieres verlos en el saldo.
                      </p>
                    )}
                  </div>
                )}

                {/* Within-file duplicate warning */}
                {withinFileDupes.length > 0 && (
                  <motion.div
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="bg-purple-50 border border-purple-200 rounded-xl p-3 flex items-start gap-3"
                  >
                    <span className="text-lg flex-none">🔁</span>
                    <div>
                      <p className="text-sm font-semibold text-purple-800">
                        {withinFileDupes.length} código{withinFileDupes.length > 1 ? 's' : ''} duplicado{withinFileDupes.length > 1 ? 's' : ''} en el archivo
                      </p>
                      <p className="text-xs text-purple-600 mt-0.5">
                        Las filas marcadas con 🔁 tienen el mismo código de confirmación. Podrás elegir cuál conservar.
                      </p>
                    </div>
                  </motion.div>
                )}

                {/* Within-file conflict warning */}
                {withinFileConflicts.length > 0 && (
                  <motion.div
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-start gap-3"
                  >
                    <span className="text-lg flex-none">⚠️</span>
                    <div>
                      <p className="text-sm font-semibold text-amber-800">
                        {withinFileConflicts.length} conflicto{withinFileConflicts.length > 1 ? 's' : ''} de fechas en el archivo
                      </p>
                      <p className="text-xs text-amber-600 mt-0.5">
                        Las filas marcadas con ⚠️ se solapan con otras reservas del mismo anuncio. Podrás resolverlos después de vincular los anuncios.
                      </p>
                    </div>
                  </motion.div>
                )}

                <div className="border rounded-xl overflow-hidden">
                  <div className="px-4 py-3 bg-slate-50 border-b flex items-center justify-between">
                    <span className="text-sm font-semibold text-slate-700">Vista previa ({bookings.length} filas)</span>
                    <button onClick={() => { setStep('idle'); setBookings([]); setParsed(null); }} className="text-xs text-slate-400 hover:text-slate-600">
                      Cambiar archivo
                    </button>
                  </div>
                  <div className="overflow-auto max-h-72">
                    <table className="w-full text-xs">
                      <thead className="sticky top-0 bg-white border-b z-10">
                        <tr>
                          {headers.map(h => (
                            <th key={h} className="text-left px-3 py-2 font-semibold text-slate-500 uppercase tracking-wider whitespace-nowrap">{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {bookings.map((b, i) => {
                          const hasConflict = conflictCodesInFile.has(b.confirmation_code);
                          const isDupe = withinFileDupes.some(d => d.confirmation_code === b.confirmation_code);
                          const pState = payoutState(b, today);
                          const payCount = b.airbnb?.lines.filter(l => l.kind === 'reservation').length ?? 0;
                          return (
                            <tr
                              key={`${b.confirmation_code}-${i}`}
                              className={`hover:bg-slate-50 ${hasConflict ? 'bg-amber-50/60' : isDupe ? 'bg-purple-50/60' : ''}`}
                            >
                              <td className="px-3 py-2 font-mono text-slate-500 whitespace-nowrap">
                                {hasConflict && <span className="mr-1" title="Conflicto de fechas">⚠️</span>}
                                {isDupe && !hasConflict && <span className="mr-1" title="Código duplicado">🔁</span>}
                                {b.confirmation_code || '—'}
                              </td>
                              <td className="px-3 py-2">
                                <span className={`px-2 py-0.5 rounded-full font-medium whitespace-nowrap ${statusColor(b.status)}`}>{b.status || '—'}</span>
                              </td>
                              <td className="px-3 py-2 whitespace-nowrap text-slate-700">{b.guest_name || '—'}</td>
                              <td className="px-3 py-2 text-slate-500 whitespace-nowrap">{formatDateDisplay(b.start_date)}</td>
                              <td className="px-3 py-2 text-slate-500 whitespace-nowrap">{formatDateDisplay(b.end_date)}</td>
                              <td className="px-3 py-2 text-center font-medium">{b.num_nights}</td>
                              <td className="px-3 py-2 text-slate-600 max-w-[140px] truncate" title={b.listing_name}>{b.listing_name}</td>
                              <td className="px-3 py-2 text-right font-semibold text-slate-800 whitespace-nowrap">{formatCurrency(b.revenue)}</td>
                              {isTx && (
                                <>
                                  <td className="px-3 py-2 whitespace-nowrap">
                                    {pState && <span className={`px-1.5 py-0.5 rounded font-medium ${pState.tone}`}>{pState.label}</span>}
                                    {payCount > 1 && <span className="ml-1 text-[10px] text-slate-400">×{payCount}</span>}
                                  </td>
                                  <td className="px-3 py-2 text-right text-slate-500 whitespace-nowrap">
                                    {b.airbnb?.cleaning_fee ? formatCurrency(b.airbnb.cleaning_fee) : '—'}
                                  </td>
                                  <td className="px-2 py-1">
                                    <input
                                      type="number" min={0} inputMode="numeric"
                                      aria-label={`Adultos ${b.confirmation_code}`}
                                      value={b.num_adults ?? ''}
                                      placeholder="—"
                                      onChange={e => setGuests(b.confirmation_code, 'num_adults', e.target.value)}
                                      className="w-14 px-1.5 py-1 border border-slate-200 rounded text-center"
                                    />
                                  </td>
                                  <td className="px-2 py-1">
                                    <input
                                      type="number" min={0} inputMode="numeric"
                                      aria-label={`Niños ${b.confirmation_code}`}
                                      value={b.num_children ?? ''}
                                      placeholder="—"
                                      onChange={e => setGuests(b.confirmation_code, 'num_children', e.target.value)}
                                      className="w-14 px-1.5 py-1 border border-slate-200 rounded text-center"
                                    />
                                  </td>
                                </>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </motion.div>
            )}

            {/* STEP: Listing Mapper */}
            {step === 'mapping' && (
              <motion.div key="mapping" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
                <ListingMapper
                  uniqueNames={uniqueListingNames}
                  accounts={parsed?.accounts}
                  onConfirm={handleMappingConfirm}
                  onBack={() => setStep('preview')}
                />
              </motion.div>
            )}

            {/* STEP: Duplicate Resolver */}
            {step === 'dupes' && (
              <motion.div key="dupes" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}>
                <DuplicateResolver
                  duplicates={allDuplicates}
                  allBookings={bookings}
                  onResolve={handleDupesResolved}
                  onBack={() => setStep('mapping')}
                />
              </motion.div>
            )}

            {/* STEP: Conflict Resolver */}
            {step === 'conflicts' && (
              <motion.div key="conflicts" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}>
                <ConflictResolver
                  conflicts={allConflicts}
                  allBookings={bookings}
                  onResolve={(kept) => runImport(kept, pendingListingMap, pendingAccountMap, pendingLinks)}
                  onBack={() => setStep(hasDupesStep ? 'dupes' : 'mapping')}
                />
              </motion.div>
            )}

            {/* STEP: Complete */}
            {step === 'complete' && result && (
              <motion.div
                key="complete"
                initial={{ opacity: 0, scale: 0.97 }}
                animate={{ opacity: 1, scale: 1 }}
                className="text-center py-8 space-y-5"
              >
                <motion.div
                  initial={{ scale: 0 }}
                  animate={{ scale: 1 }}
                  transition={{ type: 'spring', stiffness: 400, damping: 20, delay: 0.1 }}
                  className="mx-auto w-16 h-16 rounded-full bg-green-100 flex items-center justify-center"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" className="w-8 h-8 text-green-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                  </svg>
                </motion.div>
                <div>
                  <p className="text-xl font-bold text-slate-900">¡Importación exitosa!</p>
                  <p className="text-slate-500 mt-1 text-sm">Las reservas han sido guardadas correctamente.</p>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 w-full max-w-lg mx-auto">
                  {[
                    { label: 'Nuevas', value: result.inserted ?? result.upserted, tone: 'bg-green-50 border-green-200 text-green-800' },
                    { label: 'Actualizadas', value: result.updated ?? 0, tone: 'bg-blue-50 border-blue-200 text-blue-800' },
                    { label: 'Omitidas', value: result.skipped, tone: 'bg-slate-50 text-slate-700' },
                    ...(result.linked ? [{ label: 'Vinculadas (otro código)', value: result.linked, tone: 'bg-emerald-50 border-emerald-200 text-emerald-800' }] : []),
                    ...(result.paymentsCreated ? [{ label: 'Pagos registrados', value: result.paymentsCreated, tone: 'bg-emerald-50 border-emerald-200 text-emerald-800' }] : []),
                    ...(result.adjustmentsCreated ? [{ label: 'Ajustes (resoluciones)', value: result.adjustmentsCreated, tone: 'bg-amber-50 border-amber-200 text-amber-800' }] : []),
                    ...(result.payoutsPending ? [{ label: 'Payouts pendientes', value: result.payoutsPending, tone: 'bg-amber-50 border-amber-200 text-amber-800' }] : []),
                    ...(result.manualPayoutKept ? [{ label: 'Con pago manual (sin tocar)', value: result.manualPayoutKept, tone: 'bg-slate-50 text-slate-700' }] : []),
                  ].map(k => (
                    <div key={k.label} className={`p-3 rounded-xl border text-center ${k.tone}`}>
                      <p className="text-[11px] font-medium opacity-80">{k.label}</p>
                      <p className="text-2xl font-bold mt-0.5">{k.value}</p>
                    </div>
                  ))}
                </div>
                {(result.notes?.length ?? 0) > 0 && (
                  <div className="text-left bg-slate-50 border rounded-xl p-4 w-full max-w-lg mx-auto max-h-40 overflow-y-auto">
                    <p className="text-xs font-semibold text-slate-700 mb-2">Notas</p>
                    {result.notes!.map((n, i) => <p key={i} className="text-xs text-slate-600">{n}</p>)}
                  </div>
                )}
                {result.errors.length > 0 && (
                  <div className="text-left bg-red-50 border border-red-200 rounded-xl p-4 w-full max-w-lg mx-auto max-h-40 overflow-y-auto">
                    <p className="text-xs font-semibold text-red-700 mb-2">Errores ({result.errors.length})</p>
                    {result.errors.map((e, i) => <p key={i} className="text-xs text-red-600">{e}</p>)}
                  </div>
                )}
                <a
                  href="/bookings"
                  className="w-full max-w-xs mx-auto flex items-center justify-center gap-2 px-6 py-3 text-sm font-semibold bg-blue-600 text-white rounded-xl hover:bg-blue-700 transition-colors shadow-sm"
                >
                  Ver Reservas →
                </a>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t bg-slate-50 flex items-center justify-between">
          <p className="text-xs text-slate-400">
            {(['preview', 'mapping', 'dupes', 'conflicts'] as Step[]).includes(step)
              ? `${bookings.length} reservas detectadas • ${uniqueListingNames.length} anuncio(s) único(s)`
              : 'Airbnb → Menú → Ganancias → Historial de transacciones (o Reservaciones) → Exportar CSV'}
          </p>
          <div className="flex gap-3">
            {step !== 'complete' && step !== 'checking' && step !== 'checking_dupes' && step !== 'conflicts' && step !== 'dupes' && (
              <button onClick={onClose} className="px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-200 rounded-lg transition-colors">
                Cancelar
              </button>
            )}
            {step === 'preview' && (
              <motion.button
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                whileTap={{ scale: 0.97 }}
                onClick={() => setStep('mapping')}
                className="px-5 py-2 text-sm font-semibold bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
              >
                Siguiente: Vincular →
              </motion.button>
            )}
            {step === 'complete' && (
              <button onClick={onClose} className="px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-200 rounded-lg transition-colors">
                Cerrar
              </button>
            )}
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}
