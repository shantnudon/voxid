import { useState, useSyncExternalStore } from "react";
import { store } from "../lib/core";
import { Avatar } from "../components/Avatar";
import { X, Copy, Download, Key, LogOut, Shield, ChevronRight, Wifi } from "../components/Icons";
import { applyBatterySaver, batterySaver } from "../lib/effects";

export default function Settings({ onClose }: { onClose: () => void }) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [pass, setPass] = useState("");
  const [newId, setNewId] = useState("");
  const [note, setNote] = useState("");
  const [copied, setCopied] = useState(false);
  const [saver, setSaver] = useState(batterySaver());
  const me = state.identity!;

  async function exportRecovery() {
    if (pass.length < 8) return setNote("Passphrase kam se kam 8 characters");
    try {
      const blob = await store.exportRecovery(pass);
      const file = new Blob([JSON.stringify(blob, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(file);
      a.download = `voxid-recovery-${blob.id}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      setNote("Recovery file download ho gayi. Ise safe jagah rakho.");
    } catch (e) {
      setNote((e as Error).message);
    }
  }

  async function claim() {
    setNote("");
    const res = await store.claimId(newId);
    setNote(res.ok ? `ID badal gaya: @${res.id}` : res.message);
    if (res.ok) setNewId("");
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

  return (
    <div className="modal" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Settings">
        <header className="sheethead">
          <h2>Settings</h2>
          <button className="iconbtn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </header>

        <div className="sheetbody">
          <div className="setgroup">
            <h3>Identity</h3>
            <div className="row" style={{ gap: 12 }}>
              <Avatar id={me.id} size={46} ring />
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 600, letterSpacing: "-0.02em" }}>@{me.id}</div>
                <div className="small faint mono" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                  {me.signPub.slice(0, 22)}…
                </div>
              </div>
              <button className="btn sm" onClick={() => void copyId()}>
                <Copy size={14} />
                {copied ? "Copied" : "Copy"}
              </button>
            </div>

            <div className="row" style={{ marginTop: 14 }}>
              <input
                className="input"
                placeholder="naya ID"
                value={newId}
                onChange={(e) => setNewId(e.target.value.replace(/^@/, ""))}
                autoCapitalize="none"
                spellCheck={false}
              />
              <button className="btn" disabled={!newId} onClick={() => void claim()}>
                Change
              </button>
            </div>
            <p className="hint">30 din me ek baar. Purana ID 90 din tak kaam karta rahega.</p>
          </div>

          <div className="setgroup">
            <h3>Recovery</h3>
            <p>
              Private key sirf is device pe hai. Ye file + passphrase hi tumhara backup hai — dono kho gaye to
              account gone.
            </p>
            <div className="row" style={{ marginTop: 12 }}>
              <input
                className="input"
                type="password"
                placeholder="passphrase (8+ characters)"
                value={pass}
                onChange={(e) => setPass(e.target.value)}
                autoComplete="new-password"
              />
              <button className="btn" onClick={() => void exportRecovery()}>
                <Download size={15} />
                Export
              </button>
            </div>
          </div>

          <div className="setgroup">
            <h3>Performance</h3>
            <div className="switchrow">
              <div>
                <div style={{ fontSize: 13.5, fontWeight: 550 }}>Battery saver</div>
                <div className="small faint">Blur, gradients aur animations band — purane phone pe farak padta hai.</div>
              </div>
              <button
                className={saver ? "switch on" : "switch"}
                role="switch"
                aria-checked={saver}
                aria-label="Battery saver"
                onClick={() => {
                  const next = !saver;
                  setSaver(next);
                  applyBatterySaver(next);
                }}
              />
            </div>

            <div className="switchrow" style={{ marginTop: 6 }}>
              <div>
                <div style={{ fontSize: 13.5, fontWeight: 550 }}>Background call alerts</div>
                <div className="small faint">
                  {state.pushStatus === "on"
                    ? "On — app band ho to bhi call ka notification aayega."
                    : state.pushStatus === "denied"
                      ? "Browser settings me notifications block hain."
                      : state.pushStatus === "unsupported"
                        ? "Is browser me Web Push support nahi hai (iOS pe install karna padta hai)."
                        : "Off — app band ho to call miss ho jayegi."}
                </div>
              </div>
              {state.pushStatus === "on" ? (
                <button className="btn sm" onClick={() => void store.disablePush()}>
                  Turn off
                </button>
              ) : (
                state.pushStatus !== "unsupported" &&
                state.pushStatus !== "denied" && (
                  <button className="btn sm" onClick={() => void store.enablePush()}>
                    Enable
                  </button>
                )
              )}
            </div>
          </div>

          <div className="setgroup">
            <h3>Background calls</h3>
            <p>
              <Shield size={12} style={{ verticalAlign: "-2px", marginRight: 4 }} />
              Call ke dauraan screen-wake lock aur audio session on rehta hai, isliye screen band karne
              pe bhi audio chalta rehta hai. Android/desktop pe app switch karne pe call safe hai —
              hum disconnect pe turant call nahi kaatte.
            </p>
            <p style={{ marginTop: 8 }}>
              iPhone pe Safari background me JavaScript suspend karta hai — poora background calling tabhi
              possible hai jab app home screen pe install ho aur Web Push laga ho. Wo next step hai.
            </p>
          </div>

          <div className="setgroup">
            <h3>Connection</h3>
            <div className="kv">
              <span className="k">Instance</span>
              <span className="v">{state.config?.instance ?? "—"}</span>
            </div>
            <div className="kv">
              <span className="k">Signaling</span>
              <span className="v">
                {state.wsStatus === "on"
                  ? "Connected"
                  : state.wsStatus === "connecting"
                    ? "Connecting…"
                    : "Offline"}
              </span>
            </div>
            <div className="kv">
              <span className="k">TURN mode</span>
              <span className="v">{state.config?.turn.mode ?? "—"}</span>
            </div>
            <div className="kv">
              <span className="k">Inbox retention</span>
              <span className="v">{state.config?.limits.inboxDays ?? 30} days</span>
            </div>
            <div className="kv">
              <span className="k">Wake lock</span>
              <span className="v">
                {"wakeLock" in navigator ? "available" : "unsupported"}
              </span>
            </div>
          </div>

          <div className="setgroup">
            <h3>About</h3>
            <p>
              <Shield size={12} style={{ verticalAlign: "-2px", marginRight: 4 }} />
              Calls: WebRTC DTLS-SRTP, peer-to-peer. Messages: X25519 + AES-256-GCM, sealed in this browser.
              Server ko plaintext kabhi nahi milta.
            </p>
          </div>

          <div className="setgroup">
            <h3>Danger zone</h3>
            <button
              className="btn danger"
              style={{ width: "100%" }}
              onClick={() => {
                if (confirm("Is device se identity delete karni hai? Recovery file ke bina wapas nahi milegi.")) {
                  void store.logout().then(onClose);
                }
              }}
            >
              <LogOut size={16} />
              Delete identity from this device
            </button>
          </div>

          {note && <div className="note">{note}</div>}

          <p className="hint" style={{ marginTop: 18 }}>
            <Key size={12} style={{ verticalAlign: "-1px", marginRight: 4 }} />
            v0.1 · no push notifications yet, so keep the app open to receive calls.
            <ChevronRight size={12} style={{ verticalAlign: "-1px" }} />
          </p>
        </div>
      </div>
    </div>
  );
}
