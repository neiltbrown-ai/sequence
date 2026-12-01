/**
 * Paths that must never reach any analytics provider. Private review pages
 * carry a secret token in the URL, so even a pageview would leak it. The RA
 * tracker is private working material (admin only), also kept out.
 */
const PRIVATE_PREFIXES = ["/review/", "/api/review/", "/admin/ra", "/api/admin/ra"];

export function isPrivatePath(pathOrUrl: string | null | undefined): boolean {
  if (!pathOrUrl) return false;
  let path = pathOrUrl;
  try {
    path = new URL(pathOrUrl, "http://x").pathname;
  } catch {
    // treat as a bare path
  }
  return path === "/review" || PRIVATE_PREFIXES.some((p) => path.startsWith(p));
}
