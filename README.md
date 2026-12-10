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
