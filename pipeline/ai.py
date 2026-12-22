"""Free Gemini calls with fallbacks (ported from yogesh-research build_brief.call_gemini).

Tries the models in settings.json, then any other Flash model the key can use. A busy model
(HTTP 429/5xx) is retried twice, then the next model is tried. Stops after AI_TIME_BUDGET.
Only public news is ever sent here (free Gemini may use prompts for training).
"""

from __future__ import annotations

import http.client
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request

from common import log

GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta"
BUSY_CODES = (429, 500, 502, 503, 504)
WAITS = (20, 45)
AI_TIME_BUDGET = 8 * 60
NO_REPLY = (TimeoutError, ConnectionError, http.client.HTTPException)


class AIError(RuntimeError):
    pass


def has_key() -> bool:
    return bool(os.environ.get("GEMINI_API_KEY", "").strip())


def _post(url: str, payload: dict, key: str, timeout: int = 180) -> dict:
    req = urllib.request.Request(
        url, data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "x-goog-api-key": key}, method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _version_key(name: str) -> tuple:
    nums = [int(n) for n in re.findall(r"\d+", name)]
    return tuple(nums) + (0,) * (4 - len(nums))


def _list_models(key: str) -> list[str]:
    try:
        req = urllib.request.Request(f"{GEMINI_BASE}/models?pageSize=200", headers={"x-goog-api-key": key})
        with urllib.request.urlopen(req, timeout=60) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except Exception as exc:  # noqa: BLE001
        log(f"  could not list Gemini models: {exc}")
        return []
    names = []
    for m in data.get("models", []):
        name = m.get("name", "").removeprefix("models/")
        if "generateContent" not in m.get("supportedGenerationMethods", []) or "flash" not in name:
            continue
        if re.search(r"image|tts|audio|live|embed|preview|exp|thinking|8b", name):
            continue
        names.append(name)
    full = sorted((n for n in names if "lite" not in n), key=_version_key, reverse=True)
    lite = sorted((n for n in names if "lite" in n), key=_version_key, reverse=True)
    return full + lite


def _parse_json(text: str) -> dict:
    t = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip())
    try:
        return json.loads(t)
    except json.JSONDecodeError:
        start, end = t.find("{"), t.rfind("}")
        if start != -1 and end > start:
            return json.loads(t[start:end + 1])
        raise AIError("Gemini did not return JSON")


def ask_json(system: str, user: str, models: list[str]) -> tuple[dict, str]:
    """Returns (parsed JSON answer, model used). Raises AIError if every model failed."""
    key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not key:
        raise AIError("GEMINI_API_KEY is not set (add it to ashawebsite/.env)")
    order = [m for m in dict.fromkeys([os.environ.get("GEMINI_MODEL", "").strip(), *models]) if m]
    payload = {
        "systemInstruction": {"parts": [{"text": system}]},
        "contents": [{"role": "user", "parts": [{"text": user}]}],
        "generationConfig": {"temperature": 0.2, "responseMimeType": "application/json"},
    }
    tried: list[str] = []
    problems: list[str] = []
    listed = False
    started = time.monotonic()
    while time.monotonic() - started < AI_TIME_BUDGET:
        model = next((m for m in order if m not in tried), None)
        if model is None:
            if listed:
                break
            listed = True
            order.extend(m for m in _list_models(key)[:4] if m not in tried)
            continue
        tried.append(model)
        url = f"{GEMINI_BASE}/models/{urllib.parse.quote(model)}:generateContent"
        for attempt in range(len(WAITS) + 1):
            try:
                data = _post(url, payload, key)
                cand = (data.get("candidates") or [{}])[0]
                parts = (cand.get("content") or {}).get("parts") or []
                text = "".join(p.get("text", "") for p in parts if not p.get("thought"))
                if not text.strip():
                    problems.append(f"{model}: empty answer ({cand.get('finishReason') or 'no text'})")
                    break
                return _parse_json(text), model
            except urllib.error.HTTPError as exc:
                try:
                    detail = exc.read().decode("utf-8", errors="replace")[:400]
                except Exception:  # noqa: BLE001
                    detail = ""
                if exc.code == 404 or (exc.code == 400 and "model" in detail.lower() and "not" in detail.lower()):
                    log(f"  model {model} not available, trying another")
                    break
                if exc.code in (401, 403) or (exc.code == 400 and "api key" in detail.lower()):
                    raise AIError(f"Gemini rejected the API key (HTTP {exc.code}). Check GEMINI_API_KEY in .env.") from exc
                if exc.code in BUSY_CODES:
                    if attempt < len(WAITS):
                        log(f"  {model} busy (HTTP {exc.code}), retrying in {WAITS[attempt]}s")
                        time.sleep(WAITS[attempt])
                        continue
                    problems.append(f"{model}: busy (HTTP {exc.code})")
                    break
                raise AIError(f"Gemini HTTP {exc.code}: {detail}") from exc
            except urllib.error.URLError as exc:
                if attempt < len(WAITS):
                    time.sleep(10)
                    continue
                problems.append(f"{model}: network error ({exc})")
                break
            except NO_REPLY as exc:
                problems.append(f"{model}: no reply ({type(exc).__name__})")
                break
            except (AIError, ValueError) as exc:  # garbled or cut-off answer: try the next model
                problems.append(f"{model}: {exc}")
                break
    raise AIError("All Gemini models failed or were busy: " + ("; ".join(problems) or f"tried {tried}"))
