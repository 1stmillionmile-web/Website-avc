// "Stop run": cancel the lookup job if it is queued or running. What was already looked up is kept.
import { guard, json, stopFills, errorResponse } from "@/lib/stealth";

export const dynamic = "force-dynamic";

export async function POST(req) {
  const stop = await guard(req);
  if (stop) return stop;
  try {
    const stopped = await stopFills();
    return json({ ok: true, stopped });
  } catch (e) {
    return errorResponse(e);
  }
}
