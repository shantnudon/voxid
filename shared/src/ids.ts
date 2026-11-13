/**
 * Public user IDs: short, speakable, ambiguity-free.
 * Random IDs look like "k7m2-p9qx"; custom IDs are user-claimed.
 *
 * Trust model: an ID is only a routing label. It is NOT an identity.
 * Identity = the keypair, bound to the ID with a self-signature.
 */

export const ID_MIN = 3;
export const ID_MAX = 20;

/** No 0/1/i/l/o: people read these IDs out loud. */
const LETTERS = "abcdefghjkmnpqrstuvwxyz";
const RANDOM_ALPHABET = `${LETTERS}23456789`;

const CUSTOM_RE = /^[a-z][a-z0-9_-]{2,19}$/;
const AMBIGUOUS_TAIL = /[01ilo]$/;

export const RESERVED: ReadonlySet<string> = new Set([
  "admin", "administrator", "root", "system", "sys", "support", "help", "info",
  "api", "app", "www", "web", "mail", "email", "smtp", "ns", "dns", "cdn",
  "static", "assets", "img", "images", "media", "file", "files", "download",
  "upload", "auth", "login", "logout", "signup", "register", "account",
  "settings", "profile", "user", "users", "me", "you", "self", "null", "undefined",
  "true", "false", "test", "demo", "example", "staging", "dev", "prod", "beta",
  "alpha", "official", "team", "staff", "mod", "moderator", "owner", "ceo",
  "security", "abuse", "report", "legal", "privacy", "terms", "tos", "dmca",
  "call", "calls", "chat", "message", "messages", "room", "voice", "voxid",
]);

export type IdCheck = { ok: true; id: string } | { ok: false; reason: string; message: string };

/** Trim, lowercase, drop a leading @. Never throws. */
export function normalizeId(raw: string): string {
  return raw.trim().toLowerCase().replace(/^@+/, "");
}

export function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const chars: string[] = [];
  // First char must be a letter: human IDs should pass the same rules as custom ones.
  chars.push(LETTERS.charAt(bytes[0]! % LETTERS.length));
  for (let i = 1; i < 8; i++) {
    chars.push(RANDOM_ALPHABET.charAt(bytes[i]! % RANDOM_ALPHABET.length));
  }
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

export function validateId(raw: string): IdCheck {
  const id = normalizeId(raw);
  if (!id) return { ok: false, reason: "empty", message: "ID khali hai" };
  if (id.length < ID_MIN) {
    return { ok: false, reason: "too_short", message: `Kam se kam ${ID_MIN} characters` };
  }
  if (id.length > ID_MAX) {
    return { ok: false, reason: "too_long", message: `Zyada se zyada ${ID_MAX} characters` };
  }
  if (!CUSTOM_RE.test(id)) {
    return {
      ok: false,
      reason: "charset",
      message: "Sirf a-z, 0-9, _ aur - chalega; pehla character letter ho",
    };
  }
  if (RESERVED.has(id)) {
    return { ok: false, reason: "reserved", message: "Ye ID reserved hai" };
  }
  if (AMBIGUOUS_TAIL.test(id)) {
    return {
      ok: false,
      reason: "ambiguous",
      message: "ID ke aakhir me 0, 1, i, l ya o mat rakho (bolne me confuse hota hai)",
    };
  }
  return { ok: true, id };
}

/** Server-side: the binding message a client must self-sign. */
export function bindingMessage(id: string, boxPub: string): string {
  return `id-binding:v1:${id}:${boxPub}`;
}
