"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ButtonArrow from "@/components/ui/button-arrow";
import {
  VERDICTS,
  topicPrompts,
  type ReviewContent,
  type ReviewState,
  type Verdict,
} from "@/lib/review/types";

type Props = {
  token: string;
  reviewerName: string;
  content: ReviewContent;
  initialState: ReviewState;
  initialUpdatedAt: string | null;
  initialSubmittedAt: string | null;
};

type SaveStatus = "idle" | "saving" | "saved" | "error";

const VERDICT_LABEL: Record<Verdict, string> = { keep: "Keep", soften: "Soften", cut: "Cut" };
const SAVE_DEBOUNCE_MS = 800;
const RETRY_MS = 15_000;

function formatTime(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function readLocal<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeLocal(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // private mode / quota — the server copy is the real store
  }
}

function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export default function ReviewForm({
  token,
  reviewerName,
  content,
  initialState,
  initialUpdatedAt,
  initialSubmittedAt,
}: Props) {
  // Local keys use a short token prefix — enough to separate pages in one
  // browser without writing the full token anywhere new.
  const draftKey = `seq-review-draft:${token.slice(0, 10)}`;
  const noticeKey = `seq-review-notice:${token.slice(0, 10)}`;

  const [state, setState] = useState<ReviewState>(initialState);
  const [status, setStatus] = useState<SaveStatus>(initialUpdatedAt ? "saved" : "idle");
  const [savedAt, setSavedAt] = useState<string | null>(initialUpdatedAt);
  const [submittedAt, setSubmittedAt] = useState<string | null>(initialSubmittedAt);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState(false);
  const [openNotes, setOpenNotes] = useState<Record<string, boolean>>({});
  const [showNotice, setShowNotice] = useState(false);
  const [activeId, setActiveId] = useState("rvw-asks");
  const [navHidden, setNavHidden] = useState(true);

  const stateRef = useRef(state);
  const dirtyRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightRef = useRef(false);

  // ── Restore an unsynced local draft (e.g. last save failed offline) ──
  useEffect(() => {
    const draft = readLocal<{ state: ReviewState; dirty: boolean }>(draftKey);
    if (draft?.dirty && draft.state) {
      stateRef.current = draft.state;
      setState(draft.state);
      dirtyRef.current = true;
      scheduleSave(0);
    }
    if (!readLocal<boolean>(noticeKey)) setShowNotice(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = useCallback(async () => {
    if (inFlightRef.current) {
      // A save is running; queue another once it finishes.
      scheduleSave(SAVE_DEBOUNCE_MS);
      return;
    }
    if (!dirtyRef.current) return;
    inFlightRef.current = true;
    const snapshot = stateRef.current;
    dirtyRef.current = false;
    setStatus("saving");
    try {
      const res = await fetch(`/api/review/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ state: snapshot }),
        cache: "no-store",
        referrerPolicy: "no-referrer",
      });
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as { updatedAt?: string };
      setSavedAt(data.updatedAt ?? new Date().toISOString());
      if (!dirtyRef.current) {
        setStatus("saved");
        writeLocal(draftKey, { state: snapshot, dirty: false });
      }
    } catch {
      dirtyRef.current = true;
      setStatus("error");
      writeLocal(draftKey, { state: stateRef.current, dirty: true });
      if (retryRef.current) clearTimeout(retryRef.current);
      retryRef.current = setTimeout(() => void save(), RETRY_MS);
    } finally {
      inFlightRef.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, draftKey]);

  function scheduleSave(delay = SAVE_DEBOUNCE_MS) {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void save(), delay);
  }

  // Retry as soon as the browser is back online.
  useEffect(() => {
    const onOnline = () => {
      if (dirtyRef.current) scheduleSave(0);
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Warn before leaving with unsaved changes.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  function update(mutator: (s: ReviewState) => ReviewState) {
    const next = mutator(stateRef.current);
    stateRef.current = next;
    setState(next);
    dirtyRef.current = true;
    writeLocal(draftKey, { state: next, dirty: true });
    scheduleSave();
  }

  function setVerdict(id: string, v: Verdict) {
    update((s) => {
      const cur = s.prompts[id] ?? {};
      return {
        ...s,
        prompts: { ...s.prompts, [id]: { ...cur, verdict: cur.verdict === v ? undefined : v } },
      };
    });
  }

  function setPromptNote(id: string, note: string) {
    update((s) => ({
      ...s,
      prompts: { ...s.prompts, [id]: { ...(s.prompts[id] ?? {}), note } },
    }));
  }

  function setTopicNote(id: string, note: string) {
    update((s) => ({ ...s, topics: { ...s.topics, [id]: note } }));
  }

  function setAsk(id: string, note: string) {
    update((s) => ({ ...s, asks: { ...s.asks, [id]: note } }));
  }

  async function submit() {
    setSubmitting(true);
    setSubmitError(false);
    if (timerRef.current) clearTimeout(timerRef.current);
    try {
      const res = await fetch(`/api/review/${token}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ state: stateRef.current }),
        cache: "no-store",
        referrerPolicy: "no-referrer",
      });
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as { submittedAt: string; updatedAt: string };
      dirtyRef.current = false;
      writeLocal(draftKey, { state: stateRef.current, dirty: false });
      setSubmittedAt(data.submittedAt);
      setSavedAt(data.updatedAt);
      setStatus("saved");
    } catch {
      setSubmitError(true);
    } finally {
      setSubmitting(false);
    }
  }

  function dismissNotice() {
    setShowNotice(false);
    writeLocal(noticeKey, true);
  }

  // ── Counts ──
  const counts = useMemo(
    () =>
      content.topics.map((t) => {
        const ps = topicPrompts(t);
        return {
          id: t.id,
          done: ps.filter((p) => state.prompts[p.id]?.verdict).length,
          total: ps.length,
        };
      }),
    [content.topics, state.prompts]
  );
  const totalPrompts = counts.reduce((n, c) => n + c.total, 0);
  const totalDone = counts.reduce((n, c) => n + c.done, 0);

  const navItems = useMemo(
    () => [
      { id: "rvw-asks", label: "Where I need your read" },
      { id: "rvw-frame", label: "The frame" },
      ...(content.topicsIntro ? [{ id: "rvw-how", label: "How to mark" }] : []),
      ...content.topics.map((t, i) => ({
        id: `rvw-t-${t.id}`,
        label: t.title,
        count: counts[i],
      })),
      { id: "rvw-send", label: "Send" },
    ],
    [content.topics, content.topicsIntro, counts]
  );

  // ── Scroll-spy (mirrors CaseStudySidenav) ──
  useEffect(() => {
    const els = navItems
      .map((n) => document.getElementById(n.id))
      .filter(Boolean) as HTMLElement[];
    const obs = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setActiveId(e.target.id);
      },
      { rootMargin: "-120px 0px -60% 0px", threshold: 0 }
    );
    els.forEach((el) => obs.observe(el));

    const onScroll = () => {
      const body = document.querySelector(".rvw-body");
      if (!body) return;
      const r = body.getBoundingClientRect();
      // The frame panel runs full width, under the fixed menu — fade the menu
      // out while the two overlap vertically.
      const frame = document.getElementById("rvw-frame")?.getBoundingClientRect();
      const menu = document.querySelector(".rvw-sidenav")?.getBoundingClientRect();
      const overlapsFrame =
        !!frame && !!menu && frame.top < menu.bottom && frame.bottom > menu.top;
      setNavHidden(!(r.top < 200 && r.bottom > 200) || overlapsFrame);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => {
      obs.disconnect();
      window.removeEventListener("scroll", onScroll);
    };
    // Re-observe only when the set of sections changes, not on every count.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content.topics]);

  function jump(e: React.MouseEvent, id: string) {
    e.preventDefault();
    const el = document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth" });
    // Move focus for keyboard + screen-reader users without a second scroll.
    const heading = el.querySelector<HTMLElement>("h2, .cs-gate-lbl");
    if (heading) {
      heading.setAttribute("tabindex", "-1");
      heading.focus({ preventScroll: true });
    }
  }

  const statusText =
    status === "saving"
      ? "Saving…"
      : status === "error"
        ? "Not saved yet · Kept in this browser · Retrying"
        : status === "saved" && savedAt
          ? `Saved ${formatTime(savedAt)}`
          : "";

  const firstName = reviewerName.split(" ")[0];

  return (
    <>
      {/* ── Top bar: wordmark + draft label + save status. No links out. ── */}
      <header className="nav rvw-bar">
        <span className="nav-logo">Sequence</span>
        <span className="rvw-bar-right">
          <span className={`rvw-status${status === "error" ? " is-error" : ""}`} role="status" aria-live="polite">
            {statusText}
          </span>
          <span className="rvw-bar-label">Draft for {reviewerName}</span>
        </span>
      </header>

      {/* ── Hero (case-study header pattern) ── */}
      <section className="cs-header rvw-header">
        <div className="cs-header-meta">
          <div className="cs-header-meta-grid">
            <div className="cs-header-meta-inner">
              <span className="cs-header-tag">[Draft]</span>
              <span className="cs-header-cat">For {reviewerName}</span>
              <span className="cs-header-cat">{totalPrompts} Questions</span>
            </div>
          </div>
        </div>
        <div className="cs-header-title">
          <div className="cs-header-title-grid">
            <h1>{content.intro.title}</h1>
          </div>
        </div>
        <div className="cs-header-sub">
          <div className="cs-header-sub-grid">
            <p>{content.intro.lede}</p>
          </div>
        </div>
        {showNotice && (
          <div className="cb-grid rvw-notice-row">
            <div className="rvw-notice">
              <span>This is private to you and Neil. Please don&rsquo;t forward it.</span>
              <button type="button" className="btn btn--ghost" onClick={dismissNotice}>
                Got it
              </button>
            </div>
          </div>
        )}
      </section>

      {/* ── Index: fixed sidenav on desktop ── */}
      <nav className={`cs-sidenav rvw-sidenav${navHidden ? " is-hidden" : ""}`} aria-label="Sections">
        {navItems.map((n) => {
          const done = "count" in n && n.count && n.count.total > 0 && n.count.done === n.count.total;
          return (
            <a
              key={n.id}
              href={`#${n.id}`}
              className={`${activeId === n.id ? "active" : ""}${done ? " is-done" : ""}`}
              aria-current={activeId === n.id ? "location" : undefined}
              onClick={(e) => jump(e, n.id)}
            >
              <span className="nav-dot" />
              <span className="rvw-nav-label">{n.label}</span>
              {"count" in n && n.count && (
                <span className="rvw-nav-count">
                  {n.count.done}/{n.count.total}
                </span>
              )}
            </a>
          );
        })}
      </nav>

      <div className="cs-body rvw-body">
        {/* ── Index: inline list on mobile ── */}
        <div className="cb-grid rvw-mindex-row">
          <nav className="rvw-mindex" aria-label="Sections">
            <div className="rvw-mono">
              Contents · {totalDone}/{totalPrompts} reviewed
            </div>
            <ol>
              {navItems.map((n) => (
                <li key={n.id}>
                  <a href={`#${n.id}`} onClick={(e) => jump(e, n.id)}>
                    <span>{n.label}</span>
                    {"count" in n && n.count && (
                      <span className="rvw-nav-count">
                        {n.count.done}/{n.count.total}
                      </span>
                    )}
                  </a>
                </li>
              ))}
            </ol>
          </nav>
        </div>

        {/* ── Where I most need your read ── */}
        <section id="rvw-asks" className="rvw-section" aria-labelledby="rvw-asks-h">
          <div className="cb-grid">
            <span className="rvw-mono rvw-kicker">First</span>
          </div>
          <div className="cb-grid rvw-h2-row">
            <h2 id="rvw-asks-h" className="cb-h2">Where I most need your read</h2>
          </div>
          {content.asksIntro && (
            <div className="cb-grid rvw-about-row">
              <p className="cb-p">{content.asksIntro}</p>
            </div>
          )}
          {content.asks.map((a, i) => (
            <div key={a.id} className="cb-grid rvw-ask">
              <div className="rvw-ask-inner">
                <label htmlFor={`rvw-ask-${a.id}`} className="rvw-ask-q">
                  <span className="rvw-ask-num">{String(i + 1).padStart(2, "0")}</span>
                  {a.text}
                </label>
                <textarea
                  id={`rvw-ask-${a.id}`}
                  className="rvw-textarea"
                  rows={3}
                  value={state.asks[a.id] ?? ""}
                  onChange={(e) => setAsk(a.id, e.target.value)}
                />
              </div>
            </div>
          ))}
        </section>

        {/* ── The frame (cs-gate panel) ── */}
        <section id="rvw-frame" className="cs-gate rvw-frame" aria-labelledby="rvw-frame-lbl">
          <div className="cs-gate-content">
            <h2 id="rvw-frame-lbl" className="cs-gate-lbl">{content.frame.label}</h2>
            <blockquote className="cs-gate-title rvw-frame-quote">{content.frame.quote}</blockquote>
          </div>
          <div className="cs-gate-features">
            {content.frame.points.map((p) => (
              <div key={p.title} className="cs-gate-feat">
                <div className="cs-gate-feat-title">{p.title}</div>
                <div className="cs-gate-feat-desc">{p.body}</div>
              </div>
            ))}
          </div>
        </section>

        {/* ── What the topics are + how to mark them ── */}
        {content.topicsIntro && (
          <section id="rvw-how" className="rvw-section" aria-labelledby="rvw-how-h">
            <div className="cb-grid">
              <span className="rvw-mono rvw-kicker">Before the topics</span>
            </div>
            <div className="cb-grid rvw-h2-row">
              <h2 id="rvw-how-h" className="cb-h2">{content.topicsIntro.title}</h2>
            </div>
            {content.topicsIntro.body && (
              <div className="cb-grid rvw-about-row">
                <p className="cb-p">{content.topicsIntro.body}</p>
              </div>
            )}
            {content.topicsIntro.how && content.topicsIntro.how.length > 0 && (
              <div className="cb-grid rvw-how-row">
                <dl className="rvw-how">
                  {content.topicsIntro.how.map((h) => (
                    <div key={h.term} className="rvw-how-item">
                      <dt className="rvw-mono">{h.term}</dt>
                      <dd>{h.body}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
          </section>
        )}

        {/* ── Opening + topics ── */}
        {content.topics.map((t, ti) => (
          <section
            key={t.id}
            id={`rvw-t-${t.id}`}
            className="rvw-section"
            aria-labelledby={`rvw-t-${t.id}-h`}
          >
            <div className="cb-grid">
              <span className="rvw-mono rvw-kicker">
                {t.label}
                <span className="rvw-kicker-count">
                  {counts[ti].done}/{counts[ti].total} reviewed
                </span>
              </span>
            </div>
            <div className="cb-grid rvw-h2-row">
              <h2 id={`rvw-t-${t.id}-h`} className="cb-h2">{t.title}</h2>
            </div>
            {t.about && (
              <div className="cb-grid rvw-about-row">
                <p className="cb-p">{t.about}</p>
              </div>
            )}

            {t.groups.map((g, gi) => (
              <div key={gi} className="rvw-group">
                {g.name && (
                  <div className="cb-grid">
                    <h3 className="rvw-mono rvw-group-name">{g.name}</h3>
                  </div>
                )}
                <div className="cb-grid">
                  <ul className="rvw-prompts">
                    {g.prompts.map((p) => {
                      const ps = state.prompts[p.id] ?? {};
                      const hasNote = !!ps.note?.trim();
                      const open = openNotes[p.id] ?? hasNote;
                      const noteId = `rvw-note-${p.id}`;
                      const qId = `rvw-q-${p.id}`;
                      return (
                        <li key={p.id} className={`rvw-prompt${ps.verdict ? ` is-${ps.verdict}` : ""}`}>
                          <p id={qId} className="rvw-q">
                            {p.text}
                            {p.sentAhead && <span className="rvw-tag">Sent ahead</span>}
                          </p>
                          <div className="rvw-ctl">
                            <div className="rvw-verdicts" role="group" aria-labelledby={qId}>
                              {VERDICTS.map((v) => (
                                <button
                                  key={v}
                                  type="button"
                                  className={`btn rvw-verdict rvw-verdict--${v}`}
                                  aria-pressed={ps.verdict === v}
                                  onClick={() => setVerdict(p.id, v)}
                                >
                                  {VERDICT_LABEL[v]}
                                </button>
                              ))}
                            </div>
                            <button
                              type="button"
                              className={`btn btn--ghost rvw-note-btn${hasNote ? " has-note" : ""}`}
                              aria-expanded={open}
                              aria-controls={noteId}
                              onClick={() => {
                                const next = !open;
                                setOpenNotes((o) => ({ ...o, [p.id]: next }));
                                if (next) {
                                  requestAnimationFrame(() =>
                                    document.getElementById(`${noteId}-input`)?.focus()
                                  );
                                }
                              }}
                            >
                              {hasNote ? "Note ·" : "+ Note"}
                            </button>
                          </div>
                          <div id={noteId} className="rvw-note" hidden={!open}>
                            <label htmlFor={`${noteId}-input`} className="rvw-visually-hidden">
                              Note on: {p.text}
                            </label>
                            <textarea
                              id={`${noteId}-input`}
                              className="rvw-textarea"
                              rows={2}
                              value={ps.note ?? ""}
                              onChange={(e) => setPromptNote(p.id, e.target.value)}
                            />
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </div>
            ))}

            <div className="cb-grid rvw-topic-note">
              <div className="rvw-topic-note-inner">
                <label htmlFor={`rvw-tn-${t.id}`} className="rvw-mono">
                  Anything else on {t.title}
                </label>
                <textarea
                  id={`rvw-tn-${t.id}`}
                  className="rvw-textarea"
                  rows={3}
                  value={state.topics[t.id] ?? ""}
                  onChange={(e) => setTopicNote(t.id, e.target.value)}
                />
              </div>
            </div>
          </section>
        ))}

        {/* ── Submit ── */}
        <section id="rvw-send" className="rvw-section rvw-send-section" aria-labelledby="rvw-send-h">
          <div className="cb-grid">
            <div className="rvw-send">
              <span className="rvw-mono">Last step</span>
              <h2 id="rvw-send-h" className="rvw-send-title">
                {content.submit?.title ?? "Send me your notes"}
              </h2>
              {content.submit?.body && <p className="rvw-send-body">{content.submit.body}</p>}
              <p className="rvw-send-meta">
                {totalDone} of {totalPrompts} questions marked. Everything saves as you go.
              </p>
              <div className="rvw-send-actions">
                <button
                  type="button"
                  className="btn btn--filled btn--lg"
                  onClick={submit}
                  disabled={submitting}
                >
                  {submitting ? "Sending…" : submittedAt ? "Send again" : "Send to Neil"}
                  <ButtonArrow />
                </button>
              </div>
              <div role="status" aria-live="polite" className="rvw-send-status">
                {submitError && (
                  <span className="is-error">
                    That didn&rsquo;t go through. Your notes are saved in this browser. Try again in a moment.
                  </span>
                )}
                {!submitError && submittedAt && (
                  <span>
                    Sent {new Date(submittedAt).toLocaleDateString([], { month: "short", day: "numeric" })} at{" "}
                    {formatTime(submittedAt)}. Thank you, {firstName}. You can keep editing and send again.
                  </span>
                )}
              </div>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
