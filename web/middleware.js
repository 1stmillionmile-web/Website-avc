// Runs before every page and API request: no valid login cookie -> login page (or 401 for data links).
import { NextResponse } from "next/server";
import { COOKIE, RENEW_AFTER, cookieOptions, loginConfig, makeToken, readToken } from "./lib/session";

const OPEN = new Set(["/login", "/api/login"]);

export async function middleware(req) {
  const { pathname, search } = req.nextUrl;
  if (OPEN.has(pathname)) return NextResponse.next();

  const { password, secret, ready } = loginConfig();
  if (!ready) {
    // On this laptop without a password set, the site stays open for building and testing.
    if (process.env.NODE_ENV !== "production") return NextResponse.next();
    // Live site with no password set: stay locked rather than open.
    return new NextResponse("Login is not set up yet: add SITE_PASSWORD and SITE_SECRET in Vercel, then redeploy.", {
      status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  }

  const session = await readToken(req.cookies.get(COOKIE)?.value, secret, password);
  if (!session) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Please log in." }, { status: 401, headers: { "Cache-Control": "no-store" } });
    }
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    if (pathname !== "/") url.searchParams.set("next", pathname + search);
    return NextResponse.redirect(url);
  }

  const res = NextResponse.next();
  res.headers.set("Cache-Control", "private, no-store"); // never keep logged-in pages in a shared cache
  if (session.age > RENEW_AFTER) res.cookies.set(COOKIE, await makeToken(secret, password), cookieOptions());
  return res;
}

export const config = {
  // Everything except Next.js's own static files and robots.txt.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|robots.txt).*)"],
};
