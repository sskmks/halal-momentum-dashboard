// "Ask MTS" — floating AI helper chat (Dec 19). Available to
// visitors and subscribers alike (mounted outside the paywall Gate
// in main.tsx). The Worker endpoint /api/askMts answers ONLY MTS
// basics from a fixed info sheet and refuses advice / fatwas /
// sensitive or off-topic asks. This component is display + transport
// only; all grounding and refusal logic lives server-side.

import { useEffect, useRef, useState } from "react";
import { MessageCircle, Send, X } from "lucide-react";
import { api } from "./api";

type Msg = { role: "user" | "assistant"; content: string };

const GREETING: Msg = {
  role: "assistant",
  content:
    "Assalamu alaikum, and welcome to MTS. Ask me a basic question about how MTS works, the lists, the free trial, or your subscription.",
};

const SUGGESTIONS = ["How does the halal list work?", "How much does MTS cost?", "How do I cancel?"];

export function AskMts() {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Msg[]>([GREETING]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, open, busy]);

  async function send(text: string) {
    const question = text.trim();
    if (!question || busy) return;
    const history = messages.slice(1); // skip the static greeting
    setMessages((m) => [...m, { role: "user", content: question }]);
    setDraft("");
    setBusy(true);
    try {
      const res = await api.askMts({ question, history });
      setMessages((m) => [...m, { role: "assistant", content: res.answer }]);
    } catch {
      setMessages((m) => [
        ...m,
        {
          role: "assistant",
          content: "I could not answer just now — please try again in a moment.",
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Ask MTS"
          style={{
            position: "fixed",
            right: 16,
            bottom: 16,
            zIndex: 60,
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "12px 16px",
            borderRadius: 999,
            border: "1px solid var(--accent)",
            background: "var(--accent)",
            color: "var(--accent-text)",
            fontWeight: 700,
            fontSize: 14,
            boxShadow: "0 8px 24px rgba(0,0,0,0.45)",
            cursor: "pointer",
          }}
        >
          <MessageCircle size={18} /> Ask MTS
        </button>
      )}
      {open && (
        <div
          role="dialog"
          aria-label="Ask MTS"
          style={{
            position: "fixed",
            right: 16,
            bottom: 16,
            zIndex: 60,
            width: "min(360px, calc(100vw - 32px))",
            height: "min(520px, calc(100dvh - 32px))",
            display: "flex",
            flexDirection: "column",
            borderRadius: 16,
            border: "1px solid var(--surface3)",
            background: "var(--surface)",
            boxShadow: "0 16px 48px rgba(0,0,0,0.55)",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "12px 16px",
              borderBottom: "1px solid var(--surface3)",
            }}
          >
            <strong style={{ fontSize: 15 }}>Ask MTS</strong>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close Ask MTS"
              style={{
                background: "transparent",
                border: "none",
                color: "var(--dim)",
                cursor: "pointer",
                display: "flex",
                padding: 4,
              }}
            >
              <X size={18} />
            </button>
          </div>
          <div ref={scrollRef} style={{ flex: 1, overflowY: "auto", padding: 12 }}>
            {messages.map((m, i) => (
              <div
                key={i}
                style={{
                  display: "flex",
                  justifyContent: m.role === "user" ? "flex-end" : "flex-start",
                  marginBottom: 8,
                }}
              >
                <div
                  style={{
                    maxWidth: "85%",
                    padding: "8px 12px",
                    borderRadius: 12,
                    fontSize: 14,
                    lineHeight: 1.45,
                    whiteSpace: "pre-wrap",
                    background: m.role === "user" ? "var(--accent)" : "var(--surface2)",
                    color: m.role === "user" ? "var(--accent-text)" : "inherit",
                  }}
                >
                  {m.content}
                </div>
              </div>
            ))}
            {busy && (
              <div style={{ color: "var(--dim)", fontSize: 13, padding: "2px 4px" }}>Typing…</div>
            )}
            {messages.length === 1 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 4 }}>
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => void send(s)}
                    style={{
                      padding: "6px 10px",
                      borderRadius: 999,
                      border: "1px solid var(--surface3)",
                      background: "var(--surface2)",
                      color: "inherit",
                      fontSize: 12.5,
                      cursor: "pointer",
                    }}
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void send(draft);
            }}
            style={{
              display: "flex",
              gap: 8,
              padding: 12,
              borderTop: "1px solid var(--surface3)",
            }}
          >
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Ask a basic question…"
              maxLength={500}
              style={{
                flex: 1,
                padding: "10px 12px",
                borderRadius: 10,
                border: "1px solid var(--surface3)",
                background: "var(--surface2)",
                color: "inherit",
                fontSize: 14,
                minWidth: 0,
              }}
            />
            <button
              type="submit"
              disabled={busy || !draft.trim()}
              aria-label="Send question"
              style={{
                display: "flex",
                alignItems: "center",
                padding: "10px 14px",
                borderRadius: 10,
                border: "1px solid var(--accent)",
                background: "var(--accent)",
                color: "var(--accent-text)",
                fontWeight: 700,
                cursor: "pointer",
                opacity: busy || !draft.trim() ? 0.6 : 1,
              }}
            >
              <Send size={16} />
            </button>
          </form>
          <div style={{ padding: "0 12px 10px", color: "var(--dim2)", fontSize: 11.5 }}>
            Screening tool only — not financial advice, not a fatwa.
          </div>
        </div>
      )}
    </>
  );
}
