"use client";
import { useMemo, useState } from "react";
import ExtLink from "./ExtLink";
import { dmy } from "./format";

// Headline list with filters, used by Sector News (facet = sectors) and Incubators & Grants (facet = kind).
const KIND_LABEL = { incubator: "Incubator", grant: "Grant", accelerator: "Accelerator / demo day", launch: "Launch (Product Hunt)" };

export default function ItemList({ items, facet, options }) {
  const [q, setQ] = useState("");
  const [pick, setPick] = useState("");
  const [source, setSource] = useState("");
  const [days, setDays] = useState("7");

  const sources = useMemo(() => [...new Set(items.map((i) => i.source))].sort(), [items]);
  const rows = useMemo(() => {
    const t = q.trim().toLowerCase();
    const cut = days ? new Date(Date.now() - Number(days) * 86400000).toISOString().slice(0, 10) : "";
    return items.filter((i) =>
      (!t || i.title.toLowerCase().includes(t)) &&
      (!pick || (facet === "sectors" ? (i.sectors || []).includes(pick) : i.kind === pick)) &&
      (!source || i.source === source) &&
      (!cut || i.date >= cut));
  }, [items, q, pick, source, days, facet]);

  return (
    <>
      <div className="filters">
        <input placeholder="Search headlines…" value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 240 }} />
        <select value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="">{facet === "sectors" ? "All sectors" : "All types"}</option>
          {options.map((o) => <option key={o} value={o}>{KIND_LABEL[o] || o}</option>)}
        </select>
        <select value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="">All sources</option>
          {sources.map((s) => <option key={s}>{s}</option>)}
        </select>
        <select value={days} onChange={(e) => setDays(e.target.value)}>
          <option value="1">Last 24 hours</option>
          <option value="7">Last 7 days</option>
          <option value="30">Last 30 days</option>
          <option value="">Everything kept</option>
        </select>
        <span className="muted">{rows.length} items</span>
      </div>
      {rows.length === 0 ? <div className="empty">Nothing here yet for these filters.</div> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Date</th><th>Headline</th><th>{facet === "sectors" ? "Sectors" : "Type / source"}</th><th>Publisher</th></tr></thead>
            <tbody>
              {rows.map((i) => (
                <tr key={i.id}>
                  <td style={{ whiteSpace: "nowrap" }}>{dmy(i.date)}</td>
                  <td><ExtLink href={i.url}>{i.title}</ExtLink></td>
                  <td>{facet === "sectors"
                    ? (i.sectors || []).map((s) => <span key={s} className="tag accent">{s}</span>)
                    : <><span className="tag accent">{KIND_LABEL[i.kind] || i.kind}</span> <span className="muted">{i.source}</span></>}</td>
                  <td className="muted">{i.publisher}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
