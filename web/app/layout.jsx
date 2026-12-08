import "./globals.css";
import Sidebar from "@/components/Sidebar";
import DownloadReminder from "@/components/DownloadReminder";
import { getSettings, getState } from "@/lib/data";
import { cookies } from "next/headers";
import { COOKIE, loginConfig, readToken } from "@/lib/session";

export const dynamic = "force-dynamic"; // always read the latest JSON files

export const metadata = {
  title: "Startup Radar",
  description: "Startup funding and sector tracker",
  referrer: "no-referrer",
  // Private tool: keep it out of Google and other search engines.
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false, noimageindex: true } },
};

// The login and "not found" pages use this layout too, so run details are only sent to logged-in browsers.
async function loggedIn() {
  const { password, secret, ready } = loginConfig();
  if (!ready) return process.env.NODE_ENV !== "production"; // same rule as middleware.js
  return !!(await readToken((await cookies()).get(COOKIE)?.value, secret, password));
}

export default async function RootLayout({ children }) {
  const run = (await loggedIn()) ? getState().runs?.[0] : null;
  const lastRun = run ? { started: run.started, items_new: run.items_new, deals_added: run.deals_added } : null;
  const every = getSettings().download_reminder_days || 7;
  return (
    <html lang="en">
      <body>
        <div className="app">
          <Sidebar lastRun={lastRun} />
          <main className="main">
            <DownloadReminder every={every} />
            {children}
          </main>
        </div>
      </body>
    </html>
  );
}
