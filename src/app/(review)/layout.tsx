import "./review.css";

/**
 * Layout for private, token-gated review pages.
 *
 * Deliberately NOT under (public): that layout mounts PostHog, the site nav,
 * footer and custom cursor. Review pages carry no analytics and no links out.
 * Vercel Analytics + Speed Insights (root layout) skip /review paths — see
 * src/lib/analytics/private-paths.ts.
 */
export default function ReviewLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <div className="grid-overlay" aria-hidden="true">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="grid-col" />
        ))}
      </div>
      <main style={{ position: "relative", zIndex: 1 }}>{children}</main>
    </>
  );
}
