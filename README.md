# Tawaana courier dashboard

Password-protected dashboard for Tawaana's PostEx deliveries: what needs action today, delivery speed, returns, costs, weight claims and COD payouts.

- **Site:** https://jibranzia1.github.io/tawaana-courier-dashboard/
- **Data:** `data.enc.json` is encrypted (PBKDF2-SHA256 + AES-256-GCM) and opened in the browser with the dashboard password. Nothing readable is stored in this public repo.
- **Refresh:** `.github/workflows/refresh.yml` runs `refresh/refresh.py` at 9 AM and 6 PM PKT (started by a Claude scheduled task) or by hand from the Actions tab. It only reads Shopify and PostEx; it never books, cancels or changes anything.
- **Settings:** promise days, near cities, alert thresholds in `refresh/config.json`. PostEx city list fallback in `refresh/coverage.json`.

## Secrets (Settings → Secrets and variables → Actions)

| Name | What |
|---|---|
| `SHOPIFY_CLIENT_ID` / `SHOPIFY_CLIENT_SECRET` | Dev Dashboard app installed on the Tawaana store, with `read_orders`, `read_fulfillments`, `read_products` |
| `POSTEX_TOKEN` | PostEx merchant API token |
| `DASH_PASSWORD` | the password that opens the dashboard |

`SHOPIFY_TOKEN` can replace the client ID and secret if an Admin API token exists.
