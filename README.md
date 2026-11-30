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
  run.py             the daily job: collect → sort → Gemini (deals, spotlight) → save
  common.py          feeds, parsing, duplicate rules (from yogesh-research)
  ai.py              free Gemini with model fallbacks (from yogesh-research)
  amounts.py         ₹ / $ / € → ₹ crore, done by code
  config/
    sources.json     every feed and Google News search (edit freely)
    sectors.json     Asha's sectors and their keywords (edit freely)
    settings.json    USD→INR rate, pauses, days kept, Gemini models
  tests/             offline tests
data/                written by the pipeline
  raw/<date>.json    ORIGINAL: everything seen that day; only added to, never edited
  deals.json         working file: all funding rounds
  news.json          working file: sector headlines (90 days)
  signals.json       working file: incubators, grants, demo days, launches (180 days)
  spotlight.json     working file: one deeptech pick a day
  state.json         runs, source health, headlines waiting for Gemini
  downloads.json     last weekly download (written by the website)
web/                 Next.js website (tabs on the left, work area on the right)
```

## Rules this code follows

- Only public news goes to free Gemini. About 2–4 calls a day.
- One raw original plus one working file per type, with no backup copies. Writes are atomic: temp file, then swap.
- Amounts are converted by code. A "check" tag means the number wasn't found in the headline.
