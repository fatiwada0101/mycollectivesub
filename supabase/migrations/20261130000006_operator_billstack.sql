ALTER TABLE public.operator_payments DROP CONSTRAINT operator_payments_method_check, DROP CONSTRAINT operator_payments_check;
ALTER TABLE public.operator_payments
  ADD CONSTRAINT operator_payments_method_check CHECK (method IN ('flutterwave','billstack','mynita','amanata')),
  ADD CONSTRAINT operator_payments_check CHECK (
    (method IN ('flutterwave','billstack') AND currency = 'NGN' AND transfer_reference IS NULL) OR
    (method IN ('mynita','amanata') AND currency = 'XOF' AND transfer_reference IS NOT NULL)
  );

CREATE OR REPLACE FUNCTION public.guard_operator_payment_insert()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE registration public.operator_registrations%ROWTYPE;
BEGIN
  SELECT * INTO registration FROM public.operator_registrations WHERE id = NEW.registration_id FOR UPDATE;
  IF NOT FOUND OR registration.verified_at IS NULL OR registration.paid_until > now() + interval '7 days'
    OR (registration.country = 'NG') <> (NEW.method IN ('flutterwave','billstack')) THEN
    RAISE EXCEPTION 'Payment is unavailable for this registration' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

-- Use the same virtual account registry for both payment purposes, keeping bank identities globally unique.
ALTER TABLE public.market_billstack_accounts DROP CONSTRAINT market_billstack_accounts_pkey;
ALTER TABLE public.market_billstack_accounts ALTER COLUMN order_reference DROP NOT NULL,
  ADD CONSTRAINT market_billstack_accounts_pkey PRIMARY KEY (account_reference),
  ADD CONSTRAINT billstack_one_market_order UNIQUE (order_reference),
  ADD COLUMN operator_payment_id uuid UNIQUE REFERENCES public.operator_payments(id),
  ADD CONSTRAINT billstack_account_purpose CHECK (num_nonnulls(order_reference, operator_payment_id) = 1);

CREATE TABLE public.operator_billstack_transfers (
  session_id text PRIMARY KEY,
  payment_id uuid NOT NULL REFERENCES public.operator_payments(id),
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  disposition text NOT NULL CHECK (disposition IN ('applied','amount_mismatch','extra_payment')),
  recorded_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.operator_billstack_transfers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.operator_billstack_transfers FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.operator_billstack_transfers TO service_role;
CREATE INDEX operator_billstack_transfers_payment ON public.operator_billstack_transfers(payment_id);

CREATE FUNCTION public.apply_billstack_operator_transfer(p_account text, p_number text, p_session text, p_amount_kobo bigint)
RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE payment public.operator_payments%ROWTYPE;
  outcome text;
BEGIN
  SELECT p.* INTO payment FROM public.market_billstack_accounts a JOIN public.operator_payments p ON p.id = a.operator_payment_id
    WHERE a.account_reference = p_account AND a.account_number = p_number AND p.method = 'billstack' AND p.currency = 'NGN';
  IF NOT FOUND THEN RETURN 'unknown'; END IF;
  PERFORM 1 FROM public.operator_registrations WHERE id = payment.registration_id FOR UPDATE;
  SELECT * INTO payment FROM public.operator_payments WHERE id = payment.id FOR UPDATE;
  outcome := CASE WHEN payment.status <> 'pending' THEN 'extra_payment'
    WHEN payment.amount::bigint * 100 <> p_amount_kobo THEN 'amount_mismatch' ELSE 'applied' END;
  INSERT INTO public.operator_billstack_transfers(session_id, payment_id, amount_kobo, disposition)
    VALUES (p_session, payment.id, p_amount_kobo, outcome) ON CONFLICT (session_id) DO NOTHING;
  IF NOT FOUND THEN RETURN 'duplicate'; END IF;
  IF outcome = 'applied' AND public.settle_operator_payment(payment.id, 'billstack', 'billstack:' || p_session) IS NULL THEN
    RAISE EXCEPTION 'Could not settle the operator subscription';
  END IF;
  RETURN outcome;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.apply_billstack_operator_transfer(text,text,text,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_billstack_operator_transfer(text,text,text,bigint) TO service_role;
