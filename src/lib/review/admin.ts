import { createAdminClient } from "@/lib/supabase/admin";
import { EMPTY_STATE, parseReviewState, type ReviewContent, type ReviewState } from "./types";

export type AdminReviewRow = {
  id: string;
  slug: string;
  reviewer_name: string;
  content: ReviewContent;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
  state: ReviewState;
  updated_at: string | null;
  submitted_at: string | null;
};

export function reviewStatus(r: Pick<AdminReviewRow, "revoked_at" | "expires_at">) {
  if (r.revoked_at) return "revoked" as const;
  if (r.expires_at && new Date(r.expires_at).getTime() <= Date.now()) return "expired" as const;
  return "active" as const;
}

type Raw = Omit<AdminReviewRow, "state" | "updated_at" | "submitted_at"> & {
  review_responses:
    | { state: unknown; updated_at: string; submitted_at: string | null }
    | { state: unknown; updated_at: string; submitted_at: string | null }[]
    | null;
};

function normalize(r: Raw): AdminReviewRow {
  const resp = Array.isArray(r.review_responses) ? r.review_responses[0] : r.review_responses;
  return {
    id: r.id,
    slug: r.slug,
    reviewer_name: r.reviewer_name,
    content: r.content,
    expires_at: r.expires_at,
    revoked_at: r.revoked_at,
    created_at: r.created_at,
    state: (resp && parseReviewState(resp.state)) || EMPTY_STATE,
    updated_at: resp?.updated_at ?? null,
    submitted_at: resp?.submitted_at ?? null,
  };
}

const SELECT =
  "id, slug, reviewer_name, content, expires_at, revoked_at, created_at, review_responses(state, updated_at, submitted_at)";

export async function listReviews(): Promise<AdminReviewRow[]> {
  const { data, error } = await createAdminClient()
    .from("review_pages")
    .select(SELECT)
    .order("created_at", { ascending: false });
  if (error) {
    console.error("[admin/reviews] list failed:", error.message);
    return [];
  }
  return (data as unknown as Raw[]).map(normalize);
}

export async function getReview(id: string): Promise<AdminReviewRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { data, error } = await createAdminClient()
    .from("review_pages")
    .select(SELECT)
    .eq("id", id)
    .maybeSingle();
  if (error || !data) return null;
  return normalize(data as unknown as Raw);
}
