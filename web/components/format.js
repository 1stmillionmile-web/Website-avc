// Small helpers used by both server and browser code.

export function crore(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return "";
  if (n === 0) return "₹0";
  if (n < 1) return `₹${Math.round(n * 100)} L`;
  if (n >= 1000) return `₹${Math.round(n).toLocaleString("en-IN")} Cr`;
  return `₹${Number(n.toFixed(n < 10 ? 1 : 0))} Cr`;
}

export function shortDate(day) {
  if (!isDay(day)) return "";
  const d = new Date(day + "T00:00:00Z");
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

// "2026-11-30" -> "30-11-2026" (how dates are shown on the site and in downloads).
export function dmy(day) {
  return isDay(day) ? `${day.slice(8, 10)}-${day.slice(5, 7)}-${day.slice(0, 4)}` : "";
}

// "2026-11-30T09:11:00+05:30" -> "30-11-2026 09:11"
export function dmyTime(iso) {
  if (typeof iso !== "string") return "";
  const day = dmy(iso.slice(0, 10));
  return day ? `${day} ${iso.slice(11, 16)}`.trim() : "";
}

// "2026-11-30" -> "Monday, 30 November 2026"
export function longDate(day) {
  if (!isDay(day)) return "";
  return new Date(day + "T00:00:00Z").toLocaleDateString("en-GB", {
    weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

// Asha Interests buckets. A deal goes to the first bucket whose rule matches its sector or industry.
export const BUCKETS = [
  { name: "Healthcare & Biotech", sectors: ["Healthcare"],
    words: /health|bio|medic|medtech|pharma|diagnos|genom|clinic|hospital|therapeut|drug|wellness/i },
  { name: "Financial Services", sectors: ["Financial Services"], words: null },
  { name: "Manufacturing & Industrials", sectors: ["Manufacturing"],
    words: /manufactur|industrial|factory|robot|semiconductor|chip|electronics|machin|automation|drone|defen[cs]e|aerospace|logistics|supply chain/i },
  { name: "Climate & Deeptech", sectors: ["Sustainability", "Deeptech"],
    words: /climate|clean|carbon|solar|energy|battery|\bev\b|electric vehicle|hydrogen|space|rocket|satellite|quantum|deeptech|deep tech/i },
  { name: "Other Sectors", sectors: [], words: null },
];

export function bucketOf(d) {
  const text = `${d.industry || ""} ${d.startup || ""}`;
  for (const b of BUCKETS) {
    if (b.sectors.includes(d.sector) || (b.words && b.words.test(text))) return b.name;
  }
  return "Other Sectors";
}

// True only for a real calendar date written as YYYY-MM-DD (rejects 2026-13-45 etc.).
export function isDay(v) {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

// Links come from outside news feeds. Only allow normal web links (http/https);
// anything else (javascript:, data:, …) becomes null and is shown as plain text.
export function safeUrl(v) {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

const DEAL_COLUMNS = [
  ["Date", (d) => dmy(d.date)],
  ["Startup", (d) => d.startup],
  ["Website", (d) => d.website],
  ["Sector", (d) => d.sector],
  ["Industry", (d) => d.industry],
  ["Stage", (d) => d.stage],
  ["Amount", (d) => d.amount],
  ["Amount (INR Cr)", (d) => (d.amount_inr_cr ?? "")],
  ["Lead investor", (d) => d.lead_investor],
  ["Investors", (d) => (d.investors || []).join("; ")],
  ["Founders", (d) => d.founders],
  ["Valuation", (d) => d.valuation],
  ["Region", (d) => d.region],
  ["Source", (d) => d.source],
  ["Source URL", (d) => d.source_url],
  ["Needs check", (d) => (d.check ? "yes" : "")],
];

function cell(v) {
  let s = String(v ?? "");
  // Text from the news could start with = + - @ and run as a formula in Excel. A leading ' stops that.
  if (/^[=+\-@\t\r]/.test(s) && typeof v !== "number") s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function dealsToCsv(deals) {
  const rows = [DEAL_COLUMNS.map(([h]) => h).join(",")];
  for (const d of deals) rows.push(DEAL_COLUMNS.map(([, f]) => cell(f(d))).join(","));
  return "﻿" + rows.join("\r\n") + "\r\n"; // BOM so Excel shows ₹ correctly
}
