// Daily Brief: what else happened that day (incubators, grants, sector headlines). Built from the data files, no AI.
// Funding rounds live only in the VC Deals tab, so they are not repeated here.
import Link from "next/link";
import { shortDate } from "./format";

export default function Brief({ day, days, dealCount, signals, news }) {
  const idx = days.indexOf(day);
  const prev = idx >= 0 && idx < days.length - 1 ? days[idx + 1] : null;
  const next = idx > 0 ? days[idx - 1] : null;
  const bySector = {};
  for (const n of news) for (const s of n.sectors?.length ? n.sectors : ["Other"]) (bySector[s] ||= []).push(n);

  return (
    <>
      <h1>Daily Brief</h1>
      <p className="sub">Incubator, grant and sector headlines for {shortDate(day)}. Headlines only, no summaries.</p>
      <div className="datenav">
        {prev ? <Link href={`/brief?day=${prev}`}>← {shortDate(prev)}</Link> : <span className="muted">←</span>}
        <b>{shortDate(day)}</b>
        {next ? <Link href={`/brief?day=${next}`}>{shortDate(next)} →</Link> : <span className="muted">→</span>}
      </div>

      <div className="card">
        {dealCount > 0
          ? <>{dealCount} funding round{dealCount > 1 ? "s" : ""} on this day. <Link href={`/deals?from=${day}&to=${day}`}>See them in VC Deals →</Link></>
          : <span className="muted">No funding rounds recorded on this day.</span>}
      </div>

      <h2>Incubators, grants & demo days ({signals.length})</h2>
      {signals.length ? (
        <ul className="points">
          {signals.map((s) => (
            <li key={s.id}>
              <span className="tag">{s.source}</span> <a href={s.url} target="_blank" rel="noreferrer">{s.title}</a>{" "}
              <span className="muted">· {s.publisher}</span>
            </li>
          ))}
        </ul>
      ) : <div className="empty">Nothing new from incubators or grants.</div>}

      <h2>Sector headlines ({news.length})</h2>
      {Object.keys(bySector).length ? Object.entries(bySector).sort((a, b) => b[1].length - a[1].length).map(([sec, list]) => (
        <div className="card" key={sec}>
          <b>{sec}</b> <span className="muted">({list.length})</span>
          <ul className="points">
            {list.slice(0, 8).map((n) => (
              <li key={n.id}><a href={n.url} target="_blank" rel="noreferrer">{n.title}</a> <span className="muted">· {n.publisher}</span></li>
            ))}
          </ul>
          {list.length > 8 && <Link href="/news">+{list.length - 8} more in Sector News</Link>}
        </div>
      )) : <div className="empty">No sector headlines for this day.</div>}
    </>
  );
}
