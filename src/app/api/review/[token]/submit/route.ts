import { clientIp, enforceRateLimit } from "@/lib/rate-limit";
import { getPageByToken, readStateBody, reviewJson, saveState } from "@/lib/review/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendEmail } from "@/lib/email/send";
import { getAppUrl } from "@/lib/app-url";

export const dynamic = "force-dynamic";

/**
 * Who hears about a submission: REVIEW_NOTIFY_EMAIL if set, otherwise every
 * admin profile. Kept out of source so no personal address lands in the repo.
 */
async function notifyRecipients(): Promise<string[]> {
  const explicit = process.env.REVIEW_NOTIFY_EMAIL?.trim();
  if (explicit) return explicit.split(",").map((s) => s.trim()).filter(Boolean);
  const admin = createAdminClient();
  const { data } = await admin.from("profiles").select("email").eq("role", "admin");
  return (data ?? []).map((r) => r.email as string | null).filter((e): e is string => !!e);
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/**
 * Save the final state and mark it submitted. Resubmitting is allowed.
 * The notification email carries no question text and none of the notes —
 * only that a submission happened and a link to the admin page.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  const limited = await enforceRateLimit({
    key: `review:submit:${clientIp(request)}`,
    limit: 10,
    windowSeconds: 600,
  });
  if (limited) return limited;

  const { token } = await params;
  const page = await getPageByToken(token);
  if (!page) return reviewJson({ error: "Not found" }, 404);

  const parsed = await readStateBody(request);
  if ("error" in parsed) return parsed.error;

  const saved = await saveState(page.id, parsed.state, { submit: true });
  if (!saved) return reviewJson({ error: "Save failed" }, 500);

  try {
    const to = await notifyRecipients();
    const link = `${getAppUrl()}/admin/reviews/${page.id}`;
    const name = escapeHtml(page.reviewer_name);
    for (const addr of to) {
      await sendEmail({
        to: addr,
        subject: `${page.reviewer_name} sent their review notes`,
        html: `<p>${name} just sent their notes.</p><p><a href="${link}">Read them in admin</a></p>`,
      });
    }
  } catch (err) {
    // The submission is saved; a failed notification must not fail it.
    console.error("[review] notify failed:", err);
  }

  return reviewJson({ ok: true, updatedAt: saved.updatedAt, submittedAt: saved.submittedAt });
}
