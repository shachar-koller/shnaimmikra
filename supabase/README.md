# Supabase setup — Shnayim Mikra cloud sync + auth

Google sign-in is the recommended entry point, with cross-device progress sync.
Configure Supabase and Google for the full experience. **Continue without an
account** remains a secondary option; if sign-in is unavailable, visitors can
explicitly choose to keep progress in their browser.

## 1. Create the project (free tier is enough)

1. Go to https://supabase.com/dashboard → New project (free plan).
2. Note the **Project URL** and **anon public key** (Project Settings → API).
3. Open **SQL Editor** → paste + run `supabase/migrations/0001_auth_progress.sql`.
   That creates `profiles` + `progress` with Row Level Security so users can
   only read/write their **own** rows (`auth.uid() = user_id`). `anon` gets nothing.
4. Verify: Table Editor → `profiles` / `progress` → each should show
   “RLS enabled”, 4 policies each.
5. Run `supabase/migrations/20261020142917_aliyah_progress.sql` before deploying
   the aliyah tracking app. Existing projects need this migration too. It adds
   boolean columns `mikra1_1`–`mikra1_7`, `mikra2_1`–`mikra2_7`,
   `onkelos_1`–`onkelos_7`, and `rashi_1`–`rashi_7` to the existing table.
   They are required booleans with a default of `false`. Existing RLS policies
   and grants cover the new columns. The migration converts saved account
   checkmarks once and removes the four whole-reading columns. Completion is
   calculated in the app; there is no totals trigger or support for old clients.
   Deploy this schema and the updated app together. Old local-only reading
   formats and backups are not converted by the app.
6. Run `supabase/migrations/20261102120000_account_settings.sql` before deploying
   the account-wide settings app. The new app asks for these columns, so syncing
   fails without them. Older apps are unaffected by this migration.
7. Run `supabase/migrations/20261102043621_default_reader_mode.sql` before deploying
   the Chumash opening mode setting. It adds the nullable `default_reader_mode`
   profile column; existing accounts keep the last-used behavior until they choose
   a mode. Older apps are unaffected.
8. Run `supabase/migrations/20261223120000_reader_places_and_revisions.sql` before
   deploying the app that syncs reading places. It adds the `reader_places` table,
   with the same owner-only policies, and two counters on `profiles` that triggers
   move with every change to an account's progress or places. The new app asks for
   these, so syncing fails without them. Older apps are unaffected.
9. Run `supabase/migrations/20261223180000_rashi_reading.sql` before deploying the app
   that shows Rashi. It lets a place be in Rashi, adds the nullable
   `reader_places.commentary` column for the choice made for a parsha, and lets the
   account's default be both. The new app asks for that column, so syncing fails
   without it. Older apps keep working, but one that receives `both` or a place in
   Rashi falls back to its own default.

## 2. Wire the app

```bash
cp .env.example .env        # then fill in your values
npm install                 # picks up @supabase/supabase-js
npm run dev
```

Required vars (`VITE_` prefix = exposed to browser, safe for anon key):

| Var | Where |
|---|---|
| `VITE_SUPABASE_URL` | Dashboard → Project Settings → API → Project URL |
| `VITE_SUPABASE_ANON_KEY` | Same page → `anon`/`publishable` key |
| `VITE_GOOGLE_CLIENT_ID` | Google Cloud → Credentials → Web client ID (for the direct Google button; falls back to redirect flow without it) |

Never commit `.env` (already gitignored). Only the **anon** key goes in the
frontend — never the `service_role` key.

## 3. Enable providers

### Google (free, ~10 min) — the only provider
1. https://console.cloud.google.com → create OAuth client (Web):
   - Authorized redirect URI = `https://<your-project-ref>.supabase.co/auth/v1/callback`
     (needed for the welcome screen's OAuth flow and the dialog fallback).
   - Authorized JavaScript origins = your app origins, e.g.
     `https://your-app.vercel.app` (+ `http://localhost:5173` for dev).
     This powers the direct Google button, whose consent screen shows YOUR
     app name instead of the `*.supabase.co` domain.
2. Supabase Dashboard → Authentication → Providers → Google → enable,
   paste Client ID + Secret (Supabase validates ID tokens against it).
3. Copy the **Client ID** (`….apps.googleusercontent.com`) into
   `VITE_GOOGLE_CLIENT_ID` in `.env` and in Vercel env vars, redeploy.
   The welcome screen always uses the Supabase redirect flow to preserve its
   custom button styling. Without this variable the account dialog also
   uses the redirect flow (works, but Google
   shows the `*.supabase.co` domain on the consent screen).
4. Authentication → URL Configuration → add your Site URL
   (`http://localhost:5173` for dev, your Vercel URL for prod) to Redirect URLs.

Sign-in is Google-only — no other providers are wired.

## 4. Permissions model (what the SQL enforces)

- RLS **enabled** on every table; no permissive “true” policies.
- `authenticated` role: `SELECT/INSERT/UPDATE/DELETE` **only where
  `auth.uid() = id` (profiles) / `auth.uid() = user_id` (progress)**.
- `anon` role: **revoked all** — must sign in before any row access.
- `service_role` bypasses RLS (Supabase default) — keep that key server-side only.
- Profile auto-created on signup via `handle_new_user()` trigger
  (`security definer`, fixed `search_path = public`).
- Account storage is separate from guest storage. Guest progress is imported only
  after an explicit preview and confirmation in Settings.
- Sync sends durable, explicit per-aliyah changes, including `false` for unchecks.
  Cloud refresh replaces cached progress, except for pending local operations.
  Different aliyah fields merge independently; the last server-received write
  wins when devices edit the same field. Empty reading rows remain in the database.
  Whole-reading shortcuts send all seven fields. Sparse upserts update only the
  supplied columns, preserving sibling cells.
- Every setting syncs with the account through its own `profiles` column, and
  the last server-received write wins per setting. A null column means the
  account has never saved that setting, so the app uses its default or uploads a
  choice the device already has. The device keeps a copy for offline use. Guests
  have no account, so their settings stay in the browser.
- Each check of the account reads one `profiles` row. Progress and reading places are
  downloaded only when their counter there has moved since the last download.
- Reading places sync per parsha. The latest reading wins by the time it happened,
  not the time it uploaded. Devices send how long ago that was, and `keep_latest_place`
  works out the time by the server's clock, so a device with a wrong clock does no harm.
- The Targum, Rashi or both choice for a parsha travels with its place. Only a device
  where it was just picked sends it, so reading on elsewhere doesn't undo it.
- Confirmed reset requests survive network failures and retry on reconnect. See
  [the root README](../README.md) for retry, import, and backup behavior.

## 5. Testing RLS

1. Sign in to the app with Google on two different accounts.
2. Query through the Data API with each user’s access token; cross-user `select`
   must return 0 rows. The privileged Dashboard Table Editor bypasses RLS and
   is not an ownership-isolation check.
3. Try unauthenticated REST read with the anon key — must be denied by RLS.
