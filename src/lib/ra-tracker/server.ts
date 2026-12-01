import { createAdminClient } from "@/lib/supabase/admin";
import { parseReviewState, type ReviewContent } from "@/lib/review/types";
import { allPrompts, type Catalog, type TrackerData, type ItemState } from "./types";

/**
 * Load everything /admin/ra renders. Service-role only — call from an
 * admin-gated server component. Missing tables (migration not applied yet)
 * degrade to an empty tracker rather than throwing.
 */
export async function loadTracker(): Promise<TrackerData> {
  const db = createAdminClient();
  const [cat, st, se, co, op] = await Promise.all([
    db.from("ra_tracker_catalog").select("content").eq("id", "main").maybeSingle(),
    db.from("ra_tracker_state").select("item_id, status, session_id, note, done"),
    db.from("ra_tracker_sessions").select("id, label, date, topics, steps, ord").order("ord"),
    db.from("ra_tracker_confirmations").select("id, text, session_id, status, ord").order("ord"),
    db
      .from("ra_tracker_open_items")
      .select("id, owner, label, question, blocks, opened, gate, topic, status, in_source, sort")
      .order("sort"),
  ]);
  for (const r of [cat, st, se, co, op]) if (r.error) console.error("[admin/ra] load failed:", r.error.message);

  const catalog = (cat.data?.content as Catalog | undefined) ?? null;
  const state: Record<string, ItemState> = {};
  for (const r of st.data ?? []) {
    state[r.item_id] = { status: r.status, session_id: r.session_id, note: r.note, done: r.done };
  }

  const review = await loadReview(catalog);

  return {
    catalog,
    state,
    sessions: (se.data ?? []).map((s) => ({ ...s, topics: s.topics ?? [], steps: s.steps ?? {}, ord: Number(s.ord) })),
    confirmations: (co.data ?? []).map((c) => ({ ...c, ord: Number(c.ord) })),
    openItems: op.data ?? [],
    review,
  };
}

/**
 * The reviewer's verdicts for the catalog's review page (catalog.reviewSlug),
 * plus which prompt ids the two sides disagree on. Read-only.
 */
export async function loadReview(catalog: Catalog | null): Promise<TrackerData["review"]> {
  const db = createAdminClient();
  const review: TrackerData["review"] = {
    promptIds: null,
    verdicts: {},
    missing: [],
    reviewerName: null,
    submittedAt: null,
  };
  if (catalog?.reviewSlug) {
    const { data } = await db
      .from("review_pages")
      .select("reviewer_name, content, review_responses(state, submitted_at)")
      .eq("slug", catalog.reviewSlug)
      .maybeSingle();
    if (data) {
      const content = data.content as ReviewContent;
      const resp = (Array.isArray(data.review_responses) ? data.review_responses[0] : data.review_responses) as
        | { state: unknown; submitted_at: string | null }
        | undefined;
      const rs = resp ? parseReviewState(resp.state) : null;
      const reviewPrompts = content.topics.flatMap((t) => t.groups.flatMap((g) => g.prompts));
      const trackerIds = new Set(allPrompts(catalog).map((p) => p.id));
      review.promptIds = reviewPrompts.map((p) => p.id);
      review.verdicts = rs?.prompts ?? {};
      review.missing = reviewPrompts.filter((p) => !trackerIds.has(p.id)).map((p) => ({ id: p.id, text: p.text }));
      review.reviewerName = data.reviewer_name;
      review.submittedAt = resp?.submitted_at ?? null;
    }
  }

  return review;
}
