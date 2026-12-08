// POST -> removes the login cookie from this browser.
import { NextResponse } from "next/server";
import { COOKIE, cookieOptions } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function POST() {
  const res = NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  res.cookies.set(COOKIE, "", cookieOptions(0));
  return res;
}
