/**
 * Platform glue for "keep the call alive when the app is not in front".
 *
 * What browsers actually allow:
 *  - Wake Lock (Chrome/Edge/Android, Safari 16.4+): keeps the screen (and page) awake.
 *  - MediaSession: puts the call on the lock screen and makes the OS treat it as audio.
 *  - navigator.audioSession (Safari): "play-and-record" keeps the mic + output routing sane.
 *  - Notification: only fires while the page is alive; iOS needs an installed PWA + Web Push.
 *
 * Nothing here can defeat iOS suspending JS in the background. It does keep Android and
 * desktop calls alive, and it stops the page from freezing during an active call.
 */

const BATTERY_KEY = "voxid:battery-saver";

export function batterySaver(): boolean {
  try {
    return localStorage.getItem(BATTERY_KEY) === "1";
  } catch {
    return false;
  }
}

export function applyBatterySaver(on: boolean) {
  try {
    localStorage.setItem(BATTERY_KEY, on ? "1" : "0");
  } catch {
    /* private mode */
  }
  document.body.classList.toggle("battery-saver", on);
}

/* ------------------------------- wake lock -------------------------------- */

let wake: { release: () => Promise<void>; addEventListener: (t: string, f: () => void) => void } | null = null;
let wantWake = false;

export async function acquireWake(): Promise<boolean> {
  wantWake = true;
  const wl = (navigator as unknown as { wakeLock?: { request: (t: string) => Promise<typeof wake> } }).wakeLock;
  if (!wl) return false;
  if (wake) return true;
  try {
    wake = await wl.request("screen");
    wake?.addEventListener("release", () => {
      wake = null;
    });
    return true;
  } catch {
    return false;
  }
}

export function releaseWake(): void {
  wantWake = false;
  void wake?.release().catch(() => {});
  wake = null;
}

// The OS releases the lock when the tab hides; take it back when it returns mid-call.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && wantWake && !wake) void acquireWake();
});

/* ----------------------------- audio session ------------------------------ */

export function setCallAudioSession(active: boolean): void {
  const s = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
  if (!s) return;
  try {
    s.type = active ? "play-and-record" : "auto";
  } catch {
    /* unsupported value */
  }
}

/* ------------------------------ media session ----------------------------- */

type CallHandlers = { hangup: () => void; toggleMute: () => void; accept?: () => void };

export function publishCall(peer: string, handlers: CallHandlers): void {
  const ms = (navigator as unknown as { mediaSession?: MediaSession }).mediaSession;
  if (!ms) return;
  try {
    ms.metadata = new MediaMetadata({
      title: `@${peer}`,
      artist: "voxid · encrypted call",
      album: "voxid",
    });
    ms.playbackState = "playing";
    const anyMs = ms as unknown as {
      setActionHandler: (a: string, f: (() => void) | null) => void;
    };
    anyMs.setActionHandler("hangup", handlers.hangup);
    anyMs.setActionHandler("togglemicrophone", handlers.toggleMute);
  } catch {
    /* older Safari */
  }
}

export function clearCall(): void {
  const ms = (navigator as unknown as { mediaSession?: MediaSession }).mediaSession;
  if (!ms) return;
  try {
    ms.metadata = null;
    ms.playbackState = "none";
    const anyMs = ms as unknown as {
      setActionHandler: (a: string, f: (() => void) | null) => void;
    };
    for (const a of ["hangup", "togglemicrophone", "play", "pause", "stop"]) {
      anyMs.setActionHandler(a, null);
    }
  } catch {
    /* ignore */
  }
}

/* ------------------------------- notifications ----------------------------- */

let callNote: Notification | null = null;

export function notifySupported(): boolean {
  return typeof window !== "undefined" && "Notification" in window;
}

export function notifyState(): "unsupported" | "default" | "granted" | "denied" {
  if (!notifySupported()) return "unsupported";
  return Notification.permission;
}

export async function askNotify(): Promise<boolean> {
  if (!notifySupported()) return false;
  if (Notification.permission === "granted") return true;
  try {
    return (await Notification.requestPermission()) === "granted";
  } catch {
    return false;
  }
}

/** Only useful while the page is alive (Android/desktop). iOS needs an installed PWA + push. */
export function notifyIncoming(peer: string): void {
  if (!notifySupported() || Notification.permission !== "granted") return;
  if (document.visibilityState === "visible") return;
  try {
    callNote?.close();
    callNote = new Notification("Incoming call", {
      body: `@${peer} tumhe call kar raha hai`,
      tag: "voxid-incoming-call",
      requireInteraction: true,
      silent: false,
    });
    callNote.onclick = () => {
      window.focus();
      closeCallNote();
    };
  } catch {
    /* some browsers need a service worker */
  }
}

export function closeCallNote(): void {
  try {
    callNote?.close();
  } catch {
    /* ignore */
  }
  callNote = null;
}
