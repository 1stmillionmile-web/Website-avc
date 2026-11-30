// Save Yes/No marks for a sheet. Body: { changes: { "<row number>": "Y" | "N" | "" } }. Passcode required.
import { guard, json, commit, pretty, errorResponse, SHEET_ID } from "@/lib/stealth";

export const dynamic = "force-dynamic";

export async function POST(req, { params }) {
  const stop = await guard(req);
  if (stop) return stop;
  const { id } = await params;
  if (!SHEET_ID.test(id)) return json({ error: "Unknown sheet." }, 404);
  let changes;
  try {
    changes = (await req.json())?.changes;
  } catch {
    return json({ error: "Bad request." }, 400);
  }
  const entries = Object.entries(changes || {}).filter(([r, v]) => /^\d{1,6}$/.test(r) && ["Y", "N", ""].includes(v));
  if (!entries.length || entries.length > 60000) return json({ error: "Nothing to save." }, 400);
  try {
    const saved = await commit(`site: ${entries.length} Yes/No mark(s) on ${id}`, async (read) => {
      if (!(await read(`sheets/${id}/rows.json`, null))) return { changes: {}, result: { gone: true } };
      const doc = await read(`sheets/${id}/decisions.json`, { decisions: {} });
      const decisions = { ...(doc.decisions || {}) };
      for (const [r, v] of entries) {
        if (v) decisions[r] = v;
        else delete decisions[r];
      }
      return { changes: { [`sheets/${id}/decisions.json`]: pretty({ decisions, updated_at: new Date().toISOString() }) }, result: { saved: entries.length } };
    });
    if (saved?.gone) return json({ error: "This sheet was deleted." }, 404);
    return json(saved);
  } catch (e) {
    return errorResponse(e);
  }
}
