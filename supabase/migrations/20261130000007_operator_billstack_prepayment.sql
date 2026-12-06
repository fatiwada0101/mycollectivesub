CREATE OR REPLACE FUNCTION public.guard_operator_payment_insert()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE registration public.operator_registrations%ROWTYPE;
BEGIN
  SELECT * INTO registration FROM public.operator_registrations WHERE id = NEW.registration_id FOR UPDATE;
  IF NOT FOUND OR registration.paid_until > now() + interval '7 days'
    OR (registration.country = 'NG') <> (NEW.method IN ('flutterwave','billstack'))
    OR (registration.verified_at IS NULL AND (NEW.method <> 'billstack' OR EXISTS (
      SELECT 1 FROM public.operator_payments WHERE registration_id = NEW.registration_id AND status = 'paid'
    ))) THEN
    RAISE EXCEPTION 'Payment is unavailable for this registration' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_billstack_operator_transfer(p_account text, p_number text, p_session text, p_amount_kobo bigint)
RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE payment public.operator_payments%ROWTYPE;
  verified boolean;
  outcome text;
BEGIN
  SELECT p.* INTO payment FROM public.market_billstack_accounts a JOIN public.operator_payments p ON p.id = a.operator_payment_id
    WHERE a.account_reference = p_account AND a.account_number = p_number AND p.method = 'billstack' AND p.currency = 'NGN';
  IF NOT FOUND THEN RETURN 'unknown'; END IF;
  SELECT verified_at IS NOT NULL INTO verified FROM public.operator_registrations WHERE id = payment.registration_id FOR UPDATE;
  SELECT * INTO payment FROM public.operator_payments WHERE id = payment.id FOR UPDATE;
  outcome := CASE WHEN payment.status <> 'pending' THEN 'extra_payment'
    WHEN payment.amount::bigint * 100 <> p_amount_kobo THEN 'amount_mismatch' ELSE 'applied' END;
  INSERT INTO public.operator_billstack_transfers(session_id, payment_id, amount_kobo, disposition)
    VALUES (p_session, payment.id, p_amount_kobo, outcome) ON CONFLICT (session_id) DO NOTHING;
  IF NOT FOUND THEN RETURN 'duplicate'; END IF;
  IF outcome = 'applied' THEN
    IF verified THEN
      IF public.settle_operator_payment(payment.id, 'billstack', 'billstack:' || p_session) IS NULL THEN
        RAISE EXCEPTION 'Could not settle the operator subscription';
      END IF;
    ELSE
      UPDATE public.operator_payments SET status = 'paid', settled_at = now(), provider_transaction_id = 'billstack:' || p_session
        WHERE id = payment.id;
    END IF;
  END IF;
  RETURN outcome;
END;
$$;

CREATE OR REPLACE FUNCTION public.link_verified_operator_router(p_registration uuid, p_router uuid)
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE prepaid_amount integer;
  expiry timestamptz;
BEGIN
  PERFORM 1 FROM public.operator_registrations WHERE id = p_registration AND router_id IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM public.routers WHERE id = p_router
    AND onboarding_status = 'active' AND wg_public_key IS NOT NULL
    AND is_active AND status = 'online' AND last_seen_at > now() - interval '10 minutes'
    FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT amount INTO prepaid_amount FROM public.operator_payments
    WHERE registration_id = p_registration AND method = 'billstack' AND status = 'paid'
    ORDER BY settled_at LIMIT 1;
  IF prepaid_amount IS NOT NULL THEN expiry := now() + interval '30 days'; END IF;
  UPDATE public.operator_registrations SET router_id = p_router, verified_at = now(), paid_until = COALESCE(expiry, paid_until)
    WHERE id = p_registration;
  IF expiry IS NOT NULL THEN
    UPDATE public.routers SET subscription_status = 'active', subscription_expires_at = expiry,
      subscription_fee = prepaid_amount, updated_at = now() WHERE id = p_router;
  END IF;
  RETURN true;
END;
$$;
