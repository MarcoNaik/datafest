# Self-Hosting Guide

Deploy DataFest as a standalone service backed by PostgreSQL 16, local SQLite, or LibSQL/Turso. Both the root `docker-compose.yml` and `examples/standalone-docker/` build the standalone Next.js runtime from `Dockerfile` under `bun --bun`.

## Docker Compose (PostgreSQL 16 and SQLite)

### 1. Configure Secrets and Environment

Copy the root template and generate the three cryptographic secrets:

```bash
cp .env.example .env
```

Generate keys in one pass (`openssl` on macOS or Linux):

```bash
echo "DATAFEST_ENCRYPTION_KEYS=v1=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')" >> .env
echo "DATAFEST_SESSION_SECRET=$(openssl rand -hex 32)" >> .env
echo "DATAFEST_COOKIELESS_SALT=$(openssl rand -hex 24)" >> .env
```

Set `DATAFEST_PUBLIC_URL` to your external dashboard origin (for example `https://analytics.example.com`) so OAuth 2.1 metadata, share links, and digest links resolve to the public host.

### 2. Launch with PostgreSQL 16 (Default)

The root `docker-compose.yml` starts `postgres:16-alpine` and the `datafest` container on port `3000`:

```bash
docker compose up -d --build
```

Verify container health and complete initial owner setup:

```bash
curl -fsS http://localhost:3000/api/health
```

Open `http://localhost:3000/onboarding` to create the owner account and first website, or provision via the CLI without opening a browser:

```bash
bun packages/cli/src/bin.ts setup apply --mode standalone --db postgres --database-url "$DATABASE_URL" --domain example.com --mint-token
```

### 3. Launch with SQLite Profile

Run the single-container SQLite profile on port `3001` without PostgreSQL:

```bash
docker compose --profile sqlite up -d --build datafest-sqlite
curl -fsS http://localhost:3001/api/health
```

The `datafest-sqlite` service mounts `/data` to a persistent volume (`datafest_sqlite_data` in root Compose) and sets `DATAFEST_SQLITE_PATH=/data/datafest.db`.

## Environment Variables Reference

| Variable | Default | Description |
| --- | --- | --- |
| `DATAFEST_STORAGE_MODE` | `sqlite` | Storage engine: `sqlite`, `libsql`, `postgres`, `drizzle`, or `convex`. |
| `DATAFEST_SQLITE_PATH` | `./datafest.db` | SQLite database file path or `file:` / `:memory:` URI. Relative CLI paths resolve against `--dir`. |
| `LIBSQL_URL` | `""` | LibSQL or Turso endpoint (`libsql://...` or `https://...`). `TURSO_DATABASE_URL` also works. |
| `LIBSQL_AUTH_TOKEN` | `""` | Auth token for LibSQL/Turso (`TURSO_AUTH_TOKEN` and `DATAFEST_LIBSQL_AUTH_TOKEN` also work). |
| `DATABASE_URL` | `""` | PostgreSQL connection string used when `DATAFEST_STORAGE_MODE` is `postgres` or `drizzle`. |
| `TEST_DATABASE_URL` | `""` | Separate PostgreSQL URL for test suites so running tests leaves `DATABASE_URL` untouched. |
| `DATAFEST_ENCRYPTION_KEYS` | auto-generated in dev | Comma-separated `<kid>=<base64url-32-byte-key>` keyring for AES-256-GCM integration secrets. |
| `DATAFEST_SESSION_SECRET` | auto-generated in dev | HMAC-SHA256 signing secret (at least 16 chars; 32-byte hex recommended) for standalone sessions. |
| `DATAFEST_COOKIELESS_SALT` | `""` | Salt mixed into daily rotating cookieless visitor hashes. |
| `DATAFEST_PUBLIC_URL` | `http://localhost:3000` | Canonical external origin used for OAuth 2.1 metadata, CORS origins, and email links. |
| `DATAFEST_DEFAULT_TIMEZONE` | `UTC` | Default IANA timezone assigned when creating new websites. |
| `DATAFEST_DEFAULT_CURRENCY` | `USD` | Default ISO 4217 currency code assigned when creating new websites. |
| `DATAFEST_TRUSTED_PROXIES` | `""` | Comma-separated trusted proxy CIDRs (such as `10.0.0.0/8,172.16.0.0/12`) or platform tokens (`vercel`, `cloudflare`). |
| `DATAFEST_TRUST_PROXY_HEADERS` | `false` | Enables reading forwarded IP headers (`x-forwarded-for`, `x-real-ip`, `cf-connecting-ip`) from trusted peers. |
| `DATAFEST_PLATFORM_INGRESS` | `""` | Platform ingress hint (`vercel`, `cloudflare`, `convex`) for Next.js proxy and edge handlers. |
| `DATAFEST_FX_API_URL` | `https://api.frankfurter.app` | Base URL for a Frankfurter-compatible currency rate endpoint. |
| `DATAFEST_FX_OFFLINE` | `false` | Set `true` in CLI server mode to use `StubFxRateProvider` without network requests. |
| `DATAFEST_MAILER_PROVIDER` | `""` | Set `resend` to enable alert and digest delivery over the Resend HTTP API. |
| `RESEND_API_KEY` | `""` | Resend API key when `DATAFEST_MAILER_PROVIDER=resend`. |
| `DATAFEST_EMAIL_FROM` | `""` | Sender address for transactional alerts and scheduled digest emails. |
| `DATAFEST_DEMO_MODE` | `false` | Set `true` to enable synthetic `DemoUserBridge` responses in `AccountsAddon`. |
| `DATAFEST_WEBSITE_ID` | `""` | Default website ID for CLI commands, Next.js crawler `proxy.ts`, and embedded route templates. |
| `DATAFEST_BOT_TOKEN` | `""` | Optional `dfst_b_*` bearer token sent by Next.js crawler `proxy.ts`. |
| `DATAFEST_INTERNAL_URL` | `""` | Internal upstream origin for crawler forwarding inside Next.js `proxy.ts`. |

## Reverse Proxy and Trusted IPs

DataFest fails closed when reading client IP headers so untrusted clients cannot spoof `X-Forwarded-For` to bypass rate limits, IP exclusions, or geo lookups.

1. Keep `DATAFEST_TRUST_PROXY_HEADERS=false` when DataFest accepts direct internet connections.
2. When running behind Nginx, Caddy, Traefik, or an internal load balancer, set both flags:

```dotenv
DATAFEST_PUBLIC_URL=https://analytics.example.com
DATAFEST_TRUST_PROXY_HEADERS=true
DATAFEST_TRUSTED_PROXIES=10.0.0.0/8,172.16.0.0/12,192.168.0.0/16
```

3. When deploying behind Cloudflare or Vercel, include the matching platform token (`DATAFEST_TRUSTED_PROXIES=cloudflare` or `vercel`).
4. Preserve standard forwarding headers in your reverse proxy (`Host`, `X-Forwarded-For`, `X-Real-IP`, `X-Forwarded-Proto`) and avoid stripping `Authorization`, `Idempotency-Key`, `Mcp-Session-Id`, or webhook signature headers (`Stripe-Signature`, `Polar-Signature`, `Paddle-Signature`, `X-Signature`, `X-Square-Hmacsha256-Signature`, `X-Shopify-Hmac-Sha256`, `X-Wc-Webhook-Signature`, `X-Datafest-Signature`).

## Backups and Restore

### PostgreSQL Backups

Take consistent online logical dumps from the running Compose `postgres` container:

```bash
docker compose exec -T postgres pg_dump -U postgres -d datafest --format=custom > datafest-$(date +%Y%m%d).dump
```

Restore into a clean database:

```bash
docker compose exec -T postgres pg_restore -U postgres -d datafest --clean --if-exists < datafest-20260115.dump
```

### SQLite Backups

Copy SQLite databases using SQLite's online `.backup` command or checkpoint the WAL before copying so the backup captures `-wal` frames:

```bash
docker compose exec -T datafest-sqlite sqlite3 /data/datafest.db ".backup /data/backup-$(date +%Y%m%d).db"
```

### Portable Export and Import

Export any site's formula-safe CSVs and SHA-256 verified JSON archive with the CLI:

```bash
bun packages/cli/src/bin.ts export --website-id "$DATAFEST_WEBSITE_ID" --out ./backup-archive
```

Import that archive into another instance (dry-run validation first, then live resumable write):

```bash
bun packages/cli/src/bin.ts import --source json --from ./backup-archive --dry-run
bun packages/cli/src/bin.ts import --source json --from ./backup-archive
```

## Upgrades

1. Back up PostgreSQL or the `/data/datafest.db` volume.
2. Pull the latest repository changes and rebuild the container image:

```bash
git pull --ff-only
docker compose up -d --build
```

3. Verify `/api/health` and run the 12-point live check against your upgraded server:

```bash
curl -fsS http://localhost:3000/api/health
bun packages/cli/src/bin.ts verify --url https://analytics.example.com --website-id "$DATAFEST_WEBSITE_ID" --token "$DATAFEST_ADMIN_TOKEN"
```

Keep `DATAFEST_ENCRYPTION_KEYS` intact across upgrades; rotating keys without keeping the previous key ID (`kid`) in the comma-separated keyring prevents decrypting existing integration credentials and alert webhook secrets.
