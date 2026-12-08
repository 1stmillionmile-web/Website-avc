"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { dmyTime } from "./format";

const TABS = [
  ["/brief", "Daily Brief"],
  ["/deals", "VC Deals"],
  ["/interests", "Asha Interests"],
  ["/stealth", "Stealth Founders"],
  ["/review", "Final Review"],
  ["/news", "Sector News"],
  ["/signals", "Incubators & Grants"],
  ["/sources", "Sources"],
  ["/downloads", "Downloads"],
];

export default function Sidebar({ lastRun }) {
  const path = usePathname();
  if (path === "/login") return null;

  async function logOut() {
    try {
      await fetch("/api/logout", { method: "POST" });
    } catch {}
    window.location.href = "/login";
  }

  return (
    <aside className="side">
      <div className="brand">
        Startup Radar
        <small>Indian startup funding tracker</small>
      </div>
      <nav className="nav">
        {TABS.map(([href, label]) => (
          <Link key={href} href={href} className={path.startsWith(href) ? "active" : ""}>
            {label}
          </Link>
        ))}
      </nav>
      <div className="side-foot">
        {lastRun ? (
          <>
            Last run: {dmyTime(lastRun.started)}
            <br />
            {lastRun.items_new} new items · {lastRun.deals_added} deals
          </>
        ) : (
          "No run yet."
        )}
        <br />
        <button type="button" className="logout" onClick={logOut}>Log out</button>
      </div>
    </aside>
  );
}
