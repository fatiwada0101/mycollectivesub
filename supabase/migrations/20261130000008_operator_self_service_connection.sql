ALTER TABLE public.operator_registrations
  ADD COLUMN connection_key_hash text UNIQUE CHECK (connection_key_hash ~ '^[a-f0-9]{64}$');

CREATE FUNCTION public.prepare_operator_connection(p_owner uuid, p_registration uuid, p_hash text)
RETURNS boolean LANGUAGE sql SET search_path = '' AS $$
  WITH prepared AS (
    UPDATE public.operator_registrations o SET connection_key_hash = p_hash
    WHERE o.id = p_registration AND o.user_id = p_owner AND p_hash ~ '^[a-f0-9]{64}$'
      AND (o.router_id IS NULL OR (o.connection_key_hash IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.routers r WHERE r.id = o.router_id AND r.owner_id = p_owner
          AND r.is_active AND r.onboarding_status = 'operator_polling'
      )))
    RETURNING o.id
  ) SELECT EXISTS (SELECT 1 FROM prepared);
$$;

CREATE FUNCTION public.record_operator_router_heartbeat(p_hash text)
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
    WHERE registration_id = registration.id AND method = 'billstack' AND status = 'paid'
    ORDER BY settled_at LIMIT 1;
  IF prepaid_amount IS NOT NULL THEN expiry := now() + interval '30 days'; END IF;

  INSERT INTO public.routers(owner_id,name,identity,model,connection_mode,status,last_seen_at,onboarding_status,polling_secret,
      subscription_status,subscription_expires_at,subscription_fee)
    VALUES (registration.user_id,registration.details->>'routerName',registration.details->>'routerName',registration.details->>'model',
      'polling','online',now(),'operator_polling',NULL,'active',expiry,COALESCE(prepaid_amount,0)) RETURNING id INTO device_id;
  UPDATE public.operator_registrations SET router_id = device_id, verified_at = now(), paid_until = expiry WHERE id = registration.id;
  RETURN true;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.prepare_operator_connection(uuid,uuid,text), public.record_operator_router_heartbeat(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_operator_connection(uuid,uuid,text), public.record_operator_router_heartbeat(text) TO service_role;
