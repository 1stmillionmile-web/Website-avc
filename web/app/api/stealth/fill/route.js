// "Fill now": start the data repo's fill workflow by hand (1-5 profiles). Passcode required.
import { guard, json, startFill, errorResponse } from "@/lib/stealth";

export const dynamic = "force-dynamic";

export async function POST(req) {
  const stop = await guard(req);
  if (stop) return stop;
  let count = 1;
  try {
    count = Number((await req.json())?.count) || 1;
  } catch {}
  count = Math.min(5, Math.max(1, Math.floor(count)));
  try {
    await startFill(count);
    return json({ ok: true, count });
  } catch (e) {
    return errorResponse(e);
  }
}
