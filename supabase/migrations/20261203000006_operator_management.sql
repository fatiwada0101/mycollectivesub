ALTER TABLE public.operator_registrations ADD COLUMN voucher_tools_at timestamptz, ADD COLUMN portal_config jsonb;
ALTER TABLE public.operator_voucher_batches ADD COLUMN time_mode text NOT NULL DEFAULT 'connected' CHECK (time_mode IN ('connected','elapsed')),
  ADD COLUMN issued_by uuid REFERENCES auth.users(id) ON DELETE SET NULL, ADD COLUMN issued_by_label text;

CREATE TABLE public.operator_router_staff (
  registration_id uuid REFERENCES public.operator_registrations(id) ON DELETE CASCADE,
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  role text NOT NULL CHECK (role IN ('seller','viewer')),
  PRIMARY KEY (registration_id,user_id)
);
CREATE INDEX operator_router_staff_user ON public.operator_router_staff(user_id);

CREATE TABLE public.operator_voucher_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id uuid NOT NULL REFERENCES public.operator_registrations(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 60),
  duration_seconds integer NOT NULL CHECK (duration_seconds BETWEEN 300 AND 2592000),
  data_bytes bigint NOT NULL CHECK (data_bytes BETWEEN 0 AND 1000000000000),
  time_mode text NOT NULL CHECK (time_mode IN ('connected','elapsed')),
  UNIQUE (registration_id,title)
);

CREATE TABLE public.operator_voucher_tickets (
  registration_id uuid REFERENCES public.operator_registrations(id) ON DELETE CASCADE,
  batch_id uuid NOT NULL REFERENCES public.operator_voucher_batches(id) ON DELETE CASCADE,
  code text CHECK (code ~ '^AN[A-F0-9]{12}$'),
  first_used_at timestamptz,
  connected_seconds integer NOT NULL DEFAULT 0 CHECK (connected_seconds >= 0),
  bytes_used bigint NOT NULL DEFAULT 0 CHECK (bytes_used >= 0),
  usage_status text NOT NULL DEFAULT 'unseen' CHECK (usage_status IN ('unseen','unused','active','used','expired','revoked','deleted','missing')),
  observed_at timestamptz,
  requested_action text CHECK (requested_action IN ('revoke','delete')),
  PRIMARY KEY (registration_id,code)
);
CREATE INDEX operator_ticket_batch ON public.operator_voucher_tickets(batch_id);
CREATE INDEX operator_ticket_scan ON public.operator_voucher_tickets(registration_id, observed_at NULLS FIRST, code)
  WHERE usage_status NOT IN ('deleted','revoked','expired');

ALTER TABLE public.operator_router_staff ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operator_voucher_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operator_voucher_tickets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.operator_router_staff, public.operator_voucher_plans, public.operator_voucher_tickets FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.operator_router_staff, public.operator_voucher_plans TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.operator_voucher_tickets TO service_role;

INSERT INTO public.operator_voucher_tickets(registration_id,batch_id,code)
  SELECT b.registration_id,b.id,c.code FROM public.operator_voucher_batches b CROSS JOIN LATERAL unnest(b.codes) c(code)
  WHERE c.code ~ '^AN[A-F0-9]{12}$' ON CONFLICT DO NOTHING;

CREATE FUNCTION public.operator_router_role(p_user uuid,p_registration uuid)
RETURNS text LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN o.user_id=p_user THEN 'owner' ELSE s.role END FROM public.operator_registrations o
    LEFT JOIN public.operator_router_staff s ON s.registration_id=o.id AND s.user_id=p_user WHERE o.id=p_registration;
$$;

CREATE FUNCTION public.set_operator_router_staff(p_owner uuid,p_registration uuid,p_email text,p_role text)
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE member uuid;
BEGIN
  PERFORM 1 FROM public.operator_registrations WHERE id=p_registration AND user_id=p_owner FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_role IS NULL THEN
    DELETE FROM public.operator_router_staff WHERE registration_id=p_registration AND email=lower(p_email);
    RETURN FOUND;
  END IF;
  SELECT id INTO member FROM auth.users WHERE lower(email)=lower(p_email) AND email_confirmed_at IS NOT NULL AND id<>p_owner;
  IF member IS NULL THEN RETURN false; END IF;
  INSERT INTO public.operator_router_staff(registration_id,user_id,email,role) VALUES (p_registration,member,lower(p_email),p_role)
    ON CONFLICT (registration_id,user_id) DO UPDATE SET role=excluded.role,email=excluded.email;
  RETURN true;
END;
$$;

CREATE FUNCTION public.queue_operator_vouchers_v2(p_user uuid,p_registration uuid,p_id uuid,p_title text,p_duration integer,
  p_bytes bigint,p_codes text[],p_mode text)
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE advanced boolean;
BEGIN
  SELECT voucher_tools_at IS NOT NULL INTO advanced FROM public.operator_registrations
    WHERE id=p_registration AND router_id IS NOT NULL AND paid_until>now() AND voucher_sync_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND OR COALESCE(public.operator_router_role(p_user,p_registration),'') NOT IN ('owner','seller') THEN RETURN false; END IF;
  IF p_codes IS NOT NULL AND EXISTS (SELECT 1 FROM public.operator_voucher_batches WHERE id=p_id AND registration_id=p_registration) THEN RETURN true; END IF;
  IF (SELECT count(*) FROM public.operator_voucher_batches WHERE registration_id=p_registration AND status='queued')>=10 THEN RETURN false; END IF;
  IF p_codes IS NULL THEN
    UPDATE public.operator_voucher_batches SET status='queued',failure=NULL,synced_at=NULL
      WHERE id=p_id AND registration_id=p_registration AND status='failed' AND (time_mode='connected' OR advanced);
    RETURN FOUND;
  END IF;
  IF p_mode='elapsed' AND NOT advanced THEN RETURN false; END IF;
  INSERT INTO public.operator_voucher_batches(id,registration_id,title,duration_seconds,data_bytes,codes,time_mode,issued_by,issued_by_label)
    VALUES (p_id,p_registration,p_title,p_duration,p_bytes,p_codes,p_mode,p_user,(SELECT email FROM auth.users WHERE id=p_user));
  INSERT INTO public.operator_voucher_tickets(registration_id,batch_id,code)
    SELECT p_registration,p_id,unnest(p_codes);
  RETURN true;
END;
$$;

CREATE FUNCTION public.queue_operator_voucher_actions(p_owner uuid,p_registration uuid,p_codes text[],p_action text)
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.operator_registrations WHERE id=p_registration AND user_id=p_owner AND voucher_tools_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND OR p_action NOT IN ('revoke','delete') OR cardinality(p_codes) NOT BETWEEN 1 AND 25 THEN RETURN false; END IF;
  IF (SELECT count(*) FROM public.operator_voucher_tickets t JOIN public.operator_voucher_batches b ON b.id=t.batch_id
    WHERE t.registration_id=p_registration AND t.code=ANY(p_codes) AND b.status='ready' AND t.usage_status<>'deleted') <> cardinality(p_codes)
    OR EXISTS (SELECT 1 FROM public.market_voucher_stock s JOIN public.market_orders o ON o.voucher_id=s.id
      WHERE s.offer_id=p_registration AND s.code=ANY(p_codes) AND o.status IN ('pending','paid')) THEN RETURN false; END IF;
  UPDATE public.market_voucher_stock SET retired_at=now() WHERE offer_id=p_registration AND code=ANY(p_codes) AND retired_at IS NULL;
  UPDATE public.operator_voucher_tickets SET requested_action=p_action WHERE registration_id=p_registration AND code=ANY(p_codes);
  RETURN true;
END;
$$;

CREATE FUNCTION public.operator_sales_report(p_user uuid,p_registration uuid,p_start date,p_end date)
RETURNS TABLE(day date,plan text,staff text,orders bigint,gross bigint) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT (o.created_at AT TIME ZONE 'Africa/Lagos')::date,o.title,coalesce(b.issued_by_label,'Unassigned'),count(*),sum(o.amount)::bigint
  FROM public.market_orders o JOIN public.market_voucher_stock v ON v.id=o.voucher_id
  LEFT JOIN public.operator_voucher_tickets t ON t.registration_id=v.offer_id AND t.code=v.code
  LEFT JOIN public.operator_voucher_batches b ON b.id=t.batch_id
  WHERE public.operator_router_role(p_user,p_registration) IN ('owner','seller','viewer') AND v.offer_id=p_registration AND o.status='paid'
    AND o.created_at >= (p_start::timestamp AT TIME ZONE 'Africa/Lagos')
    AND o.created_at < ((p_end+1)::timestamp AT TIME ZONE 'Africa/Lagos')
  GROUP BY 1,2,3 ORDER BY 1 DESC,2,3 LIMIT 2000;
$$;

REVOKE EXECUTE ON FUNCTION public.operator_router_role(uuid,uuid), public.set_operator_router_staff(uuid,uuid,text,text),
  public.queue_operator_vouchers_v2(uuid,uuid,uuid,text,integer,bigint,text[],text), public.queue_operator_voucher_actions(uuid,uuid,text[],text),
  public.operator_sales_report(uuid,uuid,date,date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.operator_router_role(uuid,uuid), public.set_operator_router_staff(uuid,uuid,text,text),
  public.queue_operator_vouchers_v2(uuid,uuid,uuid,text,integer,bigint,text[],text), public.queue_operator_voucher_actions(uuid,uuid,text[],text),
  public.operator_sales_report(uuid,uuid,date,date) TO service_role;
CREATE OR REPLACE FUNCTION public.prepare_operator_connection(p_owner uuid, p_registration uuid, p_hash text)
RETURNS boolean LANGUAGE sql SET search_path = '' AS $$
  WITH prepared AS (
    UPDATE public.operator_registrations o SET connection_key_hash = p_hash, voucher_sync_at = NULL, voucher_tools_at = NULL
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

CREATE FUNCTION public.sync_operator_vouchers_v2(p_hash text,p_batch uuid,p_result text,p_observations jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE owner_id uuid;
  paid_until timestamptz;
  next_batch jsonb;
  watch_list jsonb;
  item record;
BEGIN
  SELECT o.id,o.paid_until INTO owner_id,paid_until FROM public.operator_registrations o JOIN public.routers r
    ON r.id=o.router_id AND r.owner_id=o.user_id AND r.is_active AND r.onboarding_status='operator_polling'
    WHERE o.connection_key_hash=p_hash FOR UPDATE OF o;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.operator_registrations SET voucher_sync_at=now(),voucher_tools_at=COALESCE(voucher_tools_at,now()) WHERE id=owner_id;
  IF p_batch IS NOT NULL AND p_result IN ('ready','hotspot_required','voucher_failed') THEN
    UPDATE public.operator_voucher_batches SET status=CASE WHEN p_result='ready' THEN 'ready' ELSE 'failed' END,
      failure=NULLIF(p_result,'ready'),synced_at=now() WHERE id=p_batch AND registration_id=owner_id AND status='queued';
  END IF;
  FOR item IN SELECT * FROM jsonb_to_recordset(COALESCE(p_observations,'[]'::jsonb))
    AS x(code text,state text,first_seen bigint,seconds integer,bytes bigint)
  LOOP
    UPDATE public.operator_voucher_tickets t SET usage_status=item.state, observed_at=now(),
      first_used_at=COALESCE(t.first_used_at,CASE WHEN item.first_seen BETWEEN 1577836800 AND extract(epoch FROM now()+interval '5 minutes')
        THEN to_timestamp(item.first_seen) WHEN item.state IN ('active','used') THEN now() END),
      connected_seconds=greatest(t.connected_seconds,item.seconds), bytes_used=greatest(t.bytes_used,item.bytes),
      requested_action=CASE WHEN (t.requested_action='revoke' AND item.state IN ('revoked','deleted','missing'))
        OR (t.requested_action='delete' AND item.state IN ('deleted','missing')) THEN NULL ELSE t.requested_action END
    WHERE t.registration_id=owner_id AND t.code=item.code AND t.usage_status<>'deleted'
      AND (t.usage_status<>'revoked' OR item.state='deleted' OR (item.state='missing' AND t.requested_action='delete'))
      AND (t.usage_status<>'expired' OR item.state IN ('revoked','deleted'))
      AND EXISTS (SELECT 1 FROM public.operator_voucher_batches b WHERE b.id=t.batch_id AND b.status='ready');
    IF FOUND AND item.state IN ('active','used','expired','missing','revoked','deleted') THEN
      UPDATE public.market_voucher_stock SET retired_at=now() WHERE offer_id=owner_id AND code=item.code AND retired_at IS NULL;
    END IF;
  END LOOP;
  IF p_batch IS NOT NULL OR jsonb_array_length(COALESCE(p_observations,'[]'::jsonb))>0 THEN RETURN '{}'::jsonb; END IF;
  IF paid_until>now() THEN
    SELECT jsonb_build_object('id',id,'codes',codes,'seconds',duration_seconds,'bytes',data_bytes,'mode',time_mode)
      INTO next_batch FROM public.operator_voucher_batches WHERE registration_id=owner_id AND status='queued' ORDER BY created_at,id LIMIT 1;
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('code',code,'batch',batch_id,'action',requested_action,'seconds',duration_seconds,'cap',data_bytes)
    ORDER BY urgent DESC,seen NULLS FIRST,code),'[]'::jsonb) INTO watch_list FROM (
    SELECT t.code,t.batch_id,t.requested_action,t.requested_action IS NOT NULL AS urgent,t.observed_at AS seen,
      b.duration_seconds,b.data_bytes
    FROM public.operator_voucher_tickets t JOIN public.operator_voucher_batches b ON b.id=t.batch_id
    WHERE t.registration_id=owner_id AND b.status='ready' AND (t.requested_action IS NOT NULL OR t.usage_status NOT IN ('expired','revoked','deleted'))
    ORDER BY urgent DESC,seen NULLS FIRST,t.code LIMIT 25
  ) selection;
  RETURN jsonb_build_object('batch',next_batch,'tickets',watch_list);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.sync_operator_vouchers_v2(text,uuid,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_operator_vouchers_v2(text,uuid,text,jsonb) TO service_role;
