// "Run batch now": start the data repo's fill workflow by hand. count 0 = this month's batch
// (whatever is left of the 199); 1-199 = at most that many. The monthly limit always applies.
import { guard, json, startFill, errorResponse } from "@/lib/stealth";

export const dynamic = "force-dynamic";

export async function POST(req) {
  const stop = await guard(req);
  if (stop) return stop;
  let count = 0;
  try {
    count = Number((await req.json())?.count) || 0;
  } catch {}
  count = Math.min(199, Math.max(0, Math.floor(count)));
  try {
    await startFill(count);
    return json({ ok: true, count });
  } catch (e) {
    return errorResponse(e);
  }
}
