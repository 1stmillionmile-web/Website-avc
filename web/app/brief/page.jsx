import Brief from "@/components/Brief";
import { getDeals, getNews, getSignals, todayIST } from "@/lib/data";
import { isDay } from "@/components/format";

export default async function BriefPage({ searchParams }) {
  const sp = await searchParams;
  const deals = getDeals();
  const news = getNews();
  const signals = getSignals().filter((s) => s.kind !== "launch");
  const days = [...new Set([...deals, ...news, ...signals].map((x) => x.date))].sort().reverse();
  const day = isDay(sp?.day) ? sp.day : days[0] || todayIST(); // ignore a broken ?day= in the address
  return (
    <Brief
      day={day}
      days={days}
      dealCount={deals.filter((d) => d.date === day).length}
      signals={signals.filter((s) => s.date === day)}
      news={news.filter((n) => n.date === day)}
    />
  );
}
