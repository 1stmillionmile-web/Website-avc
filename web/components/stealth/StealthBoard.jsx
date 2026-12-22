"use client";
// Stealth Founders tab: upload a sheet (max 2), watch LinkedIn data fill in a few a day,
// mark each founder Yes/No/Track with the keyboard, download everything as Excel.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  readXlsx, readCsv, guessLayout, xlsxBytes, buildDownload, gzipSync, gunzipSync, strToU8, strFromU8, linkedinUrl, colLetter,
} from "./sheetfile";
import { TEAM, markText, priorityFor, yearsOf, highlightColumn, highlightOptions, tagsOf } from "./screening";

const KEY_STORE = "stealth-passcode";
const WHO_STORE = "stealth-who";
const PICK_STORE = "stealth-sheet";
const PAGE = 48;
const MAX_UPLOAD = 4 * 1024 * 1024; // gzipped bytes; Vercel accepts 4.5 MB

export const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} },
};

// Where someone was in a sheet, so a refresh brings them back to it. The place (row) is kept in this browser;
// filters only until the tab is closed, so a forgotten filter can't hide founders days later.
export const view = {
  load: (ns, id) => {
    let filters = null;
    try { filters = JSON.parse(sessionStorage.getItem(`${ns}-filters-${id}`) || "null"); } catch {}
    return { filters, row: Number(store.get(`${ns}-row-${id}`)) || 0 };
  },
  save: (ns, id, filters, row) => {
    try { sessionStorage.setItem(`${ns}-filters-${id}`, JSON.stringify(filters)); } catch {}
    if (row) store.set(`${ns}-row-${id}`, String(row));
  },
};

class ApiError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}

// base: "/api/stealth" (this tab) or "/api/review" (Final Review tab).
export async function api(key, path, { method = "GET", body, gzip = false, base = "/api/stealth" } = {}) {
  const headers = { "x-stealth-key": key };
  let payload;
  if (body !== undefined) {
    if (gzip) { payload = gzipSync(strToU8(JSON.stringify(body))); headers["Content-Type"] = "application/octet-stream"; }
    else { payload = JSON.stringify(body); headers["Content-Type"] = "application/json"; }
  }
  const res = await fetch(`${base}${path}`, { method, headers, body: payload, cache: "no-store" });
  const type = res.headers.get("content-type") || "";
  if (type.includes("octet-stream") && res.ok) return JSON.parse(strFromU8(gunzipSync(new Uint8Array(await res.arrayBuffer()))));
  let data = {};
  try { data = await res.json(); } catch {}
  if (!res.ok) throw new ApiError(res.status, data.error || `Request failed (${res.status})`, data);
  return data;
}

const dmy = (iso) => (iso ? iso.slice(0, 10).split("-").reverse().join("-") : "");
const time = (iso) => (iso ? `${dmy(iso)} ${iso.slice(11, 16)}` : "");

function rowStatus(sheet, row) {
  const p = sheet.profiles[row.r];
  if (p?.status === "ok") return "filled";
  if (p?.status === "not_found") return "notfound";
  if (!linkedinUrl(row.cells[sheet.linkedin_col])) return "nolink";
  const f = sheet.fill_filter;
  if (f && String(row.cells[f.col] ?? "").trim().toLowerCase() !== String(f.value).trim().toLowerCase()) return "skipped";
  if (p?.status === "error") return "retry";
  return "waiting";
}
const STATUS_TEXT = {
  filled: "Looked up", notfound: "Profile not available", nolink: "No LinkedIn link in sheet",
  skipped: "Not in the fill filter", retry: "Will retry", waiting: "Waiting for LinkedIn",
};

// ---------------------------------------------------------------- passcode

function Gate({ onKey, error }) {
  const [v, setV] = useState("");
  return (
    <form className="card sf-gate" onSubmit={(e) => { e.preventDefault(); if (v.trim()) onKey(v.trim()); }}>
      <b>Passcode</b>
      <p className="muted">This tab holds founder data from the private repo. Enter the passcode set in Vercel (STEALTH_PASSCODE). It is kept in this browser until you press Lock.</p>
      <div className="row">
        <input type="password" autoComplete="current-password" value={v} onChange={(e) => setV(e.target.value)} placeholder="Passcode" autoFocus />
        <button className="primary" type="submit">Open</button>
      </div>
      {error && <p className="bad" style={{ marginBottom: 0 }}>{error}</p>}
    </form>
  );
}

function Setup({ missing }) {
  return (
    <div className="card">
      <b>One-time setup needed</b>
      <p>Add these in Vercel → Website-avc project → Settings → Environment Variables, then redeploy: <code>{missing.join(", ")}</code>.</p>
      <ol className="points">
        <li><b>STEALTH_GITHUB_TOKEN</b>: GitHub → Settings → Developer settings → Fine-grained token → only the repo <i>avc-stealth-data</i> → Permissions: Contents <i>Read and write</i>, Actions <i>Read and write</i>.</li>
      </ol>
    </div>
  );
}

// ---------------------------------------------------------------- upload

function Upload({ passcode, perMonth, apifyOn, onDone, onCancel }) {
  const [file, setFile] = useState(null); // { name, tabs: [{name, rows}] }
  const [tab, setTab] = useState(0);
  const [header, setHeader] = useState(1); // 1-based
  const [nameCol, setNameCol] = useState(-1);
  const [linkCol, setLinkCol] = useState(-1);
  const [filterCol, setFilterCol] = useState(-1);
  const [filterVal, setFilterVal] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const applyGuess = (rows) => {
    const g = guessLayout(rows);
    setHeader(g.header + 1); setNameCol(g.name); setLinkCol(g.linkedin); setFilterCol(-1); setFilterVal("");
  };

  async function pick(e) {
    const f = e.target.files?.[0];
    setErr("");
    if (!f) return;
    try {
      const buf = new Uint8Array(await f.arrayBuffer());
      const tabs = /\.csv$/i.test(f.name) ? [{ name: "CSV", rows: readCsv(strFromU8(buf)) }] : readXlsx(buf);
      // Start on the tab with the most LinkedIn links.
      let best = 0, most = -1;
      tabs.forEach((t, i) => {
        const g = guessLayout(t.rows);
        const n = g.linkedin < 0 ? 0 : t.rows.filter((r) => linkedinUrl(r?.[g.linkedin])).length;
        if (n > most) { most = n; best = i; }
      });
      setFile({ name: f.name, tabs });
      setTab(best);
      applyGuess(tabs[best].rows);
      setTitle(f.name.replace(/\.(xlsx|csv)$/i, "").slice(0, 60) + (tabs.length > 1 ? ` · ${tabs[best].name}` : ""));
    } catch (ex) {
      setFile(null);
      setErr(`Could not read this file: ${ex.message}. Use .xlsx or .csv (old .xls: save as .xlsx first).`);
    }
  }

  const rows = file?.tabs[tab]?.rows || [];
  const heads = (rows[header - 1] || []).map((h, i) => String(h || "").trim() || `Column ${colLetter(i)}`);
  const data = useMemo(
    () => rows.slice(header).map((cells, i) => ({ r: header + 1 + i, cells: (cells || []).map((c) => String(c ?? "")) }))
      .filter((r) => r.cells.some((c) => c.trim())),
    [rows, header],
  );
  const withLink = linkCol >= 0 ? data.filter((r) => linkedinUrl(r.cells[linkCol])) : [];
  const filterValues = useMemo(() => {
    if (filterCol < 0) return [];
    const count = new Map();
    for (const r of data) { const v = String(r.cells[filterCol] ?? "").trim(); count.set(v, (count.get(v) || 0) + 1); }
    return [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40);
  }, [data, filterCol]);
  const toFill = filterCol >= 0 && filterVal !== "\u0000"
    ? withLink.filter((r) => String(r.cells[filterCol] ?? "").trim().toLowerCase() === filterVal.trim().toLowerCase())
    : withLink;

  async function send() {
    setErr("");
    if (linkCol < 0) return setErr("Pick the column with LinkedIn links.");
    if (!withLink.length) return; // the red note under the summary says what to do
    const body = {
      name: title.trim() || file.name, file_name: file.name, tab: file.tabs[tab].name, header_row: header,
      headers: heads, name_col: nameCol, linkedin_col: linkCol,
      fill_filter: filterCol >= 0 ? { col: filterCol, value: filterVal } : null,
      rows: data.map((r) => ({ r: r.r, cells: heads.map((_, i) => r.cells[i] ?? "") })),
    };
    const size = gzipSync(strToU8(JSON.stringify(body))).length;
    if (size > MAX_UPLOAD) return setErr(`This sheet is too large to upload in one go (${(size / 1048576).toFixed(1)} MB compressed). Remove unneeded columns or rows and try again.`);
    setBusy(true);
    try {
      const res = await api(passcode, "", { method: "POST", body, gzip: true });
      onDone(res.sheet.id, res.started);
    } catch (ex) {
      setErr(ex.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card sf-upload">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <b>Upload a sheet</b>
        <button onClick={onCancel}>Cancel</button>
      </div>
      <p className="muted">Excel (.xlsx) or CSV, in the raw format. The original columns are kept as they are; LinkedIn data and Yes/No are added next to them.</p>
      <input type="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" onChange={pick} />
      {file && (
        <div className="sf-form">
          {file.tabs.length > 1 && (
            <label>Sheet tab
              <select value={tab} onChange={(e) => { const t = Number(e.target.value); setTab(t); applyGuess(file.tabs[t].rows); }}>
                {file.tabs.map((t, i) => <option key={i} value={i}>{t.name}</option>)}
              </select>
            </label>
          )}
          <label>Header row
            <input type="number" min={1} max={Math.max(1, rows.length)} value={header}
              onChange={(e) => setHeader(Math.min(Math.max(1, Number(e.target.value) || 1), Math.max(1, rows.length)))} style={{ width: 80 }} />
          </label>
          <label>Name column
            <select value={nameCol} onChange={(e) => setNameCol(Number(e.target.value))}>
              <option value={-1}>(none)</option>
              {heads.map((h, i) => <option key={i} value={i}>{colLetter(i)} · {h.slice(0, 40)}</option>)}
            </select>
          </label>
          <label>LinkedIn column
            <select value={linkCol} onChange={(e) => setLinkCol(Number(e.target.value))}>
              <option value={-1}>(pick one)</option>
              {heads.map((h, i) => <option key={i} value={i}>{colLetter(i)} · {h.slice(0, 40)}</option>)}
            </select>
          </label>
          <label>Only look up rows where (optional)
            <span className="row">
              <select value={filterCol} onChange={(e) => { setFilterCol(Number(e.target.value)); setFilterVal(""); }}>
                <option value={-1}>(all rows)</option>
                {heads.map((h, i) => <option key={i} value={i}>{colLetter(i)} · {h.slice(0, 40)}</option>)}
              </select>
              {filterCol >= 0 && (
                <select value={filterVal} onChange={(e) => setFilterVal(e.target.value)}>
                  {filterValues.map(([v, n]) => <option key={v} value={v}>{v === "" ? "(blank)" : v.slice(0, 40)} ({n})</option>)}
                </select>
              )}
            </span>
          </label>
          <label>Name for this sheet
            <input value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} style={{ width: "100%" }} />
          </label>
          <p className="sf-summary">
            {data.length} rows · {withLink.length} with a LinkedIn link · <b>{toFill.length} to look up</b>
            {toFill.length > 0 && (apifyOn
              ? <> · {toFill.length <= perMonth ? "all in one monthly batch" : `about ${Math.ceil(toFill.length / Math.max(1, perMonth))} monthly batches of ${perMonth}`}</>
              : <> · looked up with Firecrawl (about 1 credit each; anyone already looked up is free)</>)}
          </p>
          {!withLink.length && (
            <p className="bad">
              No LinkedIn profile links found here, so there is nothing to look up. {file.tabs.length > 1 ? "Try another Sheet tab above, or pick" : "Pick"} the
              right LinkedIn column. Links must look like linkedin.com/in/name.
            </p>
          )}
          <div className="row">
            <button className="primary" disabled={busy || linkCol < 0 || !withLink.length} onClick={send}>{busy ? "Uploading…" : "Upload"}</button>
          </div>
        </div>
      )}
      {err && <p className="bad">{err}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- dropdown with tick boxes

export function MultiSelect({ label, options, chosen, onChange }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return;
    const close = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  const toggle = (k) => onChange(chosen.includes(k) ? chosen.filter((t) => t !== k) : [...chosen, k]);
  const summary = !chosen.length ? "any" : chosen.length === 1 ? options.find((o) => o.key === chosen[0])?.label : `${chosen.length} chosen`;
  return (
    <div className="sf-dd" ref={box}>
      <button type="button" className={chosen.length ? "on" : ""} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {label}: {summary} ▾
      </button>
      {open && (
        <div className="sf-dd-menu" role="listbox" aria-multiselectable="true">
          {options.map((o) => (
            <label key={o.key}>
              <input type="checkbox" checked={chosen.includes(o.key)} onChange={() => toggle(o.key)} />
              <span>{o.label}</span> <span className="muted">({o.n})</span>
            </label>
          ))}
          <div className="sf-dd-foot">
            <span className="muted">Shows founders with any of the ticked</span>
            {chosen.length > 0 && <button type="button" onClick={() => onChange([])}>Clear</button>}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- one card

function Remark({ remark, onSave }) {
  const [text, setText] = useState(remark?.text || "");
  useEffect(() => setText(remark?.text || ""), [remark?.text]);
  const commitIt = () => { if (text.trim() !== (remark?.text || "")) onSave(text.trim()); };
  // Page refreshed, closed or hidden in the middle of typing: keep what is typed so far.
  const latest = useRef(commitIt);
  latest.current = commitIt;
  const typed = text.trim() !== (remark?.text || "");
  useEffect(() => {
    if (!typed) return;
    const leave = () => latest.current();
    const hide = () => { if (document.visibilityState === "hidden") leave(); };
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", hide);
    return () => { window.removeEventListener("pagehide", leave); document.removeEventListener("visibilitychange", hide); };
  }, [typed]);
  return (
    <div className="sf-remark">
      <input value={text} maxLength={200} placeholder="One-line remark… (R)" aria-label="Remark"
        onChange={(e) => setText(e.target.value)} onBlur={commitIt}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") { setText(remark?.text || ""); setTimeout(() => e.target.blur()); }
        }} />
      {remark?.by && text === remark.text && <span className="sf-by">— {remark.by}</span>}
    </div>
  );
}

// pick: extra block above the remark (Final Review shows the first-round pick there);
// markPrefix: "Final" makes the line under the buttons read "Final: Yes by …"; topTag: shown at the top
// (Final Review shows the sector there).
export function Card({ sheet, row, status, decision, decisionBy, remark, years, priority, active, onPick, onMark, onRemark, extra, pick, markPrefix, topTag }) {
  const p = sheet.profiles[row.r];
  const ok = status === "filled";
  const sheetName = sheet.name_col >= 0 ? row.cells[sheet.name_col] : "";
  const url = linkedinUrl(row.cells[sheet.linkedin_col]);
  return (
    <div className={`sf-card${active ? " active" : ""}${decision === "Y" ? " yes" : decision === "N" ? " no" : decision === "T" ? " track" : ""}`}
      data-r={row.r} onMouseDown={onPick} role="group" aria-label={`Row ${row.r}`}>
      <div className="sf-top">
        <span>Row {row.r}</span>
        {topTag && <span className="sf-sector">{topTag}</span>}
        {priority && <span className="sf-prio">★ Priority</span>}
        {ok ? (topTag ? null : (p.hints || []).map((h) => <span key={h} className="sf-hint">{h}</span>)) : <span className={`sf-state ${status}`}>{STATUS_TEXT[status]}</span>}
      </div>
      <div className="sf-namerow">
        <div className="sf-name">{(ok && p.name) || sheetName || "Name not given"}</div>
        {years.years != null && (
          <span className="sf-years" title={years.approx ? "Rough figure from the roles shown" : "Years since first job (internships not counted)"}>
            {years.approx ? "~" : ""}{years.years < 1 ? "<1" : Math.round(years.years)} yrs
          </span>
        )}
      </div>
      {ok ? (
        <>
          {p.headline && <div className="sf-headline">{p.headline}</div>}
          <div className="sf-lastrow"><span className="sf-label">Last role</span> <span className="sf-last">{p.last_role || "Not listed"}</span></div>
          {p.about_short && <div className="sf-about">{p.about_short}</div>}
          <div className="sf-rule" />
          <div className="sf-label">Experience{p.experience_count > 3 ? ` (last 3 of ${p.experience_count})` : ""}</div>
          {p.experience?.length ? <ul className="sf-list">{p.experience.map((x, i) => <li key={i}>{x}</li>)}</ul> : <div className="sf-none">None listed</div>}
          {p.experience_more?.length > 0 && (
            <details className="sf-more" onMouseDown={(e) => e.stopPropagation()}>
              <summary>Show {p.experience_more.length} more role{p.experience_more.length > 1 ? "s" : ""}</summary>
              <ul className="sf-list">{p.experience_more.map((x, i) => <li key={i}>{x}</li>)}</ul>
            </details>
          )}
          <div className="sf-label">Education</div>
          {p.education?.length ? <ul className="sf-list">{p.education.map((x, i) => <li key={i}>{x}</li>)}</ul> : <div className="sf-none">None listed</div>}
        </>
      ) : (
        <>
          {extra && <div className="sf-about">{extra}</div>}
          {p?.message && status !== "waiting" && <div className="sf-none">{p.message}</div>}
        </>
      )}
      <div className="sf-foot">
        {url ? <a href={url} target="_blank" rel="noopener noreferrer nofollow" tabIndex={-1}>LinkedIn ↗</a> : <span>No link</span>}
        {ok && p.connections != null && <span>{p.connections >= 500 ? "500+" : p.connections} connections</span>}
        {ok && p.location && <span>{p.location}</span>}
      </div>
      {pick}
      <Remark remark={remark} onSave={onRemark} />
      {decisionBy && decision && <div className="sf-markby">{markPrefix ? `${markPrefix}: ` : ""}{markText(decision)} by {decisionBy}</div>}
      <div className="sf-yn">
        <button tabIndex={-1} className={decision === "Y" ? "on-y" : ""} onMouseDown={(e) => e.preventDefault()} onClick={() => onMark(decision === "Y" ? "" : "Y")}>Yes</button>
        <button tabIndex={-1} className={decision === "N" ? "on-n" : ""} onMouseDown={(e) => e.preventDefault()} onClick={() => onMark(decision === "N" ? "" : "N")}>No</button>
        <button tabIndex={-1} className={decision === "T" ? "on-t" : ""} onMouseDown={(e) => e.preventDefault()} onClick={() => onMark(decision === "T" ? "" : "T")}>Track</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- the board

export default function StealthBoard() {
  const [passcode, setPasscode] = useState(null);
  const [gateError, setGateError] = useState("");
  const [setup, setSetup] = useState(null);
  const [info, setInfo] = useState(null); // { sheets, state, config, max_sheets }
  const [pickId, setPickId] = useState(null);
  const [sheet, setSheet] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [show, setShow] = useState("filled");
  const [mark, setMark] = useState("any");
  const [query, setQuery] = useState("");
  const [frozen, setFrozen] = useState({}); // decisions as they were when the filter was set
  const [active, setActive] = useState(0);
  const [limit, setLimit] = useState(PAGE);
  const [save, setSave] = useState("saved"); // saved | saving | error
  const [note, setNote] = useState("");
  const [who, setWho] = useState("");
  const [needWho, setNeedWho] = useState(0);
  const [prio, setPrio] = useState("any"); // any | yes | no
  const [tags, setTags] = useState([]); // highlight tags, any of
  const pending = useRef({});
  const timer = useRef({});
  const grid = useRef(null);
  const backTo = useRef(0); // row to return to once the sheet is shown again
  const jump = useRef(-1); // card to jump to, -1 = none

  useEffect(() => { const w = store.get(WHO_STORE); if (TEAM.includes(w)) setWho(w); }, []);
  const chooseWho = (w) => { setWho(w); store.set(WHO_STORE, w || null); };

  // Unsaved changes for a sheet (memory, else this browser's backup; the old marks-only backup is read once).
  function pendingFor(id) {
    if (!pending.current[id]) {
      let saved = null;
      try { saved = JSON.parse(store.get(`stealth-pending2-${id}`) || "null"); } catch {}
      if (!saved) {
        let old = {};
        try { old = JSON.parse(store.get(`stealth-pending-${id}`) || "{}"); } catch {}
        store.set(`stealth-pending-${id}`, null);
        saved = { by: "", m: old, t: {} };
      }
      pending.current[id] = { by: saved.by || "", m: saved.m || {}, t: saved.t || {} };
    }
    return pending.current[id];
  }
  const hasPending = (p) => !!p && (Object.keys(p.m || {}).length > 0 || Object.keys(p.t || {}).length > 0);

  // Passcode is off on the server for now (lib/stealth.js PASSCODE_ON); a stand-in value skips the gate.
  // If the server asks for one again (401), the passcode box comes back by itself.
  useEffect(() => { setPasscode(store.get(KEY_STORE) || "open"); setPickId(store.get(PICK_STORE)); }, []);

  const fail = useCallback((ex) => {
    if (ex.status === 401) { store.set(KEY_STORE, null); setPasscode(""); setGateError("Wrong passcode."); return; }
    if (ex.status === 503 && ex.extra?.setup) { setSetup(ex.extra.setup); return; }
    setError(ex.message);
  }, []);

  const loadInfo = useCallback(async () => {
    if (!passcode) return;
    try {
      const d = await api(passcode, "");
      store.set(KEY_STORE, passcode);
      setGateError(""); setSetup(null); setInfo(d);
      setPickId((cur) => (d.sheets.some((s) => s.id === cur) ? cur : d.sheets[0]?.id || null));
    } catch (ex) { fail(ex); }
  }, [passcode, fail]);
  useEffect(() => { loadInfo(); }, [loadInfo]);

  const loadSheet = useCallback(async (id, quiet) => {
    if (!passcode || !id) { setSheet(null); return; }
    if (!quiet) setLoading(true);
    try {
      const d = await api(passcode, `/${id}`);
      const mine = pendingFor(id); // marks/remarks not yet saved win over the server copy
      const decisions = { ...d.decisions }, decision_by = { ...(d.decision_by || {}) }, remarks = { ...(d.remarks || {}) };
      for (const [r, v] of Object.entries(mine.m)) { if (v) { decisions[r] = v; decision_by[r] = mine.by; } else { delete decisions[r]; delete decision_by[r]; } }
      for (const [r, t] of Object.entries(mine.t)) { if (t) remarks[r] = { text: t, by: mine.by }; else delete remarks[r]; }
      setSheet({ ...d, decisions, decision_by, remarks });
      if (!quiet) {
        const saved = view.load("stealth", id);
        const f = saved.filters;
        if (f) { setShow(f.show || "filled"); setMark(f.mark || "any"); setPrio(f.prio || "any"); setQuery(f.query || ""); setTags(f.tags || []); }
        backTo.current = saved.row;
        setFrozen(decisions); setActive(0); setLimit(PAGE);
      }
      if (hasPending(mine)) scheduleSave(id);
    } catch (ex) { fail(ex); } finally { setLoading(false); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passcode, fail]);
  useEffect(() => { store.set(PICK_STORE, pickId); setError(""); loadSheet(pickId); }, [pickId, loadSheet]);

  // Pick up new LinkedIn results when coming back to the tab.
  useEffect(() => {
    const again = () => { if (document.visibilityState === "visible") { loadInfo(); if (pickId) loadSheet(pickId, true); } };
    document.addEventListener("visibilitychange", again);
    return () => document.removeEventListener("visibilitychange", again);
  }, [loadInfo, loadSheet, pickId]);

  // While a lookup run is going, check every 30 s: the job saves every 10 lookups, so new cards appear
  // in sheet order (the run goes top to bottom, so they land below the ones already there). A quiet
  // reload keeps the scroll position, filters and the selected card. One last check when the run ends.
  const running = info?.running || 0;
  const wasRunning = useRef(false);
  useEffect(() => {
    if (running > 0) {
      wasRunning.current = true;
      const t = setInterval(() => {
        if (document.visibilityState !== "visible") return;
        loadInfo();
        if (pickId) loadSheet(pickId, true);
      }, 30000);
      return () => clearInterval(t);
    }
    if (wasRunning.current) {
      wasRunning.current = false;
      if (pickId) loadSheet(pickId, true);
    }
  }, [running, loadInfo, loadSheet, pickId]);

  // ---- saving Yes/No: batched, retried, backed up in this browser until saved
  // pending.current = { [sheetId]: { by, m: { [row]: "Y"|"N"|"T"|"" }, t: { [row]: "remark"|"" } } }, one timer per sheet.
  const keep = (id) => {
    const mine = pending.current[id];
    store.set(`stealth-pending2-${id}`, mine && hasPending(mine) ? JSON.stringify(mine) : null);
  };
  const flush = useCallback(async (id) => {
    clearTimeout(timer.current[id]);
    const mine = pendingFor(id);
    if (!hasPending(mine)) { setSave("saved"); return; }
    if (!mine.by) { setSave("error"); return; }
    const sent = { m: { ...mine.m }, t: { ...mine.t } };
    setSave("saving");
    try {
      await api(passcode, `/${id}/decisions`, { method: "POST", body: { by: mine.by, changes: sent.m, remarks: sent.t } });
      for (const [r, v] of Object.entries(sent.m)) if (mine.m[r] === v) delete mine.m[r];
      for (const [r, v] of Object.entries(sent.t)) if (mine.t[r] === v) delete mine.t[r];
      keep(id);
      if (hasPending(mine)) scheduleSave(id);
      else setSave("saved");
    } catch (ex) {
      setSave("error");
      if (ex.status === 401) fail(ex);
      if (ex.status === 404) { delete pending.current[id]; keep(id); setSave("saved"); }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passcode, fail]);
  const scheduleSave = useCallback((id) => {
    clearTimeout(timer.current[id]);
    timer.current[id] = setTimeout(() => flush(id), 1500);
  }, [flush]);
  const unsaved = () => Object.values(pending.current).some((m) => hasPending(m));
  useEffect(() => {
    const warn = (e) => { if (unsaved()) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Marks and remarks need a name: without one, the red "who is working" bar flashes instead.
  const record = useCallback((r, kind, v) => {
    if (!sheet) return;
    if (!who) { setNeedWho(Date.now()); return; }
    const id = sheet.id;
    setSheet((s) => {
      if (s?.id !== id) return s;
      if (kind === "m") {
        const decisions = { ...s.decisions }, decision_by = { ...s.decision_by };
        if (v) { decisions[r] = v; decision_by[r] = who; } else { delete decisions[r]; delete decision_by[r]; }
        return { ...s, decisions, decision_by };
      }
      const remarks = { ...s.remarks };
      if (v) remarks[r] = { text: v, by: who }; else delete remarks[r];
      return { ...s, remarks };
    });
    const mine = pendingFor(id);
    if (mine.by && mine.by !== who && hasPending(mine)) flush(id); // earlier changes keep the earlier name
    const next = pendingFor(id);
    next.by = who;
    next[kind][r] = v;
    keep(id);
    setSave("saving");
    scheduleSave(id);
  }, [sheet, who, scheduleSave, flush]);
  const setDecision = useCallback((r, v) => record(r, "m", v), [record]);
  const setRemark = useCallback((r, v) => record(r, "t", v), [record]);

  // ---- what is shown
  const statuses = useMemo(() => {
    const m = {};
    if (sheet) for (const row of sheet.rows) m[row.r] = rowStatus(sheet, row);
    return m;
  }, [sheet]);
  const counts = useMemo(() => {
    const c = { filled: 0, waiting: 0, all: 0, other: 0, Y: 0, N: 0, T: 0 };
    if (!sheet) return c;
    for (const row of sheet.rows) {
      const s = statuses[row.r];
      c.all++;
      if (s === "filled") c.filled++; else if (s === "waiting" || s === "retry") c.waiting++; else c.other++;
      const d = sheet.decisions[row.r];
      if (d === "Y") c.Y++; else if (d === "N") c.N++; else if (d === "T") c.T++;
    }
    return c;
  }, [sheet, statuses]);
  const extraCol = useMemo(() => {
    if (!sheet) return -1;
    const h = sheet.headers.map((x) => String(x));
    const i = h.findIndex((x) => /highlight/i.test(x));
    return i >= 0 ? i : h.findIndex((x) => /^(title|description)$/i.test(x.trim()));
  }, [sheet]);
  // Screening: years, Priority for Asha, and the founder-highlight tags (column found automatically).
  const screen = useMemo(() => {
    const years = {}, prio = {}, rowTags = {};
    if (!sheet) return { years, prio, rowTags, hlCol: -1, options: [], nPrio: 0 };
    const hlCol = highlightColumn(sheet);
    let nPrio = 0;
    for (const row of sheet.rows) {
      years[row.r] = yearsOf(sheet, row);
      prio[row.r] = priorityFor(sheet, row);
      if (prio[row.r]) nPrio++;
      rowTags[row.r] = hlCol >= 0 ? tagsOf(row.cells[hlCol]) : [];
    }
    return { years, prio, rowTags, hlCol, options: highlightOptions(sheet, hlCol), nPrio };
  }, [sheet]);

  // Download choices: each monthly batch (looked-up rows), the rows still waiting, or everything.
  const [dlKey, setDlKey] = useState("");
  const downloads = useMemo(() => {
    if (!sheet) return [];
    const final = (r) => ["ok", "not_found"].includes(sheet.profiles[r]?.status);
    const batches = new Map();
    for (const row of sheet.rows) {
      if (!final(row.r)) continue;
      const b = sheet.profiles[row.r].batch || "earlier";
      batches.set(b, (batches.get(b) || 0) + 1);
    }
    const list = [...batches.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([b, n]) => ({
      key: `batch:${b}`, n,
      label: b === "earlier" ? "Looked up earlier" : `Batch of ${dmy(b)}`,
      file: b === "earlier" ? "looked up" : `batch ${dmy(b)}`,
      keep: (row) => final(row.r) && (sheet.profiles[row.r].batch || "earlier") === b,
    }));
    const left = sheet.rows.filter((row) => !final(row.r)).length;
    list.push({ key: "remaining", n: left, label: "Remaining, not looked up yet", file: "remaining", keep: (row) => !final(row.r) });
    list.push({ key: "all", n: sheet.rows.length, label: "Whole sheet", file: "all", keep: () => true });
    return list;
  }, [sheet]);
  useEffect(() => {
    if (!downloads.some((d) => d.key === dlKey && d.n)) setDlKey(downloads.find((d) => d.n)?.key || "all");
  }, [downloads, dlKey]);

  const shown = useMemo(() => {
    if (!sheet) return [];
    const q = query.trim().toLowerCase();
    return sheet.rows.filter((row) => {
      const s = statuses[row.r];
      if (show === "filled" && s !== "filled") return false;
      if (show === "waiting" && s !== "waiting" && s !== "retry") return false;
      if (show === "other" && !["notfound", "nolink", "skipped"].includes(s)) return false;
      const d = frozen[row.r] || "";
      if (mark === "unmarked" && d) return false;
      if (mark === "Y" && d !== "Y") return false;
      if (mark === "N" && d !== "N") return false;
      if (mark === "T" && d !== "T") return false;
      if (prio === "yes" && !screen.prio[row.r]) return false;
      if (prio === "no" && screen.prio[row.r]) return false;
      if (tags.length && !tags.some((t) => screen.rowTags[row.r].includes(t))) return false;
      if (q) {
        const p = sheet.profiles[row.r];
        const hay = (row.cells.join(" ") + " " + (p ? [p.name, p.headline, p.last_role, ...(p.experience || []), ...(p.education || [])].join(" ") : "")).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  // `frozen` (not live decisions) so marking a card doesn't make it jump out of the list
  }, [sheet, statuses, show, mark, query, frozen, prio, tags, screen]);

  const refilter = (fn) => { fn(); setFrozen(sheet?.decisions || {}); setActive(0); setLimit(PAGE); };

  // Go back to the row someone was on (or the next one still shown), then keep remembering the place.
  useEffect(() => {
    if (!sheet || loading) return;
    const row = backTo.current;
    backTo.current = 0;
    const i = row ? shown.findIndex((x) => x.r >= row) : 0;
    if (i > 0) { jump.current = i; setActive(i); setLimit((l) => Math.max(l, i + PAGE)); return; }
    view.save("stealth", sheet.id, { show, mark, prio, query, tags }, shown[Math.min(active, shown.length - 1)]?.r);
  }, [sheet, loading, shown, active, show, mark, prio, query, tags]);

  // ---- keyboard: arrows move, Space toggles Yes/No, Y/N/T set and move on, Backspace clears, O opens LinkedIn
  useEffect(() => {
    if (!sheet) return;
    const onKey = (e) => {
      const t = e.target;
      if (t?.closest?.("input, select, textarea, [contenteditable=true], .sf-upload")) return;
      if (e.ctrlKey || e.metaKey || e.altKey || !shown.length) return;
      // A filter/action button keeps focus after a click; let the keys drive the cards instead
      // (Space would otherwise press that button again).
      if (t?.tagName === "BUTTON" && !grid.current?.contains(t) && e.key !== "Enter" && e.key !== "Tab") t.blur();
      const cols = grid.current ? getComputedStyle(grid.current).gridTemplateColumns.split(" ").filter(Boolean).length || 1 : 1;
      const go = (i) => {
        const n = Math.max(0, Math.min(shown.length - 1, i));
        if (n >= limit - 6) setLimit((l) => Math.max(l, n + PAGE));
        setActive(n);
        e.preventDefault();
      };
      const row = shown[Math.min(active, shown.length - 1)];
      const cur = sheet.decisions[row.r] || "";
      switch (e.key) {
        case "ArrowRight": case "l": return go(active + 1);
        case "ArrowLeft": case "h": return go(active - 1);
        case "ArrowDown": case "j": return go(active + cols);
        case "ArrowUp": case "k": return go(active - cols);
        case "Home": return go(0);
        case "End": return go(shown.length - 1);
        case " ": e.preventDefault(); return setDecision(row.r, cur === "Y" ? "N" : "Y");
        case "y": case "Y": setDecision(row.r, "Y"); return who ? go(active + 1) : e.preventDefault();
        case "n": case "N": setDecision(row.r, "N"); return who ? go(active + 1) : e.preventDefault();
        case "t": case "T": setDecision(row.r, "T"); return who ? go(active + 1) : e.preventDefault();
        case "Backspace": case "Delete": case "0": e.preventDefault(); return setDecision(row.r, "");
        case "r": case "R": {
          e.preventDefault();
          if (!who) return setNeedWho(Date.now());
          grid.current?.querySelector(".sf-card.active .sf-remark input")?.focus();
          return;
        }
        case "o": case "O": {
          const url = linkedinUrl(row.cells[sheet.linkedin_col]);
          if (url) window.open(url, "_blank", "noopener,noreferrer");
          return e.preventDefault();
        }
        default:
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sheet, shown, active, limit, setDecision, who]);

  useEffect(() => {
    const back = jump.current >= 0; // coming back after a refresh: go straight there, no slow scroll
    if (back && jump.current !== active) return; // that card is picked in the next render
    jump.current = -1;
    grid.current?.querySelector(".sf-card.active")?.scrollIntoView(back ? { block: "center", behavior: "instant" } : { block: "nearest", behavior: "smooth" });
  }, [active, shown]);

  // Load more cards when the bottom comes into view.
  const sentinel = useRef(null);
  useEffect(() => {
    if (!sentinel.current) return;
    const io = new IntersectionObserver((es) => { if (es[0].isIntersecting) setLimit((l) => l + PAGE); }, { rootMargin: "600px" });
    io.observe(sentinel.current);
    return () => io.disconnect();
  }, [sheet, shown.length]);

  // ---- actions
  async function remove(id = sheet?.id) {
    const meta = info.sheets.find((s) => s.id === id);
    if (!meta) return;
    const typed = window.prompt(`Delete "${meta.name}"?\n\nIts LinkedIn data, Yes/No marks and remarks are removed for good. Download it first if you need it.\n\nTo stop lookups without deleting, use "Stop run" instead.\n\nType DELETE to confirm:`);
    if (String(typed || "").trim().toUpperCase() !== "DELETE") return;
    try {
      clearTimeout(timer.current[id]);
      delete pending.current[id];
      store.set(`stealth-pending-${id}`, null);
      store.set(`stealth-pending2-${id}`, null);
      await api(passcode, `/${id}`, { method: "DELETE" });
      if (id === pickId) { setSheet(null); setPickId(null); }
      await loadInfo();
    } catch (ex) { fail(ex); }
  }

  function download() {
    const meta = info.sheets.find((s) => s.id === sheet.id);
    const label = (row, p) => {
      const s = statuses[row.r];
      return s === "filled" ? "Looked up" : STATUS_TEXT[s] + (p?.message && s !== "waiting" ? ` (${p.message})` : "");
    };
    const pick = downloads.find((d) => d.key === dlKey) || downloads[0];
    const built = buildDownload(sheet, label, pick.keep, { priority: (row) => screen.prio[row.r], years: (row) => screen.years[row.r] });
    const bytes = xlsxBytes({ sheetName: "Stealth founders", ...built });
    const blob = new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    const today = new Date(Date.now() + 19800000).toISOString().slice(0, 10).split("-").reverse().join("-");
    const base = (meta?.name || "stealth-founders").replace(/[^\w\- ]+/g, "").trim() || "stealth-founders";
    a.download = `${base} - ${pick.file} ${today}.xlsx`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  async function stopRun() {
    setNote("");
    if (!window.confirm("Stop the lookup run now?\n\nFounders already looked up stay saved; the rest stay waiting.")) return;
    try {
      const r = await api(passcode, "/stop", { method: "POST" });
      setNote(r.stopped ? "Stopped. Founders already looked up are kept; the rest wait for the next run." : "No lookup run was running.");
      setTimeout(() => { loadInfo(); if (pickId) loadSheet(pickId, true); }, 4000);
    } catch (ex) {
      setNote(/403|404/.test(ex.message) ? "Could not stop: the GitHub token needs Actions read/write on avc-stealth-data." : ex.message);
    }
  }

  async function fillNow() {
    setNote("");
    try {
      await api(passcode, "/fill", { method: "POST", body: { count: 0 } });
      setNote("Started. Results show here in a few minutes (press Refresh).");
      setTimeout(loadInfo, 5000);
    } catch (ex) {
      setNote(ex.status === 403 || /403|404/.test(ex.message) ? "Could not start: the GitHub token needs Actions read/write on avc-stealth-data." : ex.message);
    }
  }

  // ---- render
  if (passcode === null) return null;
  if (setup) return <Setup missing={setup} />;
  if (!passcode) return <Gate onKey={(k) => { setGateError(""); setPasscode(k); }} error={gateError} />;
  if (!info) return error ? <div className="card bad">{error}</div> : <div className="empty">Loading…</div>;

  const st = info.state || {};
  const perMonth = info.config?.per_month || 199;
  const fcFirst = (info.config?.providers || [])[0] === "firecrawl";
  const apifyOn = (info.config?.providers || []).includes("apify"); // Apify is kept in the code but can be switched off in config.json
  const fcToday = st.firecrawl?.today === new Date(Date.now() + 19800000).toISOString().slice(0, 10) ? st.firecrawl.done_today : 0;
  const fcCredits = st.firecrawl?.credits_left && typeof st.firecrawl.credits_left === "object"
    ? Object.values(st.firecrawl.credits_left).filter((v) => typeof v === "number").reduce((a, b) => a + b, 0)
    : st.firecrawl?.credits_left ?? null;
  const cycleEnd = st.cycle?.end ? dmy(st.cycle.end) : "";
  const lastRun = st.runs?.[0];
  const full = info.sheets.length >= info.max_sheets;
  const visible = shown.slice(0, limit);

  return (
    <div className="sf">
      <div key={needWho} className={`sf-who${who ? "" : " missing"}${needWho && !who ? " shake" : ""}`}>
        <span>{who ? "Working as" : "Who is working? Choose your name before marking or writing remarks:"}</span>
        <div className="ai-pills" style={{ margin: 0 }}>
          {TEAM.map((n) => <button key={n} className={who === n ? "on" : ""} onClick={() => chooseWho(n)}>{n}</button>)}
        </div>
      </div>
      <div className="sf-bar">
        <div className="ai-pills" style={{ margin: 0 }}>
          {info.sheets.map((s) => (
            <span key={s.id} className={`sf-sheet${s.id === pickId ? " on" : ""}`}>
              <button className="sf-sheet-name" onClick={() => setPickId(s.id)} title={`${s.file_name} · uploaded ${time(s.uploaded_at)}`}>
                {s.name}
              </button>
              <button className="sf-sheet-x" onClick={() => remove(s.id)} title={`Delete "${s.name}"`} aria-label={`Delete sheet ${s.name}`}>×</button>
            </span>
          ))}
          <button onClick={() => setUploading(true)} disabled={full} title={full ? "Two sheets already: delete one to upload another" : ""}>+ Upload sheet</button>
        </div>
        <div className="row">
          <span className={`sf-save ${save}`}>{save === "saved" ? "All marks saved" : save === "saving" ? "Saving…" : "Not saved"}</span>
          {save === "error" && sheet && <button onClick={() => flush(sheet.id)}>Retry save</button>}
          {passcode !== "open" && <button onClick={() => { store.set(KEY_STORE, null); setPasscode(""); setInfo(null); setSheet(null); }}>Lock</button>}
        </div>
      </div>
      {full && !uploading && <p className="muted sf-small">Two sheets is the limit. To upload a third, download and delete one.</p>}

      {uploading && (
        <Upload passcode={passcode} perMonth={perMonth} apifyOn={apifyOn} onCancel={() => setUploading(false)}
          onDone={async (id, started) => {
            setUploading(false);
            setNote(started ? "Uploaded. Lookups have started on it; results show in a few minutes. Wrong sheet? Press Stop run." : "Uploaded. It will be looked up with the next run.");
            await loadInfo(); setPickId(id);
          }} />
      )}

      <div className="card sf-status">
        <span><b>{counts.filled}</b> looked up · <b>{counts.waiting}</b> waiting{counts.other ? <> · {counts.other} can&apos;t be looked up</> : null}</span>
        {fcFirst ? (
          <span>
            Firecrawl: <b>{fcToday}</b>{info.config.fc_per_day > 0 ? ` of ${info.config.fc_per_day}` : ""} looked up today · as many as the credits allow, from the top of the oldest sheet; carries on when credits renew
            {fcCredits != null && <> · credits left: {fcCredits}</>}
            {apifyOn && <>{" "}· Apify is the backup ({st.done_month || 0} of {perMonth} this cycle{cycleEnd ? `, renews ${cycleEnd}` : ""})</>}
          </span>
        ) : (
          <span>
            Monthly batch: <b>{st.done_month || 0}</b> of {perMonth} used this month
            {cycleEnd ? <> · next batch starts {cycleEnd}, when the Apify free credit renews</> : <> · a new batch starts when the Apify free credit renews</>}
            {" "}· taken from the top of the oldest sheet
          </span>
        )}
        {info.running > 0 && <span className="sf-running">● A lookup run is in progress</span>}
        {lastRun && <span className="muted">Last run {time(lastRun.at)}: {lastRun.note}</span>}
        <span className="row">
          <button onClick={fillNow} disabled={!info.sheets.length || info.running > 0} title="Look up the founders still waiting now (as far as the Firecrawl credits allow)">Run now</button>
          <button className="sf-danger" onClick={stopRun} disabled={info.running === 0} title="Stop the lookup run that is going on now">Stop run</button>
          <button onClick={() => { loadInfo(); if (pickId) loadSheet(pickId, true); }}>Refresh</button>
          {sheet && (
            <span className="row" style={{ gap: 6 }}>
              <select value={dlKey} onChange={(e) => setDlKey(e.target.value)} aria-label="What to download">
                {downloads.map((d) => <option key={d.key} value={d.key} disabled={!d.n}>{d.label} ({d.n})</option>)}
              </select>
              <button className="primary" onClick={download} disabled={!(downloads.find((d) => d.key === dlKey) || downloads[0])?.n}>Download Excel</button>
            </span>
          )}
          {sheet && <button className="sf-danger" onClick={() => remove(sheet.id)}>Delete sheet</button>}
        </span>
        {st.last_error && st.last_error.at === lastRun?.at && <span className="bad">Problem: {st.last_error.message}</span>}
        {note && <span className="muted">{note}</span>}
      </div>

      {error && <div className="card bad">{error}</div>}
      {!info.sheets.length && !uploading && <div className="empty">No sheet yet. Press “+ Upload sheet” to add one (max 2).</div>}
      {loading && <div className="empty">Loading sheet…</div>}

      {sheet && !loading && (
        <>
          <div className="filters sf-filters">
            <select value={show} onChange={(e) => { const v = e.target.value; refilter(() => setShow(v)); }} aria-label="Lookup status">
              <option value="filled">Looked up ({counts.filled})</option>
              <option value="waiting">Waiting ({counts.waiting})</option>
              <option value="other">Can&apos;t look up ({counts.other})</option>
              <option value="all">All ({counts.all})</option>
            </select>
            {screen.options.length > 0 && (
              <MultiSelect label={String(sheet.headers[screen.hlCol] || "Highlights").replace(/\s*-\s*tracxn$/i, "")}
                options={screen.options} chosen={tags}
                onChange={(next) => refilter(() => setTags(next))} />
            )}
            <select value={mark} onChange={(e) => { const v = e.target.value; refilter(() => setMark(v)); }}>
              <option value="any">Any mark</option>
              <option value="unmarked">Not marked yet</option>
              <option value="Y">Yes ({counts.Y})</option>
              <option value="N">No ({counts.N})</option>
              <option value="T">Track ({counts.T})</option>
            </select>
            <select value={prio} onChange={(e) => { const v = e.target.value; refilter(() => setPrio(v)); }} aria-label="Priority for Asha">
              <option value="any">Priority: any</option>
              <option value="yes">★ Priority for Asha ({screen.nPrio})</option>
              <option value="no">Not priority</option>
            </select>
            <input type="search" placeholder="Search name, company, school…" value={query} onChange={(e) => { const v = e.target.value; refilter(() => setQuery(v)); }} />
          </div>
          <p className="sf-keys">
            <kbd>←</kbd><kbd>→</kbd><kbd>↑</kbd><kbd>↓</kbd> move · <kbd>Space</kbd> Yes/No · <kbd>Y</kbd> / <kbd>N</kbd> / <kbd>T</kbd> (Track) mark and next · <kbd>Backspace</kbd> clear · <kbd>R</kbd> remark · <kbd>O</kbd> open LinkedIn
          </p>
          {!shown.length ? (
            <div className="empty">{show === "filled" && counts.filled === 0 ? "Nothing looked up yet. The first profiles arrive with the next run (or press “Run now”)." : "Nothing matches."}</div>
          ) : (
            <div className="sf-grid" ref={grid}>
              {visible.map((row, i) => (
                <Card key={row.r} sheet={sheet} row={row} status={statuses[row.r]} decision={sheet.decisions[row.r] || ""}
                  decisionBy={sheet.decision_by?.[row.r]} remark={sheet.remarks?.[row.r]}
                  years={screen.years[row.r]} priority={screen.prio[row.r]}
                  active={i === active} onPick={() => setActive(i)} onMark={(v) => { setActive(i); setDecision(row.r, v); }}
                  onRemark={(v) => setRemark(row.r, v)}
                  extra={extraCol >= 0 ? String(row.cells[extraCol] || "").slice(0, 220) : ""} />
              ))}
            </div>
          )}
          {visible.length < shown.length && <div ref={sentinel} className="empty">Showing {visible.length} of {shown.length}…</div>}
        </>
      )}
    </div>
  );
}
