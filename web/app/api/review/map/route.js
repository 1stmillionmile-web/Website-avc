// Final Review: ask Gemini what new (unrecognised) columns hold, so a sheet in a different format still
// shows well on the cards. Only the column names and 2 short sample values per column are sent.
// Body: { columns: [{ header, samples: [string] }] } -> { roles: { "<header>": "<field>" }, model }
// Vercel env var: GEMINI_API_KEY (same key as the data pipeline). Without it the caller falls back to
// showing new columns under "More from the sheet".
import { guard, json, geminiKey } from "@/lib/stealth";
import { FIELDS } from "@/components/stealth/review";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BASE = "https://generativelanguage.googleapis.com/v1beta";
// Each model gets one try (busy = HTTP 503/429 -> next model), then one more round if time is left.
const MODELS = [process.env.GEMINI_MODEL, "gemini-flash-latest", "gemini-flash-lite-latest", "gemini-3.6-flash"].filter(Boolean);
const BUDGET_MS = 50000;
const PER_MODEL_MS = 14000;

const CHOICES = Object.keys(FIELDS).filter((f) => f !== "linkedin");

export async function POST(req) {
  const stop = await guard(req);
  if (stop) return stop;
  const key = geminiKey();
  if (!key) return json({ error: "AI matching is not set up (GEMINI_API_KEY is missing in Vercel)." }, 503);
  let body;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Bad request." }, 400);
  }
  const columns = (Array.isArray(body?.columns) ? body.columns : []).slice(0, 80).map((c) => ({
    header: String(c?.header ?? "").slice(0, 120),
    samples: (Array.isArray(c?.samples) ? c.samples : []).slice(0, 2).map((s) => String(s ?? "").replace(/\s+/g, " ").slice(0, 120)),
  })).filter((c) => c.header.trim());
  if (!columns.length) return json({ roles: {} });

  const prompt = [
    "A spreadsheet about startup founders was uploaded for a final Yes/No review. For each column below,",
    "say what it holds, choosing exactly one of these field names:",
    ...CHOICES.map((f) => `- ${f}: ${FIELDS[f]}`),
    "",
    "first_pick is a column where a team member already marked the founder Yes/Y or No/N.",
    "Use other for useful details that fit none of the fields, and ignore for IDs, URLs, internal notes or empty-looking columns.",
    'Answer with JSON only: {"<column header exactly as given>": "<field>"} for every column.',
    "",
    "Columns (header, then up to 2 sample values):",
    ...columns.map((c) => `- ${JSON.stringify(c.header)}: ${c.samples.map((s) => JSON.stringify(s)).join(", ") || "(empty)"}`),
  ].join("\n");

  const started = Date.now();
  const problems = [];
  const order = [...new Set(MODELS)];
  for (const model of [...order, ...order]) {
    const left = BUDGET_MS - (Date.now() - started);
    if (left < 3000) break;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), Math.min(left, PER_MODEL_MS)); // one slow model can't use up all the time
    try {
      const res = await fetch(`${BASE}/models/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        signal: ctrl.signal,
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0, responseMimeType: "application/json" },
        }),
      });
      if (!res.ok) {
        problems.push(`${model}: HTTP ${res.status}`);
        continue; // busy, missing or refused: try the next model
      }
      const data = await res.json();
      const text = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
      const answer = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ""));
      const roles = {};
      for (const c of columns) {
        const f = answer?.[c.header];
        roles[c.header] = CHOICES.includes(f) ? f : "other";
      }
      return json({ roles, model });
    } catch (e) {
      problems.push(`${model}: ${e?.name === "AbortError" ? "timed out" : String(e?.message || e).slice(0, 80)}`);
    } finally {
      clearTimeout(t);
    }
  }
  return json({ error: `AI matching did not answer (${problems.join("; ").slice(0, 300)}).` }, 502);
}
