# Settlement Management System

A settlement and payroll dashboard for tour and transfer companies: staff incentives, personal and Facebook-ad payments, booking fees, driver and local-job records, KPI views and calendar sync.

## Features

- **Incentive records** per employee with approval steps (manager check, completion, second check) and automatic commission calculation.
- **Payments**: base salary, incentive, personal and ad-spend payments, booking fees, with per-employee visibility of items.
- **Driver and local-job records** with commission plans by month and job type.
- **KPI dashboard**: revenue, profit and channel breakdowns by period and employee.
- **Currency handling**: local amounts converted to a reporting currency with configurable rates.
- **Calendar sync** with an external booking calendar, and secure inbound integrations.
- **Accounts and roles**: admin-managed accounts, username sign-up with approval, Google sign-in; employees see only their own records (row-level security).
- **Settings**: brand name and logo, login background themes, auto-translation, staff list, service codes, integrations.
- Multi-language interface (English, Korean, Vietnamese).
- **Runs without a database**: with no Supabase configuration the app starts in demo mode with sample data stored in the browser.

## Stack

| Layer | Technology |
|---|---|
| Front end | Single-file app (`index.html`), no framework or bundler |
| Backend | Supabase (Postgres, Auth, Row Level Security) |
| Hosting | Cloudflare Pages (or any static host) |
| Build | Node 20+ (`scripts/build.mjs` writes `dist/` and `env.js`) |

## Quick start (no database)

```bash
npm run build
npx serve dist
```

Sign in as `admin` / `admin1234` (admin) or `alex` / `demo1234` (employee). Demo data stays in this browser.

## Connect Supabase

```bash
SUPABASE_URL=https://<ref>.supabase.co SUPABASE_ANON_KEY=<anon key> npm run build
```

Apply `supabase/migrations/0001_schema.sql` to your Supabase project first. Details in [docs/SETUP.md](docs/SETUP.md).

## Layout

```
index.html            application
supabaseClient.js     Supabase access layer (window.AppSupabase)
assets/               logo and vendored libraries
login-themes/         login background scenes
dash-backgrounds/     dashboard background scenes
scripts/build.mjs     builds dist/ and env.js
supabase/migrations/  database schema
```
