import { useState, useSyncExternalStore } from "react";
import { store } from "../lib/core";
import { Avatar } from "../components/Avatar";
import { Phone, Message, ChevronRight, Copy, Share, Sparkle, Shield, Bell } from "../components/Icons";

export default function Home() {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [target, setTarget] = useState("");
  const [localErr, setLocalErr] = useState("");
  const [copied, setCopied] = useState(false);
  const me = state.identity!;

  const contacts = Object.entries(state.contacts)
    .filter(([key, c]) => key === c.id)
    .map(([, c]) => c)
    .sort((a, b) => lastTs(state.msgs[b.id] ?? []) - lastTs(state.msgs[a.id] ?? []));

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

  async function copyId() {
    try {
      await navigator.clipboard.writeText(me.id);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* blocked */
    }
  }

  async function share() {
    const url = `${location.origin}/u/${me.id}`;
    if (navigator.share) {
      await navigator.share({ title: "voxid", text: `Mujhe @${me.id} pe call karo`, url }).catch(() => {});
    } else {
      await navigator.clipboard.writeText(url).catch(() => {});
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  }

  return (
    <div className="content">
      <div className="pagehead">
        <div>
          <div className="eyebrow">Overview</div>
          <h1>Apna ID share karo, baat shuru karo.</h1>
          <p>Voice calls aur messages — dono end-to-end encrypted.</p>
        </div>
      </div>

      <section className="idcard">
        <div className="k">Tumhara voxid</div>
        <div className="idvalue">@{me.id}</div>
        <div className="idmeta">
          <Shield size={14} />
          <span>Keys isi device pe · server ke paas nahi</span>
        </div>
        <div className="idactions">
          <button className="btn" onClick={() => void copyId()}>
            <Copy size={15} />
            {copied ? "Copied" : "Copy ID"}
          </button>
          <button className="btn ghost" onClick={() => void share()}>
            <Share size={15} />
            Share link
          </button>
        </div>
      </section>

      <section className="card" style={{ marginTop: 18 }}>
        <div className="cardhead">
          <h2>Kisi se baat karo</h2>
          <span className="chip">
            <span className={`dot ${state.wsStatus}`} style={{ width: 6, height: 6 }} />
            {state.wsStatus === "on" ? "online" : state.wsStatus === "connecting" ? "connecting" : "offline"}
          </span>
        </div>
        <div className="row">
          <input
            className="input"
            placeholder="@id — jaise @quiet-otter"
            value={target}
            onChange={(e) => setTarget(e.target.value.replace(/^@/, ""))}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            onKeyDown={(e) => {
              if (e.key === "Enter" && target) void call(target);
            }}
          />
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <button
            className="btn primary grow"
            disabled={!target || state.wsStatus !== "on"}
            onClick={() => void call(target)}
          >
            <Phone size={16} />
            Call
          </button>
          <button className="btn grow" disabled={!target} onClick={() => void openChat(target)}>
            <Message size={16} />
            Message
          </button>
        </div>
        {localErr && <div className="alert">{localErr}</div>}
      </section>

      {state.config?.features.push &&
        state.pushStatus !== "on" &&
        state.pushStatus !== "unsupported" && (
          <section className="card" style={{ marginTop: 14, display: "flex", gap: 14, alignItems: "center" }}>
            <div
              style={{
                width: 38,
                height: 38,
                borderRadius: 12,
                display: "grid",
                placeItems: "center",
                background: "var(--accent-soft)",
                color: "var(--accent)",
                border: "1px solid rgba(110,231,183,0.22)",
                flex: "0 0 auto",
              }}
            >
              <Bell size={18} />
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13.5, fontWeight: 600 }}>Background calls on karo</div>
              <div className="small faint">
                {state.pushStatus === "denied"
                  ? "Browser settings me notifications allow karo, phir reload."
                  : "App band ho to bhi call ka notification aayega."}
              </div>
            </div>
            {state.pushStatus !== "denied" && (
              <button className="btn primary sm" onClick={() => void store.enablePush()}>
                Enable
              </button>
            )}
          </section>
        )}

      <div className="pagehead" style={{ margin: "26px 0 0" }}>
        <div>
          <div className="eyebrow">Recent</div>
        </div>
        {contacts.length > 0 && (
          <span className="small faint">
            {contacts.length} contact{contacts.length === 1 ? "" : "s"}
          </span>
        )}
      </div>

      {contacts.length === 0 ? (
        <div className="empty">
          <div className="orb">
            <Sparkle size={22} />
          </div>
          <h3>Abhi koi conversation nahi</h3>
          <p>
            Kisi ka ID daal ke call karo. Unka ID unse lo — ya apna ID share karo, wo tumhe call karenge.
          </p>
        </div>
      ) : (
        <div className="list">
          {contacts.map((c) => {
            const msgs = state.msgs[c.id] ?? [];
            const last = msgs[msgs.length - 1];
            const unread = state.unread[c.id] ?? 0;
            return (
              <div key={c.id} className="listitem" role="button" tabIndex={0}
                onClick={() => store.select(c.id)}
                onKeyDown={(e) => e.key === "Enter" && store.select(c.id)}
              >
                <Avatar id={c.id} size={42} ring />
                <div className="listmain">
                  <div className="listtitle">
                    <span className="listname">@{c.id}</span>
                    {c.verified && <span className="chip ok">verified</span>}
                  </div>
                  <div className="listsub">
                    {last ? (last.dir === "out" ? "Tum: " : "") + last.text.slice(0, 54) : "naya chat"}
                  </div>
                </div>
                <div className="listend">
                  {last && <span className="time">{timeShort(last.ts)}</span>}
                  {unread > 0 ? (
                    <span className="badge">{unread}</span>
                  ) : (
                    <button
                      className="iconbtn solid"
                      aria-label={`Call ${c.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void call(c.id);
                      }}
                    >
                      <Phone size={16} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <p className="hint" style={{ marginTop: 22 }}>
        <ChevronRight size={12} style={{ verticalAlign: "-1px" }} /> Tip: call se pehle safety code verify karo —
        wo dono screens pe same dikhega.
      </p>
    </div>
  );
}

function lastTs(list: { ts: number }[]): number {
  return list.length ? list[list.length - 1]!.ts : 0;
}

function timeShort(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleDateString([], { day: "2-digit", month: "short" });
}
