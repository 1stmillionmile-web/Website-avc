import "./globals.css";
import Sidebar from "@/components/Sidebar";
import DownloadReminder from "@/components/DownloadReminder";
import { getSettings, getState } from "@/lib/data";

export const dynamic = "force-dynamic"; // always read the latest JSON files

export const metadata = { title: "Startup Radar", description: "Startup funding and sector tracker" };

export default function RootLayout({ children }) {
  const lastRun = getState().runs?.[0] || null;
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
