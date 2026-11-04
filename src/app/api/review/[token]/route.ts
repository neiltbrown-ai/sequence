import { clientIp, enforceRateLimit } from "@/lib/rate-limit";
import { getPageByToken, readStateBody, reviewJson, saveState } from "@/lib/review/server";

export const dynamic = "force-dynamic";

/**
 * Autosave the reviewer's verdicts + notes for a private review page.
 * The token is the only credential; an invalid/revoked/expired token gets a
 * plain 404 with no hint as to which.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  // Autosave fires on a debounce, so allow a generous burst per IP.
  const limited = await enforceRateLimit({
    key: `review:save:${clientIp(request)}`,
    limit: 240,
    windowSeconds: 600,
  });
  if (limited) return limited;

  const { token } = await params;
  const page = await getPageByToken(token);
  if (!page) return reviewJson({ error: "Not found" }, 404);

  const parsed = await readStateBody(request);
  if ("error" in parsed) return parsed.error;

  const saved = await saveState(page.id, parsed.state);
  if (!saved) return reviewJson({ error: "Save failed" }, 500);
  return reviewJson({ ok: true, updatedAt: saved.updatedAt });
}
