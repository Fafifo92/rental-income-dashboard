-- migration_061_vendor_accounts.sql
-- ============================================================
-- Un proveedor, varias cuentas (una por apartamento).
--
-- Antes, como la factura de un proveedor se pagaba UNA vez al mes para todos
-- sus apartamentos juntos (shared_bills UNIQUE (vendor_id, year_month)), se
-- terminaba creando un proveedor por apartamento («Cens» × 10). Esto agrega:
--
-- 1) rpc_merge_vendors(p_keep, p_drop[])
--    Unifica proveedores repetidos en uno: sus apartamentos pasan a ser
--    cuentas del que se conserva (con su referencia de pago y monto típico),
--    las facturas del mismo mes se juntan en una sola, y se mueven gastos,
--    rubros recurrentes, bolsas de créditos y aseos. Borra los repetidos.
--
-- 2) rpc_pay_vendor_accounts(...)
--    Paga una o varias cuentas (apartamentos) de un proveedor en un mes.
--    Si ya hay factura de ese mes, las agrega a ella (pagos en días
--    distintos); si no, la crea. Un gasto por apartamento, como antes.
--
-- 3) rpc_unpay_vendor_account(p_expense_id)
--    Anula el pago de UNA cuenta: borra su gasto y recalcula la factura
--    (si queda vacía, la borra).
--
-- CÓMO APLICAR: Supabase → SQL Editor → pegar y ejecutar. Idempotente.
-- ============================================================

-- ── 1) Unificar proveedores ────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.rpc_merge_vendors(
  p_keep UUID,
  p_drop UUID[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_user UUID := auth.uid();
  k public.vendors%ROWTYPE;
  d public.vendors%ROWTYPE;
  b RECORD;
  vp RECORD;
  v_keep_bill UUID;
  v_drop_id UUID;
  v_props INT := 0;
  v_bills INT := 0;
  v_expenses INT := 0;
  v_vp_count INT;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'No autenticado.'; END IF;
  IF p_keep IS NULL OR p_drop IS NULL OR array_length(p_drop, 1) IS NULL THEN
    RAISE EXCEPTION 'Indica el proveedor a conservar y al menos uno a unificar.';
  END IF;

  SELECT * INTO k FROM public.vendors WHERE id = p_keep AND owner_id = v_user FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Proveedor a conservar no encontrado.'; END IF;

  FOREACH v_drop_id IN ARRAY p_drop LOOP
    CONTINUE WHEN v_drop_id = p_keep;
    SELECT * INTO d FROM public.vendors WHERE id = v_drop_id AND owner_id = v_user FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Proveedor % no encontrado.', v_drop_id; END IF;

    SELECT count(*)::int INTO v_vp_count FROM public.vendor_properties WHERE vendor_id = d.id;

    -- Cuentas (apartamentos)
    FOR vp IN SELECT * FROM public.vendor_properties WHERE vendor_id = d.id LOOP
      IF EXISTS (SELECT 1 FROM public.vendor_properties x WHERE x.vendor_id = p_keep AND x.property_id = vp.property_id) THEN
        UPDATE public.vendor_properties x
        SET reference_code = COALESCE(x.reference_code, vp.reference_code),
            fixed_amount   = COALESCE(x.fixed_amount, vp.fixed_amount),
            share_percent  = COALESCE(x.share_percent, vp.share_percent)
        WHERE x.vendor_id = p_keep AND x.property_id = vp.property_id;
        DELETE FROM public.vendor_properties WHERE id = vp.id;
      ELSE
        -- El monto mensual típico del proveedor repetido (que cubría sólo este
        -- apartamento) pasa a ser el monto típico de esta cuenta.
        UPDATE public.vendor_properties
        SET vendor_id = p_keep,
            fixed_amount = COALESCE(vp.fixed_amount, CASE WHEN v_vp_count = 1 THEN d.default_amount END)
        WHERE id = vp.id;
        v_props := v_props + 1;
      END IF;
    END LOOP;

    -- Facturas: si el que se conserva ya tiene la del mismo mes, se juntan.
    FOR b IN SELECT * FROM public.shared_bills WHERE vendor_id = d.id LOOP
      SELECT id INTO v_keep_bill FROM public.shared_bills
      WHERE vendor_id = p_keep AND year_month = b.year_month FOR UPDATE;
      IF v_keep_bill IS NULL THEN
        UPDATE public.shared_bills SET vendor_id = p_keep WHERE id = b.id;
      ELSE
        UPDATE public.expenses SET shared_bill_id = v_keep_bill WHERE shared_bill_id = b.id;
        UPDATE public.shared_bills s SET
          total_amount = s.total_amount + b.total_amount,
          paid_date = LEAST(s.paid_date, b.paid_date),
          bank_account_id = COALESCE(s.bank_account_id, b.bank_account_id),
          notes = NULLIF(concat_ws(' · ', NULLIF(s.notes, ''), NULLIF(b.notes, '')), '')
        WHERE s.id = v_keep_bill;
        DELETE FROM public.shared_bills WHERE id = b.id;
      END IF;
      v_keep_bill := NULL;
      v_bills := v_bills + 1;
    END LOOP;

    WITH m AS (UPDATE public.expenses SET vendor_id = p_keep WHERE vendor_id = d.id RETURNING 1)
    SELECT v_expenses + count(*)::int INTO v_expenses FROM m;
    UPDATE public.property_recurring_expenses SET vendor_id = p_keep WHERE vendor_id = d.id;
    UPDATE public.credit_pools SET vendor_id = p_keep WHERE vendor_id = d.id;
    UPDATE public.booking_cleanings SET cleaner_id = p_keep WHERE cleaner_id = d.id;
    INSERT INTO public.cleaner_group_members (group_id, cleaner_id)
      SELECT group_id, p_keep FROM public.cleaner_group_members WHERE cleaner_id = d.id
      ON CONFLICT DO NOTHING;

    UPDATE public.vendors SET
      notes = NULLIF(concat_ws(E'\n', NULLIF(k.notes, ''), NULLIF(d.notes, '')), ''),
      contact = COALESCE(NULLIF(k.contact, ''), d.contact),
      -- NULL = sin fecha de inicio (lo más amplio): gana sobre cualquier mes
      start_year_month = CASE WHEN k.start_year_month IS NULL OR d.start_year_month IS NULL
                              THEN NULL ELSE LEAST(k.start_year_month, d.start_year_month) END,
      active = k.active OR d.active,
      is_variable = k.is_variable OR d.is_variable OR v_vp_count = 1
    WHERE id = p_keep
    RETURNING * INTO k;

    DELETE FROM public.vendors WHERE id = d.id;
  END LOOP;

  RETURN jsonb_build_object('accounts', v_props, 'bills', v_bills, 'expenses', v_expenses);
END;
$$;

GRANT EXECUTE ON FUNCTION public.rpc_merge_vendors(UUID, UUID[]) TO authenticated;

-- ── 2) Pagar cuentas de un proveedor en un mes ─────────────────────────────
-- p_lines: [{"property_id": "...", "amount": 123.45}, ...]
CREATE OR REPLACE FUNCTION public.rpc_pay_vendor_accounts(
  p_vendor_id UUID,
  p_year_month TEXT,
  p_paid_date DATE,
  p_bank_account_id UUID,
  p_category TEXT,
  p_subcategory TEXT,
  p_description TEXT,
  p_notes TEXT,
  p_lines JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_user UUID := auth.uid();
  v_bill UUID;
  v_line JSONB;
  v_prop UUID;
  v_amount NUMERIC(14,2);
  v_sum NUMERIC(14,2) := 0;
  v_count INT := 0;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'No autenticado.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.vendors WHERE id = p_vendor_id AND owner_id = v_user) THEN
    RAISE EXCEPTION 'Proveedor no encontrado.';
  END IF;
  IF p_year_month !~ '^\d{4}-\d{2}$' THEN RAISE EXCEPTION 'Mes inválido: %', p_year_month; END IF;
  IF jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'Indica al menos un apartamento a pagar.';
  END IF;

  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    v_amount := (v_line->>'amount')::NUMERIC;
    IF v_amount IS NULL OR v_amount <= 0 THEN RAISE EXCEPTION 'Cada monto debe ser mayor a 0.'; END IF;
    v_sum := v_sum + v_amount;
  END LOOP;

  SELECT id INTO v_bill FROM public.shared_bills
  WHERE vendor_id = p_vendor_id AND year_month = p_year_month FOR UPDATE;

  IF v_bill IS NULL THEN
    INSERT INTO public.shared_bills (vendor_id, year_month, total_amount, paid_date, bank_account_id, category, notes)
    VALUES (p_vendor_id, p_year_month, v_sum, p_paid_date, p_bank_account_id, p_category, NULLIF(p_notes, ''))
    RETURNING id INTO v_bill;
  END IF;

  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    v_prop := (v_line->>'property_id')::UUID;
    v_amount := (v_line->>'amount')::NUMERIC;
    IF EXISTS (SELECT 1 FROM public.expenses WHERE shared_bill_id = v_bill AND property_id = v_prop) THEN
      RAISE EXCEPTION 'Uno de los apartamentos ya tiene pagado este mes.';
    END IF;
    INSERT INTO public.expenses (
      owner_id, property_id, category, type, amount, currency, date, description, status,
      bank_account_id, vendor_id, shared_bill_id, subcategory
    ) VALUES (
      v_user, v_prop, p_category, 'fixed', v_amount, 'COP', p_paid_date,
      CASE WHEN NULLIF(p_notes, '') IS NULL THEN p_description ELSE p_description || ' · ' || p_notes END,
      'paid', p_bank_account_id, p_vendor_id, v_bill, NULLIF(p_subcategory, '')
    );
    v_count := v_count + 1;
  END LOOP;

  UPDATE public.shared_bills s SET
    total_amount = (SELECT COALESCE(sum(amount), 0) FROM public.expenses WHERE shared_bill_id = v_bill),
    paid_date = LEAST(s.paid_date, p_paid_date),
    bank_account_id = COALESCE(s.bank_account_id, p_bank_account_id)
  WHERE s.id = v_bill;

  RETURN jsonb_build_object('bill_id', v_bill, 'paid', v_count);
END;
$$;

GRANT EXECUTE ON FUNCTION public.rpc_pay_vendor_accounts(UUID, TEXT, DATE, UUID, TEXT, TEXT, TEXT, TEXT, JSONB) TO authenticated;

-- ── 3) Anular el pago de una cuenta ────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.rpc_unpay_vendor_account(
  p_expense_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_user UUID := auth.uid();
  v_bill UUID;
  v_left INT;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'No autenticado.'; END IF;
  SELECT shared_bill_id INTO v_bill FROM public.expenses WHERE id = p_expense_id AND owner_id = v_user;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pago no encontrado.'; END IF;

  DELETE FROM public.expenses WHERE id = p_expense_id;

  IF v_bill IS NOT NULL THEN
    SELECT count(*)::int INTO v_left FROM public.expenses WHERE shared_bill_id = v_bill;
    IF v_left = 0 THEN
      DELETE FROM public.shared_bills WHERE id = v_bill;
    ELSE
      UPDATE public.shared_bills
      SET total_amount = (SELECT sum(amount) FROM public.expenses WHERE shared_bill_id = v_bill)
      WHERE id = v_bill;
    END IF;
  END IF;

  RETURN jsonb_build_object('remaining', COALESCE(v_left, 0));
END;
$$;

GRANT EXECUTE ON FUNCTION public.rpc_unpay_vendor_account(UUID) TO authenticated;

-- VERIFICACIÓN
-- SELECT proname FROM pg_proc WHERE proname IN ('rpc_merge_vendors', 'rpc_pay_vendor_accounts', 'rpc_unpay_vendor_account');
