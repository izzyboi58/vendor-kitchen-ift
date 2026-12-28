# Vendor Kitchen — Login Setup Guide

The sign-in system is fully built. It needs **three things from you** before it
turns on: a Supabase project, Google OAuth credentials, and your Resend API key.

Everything you paste into Supabase stays in Supabase — no secrets go into the
code or onto GitHub.

---

## Part 1 — Supabase project (required first)

### 1. Create the project
1. Go to **https://supabase.com/dashboard** → sign up / log in (free plan is fine).
2. Click **New project**.
3. Name: `vendor-kitchen` · pick a password (any you like) · region: **EU West** or **US East**.
4. Click **Create new project** and wait ~2 minutes for it to provision.

### 2. Copy the two values I need
1. Left sidebar → **Project Settings** (gear icon) → **Data API** → copy the **Project URL**
   (looks like `https://abcdefgh.supabase.co`).
2. **Project Settings** → **API Keys** → copy the **anon / publishable** key
   (starts with `eyJ…` on the legacy tab, or `sb_publishable_…` — either works).

➡️ **Paste both values to me in chat.** I'll wire them into local + Vercel.

### 3. Create your one vendor account
1. Left sidebar → **Authentication** → **Users** → click **Add user**.
2. Email: `israelsimiloluwa70@gmail.com`
3. Password: choose a strong one (at least 8 characters) — **you keep this, it's your login**.
4. Make sure **Auto Confirm User** is checked.
5. Click **Add user**.

### 4. Turn off public registration
1. **Authentication** → **Providers** → **Email**.
2. Switch **Allow new users to sign up** → **OFF**.
3. Save.

No one can register — only your one account exists.

### 5. Allow the login pages to redirect back
1. **Authentication** → **URL Configuration**.
2. **Site URL**: `https://vendor-kitchen-ift.vercel.app`
3. **Redirect URLs** → Add each of these four:
   ```
   http://localhost:4001/login
   http://localhost:4001/reset-password
   https://vendor-kitchen-ift.vercel.app/login
   https://vendor-kitchen-ift.vercel.app/reset-password
   ```
4. Save.

---

## Part 2 — Google sign-in (optional but requested)

### 1. Google Cloud Console
1. Go to **https://console.cloud.google.com** → log in with `israelsimiloluwa70@gmail.com`.
2. Top bar → project dropdown → **New Project** → name: `vendor-kitchen-auth` → **Create**.
3. Make sure the new project is selected in the top dropdown.

### 2. OAuth consent screen
1. Left menu → **APIs & Services** → **OAuth consent screen**.
2. User type: **External** → **Create**.
3. App name: `Vendor Kitchen` · User support email: your Gmail → **Save and Continue**.
4. Scopes: **Add or remove scopes** → select `email` and `profile` → **Update** → **Save and Continue**.
5. Test users → **Add users** → add `israelsimiloluwa70@gmail.com` → **Save and Continue**.
   (While the app is in *Testing* mode, only added test users can sign in — that's exactly
   what we want: just you.)
6. Back on the dashboard, note your project's **OAuth client ID** will be created next.

### 3. Create the OAuth client
1. Left menu → **APIs & Services** → **Credentials**.
2. **Create Credentials** → **OAuth client ID**.
3. Application type: **Web application** · Name: `Vendor Kitchen Web`.
4. **Authorized JavaScript origins** → Add:
   ```
   http://localhost:4001
   https://vendor-kitchen-ift.vercel.app
   ```
5. **Authorized redirect URIs** → Add (replace `YOUR-PROJECT-REF` with the first part
   of your Supabase URL, e.g. `abcdefgh`):
   ```
   https://YOUR-PROJECT-REF.supabase.co/auth/v1/callback
   ```
6. Click **Create** → **copy the Client ID and Client Secret**.

### 4. Paste them into Supabase (never into the code)
1. Supabase dashboard → **Authentication** → **Providers** → **Google**.
2. Toggle **Enable Sign in with Google** → ON.
3. Paste the **Client ID** and **Client Secret** → **Save**.

The login page checks automatically whether Google is enabled and shows the button
only when it's ready.

---

## Part 3 — Password-reset emails via Resend

Supabase sends the reset email, but it goes out through **your Resend account**.

1. Resend dashboard → **API Keys** → copy your existing key (you said you have one).
2. If you haven't yet: **Sending → Domains** is not required for the trial —
   Resend trial accounts can send to **your own verified email address only**,
   which is fine because the only user is you.
3. Supabase dashboard → **Project Settings** → **Authentication** → **SMTP Settings**.
4. Toggle **Enable custom SMTP** → ON and fill in:

   | Field | Value |
   |---|---|
   | Sender email | `onboarding@resend.dev` (trial) |
   | Sender name | `Vendor Kitchen` |
   | Host | `smtp.resend.com` |
   | Port | `465` |
   | Username | `resend` |
   | Password | *your Resend API key* |

5. **Save**.

**Test it:** open `/login` → **Forgot password?** → enter your Gmail → you should
receive the reset email within a minute (check Spam).

---

## What I do once you've pasted Part 1's two values

1. Add `SUPABASE_URL` + `SUPABASE_ANON_KEY` to `.env.local` (local server).
2. Add the same two as Vercel environment variables (production).
3. Restart local server → test email/password sign-in end to end.
4. Verify the gate: every page redirects to `/login` when signed out, API returns
   `401` without a token, customer endpoints stay open for Developer 2.
5. Deploy to Vercel → verify the live site.
6. You complete Parts 2 and 3 in the dashboards (no coding).

---

## How it works (architecture)

```
Browser ──▶ /login  ──(Supabase email/password or Google)──▶ session in localStorage
   │
   ├── auth.js on every page: no session → redirect to /login
   ├── common.js api(): attaches Authorization: Bearer <access_token>
   │
Server ──▶ requireVendorAuth(): validates token via Supabase /auth/v1/user
           + checks the email is the one vendor account
```

**Protected endpoints** (this website): `/api/stats`, `/api/menu/all`,
menu writes, `GET /api/orders`, `PATCH /api/orders/:id/status`.

**Open endpoints** (Developer 2's customer app keeps working):
`GET /api/menu`, `GET /api/menu/:id`, `POST /api/orders`, `GET /api/orders/:id`,
`/api/health`, `/api`.

**Dev mode:** while `SUPABASE_URL`/`SUPABASE_ANON_KEY` are missing, the API stays
open and the login page shows a setup notice — so the site never bricks mid-setup.
Once the keys exist, everything fails closed.
