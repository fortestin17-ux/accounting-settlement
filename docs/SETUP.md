# Setup

## Demo mode

`npm run build` with no Supabase variables produces a site that runs on browser storage with the demo sign-ins in the README. Setting both variables switches it to Supabase.

## 1. Database

Create a Supabase project and run `supabase/migrations/0001_schema.sql` in the SQL editor. It creates `members`, `records`, `app_settings`, `profiles` and `access_requests`, the helper functions, and row-level security policies. Public (signed-out) access is limited to the login-screen brand setting.

## 2. First administrator

1. In Supabase Auth, create a user (or sign up in the app).
2. Insert a profile for that user: `insert into public.profiles (id, email, username, display_name, role, is_active) values ('<auth user id>', '<email>', 'admin', 'Administrator', 'ADMIN', true);`
3. Sign in. Admins create employees in Settings > Staff and accounts in Settings > Accounts.

## 3. Build and deploy

```bash
SUPABASE_URL=... SUPABASE_ANON_KEY=... npm run build
```

`dist/` is the deployable site. The build refuses a service-role key; use only the anon key.

On Cloudflare Pages use build command `npm run build` and output directory `dist`, with `SUPABASE_URL` and `SUPABASE_ANON_KEY` set for Production and Preview. Do not add a `wrangler.toml`, or Pages ignores the dashboard build settings.

## 4. Auth

Add your site URL to the Supabase Auth redirect allow-list. Enable the Google provider for Google sign-in.

## Access model

Admins (`profiles.role = 'ADMIN'`) see everything. Active members linked to an employee see only their own records. Sign-up requests appear in Settings > Accounts for approval.
