// Final Review: list review sheets (GET) and upload one (POST, gzipped JSON).
// No LinkedIn lookups here: cards come from the uploaded sheet. Founders already looked up on the
// Stealth tab also get their saved older roles (cache.json in the data repo), which costs nothing.
import { guard, json, readJson, commit, pretty, newSheetId, readGzipJson, errorResponse } from "@/lib/stealth";
import { MAX_REVIEW_SHEETS, FIELDS, slugOf } from "@/components/stealth/review";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const str = (v, max) => String(v ?? "").slice(0, max);
const intOrNull = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
const strList = (v, n, max) => (Array.isArray(v) ? v.slice(0, n).map((x) => str(x, max)).filter((x) => x.trim()) : []);

export async function GET(req) {
  const stop = await guard(req);
  if (stop) return stop;
  try {
    const index = await readJson("review/index.json", { sheets: [] });
    return json({ sheets: index.sheets || [], max_sheets: MAX_REVIEW_SHEETS, ai: !!process.env.GEMINI_API_KEY });
  } catch (e) {
    return errorResponse(e);
  }
}

// Only what the card needs, capped, so a bad upload can't store junk.
function cleanProfile(p) {
  if (!p || typeof p !== "object") return null;
  const conn = Number(p.connections);
  return {
    status: "ok",
    from: "sheet",
    name: str(p.name, 200),
    headline: str(p.headline, 400),
    last_role: str(p.last_role, 400),
    about_short: str(p.about_short, 800),
    experience: strList(p.experience, 30, 400),
    education: strList(p.education, 12, 400),
    location: str(p.location, 120),
    connections: p.connections != null && Number.isFinite(conn) && conn >= 0 ? Math.round(conn) : null,
  };
}

export async function POST(req) {
  const stop = await guard(req);
  if (stop) return stop;
  let body;
  try {
    body = await readGzipJson(req);
  } catch {
    return json({ error: "Could not read the upload." }, 400);
  }
  const headers = Array.isArray(body?.headers) ? body.headers.slice(0, 300).map((h) => str(h, 200)) : [];
  const rows = Array.isArray(body?.rows) ? body.rows : [];
  const linkedinCol = intOrNull(body?.linkedin_col);
  if (!headers.length) return json({ error: "The sheet has no header row." }, 400);
  if (!rows.length) return json({ error: "No founders marked Yes in this sheet." }, 400);
  if (rows.length > 20000) return json({ error: "Too many rows (20,000 at most)." }, 400);
  const roles = headers.map((_, i) => (Array.isArray(body?.roles) && FIELDS[body.roles[i]] ? body.roles[i] : "other"));
  const clean = [];
  const profiles = {};
  for (const row of rows) {
    if (!Number.isInteger(row?.r) || row.r < 1 || !Array.isArray(row.cells)) return json({ error: "Bad row in upload." }, 400);
    clean.push({ r: row.r, cells: headers.map((_, i) => str(row.cells[i], 20000)) });
    const p = cleanProfile(body?.profiles?.[row.r]);
    if (p) profiles[row.r] = p;
  }
  const sheet = {
    name: str(body?.name, 80).trim() || "Untitled review",
    file_name: str(body?.file_name, 200),
    tab: str(body?.tab, 120),
    header_row: intOrNull(body?.header_row),
    headers,
    roles,
    name_col: intOrNull(body?.name_col) ?? -1,
    linkedin_col: linkedinCol ?? -1,
    first_col: intOrNull(body?.first_col) ?? -1,
    left_out: Math.max(0, Math.floor(Number(body?.left_out) || 0)),
  };
  try {
    // Founders already looked up on the Stealth tab: add their older roles (and anything the sheet lacks).
    const cache = (await readJson("cache.json", { profiles: {} })).profiles || {};
    let fromSaved = 0;
    if (linkedinCol != null) {
      for (const row of clean) {
        const saved = cache[slugOf(row.cells[linkedinCol])];
        const p = profiles[row.r];
        if (!p || saved?.status !== "ok") continue;
        fromSaved++;
        if (Array.isArray(saved.experience_more) && saved.experience_more.length) p.experience_more = saved.experience_more.slice(0, 30);
        if (saved.experience_count) p.experience_count = saved.experience_count;
        if (!p.experience.length && saved.experience?.length) p.experience = saved.experience;
        if (!p.education.length && saved.education?.length) p.education = saved.education;
        for (const k of ["headline", "last_role", "about_short", "location"]) if (!p[k] && saved[k]) p[k] = saved[k];
        if (p.connections == null && saved.connections != null) p.connections = saved.connections;
        if (!p.name && saved.name) p.name = saved.name;
      }
    }
    const result = await commit(`site: upload review sheet "${sheet.name}"`, async (read) => {
      const index = await read("review/index.json", { sheets: [] });
      const list = index.sheets || [];
      if (list.length >= MAX_REVIEW_SHEETS) return { changes: {}, result: { full: true } };
      const id = newSheetId();
      const uploaded_at = new Date().toISOString();
      const meta = { id, name: sheet.name, file_name: sheet.file_name, uploaded_at, rows: clean.length, left_out: sheet.left_out };
      return {
        changes: {
          "review/index.json": pretty({ sheets: [...list, meta] }),
          [`review/${id}/rows.json`]: JSON.stringify({ id, ...sheet, uploaded_at, rows: clean }) + "\n",
          [`review/${id}/profiles.json`]: JSON.stringify({ profiles }) + "\n",
        },
        result: { sheet: meta, from_saved: fromSaved },
      };
    });
    if (result?.full) return json({ error: `Only ${MAX_REVIEW_SHEETS} review sheets at a time. Download and delete one first.` }, 409);
    return json(result);
  } catch (e) {
    return errorResponse(e);
  }
}
