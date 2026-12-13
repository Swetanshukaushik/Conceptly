# Catalog Index: what is really available in the live backend

## Why this exists

The app used to find out "which classes, subjects, chapters and topics exist" by walking REST endpoints one level at a time
(classes -> subjects -> chapters -> topics -> reels) and then hiding the empty ones on the client. That had four problems:

1. **No single source of truth.** The backend padded classes 6-10 and returned a hard-coded list of exam types even when nothing
   was published, so every client had to re-learn which rows were fake.
2. **"Exists" is not "playable".** The 14 original demo reels point at Google sample videos that now answer 403. They were
   counted as live content.
3. **Chatty.** One screen load was dozens of requests, each cold-starting a Render instance.
4. **Publishing bypasses the API.** `conceptly-studio/scripts/seed_class6_app_db.js` writes straight into Postgres through Prisma,
   so nothing in the API layer ever learns that content changed. Any index kept by "update it when an endpoint is called" would go stale.

## Principles

- **The database stays the only source of truth. The index is a derived read model.** Nothing writes to it by hand, so it can never
  disagree with the data for longer than one refresh interval, and deleting it loses nothing.
- **Self-validating, not notified.** The index fingerprints the tables it was built from (row count + latest `updatedAt` per table
  plus the YouTube catalog versions). A request re-checks the fingerprint at most every `CATALOG_CHECK_INTERVAL_MS` (15 s) and rebuilds
  only when it changed. This works for any writer: the studio seeder, a SQL console, a future ingestion API.
- **Publishing is verified, not trusted.** After a publish, the studio asks the backend to refresh (optional fast path) and then
  checks that every topic it just published is in the index with a playable reel. A publish that is not visible to the app fails loudly.
- **One request, one versioned document.** `GET /v1/catalog` returns the whole tree with an `ETag`; clients revalidate with
  `If-None-Match` and get a 304 when nothing changed.
- **A node exists only if it has playable content.** Course, chapter and topic rows with no playable reel are dropped
  server-side. A reel is *playable* when its `videoUrl` is an http(s) URL whose host is not a known placeholder host. Hidden
  content is counted in `hidden` so nothing disappears silently.

## Vocabulary

| Product word | Index node | Database row |
| --- | --- | --- |
| Track | `tracks[]` (CBSE school, UPSC, JEE...) | `Subject.examType` |
| Course | `tracks[].courses[]` (e.g. Class 6 Science) | `Subject` |
| Topic (a chapter of the course) | `courses[].chapters[]` | `Chapter` |
| Subtopic (one concept, one or more reels + quiz) | `chapters[].topics[]` | `Topic` |

The database has no deeper level, so "subtopic" is the leaf `Topic` (it owns the reels, quiz and cheat sheet).

## Shape (schemaVersion 1)

```
GET /v1/catalog[?includeDemo=true]
{
  schemaVersion: 1,
  version: "9f2c1a7be0d4",          // hash of the content below (not of generatedAt); also the ETag
  generatedAt: "2026-12-10T08:00:00Z",
  stats: { tracks, courses, chapters, topics, reels, quizQuestions, durationSec },
  tracks: [{
    id: "SCHOOL", label, description, icon, popularTopics, classLevels: [6],
    courses: [{
      id: "science-6", source: "core", name, label: {en, hi}, examType, classLevel, iconName,
      chapterCount, topicCount, reelCount, quizCount, durationSec,
      chapters: [{ id, title: {en, hi}, order, topicCount, reelCount,
        topics: [{ id, title, difficulty, reelCount, quizCount, durationSec, reels: [{ id, durationSec }] }] }]
    }]
  }],
  youtube: [{ id, title, board, classLevel, subject, chapterCount, topicCount, curatedTopicCount, reelCount, chapters: [...] }],
  hidden: { placeholderReels, topicsWithoutPlayableReels, chaptersWithoutPlayableTopics, coursesWithoutPlayableChapters }
}

GET  /v1/catalog/version      cheap: { version, generatedAt, stats }
POST /v1/catalog/refresh      header x-admin-token (= env CATALOG_ADMIN_TOKEN); forces a rebuild; 404 when the env var is unset
```

## Data flow

```
 conceptly-studio                           Postgres (Supabase)                     Render API                       App
 ----------------                           -------------------                     ----------                       ---
 export_class6_for_app.py  -> bundle
 seed_class6_app_db.js  --Prisma upsert-->  Subject/Chapter/Topic/Reel/Quiz
        |                                           |   fingerprint (counts + max updatedAt)
        | (after commit)                            v
        +--> sync_catalog.py  --POST /catalog/refresh (optional)--> CatalogService --rebuild if fingerprint changed
                    |                                                    |
                    +--GET /catalog, verify bundle topics present -------+
                    +--writes docs/LIVE_CATALOG.md + output/live_catalog.json (human-readable mirror)
                                                                          \
                                                                           GET /v1/catalog (ETag) ---------> educationApi (live mode)
                                                                                                            Explore, Home, onboarding
```

## Failure behaviour

- Database unreachable while the index is cached: serve the cached index and set `X-Catalog-Stale: 1`.
- Database unreachable and nothing cached: 503 (the app falls back to its own offline cache).
- Backend older than this feature (no `/catalog`): the app falls back to the legacy endpoint walk with client-side filtering.
- `CATALOG_ADMIN_TOKEN` not set on Render: refresh is disabled; the index still catches up within one check interval.

## Configuration (all optional)

| Variable | Default | Meaning |
| --- | --- | --- |
| `CATALOG_ADMIN_TOKEN` | unset | enables `POST /v1/catalog/refresh` |
| `CATALOG_CHECK_INTERVAL_MS` | `15000` | how often a request may re-check the fingerprint |
| `CATALOG_PLACEHOLDER_HOSTS` | `commondatastorage.googleapis.com,test-videos.co.uk,sample-videos.com,example.com,dry-run.invalid` | hosts whose reels are demo placeholders |
| `CATALOG_INCLUDE_DEMO` | `false` | make placeholder reels visible by default |

## Operating it

- See what is live: `GET /v1/catalog/version`, or in the studio `venv/bin/python scripts/sync_catalog.py` (writes `docs/LIVE_CATALOG.md`).
- Check a publish: `venv/bin/python scripts/sync_catalog.py --expect output/class6_app_bundle.json --refresh`.
- Make demo content live again: either publish real reels for those topics, or set `CATALOG_INCLUDE_DEMO=true`.
- Adding a new kind of content (a new writer, a new track) needs no index change: write the rows, the fingerprint changes, the index follows.
