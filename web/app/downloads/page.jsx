import DownloadPanel from "@/components/DownloadPanel";
import { addDays, todayIST } from "@/lib/data";

export default function DownloadsPage() {
  const today = todayIST();
  return (
    <>
      <h1>Downloads</h1>
      <p className="sub">Download the week once a week. The site reminds you when 7 days pass without a download.</p>
      <DownloadPanel defaultFrom={addDays(today, -6)} defaultTo={today} />
    </>
  );
}
