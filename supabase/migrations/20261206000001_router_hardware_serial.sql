-- Stable physical-router identity (survives factory reset, unlike the WireGuard key).
-- Used so re-running Wi-Fi Auto-Setup reconnects the SAME router and never touches different routers.
ALTER TABLE public.routers ADD COLUMN IF NOT EXISTS hardware_serial TEXT;

CREATE INDEX IF NOT EXISTS idx_routers_owner_hardware_serial
  ON public.routers(owner_id, hardware_serial)
  WHERE hardware_serial IS NOT NULL;
