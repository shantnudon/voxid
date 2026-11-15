import { useEffect, useState, useSyncExternalStore } from "react";
import { store } from "../lib/core";
import { Avatar } from "../components/Avatar";
import { Mic, MicOff, Phone, PhoneOff, Shield, Lock } from "../components/Icons";

export default function CallOverlay() {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const call = state.call;
  const [, tick] = useState(0);

  useEffect(() => {
    if (call.phase !== "active") return;
    let iv: number | null = null;
    const start = () => {
      if (iv !== null) return;
      iv = window.setInterval(() => tick((n) => n + 1), 1000);
    };
    const stop = () => {
      if (iv === null) return;
      clearInterval(iv);
      iv = null;
    };
    const onVis = () => {
      // Do not burn a timer per second in the background.
      if (document.visibilityState === "visible") {
        tick((n) => n + 1);
        start();
      } else {
        stop();
      }
    };
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [call.phase]);

  if (call.phase === "idle") return null;

  const peer = "peer" in call ? call.peer : "";
  const active = call.phase === "active";
  const since = active ? Date.now() - call.since : 0;

  return (
    <div className="calloverlay">
      <div className="callstage">
        <div className="pulsewrap">
          {!active && <span className="ring" />}
          {!active && <span className="ring" />}
          {!active && <span className="ring" />}
          <Avatar id={peer} size={92} circle />
        </div>

        <div className="callname">@{peer}</div>
        <div className="callstatus">
          {call.phase === "incoming" && "Incoming call…"}
          {call.phase === "outgoing" && "Ringing…"}
          {call.phase === "connecting" && "Connecting…"}
          {active && "Encrypted · peer-to-peer"}
          {call.phase === "ended" && `Call khatam · ${call.reason}`}
        </div>

        {active && <div className="calltimer mono">{duration(since)}</div>}

        <div className="controls">
          {call.phase === "incoming" && (
            <>
              <div className="ctrlgroup">
                <button className="ctrl end" onClick={() => store.declineCall()} aria-label="Decline">
                  <PhoneOff size={24} />
                </button>
                <span className="ctrllabel">Decline</span>
              </div>
              <div className="ctrlgroup">
                <button className="ctrl accept" onClick={() => void store.acceptCall()} aria-label="Accept">
                  <Phone size={24} />
                </button>
                <span className="ctrllabel">Accept</span>
              </div>
            </>
          )}

          {(call.phase === "outgoing" || call.phase === "connecting") && (
            <div className="ctrlgroup">
              <button className="ctrl end" onClick={() => store.hangup()} aria-label="Cancel">
                <PhoneOff size={24} />
              </button>
              <span className="ctrllabel">Cancel</span>
            </div>
          )}

          {active && (
            <>
              <div className="ctrlgroup">
                <button
                  className={state.muted ? "ctrl on" : "ctrl"}
                  onClick={() => store.toggleMute()}
                  aria-label={state.muted ? "Unmute" : "Mute"}
                >
                  {state.muted ? <MicOff size={23} /> : <Mic size={23} />}
                </button>
                <span className="ctrllabel">{state.muted ? "Unmute" : "Mute"}</span>
              </div>
              <div className="ctrlgroup">
                <button className="ctrl end" onClick={() => store.hangup()} aria-label="End call">
                  <PhoneOff size={24} />
                </button>
                <span className="ctrllabel">End</span>
              </div>
            </>
          )}
        </div>

        {state.safety && (
          <div className="safetybar" style={{ margin: "20px 0 0", width: "100%", justifyContent: "center" }}>
            <Shield size={14} />
            <span className="em">{state.safety.emoji.join(" ")}</span>
            <span className="digits">{state.safety.digits}</span>
          </div>
        )}

        <div className="callfoot">
          <Lock size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} />
          Audio peer-to-peer jaata hai (DTLS-SRTP). Network block kare to relay — tab bhi encrypted.
        </div>
      </div>
    </div>
  );
}

function duration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
