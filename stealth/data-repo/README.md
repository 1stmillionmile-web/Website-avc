# AVC stealth data (private)

Data for the **Stealth Founders** tab of the Startup Radar site. Keep this repo private: it holds founder names, LinkedIn links and Asha's Yes/No calls.

- `sheets/index.json` – uploaded sheets (max 2), written by the site
- `sheets/<id>/rows.json` – the uploaded rows, as uploaded (site)
- `sheets/<id>/profiles.json` – LinkedIn results per row (the fill job)
- `sheets/<id>/decisions.json` – Yes/No per row (site)
- `state.json` – daily count and the last 30 runs (fill job)
- `config.json` – how many a day, which Apify actor

The fill job (`.github/workflows/fill.yml`) runs 7 times a day and fills one profile each run. Its code is `stealth/fill.py` in the public repo Website-avc. Start one by hand: **Actions → Fill LinkedIn profiles → Run workflow**.

Secrets (Settings → Secrets and variables → Actions): `APIFY_TOKEN` (required), `GEMINI_API_KEY` (optional, for the one-line About summary).
