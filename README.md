# Douban2Soul

> Personality profiling tool based on Douban movie viewing records

Analyze your Douban movie viewing history using LLM capabilities to generate multi-dimensional personality profiles and aesthetic reports.

[中文文档](README_ZH.md)

## Features

- **Layered Diagnosis**: L1-L4 four-layer analysis from raw data to personality profile
- **Multi-LLM Support**: Moonshot / OpenAI / DashScope / DeepSeek
- **Metadata Fetching**: Automatically retrieve movie genre, director, country, etc.
- **Comment Analysis**: ~192 comments analyzed in a single LLM call, no chunking needed
- **Local Processing**: All data stored locally, privacy preserved

## Quick Start

### 1. Install Dependencies

This project uses [UV](https://github.com/astral-sh/uv) as the package manager.

```bash
uv sync
```

### 2. Configure API Key

```bash
# Recommended: Moonshot (Kimi), 128K context suitable for analyzing large volumes of comments
export MOONSHOT_API_KEY="sk-xxx"

# Alternative: OpenAI
export OPENAI_API_KEY="sk-xxx"

# Alternative: Alibaba Cloud Tongyi Qianwen
export DASHSCOPE_API_KEY="sk-xxx"
```

### 3. Run Analysis

```bash
uv run douban2soul --data your-data.json
```

Or use a different LLM provider:
```bash
uv run douban2soul --provider openai --data your-data.json
```

## TypeScript Catalog

Use Node.js 22.13 or later to import an existing movie metadata cache into SQLite.

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm catalog:import cache/metadata.json cache/catalog.sqlite
```

The importer also accepts `cache/metadata_cache.json`. It inserts missing movies on each run
and preserves metadata already in SQLite. Keep the database and the source export in `cache/`.

## Output Reports

After analysis completes, reports are generated in the `output/` directory:

| File | Description | Uses LLM |
|------|-------------|----------|
| `01_base_stats.md` | Base statistics | No |
| `02_comment_insights.md` | Comment semantic analysis | Yes |
| `03_dimension_analysis.md` | Dimensional deep analysis | No |
| `04_final_profile.md` | Comprehensive personality profile | Yes |

## Architecture

```
Douban2Soul/
├── src/douban2soul/
│   ├── cli.py               # CLI entry point
│   ├── scraping/             # Content scraping
│   │   ├── records.py        # Viewing records loader
│   │   └── metadata.py       # Movie metadata fetcher
│   ├── statistics/           # Data statistics (no LLM)
│   │   └── engine.py         # Base stats & dimensional analysis
│   └── analysis/             # LLM-powered analysis
│       ├── llm_client.py     # Unified LLM interface
│       └── profiler.py       # Personality profile analysis
├── tests/                    # Test suite
├── docs/                     # Project documentation
├── output/                   # Report output (git-ignored)
└── cache/                    # Metadata cache (git-ignored)
```

## Tech Stack

| Layer | Technology |
|-------|------------|
| Data Scraping | OpenCLI |
| Metadata | wmdb.tv API |
| LLM | Moonshot-v1-128k (recommended) |
| Language | Python 3.10+ |
| Package Manager | UV |

## About Comment Analysis

**FAQ**: Are ~192 comments too many for a single LLM call?

**Answer**: They can be analyzed in a single LLM call without any issues.
- Total characters: ~15,000
- Estimated tokens: ~22,500
- Kimi 128K limit: sufficient

**Future plans for >500 comments**:
- Clustered sampling: stratified sampling by rating
- Chunked recursion: analyze in chunks, then summarize

## License

MIT

### TypeScript profiling

Run `pnpm install` and `pnpm test`. To verify the two private reference exports against the legacy catalog, run `pnpm test:baselines <directory>` after building. The directory contains `solid-yang.json`, `666.json` and `cache/metadata.json`.

`analyzeUser(reader, userId, { movie_profiles, series })` reads a single dataset version. Personal rating distributions include all rated watched films. Comparisons use only positive public scores with at least 100 votes. Each film counts once per group. `raw_gap` is the personal minus public score, `raw_lift` subtracts the user's global gap, and `shrunk_lift` discounts small samples (10 prior observations for film attributes, 5 for credits).

The optional movie profile map supplies evidence-backed labels on six dimensions. The series map associates film IDs with a franchise or an explicitly standalone project (null). The baseline test supplies its own reference map. Unmapped films contribute to the unknown project count. For fully classified filmographies, a consistent-favorite label requires at least two independent projects. Unknown L0 and project membership stay visible in the output.

### Incremental ingestion

With Node 22.13+ and openCLI 1.8.6, run `pnpm build` and `pnpm adapters:install`. The installer checks the registered commands and preserves unrelated local adapters. Sign in to Douban in the Chrome profile connected to openCLI. For your own collection, use the user_id from `opencli douban whoami` as `--uid` for both import and sync.

```sh
pnpm catalog:import cache/metadata.json movies.sqlite
pnpm ingest import --db movies.sqlite --uid example --file marks.json
pnpm ingest sync --db movies.sqlite --uid example --profile default --limit 8
pnpm ingest backfill --db movies.sqlite --uid example --limit 8
```

Sync reads the chosen mark status (default `collect`) until the previous successful head, then backfills up to the given number of incomplete movies (0 means all). The first online sync establishes its own head. Later runs also refresh the boundary mark. For a complete offline export, pass its latest known movie ID as `import --head ID` to start the first online sync incrementally. Reimports preserve any existing checkpoint. On `needs_auth` (exit 77), finish signing in or completing verification in Chrome and rerun. Completed pages and movies have already committed. A cache-only backfill performs no openCLI calls. Store the DB and its lock file together on a local disk.

The adapter also accepts `opencli douban marks --since-id ID`, `--since-date YYYY-MM-DD`, and `--start-offset N`. `opencli douban subjects-batch --ids-file FILE --window background --site-session persistent --keep-tab true` emits one NDJSON result per ID. Unavailable subjects remain in the backfill queue. The sync only discovers marks up to its saved head; reimport a full export to refresh older edits.

### Jev analysis and report evaluation

`analyze(dataset, catalog, store, decision, llm)` classifies supplied film facts and review text, computes the deterministic snapshot and makes one structured synthesis request. It verifies referenced metrics and watched IDs, filters recommendations against the unseen catalog and grades each insight against its cited evidence. The returned run includes the dataset and pipeline versions, provider mode, usage and source evidence. Movies without a synopsis, on-page comments or awards stay unclassified. A changed fact set or comment invalidates its own cache entry.

The export runner exercises both reference users with one local SQLite archive. Choose a new output directory for each blind worksheet. The separate private key file contains the predictions and matching key for scoring.

```sh
pnpm build
pnpm profile:exports run --mode mock --data /path/to/exports --db runs.sqlite --out private/eval-1
pnpm profile:exports grade --key private/eval-1/private-key.json --judgments private/judgments.json
```

Reports default to Simplified Chinese. Select English with `--language en` or pass `{ language: "en" }` to `analyze`. The synthesis request includes full personal reviews, review-signal counts and representative films with compact attributes. The archived run and individual card checks retain the original movie evidence.

For live evaluation select `--mode live`, configure `TYPESAFE_API_KEY` for the official SDK and `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` for an OpenAI-compatible chat completions service. Pass the applicable `--usd-per-million-input` to estimate Jev input cost. Mock decisions have separate cache keys and cannot pass the live quality gate. Reviewers match the two anonymized reports, annotate the sampled 40 films and 40 Chinese reviews, and provide card feedback using the exported `Judgments` schema. Missing annotations or feedback leave those measurements pending.

### Local report console

Run `pnpm install --frozen-lockfile && pnpm build && pnpm start` with Node 22.13+ and open `http://127.0.0.1:4173`. Set `PORT` and `D2S_DB` to select another local port or SQLite file (default `data/console.sqlite`). One service process owns a database at a time.

Enter a Douban ID and open **数据同步**. Import the viewing export (legacy marks array) and the shared film catalog (legacy metadata object or a `MovieCatalogItem[]` export). Generate a report, inspect the cited films and original reviews, then compare versions. Corrected film labels apply on the next analysis for that account. Historical runs keep their original evidence. Without model configuration the console labels runs as offline simulations. The same four environment variables as the export runner enable live analysis.

The two API groups are `/api/ingestion/:uid` (status, record/catalog import, sync and backfill) and `/api/profiling/:uid` (runs, comparison, card feedback and film corrections). Imports and analysis return a job with HTTP 202. Subscribe to `GET /api/jobs/:id/events` for named `progress` events. Reconnecting replays the last persisted state. The ingestion queue runs one task at a time, independently of two profiling slots. With the adapters installed and Chrome connected, the sync and backfill buttons use the default openCLI profile. Each click backfills up to eight incomplete films. After a login prompt, sign in and click again to resume.
