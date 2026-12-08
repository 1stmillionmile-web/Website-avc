// POST {password} -> sets the login cookie. Wrong tries are slowed down and capped per address.
import { NextResponse } from "next/server";
import { COOKIE, cookieOptions, loginConfig, makeToken, passwordMatches } from "@/lib/session";

export const dynamic = "force-dynamic";

const WINDOW = 15 * 60 * 1000; // 15 minutes
const LIMIT = 10; // wrong tries allowed per address in that window
const fails = (globalThis.__radarLoginFails ||= new Map());

function addressOf(req) {
  return (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "local";
}

const reply = (body, status) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req) {
  const { password, secret, ready } = loginConfig();
  if (!ready) return reply({ error: "Login is not set up yet." }, 503);
  if (!(req.headers.get("content-type") || "").includes("application/json")) return reply({ error: "Bad request." }, 400);

  const now = Date.now();
  if (fails.size > 5000) fails.clear();
  const who = addressOf(req);
  const recent = (fails.get(who) || []).filter((t) => now - t < WINDOW);
  if (recent.length >= LIMIT) return reply({ error: "Too many wrong tries. Please wait 15 minutes." }, 429);
  // Count this try *before* checking it, so many tries sent at the same moment can't all slip past the limit.
  recent.push(now);
  fails.set(who, recent);

  let given = "";
  try {
    const body = await req.json();
    if (typeof body?.password === "string") given = body.password.slice(0, 200);
  } catch {}

  if (!given || !(await passwordMatches(given, secret, password))) {
    await new Promise((r) => setTimeout(r, 1000)); // makes guessing slow
    return reply({ error: "Wrong password." }, 401);
  }

  fails.delete(who); // right password: forget this address's wrong tries
  const res = reply({ ok: true }, 200);
  res.cookies.set(COOKIE, await makeToken(secret, password), cookieOptions());
  return res;
}
