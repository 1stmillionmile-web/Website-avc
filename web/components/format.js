// Small helpers used by both server and browser code.

export function crore(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return "";
  if (n === 0) return "₹0";
  if (n < 1) return `₹${Math.round(n * 100)} L`;
  if (n >= 1000) return `₹${Math.round(n).toLocaleString("en-IN")} Cr`;
  return `₹${Number(n.toFixed(n < 10 ? 1 : 0))} Cr`;
}

export function shortDate(day) {
  if (!day) return "";
  const d = new Date(day + "T00:00:00Z");
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

const DEAL_COLUMNS = [
  ["Date", (d) => d.date],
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
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function dealsToCsv(deals) {
  const rows = [DEAL_COLUMNS.map(([h]) => h).join(",")];
  for (const d of deals) rows.push(DEAL_COLUMNS.map(([, f]) => cell(f(d))).join(","));
  return "﻿" + rows.join("\r\n") + "\r\n"; // BOM so Excel shows ₹ correctly
}
