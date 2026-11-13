import { useState, useSyncExternalStore } from "react";
import { store } from "../lib/core";

export default function Settings({ onClose }: { onClose: () => void }) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [pass, setPass] = useState("");
  const [newId, setNewId] = useState("");
  const [note, setNote] = useState("");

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

  return (
    <div className="overlay" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <h2>Settings</h2>
          <button className="icon" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>

        <div className="sheet-body">
          <section>
            <h3>Identity</h3>
            <p className="small muted">
              @{state.identity?.id} · sign key {state.identity?.signPub.slice(0, 12)}…
            </p>
            <div className="row">
              <input
                className="input"
                placeholder="naya ID"
                value={newId}
                onChange={(e) => setNewId(e.target.value.replace(/^@/, ""))}
                autoCapitalize="none"
              />
              <button className="btn" disabled={!newId} onClick={() => void claim()}>
                Change
              </button>
            </div>
            <p className="hint">30 din me ek baar. Purana ID 90 din tak kaam karta rahega.</p>
          </section>

          <section>
            <h3>Recovery</h3>
            <p className="small muted">
              Key sirf is device pe hai. Ye file + passphrase hi tumhara backup hai — dono kho gaye to account
              gone.
            </p>
            <div className="row">
              <input
                className="input"
                type="password"
                placeholder="passphrase (8+ chars)"
                value={pass}
                onChange={(e) => setPass(e.target.value)}
              />
              <button className="btn" onClick={() => void exportRecovery()}>
                Download
              </button>
            </div>
          </section>

          <section>
            <h3>Server</h3>
            <p className="small muted">
              instance: {state.config?.instance} · ws: {state.wsStatus} · heartbeat:{" "}
              {state.config?.wsHeartbeatMs ?? 0}ms · turn: {state.config?.turn.mode}
            </p>
          </section>

          <section>
            <h3>Danger zone</h3>
            <button
              className="btn danger"
              onClick={() => {
                if (confirm("Is device se identity delete karni hai? Recovery file ke bina wapas nahi milegi.")) {
                  void store.logout().then(onClose);
                }
              }}
            >
              Delete identity from this device
            </button>
          </section>

          {note && <div className="note">{note}</div>}
        </div>
      </div>
    </div>
  );
}
