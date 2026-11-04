import { createHash } from "crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  EMPTY_STATE,
  parseReviewState,
  MAX_STATE_BYTES,
  type ReviewContent,
  type ReviewState,
} from "./types";

export type ReviewPageRow = {
  id: string;
  slug: string;
  reviewer_name: string;
  content: ReviewContent;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
};

export type ReviewResponseRow = {
  state: ReviewState;
  updated_at: string;
  submitted_at: string | null;
};

/** Tokens are 43-char base64url strings (32 random bytes). */
const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function isActive(page: Pick<ReviewPageRow, "expires_at" | "revoked_at">): boolean {
  if (page.revoked_at) return false;
  if (page.expires_at && new Date(page.expires_at).getTime() <= Date.now()) return false;
  return true;
}

/**
 * Resolve a URL token to its review page. Returns null for a malformed,
 * unknown, revoked or expired token — callers must not reveal which.
 */
export async function getPageByToken(token: string): Promise<ReviewPageRow | null> {
  if (!TOKEN_RE.test(token)) return null;
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("review_pages")
    .select("id, slug, reviewer_name, content, expires_at, revoked_at, created_at")
    .eq("token_hash", hashToken(token))
    .maybeSingle();
  if (error || !data) return null;
  const page = data as ReviewPageRow;
  return isActive(page) ? page : null;
}

export async function getResponse(pageId: string): Promise<ReviewResponseRow> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("review_responses")
    .select("state, updated_at, submitted_at")
    .eq("page_id", pageId)
    .maybeSingle();
  if (!data) return { state: EMPTY_STATE, updated_at: "", submitted_at: null };
  return {
    state: parseReviewState(data.state) ?? EMPTY_STATE,
    updated_at: data.updated_at,
    submitted_at: data.submitted_at,
  };
}

const NO_STORE = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
};

export function reviewJson(body: unknown, status = 200) {
  return Response.json(body, { status, headers: NO_STORE });
}

/**
 * Read + validate a `{ state }` body. Enforces the size cap on the raw text
 * before parsing so an oversized payload is never JSON-parsed.
 */
export async function readStateBody(
  request: Request
): Promise<{ state: ReviewState } | { error: Response }> {
  const len = Number(request.headers.get("content-length") || 0);
  if (len > MAX_STATE_BYTES) return { error: reviewJson({ error: "Too large" }, 413) };
  const raw = await request.text();
  if (Buffer.byteLength(raw, "utf8") > MAX_STATE_BYTES) {
    return { error: reviewJson({ error: "Too large" }, 413) };
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return { error: reviewJson({ error: "Invalid JSON" }, 400) };
  }
  const state = parseReviewState((body as { state?: unknown })?.state);
  if (!state) return { error: reviewJson({ error: "Invalid state" }, 400) };
  return { state };
}

/** Upsert the reviewer's state. Content is never writable from here. */
export async function saveState(
  pageId: string,
  state: ReviewState,
  opts: { submit?: boolean } = {}
): Promise<{ updatedAt: string; submittedAt: string | null } | null> {
  const admin = createAdminClient();
  const now = new Date().toISOString();
  const row: Record<string, unknown> = { page_id: pageId, state, updated_at: now };
  if (opts.submit) row.submitted_at = now;
  const { data, error } = await admin
    .from("review_responses")
    .upsert(row, { onConflict: "page_id" })
    .select("updated_at, submitted_at")
    .single();
  if (error || !data) {
    console.error("[review] save failed:", error?.message);
    return null;
  }
  return { updatedAt: data.updated_at, submittedAt: data.submitted_at };
}
