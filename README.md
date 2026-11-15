# voxid

Private 1:1 voice calls and end-to-end encrypted text. You get a short ID, share it, and that's the
whole onboarding.

**Live:** https://voxid.zeekaboo.workers.dev
**Source:** https://github.com/shantnudon/voxid

- **Calls** run peer-to-peer over WebRTC (DTLS-SRTP). The server only exchanges signaling.
- **Messages** are sealed in the browser (X25519 + HKDF + AES-256-GCM). The server stores ciphertext.
- **Identity** is a keypair on your device. The ID is just a label, bound to the keys by a signature.
- **Runs free** on Cloudflare Workers + Durable Objects + D1 (and has a documented path to self-host).
- **Background alerts** over Web Push: the app being closed still rings your phone.

```
Browser A ──WSS──► Worker ──► D1 (directory)
                     └────► UserDO (per-user mailbox, ring, inbox)
Browser A ◄════ P2P media (DTLS-SRTP) ════► Browser B
                     │
                 TURN only when NAT demands it
```

## What is and isn't private

| Thing | Protected? |
|---|---|
| Call audio | ✅ P2P, DTLS-SRTP |
| Message content | ✅ client-side encryption |
| Message size/timing | ⚠️ padded into buckets, but timing is visible |
| Who calls whom, when | ❌ metadata is visible to the server |
| Your IP to the other party | ❌ P2P reveals it (use relay-only if that matters) |
| Your IP to the server | ❌ unavoidable |

Threat-model notes:

- A malicious server can swap public keys during signaling. That's why every call shows a **safety
  code** (4 emoji + 5 digits) and every SDP fingerprint is signed with the caller's identity key.
  Verify it once, then the contact is pinned.
- No forward secrecy yet: one ephemeral key per message, but long-term key compromise would expose
  past messages. v2 = double ratchet.
- Push payloads carry only sender metadata (`from`, `callId`) — never message content.
- Multi-device is not supported: one ID = one device key.

## Local development

```bash
pnpm install
cp .dev.vars.example .dev.vars
pnpm build                      # builds web/dist (the Worker serves it)
npx wrangler d1 migrations apply voxid --local
npx wrangler dev --port 8787    # http://localhost:8787
```

For UI work with hot reload:

```bash
npx wrangler dev --port 8787          # terminal 1: API + WS
pnpm dev                              # terminal 2: Vite on :5173, proxies /api
```

Tests:

```bash
pnpm test          # 26 unit tests: crypto round-trips, push encryption, VAPID JWT, ID rules
pnpm typecheck
bun tests/smoke.ts # 19 end-to-end checks against a running instance
bun scripts/push-e2e.ts   # acts as a fake push service: verifies encryption + VAPID + payload
VOXID_BASE=https://voxid.zeekaboo.workers.dev bun tests/smoke.ts   # against production
```

Visual QA (optional, needs Playwright + a local Chromium):

```bash
node scripts/shots.mjs        # screenshots of every screen into /tmp/shots
```

## Deploy (Cloudflare, free tier)

```bash
npx wrangler login

# 1. Directory database
npx wrangler d1 create voxid
#    copy the printed database_id into wrangler.jsonc

npx wrangler d1 migrations apply voxid --remote

# 2. Secrets
openssl rand -base64 32 | npx wrangler secret put AUTH_HMAC
# optional: TURN key, Turnstile secret (see below)

# Web Push (required for background call alerts)
node scripts/gen-vapid.mjs        # prints the public key, writes the private key to /tmp
#   -> put the public key in wrangler.jsonc vars as VAPID_PUBLIC
cat /tmp/vapid-private.json | npx wrangler secret put VAPID_PRIVATE

# 3. Ship
pnpm build && npx wrangler deploy
```

Then set your real host in `wrangler.jsonc`:

```jsonc
"vars": {
  "ENVIRONMENT": "production",
  "INSTANCE_NAME": "voxid.your-subdomain.workers.dev",
  "WS_HEARTBEAT_MS": "0"
}
```

### TURN (needed for ~15% of calls behind NAT)

STUN alone works on friendly networks. For the rest, use Cloudflare's free TURN tier
(1 TB/month free, $0.05/GB after):

```bash
npx wrangler secret put TURN_KEY_ID
npx wrangler secret put TURN_API_TOKEN
```

and set `"TURN_MODE": "cloudflare"` in `vars`.

Self-hosting instead? Use coturn and set:

```jsonc
"TURN_MODE": "coturn",
// secrets: TURN_URL (e.g. turn:turn.example.com:3478), TURN_SECRET
```

> ⚠️ Cloudflare Tunnel cannot carry TURN (no UDP). If you self-host the app on a home box behind a
> tunnel, keep TURN on Cloudflare or on a separate VPS.

### Turnstile (abuse protection)

Create a Turnstile site key + secret, put the secret in `TURNSTILE_SECRET`; `/api/config` will expose
`features.turnstile`, and signup starts verifying. The frontend widget hook is not wired yet — until
then, leave `TURNSTILE_SECRET` unset.

## Free tier budget (Workers free plan)

| Resource | Free | What it means |
|---|---|---|
| Worker requests | 100k/day | ~5k call setups + 40k messages/day |
| Durable Object requests | 100k/day | hibernation keeps idle sockets free |
| DO storage | 5 GB | 30-day ciphertext TTL, ~4M messages |
| D1 | 5M row reads / 100k writes per day | one lookup = one read |
| TURN | 1,000 GB/month | audio is ~40 kbps; this is a lot of call-hours |

Design rules that keep it free: no polling, non-trickle ICE (one SDP per call), in-call chat over a
data channel, hibernatable WebSockets, and no R2/images/stream.

## Layout

```
shared/          protocol, IDs, crypto (pure, no I/O — shared by web and worker)
worker/src/      Hono app, auth, DO mailbox, TURN credentials
worker/migrations D1 schema
web/src/         React app + WebRTC state machine
tests/           crypto + ID unit tests
```

## Background calls & battery

What the app does now:

- **Wake lock** during a call (re-acquired when you return), so the screen can be off and the page is not frozen.
- **MediaSession** metadata + lock-screen hangup/mute; `audioSession = "play-and-record"` on iOS.
- **Never hangs up on a `disconnected` peer state while hidden** — mobile browsers report that on every app switch. 20s grace, and only while visible.
- **Web Push** when the target has no open socket: the Durable Object wakes the device, keeps the call ringing for 60s and the caller never sees a false "offline".
- Reconnects on `visibilitychange` / `online` / `pageshow`, with a low-frequency keepalive only during a call.
- System notification for an incoming call while the tab is hidden (Android + desktop).
- **Battery saver** toggle (Settings) removes blur, gradients and animations; animations pause whenever the tab is hidden; the call timer stops ticking in the background; the ringtone self-stops after 45s.

Honest limits:

- **iOS Safari suspends JavaScript in the background.** With Web Push you still get the call notification, but only if the app is installed to the Home Screen (iOS 16.4+). An in-progress call does not survive backgrounding on iOS.
- Chrome on Android keeps an active audio call alive; a *ringing* call is woken by the push notification.

## Known gaps

- Read receipts, presence and block/report screens are still UI-less (DB tables exist).
- iOS requires "Add to Home Screen" before push works; there is no apple-touch-icon PNG yet.
- Turnstile client widget not rendered.
- Keys are stored unencrypted in IndexedDB (device storage is the boundary); the recovery export is
  passphrase-encrypted.
- No group calls, video, file transfer — 1:1 audio + text by design.

## License

Not chosen yet. AGPL-3.0 keeps hosted forks open; Apache-2.0 maximizes adoption.
