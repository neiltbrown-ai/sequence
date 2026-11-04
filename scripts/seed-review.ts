/**
 * Seed (or update) a private review page at /review/[token].
 *
 * Content lives ONLY in Supabase. The input JSON must sit somewhere git
 * ignores — by convention `.review-content/<slug>.json` — because the repo
 * is public. The script refuses a file inside the repo that git would track.
 *
 * Usage:
 *   npx tsx scripts/seed-review.ts .review-content/<slug>.json
 *       Create the page (prints the full URL ONCE — only the token's SHA-256
 *       hash is stored) or, if the slug exists, update its content and keep
 *       the existing link working.
 *   npx tsx scripts/seed-review.ts .review-content/<slug>.json --rotate
 *       Same, but issue a new token (the old link stops working).
 *   npx tsx scripts/seed-review.ts --delete <slug>
 *       Delete the page and its response.
 *
 * Options:
 *   --base-url <url>      Default: NEXT_PUBLIC_APP_URL or https://www.insequence.so
 *   --expires-days <n>    Default 30 (new pages and --rotate only). 0 = no expiry.
 *
 * Input JSON: { "slug": "...", "reviewerName": "...", "content": ReviewContent }
 * See src/lib/review/types.ts for the ReviewContent shape. Prompt / topic / ask
 * ids must be stable across edits — they key the reviewer's saved notes.
 *
 * Requires NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local.
 */

import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "fs";
import { createHash, randomBytes } from "crypto";
import { execFileSync } from "child_process";
import { resolve, relative } from "path";
import type { ReviewContent } from "../src/lib/review/types";

function loadEnvFile(path: string) {
  try {
    for (const line of readFileSync(path, "utf-8").split("\n")) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const i = t.indexOf("=");
      if (i === -1) continue;
      const key = t.slice(0, i).trim();
      let val = t.slice(i + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) process.env[key] = val;
    }
  } catch {
    // missing file is fine
  }
}

function fail(msg: string): never {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function validateContent(c: ReviewContent) {
  if (!c?.intro?.title || typeof c.intro.lede !== "string") fail("content.intro needs title + lede");
  if (!c.frame?.quote || !Array.isArray(c.frame.points)) fail("content.frame needs quote + points");
  if (!Array.isArray(c.asks) || !Array.isArray(c.topics)) fail("content.asks / content.topics must be arrays");

  const seen = new Set<string>();
  const check = (kind: string, id: string) => {
    if (!ID_RE.test(id)) fail(`${kind} id "${id}" must match ${ID_RE}`);
    const key = `${kind}:${id}`;
    if (seen.has(key)) fail(`duplicate ${kind} id "${id}"`);
    seen.add(key);
  };
  for (const a of c.asks) {
    check("ask", a.id);
    if (!a.text) fail(`ask ${a.id} has no text`);
  }
  let prompts = 0;
  for (const t of c.topics) {
    check("topic", t.id);
    if (!t.title || !t.label) fail(`topic ${t.id} needs title + label`);
    for (const g of t.groups) {
      for (const p of g.prompts) {
        check("prompt", p.id);
        if (!p.text) fail(`prompt ${p.id} has no text`);
        prompts++;
      }
    }
  }
  return prompts;
}

function assertNotTracked(file: string) {
  const abs = resolve(file);
  const rel = relative(process.cwd(), abs);
  if (rel.startsWith("..")) return; // outside the repo — fine
  try {
    execFileSync("git", ["check-ignore", "-q", rel], { stdio: "ignore" });
  } catch {
    fail(
      `${rel} is inside the repo and NOT gitignored. The repo is public — move it to .review-content/.`
    );
  }
}

async function main() {
  loadEnvFile(".env.local");
  loadEnvFile(".env");

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) fail("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  const del = arg("--delete");
  if (del) {
    const { error, count } = await db
      .from("review_pages")
      .delete({ count: "exact" })
      .eq("slug", del);
    if (error) fail(error.message);
    console.log(count ? `✓ Deleted review page "${del}"` : `No review page "${del}"`);
    return;
  }

  const file = process.argv[2];
  if (!file || file.startsWith("--")) fail("Pass the content JSON path as the first argument");
  assertNotTracked(file);

  let input: { slug?: string; reviewerName?: string; content?: ReviewContent };
  try {
    input = JSON.parse(readFileSync(file, "utf-8"));
  } catch (e) {
    fail(`Could not read ${file}: ${(e as Error).message}`);
  }
  const { slug, reviewerName, content } = input;
  if (!slug || !/^[a-z0-9-]{1,64}$/.test(slug)) fail("slug must be lowercase letters, digits, hyphens");
  if (!reviewerName) fail("reviewerName is required");
  const promptCount = validateContent(content as ReviewContent);

  const rotate = process.argv.includes("--rotate");
  const days = Number(arg("--expires-days") ?? 30);
  if (!Number.isFinite(days) || days < 0) fail("--expires-days must be a number ≥ 0");
  const expiresAt = days === 0 ? null : new Date(Date.now() + days * 86_400_000).toISOString();
  const baseUrl = (arg("--base-url") || process.env.NEXT_PUBLIC_APP_URL || "https://www.insequence.so").replace(/\/$/, "");

  const { data: existing, error: findErr } = await db
    .from("review_pages")
    .select("id")
    .eq("slug", slug)
    .maybeSingle();
  if (findErr) fail(findErr.message);

  let token: string | null = null;
  if (existing) {
    const patch: Record<string, unknown> = { content, reviewer_name: reviewerName };
    if (rotate) {
      token = randomBytes(32).toString("base64url");
      patch.token_hash = createHash("sha256").update(token).digest("hex");
      patch.expires_at = expiresAt;
      patch.revoked_at = null;
    }
    const { error } = await db.from("review_pages").update(patch).eq("id", existing.id);
    if (error) fail(error.message);
    console.log(`✓ Updated "${slug}" (${promptCount} prompts). Saved notes are kept by prompt id.`);
    if (!rotate) console.log("  The existing link still works. Use --rotate to issue a new one.");
  } else {
    token = randomBytes(32).toString("base64url");
    const { error } = await db.from("review_pages").insert({
      slug,
      reviewer_name: reviewerName,
      token_hash: createHash("sha256").update(token).digest("hex"),
      content,
      expires_at: expiresAt,
    });
    if (error) fail(error.message);
    console.log(`✓ Created "${slug}" (${promptCount} prompts).`);
  }

  if (token) {
    console.log("");
    console.log("  Link (shown once — only its hash is stored):");
    console.log(`  ${baseUrl}/review/${token}`);
    console.log(expiresAt ? `  Expires ${expiresAt.slice(0, 10)}` : "  No expiry");
  }
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
