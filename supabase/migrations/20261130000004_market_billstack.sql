ALTER TABLE public.market_orders DROP CONSTRAINT market_orders_method_check, DROP CONSTRAINT market_order_region;
ALTER TABLE public.market_orders
  ADD CONSTRAINT market_orders_method_check CHECK (method IN ('flutterwave','amanata','billstack')),
  ADD CONSTRAINT market_order_region CHECK (
    (method = 'flutterwave' AND currency = 'NGN' AND transfer_reference IS NULL) OR
    (method = 'amanata' AND currency = 'XOF' AND checkout_url IS NULL) OR
    (method = 'billstack' AND currency = 'NGN' AND checkout_url IS NULL AND transfer_reference IS NULL)
  );

CREATE TABLE public.market_billstack_accounts (
  order_reference text PRIMARY KEY REFERENCES public.market_orders(reference),
  account_reference text NOT NULL UNIQUE,
  account_number text NOT NULL UNIQUE CHECK (account_number ~ '^[0-9]{10}$'),
  account_name text NOT NULL,
  bank_name text NOT NULL
);

CREATE TABLE public.market_billstack_transfers (
  session_id text PRIMARY KEY,
  order_reference text NOT NULL REFERENCES public.market_orders(reference),
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  disposition text NOT NULL CHECK (disposition IN ('applied', 'amount_mismatch', 'extra_payment')),
  recorded_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.market_billstack_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_billstack_transfers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.market_billstack_accounts, public.market_billstack_transfers FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.market_billstack_accounts TO service_role;
GRANT SELECT, INSERT ON public.market_billstack_transfers TO service_role;

CREATE FUNCTION public.reserve_billstack_market_voucher(p_guest text, p_offer uuid, p_reference text, p_expected_price integer)
RETURNS integer LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE price integer;
BEGIN
  price := public.reserve_guest_market_voucher(p_guest, p_offer, p_reference, p_expected_price, 'NG');
  IF price IS NOT NULL THEN
    UPDATE public.market_orders SET method = 'billstack' WHERE reference = p_reference;
  END IF;
  RETURN price;
END;
$$;

CREATE FUNCTION public.apply_billstack_market_transfer(p_account text, p_number text, p_session text, p_amount_kobo bigint)
RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE market_order public.market_orders%ROWTYPE;
  result text;
BEGIN
  SELECT o.* INTO market_order FROM public.market_orders o JOIN public.market_billstack_accounts a
    ON a.order_reference = o.reference
    WHERE a.account_reference = p_account AND a.account_number = p_number AND o.method = 'billstack' AND o.currency = 'NGN'
    FOR UPDATE OF o;
  IF NOT FOUND THEN RETURN 'unknown'; END IF;

  result := CASE WHEN market_order.status <> 'pending' THEN 'extra_payment'
    WHEN market_order.amount::bigint * 100 <> p_amount_kobo THEN 'amount_mismatch' ELSE 'applied' END;
  INSERT INTO public.market_billstack_transfers(session_id,order_reference,amount_kobo,disposition)
    VALUES (p_session,market_order.reference,p_amount_kobo,result)
    ON CONFLICT (session_id) DO NOTHING;
  IF NOT FOUND THEN RETURN 'duplicate'; END IF;

  IF result = 'applied' THEN
    UPDATE public.market_orders SET status = 'paid', provider_id = 'billstack:' || p_session WHERE reference = market_order.reference;
  END IF;
  RETURN result;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.reserve_billstack_market_voucher(text,uuid,text,integer), public.apply_billstack_market_transfer(text,text,text,bigint)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_billstack_market_voucher(text,uuid,text,integer), public.apply_billstack_market_transfer(text,text,text,bigint)
  TO service_role;
