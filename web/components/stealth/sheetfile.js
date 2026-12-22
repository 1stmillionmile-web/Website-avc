// Reading uploaded sheets (.xlsx / .csv) and writing the download (.xlsx), in the browser.
// Uses fflate for zip; the XML is small and regular, so it is read with regexes (also works in Node tests).
import { unzipSync, zipSync, strFromU8, strToU8, gzipSync, gunzipSync } from "fflate";
import { markText } from "./screening";

export { gzipSync, gunzipSync, strToU8, strFromU8 };

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unxml = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e.toLowerCase()]);
const xml = (s) =>
  String(s ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Text of <t> runs inside one <si> / <is>, skipping phonetic hints (<rPh>).
const runText = (x) =>
  unxml((x.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").match(/<t\b[^>]*>[\s\S]*?<\/t>/g) || [])
    .map((t) => t.replace(/^<t\b[^>]*>|<\/t>$/g, "")).join(""));

function colIndex(ref) {
  const letters = /^[A-Z]+/.exec(ref)?.[0] || "A";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function colLetter(i) {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** .xlsx bytes -> [{ name, rows: string[][] }] (rows are 0-based; row i is spreadsheet row i+1). */
export function readXlsx(bytes) {
  const files = unzipSync(bytes, {
    filter: (f) => /^xl\/(workbook\.xml|sharedStrings\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml|worksheets\/_rels\/[^/]+\.rels)$/i.test(f.name),
  });
  const text = (p) => (files[p] ? strFromU8(files[p]) : "");
  const book = text("xl/workbook.xml");
  if (!book) throw new Error("This doesn't look like an Excel (.xlsx) file.");
  const shared = (text("xl/sharedStrings.xml").match(/<si\b[^>]*\/>|<si\b[\s\S]*?<\/si>/g) || []).map((si) => (si.endsWith("/>") ? "" : runText(si)));
  const rels = {};
  for (const m of text("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(m[0])?.[1];
    const target = /\bTarget="([^"]+)"/.exec(m[0])?.[1];
    if (id && target) rels[id] = target.startsWith("/") ? target.slice(1) : "xl/" + target.replace(/^\.\//, "");
  }
  const sheets = [];
  for (const m of book.matchAll(/<sheet\b[^>]*>/g)) {
    const name = unxml(/\bname="([^"]*)"/.exec(m[0])?.[1] || "Sheet");
    const rid = /\br:id="([^"]+)"/.exec(m[0])?.[1];
    const body = text(rels[rid] || "");
    if (!body) continue;
    // LinkedIn addresses hidden behind clickable text ("LinkedIn", "View profile"): cell -> address.
    const part = rels[rid];
    const targets = {};
    for (const h of text(part.replace(/([^/]+)$/, "_rels/$1.rels")).matchAll(/<Relationship\b[^>]*>/g)) {
      const id = /\bId="([^"]+)"/.exec(h[0])?.[1];
      if (id) targets[id] = unxml(/\bTarget="([^"]+)"/.exec(h[0])?.[1] || "");
    }
    const links = {};
    for (const h of body.matchAll(/<hyperlink\b[^>]*>/g)) {
      const ref = /\bref="([A-Z]+\d+)/.exec(h[0])?.[1];
      const url = targets[/\br:id="([^"]+)"/.exec(h[0])?.[1]] || "";
      if (ref && LINKEDIN.test(url)) links[ref] = url;
    }
    const rows = [];
    for (const rm of body.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const rnum = Number(/\br="(\d+)"/.exec(rm[1])?.[1] || rows.length + 1);
      const cells = [];
      for (const cm of (rm[2] || "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cm[1];
        const inner = cm[2] || "";
        const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
        const t = /\bt="([^"]+)"/.exec(attrs)?.[1] || "n";
        const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        let val = "";
        if (t === "s") val = shared[Number(v)] ?? "";
        else if (t === "inlineStr") val = runText(/<is\b[\s\S]*?<\/is>/.exec(inner)?.[0] || "");
        else if (t === "b") val = v === "1" ? "TRUE" : v === "0" ? "FALSE" : "";
        else val = v != null ? unxml(v) : "";
        const formula = unxml(/<f\b[^>]*>([\s\S]*?)<\/f>/.exec(inner)?.[1] || "");
        const hidden = links[ref] || /HYPERLINK\(\s*"([^"]*linkedin\.com\/in\/[^"]+)"/i.exec(formula)?.[1];
        if (hidden && !LINKEDIN.test(val)) val = hidden;
        cells[ref ? colIndex(ref) : cells.length] = val;
      }
      rows[rnum - 1] = Array.from(cells, (c) => c ?? "");
    }
    sheets.push({ name, rows: Array.from(rows, (r) => r ?? []) });
  }
  if (!sheets.length) throw new Error("No sheets found in this file.");
  return sheets;
}

/** CSV text -> string[][] (RFC 4180: quotes, doubled quotes, newlines inside quotes; comma or semicolon). */
export function readCsv(textIn) {
  const text = textIn.replace(/^﻿/, "");
  const nl = text.indexOf("\n");
  const firstLine = nl === -1 ? text : text.slice(0, nl);
  const sep = (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ";" : ",";
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const LINKEDIN = /linkedin\.com\/in\//i;

/** First linkedin.com/in/<slug> in a cell as a clean https URL (same rule as stealth/fill.py), else "". */
export function linkedinUrl(cell) {
  const m = /linkedin\.com\/in\/([^/?#\s,;|"']+)/i.exec(String(cell || ""));
  const slug = m ? m[1].trim().replace(/\.+$/, "") : "";
  return slug ? `https://www.linkedin.com/in/${slug}` : "";
}

/** Best guess of the header row and the name / LinkedIn columns. All indexes 0-based (-1 = none). */
export function guessLayout(rows) {
  let best = { score: -1, header: 0 };
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const r = rows[i] || [];
    const filled = r.filter((c) => String(c).trim());
    if (filled.length < 2) continue;
    let score = filled.filter((c) => String(c).length <= 60 && !/https?:\/\//i.test(c)).length;
    if (r.some((c) => /linked\s*in|profile link/i.test(c) && !LINKEDIN.test(c))) score += 6;
    if (r.some((c) => /^(founded by|founder( name)?|name|full name|person)$/i.test(String(c).trim()))) score += 4;
    if (r.some((c) => LINKEDIN.test(c))) score -= 6; // a data row, not headers
    if (score > best.score) best = { score, header: i };
  }
  const header = best.header;
  const heads = (rows[header] || []).map((h) => String(h).trim());
  const data = rows.slice(header + 1);
  let linkedin = -1, most = 0;
  for (let j = 0; j < heads.length; j++) {
    const n = data.filter((r) => LINKEDIN.test(r?.[j] || "")).length + (/linked\s*in|profile link/i.test(heads[j]) ? 0.5 : 0);
    if (n > most) { most = n; linkedin = j; }
  }
  let name = heads.findIndex((h) => /^(founded by|founder name|founder|full name|name)$/i.test(h));
  if (name === -1) name = heads.findIndex((h) => /name|founder/i.test(h) && !/company/i.test(h));
  return { header, linkedin, name };
}

// ---------------------------------------------------------------- writing .xlsx

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="3"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font><font><u/><sz val="11"/><color rgb="FF0563C1"/><name val="Calibri"/><family val="2"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF2F3A51"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF6E6DD"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="4">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="top"/></xf>
<xf numFmtId="0" fontId="0" fillId="3" borderId="0" xfId="0" applyFill="1" applyAlignment="1"><alignment vertical="top" horizontal="center"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

/**
 * Build an .xlsx: one sheet, bold header, frozen first row, filter, wrapped cells.
 * columns: [{ title, width }]; rows: string[][]; links: { "<row>:<col>": url } (0-based data row);
 * highlight: Set of column indexes to tint (the Yes/No column). Returns the file bytes.
 */
export function xlsxBytes({ sheetName = "Sheet1", columns, rows, links = {}, highlight = new Set() }) {
  const name = xml(String(sheetName).replace(/[\\/?*[\]:']/g, " ").trim().slice(0, 31) || "Sheet1");
  const last = colLetter(Math.max(columns.length - 1, 0));
  const cell = (r, c, v, s) => {
    const val = String(v ?? "").slice(0, 32000);
    return val === "" && s === 0 ? "" : `<c r="${colLetter(c)}${r}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${xml(val)}</t></is></c>`;
  };
  const hyper = [];
  const rels = [];
  const parts = [`<row r="1" ht="32" customHeight="1">${columns.map((c, i) => cell(1, i, c.title, 1)).join("")}</row>`];
  rows.forEach((row, ri) => {
    const r = ri + 2;
    let out = "";
    for (let c = 0; c < columns.length; c++) {
      const url = links[`${ri}:${c}`];
      if (url) {
        const id = `rId${rels.length + 1}`;
        rels.push(`<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xml(url)}" TargetMode="External"/>`);
        hyper.push(`<hyperlink ref="${colLetter(c)}${r}" r:id="${id}"/>`);
      }
      out += cell(r, c, row[c], url ? 2 : highlight.has(c) ? 3 : 0);
    }
    parts.push(`<row r="${r}">${out}</row>`);
  });
  const cols = columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width || 18}" customWidth="1"/>`).join("");
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/><cols>${cols}</cols><sheetData>${parts.join("")}</sheetData>
<autoFilter ref="A1:${last}${rows.length + 1}"/>${hyper.length ? `<hyperlinks>${hyper.join("")}</hyperlinks>` : ""}
</worksheet>`;
  const files = {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${name}'!$A$1:$${last}$${rows.length + 1}</definedName></definedNames></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": STYLES,
    "xl/worksheets/sheet1.xml": sheet,
  };
  if (rels.length) {
    files["xl/worksheets/_rels/sheet1.xml.rels"] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join("")}</Relationships>`;
  }
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])), { level: 6 });
}

// ---------------------------------------------------------------- the download layout

// Existing columns in Asha's sheets that the LinkedIn data can fill when they are empty.
const FILL_INTO = [
  [/^education( background)?$/i, (p) => p.education.join("; ")],
  [/^professional background$/i, (p) => p.experience.join("; ")],
  [/^last role$/i, (p) => p.last_role],
];
const DECISION_COL = /^relevant for asha$/i;

export const ADDED = [
  { title: "LinkedIn name", width: 22, get: (p) => p.name },
  { title: "LinkedIn headline", width: 34, get: (p) => p.headline },
  { title: "About (AI, short)", width: 40, get: (p) => p.about_short },
  { title: "Experience (last 3)", width: 52, get: (p) => p.experience.join("\n") },
  { title: "Education (pass-out year)", width: 40, get: (p) => p.education.join("\n") },
  { title: "Last role (LinkedIn)", width: 30, get: (p) => p.last_role },
  { title: "Connections", width: 12, get: (p) => (p.connections == null ? "" : String(p.connections)) },
  { title: "Location", width: 22, get: (p) => p.location },
  { title: "Screening hints", width: 28, get: (p) => (p.hints || []).join("; ") },
];

/** Original columns (empty ones filled from LinkedIn), then the LinkedIn columns, status, and Yes/No. */
export function buildDownload(sheet, statusOf, keep = () => true, screen = {}) {
  const heads = sheet.headers;
  const fillers = heads.map((h) => FILL_INTO.find(([re]) => re.test(String(h).trim()))?.[1] || null);
  const decisionCol = heads.findIndex((h) => DECISION_COL.test(String(h).trim()));
  const remarksCol = heads.findIndex((h) => /^remarks?$/i.test(String(h).trim()));
  const columns = [
    ...heads.map((h, i) => ({ title: h || `Column ${colLetter(i)}`, width: i === sheet.linkedin_col ? 36 : 22 })),
    ...ADDED.map(({ title, width }) => ({ title, width })),
    { title: "LinkedIn status", width: 22 },
    { title: "Looked up on", width: 14 },
    { title: "Asha Yes/No", width: 12 },
    { title: "Yes/No by", width: 12 },
    { title: "Priority for Asha", width: 12 },
    { title: "Work experience (years)", width: 12 },
    { title: "Remark", width: 40 },
    { title: "Remark by", width: 12 },
  ];
  const links = {};
  const rows = sheet.rows.filter(keep).map((row, ri) => {
    const p = sheet.profiles[row.r];
    const ok = p?.status === "ok" ? { experience: [], education: [], hints: [], ...p } : null;
    if (ok && !ok.name && sheet.name_col >= 0) ok.name = row.cells[sheet.name_col] || ""; // some profiles come back without a name
    const decision = sheet.decisions[row.r] || "";
    const remark = sheet.remarks?.[row.r];
    const yrs = screen.years ? screen.years(row) : null;
    const cells = heads.map((_, i) => {
      let v = row.cells[i] ?? "";
      if (ok && fillers[i] && !String(v).trim()) v = fillers[i](ok);
      if (i === decisionCol && decision) v = decision === "T" ? markText(decision) : decision;
      if (i === remarksCol && remark?.text && !String(v).trim()) v = `${remark.text} (${remark.by})`;
      return v;
    });
    const url = linkedinUrl(row.cells[sheet.linkedin_col]);
    if (url) links[`${ri}:${sheet.linkedin_col}`] = url;
    return [
      ...cells,
      ...ADDED.map((a) => (ok ? a.get(ok) || "" : "")),
      statusOf(row, p),
      p?.filled_at ? p.filled_at.slice(0, 10).split("-").reverse().join("-") : "",
      markText(decision),
      decision ? sheet.decision_by?.[row.r] || "" : "",
      screen.priority && screen.priority(row) ? "1" : "",
      yrs && yrs.years != null ? String(Math.round(yrs.years * 10) / 10) + (yrs.approx ? " (approx.)" : "") : "",
      remark?.text || "",
      remark?.by || "",
    ];
  });
  return { columns, rows, links, highlight: new Set([columns.length - 6, columns.length - 4]) };
}
