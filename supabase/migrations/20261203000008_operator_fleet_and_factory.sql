-- ============================================================================
-- Migration: Individual Operator Fleet, Locations & Voucher Factory Support
-- Idempotent (safe to re-apply).
-- ============================================================================

ALTER TABLE public.routers
  ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE public.locations
  ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE public.vouchers
  ADD COLUMN IF NOT EXISTS issued_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_routers_owner ON public.routers(owner_id);
CREATE INDEX IF NOT EXISTS idx_locations_owner ON public.locations(owner_id);
CREATE INDEX IF NOT EXISTS idx_vouchers_issued_by ON public.vouchers(issued_by);
CREATE INDEX IF NOT EXISTS idx_vouchers_router_batch ON public.vouchers(last_router_id, batch_id)
  WHERE batch_id IS NOT NULL;
