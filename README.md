# Tawaana courier dashboard

Password-protected dashboard for Tawaana's PostEx deliveries: what needs action today, delivery speed, returns, costs, weight claims and COD payouts.

- **Site:** https://jibranzia1.github.io/tawaana-courier-dashboard/
- **Data:** `data.enc.json` is encrypted (PBKDF2-SHA256 + AES-256-GCM) and opened in the browser with the dashboard password. Nothing readable is stored in this public repo.
- **Refresh:** `.github/workflows/refresh.yml` runs `refresh/refresh.py` at 9 AM and 6 PM PKT (started by a Claude scheduled task) or by hand from the Actions tab. It only reads Shopify and PostEx; it never books, cancels or changes anything.
- **Daily orders:** `.github/workflows/orders.yml` runs `orders/daily.py` at 11 AM PKT, Monday to Saturday (no Sunday pickup). It books every unfulfilled Shopify order with PostEx (COD = amount still owed, so PR and prepaid orders go at 0), marks it fulfilled in Shopify with the tracking number, makes one loadsheet for everything booked since the last run, and emails the labels, packing slips and loadsheet to the owner. Orders tagged `HOLD` are skipped; orders it can't book (unknown city, bad phone) are listed in the email. A manual run from the Actions tab is a test run by default. Settings in `orders/config.json`.
- **Status sync:** `.github/workflows/status-sync.yml` runs `sync/status_sync.py`. It marks Shopify fulfillments DELIVERED when PostEx says delivered, and tags orders `Return in progress`, `Returned` or `Not picked up` (no pickup 30 h after booking; removed once picked up). It never cancels, refunds or restocks. A manual run is a dry run by default. It needs `write_fulfillments` and `write_orders` on the Shopify app. The schedule (10:13 AM and 7:13 PM PKT) is switched on after the first clean dry run.
- **Delivery due tab (1 Jan 2027):** every parcel on the way with its due date. Due = PostEx pickup scan + 2 working days near Gujranwala/Lahore, 4 for Karachi and other cities; Sundays don't count. Parcels not yet picked up are listed separately. A CSV for PostEx has tracking, city, dates and scans only.
- **PostEx late report:** `.github/workflows/postex-late.yml` runs `report/postex_late.py` at 10:17 AM PKT, Monday to Saturday. It emails the late and not-picked-up list (table + CSV) from info@tawaana.com to the PostEx contact, cc the owner. Nothing late means no email. A manual run is a test that goes to the owner only. Secrets: `POSTEX_REPORT_TO`, `ZOHO_MAIL_PASSWORD`.
- **Settings:** promise days, near cities, alert thresholds in `refresh/config.json`. PostEx city list fallback in `refresh/coverage.json`.

## Secrets (Settings → Secrets and variables → Actions)

| Name | What |
|---|---|
| `SHOPIFY_CLIENT_ID` / `SHOPIFY_CLIENT_SECRET` | Dev Dashboard app installed on the Tawaana store, with `read_orders`, `read_fulfillments`, `read_products`, and for the daily orders run `read_merchant_managed_fulfillment_orders`, `write_merchant_managed_fulfillment_orders` plus customer data access to name, phone and address |
| `POSTEX_TOKEN` | PostEx merchant API token |
| `DASH_PASSWORD` | the password that opens the dashboard |
| `GMAIL_APP_PASSWORD` | Gmail app password for jibranzia1@gmail.com, used to send the daily orders email |

`SHOPIFY_TOKEN` can replace the client ID and secret if an Admin API token exists.

## Profit, Influencers and PayFast tabs (26 Dec 2026)
- Product costs, PostEx contract rates and the margin model are NOT in this repo. They come from the `COSTING_JSON` repository secret and only travel inside the encrypted data file.
- Meta ad spend is optional: secrets `META_TOKEN` (ads_read) and `META_AD_ACCOUNT`. Until then the Profit tab uses the model's ad target.
- PayFast fees are estimated from the model rates until PayFast settlement data is connected.
