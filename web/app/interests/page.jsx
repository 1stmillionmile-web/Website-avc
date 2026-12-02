// Asha Interests: the last 14 days of funding rounds, sorted into Asha's buckets, shown as boxes.
import { Lato, Oswald } from "next/font/google";
import InterestCards from "@/components/InterestCards";
import { getDeals } from "@/lib/data";
import { bucketOf, safeUrl } from "@/components/format";

// Fonts are downloaded at build time and served from this site (no outside requests).
const heading = Oswald({ subsets: ["latin"], weight: ["500", "700"], variable: "--font-heading" });
const body = Lato({ subsets: ["latin"], weight: ["400", "700"], style: ["normal", "italic"], variable: "--font-body" });

// "$75 Mn" -> "$75 million", "Rs 95.75 Cr" -> "₹95.75 Cr"
function money(text) {
  return String(text || "")
    .replace(/^\s*(rs\.?|inr)\s*/i, "₹")
    .replace(/\bmn\b/gi, "million")
    .replace(/\bbn\b/gi, "billion")
    .trim();
}

// Prefer the publisher's own article over a Google News redirect link.
function storyLink(d) {
  const links = [...(d.sources || []).map((s) => s.url), d.source_url].map(safeUrl).filter(Boolean);
  return links.find((u) => !u.includes("news.google.com")) || links[0] || null;
}

export default function InterestsPage() {
  const deals = getDeals().map((d) => {
    const backers = [d.lead_investor, ...(d.investors || [])].filter(Boolean);
    return {
      id: d.id || `${d.date}-${d.startup}`,
      date: d.date,
      bucket: bucketOf(d),
      industry: d.industry || "",
      startup: d.startup,
      raised: d.amount ? `Raised ${money(d.amount)}` : "Amount not disclosed",
      // "Z47, Quona Capital" may come as one entry and again as separate ones: split, then drop repeats.
      backers: [...new Map(backers.flatMap((b) => String(b).split(","))
        .map((b) => b.trim()).filter(Boolean)
        .map((b) => [b.toLowerCase().replace(/\s+/g, " "), b])).values()].join(", "),
      valuation: d.valuation ? `Valuation ${money(d.valuation)}` : "",
      story: storyLink(d),
    };
  });
  return (
    <div className={`${heading.variable} ${body.variable}`}>
      <h1>Asha Interests</h1>
      <p className="sub">Funding rounds from the last 14 days, grouped by Asha&apos;s focus areas.</p>
      <InterestCards deals={deals} />
    </div>
  );
}
