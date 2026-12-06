ALTER TABLE public.market_orders ALTER COLUMN buyer_id DROP NOT NULL;
ALTER TABLE public.market_orders
  ADD COLUMN guest_hash text CHECK (guest_hash ~ '^[a-f0-9]{64}$'),
  ADD COLUMN currency text NOT NULL DEFAULT 'NGN' CHECK (currency IN ('NGN','XOF')),
  ADD COLUMN method text NOT NULL DEFAULT 'flutterwave' CHECK (method IN ('flutterwave','amanata')),
  ADD COLUMN transfer_reference text,
  ADD CONSTRAINT market_order_identity CHECK (num_nonnulls(buyer_id, guest_hash) = 1),
  ADD CONSTRAINT market_order_region CHECK (
    (method = 'flutterwave' AND currency = 'NGN' AND transfer_reference IS NULL) OR
    (method = 'amanata' AND currency = 'XOF' AND checkout_url IS NULL)
  );

CREATE INDEX market_guest_history ON public.market_orders(guest_hash, created_at DESC);
CREATE UNIQUE INDEX market_guest_pending ON public.market_orders(guest_hash) WHERE status = 'pending';

CREATE TABLE public.amanata_payment_claims (
  transfer_reference text PRIMARY KEY
);
ALTER TABLE public.amanata_payment_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.amanata_payment_claims FROM PUBLIC, anon, authenticated;
GRANT INSERT ON public.amanata_payment_claims TO service_role;
INSERT INTO public.amanata_payment_claims
  SELECT DISTINCT upper(transfer_reference) FROM public.operator_payments
  WHERE method = 'amanata' AND status = 'paid';

CREATE FUNCTION public.claim_amanata_payment()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.method = 'amanata' AND OLD.status <> 'paid' AND NEW.status = 'paid' THEN
    INSERT INTO public.amanata_payment_claims VALUES (upper(NEW.transfer_reference));
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER market_amanata_payment_claim BEFORE UPDATE OF status ON public.market_orders
  FOR EACH ROW EXECUTE FUNCTION public.claim_amanata_payment();
CREATE TRIGGER operator_amanata_payment_claim BEFORE UPDATE OF status ON public.operator_payments
  FOR EACH ROW EXECUTE FUNCTION public.claim_amanata_payment();
REVOKE EXECUTE ON FUNCTION public.claim_amanata_payment() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.save_market_offer(p_owner uuid, p_offer uuid, p_title text, p_price integer, p_enabled boolean, p_codes text[])
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.operator_registrations WHERE id = p_offer AND user_id = p_owner
    AND (NOT p_enabled OR (verified_at IS NOT NULL AND paid_until > now())) FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_enabled THEN UPDATE public.operator_registrations SET opted_in = true WHERE id = p_offer; END IF;
  INSERT INTO public.market_offers(registration_id,title,price,enabled) VALUES (p_offer,p_title,p_price,p_enabled)
    ON CONFLICT (registration_id) DO UPDATE SET title=excluded.title, price=excluded.price, enabled=excluded.enabled;
  INSERT INTO public.market_voucher_stock(offer_id,code) SELECT p_offer, code FROM unnest(p_codes) AS code
    ON CONFLICT (offer_id,code) DO NOTHING;
  RETURN true;
END;
$$;

DROP FUNCTION public.list_market_offers(text,text,uuid);
CREATE FUNCTION public.list_market_offers(p_country text, p_city text, p_offer uuid DEFAULT NULL)
RETURNS TABLE(id uuid, title text, price integer, network text, city text, country text, currency text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT f.registration_id, f.title, f.price, o.details->>'businessName', o.details->>'city', o.country,
    CASE WHEN o.country = 'NE' THEN 'XOF' ELSE 'NGN' END
  FROM public.market_offers f JOIN public.operator_registrations o ON o.id = f.registration_id
       JOIN public.routers r ON r.id = o.router_id
  WHERE f.enabled AND o.opted_in AND o.country = p_country AND o.verified_at IS NOT NULL AND o.paid_until > now() AND r.is_active
    AND (p_city = '' OR lower(o.details->>'city') = lower(p_city))
    AND (p_offer IS NULL OR f.registration_id = p_offer)
    AND EXISTS (SELECT 1 FROM public.market_voucher_stock v WHERE v.offer_id = f.registration_id
      AND NOT EXISTS (SELECT 1 FROM public.market_orders x WHERE x.voucher_id = v.id AND x.status <> 'rejected'))
  ORDER BY f.registration_id LIMIT 100;
$$;

CREATE FUNCTION public.reserve_guest_market_voucher(p_guest text, p_offer uuid, p_reference text, p_expected_price integer, p_country text)
RETURNS integer LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE offer public.market_offers%ROWTYPE;
  operator public.operator_registrations%ROWTYPE;
  voucher bigint;
BEGIN
  IF p_guest IS NULL OR p_guest !~ '^[a-f0-9]{64}$' THEN RETURN NULL; END IF;
  SELECT * INTO operator FROM public.operator_registrations WHERE id = p_offer AND country = p_country
    AND opted_in AND verified_at IS NOT NULL AND paid_until > now() FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.routers WHERE id = operator.router_id AND is_active;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO offer FROM public.market_offers WHERE registration_id = p_offer AND enabled AND price = p_expected_price FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT v.id INTO voucher FROM public.market_voucher_stock v WHERE v.offer_id = p_offer
    AND NOT EXISTS (SELECT 1 FROM public.market_orders x WHERE x.voucher_id = v.id AND x.status <> 'rejected')
    ORDER BY v.id LIMIT 1 FOR UPDATE OF v SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public.market_orders(reference,guest_hash,voucher_id,amount,title,network,city,currency,method)
    VALUES (p_reference,p_guest,voucher,offer.price,offer.title,operator.details->>'businessName',operator.details->>'city',
      CASE WHEN operator.country = 'NE' THEN 'XOF' ELSE 'NGN' END,
      CASE WHEN operator.country = 'NE' THEN 'amanata' ELSE 'flutterwave' END);
  RETURN offer.price;
END;
$$;

CREATE TABLE public.market_payouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id uuid NOT NULL REFERENCES public.operator_registrations(id),
  currency text NOT NULL CHECK (currency IN ('NGN','XOF')),
  amount integer NOT NULL CHECK (amount > 0),
  method text NOT NULL,
  destination text NOT NULL CHECK (char_length(destination) BETWEEN 5 AND 200),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','paid','rejected')),
  provider_reference text,
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  CHECK ((currency = 'NGN' AND method = 'bank_transfer') OR (currency = 'XOF' AND method IN ('amanata','mynita'))),
  CHECK (status <> 'paid' OR (provider_reference IS NOT NULL AND paid_at IS NOT NULL)),
  UNIQUE (method, provider_reference)
);
ALTER TABLE public.market_payouts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.market_payouts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.market_payouts TO service_role;
CREATE INDEX market_payouts_owner ON public.market_payouts(registration_id);
CREATE UNIQUE INDEX market_payouts_open ON public.market_payouts(registration_id) WHERE status IN ('pending','processing');

CREATE FUNCTION public.market_settlement_totals(p_registration uuid)
RETURNS TABLE(earned bigint, reserved bigint, paid bigint) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT
    (SELECT COALESCE(sum(o.amount),0) FROM public.market_orders o JOIN public.market_voucher_stock v ON v.id = o.voucher_id
      WHERE v.offer_id = p_registration AND o.status = 'paid'),
    (SELECT COALESCE(sum(p.amount),0) FROM public.market_payouts p WHERE p.registration_id = p_registration AND p.status IN ('pending','processing')),
    (SELECT COALESCE(sum(p.amount),0) FROM public.market_payouts p WHERE p.registration_id = p_registration AND p.status = 'paid');
$$;

CREATE FUNCTION public.request_market_payout(p_owner uuid, p_registration uuid, p_amount integer, p_method text, p_destination text)
RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE region text;
  totals record;
  payout uuid;
BEGIN
  SELECT country INTO region FROM public.operator_registrations WHERE id = p_registration AND user_id = p_owner FOR UPDATE;
  IF NOT FOUND OR p_amount <= 0 OR (region = 'NG' AND p_method <> 'bank_transfer')
    OR (region = 'NE' AND p_method NOT IN ('amanata','mynita')) THEN RETURN NULL; END IF;
  SELECT * INTO totals FROM public.market_settlement_totals(p_registration);
  IF p_amount > totals.earned - totals.paid - totals.reserved THEN RETURN NULL; END IF;
  INSERT INTO public.market_payouts(registration_id,currency,amount,method,destination)
    VALUES (p_registration,CASE WHEN region = 'NE' THEN 'XOF' ELSE 'NGN' END,p_amount,p_method,p_destination)
    RETURNING id INTO payout;
  RETURN payout;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.list_market_offers(text,text,uuid), public.reserve_guest_market_voucher(text,uuid,text,integer,text), public.market_settlement_totals(uuid), public.request_market_payout(uuid,uuid,integer,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_market_offers(text,text,uuid), public.reserve_guest_market_voucher(text,uuid,text,integer,text), public.market_settlement_totals(uuid), public.request_market_payout(uuid,uuid,integer,text,text) TO service_role;
