// Stealth Founders: list sheets (GET) and upload a new one (POST, gzipped JSON). Passcode required.
import { guard, json, readJson, commit, pretty, newSheetId, readGzipJson, errorResponse, startFill, runningFills, MAX_SHEETS } from "@/lib/stealth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const str = (v, max) => String(v ?? "").slice(0, max);
const intOrNull = (v) => (Number.isInteger(v) && v >= 0 ? v : null);

export async function GET(req) {
  const stop = await guard(req);
  if (stop) return stop;
  try {
    const [index, state, config, running] = await Promise.all([
      readJson("sheets/index.json", { sheets: [] }),
      readJson("state.json", {}),
      readJson("config.json", {}),
      runningFills().then((ids) => ids.length).catch(() => null), // null = can't tell (token lacks Actions read)
    ]);
    const fc = state.firecrawl || {};
    return json({
      sheets: index.sheets || [],
      max_sheets: MAX_SHEETS,
      running,
      state: {
        today: state.today, done_today: state.done_today || 0, month: state.month, done_month: state.done_month || 0,
        cycle: state.cycle || null, queue_left: state.queue_left, runs: (state.runs || []).slice(0, 8), last_error: state.last_error || null,
        firecrawl: { today: fc.today, done_today: fc.done_today || 0, credits_left: fc.credits_left ?? null },
      },
      config: {
        providers: config.providers || ["apify"],
        fc_per_day: config.firecrawl?.per_day ?? 0,
        per_month: config.per_month ?? 199,
        actor: config.actor || "",
      },
    });
  } catch (e) {
    return errorResponse(e);
  }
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
  if (!headers.length || linkedinCol == null || linkedinCol >= headers.length) return json({ error: "Pick the LinkedIn column." }, 400);
  if (!rows.length || rows.length > 200000) return json({ error: "The sheet needs 1 to 200,000 rows." }, 400);
  const clean = [];
  for (const row of rows) {
    if (!Number.isInteger(row?.r) || row.r < 1 || !Array.isArray(row.cells)) return json({ error: "Bad row in upload." }, 400);
    clean.push({ r: row.r, cells: row.cells.slice(0, headers.length).map((c) => str(c, 20000)) });
  }
  if (!clean.some((r) => /linkedin\.com\/in\//i.test(r.cells[linkedinCol] || ""))) {
    return json({ error: "No LinkedIn profile links in the chosen column. Pick another sheet tab or column." }, 400);
  }
  const filterCol = intOrNull(body?.fill_filter?.col);
  const sheet = {
    name: str(body?.name, 80).trim() || "Untitled sheet",
    file_name: str(body?.file_name, 200),
    tab: str(body?.tab, 120),
    header_row: intOrNull(body?.header_row),
    headers,
    name_col: intOrNull(body?.name_col),
    linkedin_col: linkedinCol,
    fill_filter: filterCol != null && filterCol < headers.length ? { col: filterCol, value: str(body.fill_filter.value, 200) } : null,
  };
  try {
    const result = await commit(`site: upload sheet "${sheet.name}"`, async (read) => {
      const index = await read("sheets/index.json", { sheets: [] });
      const list = index.sheets || [];
      if (list.length >= MAX_SHEETS) return { changes: {}, result: { full: true } };
      const id = newSheetId();
      const uploaded_at = new Date().toISOString();
      const meta = {
        id, name: sheet.name, file_name: sheet.file_name, uploaded_at,
        rows: clean.length,
        with_linkedin: clean.filter((r) => /linkedin\.com\/in\//i.test(r.cells[linkedinCol] || "")).length,
      };
      return {
        changes: {
          "sheets/index.json": pretty({ sheets: [...list, meta] }),
          [`sheets/${id}/rows.json`]: JSON.stringify({ id, ...sheet, uploaded_at, rows: clean }) + "\n",
        },
        result: { sheet: meta },
      };
    });
    if (result?.full) return json({ error: `Only ${MAX_SHEETS} sheets at a time. Delete one first.` }, 409);
    // Start this month's batch now (if credit is left); otherwise the sheet waits for the next cycle.
    let started = false;
    try {
      await startFill(0);
      started = true;
    } catch (e) {
      console.error("stealth: could not start fill after upload:", e?.message || e);
    }
    return json({ ...result, started });
  } catch (e) {
    return errorResponse(e);
  }
}
