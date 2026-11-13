import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { store } from "./lib/core";
import Onboarding from "./pages/Onboarding";
import Home from "./pages/Home";
import Chat from "./pages/Chat";
import CallOverlay from "./pages/CallOverlay";
import Settings from "./pages/Settings";

export default function App() {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [showSettings, setShowSettings] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const booted = useRef(false);

  useEffect(() => {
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
      <div className="center">
        <div className="spinner" />
        <p className="muted">Keys load ho rahi hain…</p>
      </div>
    );
  }

  if (state.phase === "fatal") {
    return (
      <div className="center">
        <h1>Kuch galat ho gaya</h1>
        <p className="muted">{state.error}</p>
        <button className="btn" onClick={() => location.reload()}>
          Reload
        </button>
      </div>
    );
  }

  if (state.phase === "onboard" || !state.identity) {
    return (
      <div className="app">
        <Onboarding />
        {state.error && <div className="toast">{state.error}</div>}
      </div>
    );
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="me">
          <span className={`dot ${state.wsStatus}`} />
          <button className="me-id" onClick={() => navigator.clipboard?.writeText(state.identity!.id)}>
            @{state.identity.id}
          </button>
        </div>
        <button className="icon" aria-label="Settings" onClick={() => setShowSettings(true)}>
          ⚙️
        </button>
      </header>

      <main className="main">
        {state.selected ? <Chat peer={state.selected} /> : <Home />}
      </main>

      {state.call.phase !== "idle" && <CallOverlay />}
      {showSettings && <Settings onClose={() => setShowSettings(false)} />}

      <audio ref={audioRef} autoPlay playsInline />
      {state.error && (
        <div className="toast" onClick={() => store.clearError()}>
          {state.error}
        </div>
      )}
    </div>
  );
}
