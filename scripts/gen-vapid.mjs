import fs from "node:fs";

const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const jwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
const raw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));

const b64u = (u) => Buffer.from(u).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

fs.writeFileSync("/tmp/vapid-private.json", JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }));
fs.writeFileSync("/tmp/vapid-public.txt", b64u(raw));
console.log("wrote /tmp/vapid-private.json + /tmp/vapid-public.txt");
console.log("public:", b64u(raw));
