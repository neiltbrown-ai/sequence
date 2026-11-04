import Link from "next/link";
import { notFound } from "next/navigation";
import { getReview, reviewStatus } from "@/lib/review/admin";
import { countPrompts, countReviewed, reviewToMarkdown, topicPrompts } from "@/lib/review/types";
import ReviewAdminActions from "@/components/admin/reviews/review-admin-actions";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

function fmt(iso: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

const VERDICT_CLASS = { keep: "active", soften: "expiring", cut: "failed" } as const;

export default async function AdminReviewDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const r = await getReview(id);
  if (!r) notFound();

  const status = reviewStatus(r);
  const total = countPrompts(r.content);
  const done = countReviewed(r.content, r.state);
  const tally = { keep: 0, soften: 0, cut: 0 };
  for (const t of r.content.topics)
    for (const p of topicPrompts(t)) {
      const v = r.state.prompts[p.id]?.verdict;
      if (v) tally[v]++;
    }

  return (
    <>
      <div className="adm-header">
        <Link href="/admin/reviews" className="adm-section-link">
          ← All reviews
        </Link>
        <h1 className="adm-title" style={{ marginTop: 12 }}>
          {r.reviewer_name}
        </h1>
        <p className="adm-subtitle">
          <span className={`adm-status ${status === "active" ? "active" : status === "expired" ? "expired" : "inactive"}`}>
            {status}
          </span>{" "}
          · {r.slug} · Expires {r.expires_at ? fmt(r.expires_at) : "never"}
        </p>
      </div>

      <div className="adm-metrics">
        <div className="adm-stat">
          <div className="adm-stat-label">Marked</div>
          <div className="adm-stat-value">
            {done}/{total}
          </div>
          <div className="adm-stat-change">
            {tally.keep} keep · {tally.soften} soften · {tally.cut} cut
          </div>
        </div>
        <div className="adm-stat">
          <div className="adm-stat-label">Last saved</div>
          <div className="adm-stat-value" style={{ fontSize: 20 }}>{fmt(r.updated_at)}</div>
        </div>
        <div className="adm-stat">
          <div className="adm-stat-label">Submitted</div>
          <div className="adm-stat-value" style={{ fontSize: 20 }}>{fmt(r.submitted_at)}</div>
        </div>
        <div className="adm-stat">
          <div className="adm-stat-label">Created</div>
          <div className="adm-stat-value" style={{ fontSize: 20 }}>{fmt(r.created_at)}</div>
        </div>
      </div>

      <ReviewAdminActions
        id={r.id}
        status={status}
        markdown={reviewToMarkdown(r.content, r.state, r.reviewer_name)}
      />

      <div className="adm-section">
        <div className="adm-section-head">
          <span className="adm-section-title">Where I most need your read</span>
        </div>
        {r.content.asks.map((a) => (
          <div key={a.id} className="adm-rv-item">
            <div className="adm-rv-q">{a.text}</div>
            <div className={`adm-rv-note${r.state.asks[a.id]?.trim() ? "" : " is-empty"}`}>
              {r.state.asks[a.id]?.trim() || "No answer"}
            </div>
          </div>
        ))}
      </div>

      {r.content.topics.map((t) => {
        const ps = topicPrompts(t);
        const marked = ps.filter((p) => r.state.prompts[p.id]?.verdict).length;
        const general = r.state.topics[t.id]?.trim();
        return (
          <div key={t.id} className="adm-section">
            <div className="adm-section-head">
              <span className="adm-section-title">
                {t.label}: {t.title}
              </span>
              <span className="adm-section-link">
                {marked}/{ps.length} marked
              </span>
            </div>
            {ps.map((p) => {
              const s = r.state.prompts[p.id];
              const note = s?.note?.trim();
              return (
                <div key={p.id} className={`adm-rv-item${s?.verdict || note ? "" : " is-unmarked"}`}>
                  <div className="adm-rv-row">
                    <span className="adm-rv-verdict">
                      {s?.verdict ? (
                        <span className={`adm-status ${VERDICT_CLASS[s.verdict]}`}>{s.verdict}</span>
                      ) : (
                        <span className="adm-status inactive">—</span>
                      )}
                    </span>
                    <span className="adm-rv-q">{p.text}</span>
                  </div>
                  {note && <div className="adm-rv-note">{note}</div>}
                </div>
              );
            })}
            {general && (
              <div className="adm-rv-item">
                <div className="adm-rv-q adm-rv-general">Anything else on {t.title}</div>
                <div className="adm-rv-note">{general}</div>
              </div>
            )}
          </div>
        );
      })}
      <div style={{ height: 80 }} />
    </>
  );
}
