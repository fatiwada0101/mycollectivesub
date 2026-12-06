ALTER TABLE public.operator_registrations ADD COLUMN voucher_sync_at timestamptz;

CREATE OR REPLACE FUNCTION public.prepare_operator_connection(p_owner uuid, p_registration uuid, p_hash text)
RETURNS boolean LANGUAGE sql SET search_path = '' AS $$
  WITH prepared AS (
    UPDATE public.operator_registrations o SET connection_key_hash = p_hash, voucher_sync_at = NULL
    WHERE o.id = p_registration AND o.user_id = p_owner AND p_hash ~ '^[a-f0-9]{64}$'
      AND (o.router_id IS NULL OR (o.connection_key_hash IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.routers r WHERE r.id = o.router_id AND r.owner_id = p_owner
          AND r.is_active AND r.onboarding_status = 'operator_polling'
      )))
    RETURNING o.id
  ) SELECT EXISTS (SELECT 1 FROM prepared);
$$;

CREATE TABLE public.operator_voucher_batches (
  id uuid PRIMARY KEY,
  registration_id uuid NOT NULL REFERENCES public.operator_registrations(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 60),
  duration_seconds integer NOT NULL CHECK (duration_seconds BETWEEN 300 AND 2592000),
  data_bytes bigint NOT NULL CHECK (data_bytes BETWEEN 0 AND 1000000000000),
  codes text[] NOT NULL CHECK (cardinality(codes) BETWEEN 1 AND 25),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','ready','failed')),
  failure text CHECK (failure IN ('hotspot_required','voucher_failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  synced_at timestamptz
);
CREATE INDEX operator_voucher_batch_queue ON public.operator_voucher_batches(registration_id, status, created_at);
ALTER TABLE public.operator_voucher_batches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.operator_voucher_batches FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.operator_voucher_batches TO service_role;

CREATE FUNCTION public.queue_operator_vouchers(p_owner uuid, p_registration uuid, p_id uuid, p_title text, p_duration integer, p_bytes bigint, p_codes text[])
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.operator_registrations WHERE id = p_registration AND user_id = p_owner
    AND router_id IS NOT NULL AND paid_until > now() AND voucher_sync_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_codes IS NOT NULL AND EXISTS (SELECT 1 FROM public.operator_voucher_batches WHERE registration_id = p_registration AND id = p_id) THEN RETURN true; END IF;
  IF (SELECT count(*) FROM public.operator_voucher_batches WHERE registration_id = p_registration AND status = 'queued') >= 10 THEN RETURN false; END IF;
  IF p_codes IS NULL THEN
    UPDATE public.operator_voucher_batches SET status = 'queued', failure = NULL, synced_at = NULL
      WHERE registration_id = p_registration AND id = p_id AND status = 'failed';
    RETURN FOUND;
  END IF;
  INSERT INTO public.operator_voucher_batches(id, registration_id, title, duration_seconds, data_bytes, codes)
    VALUES (p_id, p_registration, p_title, p_duration, p_bytes, p_codes);
  RETURN true;
END;
$$;

CREATE FUNCTION public.sync_operator_vouchers(p_hash text, p_batch uuid, p_result text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE owner_registration public.operator_registrations%ROWTYPE;
  next_batch jsonb;
BEGIN
  SELECT o.* INTO owner_registration FROM public.operator_registrations o
    JOIN public.routers r ON r.id = o.router_id AND r.owner_id = o.user_id AND r.is_active
    WHERE o.connection_key_hash = p_hash AND r.onboarding_status = 'operator_polling' FOR UPDATE OF o;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.operator_registrations SET voucher_sync_at = now() WHERE id = owner_registration.id;
  IF p_batch IS NOT NULL THEN
    UPDATE public.operator_voucher_batches SET status = CASE WHEN p_result = 'ready' THEN 'ready' ELSE 'failed' END,
      failure = NULLIF(p_result, 'ready'), synced_at = now()
      WHERE id = p_batch AND registration_id = owner_registration.id AND status = 'queued';
    RETURN '{}'::jsonb;
  END IF;
  IF owner_registration.paid_until > now() THEN
    SELECT jsonb_build_object('id', id, 'codes', codes, 'seconds', duration_seconds, 'bytes', data_bytes)
      INTO next_batch FROM public.operator_voucher_batches WHERE registration_id = owner_registration.id AND status = 'queued'
      ORDER BY created_at, id LIMIT 1;
  END IF;
  RETURN COALESCE(next_batch, '{}'::jsonb);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.queue_operator_vouchers(uuid,uuid,uuid,text,integer,bigint,text[]), public.sync_operator_vouchers(text,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.queue_operator_vouchers(uuid,uuid,uuid,text,integer,bigint,text[]), public.sync_operator_vouchers(text,uuid,text) TO service_role;
