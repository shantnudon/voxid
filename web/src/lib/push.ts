import { api } from "./api";

export type PushStatus = "unsupported" | "denied" | "off" | "on";

export function pushSupported(): boolean {
  return (
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

function keyToBytes(base64: string): Uint8Array {
  const norm = base64.replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 === 0 ? "" : "=".repeat(4 - (norm.length % 4));
  const bin = atob(norm + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function registerSW(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  try {
    const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    await navigator.serviceWorker.ready;
    return reg;
  } catch {
    return null;
  }
}

export async function getPushStatus(): Promise<PushStatus> {
  if (!pushSupported()) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  return sub ? "on" : "off";
}

export async function enablePush(vapidPublicKey: string): Promise<PushStatus> {
  if (!pushSupported()) return "unsupported";

  const perm = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  if (perm !== "granted") return perm === "denied" ? "denied" : "off";

  try {
    const reg = await registerSW();
    if (!reg) return "off";

    const existing = await reg.pushManager.getSubscription();
    const sub =
      existing ??
      (await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyToBytes(vapidPublicKey) as unknown as BufferSource,
      }));

    await api.pushSubscribe(sub.toJSON() as {
      endpoint: string;
      keys: { p256dh: string; auth: string };
    });
    return "on";
  } catch {
    // iOS Safari without an installed PWA, or a browser without a push service.
    return "off";
  }
}

export async function disablePush(): Promise<PushStatus> {
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      await api.pushUnsubscribe(sub.endpoint).catch(() => {});
      await sub.unsubscribe().catch(() => {});
    }
  } catch {
    /* ignore */
  }
  return "off";
}

/** Called on boot: re-register an existing subscription so rotates/expired keys heal. */
export async function syncPush(vapidPublicKey: string): Promise<PushStatus> {
  if (!pushSupported() || Notification.permission !== "granted") return getPushStatus();
  try {
    const reg = await registerSW();
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return enablePush(vapidPublicKey);
    await api.pushSubscribe(sub.toJSON() as {
      endpoint: string;
      keys: { p256dh: string; auth: string };
    });
    return "on";
  } catch {
    return getPushStatus();
  }
}
