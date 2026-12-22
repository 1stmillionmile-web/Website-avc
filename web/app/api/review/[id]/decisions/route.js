// Final Review: save the final Yes/No/Track and one-line remarks, with which senior made them.
// Body: { by: "<senior>", changes?: { "<row>": "Y" | "N" | "T" | "" }, remarks?: { "<row>": "text" | "" } }
import { guard, json, commit, pretty, errorResponse, SHEET_ID } from "@/lib/stealth";
import { SENIORS } from "@/components/stealth/review";
import { MARKS } from "@/components/stealth/screening";

export const dynamic = "force-dynamic";

const ROW = /^\d{1,6}$/;

export async function POST(req, { params }) {
  const stop = await guard(req);
  if (stop) return stop;
  const { id } = await params;
  if (!SHEET_ID.test(id)) return json({ error: "Unknown sheet." }, 404);
  let body;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Bad request." }, 400);
  }
  const by = SENIORS.find((n) => n === body?.by);
  if (!by) return json({ error: "Choose who is reviewing first." }, 400);
  const marks = Object.entries(body?.changes || {}).filter(([r, v]) => ROW.test(r) && (v === "" || Object.hasOwn(MARKS, v)));
  const notes = Object.entries(body?.remarks || {})
    .filter(([r, v]) => ROW.test(r) && typeof v === "string")
    .map(([r, v]) => [r, v.replace(/\s+/g, " ").trim().slice(0, 200)]);
  if (!marks.length && !notes.length) return json({ error: "Nothing to save." }, 400);
  if (marks.length + notes.length > 60000) return json({ error: "Too many changes at once." }, 400);
  const at = new Date().toISOString();
  try {
    const saved = await commit(`site: ${by} saved ${marks.length} final mark(s), ${notes.length} remark(s) on review ${id}`, async (read) => {
      if (!(await read(`review/${id}/rows.json`, null))) return { changes: {}, result: { gone: true } };
      const doc = await read(`review/${id}/decisions.json`, { decisions: {} });
      const decisions = { ...(doc.decisions || {}) };
      const decision_by = { ...(doc.decision_by || {}) };
      const remarks = { ...(doc.remarks || {}) };
      for (const [r, v] of marks) {
        if (v) { decisions[r] = v; decision_by[r] = by; }
        else { delete decisions[r]; delete decision_by[r]; }
      }
      for (const [r, text] of notes) {
        if (text) remarks[r] = { text, by, at };
        else delete remarks[r];
      }
      return {
        changes: { [`review/${id}/decisions.json`]: pretty({ decisions, decision_by, remarks, updated_at: at }) },
        result: { saved: marks.length + notes.length },
      };
    });
    if (saved?.gone) return json({ error: "This sheet was deleted." }, 404);
    return json(saved);
  } catch (e) {
    return errorResponse(e);
  }
}
