-- migration_059_import_v2_utilities_merge.sql
-- ============================================================
-- 1) vendor_properties.reference_code
--    Número de contrato / referencia de pago de un servicio público
--    (agua, luz, gas, internet…) para UNA propiedad. Se muestra en la
--    tarjeta de la propiedad y en la matriz de pagos de /vendors.
--
-- 2) rpc_merge_bookings(p_keep, p_drop)
--    Fusiona una reserva duplicada (p.ej. creada a mano con otro código)
--    en la que se conserva: mueve aseos, gastos, pagos, ajustes, depósitos,
--    consumos de bolsas e inventario, completa campos vacíos y borra la
--    duplicada. Todo en una transacción.
--
-- CÓMO APLICAR: Supabase → SQL Editor → pegar y ejecutar. Idempotente.
-- ============================================================

-- ── 1) Referencia de pago por servicio y propiedad ─────────────────────────
ALTER TABLE public.vendor_properties
  ADD COLUMN IF NOT EXISTS reference_code TEXT;

COMMENT ON COLUMN public.vendor_properties.reference_code IS
  'Número de contrato / referencia de pago del servicio para esta propiedad (NIC, cuenta contrato, etc.).';

-- ── 2) Fusionar reservas duplicadas ────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.rpc_merge_bookings(
  p_keep UUID,
  p_drop UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  k public.bookings%ROWTYPE;
  d public.bookings%ROWTYPE;
  v_cleanings INT := 0;
  v_expenses  INT := 0;
  v_payments  INT := 0;
  v_adjust    INT := 0;
  v_deposits  INT := 0;
  v_pools     INT := 0;
  v_inventory INT := 0;
  v_keep_payments INT := 0;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'No autenticado.';
  END IF;
  IF p_keep IS NULL OR p_drop IS NULL OR p_keep = p_drop THEN
    RAISE EXCEPTION 'Debes indicar dos reservas distintas.';
  END IF;

  -- RLS (SECURITY INVOKER) garantiza que sólo se vean reservas propias.
  SELECT * INTO k FROM public.bookings WHERE id = p_keep FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reserva a conservar no encontrada.'; END IF;
  SELECT * INTO d FROM public.bookings WHERE id = p_drop FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reserva duplicada no encontrada.'; END IF;

  -- Aseos: los ya hechos/pagados de la duplicada son reales → se mueven y
  -- reemplazan a los pendientes (placeholder) de la que se conserva.
  WITH m AS (
    UPDATE public.booking_cleanings SET booking_id = p_keep
    WHERE booking_id = p_drop
      AND (status IN ('done', 'paid')
           OR NOT EXISTS (SELECT 1 FROM public.booking_cleanings c WHERE c.booking_id = p_keep))
    RETURNING status
  )
  SELECT count(*)::int INTO v_cleanings FROM m;
  IF v_cleanings > 0 THEN
    DELETE FROM public.booking_cleanings c
    WHERE c.booking_id = p_keep AND c.status = 'pending'
      AND EXISTS (SELECT 1 FROM public.booking_cleanings c2 WHERE c2.booking_id = p_keep AND c2.status IN ('done', 'paid'));
  END IF;

  -- Gastos ligados (daños, aseo, atenciones): dinero real, siempre se mueven.
  WITH m AS (UPDATE public.expenses SET booking_id = p_keep WHERE booking_id = p_drop RETURNING 1)
  SELECT count(*)::int INTO v_expenses FROM m;

  -- Pagos: sólo si la que se conserva no tiene (evita contar el ingreso dos veces).
  SELECT count(*)::int INTO v_keep_payments FROM public.booking_payments WHERE booking_id = p_keep;
  IF v_keep_payments = 0 THEN
    WITH m AS (UPDATE public.booking_payments SET booking_id = p_keep WHERE booking_id = p_drop RETURNING 1)
    SELECT count(*)::int INTO v_payments FROM m;
  END IF;

  -- Ajustes: se mueven salvo que ya exista uno igual (mismo tipo y monto).
  WITH m AS (
    UPDATE public.booking_adjustments a SET booking_id = p_keep
    WHERE a.booking_id = p_drop
      AND NOT EXISTS (
        SELECT 1 FROM public.booking_adjustments x
        WHERE x.booking_id = p_keep AND x.kind = a.kind AND abs(x.amount - a.amount) < 1
      )
    RETURNING 1
  )
  SELECT count(*)::int INTO v_adjust FROM m;

  -- Depósito de seguridad
  WITH m AS (UPDATE public.booking_deposit_applications SET booking_id = p_keep WHERE booking_id = p_drop RETURNING 1)
  SELECT count(*)::int INTO v_deposits FROM m;

  -- Bolsas de créditos: UNIQUE (pool_id, booking_id). Si ya consumió de la
  -- misma bolsa, se devuelve el crédito de la duplicada a la bolsa.
  UPDATE public.credit_pools p
  SET credits_used = GREATEST(0, p.credits_used - c.credits_used)
  FROM public.credit_pool_consumptions c
  WHERE c.booking_id = p_drop AND c.pool_id = p.id
    AND EXISTS (SELECT 1 FROM public.credit_pool_consumptions x WHERE x.booking_id = p_keep AND x.pool_id = c.pool_id);
  DELETE FROM public.credit_pool_consumptions c
  WHERE c.booking_id = p_drop
    AND EXISTS (SELECT 1 FROM public.credit_pool_consumptions x WHERE x.booking_id = p_keep AND x.pool_id = c.pool_id);
  WITH m AS (UPDATE public.credit_pool_consumptions SET booking_id = p_keep WHERE booking_id = p_drop RETURNING 1)
  SELECT count(*)::int INTO v_pools FROM m;

  WITH m AS (UPDATE public.inventory_movements SET booking_id = p_keep WHERE booking_id = p_drop RETURNING 1)
  SELECT count(*)::int INTO v_inventory FROM m;

  -- Completar campos vacíos de la que se conserva con los de la duplicada.
  UPDATE public.bookings SET
    notes = NULLIF(concat_ws(E'\n', NULLIF(k.notes, ''), NULLIF(d.notes, '')), ''),
    operational_notes = NULLIF(concat_ws(E'\n', NULLIF(k.operational_notes, ''), NULLIF(d.operational_notes, '')), ''),
    num_adults = CASE WHEN COALESCE(k.num_adults, 1) <= 1 AND COALESCE(d.num_adults, 1) > 1 THEN d.num_adults ELSE k.num_adults END,
    num_children = CASE WHEN COALESCE(k.num_children, 0) = 0 THEN COALESCE(d.num_children, 0) ELSE k.num_children END,
    booked_at = COALESCE(k.booked_at, d.booked_at),
    checkin_done = k.checkin_done OR d.checkin_done,
    checkout_done = k.checkout_done OR d.checkout_done,
    inventory_checked = k.inventory_checked OR d.inventory_checked,
    security_deposit = COALESCE(k.security_deposit, d.security_deposit),
    deposit_bank_account_id = COALESCE(k.deposit_bank_account_id, d.deposit_bank_account_id),
    net_payout = CASE WHEN v_payments > 0 OR k.net_payout IS NULL THEN COALESCE(k.net_payout, d.net_payout) ELSE k.net_payout END,
    payout_bank_account_id = COALESCE(k.payout_bank_account_id, d.payout_bank_account_id),
    payout_date = COALESCE(k.payout_date, d.payout_date)
  WHERE id = p_keep;

  DELETE FROM public.bookings WHERE id = p_drop;

  RETURN jsonb_build_object(
    'cleanings', v_cleanings,
    'expenses', v_expenses,
    'payments', v_payments,
    'adjustments', v_adjust,
    'deposit_applications', v_deposits,
    'pool_consumptions', v_pools,
    'inventory_movements', v_inventory
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.rpc_merge_bookings(UUID, UUID) TO authenticated;

-- ============================================================
-- VERIFICACIÓN
-- SELECT column_name FROM information_schema.columns
--  WHERE table_name = 'vendor_properties' AND column_name = 'reference_code';
-- SELECT proname FROM pg_proc WHERE proname = 'rpc_merge_bookings';
-- ============================================================
