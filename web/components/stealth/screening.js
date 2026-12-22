// Asha's screening rules for the Stealth Founders tab. Edit the lists here; the cards, filters and
// the Excel download all use them.

// Who works on this tab. Marks and remarks are saved with the chosen name.
export const TEAM = ["Vatsal", "Avisha", "Arpita", "Aditi", "Amit", "Yogesh", "Dev"];

// The marks a card can get (saved as the letter). Track = not a yes yet, keep an eye on them.
export const MARKS = { Y: "Yes", N: "No", T: "Track" };
export const markText = (v) => MARKS[v] || "";

// "Priority for Asha" = studied at one of these AND more than PRIORITY_MIN_YEARS of work AND not a student
// AND not in stealth for more than PRIORITY_MAX_STEALTH_MONTHS.
export const PRIORITY_MIN_YEARS = 5;
export const PRIORITY_MAX_STEALTH_MONTHS = 18; // 1.5 years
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

// ---- Years of work experience = from the start of the career AFTER graduation:
// career start = the later of (first degree's pass-out year) and (first real job, not an internship).
// Jobs or companies started while still in college don't count; school and short courses aren't degrees.
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const SCHOOL_LEVEL = /high school|higher secondary|senior secondary|secondary school|\b(?:10th|12th|xth|xiith|ssc|hsc|cbse|icse|isc)\b|class (?:x|xii|10|12)\b|vidyalaya|public school|junior college|pre-university|\bpuc\b/i;
const DEGREE = /bachelor|master|\bb\.?\s?tech|\bm\.?\s?tech|\bb\.?\s?e\b|\bm\.?\s?e\b|\bmba\b|\bpgdm\b|\bpgp\b|ph\.?\s?d|doctor|\bb\.?\s?sc|\bm\.?\s?sc|\bb\.?\s?com|\bm\.?\s?com|\bb\.?\s?a\b|\bm\.?\s?a\b|\bbba\b|\bbca\b|\bmca\b|\bllb\b|\bmbbs\b|\bms\b|integrated|graduat|degree|undergrad|diploma|b\.?\s?des|b\.?\s?arch/i;
const asYear = (y, m = 0) => y + m / 12;
const nowYear = () => { const d = new Date(); return asYear(d.getFullYear(), d.getMonth()); };

// (?<![\w.]) so "M.B.A." doesn't count as a "B.A".
const FIRST_DEGREE = /bachelor|(?<![\w.])b\.?\s?tech|(?<![\w.])b\.?\s?e\b|(?<![\w.])b\.?\s?sc|(?<![\w.])b\.?\s?com|(?<![\w.])b\.?\s?a\b|\bbba\b|\bbca\b|(?<![\w.])b\.?\s?des|(?<![\w.])b\.?\s?arch|integrated|dual degree|engineer.?s degree|diploma|\bmbbs\b|\bllb\b|undergrad/i;
// Professional certificates are not degrees (they don't mark the start of a career).
const CERTIFICATE = /\b(?:cisa|cism|cissp|itil|pmp|cfa|frm|acca|ccna|ccnp|aws certified|six sigma|scrum)\b/i;
const yearOf = (l) => { const m = /\((\d{4})\)\s*$/.exec(l); return m ? Number(m[1]) : null; };

/** Pass-out year of the FIRST degree (June of that year), or null. A master's/MBA taken after years of work
 * is not the start of the career, so it only counts when no bachelor's is listed and no job came before it. */
function graduation(p, job) {
  const higher = (p.education || []).filter((l) => !(SCHOOL_LEVEL.test(l) && !DEGREE.test(l)) && !NOT_A_DEGREE.test(l) && !CERTIFICATE.test(l));
  const first = higher.filter((l) => FIRST_DEGREE.test(l)).map(yearOf).filter((y) => y != null);
  if (first.length) return asYear(Math.min(...first), 5);
  const other = higher.map(yearOf).filter((y) => y != null);
  if (!other.length) return null;
  const g = asYear(Math.min(...other), 5);
  return job != null && job < g - 1 ? null : g; // worked before this degree: it was a later degree
}

/** Earliest start of a real job (no internships / student roles) from "Company (Title, Mon YYYY - End · dur)". */
function firstJob(p) {
  const starts = [];
  for (const line of [...(p.experience || []), ...(p.experience_more || [])]) {
    const m = /\(([^]*?),?\s*(?:([A-Z][a-z]{2}) )?((?:19|20)\d{2}) - /.exec(line);
    if (!m || INTERN.test(m[1])) continue;
    const mon = m[2] ? MONTHS.indexOf(m[2].toLowerCase()) : 0;
    starts.push(asYear(Number(m[3]), Math.max(0, mon)));
  }
  // Older lookups kept only the last 3 roles: their saved years_exp still knows the earliest job.
  if (typeof p.years_exp === "number" && p.filled_at) {
    const d = new Date(p.filled_at);
    starts.push(asYear(d.getFullYear(), d.getMonth()) - p.years_exp);
  }
  return starts.length ? Math.min(...starts) : null;
}

// Years of work: from the LinkedIn lookup (career start after graduation), else the sheet's own figure.
export function yearsOf(sheet, row) {
  const p = sheet.profiles[row.r];
  if (p?.status === "ok") {
    const job = firstJob(p), grad = graduation(p, job);
    const start = grad != null && job != null ? Math.max(grad, job) : grad ?? job;
    if (start != null) {
      const approx = !(p.experience_more || p.experience_count <= 3) && grad == null;
      return { years: Math.max(0, Math.round((nowYear() - start) * 10) / 10), approx };
    }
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

// ---- Time in stealth = from the start of the oldest stealth role that is still current ("… - Present").
const STEALTH_ROLE = /stealth|confidential|undisclosed|not disclosed/i;

/** Months in stealth as of today, or null when LinkedIn shows no current stealth role with a start date.
 * A start with only a year counts from December of that year, so nobody is dropped on a guess. */
export function stealthMonths(sheet, row, now = new Date()) {
  const p = sheet.profiles[row.r];
  if (p?.status !== "ok") return null;
  const months = [];
  for (const line of [...(p.experience || []), ...(p.experience_more || [])]) {
    const m = /(?:\b([A-Z][a-z]{2})[a-z]*\.? )?((?:19|20)\d{2}) - (?:present|current|now)\b/i.exec(line);
    if (!m || !STEALTH_ROLE.test(line)) continue;
    const mon = m[1] ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
    months.push((now.getFullYear() - Number(m[2])) * 12 + now.getMonth() - (mon >= 0 ? mon : 11));
  }
  return months.length ? Math.max(0, ...months) : null;
}

export function priorityFor(sheet, row) {
  if ((stealthMonths(sheet, row) ?? 0) > PRIORITY_MAX_STEALTH_MONTHS) return false;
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
