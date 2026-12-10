'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { type VendorKind, type PropertyRow, type VendorPropertyRow, type BankAccountRow, type SharedBillRow, type ExpenseCategory, EXPENSE_CATEGORIES } from '@/types/database';
import { listVendors, createVendor, updateVendor, deleteVendor, findDuplicateVendorGroups, type Vendor, type DuplicateVendorGroup } from '@/services/vendors';
import { listVendorProperties, setVendorProperties, listAllVendorProperties } from '@/services/vendorProperties';
import { listProperties } from '@/services/properties';
import { listBankAccounts } from '@/services/bankAccounts';
import { listSharedBills, listBillPayments } from '@/services/sharedBills';
import { currentYearMonth, yearMonthRange } from '@/services/recurringPeriods';
import { formatCurrency } from '@/lib/utils';
import SharedBillPayModal from './SharedBillPayModal';
import { toast } from '@/lib/toast';
import {
  KINDS_FORM, kindLabel, kindIcon, defaultCategoryFor,
  type VendorForm, type PropShare, EMPTY_VENDOR_FORM,
} from './vendors/vendorTypes';
import VendorFormModal from './vendors/VendorFormModal';
import VendorConfirmDeleteModal from './vendors/VendorConfirmDeleteModal';
import VendorPaymentsMatrix from './vendors/VendorPaymentsMatrix';
import VendorMergeModal from './vendors/VendorMergeModal';
import { selectableProperties } from '@/lib/propertyStatus';

export default function VendorsClient(): JSX.Element {
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [properties, setProperties] = useState<PropertyRow[]>([]);
  const [allVps, setAllVps] = useState<VendorPropertyRow[]>([]);
  const [banks, setBanks] = useState<BankAccountRow[]>([]);
  const [bills, setBills] = useState<SharedBillRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<VendorKind | 'all'>('all');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Vendor | null>(null);
  const [form, setForm] = useState<VendorForm>(EMPTY_VENDOR_FORM);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Vendor | null>(null);
  const [paying, setPaying] = useState<{ vendor: Vendor; ym: string; estimated: number } | null>(null);
  const [paidCountByVendorMonth, setPaidCountByVendorMonth] = useState<Map<string, number>>(new Map());
  const [merging, setMerging] = useState<DuplicateVendorGroup | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [vRes, pRes, vpRes, bRes, sbRes] = await Promise.all([
      listVendors(),
      listProperties(),
      listAllVendorProperties(),
      listBankAccounts(),
      listSharedBills(),
    ]);
    if (vRes.data)  setVendors(vRes.data.filter(v => v.kind !== 'cleaner'));
    if (pRes.data)  setProperties(pRes.data);
    if (vpRes.data) setAllVps(vpRes.data);
    if (bRes.data)  setBanks(bRes.data);
    if (sbRes.data) setBills(sbRes.data);
    // Apartamentos pagados por factura → estado parcial en la matriz
    const billsData = sbRes.data ?? [];
    const payRes = await listBillPayments(billsData.map(b => b.id));
    const counts = new Map<string, number>();
    for (const b of billsData) {
      const pays = payRes.data?.get(b.id) ?? [];
      counts.set(`${b.vendor_id}::${b.year_month}`, new Set(pays.map(x => x.propertyId)).size);
    }
    setPaidCountByVendorMonth(counts);
    setLoading(false);
  }, []);

  const duplicateGroups = useMemo(() => findDuplicateVendorGroups(vendors), [vendors]);

  useEffect(() => { load(); }, [load]);

  // Cuando se llega a /vendors?new=1 (desde el botón de los formularios de
  // gasto), abre directamente el modal de "Nuevo proveedor".
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    if (url.searchParams.get('new') === '1') {
      setEditing(null);
      setForm(EMPTY_VENDOR_FORM);
      setErr(null);
      setModalOpen(true);
      // limpiar la query para que no se reabra al refrescar
      url.searchParams.delete('new');
      window.history.replaceState({}, '', url.pathname + url.search);
    }
  }, []);

  const filtered = useMemo(
    () => filter === 'all' ? vendors : vendors.filter(v => v.kind === filter),
    [vendors, filter],
  );

  const countsByKind = useMemo(() => {
    const m = new Map<VendorKind, number>();
    for (const v of vendors) m.set(v.kind, (m.get(v.kind) ?? 0) + 1);
    return m;
  }, [vendors]);

  const propsCountByVendor = useMemo(() => {
    const m = new Map<string, number>();
    for (const vp of allVps) m.set(vp.vendor_id, (m.get(vp.vendor_id) ?? 0) + 1);
    return m;
  }, [allVps]);

  const refsByVendor = useMemo(() => {
    const m = new Map<string, { property: string; code: string }[]>();
    for (const vp of allVps) {
      const code = vp.reference_code?.trim();
      if (!code) continue;
      const property = properties.find(p => p.id === vp.property_id)?.name ?? vp.property_id.slice(0, 8);
      const arr = m.get(vp.vendor_id) ?? [];
      arr.push({ property, code });
      m.set(vp.vendor_id, arr);
    }
    return m;
  }, [allVps, properties]);

  const propNamesByVendor = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const vp of allVps) {
      const name = properties.find(p => p.id === vp.property_id)?.name ?? vp.property_id;
      const arr = m.get(vp.vendor_id) ?? [];
      arr.push(name);
      m.set(vp.vendor_id, arr);
    }
    return m;
  }, [allVps, properties]);

  // Últimos 6 meses (incluido el actual) para la matriz
  const months = useMemo(() => {
    const nowYm = currentYearMonth();
    const [cy, cm] = nowYm.split('-').map(Number);
    let sy = cy, sm = cm - 5;
    while (sm <= 0) { sm += 12; sy -= 1; }
    return yearMonthRange(`${sy}-${String(sm).padStart(2, '0')}`, nowYm);
  }, []);

  // Map "vendorId::ym" → bill, para pintar la matriz
  const billByVendorMonth = useMemo(() => {
    const m = new Map<string, SharedBillRow>();
    for (const b of bills) m.set(`${b.vendor_id}::${b.year_month}`, b);
    return m;
  }, [bills]);

  const openNew = () => { setEditing(null); setForm(EMPTY_VENDOR_FORM); setErr(null); setModalOpen(true); };
  const openEdit = async (v: Vendor) => {
    setEditing(v);
    const vpRes = await listVendorProperties(v.id);
    const props: PropShare[] = (vpRes.data ?? []).map(vp => ({
      propertyId: vp.property_id,
      sharePercent: vp.share_percent,
      fixedAmount: vp.fixed_amount,
      referenceCode: vp.reference_code ?? '',
    }));
    setForm({
      name: v.name,
      kind: v.kind === 'cleaner' ? 'other' : v.kind,
      category: ((v.category as ExpenseCategory | null) && EXPENSE_CATEGORIES.includes(v.category as ExpenseCategory))
        ? (v.category as ExpenseCategory)
        : defaultCategoryFor(v.kind === 'cleaner' ? 'other' : v.kind),
      defaultAmount: v.default_amount != null ? String(v.default_amount) : '',
      dayOfMonth: v.day_of_month != null ? String(v.day_of_month) : '',
      startYearMonth: v.start_year_month ?? '',
      isVariable: v.is_variable ?? false,
      contact: v.contact ?? '',
      notes: v.notes ?? '',
      active: v.active,
      props,
    });
    setErr(null);
    setModalOpen(true);
  };

  const toggleProp = (propertyId: string) => {
    setForm(f => {
      const exists = f.props.find(p => p.propertyId === propertyId);
      if (exists) return { ...f, props: f.props.filter(p => p.propertyId !== propertyId) };
      return { ...f, props: [...f.props, { propertyId, sharePercent: null, fixedAmount: null, referenceCode: '' }] };
    });
  };

  const setPropRef = (propertyId: string, raw: string) => {
    setForm(f => ({
      ...f,
      props: f.props.map(p => (p.propertyId === propertyId ? { ...p, referenceCode: raw } : p)),
    }));
  };

  const setPropShare = (propertyId: string, raw: string) => {
    setForm(f => ({
      ...f,
      props: f.props.map(p =>
        p.propertyId === propertyId
          ? { ...p, sharePercent: raw.trim() === '' ? null : Math.max(0, Math.min(100, Number(raw))), fixedAmount: raw.trim() === '' ? p.fixedAmount : null }
          : p,
      ),
    }));
  };

  const setPropFixed = (propertyId: string, raw: string) => {
    setForm(f => ({
      ...f,
      props: f.props.map(p =>
        p.propertyId === propertyId
          ? { ...p, fixedAmount: raw.trim() === '' ? null : Math.max(0, Number(raw)), sharePercent: raw.trim() === '' ? p.sharePercent : null }
          : p,
      ),
    }));
  };

  const handleSave = async () => {
    if (!form.name.trim()) { setErr('El nombre es obligatorio.'); return; }
    setSaving(true);
    const payload = {
      name: form.name.trim(),
      kind: form.kind,
      category: form.category,
      default_amount: form.defaultAmount.trim() === '' ? null : Number(form.defaultAmount),
      day_of_month: form.dayOfMonth.trim() === '' ? null : Math.max(1, Math.min(31, Number(form.dayOfMonth))),
      start_year_month: form.startYearMonth.trim() === '' ? null : form.startYearMonth.trim(),
      is_variable: form.isVariable,
      contact: form.contact.trim() || null,
      notes: form.notes.trim() || null,
      active: form.active,
    };
    const res = editing
      ? await updateVendor(editing.id, payload)
      : await createVendor(payload);
    if (res.error || !res.data) { setSaving(false); setErr(res.error ?? 'Error'); return; }

    const vendorId = res.data.id;
    const vpRes = await setVendorProperties(vendorId, form.props);
    setSaving(false);
    if (vpRes.error) { setErr(`Servicio guardado pero falló la asignación de propiedades: ${vpRes.error}`); return; }
    setModalOpen(false);
    await load();
  };

  const handleDelete = async (v: Vendor) => {
    const res = await deleteVendor(v.id);
    if (res.error) { toast.error(res.error); return; }
    toast.success(`"${v.name}" eliminado`);
    setConfirmDelete(null);
    await load();
  };

  return (
    <div>
      <header className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4 mb-6">
        <div className="flex-1 min-w-0">
          <h1 className="text-3xl font-bold text-slate-800">Proveedores y gastos del negocio</h1>
          <p className="text-sm text-slate-500 mt-1">
            Aquí van los <strong>servicios públicos</strong> (luz, agua, gas, internet: un proveedor por empresa, con el
            n° de contrato o referencia de pago de cada propiedad) y los <strong>gastos del rubro</strong>: suscripciones SaaS,
            administración, contador, predial, impuestos, mantenimiento o seguros. El aseo va por su propio módulo.
          </p>
        </div>
        <button
          onClick={openNew}
          className="shrink-0 inline-flex items-center gap-1.5 whitespace-nowrap px-4 py-2.5 bg-blue-600 text-white rounded-lg text-sm font-semibold hover:bg-blue-700 shadow-sm"
        >
          <span className="text-base leading-none">+</span> Nuevo proveedor
        </button>
      </header>

      {/* Filtros */}
      <div className="flex flex-wrap gap-2 mb-6">
        <button
          onClick={() => setFilter('all')}
          className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
            filter === 'all' ? 'bg-slate-800 text-white border-slate-800' : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300'
          }`}
        >
          Todos ({vendors.length})
        </button>
        {KINDS_FORM.map(k => (
          <button
            key={k.value}
            onClick={() => setFilter(k.value)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
              filter === k.value ? 'bg-slate-800 text-white border-slate-800' : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300'
            }`}
          >
            {k.icon} {k.label} ({countsByKind.get(k.value) ?? 0})
          </button>
        ))}
      </div>

      {/* Proveedores repetidos */}
      {!loading && duplicateGroups.length > 0 && (
        <div className="mb-6 rounded-xl border border-amber-200 bg-amber-50 p-4">
          <p className="text-sm font-semibold text-amber-900">Hay proveedores repetidos</p>
          <p className="text-xs text-amber-800 mt-0.5 mb-3">
            Un mismo proveedor puede tener varios apartamentos, cada uno con su propia cuenta y referencia de pago.
            Unifícalos para tener una sola fila por empresa y pagar cada apartamento por separado. No se pierde ningún pago.
          </p>
          <div className="flex flex-wrap gap-2">
            {duplicateGroups.map(g => (
              <button
                key={g.key}
                type="button"
                onClick={() => setMerging(g)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-amber-300 text-xs font-semibold text-amber-900 hover:bg-amber-100"
              >
                {kindIcon(g.kind)} {g.name} <span className="font-normal">× {g.vendors.length}</span> · Unificar
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Lista */}
      {loading ? (
        <p className="text-slate-500">Cargando…</p>
      ) : filtered.length === 0 ? (
        <div className="bg-white rounded-xl border-2 border-dashed border-slate-200 p-12 text-center">
          <p className="text-slate-500">No hay proveedores {filter !== 'all' ? `de "${kindLabel(filter as VendorKind)}"` : ''}.</p>
        </div>
      ) : (
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
          <table data-tour="vendors-list" className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
              <tr>
                <th className="text-left px-5 py-3">Nombre</th>
                <th className="text-left px-5 py-3">Tipo</th>
                <th className="text-left px-5 py-3">Categoría</th>
                <th className="text-right px-5 py-3">Monto/mes</th>
                <th className="text-left px-5 py-3">Propiedades</th>
                <th className="text-left px-5 py-3">Estado</th>
                <th className="text-right px-5 py-3">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map(v => (
                <tr key={v.id} className="hover:bg-slate-50">
                  <td className="px-5 py-3 font-semibold text-slate-800">{v.name}</td>
                  <td className="px-5 py-3 text-slate-600">{kindIcon(v.kind)} {kindLabel(v.kind)}</td>
                  <td className="px-5 py-3 text-slate-500 text-xs">{v.category ?? '—'}</td>
                  <td className="px-5 py-3 text-slate-700 text-right font-semibold">
                    {v.default_amount != null ? formatCurrency(Number(v.default_amount)) : <span className="text-slate-400">—</span>}
                  </td>
                  <td className="px-5 py-3 text-slate-600">
                    {propsCountByVendor.get(v.id)
                      ? <span title={propNamesByVendor.get(v.id)?.join('\n')} className="px-2 py-0.5 bg-blue-50 text-blue-700 rounded text-xs font-semibold cursor-help">{propsCountByVendor.get(v.id)} propiedad{propsCountByVendor.get(v.id)! > 1 ? 'es' : ''}</span>
                      : <span className="text-xs text-slate-400">— sin asignar</span>}
                  </td>
                  <td className="px-5 py-3">
                    {v.active
                      ? <span className="px-2 py-0.5 bg-emerald-100 text-emerald-700 rounded text-xs font-semibold">Activo</span>
                      : <span className="px-2 py-0.5 bg-slate-200 text-slate-600 rounded text-xs font-semibold">Inactivo</span>}
                  </td>
                  <td className="px-5 py-3 text-right">
                    <button onClick={() => openEdit(v)} className="text-blue-600 hover:underline text-xs font-semibold mr-3">Editar</button>
                    <button onClick={() => setConfirmDelete(v)} className="text-red-600 hover:underline text-xs font-semibold">Eliminar</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!loading && filtered.length > 0 && (
        <VendorPaymentsMatrix
          vendors={filtered}
          months={months}
          propsCountByVendor={propsCountByVendor}
          refsByVendor={refsByVendor}
          billByVendorMonth={billByVendorMonth}
          paidCountByVendorMonth={paidCountByVendorMonth}
          onPay={(v, ym, estimated) => setPaying({ vendor: v, ym, estimated })}
        />
      )}

      <AnimatePresence>
        {merging && (
          <VendorMergeModal
            initialIds={merging.vendors.map(v => v.id)}
            candidates={vendors.filter(v => v.kind === merging.kind)}
            vps={allVps}
            properties={properties}
            bills={bills}
            onClose={() => setMerging(null)}
            onMerged={() => { setMerging(null); load(); }}
          />
        )}
        {paying && (
          <SharedBillPayModal
            vendor={paying.vendor}
            yearMonth={paying.ym}
            estimatedAmount={paying.estimated}
            banks={banks}
            onClose={() => setPaying(null)}
            onSaved={() => { setPaying(null); load(); }}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {modalOpen && (
          <VendorFormModal
            editing={editing}
            form={form}
            setForm={setForm}
            err={err}
            saving={saving}
            properties={selectableProperties(properties, form.props.map(fp => fp.propertyId))}
            toggleProp={toggleProp}
            setPropShare={setPropShare}
            setPropFixed={setPropFixed}
            setPropRef={setPropRef}
            onSave={handleSave}
            onClose={() => setModalOpen(false)}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {confirmDelete && (
          <VendorConfirmDeleteModal
            vendor={confirmDelete}
            onConfirm={() => handleDelete(confirmDelete)}
            onClose={() => setConfirmDelete(null)}
          />
        )}
      </AnimatePresence>
    </div>
  );
}


