"use client";
import { useEffect, useState } from "react";
import { readDownloads, recordDownload } from "./DownloadReminder";

export default function DownloadPanel({ defaultFrom, defaultTo }) {
  const [from, setFrom] = useState(defaultFrom);
  const [to, setTo] = useState(defaultTo);
  const [history, setHistory] = useState([]);
  useEffect(() => setHistory(readDownloads().history || []), []);

  const link = (type) => `/api/download?type=${type}&from=${from}&to=${to}`;
  const mark = (type) => setHistory(recordDownload({ at: new Date().toISOString(), from, to, type }).history);

  return (
    <>
      <div className="card">
        <div className="row" style={{ marginBottom: 12 }}>
          <label className="row">From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="row">To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
        <div className="row">
          <a href={link("deals-csv")} onClick={() => mark("deals-csv")}><button className="primary">Deals for the week (CSV, opens in Excel)</button></a>
          <a href={link("week-json")} onClick={() => mark("week-json")}><button>Everything for the week (JSON)</button></a>
        </div>
        <p className="muted" style={{ marginBottom: 0 }}>The final download format will be decided later. Either button counts as this week&apos;s download.</p>
      </div>
      <h2>Past downloads (this browser)</h2>
      {history.length === 0 ? <div className="empty">None yet.</div> : (
        <table><thead><tr><th>When</th><th>Range</th><th>Type</th></tr></thead>
          <tbody>{history.map((h, i) => <tr key={i}><td>{h.at.replace("T", " ").slice(0, 16)}</td><td>{h.from} → {h.to}</td><td>{h.type}</td></tr>)}</tbody></table>
      )}
    </>
  );
}
