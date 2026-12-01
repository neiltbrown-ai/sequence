/**
 * Import the RA conversation tracker (/admin/ra) into Supabase.
 *
 * Reads an export of the old claude.ai artifact's database plus a local config
 * — both under gitignored .review-content/ (the repo is public; the script
 * refuses tracked paths) — and writes the ra_tracker_* tables.
 *
 * Usage:
 *   npx tsx scripts/ra-tracker-import.ts [--export <dir>] [--config <file>] [--dry-run]
 *
 *   --export  Default .review-content/ra-tracker-export. Layout:
 *               config/catalog.json      topics, prep, conflicts, open
 *               state/<id>.json          { status?, session?, note?, done? }
 *               sessions/<id>.json       { label, date, topics, steps, ord }
 *               confirmations/<id>.json  { text, session, status, ord }
 *   --config  Default .review-content/ra-tracker-config.json:
 *               { owners, steps, reviewSlug,
 *                 reconcile: { addFromReview[], parkDropped, syncTextFromReview } }
 *   --rewrites Default .review-content/ra-tracker-rewrites.json (optional):
 *               { rewrites: { <promptId>: { text, why? } } }
 *
 * Safe to re-run. The catalog is replaced every run (so editing catalog.json
 * and re-running updates topics and prompts). State, sessions, confirmations
 * and open items are only INSERTED when missing — work done in /admin/ra is
 * never overwritten.
 *
 * Reconciling with the review page (config.reviewSlug):
 *   - ids in reconcile.addFromReview that the catalog lacks are copied in from
 *     the review page, in the same topic + group, after the same neighbour.
 *   - with reconcile.parkDropped, tracker prompts no longer on the review page
 *     get status "Parked" (only if they have no state yet).
 *   - with reconcile.syncTextFromReview, every shared prompt takes its text
 *     from the review page (the reviewed wording wins). A "sent ahead" flag
 *     there is added to the tracker, but a tracker flag is never removed.
 *
 * Rewrites are applied last. Each rewritten prompt keeps the wording it
 * replaced in `was`, so the tracker can show what changed.
 */

import { readdirSync, existsSync } from "fs";
import { join } from "path";
import { arg, fail, readJson, serviceClient, assertNotTracked } from "./lib/private-content";
import type { Catalog, CatalogTopic } from "../src/lib/ra-tracker/types";
import { PROMPT_STATUSES, OPEN_STATUSES, CONFIRM_STATUSES, ID_RE } from "../src/lib/ra-tracker/types";
import type { ReviewContent } from "../src/lib/review/types";

type ExportCatalog = Omit<Catalog, "owners" | "steps" | "reviewSlug"> & {
  open: { id: string; own: string; text: string; gate?: boolean; topic?: string }[];
};
type Config = {
  owners: string[];
  steps: [string, string][];
  reviewSlug?: string;
  reconcile?: { addFromReview?: string[]; parkDropped?: boolean; syncTextFromReview?: boolean };
};
type Rewrites = { rewrites?: Record<string, { text: string; why?: string }> };

function readDir<T>(dir: string): { id: string; data: T }[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => ({ id: f.slice(0, -5), data: readJson<T>(join(dir, f)) }));
}

function promptIds(topics: { groups: { prompts: { id: string }[] }[] }[]) {
  return topics.flatMap((t) => t.groups.flatMap((g) => g.prompts.map((p) => p.id)));
}

/** Copy a review-page prompt into the matching tracker topic + group. */
function addFromReview(topics: CatalogTopic[], review: ReviewContent, pid: string): string {
  const sorted = [...topics].sort((a, b) => a.n - b.n);
  for (let ti = 0; ti < review.topics.length; ti++) {
    const rt = review.topics[ti];
    for (let gi = 0; gi < rt.groups.length; gi++) {
      const rg = rt.groups[gi];
      const pi = rg.prompts.findIndex((p) => p.id === pid);
      if (pi === -1) continue;
      const tt = sorted[ti];
      if (!tt) fail(`No tracker topic at position ${ti} for ${pid}`);
      const tg = tt.groups.find((g) => (g.name || "") === (rg.name || "")) ?? tt.groups[gi];
      if (!tg) fail(`No matching group in tracker topic ${tt.n} for ${pid}`);
      const rp = rg.prompts[pi];
      const prev = pi > 0 ? rg.prompts[pi - 1].id : null;
      const at = prev ? tg.prompts.findIndex((p) => p.id === prev) + 1 : 0;
      tg.prompts.splice(at > 0 ? at : prev ? tg.prompts.length : 0, 0, {
        id: rp.id,
        text: rp.text,
        ...(rp.sentAhead ? { adv: true } : {}),
      });
      return `topic ${tt.n}, group #${tt.groups.indexOf(tg) + 1}, position ${tg.prompts.findIndex((p) => p.id === pid) + 1}`;
    }
  }
  fail(`${pid} is not on the review page`);
}

async function main() {
  const exportDir = arg("--export") ?? ".review-content/ra-tracker-export";
  const configFile = arg("--config") ?? ".review-content/ra-tracker-config.json";
  const dry = process.argv.includes("--dry-run");
  assertNotTracked(exportDir);

  const cfg = readJson<Config>(configFile);
  if (!Array.isArray(cfg.owners) || !cfg.owners.length) fail("config.owners is required");
  if (!Array.isArray(cfg.steps) || !cfg.steps.every((s) => ID_RE.test(s[0]) && s[1])) fail("config.steps must be [key, label][]");

  const exp = readJson<ExportCatalog>(join(exportDir, "config", "catalog.json"));
  if (!Array.isArray(exp.topics) || !Array.isArray(exp.prep) || !Array.isArray(exp.conflicts) || !Array.isArray(exp.open)) {
    fail("catalog.json needs topics, prep, conflicts, open");
  }
  const topics: CatalogTopic[] = JSON.parse(JSON.stringify(exp.topics));

  const db = serviceClient();

  // ---- Reconcile against the review page ----
  let reviewIds: string[] | null = null;
  if (cfg.reviewSlug) {
    const { data, error } = await db.from("review_pages").select("content").eq("slug", cfg.reviewSlug).maybeSingle();
    if (error) fail(error.message);
    if (!data) console.warn(`! Review page "${cfg.reviewSlug}" not found — skipping reconcile`);
    else {
      const review = data.content as ReviewContent;
      for (const pid of cfg.reconcile?.addFromReview ?? []) {
        if (promptIds(topics).includes(pid)) {
          console.log(`  ${pid} already in catalog`);
          continue;
        }
        console.log(`+ Added ${pid} from review page at ${addFromReview(topics, review, pid)}`);
      }
      reviewIds = promptIds(review.topics);

      if (cfg.reconcile?.syncTextFromReview) {
        const byId = new Map(review.topics.flatMap((t) => t.groups.flatMap((g) => g.prompts.map((p) => [p.id, p]))));
        let changed = 0;
        for (const t of topics)
          for (const g of t.groups)
            for (const p of g.prompts) {
              const r = byId.get(p.id);
              if (!r) continue;
              if (r.text !== p.text || (r.sentAhead && !p.adv)) changed++;
              p.text = r.text;
              // "Sent ahead" is the tracker's own record: add it, never remove it.
              if (r.sentAhead) p.adv = true;
            }
        console.log(`~ Synced text from review page (${changed} prompt${changed === 1 ? "" : "s"} changed)`);
      }
    }
  }

  // ---- Rewrites (local, gitignored) ----
  const rewritesFile = arg("--rewrites") ?? ".review-content/ra-tracker-rewrites.json";
  if (existsSync(rewritesFile)) {
    const rw = readJson<Rewrites>(rewritesFile).rewrites ?? {};
    const all = topics.flatMap((t) => t.groups.flatMap((g) => g.prompts));
    const unknown = Object.keys(rw).filter((id) => !all.some((p) => p.id === id));
    if (unknown.length) fail(`Rewrites for unknown prompt ids: ${unknown.join(", ")}`);
    for (const p of all) {
      const r = rw[p.id];
      if (!r) continue;
      if (!r.text?.trim()) fail(`Rewrite for ${p.id} has no text`);
      if (r.text !== p.text) {
        p.was = p.text;
        p.text = r.text;
      }
    }
    console.log(`~ Applied ${Object.keys(rw).length} rewrites from ${rewritesFile}`);
  }

  const ids = promptIds(topics);
  const dupes = ids.filter((x, i) => ids.indexOf(x) !== i);
  if (dupes.length) fail(`Duplicate prompt ids: ${dupes.join(", ")}`);
  const bad = [...ids, ...exp.prep.map((p) => p.id), ...exp.open.map((o) => o.id)].filter((x) => !ID_RE.test(x));
  if (bad.length) fail(`Ids must match ${ID_RE}: ${bad.join(", ")}`);
  const dropped = reviewIds ? ids.filter((x) => !reviewIds!.includes(x)) : [];
  const unknownOwners = exp.open.filter((o) => !cfg.owners.includes(o.own)).map((o) => o.id);
  if (unknownOwners.length) fail(`Open items with an owner not in config.owners: ${unknownOwners.join(", ")}`);

  const catalog: Catalog = {
    owners: cfg.owners,
    steps: cfg.steps,
    reviewSlug: cfg.reviewSlug,
    topics,
    prep: exp.prep,
    conflicts: exp.conflicts,
  };

  // ---- Rows ----
  type S = { status?: string; session?: string; note?: string; done?: boolean };
  const stateDocs = readDir<S>(join(exportDir, "state"));
  const stateRows = stateDocs
    .filter((d) => !exp.open.some((o) => o.id === d.id)) // open-item status lives on the item
    .map(({ id, data }) => ({
      item_id: id,
      status: data.status && (PROMPT_STATUSES as readonly string[]).includes(data.status) ? data.status : null,
      session_id: data.session || null,
      note: data.note || null,
      done: !!data.done,
    }));
  if (cfg.reconcile?.parkDropped) {
    for (const pid of dropped) {
      if (!stateRows.some((r) => r.item_id === pid)) {
        stateRows.push({ item_id: pid, status: "Parked", session_id: null, note: null, done: false });
      }
    }
  }

  type Se = { label?: string; date?: string; topics?: string[]; steps?: Record<string, boolean>; ord?: number };
  const sessionRows = readDir<Se>(join(exportDir, "sessions")).map(({ id, data }) => ({
    id,
    label: data.label ?? "",
    date: data.date || null,
    topics: data.topics ?? [],
    steps: data.steps ?? {},
    ord: data.ord ?? 0,
  }));

  type Co = { text: string; session?: string; status?: string; ord?: number };
  const confirmRows = readDir<Co>(join(exportDir, "confirmations")).map(({ id, data }) => ({
    id,
    text: data.text,
    session_id: data.session || null,
    status: data.status && (CONFIRM_STATUSES as readonly string[]).includes(data.status) ? data.status : "Drafted",
    ord: data.ord ?? 0,
  }));

  const openRows = exp.open.map((o, i) => {
    const st = stateDocs.find((d) => d.id === o.id)?.data.status;
    return {
      id: o.id,
      owner: o.own,
      label: o.text,
      gate: !!o.gate,
      topic: o.topic || null,
      status: st && (OPEN_STATUSES as readonly string[]).includes(st) ? st : "Open",
      sort: i,
    };
  });

  console.log(
    `Catalog: ${topics.length} topics, ${ids.length} prompts, ${exp.prep.length} prep, ${exp.conflicts.length} conflicts\n` +
      `Rows: ${stateRows.length} state, ${sessionRows.length} sessions, ${confirmRows.length} confirmations, ${openRows.length} open items`
  );
  if (dropped.length) console.log(`Not on the review page (${cfg.reconcile?.parkDropped ? "parked if untouched" : "left as is"}): ${dropped.join(", ")}`);
  if (dry) {
    console.log("Dry run — nothing written.");
    return;
  }

  const { error: cErr } = await db
    .from("ra_tracker_catalog")
    .upsert({ id: "main", content: catalog, updated_at: new Date().toISOString() });
  if (cErr) fail(`catalog: ${cErr.message}`);

  const insertMissing = async (table: string, rows: Record<string, unknown>[], key: string) => {
    if (!rows.length) return 0;
    const { data, error } = await db
      .from(table)
      .upsert(rows, { onConflict: key, ignoreDuplicates: true })
      .select(key);
    if (error) fail(`${table}: ${error.message}`);
    return data?.length ?? 0;
  };
  // Sessions before confirmations (FK).
  const n1 = await insertMissing("ra_tracker_sessions", sessionRows, "id");
  const n2 = await insertMissing("ra_tracker_confirmations", confirmRows, "id");
  const n3 = await insertMissing("ra_tracker_state", stateRows, "item_id");
  const n4 = await insertMissing("ra_tracker_open_items", openRows, "id");
  console.log(`✓ Catalog written. Inserted ${n1} sessions, ${n2} confirmations, ${n3} state rows, ${n4} open items (existing rows kept).`);
  console.log("  Next: npx tsx scripts/ra-sync-open-items.ts  (pulls question + blocks text from open-questions.md)");
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
