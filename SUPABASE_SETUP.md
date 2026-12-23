# Supabase Cloud Database & Vercel Deployment Guide

## 1. Create a Supabase Project
1. Go to https://supabase.com and sign in.
2. Click **New Project**, choose a name (e.g., `ivs-parents-meeting`), a strong database password, and a nearby region.
3. Wait until the project finishes provisioning.

## 2. Run the SQL Schema & RLS Policies
1. In the Supabase Dashboard, open **SQL Editor**.
2. Open [`supabase/schema.sql`](./supabase/schema.sql) from this repository.
3. Paste the entire contents into the SQL Editor and click **Run**.

This creates:
- `staff_profiles` (authorized staff/admin roles)
- `waiting_rooms`
- `departments` (with unique `token_prefix` index)
- `parent_queue_items` (with unique active `token_number` index)
- `app_settings`
- `public_sync_signals` (non-sensitive ping table for public tracker/display auto-refresh)
- Row Level Security (RLS) policies on every table
- Public read-only RPCs: `track_token(p_token)` and `get_public_display_board()`
- Supabase Realtime publication for all relevant tables

## 3. Create Your First Admin User
1. In Supabase Dashboard, go to **Authentication → Users → Add User → Create new user**.
2. Enter your admin email and a strong password (check **Auto Confirm User**).
3. Run this SQL in **SQL Editor** (replace the email):
   ```sql
   insert into public.staff_profiles (user_id, email, full_name, role, is_active)
   select id, email, 'IVS Administrator', 'admin', true
   from auth.users
   where email = 'YOUR_ADMIN_EMAIL@example.com'
   on conflict (user_id) do update
   set role = 'admin', is_active = true;
   ```
4. Repeat for additional staff members with `role = 'staff'`.

## 4. Configure Local Environment Variables
Copy `.env.example` to `.env.local` inside `IVS-Parents-Meeting-Advanced/`:
```env
VITE_SUPABASE_URL=https://YOUR_PROJECT_ID.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR_SUPABASE_ANON_KEY
```
Find these values in Supabase Dashboard → **Project Settings → API**.

> **Security:** NEVER put the `service_role` key in frontend code, `.env.local`, or Vercel frontend variables. NEVER commit `.env.local` to GitHub.

## 5. Migrate Existing `localStorage` Data
1. Run the app on the computer containing your existing browser data.
2. Sign in as an authorized staff/admin user.
3. Click **Migrate Local Data** in the top header bar.
4. Click **Migrate to Supabase**. Existing cloud records are never overwritten and duplicate imports are skipped.

## 6. Deploy on Vercel
1. After you review and approve the changes, push the repo to GitHub.
2. In Vercel Dashboard → your project → **Settings → Environment Variables**, add:
   - `VITE_SUPABASE_URL` = your Supabase Project URL
   - `VITE_SUPABASE_ANON_KEY` = your Supabase Anon / Publishable Key
3. Trigger a redeploy from Vercel.
4. Confirm the header shows **Connected** after signing in as staff.
