import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { store } from "../lib/core";
import { Avatar } from "../components/Avatar";
import { ArrowLeft, Phone, Send, Shield, Check, CheckDouble, Lock } from "../components/Icons";

export default function Chat({ peer }: { peer: string }) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [text, setText] = useState("");
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const msgs = state.msgs[peer] ?? [];
  const contact = state.contacts[peer];

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [msgs.length, peer]);

  useEffect(() => {
    inputRef.current?.focus();
  }, [peer]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (!body) return;
    setText("");
    await store.sendText(peer, body);
  }

  let lastDay = "";

  return (
    <div className="chatpane">
      <header className="chathead">
        <button className="iconbtn" onClick={() => store.select(null)} aria-label="Back">
          <ArrowLeft size={20} />
        </button>
        <Avatar id={peer} size={40} ring />
        <div className="meta">
          <div className="name">
            @{peer}
            {contact?.verified ? (
              <span className="chip ok">
                <Shield size={11} /> verified
              </span>
            ) : (
              <span className="chip warn">unverified</span>
            )}
          </div>
          <div className="sub">
            <Lock size={11} />
            end-to-end encrypted
          </div>
        </div>
        <button className="iconbtn solid" onClick={() => void store.startCall(peer)} aria-label="Call">
          <Phone size={18} />
        </button>
      </header>

      {state.safety && (
        <div className="safetybar">
          <Shield size={15} />
          <span className="em">{state.safety.emoji.join(" ")}</span>
          <span className="digits">{state.safety.digits}</span>
          <span className="grow" />
          {!contact?.verified ? (
            <button className="btn sm" onClick={() => void store.markVerified(peer)}>
              Match hai
            </button>
          ) : (
            <span className="small">verified</span>
          )}
        </div>
      )}

      <div className="msgs">
        <div className="msgs-inner">
        {msgs.map((m) => {
          const day = new Date(m.ts).toDateString();
          const sep = day !== lastDay ? day : null;
          lastDay = day;
          return (
            <div key={m.id} style={{ display: "contents" }}>
              {sep && <div className="daysep">{dayLabel(m.ts)}</div>}
              <div className={`bubble ${m.dir}`}>
                <div className="txt">{m.text}</div>
                <div className="meta">
                  <span>{clock(m.ts)}</span>
                  {m.dir === "out" && (
                    <span className={`ticks ${m.status === "failed" ? "failed" : ""}`}>
                      {m.status === "delivered" ? <CheckDouble size={13} /> : <Check size={13} />}
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        {msgs.length === 0 && (
          <div className="empty" style={{ marginTop: "auto", marginBottom: "auto" }}>
            <div className="orb">
              <Lock size={20} />
            </div>
            <h3>Sirf tum dono</h3>
            <p>Messages tumhare device pe encrypt hote hain. Server ko sirf ciphertext milta hai.</p>
          </div>
        )}
        <div ref={endRef} />
        </div>
      </div>

      <form className="composer" onSubmit={send}>
        <input
          ref={inputRef}
          className="input"
          placeholder={state.wsStatus === "on" ? "Message likho…" : "Reconnect ho raha hai…"}
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={state.wsStatus !== "on"}
          autoComplete="off"
        />
        <button className="sendbtn" disabled={!text.trim() || state.wsStatus !== "on"} aria-label="Send">
          <Send size={19} />
        </button>
      </form>
    </div>
  );
}

function clock(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function dayLabel(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return "Aaj";
  if (d.toDateString() === y.toDateString()) return "Kal";
  return d.toLocaleDateString([], { day: "numeric", month: "short" });
}
