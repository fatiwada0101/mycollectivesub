CREATE TABLE public.operator_registrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  country text NOT NULL CHECK (country IN ('NG', 'NE')),
  details jsonb NOT NULL,
  opted_in boolean NOT NULL DEFAULT false,
  router_id uuid UNIQUE REFERENCES public.routers(id) ON DELETE RESTRICT,
  verified_at timestamptz,
  paid_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((router_id IS NULL) = (verified_at IS NULL))
);

CREATE UNIQUE INDEX operator_device_per_account ON public.operator_registrations
  (user_id, lower(details->>'routerName'), lower(details->>'deviceAddress'));

CREATE TABLE public.operator_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id uuid NOT NULL REFERENCES public.operator_registrations(id) ON DELETE RESTRICT,
  reference text NOT NULL UNIQUE,
  transfer_reference text,
  provider_transaction_id text UNIQUE,
  method text NOT NULL CHECK (method IN ('flutterwave', 'mynita', 'amanata')),
  currency text NOT NULL,
  amount integer NOT NULL CHECK (amount > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'rejected')),
  checkout_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  CHECK (
    (method = 'flutterwave' AND currency = 'NGN' AND transfer_reference IS NULL) OR
    (method IN ('mynita', 'amanata') AND currency = 'XOF' AND transfer_reference IS NOT NULL)
  )
);

CREATE UNIQUE INDEX operator_pending_payment ON public.operator_payments(registration_id) WHERE status = 'pending';
CREATE UNIQUE INDEX operator_transfer_reference ON public.operator_payments(method, transfer_reference)
  WHERE transfer_reference IS NOT NULL AND status = 'paid';

ALTER TABLE public.operator_registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operator_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.operator_registrations, public.operator_payments FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.operator_registrations, public.operator_payments TO service_role;

CREATE FUNCTION public.guard_operator_payment_insert()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE registration public.operator_registrations%ROWTYPE;
BEGIN
  SELECT * INTO registration FROM public.operator_registrations WHERE id = NEW.registration_id FOR UPDATE;
  IF NOT FOUND OR registration.verified_at IS NULL OR registration.paid_until > now() + interval '7 days'
    OR (registration.country = 'NG') <> (NEW.method = 'flutterwave') THEN
    RAISE EXCEPTION 'Payment is unavailable for this registration' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER operator_payment_guard BEFORE INSERT ON public.operator_payments
  FOR EACH ROW EXECUTE FUNCTION public.guard_operator_payment_insert();
REVOKE EXECUTE ON FUNCTION public.guard_operator_payment_insert() FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.link_verified_operator_router(p_registration uuid, p_router uuid)
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.operator_registrations WHERE id = p_registration AND router_id IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM public.routers WHERE id = p_router
    AND onboarding_status = 'active' AND wg_public_key IS NOT NULL
    AND is_active AND status = 'online' AND last_seen_at > now() - interval '10 minutes'
    FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.operator_registrations SET router_id = p_router, verified_at = now()
    WHERE id = p_registration AND router_id IS NULL;
  RETURN FOUND;
END;
$$;

CREATE FUNCTION public.settle_operator_payment(p_payment uuid, p_method text, p_transaction text DEFAULT NULL)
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
  IF payment.status = 'paid' THEN RETURN registration.paid_until; END IF;
  IF payment.status <> 'pending' OR registration.verified_at IS NULL THEN RETURN NULL; END IF;
  expiry := greatest(now(), registration.paid_until) + interval '30 days';
  UPDATE public.operator_payments SET status = 'paid', settled_at = now(),
    provider_transaction_id = p_transaction WHERE id = payment.id;
  UPDATE public.operator_registrations SET paid_until = expiry WHERE id = registration.id;
  UPDATE public.routers SET subscription_status = 'active', subscription_expires_at = expiry,
    subscription_fee = payment.amount, updated_at = now() WHERE id = registration.router_id;
  RETURN expiry;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.link_verified_operator_router(uuid, uuid), public.settle_operator_payment(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.link_verified_operator_router(uuid, uuid), public.settle_operator_payment(uuid, text, text) TO service_role;
