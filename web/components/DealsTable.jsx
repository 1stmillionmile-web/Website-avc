"use client";
import { useMemo, useState } from "react";
import { crore, dealsToCsv } from "./format";

const STAGES = ["Pre-seed", "Seed", "Pre-Series A", "Series A", "Series B", "Series C", "Series D+", "Bridge", "Debt", "Grant", "Undisclosed"];

export default function DealsTable({ deals, sectors, initialFrom = "", initialTo = "" }) {
  const [q, setQ] = useState("");
  const [sector, setSector] = useState("");
  const [stage, setStage] = useState("");
  const [region, setRegion] = useState("india");
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);
  const [checkOnly, setCheckOnly] = useState(false);

  const rows = useMemo(() => {
    const t = q.trim().toLowerCase();
    return deals.filter((d) =>
      (!t || [d.startup, d.industry, d.lead_investor, d.founders, ...(d.investors || [])].join(" ").toLowerCase().includes(t)) &&
      (!sector || d.sector === sector) &&
      (!stage || d.stage === stage) &&
      (!region || d.region === region) &&
      (!from || d.date >= from) && (!to || d.date <= to) &&
      (!checkOnly || d.check));
  }, [deals, q, sector, stage, region, from, to, checkOnly]);

  function download() {
    const blob = new Blob([dealsToCsv(rows)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `vc-deals-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <>
      <div className="filters">
        <input placeholder="Search startup, investor, founder…" value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 260 }} />
        <select value={sector} onChange={(e) => setSector(e.target.value)}>
          <option value="">All sectors</option>
          {sectors.map((s) => <option key={s}>{s}</option>)}
        </select>
        <select value={stage} onChange={(e) => setStage(e.target.value)}>
          <option value="">All stages</option>
          {STAGES.map((s) => <option key={s}>{s}</option>)}
        </select>
        <label className="row">From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="row">To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <label className="row"><input type="checkbox" checked={checkOnly} onChange={(e) => setCheckOnly(e.target.checked)} /> needs check</label>
        <button onClick={download}>Download CSV ({rows.length})</button>
      </div>
      {rows.length === 0 ? <div className="empty">No deals match. {deals.length === 0 && "Add a Gemini key and run the pipeline."}</div> : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Date</th><th>Startup</th><th>Sector / industry</th><th>Stage</th><th>Amount</th><th>Investors</th><th>Founders</th><th>Source</th></tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id}>
                  <td style={{ whiteSpace: "nowrap" }}>{d.date}</td>
                  <td><b>{d.startup}</b>{d.website && <><br /><a href={d.website.startsWith("http") ? d.website : `https://${d.website}`} target="_blank" rel="noreferrer">{d.website}</a></>}</td>
                  <td><span className="tag accent">{d.sector}</span><br /><span className="muted">{d.industry}</span></td>
                  <td>{d.stage}</td>
                  <td style={{ whiteSpace: "nowrap" }}>{d.amount || <span className="muted">Not disclosed</span>}
                    {d.amount_inr_cr != null && <><br /><span className="muted">≈ {crore(d.amount_inr_cr)}</span></>}
                    {d.valuation && <><br /><span className="muted">val. {d.valuation}</span></>}
                    {d.check && <><br /><span className="tag warn">check</span></>}</td>
                  <td>{d.lead_investor && <><b>{d.lead_investor}</b> (lead)<br /></>}{(d.investors || []).filter((i) => i !== d.lead_investor).join(", ") || (!d.lead_investor && <span className="muted">Not disclosed</span>)}</td>
                  <td>{d.founders || <span className="muted">—</span>}</td>
                  <td>{(d.sources || [{ name: d.source, url: d.source_url }]).map((s, i) => (
                    <div key={i}><a href={s.url} target="_blank" rel="noreferrer">{s.name}</a></div>))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
