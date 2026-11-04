import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/**
 * Admin controls for a review page's link: revoke, restore, extend 30 days.
 * Content is never edited here — reseed with scripts/seed-review.ts.
 */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin();
  if (auth.error) return auth.error;
  const { admin } = auth;

  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const body = (await request.json().catch(() => null)) as { action?: string } | null;
  const action = body?.action;

  let patch: Record<string, unknown>;
  if (action === "revoke") {
    patch = { revoked_at: new Date().toISOString() };
  } else if (action === "restore") {
    patch = { revoked_at: null };
  } else if (action === "extend") {
    const { data } = await admin
      .from("review_pages")
      .select("expires_at")
      .eq("id", id)
      .maybeSingle();
    if (!data) return NextResponse.json({ error: "Not found" }, { status: 404 });
    // No expiry set — nothing to extend (don't turn "never" into 30 days).
    if (!data.expires_at) return NextResponse.json({ ok: true });
    // Extend from whichever is later: now, or the current expiry.
    const base = Math.max(Date.now(), data.expires_at ? new Date(data.expires_at).getTime() : 0);
    patch = { expires_at: new Date(base + 30 * 86_400_000).toISOString() };
  } else {
    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  }

  const { error } = await admin.from("review_pages").update(patch).eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
