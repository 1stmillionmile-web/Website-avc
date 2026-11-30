// Weekly download. The browser records the time (see DownloadReminder.jsx); nothing is saved here.
import { getDeals, getNews, getSignals, getSpotlights } from "@/lib/data";
import { dealsToCsv } from "@/components/format";

export const dynamic = "force-dynamic";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(req) {
  const p = new URL(req.url).searchParams;
  const from = p.get("from"), to = p.get("to"), type = p.get("type") || "deals-csv";
  if (!DAY.test(from || "") || !DAY.test(to || "") || from > to) {
    return new Response("Pick a valid date range.", { status: 400 });
  }
  const inRange = (x) => x.date >= from && x.date <= to;
  const deals = getDeals().filter(inRange);

  const at = new Date().toISOString();

  if (type === "week-json") {
    const body = {
      from, to, exported_at: at,
      deals,
      news: getNews().filter(inRange),
      signals: getSignals().filter(inRange),
      spotlight: getSpotlights().filter(inRange),
    };
    return new Response(JSON.stringify(body, null, 2), {
      headers: { "Content-Type": "application/json", "Content-Disposition": `attachment; filename="startup-radar-${from}-to-${to}.json"` },
    });
  }
  return new Response(dealsToCsv(deals), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="vc-deals-${from}-to-${to}.csv"` },
  });
}
