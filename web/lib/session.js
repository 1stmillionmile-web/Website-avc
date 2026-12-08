// Team-password login. Used by middleware.js (every request) and the login/logout routes.
// Web Crypto only, so it runs both in Vercel's edge middleware and in normal routes.
//
// Vercel environment variables (never in code or git):
//   SITE_PASSWORD  the team password (at least 7 characters)
//   SITE_SECRET    a long random string used to sign the login cookie (at least 32 characters)
// Changing either one logs everyone out.

const enc = new TextEncoder();
const DAY = 86400; // seconds

export const COOKIE = "radar_session";
export const MAX_AGE = 180 * DAY; // unused for 180 days -> asked to log in again
export const RENEW_AFTER = 1 * DAY; // anyone who uses the site gets a fresh 180 days (at most once a day)

export function loginConfig() {
  const password = process.env.SITE_PASSWORD || "";
  const secret = process.env.SITE_SECRET || "";
  return { password, secret, ready: password.length >= 7 && secret.length >= 32 };
}

function b64url(buf) {
  let s = "";
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function mac(secret, text) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(text)));
}

// Compares in constant time, so the answer time gives nothing away.
function same(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function passwordMatches(given, secret, password) {
  return same(await mac(secret, `pw|${given}`), await mac(secret, `pw|${password}`));
}

// Cookie value: v1.<issued, unix seconds>.<signature>. The signature also covers the password,
// so a new password makes every old cookie invalid.
export async function makeToken(secret, password, now = Date.now()) {
  const body = `v1.${Math.floor(now / 1000)}`;
  return `${body}.${await mac(secret, `${body}|${await mac(secret, `pw|${password}`)}`)}`;
}

export async function readToken(token, secret, password, now = Date.now()) {
  if (typeof token !== "string" || token.length > 200) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1" || !/^\d{1,12}$/.test(parts[1])) return null;
  const age = Math.floor(now / 1000) - Number(parts[1]);
  if (age < -300 || age > MAX_AGE) return null;
  const want = await mac(secret, `v1.${parts[1]}|${await mac(secret, `pw|${password}`)}`);
  return same(want, parts[2]) ? { age } : null;
}

export function cookieOptions(maxAge = MAX_AGE) {
  return { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge };
}

// Only send people back to a page on this site after login (never to another website).
// Browsers silently drop tabs/newlines in addresses ("/<tab>/evil.com" becomes "//evil.com"),
// so any space, control character or backslash is refused outright.
export function safeNext(next) {
  return typeof next === "string" && next.length <= 500 && /^\/(?!\/)[^\\\s\x00-\x1f\x7f]*$/.test(next) && !next.startsWith("/login")
    ? next
    : "/brief";
}
