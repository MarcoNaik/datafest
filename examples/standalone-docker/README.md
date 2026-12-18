# Standalone Docker Example

Self-host DataFest as a single container backed by PostgreSQL 16 or SQLite.

## Setup

1. Create `.env` from the template:

```bash
cp .env.example .env
```

If you run the PostgreSQL profile, replace `replace_with_strong_password` in `POSTGRES_PASSWORD` and `DATABASE_URL` inside `.env`.

Generate the required cryptographic secrets and append them to `.env` (or uncomment and replace the placeholder lines):

```bash
echo "DATAFEST_ENCRYPTION_KEYS=v1=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')" >> .env
echo "DATAFEST_SESSION_SECRET=$(openssl rand -hex 32)" >> .env
echo "DATAFEST_COOKIELESS_SALT=$(openssl rand -hex 24)" >> .env
```

2. Start PostgreSQL 16 + DataFest:

```bash
docker compose up -d --build
```

Or launch the zero-Postgres SQLite profile:

```bash
docker compose --profile sqlite up -d --build datafest-sqlite
```

3. Verify health and complete onboarding:

```bash
curl -fsS http://localhost:3000/api/health
curl -fsS http://localhost:3001/api/health
```

Open `http://localhost:3000/onboarding` (or `http://localhost:3001/onboarding` for SQLite). On a fresh database, complete the **Create owner account** form (email and an 8+ character password) to unlock the workspace. Next, create your first website under **Workspace setup** (or click **Load Demo Dataset**) and paste the generated `<script>` snippet into your site.
