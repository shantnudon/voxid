import { useState } from "react";
import { store } from "../lib/core";
import type { RecoveryBlob } from "@voxid/shared";
import { Logo } from "../components/Logo";
import { Lock, Shield, Phone, Check } from "../components/Icons";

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
    await store.importAccount(file, pass);
    setBusy(false);
  }

  return (
    <div className="onboard">
      <section className="hero">
        <div className="herotop">
          <Logo size={40} />
          <div>
            <div className="wordmark">voxid</div>
            <div className="herotag">private voice · encrypted text</div>
          </div>
        </div>

        <div style={{ marginTop: 44 }}>
          <h1>
            Baat karo.
            <br />
            <em>Server sun nahi sakta.</em>
          </h1>
          <p className="lede">
            Ek ID, ek link. Voice peer-to-peer jaati hai, messages tumhare device pe encrypt hote hain.
            Server sirf signal bhejta hai — content nahi padh sakta.
          </p>

          <div className="features">
            <div className="feature">
              <div className="ic">
                <Phone size={17} />
              </div>
              <div>
                <b>Peer-to-peer voice</b>
                <span>WebRTC + DTLS-SRTP. Relay sirf tab jab network majboor kare.</span>
              </div>
            </div>
            <div className="feature">
              <div className="ic">
                <Lock size={17} />
              </div>
              <div>
                <b>End-to-end encrypted text</b>
                <span>X25519 + AES-256-GCM, har message ke liye nayi key.</span>
              </div>
            </div>
            <div className="feature">
              <div className="ic">
                <Shield size={17} />
              </div>
              <div>
                <b>Verify karne layak</b>
                <span>Har call pe safety code — MITM ka pakka ilaaj.</span>
              </div>
            </div>
          </div>
        </div>

        <div className="herofoot">
          <span>No email</span>
          <span>·</span>
          <span>No password</span>
          <span>·</span>
          <span>No plaintext on server</span>
        </div>
      </section>

      <section className="panel">
        <div className="formbox">
          <h2>{tab === "new" ? "Account banao" : "Wapas aao"}</h2>
          <p className="sub">
            {tab === "new"
              ? "Keys isi device pe generate hoti hain. Koi signup form nahi."
              : "Recovery file aur passphrase se apni identity wapas lo."}
          </p>

          <div className="segmented">
            <button className={tab === "new" ? "on" : ""} onClick={() => setTab("new")} type="button">
              Naya account
            </button>
            <button className={tab === "import" ? "on" : ""} onClick={() => setTab("import")} type="button">
              Recovery
            </button>
          </div>

          {tab === "new" ? (
            <form onSubmit={create}>
              <label className="field">
                <span className="lbl">Apna ID (optional)</span>
                <input
                  className="input"
                  placeholder="khali chhodo to random mil jayega"
                  value={custom}
                  onChange={(e) => setCustom(e.target.value.replace(/^@/, ""))}
                  maxLength={20}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                />
              </label>
              <p className="hint" style={{ marginTop: -6 }}>
                3–20 characters · a-z, 0-9, _ , - · pehla character letter ho
              </p>
              <button className="btn primary" style={{ width: "100%", marginTop: 18 }} disabled={busy}>
                {busy ? "Keys ban rahi hain…" : "Shuru karo"}
              </button>
            </form>
          ) : (
            <form onSubmit={restore}>
              <label className="field">
                <span className="lbl">Recovery file</span>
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
              {file && (
                <p className="hint" style={{ marginTop: -6, color: "var(--accent)" }}>
                  <Check size={13} /> {file.id} · file loaded
                </p>
              )}
              <label className="field" style={{ marginTop: 14 }}>
                <span className="lbl">Passphrase</span>
                <input
                  className="input"
                  type="password"
                  value={pass}
                  onChange={(e) => setPass(e.target.value)}
                  autoComplete="current-password"
                  placeholder="••••••••"
                />
              </label>
              <button
                className="btn primary"
                style={{ width: "100%", marginTop: 6 }}
                disabled={busy || !file || !pass}
              >
                {busy ? "Restore ho raha hai…" : "Restore karo"}
              </button>
            </form>
          )}

          {err && <div className="alert">{err}</div>}

          <div className="footnote">
            <Lock size={14} />
            <span>
              Private key sirf is device pe rehti hai. Device aur recovery file dono gaye — account wapas nahi
              aayega. Server ke paas key nahi hai, isliye server madad nahi kar sakta.
            </span>
          </div>
        </div>
      </section>
    </div>
  );
}
