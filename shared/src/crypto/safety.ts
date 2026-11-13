/**
 * Safety code: a short human-comparable fingerprint of the two identities.
 * Both sides compute it locally from public keys and read it out loud
 * (or compare emoji) — this is what defeats a malicious signaling server.
 */

export const EMOJI = [
  "🐶", "🐱", "🦊", "🐻", "🐼", "🐨", "🐯", "🦁",
  "🐮", "🐷", "🐸", "🐵", "🐔", "🐧", "🦉", "🦇",
  "🐺", "🐗", "🐴", "🦄", "🐝", "🐛", "🦋", "🐌",
  "🐞", "🐢", "🐍", "🦎", "🐙", "🦑", "🦐", "🦀",
  "🐠", "🐟", "🐡", "🐬", "🐳", "🐋", "🦈", "🐊",
  "🐅", "🐆", "🦓", "🦍", "🦧", "🐘", "🦛", "🦏",
  "🐪", "🐫", "🦒", "🦘", "🐃", "🐂", "🐄", "🐎",
  "🐖", "🐏", "🐑", "🦙", "🐐", "🦌", "🐕", "🐈",
] as const;

const te = new TextEncoder();

export type SafetyCode = { emoji: string[]; digits: string };

export async function safetyCode(signPubA: string, signPubB: string, boxPubA: string, boxPubB: string): Promise<SafetyCode> {
  const pair = [signPubA, boxPubA, signPubB, boxPubB].sort();
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", te.encode(pair.join("|"))),
  );

  const emoji = [
    EMOJI[digest[0]! % EMOJI.length]!,
    EMOJI[digest[1]! % EMOJI.length]!,
    EMOJI[digest[2]! % EMOJI.length]!,
    EMOJI[digest[3]! % EMOJI.length]!,
  ];

  const num = ((digest[4]! << 16) | (digest[5]! << 8) | digest[6]!) % 100000;
  return { emoji, digits: String(num).padStart(5, "0") };
}
