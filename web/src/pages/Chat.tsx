import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { store } from "../lib/core";

export default function Chat({ peer }: { peer: string }) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [text, setText] = useState("");
  const endRef = useRef<HTMLDivElement | null>(null);
  const msgs = state.msgs[peer] ?? [];
  const contact = state.contacts[peer];

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [msgs.length]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (!body) return;
    setText("");
    await store.sendText(peer, body);
  }

  return (
    <div className="chat">
      <header className="chatbar">
        <button className="icon" onClick={() => store.select(null)} aria-label="Back">
          ←
        </button>
        <div className="meta">
          <div className="cid">@{peer}</div>
          <div className="small muted">
            {contact?.verified ? "✅ verified" : "unknown device — safety code check karo"}
          </div>
        </div>
        <button className="icon" onClick={() => void store.startCall(peer)} aria-label="Call">
          📞
        </button>
      </header>

      {state.safety && (
        <div className="safety">
          <span>Safety code</span>
          <span className="emoji">{state.safety.emoji.join(" ")}</span>
          <span className="digits">{state.safety.digits}</span>
          {!contact?.verified && (
            <button className="btn tiny" onClick={() => void store.markVerified(peer)}>
              Match hai
            </button>
          )}
        </div>
      )}

      <div className="messages">
        {msgs.map((m) => (
          <div key={m.id} className={`bubble ${m.dir}`}>
            <div className="text">{m.text}</div>
            <div className="stamp">
              {new Date(m.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              {m.dir === "out" && <span className={`status ${m.status}`}>{m.status === "delivered" ? " ✓✓" : " ✓"}</span>}
            </div>
          </div>
        ))}
        {msgs.length === 0 && (
          <p className="hint center-text">
            Messages end-to-end encrypted hain. Server inhe padh nahi sakta.
          </p>
        )}
        <div ref={endRef} />
      </div>

      <form className="composer" onSubmit={send}>
        <input
          className="input"
          placeholder={state.wsStatus === "on" ? "Message…" : "Reconnect ho raha hai…"}
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={state.wsStatus !== "on"}
        />
        <button className="btn primary" disabled={!text.trim() || state.wsStatus !== "on"}>
          Send
        </button>
      </form>
    </div>
  );
}
