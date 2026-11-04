"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type Props = {
  id: string;
  status: "active" | "revoked" | "expired";
  markdown: string;
};

export default function ReviewAdminActions({ id, status, markdown }: Props) {
  const router = useRouter();
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(markdown);
      setMsg("Copied as markdown.");
    } catch {
      setMsg("Couldn't reach the clipboard. Select the text below instead.");
      const el = document.getElementById("adm-rv-md") as HTMLTextAreaElement | null;
      if (el) {
        el.hidden = false;
        el.select();
      }
    }
  }

  async function act(action: "revoke" | "restore" | "extend") {
    if (action === "revoke" && !confirm("Revoke this link? It will 404 immediately.")) return;
    setBusy(true);
    setMsg("");
    try {
      const res = await fetch(`/api/admin/reviews/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (!res.ok) throw new Error();
      setMsg(
        action === "revoke" ? "Link revoked." : action === "restore" ? "Link restored." : "Extended 30 days."
      );
      router.refresh();
    } catch {
      setMsg("That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="adm-section">
      <div className="adm-actions" style={{ flexWrap: "wrap", gap: 8 }}>
        <button type="button" className="adm-btn adm-btn--primary" onClick={copy}>
          Copy as markdown
        </button>
        <button type="button" className="adm-btn" disabled={busy} onClick={() => act("extend")}>
          Extend 30 days
        </button>
        {status === "revoked" ? (
          <button type="button" className="adm-btn" disabled={busy} onClick={() => act("restore")}>
            Restore link
          </button>
        ) : (
          <button type="button" className="adm-btn adm-btn--danger" disabled={busy} onClick={() => act("revoke")}>
            Revoke link
          </button>
        )}
        <span role="status" aria-live="polite" className="adm-section-link" style={{ marginLeft: 8 }}>
          {msg}
        </span>
      </div>
      <textarea id="adm-rv-md" hidden readOnly value={markdown} className="adm-rv-md" />
    </div>
  );
}
