"use client";
// Final Review tab: a copy of the Stealth Founders tab for the second round. Upload a sheet of
// first-round picks (only the Yes rows are kept), a senior gives the final Yes/No on each card, and the
// download is the uploaded sheet exactly as it was plus one column: "Final Yes/No (by)".
// No LinkedIn lookups: cards come from the sheet's own columns (code), and AI (Gemini) only helps read
// columns it hasn't seen before.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readXlsx, readCsv, guessLayout, xlsxBytes, gzipSync, strToU8, strFromU8, linkedinUrl, colLetter } from "./sheetfile";
import { highlightOptions, markText, tagsOf, yearsOf } from "./screening";
import { api, store, view, Card, MultiSelect } from "./StealthBoard";
import { SENIORS, FIELDS, FINAL_COLUMN, mapColumns, applyAiRoles, pickOf, profileFromRow, sectorKey, sectorsOf, sectorOptions } from "./review";
// This tab only presents the sheet: no Priority and no screening hints. Years show only when they are
// exact: the sheet's own figure, or worked out from full LinkedIn dates (first degree + first real job).
// A rough figure is left blank.

const BASE = "/api/review";
const KEY_STORE = "stealth-passcode";
const WHO_STORE = "review-who";
const PICK_STORE = "review-sheet";
const PAGE = 48;
const MAX_UPLOAD = 4 * 1024 * 1024; // gzipped bytes; Vercel accepts 4.5 MB

const dmy = (iso) => (iso ? iso.slice(0, 10).split("-").reverse().join("-") : "");
const time = (iso) => (iso ? `${dmy(iso)} ${iso.slice(11, 16)}` : "");
const headsOf = (row) => (row || []).map((x, i) => String(x || "").trim() || `Column ${colLetter(i)}`);

// ---------------------------------------------------------------- upload

function ReviewUpload({ passcode, aiOn, onDone, onCancel }) {
  const [file, setFile] = useState(null); // { name, tabs: [{name, rows}] }
  const [tab, setTab] = useState(0);
  const [header, setHeader] = useState(1); // 1-based
  const [nameCol, setNameCol] = useState(-1);
  const [linkCol, setLinkCol] = useState(-1);
  const [firstCol, setFirstCol] = useState(-1);
  const [roles, setRoles] = useState([]);
  const [newCols, setNewCols] = useState([]); // indexes of columns not seen before
  const [ai, setAi] = useState({ state: "idle", note: "" }); // idle | asking | done | failed
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const asked = useRef(0);

  const rows = useMemo(() => file?.tabs[tab]?.rows || [], [file, tab]);
  const heads = useMemo(() => headsOf(rows[header - 1]), [rows, header]);
  const data = useMemo(
    () => rows.slice(header).map((cells, i) => ({ r: header + 1 + i, cells: heads.map((_, j) => String(cells?.[j] ?? "")) }))
      .filter((r) => r.cells.some((c) => c.trim())),
    [rows, header, heads],
  );

  // Read the columns: known names by code; new ones by AI (when set up), else shown under "More from the sheet".
  const readColumns = useCallback(async (h, link, sampleRows, guessName) => {
    const mapped = mapColumns(h, link);
    setRoles(mapped.roles);
    setFirstCol(mapped.map.first_pick ?? -1);
    setNameCol(mapped.map.name ?? guessName);
    setNewCols(mapped.unknown);
    const ticket = ++asked.current;
    if (!mapped.unknown.length) { setAi({ state: "idle", note: "" }); return; }
    if (!aiOn) {
      setRoles(applyAiRoles(h, mapped, {}).roles);
      setAi({ state: "failed", note: "AI matching is not set up on the site yet (GEMINI_API_KEY in Vercel), so these columns are shown under “More from the sheet” on each card." });
      return;
    }
    setAi({ state: "asking", note: "" });
    const columns = mapped.unknown.map((i) => ({
      header: h[i],
      samples: sampleRows.map((r) => String(r?.[i] ?? "").trim()).filter(Boolean).slice(0, 2),
    }));
    let answer = {}, note = "";
    try {
      const res = await api(passcode, "/map", { method: "POST", body: { columns }, base: BASE });
      answer = res.roles || {};
    } catch (ex) {
      note = `AI matching did not work this time (${ex.message}). These columns are shown under “More from the sheet” on each card.`;
    }
    if (ticket !== asked.current) return; // another tab/header was picked meanwhile
    const done = applyAiRoles(h, mapped, answer);
    setRoles(done.roles);
    setFirstCol((c) => (c >= 0 ? c : done.map.first_pick ?? -1));
    setNameCol((c) => (c >= 0 ? c : done.map.name ?? -1));
    setAi({ state: note ? "failed" : "done", note });
  }, [aiOn, passcode]);

  const applyLayout = useCallback((tabRows) => {
    const g = guessLayout(tabRows);
    setHeader(g.header + 1); setLinkCol(g.linkedin);
    readColumns(headsOf(tabRows[g.header]), g.linkedin, tabRows.slice(g.header + 1, g.header + 41), g.name);
  }, [readColumns]);

  async function pick(e) {
    const f = e.target.files?.[0];
    setErr("");
    if (!f) return;
    try {
      const buf = new Uint8Array(await f.arrayBuffer());
      const tabs = /\.csv$/i.test(f.name) ? [{ name: "CSV", rows: readCsv(strFromU8(buf)) }] : readXlsx(buf);
      let best = 0, most = -1;
      tabs.forEach((t, i) => {
        const g = guessLayout(t.rows);
        const n = g.linkedin < 0 ? 0 : t.rows.filter((r) => linkedinUrl(r?.[g.linkedin])).length;
        if (n > most) { most = n; best = i; }
      });
      setFile({ name: f.name, tabs });
      setTab(best);
      applyLayout(tabs[best].rows);
      setTitle(f.name.replace(/\.(xlsx|csv)$/i, "").slice(0, 60) + (tabs.length > 1 ? ` · ${tabs[best].name}` : ""));
    } catch (ex) {
      setFile(null);
      setErr(`Could not read this file: ${ex.message}. Use .xlsx or .csv (old .xls: save as .xlsx first).`);
    }
  }

  const yes = firstCol >= 0 ? data.filter((r) => pickOf(r.cells[firstCol]) === "Y") : data;
  const firstValues = useMemo(() => {
    if (firstCol < 0) return "";
    const c = new Map();
    for (const r of data) { const v = String(r.cells[firstCol] || "").trim() || "(blank)"; c.set(v, (c.get(v) || 0) + 1); }
    return [...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([v, n]) => `${v.slice(0, 20)} (${n})`).join(", ");
  }, [data, firstCol]);

  async function send() {
    setErr("");
    if (!yes.length) return setErr(firstCol >= 0 ? "No founder in this sheet is marked Yes in the chosen column." : "The sheet has no rows.");
    const finalRoles = heads.map((_, i) => {
      if (i === linkCol) return "linkedin";
      if (i === nameCol) return "name";
      if (i === firstCol) return "first_pick";
      const f = roles[i] || "other";
      return ["linkedin", "name", "first_pick"].includes(f) ? "other" : f;
    });
    const map = {};
    finalRoles.forEach((f, i) => { if (map[f] == null) map[f] = i; });
    const profiles = {};
    for (const r of yes) profiles[r.r] = profileFromRow(r.cells, map);
    const body = {
      name: title.trim() || file.name, file_name: file.name, tab: file.tabs[tab].name, header_row: header,
      headers: heads, roles: finalRoles, name_col: nameCol, linkedin_col: linkCol, first_col: firstCol,
      left_out: data.length - yes.length, rows: yes.map((r) => ({ r: r.r, cells: r.cells })), profiles,
    };
    const size = gzipSync(strToU8(JSON.stringify(body))).length;
    if (size > MAX_UPLOAD) return setErr(`This sheet is too large to upload in one go (${(size / 1048576).toFixed(1)} MB compressed). Remove unneeded columns and try again.`);
    setBusy(true);
    try {
      const res = await api(passcode, "", { method: "POST", body, gzip: true, base: BASE });
      onDone(res.sheet.id, res.from_saved || 0);
    } catch (ex) {
      setErr(ex.message);
    } finally {
      setBusy(false);
    }
  }

  const colSelect = (value, set, none) => (
    <select value={value} onChange={(e) => set(Number(e.target.value))}>
      <option value={-1}>{none}</option>
      {heads.map((h, i) => <option key={i} value={i}>{colLetter(i)} · {h.slice(0, 40)}</option>)}
    </select>
  );

  return (
    <div className="card sf-upload">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <b>Upload a sheet for final review</b>
        <button onClick={onCancel}>Cancel</button>
      </div>
      <p className="muted">Excel (.xlsx) or CSV, usually the Stealth tab’s download. Only founders marked <b>Yes</b> in the first round are uploaded. Nothing is looked up: the cards show what the sheet has. The download gives back the same sheet with one added column, “{FINAL_COLUMN}”.</p>
      <input type="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" onChange={pick} />
      {file && (
        <div className="sf-form">
          {file.tabs.length > 1 && (
            <label>Sheet tab
              <select value={tab} onChange={(e) => { const t = Number(e.target.value); setTab(t); applyLayout(file.tabs[t].rows); }}>
                {file.tabs.map((t, i) => <option key={i} value={i}>{t.name}</option>)}
              </select>
            </label>
          )}
          <label>Header row
            <input type="number" min={1} max={Math.max(1, rows.length)} value={header} style={{ width: 80 }}
              onChange={(e) => {
                const hr = Math.min(Math.max(1, Number(e.target.value) || 1), Math.max(1, rows.length));
                setHeader(hr);
                readColumns(headsOf(rows[hr - 1]), linkCol, rows.slice(hr, hr + 40), -1);
              }} />
          </label>
          <label>Name column {colSelect(nameCol, setNameCol, "(none)")}</label>
          <label>LinkedIn column {colSelect(linkCol, setLinkCol, "(none)")}</label>
          <label>First-round Yes/No column {colSelect(firstCol, setFirstCol, "(none: upload every row)")}</label>
          {firstCol >= 0 && <span className="muted sf-small">Values in it: {firstValues}</span>}
          <label>Name for this sheet
            <input value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} style={{ width: "100%" }} />
          </label>
          {newCols.length > 0 && (
            <div className={`sf-newcols ${ai.state}`}>
              <b>This sheet has {newCols.length} new column{newCols.length > 1 ? "s" : ""}:</b> {newCols.map((i) => heads[i]).join(", ")}.
              {ai.state === "asking" && <> Matching {newCols.length > 1 ? "them" : "it"} with AI so the cards show {newCols.length > 1 ? "them" : "it"} in the right place. This can take up to a minute…</>}
              {ai.state === "done" && (
                <> Matched with AI: {newCols.map((i) => `${heads[i]} → ${roles[i] === "other" ? "More from the sheet" : roles[i] === "ignore" ? "not shown" : FIELDS[roles[i]]}`).join("; ")}.</>
              )}
              {ai.state === "failed" && <> {ai.note}</>}
            </div>
          )}
          <p className="sf-summary">
            {data.length} rows · <b>{yes.length} {firstCol >= 0 ? "marked Yes: these are uploaded" : "uploaded"}</b>
            {firstCol >= 0 && data.length - yes.length > 0 && <> · {data.length - yes.length} left out (No, Track or not marked)</>}
            {linkCol < 0 && <> · no LinkedIn column found (cards still work, without the LinkedIn link)</>}
          </p>
          <div className="row">
            <button className="primary" disabled={busy || ai.state === "asking" || !yes.length} onClick={send}>
              {busy ? "Uploading…" : ai.state === "asking" ? "Matching columns…" : `Upload ${yes.length} founder${yes.length === 1 ? "" : "s"}`}
            </button>
          </div>
        </div>
      )}
      {err && <p className="bad">{err}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- the board

export default function ReviewBoard() {
  const [passcode, setPasscode] = useState(null);
  const [info, setInfo] = useState(null); // { sheets, max_sheets, ai }
  const [pickId, setPickId] = useState(null);
  const [sheet, setSheet] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [mark, setMark] = useState("any");
  const [firstBy, setFirstBy] = useState("any");
  const [query, setQuery] = useState("");
  const [frozen, setFrozen] = useState({});
  const [active, setActive] = useState(0);
  const [limit, setLimit] = useState(PAGE);
  const [save, setSave] = useState("saved");
  const [note, setNote] = useState("");
  const [who, setWho] = useState("");
  const [needWho, setNeedWho] = useState(0);
  const [sectors, setSectors] = useState([]); // sector keys this reviewer looks after (remembered per name)
  const [tags, setTags] = useState([]);
  const [dlKey, setDlKey] = useState("all");
  const pending = useRef({});
  const timer = useRef({});
  const grid = useRef(null);
  const backTo = useRef(0); // row to return to once the sheet is shown again
  const jump = useRef(-1); // card to jump to, -1 = none

  useEffect(() => { const w = store.get(WHO_STORE); if (SENIORS.includes(w)) setWho(w); }, []);
  const chooseWho = (w) => { setWho(w); store.set(WHO_STORE, w || null); };
  // Each reviewer's sectors are remembered in this browser under their name.
  useEffect(() => {
    let saved = [];
    try { saved = JSON.parse(store.get(`review-sectors-${who || "anyone"}`) || "[]"); } catch {}
    setSectors(Array.isArray(saved) ? saved : []);
  }, [who]);
  useEffect(() => { setPasscode(store.get(KEY_STORE) || "open"); setPickId(store.get(PICK_STORE)); }, []);

  function pendingFor(id) {
    if (!pending.current[id]) {
      let saved = null;
      try { saved = JSON.parse(store.get(`review-pending-${id}`) || "null"); } catch {}
      pending.current[id] = { by: saved?.by || "", m: saved?.m || {}, t: saved?.t || {} };
    }
    return pending.current[id];
  }
  const hasPending = (p) => !!p && (Object.keys(p.m || {}).length > 0 || Object.keys(p.t || {}).length > 0);

  const fail = useCallback((ex) => {
    if (ex.status === 401) { setError("This tab needs the passcode: open the Stealth Founders tab, enter it there, then come back."); return; }
    if (ex.status === 503 && ex.extra?.setup) { setError(`Not set up yet: add ${ex.extra.setup.join(", ")} in Vercel.`); return; }
    setError(ex.message);
  }, []);

  const loadInfo = useCallback(async () => {
    if (!passcode) return;
    try {
      const d = await api(passcode, "", { base: BASE });
      setInfo(d);
      setPickId((cur) => (d.sheets.some((s) => s.id === cur) ? cur : d.sheets[0]?.id || null));
    } catch (ex) { fail(ex); }
  }, [passcode, fail]);
  useEffect(() => { loadInfo(); }, [loadInfo]);

  const loadSheet = useCallback(async (id, quiet) => {
    if (!passcode || !id) { setSheet(null); return; }
    if (!quiet) setLoading(true);
    try {
      const d = await api(passcode, `/${id}`, { base: BASE });
      const mine = pendingFor(id); // marks not yet saved win over the server copy
      const decisions = { ...d.decisions }, decision_by = { ...(d.decision_by || {}) }, remarks = { ...(d.remarks || {}) };
      for (const [r, v] of Object.entries(mine.m)) { if (v) { decisions[r] = v; decision_by[r] = mine.by; } else { delete decisions[r]; delete decision_by[r]; } }
      for (const [r, t] of Object.entries(mine.t)) { if (t) remarks[r] = { text: t, by: mine.by }; else delete remarks[r]; }
      setSheet({ ...d, decisions, decision_by, remarks });
      if (!quiet) {
        const saved = view.load("review", id);
        const f = saved.filters;
        if (f) { setMark(f.mark || "any"); setFirstBy(f.firstBy || "any"); setQuery(f.query || ""); setTags(f.tags || []); }
        backTo.current = saved.row;
        setFrozen(decisions); setActive(0); setLimit(PAGE);
      }
      if (hasPending(mine)) scheduleSave(id);
    } catch (ex) { fail(ex); } finally { setLoading(false); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passcode, fail]);
  useEffect(() => { store.set(PICK_STORE, pickId); setError(""); loadSheet(pickId); }, [pickId, loadSheet]);

  // Other seniors may be marking at the same time: pick up their marks when coming back to the tab.
  useEffect(() => {
    const again = () => { if (document.visibilityState === "visible") { loadInfo(); if (pickId) loadSheet(pickId, true); } };
    document.addEventListener("visibilitychange", again);
    return () => document.removeEventListener("visibilitychange", again);
  }, [loadInfo, loadSheet, pickId]);

  // ---- saving: batched, retried, backed up in this browser until saved (same as the Stealth tab)
  const keep = (id) => {
    const mine = pending.current[id];
    store.set(`review-pending-${id}`, mine && hasPending(mine) ? JSON.stringify(mine) : null);
  };
  const flush = useCallback(async (id) => {
    clearTimeout(timer.current[id]);
    const mine = pendingFor(id);
    if (!hasPending(mine)) { setSave("saved"); return; }
    if (!mine.by) { setSave("error"); return; }
    const sent = { m: { ...mine.m }, t: { ...mine.t } };
    setSave("saving");
    try {
      await api(passcode, `/${id}/decisions`, { method: "POST", body: { by: mine.by, changes: sent.m, remarks: sent.t }, base: BASE });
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
  useEffect(() => {
    const warn = (e) => { if (Object.values(pending.current).some((m) => hasPending(m))) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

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
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet, who, scheduleSave, flush]);
  const setDecision = useCallback((r, v) => record(r, "m", v), [record]);
  const setRemark = useCallback((r, v) => record(r, "t", v), [record]);

  // ---- what each column holds (decided at upload)
  const cols = useMemo(() => {
    if (!sheet) return null;
    const roles = sheet.roles || [];
    const at = (f) => roles.indexOf(f);
    let sector = at("sector");
    if (sector < 0) sector = sheet.headers.findIndex((h) => /sector|industry|vertical/i.test(String(h)));
    return {
      firstBy: at("first_by"),
      firstRemarks: roles.map((f, i) => (f === "first_remark" ? i : -1)).filter((i) => i >= 0),
      highlights: at("highlights"),
      years: at("years"),
      sector,
      // "Priority for Asha" from the sheet is shown as plain text here, like any other column.
      more: roles.map((f, i) => (["other", "companies", "priority", "sector"].includes(f) && i !== sector ? i : -1)).filter((i) => i >= 0),
    };
  }, [sheet]);

  const screen = useMemo(() => {
    const years = {}, rowTags = {}, rowSectors = {};
    if (!sheet) return { years, rowTags, rowSectors, options: [], sectorOpts: [], firstNames: [] };
    const names = new Map();
    for (const row of sheet.rows) {
      // Years: the sheet's figure when it is exact; else worked out from LinkedIn dates only when those are
      // complete (yearsOf marks rough figures approx); else blank.
      const ycell = cols.years >= 0 ? String(row.cells[cols.years] || "").trim() : "";
      const ym = /^\D{0,3}(\d+(?:\.\d+)?)/.exec(ycell);
      const rough = /approx|~|about|\+|estimat|roughly|not verifiable|\?/i.test(ycell);
      if (ym && !rough) years[row.r] = { years: Number(ym[1]), approx: false };
      else {
        const y = sheet.profiles[row.r] ? yearsOf(sheet, row) : { years: null, approx: true };
        // yearsOf falls back to a years column when dates are missing: only trust a result from dates.
        years[row.r] = y.years != null && !y.approx ? y : { years: null, approx: false };
      }
      rowTags[row.r] = cols.highlights >= 0 ? tagsOf(row.cells[cols.highlights]) : [];
      rowSectors[row.r] = cols.sector >= 0 ? sectorsOf(row.cells[cols.sector]).map(sectorKey) : [];
      const by = cols.firstBy >= 0 ? String(row.cells[cols.firstBy] || "").trim() : "";
      if (by) names.set(by, (names.get(by) || 0) + 1);
    }
    const sectorOpts = sectorOptions(sheet.rows, cols.sector);
    const blank = sheet.rows.filter((row) => !rowSectors[row.r].length).length;
    if (cols.sector >= 0 && blank) sectorOpts.push({ key: "__none", label: "No sector given", n: blank });
    return {
      years, rowTags, rowSectors, sectorOpts,
      options: highlightOptions(sheet, cols.highlights),
      firstNames: [...names.entries()].sort((a, b) => b[1] - a[1]),
    };
  }, [sheet, cols]);
  const chooseSectors = (next) => {
    refilter(() => setSectors(next));
    store.set(`review-sectors-${who || "anyone"}`, next.length ? JSON.stringify(next) : null);
  };
  // Sectors saved earlier that this sheet doesn't have don't hide everything.
  const activeSectors = sectors.filter((k) => screen.sectorOpts.some((o) => o.key === k));

  const counts = useMemo(() => {
    const c = { all: 0, Y: 0, N: 0, T: 0, open: 0 };
    if (!sheet) return c;
    for (const row of sheet.rows) {
      c.all++;
      const d = sheet.decisions[row.r];
      if (d === "Y") c.Y++; else if (d === "N") c.N++; else if (d === "T") c.T++; else c.open++;
    }
    return c;
  }, [sheet]);

  const shown = useMemo(() => {
    if (!sheet) return [];
    const q = query.trim().toLowerCase();
    return sheet.rows.filter((row) => {
      const d = frozen[row.r] || "";
      if (mark === "open" && d) return false;
      if (mark === "Y" && d !== "Y") return false;
      if (mark === "N" && d !== "N") return false;
      if (mark === "T" && d !== "T") return false;
      if (firstBy !== "any" && String(row.cells[cols.firstBy] || "").trim() !== firstBy) return false;
      if (activeSectors.length) {
        const mine = screen.rowSectors[row.r];
        if (!activeSectors.some((k) => (k === "__none" ? !mine.length : mine.includes(k)))) return false;
      }
      if (tags.length && !tags.some((t) => screen.rowTags[row.r].includes(t))) return false;
      if (q) {
        const p = sheet.profiles[row.r];
        const hay = (row.cells.join(" ") + " " + (p ? [p.name, p.headline, p.last_role, ...(p.experience || []), ...(p.experience_more || []), ...(p.education || [])].join(" ") : "")).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  // `frozen` (not live decisions) so marking a card doesn't make it jump out of the list
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet, cols, query, frozen, mark, firstBy, sectors, tags, screen]);

  const refilter = (fn) => { fn(); setFrozen(sheet?.decisions || {}); setActive(0); setLimit(PAGE); };

  // Go back to the row someone was on (or the next one still shown), then keep remembering the place.
  useEffect(() => {
    if (!sheet || loading) return;
    const row = backTo.current;
    backTo.current = 0;
    const i = row ? shown.findIndex((x) => x.r >= row) : 0;
    if (i > 0) { jump.current = i; setActive(i); setLimit((l) => Math.max(l, i + PAGE)); return; }
    view.save("review", sheet.id, { mark, firstBy, query, tags }, shown[Math.min(active, shown.length - 1)]?.r);
  }, [sheet, loading, shown, active, mark, firstBy, query, tags]);

  // ---- keyboard (same keys as the Stealth tab)
  useEffect(() => {
    if (!sheet) return;
    const onKey = (e) => {
      const t = e.target;
      if (t?.closest?.("input, select, textarea, [contenteditable=true], .sf-upload")) return;
      if (e.ctrlKey || e.metaKey || e.altKey || !shown.length) return;
      if (t?.tagName === "BUTTON" && !grid.current?.contains(t) && e.key !== "Enter" && e.key !== "Tab") t.blur();
      const colsN = grid.current ? getComputedStyle(grid.current).gridTemplateColumns.split(" ").filter(Boolean).length || 1 : 1;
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
        case "ArrowDown": case "j": return go(active + colsN);
        case "ArrowUp": case "k": return go(active - colsN);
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
          const url = sheet.linkedin_col >= 0 ? linkedinUrl(row.cells[sheet.linkedin_col]) : "";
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
    const typed = window.prompt(`Delete "${meta.name}"?\n\nIts final Yes/No marks and remarks are removed for good. Download it first if you need it.\n\nType DELETE to confirm:`);
    if (String(typed || "").trim().toUpperCase() !== "DELETE") return;
    try {
      clearTimeout(timer.current[id]);
      delete pending.current[id];
      store.set(`review-pending-${id}`, null);
      await api(passcode, `/${id}`, { method: "DELETE", base: BASE });
      if (id === pickId) { setSheet(null); setPickId(null); }
      await loadInfo();
    } catch (ex) { fail(ex); }
  }

  const DOWNLOADS = [
    { key: "all", label: "Whole sheet", file: "final review", keep: () => true },
    { key: "Y", label: "Final Yes only", file: "final yes", keep: (row) => sheet.decisions[row.r] === "Y" },
    { key: "N", label: "Final No only", file: "final no", keep: (row) => sheet.decisions[row.r] === "N" },
    { key: "T", label: "Final Track only", file: "final track", keep: (row) => sheet.decisions[row.r] === "T" },
    { key: "open", label: "Not reviewed yet", file: "not reviewed", keep: (row) => !sheet.decisions[row.r] },
  ];

  // The uploaded columns exactly as they were, plus one column: "Yes (Vatsal)" / "No (Arpita): remark".
  function finalCell(r) {
    const d = sheet.decisions[r];
    const by = sheet.decision_by?.[r] || "";
    const rem = sheet.remarks?.[r];
    let v = d ? `${markText(d)}${by ? ` (${by})` : ""}` : "";
    if (rem?.text) v = d ? `${v}: ${rem.text}${rem.by && rem.by !== by ? ` (${rem.by})` : ""}` : `Not marked: ${rem.text} (${rem.by})`;
    return v;
  }
  function download() {
    const pick = DOWNLOADS.find((d) => d.key === dlKey) || DOWNLOADS[0];
    const kept = sheet.rows.filter(pick.keep);
    const links = {};
    const rows = kept.map((row, ri) => {
      const url = sheet.linkedin_col >= 0 ? linkedinUrl(row.cells[sheet.linkedin_col]) : "";
      if (url) links[`${ri}:${sheet.linkedin_col}`] = url;
      return [...sheet.headers.map((_, i) => row.cells[i] ?? ""), finalCell(row.r)];
    });
    const columns = [
      ...sheet.headers.map((h, i) => ({ title: h, width: i === sheet.linkedin_col ? 36 : 22 })),
      { title: FINAL_COLUMN, width: 26 },
    ];
    const bytes = xlsxBytes({ sheetName: "Final review", columns, rows, links, highlight: new Set([columns.length - 1]) });
    const blob = new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    const today = new Date(Date.now() + 19800000).toISOString().slice(0, 10).split("-").reverse().join("-");
    const meta = info.sheets.find((s) => s.id === sheet.id);
    const base = (meta?.name || "final-review").replace(/[^\w\- ]+/g, "").trim() || "final-review";
    a.download = `${base} - ${pick.file} ${today}.xlsx`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  // The first-round pick and anything else useful from the sheet, shown on each card.
  function firstPick(row) {
    const first = sheet.first_col >= 0 ? String(row.cells[sheet.first_col] || "").trim() : "";
    const by = cols.firstBy >= 0 ? String(row.cells[cols.firstBy] || "").trim() : "";
    const remarks = cols.firstRemarks.map((i) => String(row.cells[i] || "").trim()).filter(Boolean);
    const more = cols.more.map((i) => [sheet.headers[i], String(row.cells[i] || "").trim()]).filter(([, v]) => v);
    const tagCell = cols.highlights >= 0 ? String(row.cells[cols.highlights] || "").trim() : "";
    const p1 = pickOf(first);
    return (
      <div className="sf-pick">
        <div>
          <span className="sf-label">First round</span>{" "}
          <b className={p1 === "Y" ? "sf-pick-y" : p1 === "N" ? "sf-pick-n" : p1 === "T" ? "sf-pick-t" : ""}>{markText(p1) || first || "Not marked"}</b>
          {by && <span className="sf-by"> by {by}</span>}
        </div>
        {remarks.map((t, i) => <div key={i} className="sf-pick-remark">“{t}”</div>)}
        {tagCell && <div className="sf-pick-tags">{tagCell}</div>}
        {more.length > 0 && (
          <details className="sf-more" onMouseDown={(e) => e.stopPropagation()}>
            <summary>More from the sheet ({more.length})</summary>
            <ul className="sf-list">{more.map(([h, v], i) => <li key={i}><b>{h}:</b> {v}</li>)}</ul>
          </details>
        )}
      </div>
    );
  }

  // ---- render
  if (passcode === null) return null;
  if (!info) return error ? <div className="card bad">{error}</div> : <div className="empty">Loading…</div>;
  const full = info.sheets.length >= info.max_sheets;
  const visible = shown.slice(0, limit);
  const meta = sheet && info.sheets.find((s) => s.id === sheet.id);
  const dlPick = DOWNLOADS.find((d) => d.key === dlKey) || DOWNLOADS[0];

  return (
    <div className="sf">
      <div key={needWho} className={`sf-who${who ? "" : " missing"}${needWho && !who ? " shake" : ""}`}>
        <span>{who ? "Reviewing as" : "Who is reviewing? Choose your name before giving the final Yes/No:"}</span>
        <div className="ai-pills" style={{ margin: 0 }}>
          {SENIORS.map((n) => <button key={n} className={who === n ? "on" : ""} onClick={() => chooseWho(n)}>{n}</button>)}
        </div>
      </div>
      <div className="sf-bar">
        <div className="ai-pills" style={{ margin: 0 }}>
          {info.sheets.map((s) => (
            <span key={s.id} className={`sf-sheet${s.id === pickId ? " on" : ""}`}>
              <button className="sf-sheet-name" onClick={() => setPickId(s.id)} title={`${s.file_name} · uploaded ${time(s.uploaded_at)}`}>{s.name}</button>
              <button className="sf-sheet-x" onClick={() => remove(s.id)} title={`Delete "${s.name}"`} aria-label={`Delete sheet ${s.name}`}>×</button>
            </span>
          ))}
          <button onClick={() => setUploading(true)} disabled={full} title={full ? `${info.max_sheets} sheets already: delete one to upload another` : ""}>+ Upload sheet</button>
        </div>
        <div className="row">
          <span className={`sf-save ${save}`}>{save === "saved" ? "All marks saved" : save === "saving" ? "Saving…" : "Not saved"}</span>
          {save === "error" && sheet && <button onClick={() => flush(sheet.id)}>Retry save</button>}
        </div>
      </div>

      {uploading && (
        <ReviewUpload passcode={passcode} aiOn={!!info.ai} onCancel={() => setUploading(false)}
          onDone={async (id, fromSaved) => {
            setUploading(false);
            setNote(`Uploaded.${fromSaved ? ` ${fromSaved} founder${fromSaved > 1 ? "s" : ""} also show older roles saved from earlier lookups (no new lookup).` : ""}`);
            await loadInfo(); setPickId(id);
          }} />
      )}

      <div className="card sf-status">
        {sheet ? (
          <span>
            <b>{counts.all}</b> first-round Yes · final: <b>{counts.Y}</b> Yes · <b>{counts.N}</b> No · <b>{counts.T}</b> Track · <b>{counts.open}</b> not reviewed yet
            {meta?.left_out ? <span className="muted"> · {meta.left_out} No / Track / unmarked rows were left out at upload</span> : null}
          </span>
        ) : <span>Upload the first-round sheet; seniors give the final Yes/No here.</span>}
        <span className="row">
          <button onClick={() => { loadInfo(); if (pickId) loadSheet(pickId, true); }}>Refresh</button>
          {sheet && (
            <span className="row" style={{ gap: 6 }}>
              <select value={dlKey} onChange={(e) => setDlKey(e.target.value)} aria-label="What to download">
                {DOWNLOADS.map((d) => {
                  const n = sheet.rows.filter(d.keep).length;
                  return <option key={d.key} value={d.key} disabled={!n}>{d.label} ({n})</option>;
                })}
              </select>
              <button className="primary" onClick={download} disabled={!sheet.rows.filter(dlPick.keep).length}>Download Excel</button>
            </span>
          )}
          {sheet && <button className="sf-danger" onClick={() => remove(sheet.id)}>Delete sheet</button>}
        </span>
        {note && <span className="muted">{note}</span>}
      </div>

      {error && <div className="card bad">{error}</div>}
      {!info.sheets.length && !uploading && <div className="empty">No sheet yet. Press “+ Upload sheet” and choose the first-round sheet (only the Yes rows are uploaded).</div>}
      {loading && <div className="empty">Loading sheet…</div>}

      {sheet && !loading && (
        <>
          {screen.sectorOpts.length > 0 && (
            <div className="sf-sectors">
              <span>{who ? `${who}’s sectors` : "Sectors"}:</span>
              <MultiSelect label="Sector" options={screen.sectorOpts} chosen={activeSectors} onChange={chooseSectors} />
              <span className="muted">
                {activeSectors.length
                  ? `${shown.length} founder${shown.length === 1 ? "" : "s"} in ${activeSectors.length === 1 ? "this sector" : `these ${activeSectors.length} sectors`} (remembered for ${who || "this browser"})`
                  : "All sectors shown. Tick the ones you look after; you can pick several."}
              </span>
            </div>
          )}
          <div className="filters sf-filters">
            <select value={mark} onChange={(e) => { const v = e.target.value; refilter(() => setMark(v)); }} aria-label="Final mark">
              <option value="any">Final: any ({counts.all})</option>
              <option value="open">Not reviewed yet ({counts.open})</option>
              <option value="Y">Final Yes ({counts.Y})</option>
              <option value="N">Final No ({counts.N})</option>
              <option value="T">Final Track ({counts.T})</option>
            </select>
            {screen.firstNames.length > 1 && (
              <select value={firstBy} onChange={(e) => { const v = e.target.value; refilter(() => setFirstBy(v)); }} aria-label="First round by">
                <option value="any">First round by: anyone</option>
                {screen.firstNames.map(([n, c]) => <option key={n} value={n}>{n} ({c})</option>)}
              </select>
            )}
            {screen.options.length > 0 && (
              <MultiSelect label={String(sheet.headers[cols.highlights] || "Highlights").replace(/\s*-\s*tracxn$/i, "")}
                options={screen.options} chosen={tags} onChange={(next) => refilter(() => setTags(next))} />
            )}
            <input type="search" placeholder="Search name, company, school…" value={query} onChange={(e) => { const v = e.target.value; refilter(() => setQuery(v)); }} />
          </div>
          <p className="sf-keys">
            <kbd>←</kbd><kbd>→</kbd><kbd>↑</kbd><kbd>↓</kbd> move · <kbd>Space</kbd> Yes/No · <kbd>Y</kbd> / <kbd>N</kbd> / <kbd>T</kbd> (Track) final mark and next · <kbd>Backspace</kbd> clear · <kbd>R</kbd> remark · <kbd>O</kbd> open LinkedIn
          </p>
          {!shown.length ? (
            <div className="empty">Nothing matches.</div>
          ) : (
            <div className="sf-grid" ref={grid}>
              {visible.map((row, i) => (
                <Card key={row.r} sheet={sheet} row={row} status={sheet.profiles[row.r] ? "filled" : "nolink"}
                  decision={sheet.decisions[row.r] || ""} decisionBy={sheet.decision_by?.[row.r]} remark={sheet.remarks?.[row.r]}
                  years={screen.years[row.r]} priority={false} markPrefix="Final"
                  topTag={cols.sector >= 0 ? String(row.cells[cols.sector] || "").trim() || "No sector given" : ""}
                  active={i === active} onPick={() => setActive(i)} onMark={(v) => { setActive(i); setDecision(row.r, v); }}
                  onRemark={(v) => setRemark(row.r, v)} pick={firstPick(row)} />
              ))}
            </div>
          )}
          {visible.length < shown.length && <div ref={sentinel} className="empty">Showing {visible.length} of {shown.length}…</div>}
        </>
      )}
    </div>
  );
}
