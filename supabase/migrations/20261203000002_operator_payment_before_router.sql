ALTER TABLE public.operator_payments ADD COLUMN provider_failed_at timestamptz;

CREATE OR REPLACE FUNCTION public.guard_operator_payment_insert()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE registration public.operator_registrations%ROWTYPE;
BEGIN
  SELECT * INTO registration FROM public.operator_registrations WHERE id = NEW.registration_id FOR UPDATE;
  IF NOT FOUND OR registration.paid_until > now() + interval '7 days'
    OR (registration.country = 'NG') <> (NEW.method IN ('flutterwave','billstack'))
    OR (registration.verified_at IS NULL AND EXISTS (
      SELECT 1 FROM public.operator_payments WHERE registration_id = NEW.registration_id AND status = 'paid'
    )) THEN
    RAISE EXCEPTION 'Payment is unavailable for this registration' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.settle_operator_payment(p_payment uuid, p_method text, p_transaction text DEFAULT NULL)
RETURNS timestamptz LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  payment public.operator_payments%ROWTYPE;
  registration public.operator_registrations%ROWTYPE;
  expiry timestamptz;
BEGIN
  SELECT * INTO payment FROM public.operator_payments WHERE id = p_payment;
  IF NOT FOUND OR payment.method <> p_method THEN RETURN NULL; END IF;
  IF p_method = 'flutterwave' AND nullif(p_transaction, '') IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO registration FROM public.operator_registrations WHERE id = payment.registration_id FOR UPDATE;
  SELECT * INTO payment FROM public.operator_payments WHERE id = p_payment FOR UPDATE;
  IF payment.status = 'paid' THEN RETURN COALESCE(registration.paid_until, payment.settled_at); END IF;
  IF payment.status <> 'pending' THEN RETURN NULL; END IF;
  expiry := greatest(now(), registration.paid_until) + interval '30 days';
  UPDATE public.operator_payments SET status = 'paid', settled_at = now(),
    provider_transaction_id = p_transaction WHERE id = payment.id;
  IF registration.router_id IS NULL THEN RETURN now(); END IF;
  UPDATE public.operator_registrations SET paid_until = expiry WHERE id = registration.id;
  UPDATE public.routers SET subscription_status = 'active', subscription_expires_at = expiry,
    subscription_fee = payment.amount, updated_at = now() WHERE id = registration.router_id;
  RETURN expiry;
END;
$$;

CREATE OR REPLACE FUNCTION public.prepare_operator_connection(p_owner uuid, p_registration uuid, p_hash text)
RETURNS boolean LANGUAGE sql SET search_path = '' AS $$
  WITH prepared AS (
    UPDATE public.operator_registrations o SET connection_key_hash = p_hash, voucher_sync_at = NULL
    WHERE o.id = p_registration AND o.user_id = p_owner AND p_hash ~ '^[a-f0-9]{64}$'
      AND ((o.router_id IS NULL AND EXISTS (
        SELECT 1 FROM public.operator_payments p WHERE p.registration_id = o.id AND p.status = 'paid'
      )) OR (o.connection_key_hash IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.routers r WHERE r.id = o.router_id AND r.owner_id = p_owner
          AND r.is_active AND r.onboarding_status = 'operator_polling'
      )))
    RETURNING o.id
  ) SELECT EXISTS (SELECT 1 FROM prepared);
$$;

CREATE OR REPLACE FUNCTION public.record_operator_router_heartbeat(p_hash text)
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE registration public.operator_registrations%ROWTYPE;
  device_id uuid;
  prepaid_amount integer;
  expiry timestamptz;
BEGIN
  SELECT * INTO registration FROM public.operator_registrations WHERE connection_key_hash = p_hash FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF registration.router_id IS NOT NULL THEN
    UPDATE public.routers SET status = 'online', last_seen_at = now(), updated_at = now()
      WHERE id = registration.router_id AND owner_id = registration.user_id
        AND is_active AND onboarding_status = 'operator_polling';
    RETURN FOUND;
  END IF;

  SELECT amount INTO prepaid_amount FROM public.operator_payments
    WHERE registration_id = registration.id AND status = 'paid'
    ORDER BY settled_at LIMIT 1;
  IF NOT FOUND THEN RETURN false; END IF;
  expiry := now() + interval '30 days';

  INSERT INTO public.routers(owner_id,name,identity,model,connection_mode,status,last_seen_at,onboarding_status,polling_secret,
      subscription_status,subscription_expires_at,subscription_fee)
    VALUES (registration.user_id,registration.details->>'routerName',registration.details->>'routerName',registration.details->>'model',
      'polling','online',now(),'operator_polling',NULL,'active',expiry,prepaid_amount) RETURNING id INTO device_id;
  UPDATE public.operator_registrations SET router_id = device_id, verified_at = now(), paid_until = expiry WHERE id = registration.id;
  RETURN true;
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
    WHERE registration_id = p_registration AND status = 'paid'
    ORDER BY settled_at LIMIT 1;
  IF NOT FOUND THEN RETURN false; END IF;
  expiry := now() + interval '30 days';
  UPDATE public.operator_registrations SET router_id = p_router, verified_at = now(), paid_until = COALESCE(expiry, paid_until)
    WHERE id = p_registration;
  IF expiry IS NOT NULL THEN
    UPDATE public.routers SET subscription_status = 'active', subscription_expires_at = expiry,
      subscription_fee = prepaid_amount, updated_at = now() WHERE id = p_router;
  END IF;
  RETURN true;
END;
$$;
