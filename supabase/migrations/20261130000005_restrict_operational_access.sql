-- The application serves private configuration, inventory and router operations through server routes.
REVOKE ALL ON TABLE public.app_settings, public.change_history, public.pending_router_tasks,
  public.fallback_vouchers, public.routers FROM PUBLIC, anon, authenticated;

-- Preserve the public active-router listing without exposing connection credentials or tokens.
GRANT SELECT (id, location_id, name, model, ros_version, status, is_active, last_seen_at)
  ON public.routers TO anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.app_settings, public.change_history,
  public.pending_router_tasks, public.fallback_vouchers, public.routers TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.voucher_transfers, public.referral_rewards,
  public.reseller_commissions, public.support_tickets, public.push_subscriptions, public.tenants,
  public.guest_wallets TO service_role;
GRANT SELECT ON TABLE public.voucher_transfers, public.referral_rewards TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.support_tickets, public.push_subscriptions TO authenticated;
GRANT SELECT ON TABLE public.tenants TO anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.adjust_wallet_balance(uuid,numeric,text),
  public.transfer_wallet_balance(uuid,uuid,numeric), public.claim_fallback_voucher(text,text,uuid),
  public.get_admin_stats(), public.check_router_health() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.adjust_wallet_balance(uuid,numeric,text),
  public.transfer_wallet_balance(uuid,uuid,numeric), public.claim_fallback_voucher(text,text,uuid),
  public.get_admin_stats(), public.check_router_health() TO service_role;
ALTER FUNCTION public.transfer_wallet_balance(uuid,uuid,numeric) SET search_path = pg_catalog, pg_temp;
