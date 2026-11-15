import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { store } from "./lib/core";
import { applyBatterySaver, batterySaver } from "./lib/effects";
import Onboarding from "./pages/Onboarding";
import Home from "./pages/Home";
import Chat from "./pages/Chat";
import CallOverlay from "./pages/CallOverlay";
import Settings from "./pages/Settings";
import { Inbox, Settings as Cog, Wifi, Copy, Share, Shield } from "./components/Icons";
import { Logo } from "./components/Logo";

function useCopy() {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard blocked */
    }
  };
  const share = async (id: string) => {
    const url = `${location.origin}/u/${id}`;
    if (navigator.share) {
      await navigator.share({ title: "voxid", text: `Mujhe @${id} pe call karo`, url }).catch(() => {});
    } else {
      await copy(url);
    }
  };
  return { copied, copy, share };
}

export default function App() {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { copied, copy, share } = useCopy();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const booted = useRef(false);

  useEffect(() => {
    applyBatterySaver(batterySaver());
    document.body.classList.toggle("app-hidden", document.visibilityState === "hidden");
    if (booted.current) return;
    booted.current = true;
    void store.boot();
  }, []);

  useEffect(() => {
    if (!audioRef.current) return;
    audioRef.current.srcObject = state.remoteStream;
    if (state.remoteStream) void audioRef.current.play().catch(() => {});
  }, [state.remoteStream]);

  useEffect(() => {
    if (!state.error) return;
    const t = setTimeout(() => store.clearError(), 6000);
    return () => clearTimeout(t);
  }, [state.error]);

  if (state.phase === "boot") {
    return (
      <div className="boot">
        <div className="inner">
          <Logo size={46} />
          <div className="spinner" />
          <p className="small faint">Keys load ho rahi hain…</p>
        </div>
      </div>
    );
  }

  if (state.phase === "fatal") {
    return (
      <div className="boot">
        <div className="inner" style={{ maxWidth: 360 }}>
          <h1 style={{ fontSize: 20, letterSpacing: "-0.03em" }}>Kuch galat ho gaya</h1>
          <p className="small muted">{state.error}</p>
          <button className="btn primary" onClick={() => location.reload()}>
            Reload
          </button>
        </div>
      </div>
    );
  }

  if (state.phase === "onboard" || !state.identity) {
    return (
      <>
        <Onboarding />
        {state.error && <div className="toast">{state.error}</div>}
      </>
    );
  }

  const me = state.identity.id;
  const unreadTotal = Object.values(state.unread).reduce((a, b) => a + b, 0);
  const inChat = !!state.selected;

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <Logo />
          <div>
            <div className="wordmark">
              voxid <span>· private</span>
            </div>
            <div className="small faint">voice + text</div>
          </div>
        </div>

        <div className="sidecard">
          <div className="k">Tumhara ID</div>
          <div className="v">@{me}</div>
          <div className="actions">
            <button className="btn sm grow" onClick={() => void copy(me)}>
              <Copy size={14} />
              {copied ? "Copied" : "Copy"}
            </button>
            <button className="btn sm grow" onClick={() => void share(me)}>
              <Share size={14} />
              Share
            </button>
          </div>
        </div>

        <nav className="nav">
          <button className={!inChat ? "navitem on" : "navitem"} onClick={() => store.select(null)}>
            <Inbox size={18} />
            Inbox
            {unreadTotal > 0 && <span className="badge">{unreadTotal}</span>}
          </button>
          <button className="navitem" onClick={() => setSettingsOpen(true)}>
            <Cog size={18} />
            Settings
          </button>
        </nav>

        <div className="sidebar-fill" />

        <div className="sidecard">
          <div className="row" style={{ gap: 8, marginBottom: 8 }}>
            <Shield size={15} style={{ color: "var(--accent)" }} />
            <span style={{ fontSize: 12.5, fontWeight: 600 }}>Privacy by default</span>
          </div>
          <p className="small faint" style={{ lineHeight: 1.55 }}>
            Server ko content nahi dikhta — sirf kaun, kisse, kab. Har call pe safety code verify karo.
          </p>
        </div>

        <div className="sidefoot">
          <div className="statusline">
            <span className={`dot ${state.wsStatus}`} />
            {state.wsStatus === "on" ? "Connected" : state.wsStatus === "connecting" ? "Connecting…" : "Offline"}
            <span style={{ marginLeft: "auto" }} className="chip">
              {state.config?.turn.mode === "stun" ? "STUN" : state.config?.turn.mode?.toUpperCase()}
            </span>
          </div>
          <div className="statusline faint">
            <Wifi size={13} />
            {state.config?.instance ?? "voxid"}
          </div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar-mobile" style={inChat ? { display: "none" } : undefined}>
          <div className="row" style={{ gap: 9 }}>
            <Logo size={30} />
            <span className="brandtext">voxid</span>
          </div>
          <div className="row" style={{ gap: 4 }}>
            <span className={`dot ${state.wsStatus}`} />
            <button className="iconbtn" aria-label="Settings" onClick={() => setSettingsOpen(true)}>
              <Cog size={19} />
            </button>
          </div>
        </header>

        {inChat && state.selected ? <Chat peer={state.selected} /> : <Home />}

        {!inChat && (
          <nav className="bottomnav">
            <div className="inner">
              <button className="on" onClick={() => store.select(null)}>
                <Inbox size={19} />
                Inbox
              </button>
              <button onClick={() => setSettingsOpen(true)}>
                <Cog size={19} />
                Settings
              </button>
            </div>
          </nav>
        )}
      </div>

      {state.call.phase !== "idle" && <CallOverlay />}
      {settingsOpen && <Settings onClose={() => setSettingsOpen(false)} />}

      <audio ref={audioRef} autoPlay playsInline />
      {state.error && (
        <div className="toast" onClick={() => store.clearError()}>
          {state.error}
        </div>
      )}
    </div>
  );
}
