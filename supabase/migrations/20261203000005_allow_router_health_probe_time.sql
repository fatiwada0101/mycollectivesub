CREATE OR REPLACE FUNCTION public.check_router_health()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE scheduler_token text;
BEGIN
  UPDATE public.routers SET status = 'offline', updated_at = now()
    WHERE connection_mode = 'polling' AND is_active AND status <> 'offline'
      AND (last_seen_at IS NULL OR last_seen_at < now() - interval '5 minutes');

  IF to_regclass('vault.decrypted_secrets') IS NULL
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_extension WHERE extname = 'pg_net') THEN RETURN; END IF;
  SELECT decrypted_secret INTO scheduler_token FROM vault.decrypted_secrets
    WHERE name = 'african_network_router_health_token';
  IF NULLIF(scheduler_token, '') IS NULL THEN RETURN; END IF;
  PERFORM net.http_get(
    url := 'https://www.africannetwork.com.ng/api/cron/router-health',
    headers := jsonb_build_object('Authorization', 'Bearer ' || scheduler_token),
    timeout_milliseconds := 45000
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.check_router_health() FROM PUBLIC, anon, authenticated, service_role;
