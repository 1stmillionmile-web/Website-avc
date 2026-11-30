# AVC stealth data (private)

Data for the **Stealth Founders** tab of the Startup Radar site. Keep this repo private: it holds founder names, LinkedIn links and Asha's Yes/No calls.

- `sheets/index.json` – uploaded sheets (max 2), written by the site
- `sheets/<id>/rows.json` – the uploaded rows, as uploaded (site)
- `sheets/<id>/profiles.json` – LinkedIn results per row (the fill job)
- `sheets/<id>/decisions.json` – Yes/No per row (site)
- `state.json` – daily count and the last 30 runs (fill job)
- `config.json` – how many a day, which Apify actor

The fill job (`.github/workflows/fill.yml`) looks up one monthly batch (199, from the top of the oldest sheet) as soon as Apify's free credit renews, and right after an upload. It checks twice a day. Its code is `stealth/fill.py` in the public repo Website-avc. Start it by hand: **Actions → Fill LinkedIn profiles → Run workflow** (or "Run batch now" on the site).

Secrets (Settings → Secrets and variables → Actions): `APIFY_TOKEN` (required), `GEMINI_API_KEY` (optional, for the one-line About summary).
