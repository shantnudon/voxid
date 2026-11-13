import { useState, useSyncExternalStore } from "react";
import { store } from "../lib/core";

export default function Home() {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [target, setTarget] = useState("");
  const [localErr, setLocalErr] = useState("");
  const me = state.identity!;

  const contacts = Object.entries(state.contacts)
    .filter(([key, c]) => key === c.id)
    .map(([, c]) => c)
    .sort((a, b) => {
      const la = lastTs(state.msgs[a.id] ?? []);
      const lb = lastTs(state.msgs[b.id] ?? []);
      return lb - la;
    });

  async function openChat(id: string) {
    setLocalErr("");
    try {
      const c = await store.ensureContact(id);
      store.select(c.id);
    } catch {
      setLocalErr(`@${id} exist nahi karta`);
    }
  }

  async function call(id: string) {
    setLocalErr("");
    try {
      await store.startCall(id);
    } catch (e) {
      setLocalErr((e as Error).message);
    }
  }

  async function share() {
    const url = `${location.origin}/u/${me.id}`;
    if (navigator.share) {
      await navigator.share({ title: "voxid", text: `Mujhe @${me.id} pe call karo`, url }).catch(() => {});
    } else {
      await navigator.clipboard?.writeText(url);
    }
  }

  return (
    <div className="home">
      <section className="idcard">
        <div className="muted small">Tumhara ID</div>
        <div className="bigid">@{me.id}</div>
        <div className="row">
          <button className="btn" onClick={() => void navigator.clipboard?.writeText(me.id)}>
            Copy
          </button>
          <button className="btn" onClick={() => void share()}>
            Share
          </button>
        </div>
      </section>

      <section className="card">
        <div className="label">Kisi ko call karo ya message bhejo</div>
        <div className="row">
          <input
            className="input"
            placeholder="@id"
            value={target}
            onChange={(e) => setTarget(e.target.value.replace(/^@/, ""))}
            autoCapitalize="none"
            autoCorrect="off"
            inputMode="text"
          />
        </div>
        <div className="row">
          <button
            className="btn primary grow"
            disabled={!target || state.wsStatus !== "on"}
            onClick={() => void call(target)}
          >
            📞 Call
          </button>
          <button className="btn grow" disabled={!target} onClick={() => void openChat(target)}>
            💬 Chat
          </button>
        </div>
        {state.wsStatus !== "on" && <p className="hint">Signaling connect ho raha hai…</p>}
        {localErr && <div className="error">{localErr}</div>}
      </section>

      <section className="list">
        <div className="muted small">Recent</div>
        {contacts.length === 0 && <p className="hint">Abhi koi contact nahi. Upar ID daal ke shuru karo.</p>}
        {contacts.map((c) => {
          const msgs = state.msgs[c.id] ?? [];
          const last = msgs[msgs.length - 1];
          const unread = state.unread[c.id] ?? 0;
          return (
            <button key={c.id} className="contact" onClick={() => store.select(c.id)}>
              <div className="avatar">{c.id.slice(0, 1).toUpperCase()}</div>
              <div className="meta">
                <div className="line">
                  <span className="cid">@{c.id}</span>
                  {c.verified && <span className="badge ok">verified</span>}
                  {unread > 0 && <span className="badge">{unread}</span>}
                </div>
                <div className="preview">{last ? last.text.slice(0, 48) : "naya chat"}</div>
              </div>
              <button
                className="icon small"
                aria-label="call"
                onClick={(e) => {
                  e.stopPropagation();
                  void call(c.id);
                }}
              >
                📞
              </button>
            </button>
          );
        })}
      </section>
    </div>
  );
}

function lastTs(list: { ts: number }[]): number {
  return list.length ? list[list.length - 1]!.ts : 0;
}
