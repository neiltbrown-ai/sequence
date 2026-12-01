import { loadTracker } from "@/lib/ra-tracker/server";
import RaTracker from "@/components/admin/ra-tracker/ra-tracker";

// Auth-gated (middleware: /admin requires role=admin) + calls createAdminClient().
// Private working notes: no indexing, no analytics (see lib/analytics/private-paths).
export const dynamic = "force-dynamic";
export const metadata = { title: "RA Tracker", robots: { index: false, follow: false } };

export default async function AdminRaTrackerPage() {
  const data = await loadTracker();

  if (!data.catalog) {
    return (
      <>
        <div className="adm-header">
          <h1 className="adm-title">RA Tracker</h1>
        </div>
        <p className="adm-subtitle" style={{ marginTop: 24 }}>
          Nothing loaded yet. Apply migration <code>00022_ra_tracker.sql</code>, then run{" "}
          <code>npx tsx scripts/ra-tracker-import.ts</code> and <code>npx tsx scripts/ra-sync-open-items.ts</code>.
        </p>
      </>
    );
  }

  return <RaTracker initial={data} />;
}
