# Startup Radar (Stage 1, localhost)

A private tracker of startup funding rounds, incubator and grant news, and sector headlines for Asha's sectors. Free Gemini only. JSON files, no database yet. The full plan is in `../stage1-plan.md`.

## One-time setup

1. **Gemini key (free).** Open https://aistudio.google.com/apikey, sign in with *your own* Google account, and create a key. Copy `.env.example` to `.env` and paste the key after `GEMINI_API_KEY=`.
2. **Website packages** (already done once on this laptop):
   ```
   cd web
   npm install
   ```

## Every day

**Start the website.** In this folder:
```
npm --prefix web run dev
```
Then open http://localhost:3000.

**Online:** GitHub Actions (`.github/workflows/pipeline.yml`) runs the pipeline at 7:00, 12:00, 17:00 and 22:00 IST, saves `data/` to the repo, and Vercel updates the site. Start a run by hand from the repo's **Actions** tab, then **Collect data**, then **Run workflow**. The Gemini key lives in the repo secret `GEMINI_FREE_API_KEY`.

**Collect data on this laptop** (about 4 minutes):
```
python pipeline/run.py
```

Other commands:
| Command | What it does |
| --- | --- |
| `python pipeline/run.py --no-ai` | Collect and sort only (no Gemini) |
| `python pipeline/run.py --rebuild --no-ai` | After editing sorting rules or sectors: rebuild news and signals from the raw files, offline |
| `python -m unittest discover pipeline/tests -v` | Offline tests |

## Folders

```
pipeline/            Python, standard library only (nothing to pip install)
  run.py             the daily job: collect → sort → Gemini (deals) → keep 14 days → save
  common.py          feeds, parsing, duplicate rules (from yogesh-research)
  ai.py              free Gemini with model fallbacks (from yogesh-research)
  amounts.py         ₹ / $ / € → ₹ crore, done by code
  config/
    sources.json     every feed and Google News search (edit freely)
    sectors.json     Asha's sectors and their keywords (edit freely)
    settings.json    USD→INR rate, pauses, days kept, Gemini models
  tests/             offline tests
data/                written by the pipeline
  raw/<date>.json    everything seen that day (deleted after 14 days)
  deals.json         working file: all funding rounds
  news.json          working file: sector headlines
  signals.json       working file: incubators, grants, demo days, launches
  state.json         runs, source health, headlines waiting for Gemini
web/                 Next.js website (tabs on the left, work area on the right)
```

## Login (team password)

The whole site and every `/api` route sit behind one team password (`web/middleware.js`, `web/lib/session.js`). After one login the browser keeps a signed cookie for 180 days, renewed on each visit, so regular users never see the login again.

- **Vercel env vars (Production):** `SITE_PASSWORD` (you choose, 7+ characters) and `SITE_SECRET` (32+ random characters). If they are missing, the live site stays locked (503) rather than opening.
- **Remove someone's access / everyone out:** change `SITE_PASSWORD` (or `SITE_SECRET`) in Vercel and redeploy.
- Wrong passwords: 10 tries per 15 minutes per address, 1 second each.
- On this laptop without those vars set, the site stays open for building.

## Stealth Founders tab

Upload a Tracxn stealth-founder sheet (.xlsx or .csv, max 2 at a time). A few LinkedIn profiles a day are filled in automatically; mark each founder Yes/No/Track with the keyboard; download everything as Excel.

- **Data is private:** sheets, LinkedIn results and Yes/No live in the private repo `1stmillionmile-web/avc-stealth-data`, never in this public repo. The site reads and writes it through `/api/stealth` (`web/lib/stealth.js`), only after the passcode.
- **Filling:** the private repo's GitHub Action runs `stealth/fill.py` (from this repo) 7 times a day at varied times, 1 profile per run (`config.json` there: `per_day`, `per_run`). Profiles come from the Apify actor `harvestapi/linkedin-profile-scraper` (no LinkedIn login, no browser). About is summarised by free Gemini when the `GEMINI_API_KEY` secret is set there.
- **Vercel env vars:** `STEALTH_PASSCODE` (you choose), `STEALTH_GITHUB_TOKEN` (fine-grained token, only avc-stealth-data: Contents read/write, Actions read/write).
- **Private repo secrets:** `APIFY_TOKEN` (required), `GEMINI_API_KEY` (optional).
- Tests: `python -m unittest discover -s stealth -t stealth -v`

## Rules this code follows

- Only public news goes to free Gemini. About 1–3 calls a day.
- A 14-day window, first in first out: anything older than 14 days is deleted on every run, so storage stays small. No backup copies. Writes are atomic: temp file, then swap.
- Amounts are converted by code. A "check" tag means the number wasn't found in the headline.
