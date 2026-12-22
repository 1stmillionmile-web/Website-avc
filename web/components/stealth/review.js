// Final Review tab: shared rules (browser and server). Reads an uploaded sheet of first-round Yes picks,
// finds which column holds what, and builds the card for each founder.

// Who gives the final Yes/No.
export const SENIORS = ["Vatsal", "Arpita", "Avisha", "Amit", "Aditi", "Dev"];
export const MAX_REVIEW_SHEETS = 5;
export const FINAL_COLUMN = "Final Yes/No (by)";

// What a column can hold. "other" = shown on the card under "More from the sheet".
export const FIELDS = {
  name: "Founder name",
  linkedin: "LinkedIn link",
  first_pick: "First-round Yes/No",
  first_by: "First-round marked by",
  first_remark: "First-round remark",
  headline: "LinkedIn headline",
  about: "About / summary",
  experience: "Experience / professional background",
  education: "Education",
  last_role: "Last role",
  years: "Years of work experience",
  location: "Location",
  connections: "LinkedIn connections",
  highlights: "Founder highlights (tags)",
  priority: "Priority for Asha",
  companies: "Last companies",
  sector: "Sector",
  other: "Other (shown under More from the sheet)",
  ignore: "Not needed on the card",
};

// Known column names (the Stealth tab's download and the original Tracxn sheet). Earlier entries win.
const KNOWN = [
  ["name", /^(founded by|founder name|founder|full name|name)$/i],
  ["name", /^linkedin name$/i],
  ["first_pick", /^asha yes\/?no$/i],
  ["first_pick", /^(relevant for asha|yes\/?no|y\/n|decision)$/i],
  ["first_by", /^(yes\/no by|marked by|decision by)$/i],
  ["first_remark", /^remarks?$/i],
  ["headline", /^(linkedin headline|headline)$/i],
  ["about", /^(about.*|summary|bio)$/i],
  ["experience", /^experience \(last \d+\)$/i],
  ["experience", /^(professional background|experience|work history)$/i],
  ["education", /^education \(pass-out year\)$/i],
  ["education", /^(education( background)?|college|university)$/i],
  ["last_role", /^last role \(linkedin\)$/i],
  ["last_role", /^(last role|current role)$/i],
  ["years", /^work experience \(years\)$/i],
  ["years", /^(no\.? of )?years of (work )?experience$/i],
  ["location", /^(location|people location|city)$/i],
  ["connections", /^connections$/i],
  ["highlights", /highlight/i],
  ["priority", /^priority for asha$/i],
  ["companies", /^last companies$/i],
  ["sector", /^likely sector classification$/i],
  ["sector", /sector|industry|vertical/i],
];
// Seen before and not needed on the card (so they don't count as "new columns").
const KNOWN_IGNORE = /^(linkedin ids?|profile links?|linkedin status|looked up on|screening hints|asha poc|news run|priority screening|remark by|sno\.?|s\.? ?no\.?|photo url|emails?|description|title|company name|arpita to check|column [a-z]+)$/i;

/**
 * Which column holds what. Returns { map: { field: colIndex }, roles: [field per column], unknown: [colIndex] }.
 * Columns not recognised are "unknown" (new): the caller can ask the AI about them.
 */
export function mapColumns(headers, linkedinCol = -1) {
  const roles = headers.map(() => "");
  const map = {};
  if (linkedinCol >= 0) { map.linkedin = linkedinCol; roles[linkedinCol] = "linkedin"; }
  for (const [field, re] of KNOWN) {
    headers.forEach((h, i) => {
      const t = String(h || "").trim();
      if (roles[i] || !re.test(t)) return;
      if (field === "first_remark") { // "Remark" (website) and "Remarks" (sheet): keep both
        roles[i] = "first_remark";
        map.first_remark = map.first_remark ?? i;
        return;
      }
      if (map[field] == null) { map[field] = i; roles[i] = field; }
      // A known column for something already taken by a better one (e.g. "Education background" next to
      // "Education (pass-out year)", or "Relevant for Asha" next to "Asha Yes/No"): not new, not shown twice.
      else roles[i] = "ignore";
    });
  }
  const unknown = [];
  headers.forEach((h, i) => {
    if (roles[i]) return;
    if (KNOWN_IGNORE.test(String(h || "").trim()) || !String(h || "").trim()) roles[i] = "ignore";
    else unknown.push(i);
  });
  return { map, roles, unknown };
}

/** Put the AI's answer ({ "<header>": field }) into the roles; only for columns that were unknown. */
export function applyAiRoles(headers, mapped, answer) {
  const roles = [...mapped.roles];
  const map = { ...mapped.map };
  for (const i of mapped.unknown) {
    let f = answer?.[headers[i]];
    if (!FIELDS[f] || f === "linkedin") f = "other";
    if (f !== "other" && f !== "ignore" && f !== "first_remark" && map[f] != null) f = "other"; // already have one
    roles[i] = f;
    if (f !== "other" && f !== "ignore") map[f] = map[f] ?? i;
  }
  return { map, roles, unknown: [] };
}

/** First-round mark in a cell: "Y", "N", "T" (Track) or "". Accepts Yes / Y / No / N / "N - segment"... */
export function pickOf(cell) {
  const v = String(cell ?? "").trim();
  if (/^y(es)?\b/i.test(v)) return "Y";
  if (/^no?\b/i.test(v)) return "N";
  if (/^track\b/i.test(v)) return "T";
  return "";
}

const lines = (cell) => String(cell ?? "").split(/\n|;\s*/).map((s) => s.trim()).filter(Boolean);
const one = (cell) => String(cell ?? "").replace(/\s+/g, " ").trim();

/** The card for one row, from the sheet's own columns (used when the founder has no saved LinkedIn lookup). */
export function profileFromRow(cells, map) {
  const get = (f) => (map[f] != null ? cells[map[f]] : "");
  const conn = parseInt(String(get("connections")).replace(/\D/g, ""), 10);
  return {
    status: "ok",
    from: "sheet",
    name: one(get("name")),
    headline: one(get("headline")),
    last_role: one(get("last_role")),
    about_short: one(get("about")).slice(0, 600),
    experience: lines(get("experience")).slice(0, 30),
    education: lines(get("education")).slice(0, 12),
    location: one(get("location")),
    connections: Number.isFinite(conn) ? conn : null,
  };
}

// ---- Sectors: each team member looks after a few. One cell can list several ("Fintech, SaaS").
// The same sector written differently ("FinTech", "Fin-tech", "fintech ", "Health & Wellness" vs
// "Health and wellness") counts as one: compared without case, spaces, dashes or "&"/"and".
export const sectorKey = (s) => String(s || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "");
const NOT_A_SECTOR = /^(n\/?a|na|none|nil|-|not available|not determinable|not determined|undetermined|not clear|unclear|unknown|tbd|others?|\?)$/i;

/** Sector names in one cell. "Fintech / Insurtech" is two sectors (the founder shows under both);
 * "Fintech (lending)" is Fintech; "Not determinable" is none. */
export function sectorsOf(cell) {
  const out = [];
  for (const raw of String(cell ?? "").replace(/\([^)]*\)/g, " ").split(/[,;|/\n]|\s+\+\s+/)) {
    const s = raw.replace(/\s+/g, " ").trim();
    if (s && !NOT_A_SECTOR.test(s) && sectorKey(s) && !out.some((o) => sectorKey(o) === sectorKey(s))) out.push(s);
  }
  return out;
}

/** [{ key, label, n }] for the sector dropdown, most common first; label = the most used spelling. */
export function sectorOptions(rows, col) {
  if (col < 0) return [];
  const count = new Map(), spell = new Map();
  for (const row of rows) {
    for (const s of new Set(sectorsOf(row.cells[col]))) {
      const k = sectorKey(s);
      count.set(k, (count.get(k) || 0) + 1);
      const sp = spell.get(k) || new Map();
      sp.set(s, (sp.get(s) || 0) + 1);
      spell.set(k, sp);
    }
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([key, n]) => ({
    key, n, label: [...spell.get(key).entries()].sort((a, b) => b[1] - a[1])[0][0],
  }));
}

/** LinkedIn slug, same rule as stealth/fill.py slug_of (lower case, decoded, no trailing slash). */
export function slugOf(url) {
  const m = /linkedin\.com\/in\/([^/?#\s,;|"']+)/i.exec(String(url || ""));
  if (!m) return "";
  let s = m[1];
  try { s = decodeURIComponent(s); } catch {}
  return s.toLowerCase().replace(/\/+$/, "");
}
