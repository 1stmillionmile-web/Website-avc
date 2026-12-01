// One sheet: rows + LinkedIn results + Yes/No (GET, gzipped), or delete it (DELETE). Passcode required.
import { guard, json, gzipJson, readJson, commit, pretty, errorResponse, SHEET_ID } from "@/lib/stealth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req, { params }) {
  const stop = await guard(req);
  if (stop) return stop;
  const { id } = await params;
  if (!SHEET_ID.test(id)) return json({ error: "Unknown sheet." }, 404);
  try {
    const [rows, profiles, decisions] = await Promise.all([
      readJson(`sheets/${id}/rows.json`, null),
      readJson(`sheets/${id}/profiles.json`, { profiles: {} }),
      readJson(`sheets/${id}/decisions.json`, { decisions: {} }),
    ]);
    if (!rows) return json({ error: "This sheet was deleted." }, 404);
    return gzipJson({
      ...rows,
      profiles: profiles.profiles || {},
      decisions: decisions.decisions || {},
      decision_by: decisions.decision_by || {},
      remarks: decisions.remarks || {},
    });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function DELETE(req, { params }) {
  const stop = await guard(req);
  if (stop) return stop;
  const { id } = await params;
  if (!SHEET_ID.test(id)) return json({ error: "Unknown sheet." }, 404);
  try {
    await commit(`site: delete sheet ${id}`, async (read, list) => {
      const index = await read("sheets/index.json", { sheets: [] });
      const files = await list(`sheets/${id}`);
      const changes = { "sheets/index.json": pretty({ sheets: (index.sheets || []).filter((s) => s.id !== id) }) };
      for (const f of files) changes[f] = null;
      return { changes };
    });
    return json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
