ALTER TABLE public.market_voucher_stock ADD COLUMN retired_at timestamptz;

CREATE FUNCTION public.update_market_offer_stock(p_owner uuid, p_offer uuid, p_title text, p_price integer,
  p_enabled boolean, p_codes text[], p_replace_stock boolean DEFAULT false)
RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE existing_title text;
BEGIN
  PERFORM 1 FROM public.operator_registrations WHERE id = p_offer AND user_id = p_owner
    AND (NOT p_enabled OR (verified_at IS NOT NULL AND paid_until > now())) FOR UPDATE;
  IF NOT FOUND THEN RETURN 'unavailable'; END IF;
  SELECT title INTO existing_title FROM public.market_offers WHERE registration_id = p_offer FOR UPDATE;
  IF FOUND AND lower(existing_title) <> lower(p_title) THEN
    IF NOT p_replace_stock AND EXISTS (
      SELECT 1 FROM public.market_voucher_stock v WHERE v.offer_id = p_offer AND v.retired_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM public.market_orders o WHERE o.voucher_id = v.id AND o.status = 'paid')
    ) THEN RETURN 'stock_conflict'; END IF;
    UPDATE public.market_voucher_stock SET retired_at = now() WHERE offer_id = p_offer AND retired_at IS NULL;
  END IF;
  IF p_enabled THEN UPDATE public.operator_registrations SET opted_in = true WHERE id = p_offer; END IF;
  INSERT INTO public.market_offers(registration_id,title,price,enabled) VALUES (p_offer,p_title,p_price,p_enabled)
    ON CONFLICT (registration_id) DO UPDATE SET title=excluded.title, price=excluded.price, enabled=excluded.enabled;
  INSERT INTO public.market_voucher_stock(offer_id,code) SELECT p_offer, code FROM unnest(p_codes) AS code
    ON CONFLICT (offer_id,code) DO NOTHING;
  RETURN 'saved';
END;
$$;

REVOKE EXECUTE ON FUNCTION public.update_market_offer_stock(uuid,uuid,text,integer,boolean,text[],boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_market_offer_stock(uuid,uuid,text,integer,boolean,text[],boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.save_market_offer(p_owner uuid, p_offer uuid, p_title text, p_price integer, p_enabled boolean, p_codes text[])
RETURNS boolean LANGUAGE sql SET search_path = '' AS $$
  SELECT public.update_market_offer_stock(p_owner,p_offer,p_title,p_price,p_enabled,p_codes,false) = 'saved';
$$;

CREATE OR REPLACE FUNCTION public.list_market_offers(p_country text, p_city text, p_offer uuid DEFAULT NULL)
RETURNS TABLE(id uuid, title text, price integer, network text, city text, country text, currency text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT f.registration_id, f.title, f.price, o.details->>'businessName', o.details->>'city', o.country,
    CASE WHEN o.country = 'NE' THEN 'XOF' ELSE 'NGN' END
  FROM public.market_offers f JOIN public.operator_registrations o ON o.id = f.registration_id
       JOIN public.routers r ON r.id = o.router_id
  WHERE f.enabled AND o.opted_in AND o.country = p_country AND o.verified_at IS NOT NULL AND o.paid_until > now() AND r.is_active
    AND (p_city = '' OR lower(o.details->>'city') = lower(p_city))
    AND (p_offer IS NULL OR f.registration_id = p_offer)
    AND EXISTS (SELECT 1 FROM public.market_voucher_stock v WHERE v.retired_at IS NULL AND v.offer_id = f.registration_id
      AND NOT EXISTS (SELECT 1 FROM public.market_orders x WHERE x.voucher_id = v.id AND x.status <> 'rejected'))
  ORDER BY f.registration_id LIMIT 100;
$$;

CREATE OR REPLACE FUNCTION public.reserve_guest_market_voucher(p_guest text, p_offer uuid, p_reference text, p_expected_price integer, p_country text)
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
  SELECT v.id INTO voucher FROM public.market_voucher_stock v WHERE v.retired_at IS NULL AND v.offer_id = p_offer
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

CREATE OR REPLACE FUNCTION public.reserve_market_voucher(p_buyer uuid, p_offer uuid, p_reference text, p_expected_price integer)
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
  SELECT v.id INTO voucher FROM public.market_voucher_stock v WHERE v.retired_at IS NULL AND v.offer_id = p_offer
    AND NOT EXISTS (SELECT 1 FROM public.market_orders x WHERE x.voucher_id = v.id AND x.status <> 'rejected')
  ORDER BY v.id LIMIT 1 FOR UPDATE OF v SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public.market_orders(reference,buyer_id,voucher_id,amount,title,network,city)
    VALUES (p_reference,p_buyer,voucher,offer.price,offer.title,operator.details->>'businessName',operator.details->>'city');
  RETURN offer.price;
END;
$$;
