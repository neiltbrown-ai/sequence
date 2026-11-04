-- ============================================
-- Private review pages — token-gated, no login.
-- Backs /review/[token] and /admin/reviews.
--
-- Schema only. Page content is seeded by scripts/seed-review.ts from a
-- gitignored local JSON file and never lives in the repo.
--
-- Only the SHA-256 hash of the URL token is stored. Both tables have RLS
-- enabled with no policies, so anon/authenticated PostgREST access returns
-- nothing; only the service role (server code) can read or write.
-- ============================================

create table if not exists public.review_pages (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  reviewer_name text not null,
  token_hash text unique not null,
  content jsonb not null,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.review_responses (
  page_id uuid primary key references public.review_pages(id) on delete cascade,
  state jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  submitted_at timestamptz
);

alter table public.review_pages enable row level security;
alter table public.review_responses enable row level security;

-- Notify PostgREST to reload schema
NOTIFY pgrst, 'reload schema';
