"use client";

/**
 * RA conversation tracker — five views over the ra_tracker_* tables.
 * Every label that names a person comes from the catalog (Supabase), not code.
 */

import { useEffect, useMemo, useState } from "react";
import {
  PROMPT_STATUSES,
  OPEN_STATUSES,
  CONFIRM_STATUSES,
  COVERED,
  allPrompts,
  type TrackerData,
  type ItemState,
  type Session,
  type Confirmation,
  type CatalogPrompt,
  type Mutation,
  type PromptStatus,
  type OpenStatus,
  type ConfirmStatus,
} from "@/lib/ra-tracker/types";

const VIEWS = [
  ["today", "Today"],
  ["prompts", "Prompts"],
  ["sessions", "Sessions"],
  ["open", "Open items"],
  ["confirm", "Confirmations"],
] as const;
type View = (typeof VIEWS)[number][0];

const VERDICT_CLASS = { keep: "active", soften: "expiring", cut: "failed" } as const;

type Sync = "idle" | "saving" | "saved" | "error";

export default function RaTracker({ initial }: { initial: TrackerData }) {
  const catalog = initial.catalog!;
  const [view, setView] = useState<View>("today");
  const [state, setState] = useState(initial.state);
  const [sessions, setSessions] = useState<Session[]>(initial.sessions);
  const [confirms, setConfirms] = useState<Confirmation[]>(initial.confirmations);
  const [openItems, setOpenItems] = useState(initial.openItems);
  const [sync, setSync] = useState<Sync>("idle");

  useEffect(() => {
    const h = window.location.hash.slice(1);
    if (VIEWS.some(([k]) => k === h)) setView(h as View);
    const onHash = () => {
      const k = window.location.hash.slice(1);
      if (VIEWS.some(([v]) => v === k)) setView(k as View);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  async function save(m: Mutation): Promise<unknown> {
    setSync("saving");
    try {
      const res = await fetch("/api/admin/ra", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(m),
      });
      if (!res.ok) throw new Error(String(res.status));
      const body = await res.json();
      setSync("saved");
      return body.row;
    } catch {
      setSync("error");
      return null;
    }
  }

  const setItem = (id: string, patch: ItemState) => {
    setState((s) => ({ ...s, [id]: { ...s[id], ...patch } }));
    save({ op: "state", itemId: id, patch });
  };

  const ctx: Ctx = {
    data: initial,
    catalog,
    state,
    sessions,
    confirms,
    openItems,
    setItem,
    setOpenStatus: (id, status) => {
      setOpenItems((xs) => xs.map((x) => (x.id === id ? { ...x, status } : x)));
      save({ op: "open.status", id, status });
    },
    addSession: async () => {
      const row = (await save({ op: "session.add" })) as Session | null;
      if (row) setSessions((xs) => [...xs, { ...row, topics: row.topics ?? [], steps: row.steps ?? {}, ord: Number(row.ord) }]);
    },
    updateSession: (id, patch) => {
      setSessions((xs) => xs.map((x) => (x.id === id ? { ...x, ...patch } : x)));
      save({ op: "session.update", id, patch });
    },
    deleteSession: (id) => {
      setSessions((xs) => xs.filter((x) => x.id !== id));
      setState((s) => {
        const out = { ...s };
        for (const k of Object.keys(out)) if (out[k].session_id === id) out[k] = { ...out[k], session_id: null };
        return out;
      });
      setConfirms((xs) => xs.map((c) => (c.session_id === id ? { ...c, session_id: null } : c)));
      save({ op: "session.delete", id });
    },
    addConfirm: async (text, session_id) => {
      const row = (await save({ op: "confirm.add", text, session_id })) as Confirmation | null;
      if (row) setConfirms((xs) => [...xs, { ...row, ord: Number(row.ord) }]);
    },
    updateConfirm: (id, patch) => {
      setConfirms((xs) => xs.map((x) => (x.id === id ? { ...x, ...patch } : x)));
      save({ op: "confirm.update", id, patch });
    },
    deleteConfirm: (id) => {
      setConfirms((xs) => xs.filter((x) => x.id !== id));
      save({ op: "confirm.delete", id });
    },
  };

  return (
    <div className="ra">
      <div className="adm-header ra-header">
        <h1 className="adm-title">RA Tracker</h1>
        <span className={`ra-sync ra-sync--${sync}`} aria-live="polite">
          {sync === "saving" ? "Saving" : sync === "saved" ? "Saved" : sync === "error" ? "Not saved. Check your connection." : ""}
        </span>
      </div>

      <nav className="adm-tabs ra-tabs" aria-label="Views">
        {VIEWS.map(([k, label]) => (
          <a
            key={k}
            href={`#${k}`}
            className={`adm-tab${view === k ? " active" : ""}`}
            aria-current={view === k ? "page" : undefined}
            onClick={() => setView(k)}
          >
            {label}
          </a>
        ))}
      </nav>

      {view === "today" && <Today ctx={ctx} />}
      {view === "prompts" && <Prompts ctx={ctx} />}
      {view === "sessions" && <Sessions ctx={ctx} />}
      {view === "open" && <OpenItems ctx={ctx} />}
      {view === "confirm" && <Confirmations ctx={ctx} />}
    </div>
  );
}

type Ctx = {
  data: TrackerData;
  catalog: NonNullable<TrackerData["catalog"]>;
  state: Record<string, ItemState>;
  sessions: Session[];
  confirms: Confirmation[];
  openItems: TrackerData["openItems"];
  setItem: (id: string, patch: ItemState) => void;
  setOpenStatus: (id: string, status: OpenStatus) => void;
  addSession: () => Promise<void>;
  updateSession: (id: string, patch: Partial<Pick<Session, "label" | "date" | "topics" | "steps">>) => void;
  deleteSession: (id: string) => void;
  addConfirm: (text: string, session_id: string | null) => Promise<void>;
  updateConfirm: (id: string, patch: Partial<Pick<Confirmation, "status" | "session_id" | "text">>) => void;
  deleteConfirm: (id: string) => void;
};

const pst = (ctx: Ctx, id: string): PromptStatus => (ctx.state[id]?.status as PromptStatus) || "Not asked";
const isOpen = (s: OpenStatus) => s === "Open" || s === "In progress";

function fmtDay(d: string) {
  const [y, m, day] = d.split("-").map(Number);
  return new Date(y, m - 1, day).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

// ---------------------------------------------------------------- Today

function Today({ ctx }: { ctx: Ctx }) {
  const prompts = allPrompts(ctx.catalog);
  const covered = prompts.filter((p) => COVERED.includes(pst(ctx, p.id))).length;
  const gates = ctx.openItems.filter((o) => o.gate);
  const gatesDone = gates.filter((o) => o.status === "Answered").length;
  const out = ctx.confirms.filter((c) => c.status === "Sent").length;
  const next = ctx.sessions
    .filter((s) => s.date && !s.steps.held)
    .sort((a, b) => (a.date! < b.date! ? -1 : 1))[0];
  const prepLeft = ctx.catalog.prep.filter((p) => !ctx.state[p.id]?.done).length;

  return (
    <>
      <div className="adm-metrics">
        <Stat label="Prompts covered" value={`${covered}/${prompts.length}`} />
        <Stat label="Obit blockers answered" value={`${gatesDone}/${gates.length}`} />
        <Stat label="Confirmations out with RA" value={String(out)} />
        <Stat label="Next conversation" value={next ? fmtDay(next.date!) : "None"} sub={next?.label} />
      </div>

      <div className="ra-two">
        <section className="adm-section">
          <div className="adm-section-head">
            <span className="adm-section-title">
              Before the first conversation{" "}
              <span className="adm-section-count">
                {prepLeft} of {ctx.catalog.prep.length} left
              </span>
            </span>
          </div>
          {ctx.catalog.prep.map((p) => {
            const done = !!ctx.state[p.id]?.done;
            return (
              <label key={p.id} className={`ra-check${done ? " is-done" : ""}`}>
                <input type="checkbox" checked={done} onChange={(e) => ctx.setItem(p.id, { done: e.target.checked })} />
                <span>{p.text}</span>
              </label>
            );
          })}
        </section>

        <div>
          <section className="adm-section">
            <div className="adm-section-head">
              <span className="adm-section-title">Coverage by topic</span>
              <span className="ra-mono">Asked, answered or following up</span>
            </div>
            <div className="adm-pct-bars">
              {ctx.catalog.topics.map((t) => {
                const ps = t.groups.flatMap((g) => g.prompts);
                const d = ps.filter((p) => COVERED.includes(pst(ctx, p.id))).length;
                return (
                  <div key={t.n} className="adm-pct-row">
                    <span className="adm-pct-label ra-pct-label">{t.title}</span>
                    <div className="adm-pct-track">
                      <div className="adm-pct-fill" style={{ width: `${ps.length ? (100 * d) / ps.length : 0}%` }} />
                    </div>
                    <span className="adm-pct-val">
                      {d}/{ps.length}
                    </span>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="adm-section">
            <div className="adm-section-head">
              <span className="adm-section-title">Waiting on</span>
            </div>
            {ctx.catalog.owners.map((o) => (
              <div key={o} className="ra-kv">
                <span>{o}</span>
                <span className="ra-num">{ctx.openItems.filter((x) => x.owner === o && isOpen(x.status)).length}</span>
              </div>
            ))}
          </section>
        </div>
      </div>
    </>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="adm-stat">
      <div className="adm-stat-label">{label}</div>
      <div className="adm-stat-value">{value}</div>
      {sub && <div className="adm-stat-change">{sub}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- Prompts

function Chips<T extends string>({ options, value, onChange, label }: { options: readonly T[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div className="ra-chips" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o} type="button" className="ra-chip" aria-pressed={o === value} onClick={() => onChange(o)}>
          {o === "all" ? "All" : o}
        </button>
      ))}
    </div>
  );
}

function Prompts({ ctx }: { ctx: Ctx }) {
  const [fT, setFT] = useState("all");
  const [fS, setFS] = useState("all");
  const { review } = ctx.data;
  const reviewIds = useMemo(() => (review.promptIds ? new Set(review.promptIds) : null), [review.promptIds]);
  const dropped = reviewIds ? allPrompts(ctx.catalog).filter((p) => !reviewIds.has(p.id)) : [];
  const reviewer = review.reviewerName?.split(" ")[0] ?? "Reviewer";

  return (
    <>
      <div className="adm-section ra-filters">
        <Chips label="Topic" options={["all", ...ctx.catalog.topics.map((t) => t.title)]} value={fT} onChange={setFT} />
        <Chips label="Status" options={["all", ...PROMPT_STATUSES]} value={fS} onChange={setFS} />
      </div>

      {ctx.catalog.topics
        .filter((t) => fT === "all" || t.title === fT)
        .map((t) => {
          const groups = t.groups
            .map((g) => ({ ...g, rows: g.prompts.filter((p) => fS === "all" || pst(ctx, p.id) === fS) }))
            .filter((g) => g.rows.length);
          if (!groups.length && fS !== "all") return null;
          return (
            <section key={t.n} className="adm-section">
              <h2 className="ra-h2">{t.title}</h2>
              {(t.push || t.stop || t.note) && (
                <div className="ra-guide">
                  {(
                    [
                      ["Push", t.push],
                      ["Stop", t.stop],
                      ["Note", t.note],
                    ] as const
                  ).map(([k, v]) =>
                    v ? (
                      <div key={k}>
                        <span className="ra-mono">{k}</span>
                        <p>{v}</p>
                      </div>
                    ) : null
                  )}
                </div>
              )}
              {groups.map((g, gi) => (
                <div key={gi}>
                  {g.name && <span className="ra-mono ra-sub">{g.name}</span>}
                  {g.rows.map((p) => (
                    <PromptRow key={p.id} ctx={ctx} p={p} reviewer={reviewer} onReview={reviewIds ? reviewIds.has(p.id) : null} />
                  ))}
                </div>
              ))}
            </section>
          );
        })}

      {reviewIds && (review.missing.length > 0 || dropped.length > 0) && (
        <section className="adm-section">
          <h2 className="ra-h2">Out of step with the review page</h2>
          <p className="ra-muted">Ids that differ between this tracker and {reviewer}&rsquo;s review page. Re-run the import to reconcile.</p>
          {dropped.map((p) => (
            <div key={p.id} className="ra-kv">
              <span>
                <span className="adm-tag">{p.id}</span> {p.text}
              </span>
              <span className="ra-mono">Tracker only</span>
            </div>
          ))}
          {review.missing.map((p) => (
            <div key={p.id} className="ra-kv">
              <span>
                <span className="adm-tag">{p.id}</span> {p.text}
              </span>
              <span className="ra-mono">Review page only</span>
            </div>
          ))}
        </section>
      )}

      {fT === "all" && ctx.catalog.conflicts.length > 0 && (
        <section className="adm-section">
          <h2 className="ra-h2">Conflicts to test</h2>
          <p className="ra-mono">Do not state these to her as fact</p>
          {ctx.catalog.conflicts.map(([a, b], i) => (
            <div key={i} className="ra-conf">
              <b>{a}</b>
              <span>{b}</span>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

function PromptRow({
  ctx,
  p,
  reviewer,
  onReview,
}: {
  ctx: Ctx;
  p: CatalogPrompt;
  reviewer: string;
  onReview: boolean | null;
}) {
  const st = ctx.state[p.id] ?? {};
  const s = pst(ctx, p.id);
  const [open, setOpen] = useState(false);
  const v = ctx.data.review.verdicts[p.id];
  const done = s === "Answered" || s === "Parked";

  return (
    <div className={`ra-row${done ? " is-done" : ""}`}>
      <div className="ra-row-main">
        <span className="ra-q">{p.text}</span>
        {p.adv && <span className="adm-tag ra-tag">Sent ahead</span>}
        {p.was && (
          <span className="adm-tag ra-tag" title={`Was: ${p.was}`}>
            Reworded
          </span>
        )}
        {(p.refs ?? []).map((r) => (
          <span key={r} className="adm-tag ra-tag">
            {r}
          </span>
        ))}
        {onReview === false && <span className="adm-tag ra-tag ra-tag--warn">Not on review page</span>}
        {p.was && <p className="ra-was">Was: {p.was}</p>}
        {(v?.verdict || v?.note) && (
          <div className="ra-verdict">
            <span className="ra-mono">{reviewer}</span>
            {v.verdict && <span className={`adm-status ${VERDICT_CLASS[v.verdict]}`}>{v.verdict}</span>}
            {v.note && <span className="ra-verdict-note">{v.note}</span>}
          </div>
        )}
      </div>
      <select
        className="adm-select"
        aria-label="Status"
        value={s}
        onChange={(e) => ctx.setItem(p.id, { status: e.target.value as PromptStatus })}
      >
        {PROMPT_STATUSES.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>
      <select
        className="adm-select"
        aria-label="Session"
        value={st.session_id ?? ""}
        onChange={(e) => ctx.setItem(p.id, { session_id: e.target.value || null })}
      >
        <option value="">No session</option>
        {ctx.sessions.map((x) => (
          <option key={x.id} value={x.id}>
            {x.label || "Untitled"}
          </option>
        ))}
      </select>
      <button
        type="button"
        className={`ra-ico${st.note ? " has" : ""}`}
        aria-label="Follow-up note"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        +
      </button>
      {open && (
        <textarea
          className="adm-textarea ra-note"
          aria-label="Note"
          defaultValue={st.note ?? ""}
          placeholder="Follow-up to raise, or a pointer to the transcript. Her answers stay in the repo."
          onBlur={(e) => {
            if ((e.target.value || null) !== (st.note || null)) ctx.setItem(p.id, { note: e.target.value || null });
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Sessions

function Sessions({ ctx }: { ctx: Ctx }) {
  return (
    <section className="adm-section">
      <div className="adm-section-head">
        <span className="adm-section-title">
          Sessions <span className="adm-section-count">{ctx.sessions.length}</span>
        </span>
        <button type="button" className="adm-btn adm-btn--primary" onClick={() => ctx.addSession()}>
          Add session
        </button>
      </div>
      {!ctx.sessions.length && (
        <p className="ra-empty">
          No sessions yet. Each one tracks its topics, date and the steps from review to confirmed facts.
        </p>
      )}
      {ctx.sessions.map((x) => (
        <SessionCard key={x.id} ctx={ctx} x={x} />
      ))}
    </section>
  );
}

function SessionCard({ ctx, x }: { ctx: Ctx; x: Session }) {
  const [arm, setArm] = useState(false);
  const assigned = Object.values(ctx.state).filter((s) => s.session_id === x.id).length;
  return (
    <div className="ra-card">
      <div className="ra-card-head">
        <input
          className="adm-input"
          aria-label="Session name"
          defaultValue={x.label}
          onBlur={(e) => e.target.value !== x.label && ctx.updateSession(x.id, { label: e.target.value })}
        />
        <input
          className="adm-input"
          type="date"
          aria-label="Date"
          value={x.date ?? ""}
          onChange={(e) => ctx.updateSession(x.id, { date: e.target.value || null })}
        />
        <button
          type="button"
          className={`adm-btn${arm ? " adm-btn--danger" : ""}`}
          onClick={() => (arm ? ctx.deleteSession(x.id) : setArm(true))}
          onBlur={() => setArm(false)}
        >
          {arm ? "Confirm" : "Remove"}
        </button>
      </div>
      <p className="ra-mono" style={{ marginTop: 8 }}>
        {assigned} prompt{assigned === 1 ? "" : "s"} assigned
      </p>
      <div className="ra-card-grid">
        <div>
          <span className="ra-mono ra-sub">Topics</span>
          <div className="ra-topics">
            {ctx.catalog.topics.map((t) => (
              <label key={t.n}>
                <input
                  type="checkbox"
                  checked={x.topics.includes(t.title)}
                  onChange={(e) => {
                    const v = new Set(x.topics);
                    if (e.target.checked) v.add(t.title);
                    else v.delete(t.title);
                    ctx.updateSession(x.id, { topics: [...v] });
                  }}
                />
                <span>{t.title}</span>
              </label>
            ))}
          </div>
        </div>
        <div>
          <span className="ra-mono ra-sub">Steps</span>
          {ctx.catalog.steps.map(([k, label]) => {
            const on = !!x.steps[k];
            return (
              <label key={k} className={`ra-check${on ? " is-done" : ""}`}>
                <input
                  type="checkbox"
                  checked={on}
                  onChange={(e) => ctx.updateSession(x.id, { steps: { ...x.steps, [k]: e.target.checked } })}
                />
                <span>{label}</span>
              </label>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Open items

function OpenItems({ ctx }: { ctx: Ctx }) {
  const [fO, setFO] = useState("all");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  return (
    <section className="adm-section">
      <div className="adm-section-head">
        <span className="adm-section-title">
          Open items <span className="adm-section-count">{ctx.openItems.filter((o) => isOpen(o.status)).length} open</span>
        </span>
      </div>
      <p className="ra-muted">
        Mirror of <code>open-questions.md</code>. The repo stays master: after editing it, run{" "}
        <code>npx tsx scripts/ra-sync-open-items.ts</code>. Status here is the tracker&rsquo;s own.
      </p>
      <Chips label="Owner" options={["all", ...ctx.catalog.owners]} value={fO} onChange={setFO} />
      {ctx.catalog.owners
        .filter((o) => fO === "all" || o === fO)
        .map((o) => (
          <div key={o}>
            <span className="ra-mono ra-sub">{o}</span>
            {ctx.openItems
              .filter((x) => x.owner === o)
              .map((x) => {
                const done = x.status === "Answered" || x.status === "Parked";
                const hasDetail = !!(x.question || x.blocks);
                return (
                  <div key={x.id} className={`ra-row ra-row--2${done ? " is-done" : ""}`}>
                    <div className="ra-row-main">
                      <span className="adm-tag ra-tag ra-tag--lead">{x.id}</span>
                      <span className="ra-q">{x.label || x.question}</span>
                      {x.gate && <span className="adm-tag ra-tag ra-tag--bad">Blocks obit</span>}
                      {x.topic && <span className="adm-tag ra-tag">{x.topic}</span>}
                      {!x.in_source && <span className="adm-tag ra-tag ra-tag--warn">Not in open-questions.md</span>}
                      {hasDetail && (
                        <button
                          type="button"
                          className="ra-link"
                          aria-expanded={!!expanded[x.id]}
                          onClick={() => setExpanded((e) => ({ ...e, [x.id]: !e[x.id] }))}
                        >
                          {expanded[x.id] ? "Hide" : "Detail"}
                        </button>
                      )}
                      {expanded[x.id] && (
                        <div className="ra-detail">
                          {x.opened && <span className="ra-mono">Opened {x.opened}</span>}
                          {x.question && <p>{x.question}</p>}
                          {x.blocks && (
                            <p>
                              <span className="ra-mono">Blocks </span>
                              {x.blocks}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                    <select
                      className="adm-select"
                      aria-label="Status"
                      value={x.status}
                      onChange={(e) => ctx.setOpenStatus(x.id, e.target.value as OpenStatus)}
                    >
                      {OPEN_STATUSES.map((s) => (
                        <option key={s}>{s}</option>
                      ))}
                    </select>
                  </div>
                );
              })}
          </div>
        ))}
    </section>
  );
}

// ---------------------------------------------------------------- Confirmations

function Confirmations({ ctx }: { ctx: Ctx }) {
  const [text, setText] = useState("");
  const [sess, setSess] = useState("");
  const sessionOptions = (
    <>
      <option value="">No session</option>
      {ctx.sessions.map((x) => (
        <option key={x.id} value={x.id}>
          {x.label || "Untitled"}
        </option>
      ))}
    </>
  );
  return (
    <section className="adm-section">
      <div className="adm-section-head">
        <span className="adm-section-title">
          Confirmations <span className="adm-section-count">{ctx.confirms.length}</span>
        </span>
      </div>
      <p className="ra-muted">
        Log each &ldquo;did I get this right?&rdquo; item here. A confirmed item is ready to promote. The ✅ itself goes in
        00-NORTH-STAR.
      </p>
      <form
        className="ra-add"
        onSubmit={async (e) => {
          e.preventDefault();
          const t = text.trim();
          if (!t) return;
          setText("");
          await ctx.addConfirm(t, sess || null);
        }}
      >
        <input
          className="adm-input"
          aria-label="Claim"
          placeholder="Claim to confirm with RA"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <select className="adm-select" aria-label="Session" value={sess} onChange={(e) => setSess(e.target.value)}>
          {sessionOptions}
        </select>
        <button type="submit" className="adm-btn adm-btn--primary">
          Add
        </button>
      </form>
      {!ctx.confirms.length && <p className="ra-empty">Nothing logged yet. Items appear here after the first conversation.</p>}
      {ctx.confirms.map((c) => (
        <ConfirmRow key={c.id} ctx={ctx} c={c} sessionOptions={sessionOptions} />
      ))}
    </section>
  );
}

function ConfirmRow({ ctx, c, sessionOptions }: { ctx: Ctx; c: Confirmation; sessionOptions: React.ReactNode }) {
  const [arm, setArm] = useState(false);
  const done = c.status === "Confirmed" || c.status === "Corrected" || c.status === "Declined";
  return (
    <div className={`ra-row ra-row--confirm${done ? " is-done" : ""}`}>
      <div className="ra-row-main">
        <span className="ra-q">{c.text}</span>
      </div>
      <select
        className="adm-select"
        aria-label="Session"
        value={c.session_id ?? ""}
        onChange={(e) => ctx.updateConfirm(c.id, { session_id: e.target.value || null })}
      >
        {sessionOptions}
      </select>
      <select
        className="adm-select"
        aria-label="Status"
        value={c.status}
        onChange={(e) => ctx.updateConfirm(c.id, { status: e.target.value as ConfirmStatus })}
      >
        {CONFIRM_STATUSES.map((s) => (
          <option key={s}>{s}</option>
        ))}
      </select>
      <button
        type="button"
        className={`ra-ico${arm ? " is-armed" : ""}`}
        aria-label={arm ? "Confirm delete" : "Delete"}
        onClick={() => (arm ? ctx.deleteConfirm(c.id) : setArm(true))}
        onBlur={() => setArm(false)}
      >
        {arm ? "✓" : "×"}
      </button>
    </div>
  );
}
