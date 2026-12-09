# YouTube Curator (YouTube mode)

Builds the topic → YouTube videos mapping that powers **YouTube mode** in the app (Profile → Backend & Data Engine → ▶ YouTube).

## Pipeline (per topic)

| Step | What happens | Tooling |
|---|---|---|
| 1. Discover | Up to ~8 candidate videos (Shorts / under 4 min preferred) | YouTube Data API `search.list` if `YOUTUBE_API_KEY` is set, plus Gemini with Google Search |
| 2. Verify | Drop ids that don't exist, are private, or have embedding disabled; detect Shorts | YouTube oEmbed, `youtube.com/shorts/<id>` |
| 3. Judge | Gemini watches each candidate (first 4 min, low media resolution) and scores relevance, accuracy, clarity, level; picks the best segment; lists key points | Gemini video understanding |
| 4. Select | Thresholds (relevance ≥ 7, accuracy ≥ 7, overall ≥ 7), weighted rank, role diversity, max 3 videos | — |
| 5. Compose | Viewing order, key takeaway, notes, formulas, common mistakes, 4-question quiz, all grounded in the videos' key points | Gemini |

## Files

- `data/youtube/curriculum/<id>.json` is the curriculum index (chapters and topics). Add new subjects here.
- `data/youtube/catalogs/<id>.json` is the stored mapping, including curator internals for auditing. The backend serves it from `GET /v1/youtube/catalogs/:id` and `GET /v1/youtube/topics/:topicId`.
- `apps/frontend/src/data/youtube/<id>.json` is a slim copy bundled into the app for offline mode and an instant first paint.

## Run

```bash
cd apps/backend
# curate everything not yet curated (resumable; writes after every topic)
node scripts/youtube-curator/curate.mjs --curriculum data/youtube/curriculum/ncert-12-physics.json --env ../../../conceptly-studio/.env
# re-curate specific topics
node scripts/youtube-curator/curate.mjs --curriculum data/youtube/curriculum/ncert-12-physics.json --env ../../../conceptly-studio/.env --only coulombs-law,lenzs-law --force
# availability check (no Gemini calls): drops removed/non-embeddable videos, refreshes Short detection. Run nightly.
node scripts/youtube-curator/curate.mjs --curriculum data/youtube/curriculum/ncert-12-physics.json --refresh
```

Env: `GEMINI_API_KEY` (required for curation), `YOUTUBE_API_KEY` (optional, better discovery), `CURATOR_MODEL` (default `gemini-3.5-flash`).

Cost and time: about 85 s and about 90k Gemini tokens per topic.

## Caveats

- Notes and quizzes are `reviewStatus: "auto"`. Have a teacher spot-check them before marketing this to students.
- Videos play through YouTube's own embedded player. Ads on monetised videos can't be disabled, and the player must not be covered or altered.
