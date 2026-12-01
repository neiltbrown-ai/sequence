/**
 * RA conversation tracker (/admin/ra) — types, vocabularies, validation.
 *
 * Content lives ONLY in Supabase (ra_tracker_* tables), loaded from gitignored
 * local files by scripts/ra-tracker-import.ts and scripts/ra-sync-open-items.ts.
 * Nothing in this module may contain real tracker content — the repo is public.
 *
 * Prompt ids are shared with the review page (review_pages.content) so the
 * reviewer's verdict can be shown beside each prompt.
 */

export const PROMPT_STATUSES = ["Not asked", "Planned", "Asked", "Answered", "Follow up", "Parked"] as const;
export const OPEN_STATUSES = ["Open", "In progress", "Answered", "Parked"] as const;
export const CONFIRM_STATUSES = ["Drafted", "Sent", "Confirmed", "Corrected", "Declined"] as const;

export type PromptStatus = (typeof PROMPT_STATUSES)[number];
export type OpenStatus = (typeof OPEN_STATUSES)[number];
export type ConfirmStatus = (typeof CONFIRM_STATUSES)[number];

/** Statuses that count a prompt as covered. */
export const COVERED: PromptStatus[] = ["Asked", "Answered", "Follow up"];

/** Max session checklist steps (labels live in the catalog, not in code). */
const MAX_STEPS = 30;

export type CatalogPrompt = {
  id: string;
  text: string;
  adv?: boolean;
  refs?: string[];
  /** Wording this prompt had before a local rewrite (see the import script). */
  was?: string;
};
export type CatalogGroup = { name?: string; prompts: CatalogPrompt[] };
export type CatalogTopic = {
  n: number;
  title: string;
  about?: string;
  push?: string;
  stop?: string;
  note?: string;
  groups: CatalogGroup[];
};
export type Catalog = {
  /**
   * Names and labels live here (in Supabase), never in code: the repo is
   * public. Loaded from the gitignored config by scripts/ra-tracker-import.ts.
   */
  owners: string[];
  /** Session checklist: [key, label]. The step keyed "held" marks a session done. */
  steps: [string, string][];
  /** review_pages.slug whose verdicts are shown beside each prompt. */
  reviewSlug?: string;
  topics: CatalogTopic[];
  prep: { id: string; text: string }[];
  /** [claim, why it's in doubt] */
  conflicts: [string, string][];
};

export type ItemState = {
  status?: PromptStatus | null;
  session_id?: string | null;
  note?: string | null;
  done?: boolean;
};

export type Session = {
  id: string;
  label: string;
  date: string | null;
  /** Topic titles */
  topics: string[];
  steps: Record<string, boolean>;
  ord: number;
};

export type Confirmation = {
  id: string;
  text: string;
  session_id: string | null;
  status: ConfirmStatus;
  ord: number;
};

export type OpenItem = {
  id: string;
  owner: string;
  label: string | null;
  question: string | null;
  blocks: string | null;
  opened: string | null;
  gate: boolean;
  topic: string | null;
  status: OpenStatus;
  in_source: boolean;
  sort: number;
};

/** Reviewer verdict for a prompt, read-only from review_responses. */
export type ReviewVerdict = { verdict?: "keep" | "soften" | "cut"; note?: string };

export type TrackerData = {
  catalog: Catalog | null;
  state: Record<string, ItemState>;
  sessions: Session[];
  confirmations: Confirmation[];
  openItems: OpenItem[];
  review: {
    /** Prompt ids on the review page (null when the page isn't found). */
    promptIds: string[] | null;
    verdicts: Record<string, ReviewVerdict>;
    /** Prompts on the review page that the tracker doesn't have. */
    missing: { id: string; text: string }[];
    reviewerName: string | null;
    submittedAt: string | null;
  };
};

export function allPrompts(c: Catalog) {
  return c.topics.flatMap((t) =>
    t.groups.flatMap((g) => g.prompts.map((p) => ({ ...p, topic: t.title, group: g.name })))
  );
}

// ---------- Mutation validation (API) ----------

export const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TEXT = 10_000;

function str(v: unknown, max = MAX_TEXT): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  if (typeof v !== "string" || v.length > max) throw new Error("bad string");
  return v;
}
function oneOf<T extends string>(v: unknown, list: readonly T[]): T {
  if (typeof v !== "string" || !(list as readonly string[]).includes(v)) throw new Error("bad enum");
  return v as T;
}
function id(v: unknown): string {
  if (typeof v !== "string" || !ID_RE.test(v)) throw new Error("bad id");
  return v;
}
function optId(v: unknown): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  return id(v);
}

export type Mutation =
  | { op: "state"; itemId: string; patch: ItemState }
  | { op: "open.status"; id: string; status: OpenStatus }
  | { op: "session.add" }
  | { op: "session.update"; id: string; patch: Partial<Pick<Session, "label" | "date" | "topics" | "steps">> }
  | { op: "session.delete"; id: string }
  | { op: "confirm.add"; text: string; session_id: string | null }
  | { op: "confirm.update"; id: string; patch: Partial<Pick<Confirmation, "status" | "session_id" | "text">> }
  | { op: "confirm.delete"; id: string };

/** Validate an untrusted mutation body. Throws on anything unexpected. */
export function parseMutation(b: unknown): Mutation {
  if (typeof b !== "object" || b === null) throw new Error("bad body");
  const o = b as Record<string, unknown>;
  const p = (o.patch ?? {}) as Record<string, unknown>;
  if (typeof p !== "object" || p === null) throw new Error("bad patch");

  switch (o.op) {
    case "state": {
      const patch: ItemState = {};
      if (p.status !== undefined) patch.status = p.status === null ? null : oneOf(p.status, PROMPT_STATUSES);
      if (p.session_id !== undefined) patch.session_id = optId(p.session_id);
      if (p.note !== undefined) patch.note = str(p.note);
      if (p.done !== undefined) {
        if (typeof p.done !== "boolean") throw new Error("bad done");
        patch.done = p.done;
      }
      return { op: "state", itemId: id(o.itemId), patch };
    }
    case "open.status":
      return { op: "open.status", id: id(o.id), status: oneOf(o.status, OPEN_STATUSES) };
    case "session.add":
      return { op: "session.add" };
    case "session.update": {
      const patch: Partial<Pick<Session, "label" | "date" | "topics" | "steps">> = {};
      if (p.label !== undefined) patch.label = str(p.label, 200) ?? "";
      if (p.date !== undefined) {
        if (p.date === null || p.date === "") patch.date = null;
        else if (typeof p.date === "string" && DATE_RE.test(p.date)) patch.date = p.date;
        else throw new Error("bad date");
      }
      if (p.topics !== undefined) {
        if (!Array.isArray(p.topics) || p.topics.length > 50) throw new Error("bad topics");
        patch.topics = p.topics.map((t) => str(t, 200) ?? "").filter(Boolean);
      }
      if (p.steps !== undefined) {
        const s = p.steps as Record<string, unknown>;
        if (typeof s !== "object" || s === null) throw new Error("bad steps");
        const entries = Object.entries(s);
        if (entries.length > MAX_STEPS) throw new Error("bad steps");
        const out: Record<string, boolean> = {};
        for (const [k, v] of entries) {
          if (!ID_RE.test(k) || typeof v !== "boolean") throw new Error("bad step");
          out[k] = v;
        }
        patch.steps = out;
      }
      return { op: "session.update", id: id(o.id), patch };
    }
    case "session.delete":
      return { op: "session.delete", id: id(o.id) };
    case "confirm.add": {
      const text = str(o.text, 2000);
      if (!text || !text.trim()) throw new Error("empty");
      return { op: "confirm.add", text: text.trim(), session_id: optId(o.session_id) ?? null };
    }
    case "confirm.update": {
      const patch: Partial<Pick<Confirmation, "status" | "session_id" | "text">> = {};
      if (p.status !== undefined) patch.status = oneOf(p.status, CONFIRM_STATUSES);
      if (p.session_id !== undefined) patch.session_id = optId(p.session_id) ?? null;
      if (p.text !== undefined) {
        const t = str(p.text, 2000);
        if (!t) throw new Error("empty");
        patch.text = t;
      }
      return { op: "confirm.update", id: id(o.id), patch };
    }
    case "confirm.delete":
      return { op: "confirm.delete", id: id(o.id) };
    default:
      throw new Error("unknown op");
  }
}
