"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { isAnalyticsOptedOut, syncOptOutFromQuery } from "@/lib/analytics/opt-out";
import { isPrivatePath } from "@/lib/analytics/private-paths";

/**
 * Vercel Web Analytics + Speed Insights with a per-browser opt-out.
 *
 * Rendered from the ROOT layout, so it covers every route (including the
 * portal, where PostHog is not mounted). `beforeSend` runs client-side at send
 * time and drops the event when this browser has opted out. We also sync the
 * `?analytics=off|on` query param here on mount so the toggle works site-wide.
 *
 * Private paths (/review/[token]) get NOTHING: the components don't mount, and
 * `beforeSend` also drops any event whose URL is private, in case a visitor
 * navigates there client-side after the scripts loaded elsewhere.
 */
export default function VercelAnalytics() {
  const pathname = usePathname();

  useEffect(() => {
    syncOptOutFromQuery(window.location.search);
  }, []);

  if (isPrivatePath(pathname)) return null;

  return (
    <>
      <Analytics
        beforeSend={(event) =>
          isAnalyticsOptedOut() || isPrivatePath(event.url) ? null : event
        }
      />
      <SpeedInsights beforeSend={(event) => (isPrivatePath(event.url) ? null : event)} />
    </>
  );
}
