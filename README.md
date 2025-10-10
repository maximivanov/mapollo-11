# Mapollo 11

Mapollo 11 is a local-first exploration companion that helps you gather and review the best spots from Google Maps. Use the crawler CLI to fetch highly rated locations into a shared SQLite database and review them from a lightweight web UI.

## Features

- **Crawl Google Maps** for places that match your minimum rating and review count.
- **Deduplicated storage** with automatic updates when a place is discovered again.
- **Inline review UI** to triage places, update their status, and capture personal notes.
- **Sortable table** to quickly surface newly found gems or the top-rated heavy hitters.

## Requirements

- Node.js 18+
- A Google Maps Places API key with access to the [Places API](https://developers.google.com/maps/documentation/places/web-service/overview)

## Installation

```bash
npm install
```

This installs the required runtime dependencies and creates `package-lock.json`.

## Configuration

The crawler expects a Google Maps API key. You can provide it via the `GOOGLE_MAPS_API_KEY` environment variable or the `--apiKey` CLI flag.

To keep secrets out of your shell history, create a `.env` file alongside the code:

```dotenv
GOOGLE_MAPS_API_KEY=your_api_key_here
```

The `.env` file is automatically loaded by the crawler script.

## Database

All data is stored in `data/mapollo11.db`, a SQLite database that is safe to sync with Dropbox or any other file sync tool. The schema is created on demand the first time you run the crawler or start the server.

Table columns:

| Column | Description |
| --- | --- |
| `place_id` | Google Maps unique place identifier (primary key) |
| `name` | Place display name |
| `user_ratings_total` | Number of public reviews |
| `rating` | Average rating |
| `created_at` | Timestamp when the place was first saved |
| `updated_at` | Timestamp for the most recent update |
| `triage_status` | Your triage status (`to_review`, `ignore`, `to_visit`, `visited`) |
| `triage_comment` | Personal notes |
| `url` | Direct Google Maps link |

## Crawling places

Run the crawler with your preferred filters. The `--query` flag controls what the Places Text Search API looks for. Google Maps does not allow direct filtering by both rating and review count, so Mapollo 11 downloads the search results for your query and performs the filtering locally.

```bash
npm run crawl -- \
  --query "Lisbon best restaurants" \
  --minRating 4.7 \
  --minReviews 500
```

### Example: "Best of the best" across Portugal

Looking for only the most-celebrated locations (e.g., rating `5.0` with more than `1,000` reviews) requires
casting a fairly broad net. Because the Places Text Search API only returns up to 60 hits for a single query,
run a handful of focused crawls that cover different parts of the country or categories you care about:

```bash
# Country-wide sweep for ultra-popular attractions
npm run crawl -- \
  --location "Portugal" \
  --minRating 5 \
  --minReviews 1000 \
  --maxPages 3

# Follow up with a food-focused pass around Lisbon
npm run crawl -- \
  --query "best restaurants in Lisbon" \
  --minRating 5 \
  --minReviews 1000 \
  --maxPages 3
```

The crawler will immediately store any qualifying places it finds and update previously saved entries. You can
repeat queries (or add new cities like Porto or Faro) without creating duplicates—the database will simply refresh
the review counts and ratings for existing records.

### CLI options

| Flag | Description |
| --- | --- |
| `--query` | Free-form text used by the Places Text Search API. Required (alternatively `--location` or `--city`). |
| `--location` / `--city` | Convenience alias that builds a query like `"best places in <value>"`. |
| `--minRating` | Minimum average rating (defaults to `0`). |
| `--minReviews` | Minimum number of public reviews (defaults to `0`). |
| `--apiKey` | Google Maps API key (optional if `GOOGLE_MAPS_API_KEY` is set). |
| `--type` | Optional [place type](https://developers.google.com/maps/documentation/places/web-service/supported_types) hint. |
| `--language` | Preferred language for results (optional). |
| `--region` | Region code to bias results (optional). |
| `--maxPages` | Limit the number of result pages to fetch (each page contains up to 20 places). |

The crawler logs each processed place and saves it immediately. Re-running the crawl updates existing entries rather than duplicating them.

> **Note**: Google returns up to 60 results per query via the Text Search endpoint. For broader coverage, run multiple queries (e.g., different neighborhoods or categories).

## Running the web app

```bash
npm start
```

The server runs on [http://localhost:3000](http://localhost:3000). Open the page to view your collection.

### Web UI highlights

- Change the sort order using the dropdown on top of the table.
- Update a place's status inline via the dropdown in each row.
- Click **Add/Edit** in the Comment column to open a dialog where you can write notes.
- Use the **Open** link to jump straight to Google Maps.

## Development tips

- The server is a simple Express app that serves both the API and static files.
- SQLite access uses [`better-sqlite3`](https://github.com/WiseLibs/better-sqlite3) for fast, synchronous queries.
- The crawler is intentionally single-threaded to respect Google API quotas.

## Project structure

```
mapollo-11/
├── public/            # Static assets for the web UI (HTML, CSS, JS)
├── scripts/           # Google Maps crawler entry point
├── src/               # Express server and database helpers
├── data/              # SQLite database is created here at runtime
└── README.md          # Usage instructions and crawler tips
```

Use `npm start` to run the Express server and `npm run crawl -- <flags>` to populate the database with your preferred search queries.

## Future ideas

- Persist crawl history to track rating trends over time.
- Add filters to the UI (e.g., show only `to_visit` places).
- Support exporting selected places to trip itineraries.

Happy exploring! 🚀
