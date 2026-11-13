import { useState } from "react";
import { store } from "../lib/core";
import { unwrapRecovery, type RecoveryBlob } from "@voxid/shared";

export default function Onboarding() {
  const [tab, setTab] = useState<"new" | "import">("new");
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<RecoveryBlob | null>(null);
  const [pass, setPass] = useState("");
  const [err, setErr] = useState("");

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    await store.createAccount(custom.trim() || undefined);
    setBusy(false);
  }

  async function readFile(f: File) {
    try {
      const text = await f.text();
      const blob = JSON.parse(text) as RecoveryBlob;
      // early sanity check: structure only, decryption happens on submit
      if (blob.v !== 1 || !blob.ct) throw new Error("Ye recovery file nahi lagti");
      setFile(blob);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function restore(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return setErr("Recovery file choose karo");
    setBusy(true);
    setErr("");
    try {
      await unwrapRecovery(file, pass); // fail fast on wrong passphrase
      await store.importAccount(file, pass);
    } catch {
      setErr("Passphrase galat hai ya file corrupt hai");
    }
    setBusy(false);
  }

  return (
    <div className="onboard">
      <div className="brand">
        <div className="logo">🎙️</div>
        <h1>voxid</h1>
        <p className="muted">
          Private voice calls aur messages. Media peer-to-peer jaata hai — server sirf signaling karta hai.
        </p>
      </div>

      <div className="tabs">
        <button className={tab === "new" ? "tab on" : "tab"} onClick={() => setTab("new")}>
          Naya account
        </button>
        <button className={tab === "import" ? "tab on" : "tab"} onClick={() => setTab("import")}>
          Recovery file
        </button>
      </div>

      {tab === "new" ? (
        <form onSubmit={create} className="card">
          <label className="label">
            Apna ID (optional)
            <input
              className="input"
              placeholder="random chhod do to khud ban jayega"
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              maxLength={20}
              autoCapitalize="none"
              autoCorrect="off"
            />
          </label>
          <p className="hint">3–20 chars · a-z 0-9 _ - · pehla letter</p>
          <button className="btn primary" disabled={busy}>
            {busy ? "Keys ban rahi hain…" : "Account banao"}
          </button>
        </form>
      ) : (
        <form onSubmit={restore} className="card">
          <label className="label">
            Recovery file (.json)
            <input
              className="input"
              type="file"
              accept="application/json,.json"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void readFile(f);
              }}
            />
          </label>
          <label className="label">
            Passphrase
            <input
              className="input"
              type="password"
              value={pass}
              onChange={(e) => setPass(e.target.value)}
              autoComplete="current-password"
            />
          </label>
          <button className="btn primary" disabled={busy || !file}>
            {busy ? "Restore ho raha hai…" : "Restore karo"}
          </button>
        </form>
      )}

      {err && <div className="error">{err}</div>}

      <p className="fineprint">
        ⚠️ Private key sirf is device pe rehti hai. Iska matlab: device kho gaya aur recovery file nahi
        hai — account wapas nahi milega. Server bhi help nahi kar sakta, kyunki server ke paas key nahi hai.
      </p>
    </div>
  );
}
