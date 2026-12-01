-- ============================================
-- RA conversation tracker — private admin tool at /admin/ra.
--
-- Schema only. All content (topics, prompts, guidance, conflicts, prep list,
-- open items) is loaded by scripts/ra-tracker-import.ts and
-- scripts/ra-sync-open-items.ts from gitignored local files and never lives
-- in the repo (the repo is public).
--
-- Every table has RLS enabled with NO policies: anon/authenticated PostgREST
-- access returns nothing; only the service role (server code behind
-- requireAdmin / the /admin middleware gate) can read or write.
-- ============================================

-- Topic → group → prompt catalog, push/stop/note guidance, conflicts, prep
-- list. One row ('main'); replaced wholesale by the import script.
create table if not exists public.ra_tracker_catalog (
  id text primary key default 'main',
  content jsonb not null,
  updated_at timestamptz not null default now()
);

-- Per-item working state for prompts and prep-checklist items, keyed by the
-- catalog id (prompt ids match review_pages prompt ids).
create table if not exists public.ra_tracker_state (
  item_id text primary key,
  status text,
  session_id text,
  note text,
  done boolean not null default false,
  updated_at timestamptz not null default now()
);

-- Conversations with RA: name, date, topics covered, 8-step checklist.
create table if not exists public.ra_tracker_sessions (
  id text primary key default gen_random_uuid()::text,
  label text not null default '',
  date date,
  topics text[] not null default '{}',
  steps jsonb not null default '{}'::jsonb,
  ord bigint not null default 0,
  created_at timestamptz not null default now()
);

-- Claims to confirm with RA ("did I get this right?").
create table if not exists public.ra_tracker_confirmations (
  id text primary key default gen_random_uuid()::text,
  text text not null,
  session_id text references public.ra_tracker_sessions(id) on delete set null,
  status text not null default 'Drafted',
  ord bigint not null default 0,
  created_at timestamptz not null default now()
);

-- Open items. Mirror of open-questions.md in the RA context repo, which stays
-- master: owner / question / blocks / opened / in_source are written only by
-- the sync script. label, gate, topic and status belong to the tracker.
create table if not exists public.ra_tracker_open_items (
  id text primary key,
  owner text not null,
  label text,
  question text,
  blocks text,
  opened date,
  gate boolean not null default false,
  topic text,
  status text not null default 'Open',
  in_source boolean not null default true,
  sort int not null default 0,
  synced_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.ra_tracker_catalog enable row level security;
alter table public.ra_tracker_state enable row level security;
alter table public.ra_tracker_sessions enable row level security;
alter table public.ra_tracker_confirmations enable row level security;
alter table public.ra_tracker_open_items enable row level security;

-- Notify PostgREST to reload schema
NOTIFY pgrst, 'reload schema';
