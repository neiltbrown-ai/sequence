/**
 * One-way sync: open-questions.md (RA context repo, the master) → the
 * ra_tracker_open_items table behind /admin/ra's "Open items" view.
 *
 * Usage:
 *   npx tsx scripts/ra-sync-open-items.ts [path/to/open-questions.md] [--config <file>] [--dry-run]
 *
 * The path defaults to config.openQuestionsPath in
 * .review-content/ra-tracker-config.json (gitignored). The file must sit
 * outside this repo or be gitignored.
 *
 * Parses each "## <heading>" section (mapped to an owner by
 * config.ownerHeadings; sections in config.ignoreHeadings are skipped) and its table rows: | id | opened | question | blocks |
 *
 * Writes: owner, question, blocks, opened, sort, in_source=true.
 * Never touches the tracker's own fields: label, gate, topic, status.
 * New ids get a label taken from the question's bold lead (edit later in SQL
 * or by re-importing). Ids no longer in the file are flagged in_source=false
 * — by the file's convention that usually means answered; the tracker shows a
 * tag but does not change the status for you.
 */

import { readFileSync } from "fs";
import { arg, fail, readJson, serviceClient, assertNotTracked } from "./lib/private-content";
import { ID_RE } from "../src/lib/ra-tracker/types";

type Config = { ownerHeadings?: Record<string, string>; ignoreHeadings?: string[]; openQuestionsPath?: string };
type Row = { id: string; owner: string; opened: string | null; question: string; blocks: string; sort: number };

export function parseOpenQuestions(
  md: string,
  headings: Record<string, string>,
  ignore: string[] = []
): { rows: Row[]; warnings: string[] } {
  const rows: Row[] = [];
  const warnings: string[] = [];
  let owner: string | null = null;
  for (const line of md.split("\n")) {
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) {
      owner = headings[h[1]] ?? null;
      if (!owner && !ignore.includes(h[1])) warnings.push(`Section "${h[1]}" has no owner mapping — its rows are skipped`);
      continue;
    }
    if (!owner || !line.trim().startsWith("|")) continue;
    const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split(/\s\|\s/).map((c) => c.trim());
    const id = cells[0];
    if (!/^[A-Z]{1,3}\d{1,3}$/.test(id) || !ID_RE.test(id)) continue; // header / divider rows
    if (cells.length < 4) {
      warnings.push(`${id}: expected 4 columns, got ${cells.length} — skipped`);
      continue;
    }
    if (cells.length > 4) warnings.push(`${id}: ${cells.length} columns (a " | " in the text?) — joined into the question`);
    const opened = /^\d{4}-\d{2}-\d{2}$/.test(cells[1]) ? cells[1] : null;
    rows.push({
      id,
      owner,
      opened,
      question: cells.slice(2, -1).join(" | "),
      blocks: cells[cells.length - 1],
      sort: rows.length,
    });
  }
  return { rows, warnings };
}

function leadLabel(q: string): string {
  const bold = q.match(/^\*\*(.+?)\*\*/);
  const s = (bold ? bold[1] : q).replace(/\*\*/g, "").trim();
  return s.length > 160 ? s.slice(0, 157) + "…" : s;
}

async function main() {
  const cfg = readJson<Config>(arg("--config") ?? ".review-content/ra-tracker-config.json");
  const positional = process.argv.slice(2).find((a, i, all) => !a.startsWith("--") && all[i - 1] !== "--config");
  const file = positional ?? cfg.openQuestionsPath;
  if (!file) fail("Pass the open-questions.md path, or set openQuestionsPath in the config");
  assertNotTracked(file);
  if (!cfg.ownerHeadings) fail("config.ownerHeadings is required");

  const { rows, warnings } = parseOpenQuestions(readFileSync(file, "utf-8"), cfg.ownerHeadings, cfg.ignoreHeadings);
  warnings.forEach((w) => console.warn(`! ${w}`));
  const dupes = rows.map((r) => r.id).filter((x, i, a) => a.indexOf(x) !== i);
  if (dupes.length) fail(`Duplicate ids in the file: ${dupes.join(", ")}`);
  if (!rows.length) fail("No rows parsed — check the headings in config.ownerHeadings");

  const db = serviceClient();
  const { data: existing, error } = await db.from("ra_tracker_open_items").select("id, owner, in_source");
  if (error) fail(error.message);
  const have = new Map((existing ?? []).map((r) => [r.id as string, r]));

  const fresh = rows.filter((r) => !have.has(r.id));
  const gone = [...have.keys()].filter((id) => !rows.some((r) => r.id === id) && have.get(id)!.in_source);
  const moved = rows.filter((r) => have.has(r.id) && have.get(r.id)!.owner !== r.owner);

  console.log(`Parsed ${rows.length} items. New: ${fresh.length}. No longer in file: ${gone.length}. Owner changed: ${moved.length}.`);
  if (fresh.length) console.log(`  New: ${fresh.map((r) => r.id).join(", ")}`);
  if (gone.length) console.log(`  No longer in file: ${gone.join(", ")}`);
  if (process.argv.includes("--dry-run")) {
    console.log("Dry run — nothing written.");
    return;
  }

  const now = new Date().toISOString();
  for (const r of rows) {
    const base = {
      owner: r.owner,
      question: r.question,
      blocks: r.blocks,
      opened: r.opened,
      sort: r.sort,
      in_source: true,
      synced_at: now,
    };
    const q = have.has(r.id)
      ? db.from("ra_tracker_open_items").update(base).eq("id", r.id)
      : db.from("ra_tracker_open_items").insert({ id: r.id, label: leadLabel(r.question), ...base });
    const { error: e } = await q;
    if (e) fail(`${r.id}: ${e.message}`);
  }
  if (gone.length) {
    const { error: e } = await db
      .from("ra_tracker_open_items")
      .update({ in_source: false, synced_at: now })
      .in("id", gone);
    if (e) fail(e.message);
  }
  console.log("✓ Synced. Tracker status, label, gate and topic were left as they were.");
}

if (process.argv[1]?.includes("ra-sync-open-items")) {
  main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
}
