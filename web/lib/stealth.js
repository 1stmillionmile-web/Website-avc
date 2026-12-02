// Stealth Founders tab: server-side access to the PRIVATE data repo through the GitHub API.
// Nothing here is sent to the browser except what the API routes return after the passcode check.
// Vercel env vars: STEALTH_GITHUB_TOKEN (fine-grained, only the data repo: Contents read/write,
// Actions read/write), STEALTH_PASSCODE, optional STEALTH_REPO (owner/name) and STEALTH_BRANCH.
import crypto from "crypto";
import zlib from "zlib";

const REPO = process.env.STEALTH_REPO || "1stmillionmile-web/avc-stealth-data";
const BRANCH = process.env.STEALTH_BRANCH || "main";
const API = "https://api.github.com";
// Copy-paste into Vercel often adds spaces, a newline or quotes around the token: drop them.
const TOKEN = () => String(process.env.STEALTH_GITHUB_TOKEN || "").trim().replace(/^["']+|["']+$/g, "").trim();
export const MAX_SHEETS = 2;
export const SHEET_ID = /^\d{8}-\d{6}-[a-z0-9]{4}$/;

// TEMPORARY (testing, user's call on 01-12-2026): the passcode is switched off, so anyone with the
// site link can see and change this tab. Set to true to bring the passcode back (STEALTH_PASSCODE).
export const PASSCODE_ON = false;

export function missingSetup() {
  const miss = [];
  if (!process.env.STEALTH_GITHUB_TOKEN) miss.push("STEALTH_GITHUB_TOKEN");
  if (PASSCODE_ON && !process.env.STEALTH_PASSCODE) miss.push("STEALTH_PASSCODE");
  return miss;
}

const digest = (s) => crypto.createHash("sha256").update(String(s)).digest();

// Returns a Response to send back when the request may not continue, else null.
export async function guard(req) {
  const miss = missingSetup();
  if (miss.length) return json({ error: `Not set up yet. Add ${miss.join(" and ")} in Vercel.`, setup: miss }, 503);
  if (!PASSCODE_ON) return null;
  const given = req.headers.get("x-stealth-key") || "";
  if (!crypto.timingSafeEqual(digest(given), digest(process.env.STEALTH_PASSCODE))) {
    await new Promise((r) => setTimeout(r, 600)); // slow down guessing
    return json({ error: "Wrong passcode." }, 401);
  }
  return null;
}

export function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

// Large answers go out gzipped as plain bytes (the browser unzips them), to stay under Vercel's 4.5 MB limit.
export function gzipJson(body) {
  return new Response(zlib.gzipSync(Buffer.from(JSON.stringify(body), "utf8")), {
    headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store" },
  });
}

export async function readGzipJson(req, maxBytes = 60 * 1024 * 1024) {
  const buf = Buffer.from(await req.arrayBuffer());
  const text = zlib.gunzipSync(buf, { maxOutputLength: maxBytes }).toString("utf8");
  return JSON.parse(text);
}

class GitHubError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function gh(path, { method = "GET", body, accept = "application/vnd.github+json" } = {}) {
  const res = await fetch(`${API}/repos/${REPO}${path ? `/${path}` : ""}`, {
    method,
    cache: "no-store",
    headers: {
      Authorization: `Bearer ${TOKEN()}`,
      Accept: accept,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "startup-radar",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = (await res.text()).slice(0, 300);
    const hint = res.status === 401 ? " (GitHub doesn't recognise STEALTH_GITHUB_TOKEN in Vercel: re-copy it, starting github_pat_, then redeploy)" : res.status === 403 || res.status === 404 ? " (token can't reach the data repo)" : "";
    throw new GitHubError(res.status, `GitHub ${res.status}${hint}: ${text}`);
  }
  return res;
}

// GitHub answers 404 both for "no such file" and for "this token can't see the repo".
// Check the repo once so a token without access shows an error instead of an empty tab.
let repoOk = false;
async function ensureRepo() {
  if (repoOk) return;
  try {
    await gh("");
    repoOk = true;
  } catch (e) {
    if (e.status === 404 || e.status === 403) {
      const err = new GitHubError(e.status, `The GitHub token in Vercel (STEALTH_GITHUB_TOKEN) can't see the repo ${REPO}. Edit the token on GitHub: Repository access → add ${REPO.split("/")[1]}, Contents and Actions → Read and write.`);
      throw err;
    }
    throw e;
  }
}

// File text at a commit (or the branch), or null if it doesn't exist. Works up to 100 MB.
async function readText(path, ref = BRANCH) {
  await ensureRepo();
  try {
    const res = await gh(`contents/${encodeURI(path)}?ref=${encodeURIComponent(ref)}`, { accept: "application/vnd.github.raw+json" });
    return await res.text();
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

async function listDir(path, ref) {
  try {
    const res = await gh(`contents/${encodeURI(path)}?ref=${encodeURIComponent(ref)}`);
    const items = await res.json();
    return Array.isArray(items) ? items.filter((i) => i.type === "file").map((i) => i.path) : [];
  } catch (e) {
    if (e.status === 404) return [];
    throw e;
  }
}

export async function readJson(path, fallback, ref = BRANCH) {
  const text = await readText(path, ref);
  if (text == null) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/**
 * Make one commit on the branch. `build(read, list)` gets readers pinned to the current head and
 * returns { changes: { path: text | null (delete) }, result } or null to skip. If someone else
 * (the fill job) pushed meanwhile, the update is refused and we rebuild on the new head and retry.
 */
export async function commit(message, build) {
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    const head = (await (await gh(`git/ref/heads/${BRANCH}`)).json()).object.sha;
    const baseTree = (await (await gh(`git/commits/${head}`)).json()).tree.sha;
    const plan = await build((p, fb) => readJson(p, fb, head), (p) => listDir(p, head));
    if (!plan) return null;
    const tree = [];
    for (const [path, text] of Object.entries(plan.changes)) {
      if (text == null) {
        tree.push({ path, mode: "100644", type: "blob", sha: null });
      } else {
        const blob = await (await gh("git/blobs", { method: "POST", body: { content: text, encoding: "utf-8" } })).json();
        tree.push({ path, mode: "100644", type: "blob", sha: blob.sha });
      }
    }
    const newTree = await (await gh("git/trees", { method: "POST", body: { base_tree: baseTree, tree } })).json();
    const made = await (await gh("git/commits", { method: "POST", body: { message, tree: newTree.sha, parents: [head] } })).json();
    try {
      await gh(`git/refs/heads/${BRANCH}`, { method: "PATCH", body: { sha: made.sha, force: false } });
      return plan.result ?? true;
    } catch (e) {
      lastError = e;
      if (e.status !== 422 && e.status !== 409) throw e; // 422/409 = branch moved: try again
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw lastError;
}

// Lookup runs of the fill workflow that are queued or running right now.
export async function runningFills() {
  const ids = [];
  for (const status of ["in_progress", "queued"]) {
    const res = await gh(`actions/workflows/fill.yml/runs?status=${status}&per_page=20`);
    for (const run of (await res.json()).workflow_runs || []) ids.push(run.id);
  }
  return ids;
}

// Stop them. Profiles already looked up stay saved (the job saves after every few, and its save step
// still runs when cancelled). Rows not reached stay "waiting".
export async function stopFills() {
  const ids = await runningFills();
  for (const id of ids) await gh(`actions/runs/${id}/cancel`, { method: "POST" });
  return ids.length;
}

export async function startFill(count) {
  await gh("actions/workflows/fill.yml/dispatches", {
    method: "POST",
    body: { ref: BRANCH, inputs: { count: String(count) } },
  });
}

export const pretty = (obj) => JSON.stringify(obj, null, 1) + "\n";

// The Gemini key in Vercel, whatever it was named (GEMINI_API_KEY, gemini_API_key2, GOOGLE_API_KEY...).
export function geminiKey() {
  const names = Object.keys(process.env).filter((k) => /gemini/i.test(k) ? /key/i.test(k) : /^google_(ai_|generative_ai_)?api_key$/i.test(k))
    .sort((a, b) => (a.toUpperCase() === "GEMINI_API_KEY" ? -1 : b.toUpperCase() === "GEMINI_API_KEY" ? 1 : a.localeCompare(b)));
  for (const k of names) {
    const v = String(process.env[k] || "").trim().replace(/^["']+|["']+$/g, "").trim();
    if (v) return v;
  }
  return "";
}

export function errorResponse(e) {
  console.error("stealth:", e?.message || e);
  return json({ error: e?.message ? String(e.message).slice(0, 300) : "Something went wrong." }, 500);
}

export function newSheetId() {
  const ist = new Date(Date.now() + 5.5 * 3600000).toISOString(); // e.g. 2026-11-30T17:40:12.000Z (IST)
  const stamp = ist.slice(0, 10).replaceAll("-", "") + "-" + ist.slice(11, 19).replaceAll(":", "");
  return `${stamp}-${crypto.randomBytes(3).toString("hex").slice(0, 4)}`;
}
