import { useEffect, useState, useSyncExternalStore } from "react";
import { store } from "../lib/core";

export default function CallOverlay() {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const call = state.call;
  const [, tick] = useState(0);

  useEffect(() => {
    if (call.phase !== "active") return;
    const iv = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(iv);
  }, [call.phase]);

  if (call.phase === "idle") return null;

  const peer = "peer" in call ? call.peer : "";
  const since = call.phase === "active" ? Date.now() - call.since : 0;

  return (
    <div className="calloverlay">
      <div className="callcard">
        <div className="callpeer">
          <div className="avatar xl">{peer.slice(0, 1).toUpperCase()}</div>
          <h2>@{peer}</h2>
          <p className="muted">{statusText(call.phase, call, since)}</p>
        </div>

        {call.phase === "incoming" && (
          <div className="row">
            <button className="btn danger grow" onClick={() => store.declineCall()}>
              Decline
            </button>
            <button className="btn success grow" onClick={() => void store.acceptCall()}>
              Accept
            </button>
          </div>
        )}

        {(call.phase === "outgoing" || call.phase === "connecting") && (
          <div className="row">
            <button className="btn danger grow" onClick={() => store.hangup()}>
              Cancel
            </button>
          </div>
        )}

        {call.phase === "active" && (
          <>
            <div className="row">
              <button className={state.muted ? "btn on" : "btn"} onClick={() => store.toggleMute()}>
                {state.muted ? "🔇 Muted" : "🎙️ Mute"}
              </button>
              <button className="btn danger" onClick={() => store.hangup()}>
                ✖ End
              </button>
            </div>
            {state.safety && (
              <div className="safety compact">
                <span className="emoji">{state.safety.emoji.join(" ")}</span>
                <span className="digits">{state.safety.digits}</span>
              </div>
            )}
          </>
        )}

        {call.phase === "ended" && <p className="muted center-text">Call khatam · {call.reason}</p>}

        <p className="fineprint">
          Audio peer-to-peer jaata hai (DTLS-SRTP). Agar network block kare to relay use hota hai — tab bhi
          content encrypted rehta hai.
        </p>
      </div>
    </div>
  );
}

function statusText(phase: string, call: { phase: string; reason?: string }, since: number): string {
  if (phase === "incoming") return "Incoming call…";
  if (phase === "outgoing") return "Ringing…";
  if (phase === "connecting") return "Connecting…";
  if (phase === "active") return format(since);
  if (call.phase === "ended") return "Call ended";
  return "";
}

function format(ms: number): string {
  const total = Math.floor(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
