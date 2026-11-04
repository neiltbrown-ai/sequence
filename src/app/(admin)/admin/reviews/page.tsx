import Link from "next/link";
import { listReviews, reviewStatus } from "@/lib/review/admin";
import { countPrompts, countReviewed } from "@/lib/review/types";

// Auth-gated (middleware: /admin requires role=admin) + calls createAdminClient().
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

export default async function AdminReviewsPage() {
  const reviews = await listReviews();

  return (
    <>
      <div className="adm-header">
        <h1 className="adm-title">Reviews</h1>
        <p className="adm-subtitle">
          Private review pages. Content is seeded with <code>scripts/seed-review.ts</code>.
        </p>
      </div>

      <div className="adm-section">
        <div className="adm-section-head">
          <span className="adm-section-title">
            All pages <span className="adm-section-count">{reviews.length}</span>
          </span>
        </div>
        {reviews.length === 0 ? (
          <p className="adm-subtitle">No review pages yet.</p>
        ) : (
          <div className="adm-table-wrap">
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Reviewer</th>
                  <th>Status</th>
                  <th>Progress</th>
                  <th>Last saved</th>
                  <th>Submitted</th>
                  <th>Expires</th>
                </tr>
              </thead>
              <tbody>
                {reviews.map((r) => {
                  const status = reviewStatus(r);
                  return (
                    <tr key={r.id}>
                      <td className="adm-name">
                        <Link href={`/admin/reviews/${r.id}`}>{r.reviewer_name}</Link>
                        <div style={{ fontWeight: 400, color: "var(--light)", fontSize: 12 }}>{r.slug}</div>
                      </td>
                      <td>
                        <span className={`adm-status ${status === "active" ? "active" : status === "expired" ? "expired" : "inactive"}`}>
                          {status}
                        </span>
                      </td>
                      <td>
                        {countReviewed(r.content, r.state)}/{countPrompts(r.content)}
                      </td>
                      <td>{fmt(r.updated_at)}</td>
                      <td>{fmt(r.submitted_at)}</td>
                      <td>{r.expires_at ? fmt(r.expires_at) : "Never"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
