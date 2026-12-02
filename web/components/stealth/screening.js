// Asha's screening rules for the Stealth Founders tab. Edit the lists here; the cards, filters and
// the Excel download all use them.

// Who works on this tab. Marks and remarks are saved with the chosen name.
export const TEAM = ["Vatsal", "Avisha", "Arpita", "Aditi", "Amit", "Yogesh"];

// "Priority for Asha" = studied at one of these AND more than PRIORITY_MIN_YEARS of work AND not a student.
export const PRIORITY_MIN_YEARS = 5;
// Full names where a short form is ambiguous (e.g. "MIT" also matches MIT Pune / Manipal).
const TOP_SCHOOLS = [
  // India
  /\bIITs?\b(?!\s*-?\s*(?:jam|jee)\b)/i, /indian institute of technology/i,
  /\bIIMs?\b/i, /indian institute of management/i,
  /\bISB\b/i, /indian school of business/i,
  /\bIISc\b/i, /indian institute of science\b/i,
  /\bBITS\b.*\bpilani\b|birla institute of technology (?:and|&) science/i,
  /\bIIIT[- ]?(?:H|D|B|hyderabad|delhi|bangalore|bengaluru)\b|international institute of information technology,? (?:hyderabad|bangalore|bengaluru)/i,
  /indian statistical institute/i, /\bXLRI\b/i, /faculty of management studies.*delhi|\bFMS delhi\b/i,
  // Ivy League
  /\bharvard\b/i, /\byale\b/i, /\bprinceton\b/i, /\bcolumbia (?:university|business school)\b/i,
  /university of pennsylvania|\bwharton\b|\bupenn\b/i, /\bbrown university\b/i, /\bdartmouth\b/i, /\bcornell\b/i,
  // Other globally top-ranked
  /\bstanford\b/i, /massachusetts institute of technology|\bMIT sloan\b/i, /\bcaltech\b|california institute of technology/i,
  /\bUC berkeley\b|university of california,? berkeley|haas school/i, /carnegie mellon/i,
  /university of chicago|\bchicago booth\b/i, /\bkellogg\b|northwestern university/i,
  /university of oxford|\boxford university\b|\bsaid business school\b/i, /university of cambridge|\bcambridge university\b/i,
  /london school of economics|\bLSE\b/i, /imperial college/i, /\bINSEAD\b/i, /london business school/i,
  /\bETH zurich\b/i, /national university of singapore|\bNUS\b/i,
];

// Short courses don't count as having studied there: executive education, online, summer, certificates…
// (PGDM / PGP / PG Diploma at an IIM is the MBA, so it still counts.)
const NOT_A_DEGREE = /executive|\bexec\b|online|summer|winter|certificat|course|short[- ]term|launch|specializ|bootcamp|workshop|cohort|nanodegree|\bMOOC\b|coursera|\bedx\b|nptel|\b(?:MDP|SMP|GMP|AMP|PLD|OPM|EEP)\b|management programme|leadership|senior management|3-tier|weeks?\b|\bPGD in\b|upgrad|great learning|simplilearn|emeritus|\bISWT\b/i;

/** True if any one education entry is a top college AND a real degree (not a short course). */
export function topSchool(text) {
  return String(text || "")
    .split(/\s*\|\s*|\n|;/)
    .some((entry) => TOP_SCHOOLS.some((re) => re.test(entry)) && !NOT_A_DEGREE.test(entry));
}

const INTERN = /intern|trainee|student|campus ambassador|volunteer|teaching assistant|research assistant/i;
const thisYear = () => new Date().getFullYear();

// Years of work: from the LinkedIn lookup, else a rough figure from the listed roles, else the sheet.
export function yearsOf(sheet, row) {
  const p = sheet.profiles[row.r];
  if (p?.status === "ok") {
    if (typeof p.years_exp === "number") return { years: p.years_exp, approx: false };
    const years = (p.experience || []).filter((l) => !INTERN.test(l)).flatMap((l) => (l.match(/\b(?:19|20)\d{2}\b/g) || []).map(Number));
    if (years.length) return { years: Math.max(0, thisYear() - Math.min(...years)), approx: true };
  }
  const col = sheet.headers.findIndex((h) => /years? of (?:work )?experience|work experience \(years\)|^experience \(years\)$/i.test(String(h)));
  const m = col >= 0 ? /\d+(?:\.\d+)?/.exec(String(row.cells[col] || "")) : null;
  return m ? { years: Number(m[0]), approx: true } : { years: null, approx: true };
}

export function isStudent(sheet, row) {
  const p = sheet.profiles[row.r];
  if (p?.status !== "ok") return false;
  if (typeof p.student === "boolean") return p.student;
  return (p.education || []).some((l) => /\((\d{4})\)\s*$/.test(l) && Number(/\((\d{4})\)\s*$/.exec(l)[1]) > thisYear());
}

// Education text: LinkedIn's education when it lists any (it names the programme, so short courses can be
// told apart); only otherwise the sheet's education-like columns.
function educationText(sheet, row) {
  const p = sheet.profiles[row.r];
  if (p?.status === "ok" && (p.education || []).length) return p.education.join(" | ");
  const cols = sheet.headers.map((h, i) => (/education|college|university|school/i.test(String(h)) ? i : -1)).filter((i) => i >= 0);
  return cols.map((i) => row.cells[i] || "").join(" | ");
}

export function priorityFor(sheet, row) {
  const { years } = yearsOf(sheet, row);
  return topSchool(educationText(sheet, row)) && years != null && years > PRIORITY_MIN_YEARS && !isStudent(sheet, row);
}

// ---- Founder highlights (Tracxn): find the column, split its tags.

const tagKey = (t) => t.trim().toLowerCase().replace(/\s+/g, " ");
const tagLabel = (t) => { const s = t.trim().replace(/\s+/g, " "); return s.charAt(0).toUpperCase() + s.slice(1); };
const NOT_A_TAG = /not available|^n\/?a$|^-$|^none$/i;

export function tagsOf(cell) {
  return String(cell || "").split(/[,;\n|]/).map((t) => t.trim()).filter((t) => t && !NOT_A_TAG.test(t)).map(tagKey);
}

/** The highlights column: by its name, else the column that looks like short repeated tags. -1 if none. */
export function highlightColumn(sheet) {
  const named = sheet.headers.findIndex((h) => /highlight/i.test(String(h)));
  if (named >= 0) return named;
  let best = -1, bestScore = 0;
  sheet.headers.forEach((_, i) => {
    if (i === sheet.linkedin_col || i === sheet.name_col) return;
    const vals = sheet.rows.map((r) => String(r.cells[i] || "").trim()).filter(Boolean);
    if (vals.length < Math.max(5, sheet.rows.length * 0.2)) return;
    const tags = vals.flatMap((v) => v.split(/[,;\n|]/).map(tagKey)).filter(Boolean);
    const distinct = new Set(tags).size;
    const avgLen = tags.reduce((a, t) => a + t.length, 0) / Math.max(1, tags.length);
    if (distinct > 40 || avgLen > 45 || /https?:/.test(vals[0])) return;
    const score = vals.length / distinct;
    if (score > bestScore) { bestScore = score; best = i; }
  });
  return best;
}

/** [{ key, label, n }] most common first. */
export function highlightOptions(sheet, col) {
  if (col < 0) return [];
  const count = new Map(), label = new Map();
  for (const row of sheet.rows) {
    for (const raw of String(row.cells[col] || "").split(/[,;\n|]/)) {
      const t = raw.trim();
      if (!t || NOT_A_TAG.test(t)) continue;
      const k = tagKey(t);
      count.set(k, (count.get(k) || 0) + 1);
      if (!label.has(k)) label.set(k, tagLabel(t));
    }
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([key, n]) => ({ key, label: label.get(key), n }));
}
