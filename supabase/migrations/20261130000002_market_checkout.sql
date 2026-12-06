CREATE TABLE public.market_offers (
  registration_id uuid PRIMARY KEY REFERENCES public.operator_registrations(id) ON DELETE RESTRICT,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),
  price integer NOT NULL CHECK (price BETWEEN 50 AND 100000),
  enabled boolean NOT NULL DEFAULT false
);

CREATE TABLE public.market_voucher_stock (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  offer_id uuid NOT NULL REFERENCES public.market_offers(registration_id) ON DELETE RESTRICT,
  code text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{4,64}$'),
  UNIQUE (offer_id, code)
);

CREATE TABLE public.market_orders (
  reference text PRIMARY KEY CHECK (reference LIKE 'AN-MKT-%'),
  buyer_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  voucher_id bigint NOT NULL REFERENCES public.market_voucher_stock(id) ON DELETE RESTRICT,
  amount integer NOT NULL CHECK (amount BETWEEN 50 AND 100000),
  title text NOT NULL,
  network text NOT NULL,
  city text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','rejected')),
  checkout_url text,
  provider_id text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX market_stock_allocated ON public.market_orders(voucher_id) WHERE status <> 'rejected';
CREATE UNIQUE INDEX market_buyer_pending ON public.market_orders(buyer_id) WHERE status = 'pending';
ALTER TABLE public.market_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_voucher_stock ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.market_offers, public.market_voucher_stock, public.market_orders FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.market_offers, public.market_voucher_stock, public.market_orders TO service_role;
GRANT USAGE ON SEQUENCE public.market_voucher_stock_id_seq TO service_role;

CREATE FUNCTION public.save_market_offer(p_owner uuid, p_offer uuid, p_title text, p_price integer, p_enabled boolean, p_codes text[])
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.operator_registrations WHERE id = p_offer AND user_id = p_owner AND country = 'NG'
    AND (NOT p_enabled OR (verified_at IS NOT NULL AND paid_until > now())) FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_enabled THEN UPDATE public.operator_registrations SET opted_in = true WHERE id = p_offer; END IF;
  INSERT INTO public.market_offers(registration_id,title,price,enabled) VALUES (p_offer,p_title,p_price,p_enabled)
    ON CONFLICT (registration_id) DO UPDATE SET title = excluded.title, price = excluded.price, enabled = excluded.enabled;
  INSERT INTO public.market_voucher_stock(offer_id,code) SELECT p_offer, code FROM unnest(p_codes) AS code
    ON CONFLICT (offer_id,code) DO NOTHING;
  RETURN true;
END;
$$;

CREATE FUNCTION public.list_market_offers(p_country text, p_city text, p_offer uuid DEFAULT NULL)
RETURNS TABLE(id uuid, title text, price integer, network text, city text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT f.registration_id, f.title, f.price, o.details->>'businessName', o.details->>'city'
  FROM public.market_offers f JOIN public.operator_registrations o ON o.id = f.registration_id
       JOIN public.routers r ON r.id = o.router_id
  WHERE f.enabled AND o.opted_in AND o.country = 'NG' AND o.country = p_country AND o.verified_at IS NOT NULL
    AND o.paid_until > now() AND r.is_active
    AND (p_city = '' OR lower(o.details->>'city') = lower(p_city))
    AND (p_offer IS NULL OR f.registration_id = p_offer)
    AND EXISTS (SELECT 1 FROM public.market_voucher_stock v WHERE v.offer_id = f.registration_id
      AND NOT EXISTS (SELECT 1 FROM public.market_orders x WHERE x.voucher_id = v.id AND x.status <> 'rejected'))
  ORDER BY f.registration_id LIMIT 100;
$$;

CREATE FUNCTION public.reserve_market_voucher(p_buyer uuid, p_offer uuid, p_reference text, p_expected_price integer)
RETURNS integer LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE offer public.market_offers%ROWTYPE;
  operator public.operator_registrations%ROWTYPE;
  voucher bigint;
BEGIN
  SELECT * INTO operator FROM public.operator_registrations WHERE id = p_offer AND country = 'NG'
    AND opted_in AND verified_at IS NOT NULL AND paid_until > now() FOR UPDATE;
  IF NOT FOUND OR operator.user_id = p_buyer THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.routers WHERE id = operator.router_id AND is_active;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO offer FROM public.market_offers WHERE registration_id = p_offer AND enabled AND price = p_expected_price FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT v.id INTO voucher FROM public.market_voucher_stock v WHERE v.offer_id = p_offer
    AND NOT EXISTS (SELECT 1 FROM public.market_orders x WHERE x.voucher_id = v.id AND x.status <> 'rejected')
  ORDER BY v.id LIMIT 1 FOR UPDATE OF v SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public.market_orders(reference,buyer_id,voucher_id,amount,title,network,city)
    VALUES (p_reference,p_buyer,voucher,offer.price,offer.title,operator.details->>'businessName',operator.details->>'city');
  RETURN offer.price;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.save_market_offer(uuid,uuid,text,integer,boolean,text[]), public.list_market_offers(text,text,uuid), public.reserve_market_voucher(uuid,uuid,text,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_market_offer(uuid,uuid,text,integer,boolean,text[]), public.list_market_offers(text,text,uuid), public.reserve_market_voucher(uuid,uuid,text,integer) TO service_role;
