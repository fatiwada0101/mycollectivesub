ALTER TABLE public.operator_voucher_tickets
  ADD COLUMN sold_at timestamptz,
  ADD COLUMN sale_amount bigint CHECK (sale_amount BETWEEN 0 AND 1000000000),
  ADD COLUMN sold_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN sold_by_label text,
  ADD COLUMN sale_method text CHECK (sale_method IN ('cash','transfer','other')),
  ADD COLUMN sale_reference text,
  ADD CONSTRAINT operator_ticket_sale_details CHECK (
    (sold_at IS NULL AND sale_amount IS NULL AND sale_method IS NULL AND sold_by_label IS NULL AND sale_reference IS NULL)
    OR (sold_at IS NOT NULL AND sale_amount IS NOT NULL AND sale_method IS NOT NULL AND sold_by_label IS NOT NULL)
  );
CREATE INDEX operator_ticket_sales ON public.operator_voucher_tickets(registration_id,sold_at)
  WHERE sold_at IS NOT NULL;

CREATE FUNCTION public.record_operator_voucher_sale(p_user uuid,p_registration uuid,p_codes text[],p_amount bigint,p_method text,p_reference text)
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE eligible_count integer;
  label text;
BEGIN
  PERFORM 1 FROM public.operator_registrations WHERE id=p_registration AND voucher_tools_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND OR COALESCE(public.operator_router_role(p_user,p_registration),'') NOT IN ('owner','seller')
    OR p_codes IS NULL OR p_amount IS NULL OR p_method IS NULL
    OR cardinality(p_codes) NOT BETWEEN 1 AND 25 OR p_amount NOT BETWEEN 0 AND 1000000000
    OR p_method NOT IN ('cash','transfer','other') OR (p_reference IS NOT NULL AND char_length(p_reference)>80)
    OR cardinality(p_codes)<>(SELECT count(DISTINCT code) FROM unnest(p_codes) AS selected(code)) THEN RETURN false; END IF;

  PERFORM 1 FROM public.market_voucher_stock WHERE offer_id=p_registration AND code=ANY(p_codes) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.operator_voucher_tickets WHERE registration_id=p_registration AND code=ANY(p_codes) ORDER BY code FOR UPDATE;
  SELECT count(*) INTO eligible_count FROM public.operator_voucher_tickets t JOIN public.operator_voucher_batches b ON b.id=t.batch_id
    WHERE t.registration_id=p_registration AND t.code=ANY(p_codes) AND b.status='ready' AND t.sold_at IS NULL
      AND t.requested_action IS NULL AND t.usage_status='unused' AND t.first_used_at IS NULL
      AND t.observed_at>now()-interval '5 minutes';
  IF eligible_count<>cardinality(p_codes) OR EXISTS (
    SELECT 1 FROM public.market_voucher_stock s JOIN public.market_orders o ON o.voucher_id=s.id
      WHERE s.offer_id=p_registration AND s.code=ANY(p_codes) AND o.status IN ('pending','paid')
  ) THEN RETURN false; END IF;

  SELECT COALESCE(email,'Staff') INTO label FROM auth.users WHERE id=p_user;
  UPDATE public.market_voucher_stock SET retired_at=now() WHERE offer_id=p_registration AND code=ANY(p_codes) AND retired_at IS NULL;
  UPDATE public.operator_voucher_tickets SET sold_at=now(),sale_amount=p_amount,sold_by=p_user,
    sold_by_label=COALESCE(label,'Staff'),sale_method=p_method,sale_reference=NULLIF(btrim(p_reference),'')
    WHERE registration_id=p_registration AND code=ANY(p_codes);
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.queue_operator_voucher_actions(p_owner uuid,p_registration uuid,p_codes text[],p_action text)
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.operator_registrations WHERE id=p_registration AND user_id=p_owner AND voucher_tools_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND OR p_action NOT IN ('revoke','delete') OR p_codes IS NULL OR cardinality(p_codes) NOT BETWEEN 1 AND 25
    OR cardinality(p_codes)<>(SELECT count(DISTINCT code) FROM unnest(p_codes) AS selected(code)) THEN RETURN false; END IF;
  IF (SELECT count(*) FROM public.operator_voucher_tickets t JOIN public.operator_voucher_batches b ON b.id=t.batch_id
    WHERE t.registration_id=p_registration AND t.code=ANY(p_codes) AND b.status='ready' AND t.usage_status<>'deleted'
      AND t.sold_at IS NULL) <> cardinality(p_codes)
    OR EXISTS (SELECT 1 FROM public.market_voucher_stock s JOIN public.market_orders o ON o.voucher_id=s.id
      WHERE s.offer_id=p_registration AND s.code=ANY(p_codes) AND o.status IN ('pending','paid')) THEN RETURN false; END IF;
  UPDATE public.market_voucher_stock SET retired_at=now() WHERE offer_id=p_registration AND code=ANY(p_codes) AND retired_at IS NULL;
  UPDATE public.operator_voucher_tickets SET requested_action=p_action WHERE registration_id=p_registration AND code=ANY(p_codes);
  RETURN true;
END;
$$;

DROP FUNCTION public.operator_sales_report(uuid,uuid,date,date);
CREATE FUNCTION public.operator_sales_report(p_user uuid,p_registration uuid,p_start date,p_end date)
RETURNS TABLE(day date,plan text,staff text,channel text,orders bigint,gross bigint) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT s.day,s.plan,s.staff,s.channel,s.orders,s.gross FROM (
    SELECT (o.created_at AT TIME ZONE 'Africa/Lagos')::date AS day,o.title AS plan,
      COALESCE(b.issued_by_label,'Unassigned') AS staff,'public_market'::text AS channel,
      count(*)::bigint AS orders,sum(o.amount)::bigint AS gross
    FROM public.market_orders o JOIN public.market_voucher_stock v ON v.id=o.voucher_id
    LEFT JOIN public.operator_voucher_tickets t ON t.registration_id=v.offer_id AND t.code=v.code
    LEFT JOIN public.operator_voucher_batches b ON b.id=t.batch_id
    WHERE v.offer_id=p_registration AND o.status='paid'
      AND o.created_at >= (p_start::timestamp AT TIME ZONE 'Africa/Lagos')
      AND o.created_at < ((p_end+1)::timestamp AT TIME ZONE 'Africa/Lagos')
    GROUP BY 1,2,3
    UNION ALL
    SELECT (t.sold_at AT TIME ZONE 'Africa/Lagos')::date AS day,b.title AS plan,
      COALESCE(t.sold_by_label,'Unassigned') AS staff,'offline'::text AS channel,
      count(*)::bigint AS orders,sum(t.sale_amount)::bigint AS gross
    FROM public.operator_voucher_tickets t JOIN public.operator_voucher_batches b ON b.id=t.batch_id
    WHERE t.registration_id=p_registration AND t.sold_at IS NOT NULL
      AND t.sold_at >= (p_start::timestamp AT TIME ZONE 'Africa/Lagos')
      AND t.sold_at < ((p_end+1)::timestamp AT TIME ZONE 'Africa/Lagos')
    GROUP BY 1,2,3
  ) s
  WHERE public.operator_router_role(p_user,p_registration) IN ('owner','seller','viewer')
  ORDER BY s.day DESC,s.plan,s.staff,s.channel;
$$;

REVOKE EXECUTE ON FUNCTION public.operator_sales_report(uuid,uuid,date,date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.operator_sales_report(uuid,uuid,date,date) TO service_role;
REVOKE EXECUTE ON FUNCTION public.record_operator_voucher_sale(uuid,uuid,text[],bigint,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_operator_voucher_sale(uuid,uuid,text[],bigint,text,text) TO service_role;
