import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/supabase/admin";
import { parseMutation } from "@/lib/ra-tracker/types";

export const dynamic = "force-dynamic";

const HEADERS = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: HEADERS });

/**
 * Writes for the RA tracker (/admin/ra). Admin only. Catalog content and the
 * open items' text are never writable here — they come from the import and
 * sync scripts.
 */
export async function POST(request: Request) {
  const auth = await requireAdmin();
  if (auth.error) return auth.error;
  const db = auth.admin;

  const raw = await request.text();
  if (raw.length > 50_000) return json({ error: "Too large" }, 413);
  let m;
  try {
    m = parseMutation(JSON.parse(raw));
  } catch {
    return json({ error: "Invalid request" }, 400);
  }

  const now = new Date().toISOString();
  let res: { error: { message: string } | null; data?: unknown };

  switch (m.op) {
    case "state":
      res = await db
        .from("ra_tracker_state")
        .upsert({ item_id: m.itemId, ...m.patch, updated_at: now }, { onConflict: "item_id" });
      break;
    case "open.status":
      res = await db.from("ra_tracker_open_items").update({ status: m.status, updated_at: now }).eq("id", m.id);
      break;
    case "session.add": {
      const { count } = await db.from("ra_tracker_sessions").select("id", { count: "exact", head: true });
      res = await db
        .from("ra_tracker_sessions")
        .insert({ label: `Session ${(count ?? 0) + 1}`, ord: Date.now() })
        .select("id, label, date, topics, steps, ord")
        .single();
      break;
    }
    case "session.update":
      res = await db.from("ra_tracker_sessions").update(m.patch).eq("id", m.id);
      break;
    case "session.delete":
      // Unassign prompts first so they don't point at a missing session.
      await db.from("ra_tracker_state").update({ session_id: null }).eq("session_id", m.id);
      res = await db.from("ra_tracker_sessions").delete().eq("id", m.id);
      break;
    case "confirm.add":
      res = await db
        .from("ra_tracker_confirmations")
        .insert({ text: m.text, session_id: m.session_id, ord: Date.now() })
        .select("id, text, session_id, status, ord")
        .single();
      break;
    case "confirm.update":
      res = await db.from("ra_tracker_confirmations").update(m.patch).eq("id", m.id);
      break;
    case "confirm.delete":
      res = await db.from("ra_tracker_confirmations").delete().eq("id", m.id);
      break;
  }

  if (res.error) {
    console.error("[admin/ra] write failed:", res.error.message);
    return json({ error: "Save failed" }, 500);
  }
  return json({ ok: true, row: res.data ?? null });
}
