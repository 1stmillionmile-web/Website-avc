"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  ["/brief", "Daily Brief"],
  ["/deals", "VC Deals"],
  ["/spotlight", "Deeptech Spotlight"],
  ["/news", "Sector News"],
  ["/signals", "Incubators & Grants"],
  ["/sources", "Sources"],
  ["/downloads", "Downloads"],
];

export default function Sidebar({ lastRun }) {
  const path = usePathname();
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
            Last run: {lastRun.started?.slice(0, 16).replace("T", " ")}
            <br />
            {lastRun.items_new} new items · {lastRun.deals_added} deals
          </>
        ) : (
          "No run yet."
        )}
      </div>
    </aside>
  );
}
