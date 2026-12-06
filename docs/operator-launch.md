# Operator registration and billing

Operators create their own password and save their MikroTik details at `/operators`. The dashboard opens **Billing**. A confirmed subscription payment unlocks setup in both the operator and staff workspaces. In **Router**, choose **Connect this router** and paste the private setup command into WinBox **New Terminal**. First contact links the registration and starts the first 30 days. Existing linked routers keep their connection. Apply `20261203000002_operator_payment_before_router.sql` after the owner connection and voucher workspace migrations.

- **Nigeria** costs ₦9,900 per 30 days. Apply `20261130000006_operator_billstack.sql` and `20261130000007_operator_billstack_prepayment.sql`, and set `BILLSTACK_OPERATOR_ENABLED=true` to accept BillStack transfers on the existing merchant and production webhook. To also offer Flutterwave after verification, configure `OPERATOR_FLUTTERWAVE_SECRET_KEY`, `OPERATOR_FLUTTERWAVE_WEBHOOK_SECRET`, the production `/api/webhook/operator-flutterwave` URL, and `NEXT_PUBLIC_APP_URL`.
- **Niger** costs 9,900 F CFA per 30 days. Operators submit their MyNITA or Amanata transaction reference. An administrator must match the reference, recipient, currency, and amount in the provider's statement before confirming it in Operator Payments.
- A confirmed payment adds 30 days from the later of confirmation time and current expiry. The owned router and registration are updated in the same database transaction. Existing router billing enforcement settings control the effect of an expired subscription on RouterOS.
- A failed Flutterwave attempt is shown after the webhook or the owner’s status check confirms it with Flutterwave. The same checkout can still succeed on a later attempt. BillStack reports received transfers. An unreceived transfer stays unconfirmed, and a different amount needs reconciliation. Any unconfirmed first payment leaves router setup locked.

## Staging acceptance

1. Apply `supabase/migrations/20261130000001_operator_enrollment.sql` after the existing WireGuard onboarding and router billing migrations. Check migration history and the live schema before applying the repository wholesale. The router billing migration now uses `20261121000004` to distinguish it from the guest-wallet migration.
2. With a staging Supabase project, submit a registration from a verified non-admin account. Confirm another account cannot retrieve or prepare the registration. Run the setup command on an internet-connected RouterOS 7 device and confirm that the dashboard shows the router online. Check the staff-managed WireGuard link separately if staging has a hub.
3. With Flutterwave sandbox credentials on a separate staging merchant, complete checkout. Check that both the webhook and the operator's **Check Flutterwave payment** action report the same expiry. Test an abandoned checkout and an invalid webhook.
4. Submit a staging Niger transfer reference and confirm it in the admin screen. Verify that replaying the approval leaves expiry unchanged. Compare both recipient numbers with the payment accounts before accepting public transfers.

If Flutterwave checkout times out before the application receives its URL, check the pending reference in Flutterwave before issuing a replacement. The application keeps the original reference to avoid offering a second charge while its outcome is uncertain.

## Market checkout

The owner workspace puts router setup, Wi-Fi vouchers, sales, and billing in separate sections. Apply `20261203000001_operator_voucher_workspace.sql` after the owner connection migration. In **Router**, operators with a previously linked device can select **Enable voucher sync** and run the updated command on RouterOS 7.16 or later. A configured and enabled MikroTik Hotspot is required. The command sends only a fixed Hotspot-user operation with the default profile and the plan’s connected-time and data limits. In **Vouchers**, create a batch, wait for **Ready**, then print, export, or add the batch to the sales form. Reuse a previous batch’s settings with **Use plan again**. Confirm the offer and save it from **Sales**. Keep online voucher stock separate from vouchers distributed offline.

Apply `supabase/migrations/20261130000002_market_checkout.sql` and `supabase/migrations/20261130000003_market_guest_settlement.sql` after operator enrollment and before deploying this version. In the operator workspace, choose the registered router, enter an offer and price, and upload unused voucher codes configured on that router. Enabling checkout publishes the network, city and offer only while the subscription is current and stock is available.

Market sales in Nigeria use the existing Flutterwave merchant and `/api/webhook/flutterwave`. In Niger, check the exact transfer and reference on the Amanata statement before releasing the voucher in **Market Settlements**. Start in staging with `MARKET_CHECKOUT_ENABLED=true` and a test router for each country. Verify the displayed price, buyer order recovery from the same browser, guest isolation, and that disabling the offer blocks new orders.

Market settlements track gross confirmed sales and amounts reserved or paid out per router. Operators can request a bank transfer in Nigeria or an Amanata or MyNITA payout in Niger. Admins start the payout, send funds through that provider, then record its receipt reference. Agree on how processor fees will be handled before accepting public payments.

If a checkout link fails or an order is abandoned, verify the provider status before releasing a held voucher. An uncertain or pending order keeps its reservation. An Amanata order without a submitted reference can be cancelled by the buyer from the same browser.

## Voucher operations, staff, and router tools

Apply `20261203000006_operator_management.sql` after `20261203000003_market_stock_integrity.sql`, then apply `20261203000007_operator_offline_sales.sql`. Owners with an already-connected RouterOS 7.16+ device should choose **Enable voucher sync** under **Router** and run the newly generated command once. This installs or updates the African Network HotSpot profile hook so first login is recorded. Keep the router clock synchronized before using elapsed-time plans.

In **Vouchers**, owners can save plans, choose time that counts only while connected or starts at first login, review first-use and usage status, and queue bulk revoke or delete changes. The router must check in to apply queued changes. Expired router users are deleted after their final state is reported, while dashboard history is retained. A voucher tied to a pending or paid public-market order cannot be revoked or deleted. Owners and sellers can record cash, bank, or mobile-transfer sales for recently verified unused voucher codes; the app removes those codes from public-market stock and attributes each sale to its staff member. Owners can use browser printing, download QR/PDF tickets, print to compatible BLE ESC/POS printers, or run the downloaded network-printer helper on a computer on the same private network as a printer on port 9100. Web Bluetooth support depends on the browser and printer; PDF and the local network helper are alternatives.

The **Sales** view combines confirmed public-market orders and recorded offline voucher sales, with date, offer, issuer, and channel filters, quick date ranges, and PDF export. In **Router**, owners can create per-router seller or report-viewer access for an existing verified account. Sellers create and print vouchers, record offline sales, and view reports; viewers can review activity and reports. Billing, checkout, staff changes, and voucher revocation stay with the owner.

The captive portal editor previews and downloads a MikroTik-compatible `login.html`; the owner uploads it to the HotSpot folder in WinBox and tests it before use. WinBox details are copied for a private router/VPN address. WebFig and SSH links are offered only for private IPv4 addresses. Do not expose router management ports to the public internet; use the local network or a private VPN such as WireGuard.

## BillStack bank transfers

1. Apply `20261130000004_market_billstack.sql` after the market and settlement migrations in the target Supabase project.
2. Set `BILLSTACK_SECRET_KEY` in the server deployment environment. Set `BILLSTACK_MARKET_BANK` to a supported provider enabled on your merchant account (`9PSB`, `SAFEHAVEN`, or `PROVIDUS`). The default is `9PSB`. This guest flow avoids banks requiring government ID numbers.
3. Register the site's HTTPS `/api/webhook/billstack` URL under **Developer → Webhooks** in BillStack. Enable BillStack under **Super Admin → Payment Gateway → BillStack Integration**. `BILLSTACK_MARKET_ENABLED` supplies the initial default and the saved admin setting takes precedence. `MARKET_CHECKOUT_ENABLED` controls Flutterwave and Amanata.
4. Verify that BillStack issues a distinct account per order for the selected provider. Test an exact payment, a repeated notification, a mismatched amount, and guest order recovery before accepting public payments.

Successful transfers are checked through BillStack's transaction lookup before voucher release. Match anomalous transfers under **Market Settlements** with the BillStack dashboard. Resolve refunds and deactivate used or abandoned accounts through BillStack after checking for outstanding transfers. Disabling BillStack in Super Admin stops new orders while the configured key still allows existing payment events to settle.
