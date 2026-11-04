/**
 * Private review pages (/review/[token]).
 *
 * Content lives only in Supabase (`review_pages.content`), seeded from a
 * gitignored local file by `scripts/seed-review.ts`. Nothing in this module
 * may contain real review content — the repo is public.
 *
 * Ids on asks, topics and prompts are stable keys into the reviewer's saved
 * state. They come from the seed file, never from a hash of the text, so
 * editing a question's wording keeps the reviewer's verdict and note.
 */

export type Verdict = "keep" | "soften" | "cut";
export const VERDICTS: Verdict[] = ["keep", "soften", "cut"];

export type ReviewPrompt = { id: string; text: string; sentAhead?: boolean };

export type ReviewTopic = {
  id: string;
  /** e.g. "Opening" or "Topic 1 of 7" */
  label: string;
  title: string;
  about?: string;
  groups: { name?: string; prompts: ReviewPrompt[] }[];
};

export type ReviewContent = {
  intro: { title: string; lede: string };
  frame: {
    label: string;
    quote: string;
    points: { title: string; body: string }[];
  };
  /** Preamble under the "Where I most need your read" heading. */
  asksIntro?: string;
  asks: { id: string; text: string }[];
  /** Section above the first topic: what the topics are + how to mark them. */
  topicsIntro?: {
    title: string;
    body?: string;
    how?: { term: string; body: string }[];
  };
  topics: ReviewTopic[];
  submit?: { title?: string; body?: string };
};

export type PromptState = { verdict?: Verdict; note?: string };

export type ReviewState = {
  prompts: Record<string, PromptState>;
  topics: Record<string, string>;
  asks: Record<string, string>;
};

export const EMPTY_STATE: ReviewState = { prompts: {}, topics: {}, asks: {} };

/** Max serialized size of a saved state payload. */
export const MAX_STATE_BYTES = 200 * 1024;
/** Max length of any single note. */
const MAX_NOTE_CHARS = 10_000;
const MAX_KEYS = 1_000;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function cleanStringMap(v: unknown): Record<string, string> | null {
  if (v === undefined) return {};
  if (!isPlainObject(v)) return null;
  const keys = Object.keys(v);
  if (keys.length > MAX_KEYS) return null;
  const out: Record<string, string> = {};
  for (const k of keys) {
    const val = v[k];
    if (!ID_RE.test(k) || typeof val !== "string" || val.length > MAX_NOTE_CHARS) {
      return null;
    }
    out[k] = val;
  }
  return out;
}

/**
 * Validate and normalize an untrusted state payload. Returns null when the
 * shape is wrong. Unknown top-level keys are dropped.
 */
export function parseReviewState(input: unknown): ReviewState | null {
  if (!isPlainObject(input)) return null;

  const topics = cleanStringMap(input.topics);
  const asks = cleanStringMap(input.asks);
  if (!topics || !asks) return null;

  const promptsIn = input.prompts === undefined ? {} : input.prompts;
  if (!isPlainObject(promptsIn)) return null;
  const promptKeys = Object.keys(promptsIn);
  if (promptKeys.length > MAX_KEYS) return null;

  const prompts: Record<string, PromptState> = {};
  for (const k of promptKeys) {
    const p = promptsIn[k];
    if (!ID_RE.test(k) || !isPlainObject(p)) return null;
    const entry: PromptState = {};
    if (p.verdict !== undefined && p.verdict !== null && p.verdict !== "") {
      if (!VERDICTS.includes(p.verdict as Verdict)) return null;
      entry.verdict = p.verdict as Verdict;
    }
    if (p.note !== undefined) {
      if (typeof p.note !== "string" || p.note.length > MAX_NOTE_CHARS) return null;
      entry.note = p.note;
    }
    prompts[k] = entry;
  }

  return { prompts, topics, asks };
}

/** All prompts in a topic, flattened across groups. */
export function topicPrompts(topic: ReviewTopic): ReviewPrompt[] {
  return topic.groups.flatMap((g) => g.prompts);
}

export function countPrompts(content: ReviewContent): number {
  return content.topics.reduce((n, t) => n + topicPrompts(t).length, 0);
}

export function countReviewed(content: ReviewContent, state: ReviewState): number {
  return content.topics.reduce(
    (n, t) => n + topicPrompts(t).filter((p) => state.prompts[p.id]?.verdict).length,
    0
  );
}

/**
 * Plain-text / markdown export of the reviewer's notes, used by the admin
 * "Copy as markdown" action.
 */
export function reviewToMarkdown(
  content: ReviewContent,
  state: ReviewState,
  reviewerName: string
): string {
  const lines: string[] = [`# Notes from ${reviewerName}`, ""];

  const asks = content.asks.filter((a) => state.asks[a.id]?.trim());
  if (asks.length) {
    lines.push("## Where I most need your read", "");
    for (const a of asks) {
      lines.push(`**${a.text}**`, "", state.asks[a.id].trim(), "");
    }
  }

  for (const t of content.topics) {
    const items: string[] = [];
    for (const p of topicPrompts(t)) {
      const s = state.prompts[p.id];
      const note = s?.note?.trim();
      if (!s?.verdict && !note) continue;
      const tag = s?.verdict ? `[${s.verdict.toUpperCase()}] ` : "";
      items.push(`- ${tag}${p.text}`);
      if (note) items.push(`  - ${note.replace(/\n+/g, " ")}`);
    }
    const general = state.topics[t.id]?.trim();
    if (!items.length && !general) continue;
    lines.push(`## ${t.label}: ${t.title}`, "", ...items);
    if (general) lines.push("", `Anything else: ${general}`);
    lines.push("");
  }

  if (lines.length === 2) lines.push("(Nothing marked yet.)");
  return lines.join("\n").trimEnd() + "\n";
}
