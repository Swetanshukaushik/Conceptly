#!/usr/bin/env node
/**
 * Conceptly YouTube Curator Agent (v2)
 *
 * For every unit in a curriculum index (ideally an "absolute" NCERT index built by build-index.mjs, where
 * each section/subsection/point carries a scope), finds English YouTube Shorts that explain EXACTLY that
 * concept, and writes a mapping for every unit, including the ones where no good reel exists (gap map).
 *
 * Pipeline per unit:
 *   1. discover   Gemini + Google Search using the unit's NCERT-derived search queries (+ YouTube Data API
 *                 if YOUTUBE_API_KEY is set), stopping early once enough Shorts are verified
 *   2. verify     oEmbed (exists, public, embeddable) + youtube.com/shorts/<id> (is a Short)
 *   3. pool       adds Shorts already found for sibling units in the same chapter (free extra candidates)
 *   4. prescreen  one cheap text-only call ranks candidates by title/channel against the scope and drops
 *                 obvious off-topic / non-English ones, so only the best few are watched
 *   5. judge      Gemini watches each shortlisted Short and scores precision (vs the NCERT must-cover list),
 *                 accuracy, clarity, level, spoken language
 *   6. select     English + precision >= 8 + accuracy >= 8, up to 3 reels, ordered
 *   7. compose    notes + quiz grounded in the selected reels and the NCERT scope
 *   8. gap map    when nothing qualifies: reason, near misses with scores, notes + quiz from the NCERT scope,
 *                 and a production brief for Conceptly Studio
 *   Container units (lead-ins whose content lives in their subsections) are mapped as covered by children.
 *
 * Optimisations: persistent caches (verify / discovery / judge), chapter-level candidate pool, text prescreen
 * before any video tokens are spent, early stop in discovery, per-unit timeout, resumable writes.
 *
 * Usage:
 *   node scripts/youtube-curator/curate.mjs --curriculum data/youtube/curriculum/ncert-12-physics.json \
 *        --env ../../../conceptly-studio/.env [--chapters 1,2,3] [--only <unit ids>] [--force] [--concurrency 4]
 *   node scripts/youtube-curator/curate.mjs --curriculum ... --refresh     # availability check, no Gemini
 *
 * Env: GEMINI_API_KEY (required), YOUTUBE_API_KEY (optional), CURATOR_MODEL (default gemini-3.5-flash)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BACKEND_ROOT = path.resolve(__dirname, '../..');
const FRONTEND_DATA_DIR = path.resolve(BACKEND_ROOT, '../frontend/src/data/youtube');
const CACHE_DIR = path.join(BACKEND_ROOT, 'data/youtube/cache');
const REPORT_DIR = path.join(BACKEND_ROOT, 'data/youtube/reports');

// ---------- policy ----------
const AGENT_VERSION = 3;
const MAX_REELS = 3;
const MIN_ENGLISH_SHORTS_BEFORE_STOP = 5;
const MAX_QUERIES = 6;
const LANG_PROBE_SEC = 12;
const MAX_TO_JUDGE = 5;
const JUDGE_WINDOW_SEC = 180;
const UNIT_TIMEOUT_MS = 7 * 60 * 1000;
const THRESHOLDS = { precision: 8, accuracy: 8, clarity: 6 };
const IDEAL_REEL_SEC = [25, 90];

// ---------- args / env ----------
function parseArgs(argv) {
  const out = { concurrency: 4, force: false, only: null, chapters: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--curriculum') out.curriculum = argv[++i];
    else if (a === '--env') out.env = argv[++i];
    else if (a === '--only') out.only = new Set(argv[++i].split(',').map((s) => s.trim()));
    else if (a === '--chapters') out.chapters = new Set(argv[++i].split(',').map((s) => Number(s.trim())));
    else if (a === '--force') out.force = true;
    else if (a === '--concurrency') out.concurrency = Number(argv[++i]) || 4;
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--refresh') out.refresh = true;
  }
  if (!out.curriculum) throw new Error('--curriculum <path> is required');
  return out;
}

function loadEnvFile(file) {
  if (!file || !fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!m || process.env[m[1]]) continue;
    process.env[m[1]] = m[2].replace(/\s+#.*$/, '').trim().replace(/^['"]|['"]$/g, '');
  }
}

// ---------- utils ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const clamp = (n, lo = 0, hi = 10) => Math.max(lo, Math.min(hi, Number(n) || 0));

async function fetchRetry(url, init = {}, tries = 4) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(90_000) });
      if (res.status === 429 || res.status >= 500) {
        last = new Error(`HTTP ${res.status}`);
        await sleep(2000 * 2 ** i + Math.random() * 1000);
        continue;
      }
      return res;
    } catch (e) {
      last = e;
      await sleep(1500 * 2 ** i);
    }
  }
  throw last;
}

function extractJson(text) {
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = fenced ? fenced[1] : text;
  const start = raw.search(/[[{]/);
  if (start < 0) return null;
  try {
    return JSON.parse(raw.slice(start));
  } catch {
    const end = Math.max(raw.lastIndexOf(']'), raw.lastIndexOf('}'));
    try {
      return JSON.parse(raw.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

const YT_ID = /(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/g;
const idsFrom = (text) => [...new Set([...String(text).matchAll(YT_ID)].map((m) => m[1]))];

function withTimeout(promise, ms, label) {
  let t;
  return Promise.race([promise, new Promise((_, rej) => (t = setTimeout(() => rej(new Error(`timeout: ${label}`)), ms)))]).finally(() =>
    clearTimeout(t)
  );
}

// ---------- persistent caches ----------
function openCache(name) {
  const file = path.join(CACHE_DIR, `${name}.json`);
  let data = {};
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  let dirty = false;
  return {
    get: (k) => data[k],
    set: (k, v) => {
      data[k] = v;
      dirty = true;
    },
    delete: (k) => {
      delete data[k];
      dirty = true;
    },
    flush: () => {
      if (!dirty) return;
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify(data));
      fs.renameSync(file + '.tmp', file);
      dirty = false;
    },
  };
}
const caches = { verify: null, discovery: null, judge: null, lang: null, channels: null };
const flushCaches = () => Object.values(caches).forEach((c) => c?.flush());

// ---------- gemini ----------
const MODEL = () => process.env.CURATOR_MODEL || 'gemini-3.5-flash';
const usage = {
  calls: 0, videoCalls: 0, langProbes: 0, promptTokens: 0, outputTokens: 0,
  skipped: { channelNonEnglish: 0, probeNonEnglish: 0 },
  cacheHits: { verify: 0, discovery: 0, judge: 0, lang: 0 },
};

async function gemini(parts, { tools, json, lowRes, unitUsage } = {}) {
  const body = { contents: [{ role: 'user', parts }], generationConfig: { temperature: 0.2 } };
  if (tools) body.tools = tools;
  if (json) body.generationConfig.responseMimeType = 'application/json';
  if (lowRes) body.generationConfig.mediaResolution = 'MEDIA_RESOLUTION_LOW';
  const res = await fetchRetry(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL()}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
    body: JSON.stringify(body),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${JSON.stringify(j.error || j).slice(0, 300)}`);
  const pt = j.usageMetadata?.promptTokenCount || 0;
  const ot = (j.usageMetadata?.candidatesTokenCount || 0) + (j.usageMetadata?.thoughtsTokenCount || 0);
  usage.calls++;
  usage.promptTokens += pt;
  usage.outputTokens += ot;
  if (unitUsage) {
    unitUsage.calls++;
    unitUsage.tokens += pt + ot;
  }
  return (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
}

/** JSON call with one retry when the model returns unparseable output. */
async function geminiJson(parts, opts = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const j = extractJson(await gemini(parts, { ...opts, json: true }));
    if (j && typeof j === 'object') return j;
  }
  return null;
}

// ---------- scope ----------
/** Units from an absolute index carry a scope; older topic-level entries get a minimal one. */
function scopeOf(unit) {
  return (
    unit.scope || {
      summary: unit.title,
      mustCover: [unit.title],
      keyTerms: [],
      formulas: [],
      misconceptions: [],
      searchQueries: [unit.title],
    }
  );
}

function unitHeader(unit, ctx) {
  const s = scopeOf(unit);
  return `Concept: ${unit.ncertRef ? `NCERT ${unit.ncertRef} ` : ''}"${unit.title}"
Course: ${ctx.curriculum.board} Class ${ctx.curriculum.classLevel} ${ctx.curriculum.subject}, chapter ${ctx.chapter.number} "${ctx.chapter.title}"
What it teaches: ${s.summary}
Must cover: ${s.mustCover.map((m, i) => `(${i + 1}) ${m}`).join(' ')}${s.formulas.length ? `\nKey formulas: ${s.formulas.join('; ')}` : ''}`;
}

// ---------- 1. discover ----------
async function discoverViaYouTubeApi(query) {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) return [];
  const params = new URLSearchParams({
    part: 'snippet', q: `${query} #shorts`, type: 'video', videoEmbeddable: 'true', videoDuration: 'short',
    safeSearch: 'strict', relevanceLanguage: 'en', maxResults: '10', key,
  });
  const res = await fetchRetry(`https://www.googleapis.com/youtube/v3/search?${params}`);
  if (!res.ok) return [];
  const j = await res.json();
  return (j.items || []).map((it) => it.id?.videoId).filter(Boolean);
}

async function discoverViaGemini(unit, ctx, query, exclude, unitUsage) {
  const cacheKey = `v${AGENT_VERSION}|${query.toLowerCase()}`;
  const hit = caches.discovery.get(cacheKey);
  if (hit) {
    usage.cacheHits.discovery++;
    return hit;
  }
  const prompt = `Find English-language YouTube Shorts (vertical, under 3 minutes) that explain this exact physics concept.
Search query to use: "${query}"

${unitHeader(unit, ctx)}

Rules: ONLY YouTube Shorts (youtube.com/shorts/...). ONLY English narration (no Hindi/Hinglish). Prefer clear explainers, animations or demonstrations from reputable educators. No clickbait, compilations or long lectures.
${exclude.length ? `Already found (do not repeat): ${exclude.slice(0, 40).join(', ')}` : ''}
Return ONLY a JSON array of up to 10 items: [{"url":"https://www.youtube.com/shorts/<id>","title":"...","channel":"..."}]. Every url must be a real YouTube Short you found.`;
  const ids = idsFrom(await gemini([{ text: prompt }], { tools: [{ google_search: {} }], unitUsage }));
  caches.discovery.set(cacheKey, ids);
  return ids;
}

// ---------- 2. verify ----------
async function isYouTubeShort(videoId) {
  try {
    const res = await fetch(`https://www.youtube.com/shorts/${videoId}`, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    return res.status === 200;
  } catch {
    return false;
  }
}

async function verify(videoId, { fresh = false } = {}) {
  const cached = !fresh && caches.verify.get(videoId);
  // Cached for 7 days; failures caused by network errors are not cached.
  if (cached && Date.now() - cached.at < 7 * 864e5) {
    usage.cacheHits.verify++;
    return cached.result;
  }
  let result;
  try {
    const res = await fetchRetry(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}`, {}, 2);
    if (res.status === 200) {
      const j = await res.json();
      const isShort = await isYouTubeShort(videoId);
      result = {
        ok: true, title: j.title, channel: j.author_name, channelUrl: j.author_url,
        thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`, isShort,
        orientation: isShort || Number(j.height) > Number(j.width) ? 'portrait' : 'landscape',
      };
    } else {
      result = { ok: false, reason: res.status === 401 ? 'embedding_disabled' : res.status === 404 ? 'not_found_or_private' : `http_${res.status}` };
    }
    caches.verify.set(videoId, { at: Date.now(), result });
  } catch (e) {
    result = { ok: false, reason: `unreachable: ${String(e.message || e).slice(0, 60)}` };
  }
  return result;
}

// ---------- language gate (cheap, cached per video and per channel) ----------
const isEnglishLang = (spoken, onScreen) => /^english$/i.test(spoken) || (/^none$/i.test(spoken) && /english/i.test(onScreen || ''));

function channelVerdict(channel) {
  const c = channel && caches.channels.get(channel);
  if (!c) return 'unknown';
  if (c.nonEnglish >= 2 && c.english === 0) return 'non_english';
  if (c.english >= 1 && c.nonEnglish === 0) return 'english';
  return 'mixed';
}

function recordChannel(channel, english) {
  if (!channel) return;
  const c = caches.channels.get(channel) || { english: 0, nonEnglish: 0 };
  english ? c.english++ : c.nonEnglish++;
  caches.channels.set(channel, c);
}

/** Listens to the first few seconds only (~1k tokens vs ~5k for a full judgement). */
async function probeLanguage(videoId, meta, unitUsage) {
  const hit = caches.lang.get(videoId);
  if (hit) {
    usage.cacheHits.lang++;
    return hit;
  }
  const text = await gemini(
    [
      { fileData: { fileUri: `https://www.youtube.com/watch?v=${videoId}` }, videoMetadata: { endOffset: `${LANG_PROBE_SEC}s` } },
      { text: 'What language is SPOKEN in this clip, and what language is the on-screen text? Treat Hindi-English mixing as "Hinglish". Return ONLY JSON: {"spokenLanguage":"English|Hindi|Hinglish|None|<other>","onScreenLanguage":"..."}' },
    ],
    { json: true, lowRes: true, unitUsage }
  );
  usage.langProbes++;
  const j = extractJson(text) || {};
  const result = { spoken: String(j.spokenLanguage || 'unknown'), onScreen: String(j.onScreenLanguage || 'unknown') };
  result.english = isEnglishLang(result.spoken, result.onScreen);
  caches.lang.set(videoId, result);
  recordChannel(meta.channel, result.english);
  return result;
}

/** Search queries: NCERT-derived ones first, then key-term and title variants. */
function queriesFor(unit) {
  const s = scopeOf(unit);
  const q = [...(s.searchQueries || []), ...(s.keyTerms || []).slice(0, 2).map((k) => `${k} explained`), `${unit.title} explained`, `${unit.title} animation`];
  return [...new Set(q.map((x) => x.trim()).filter(Boolean))].slice(0, MAX_QUERIES);
}

/**
 * Discovery with early stop: runs the unit's queries until enough ENGLISH Shorts are verified.
 * Non-Shorts, unembeddable videos and non-English channels/clips are rejected before any judging.
 */
async function discover(unit, ctx, unitUsage, { queries = queriesFor(unit), seen = new Set() } = {}) {
  const ids = new Set();
  const shorts = [];
  const rejected = [];
  const take = async () => {
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      const meta = await verify(id);
      if (!meta.ok || !meta.isShort) {
        rejected.push({ videoId: id, reason: meta.ok ? 'not_a_short' : meta.reason });
        continue;
      }
      if (channelVerdict(meta.channel) === 'non_english') {
        usage.skipped.channelNonEnglish++;
        rejected.push({ videoId: id, reason: 'channel_non_english' });
        continue;
      }
      let lang;
      try {
        lang = await probeLanguage(id, meta, unitUsage);
      } catch (e) {
        rejected.push({ videoId: id, reason: `lang_probe_failed: ${String(e.message).slice(0, 60)}` });
        continue;
      }
      if (!lang.english) {
        usage.skipped.probeNonEnglish++;
        rejected.push({ videoId: id, reason: `not_english (${lang.spoken})` });
        continue;
      }
      shorts.push({ videoId: id, meta, lang, source: 'search' });
    }
  };
  if (queries[0]) for (const id of await discoverViaYouTubeApi(queries[0])) ids.add(id);
  await take();
  let used = 0;
  for (const q of queries) {
    if (shorts.length >= MIN_ENGLISH_SHORTS_BEFORE_STOP) break;
    used++;
    for (const id of await discoverViaGemini(unit, ctx, q, [...seen], unitUsage)) ids.add(id);
    await take();
  }
  return { discovered: ids.size, shorts, rejected, queriesUsed: used, remainingQueries: queries.slice(used), seen };
}

// ---------- 3/4. pool + prescreen ----------
const chapterPools = new Map(); // chapterId -> Map(videoId -> {videoId, meta})

async function prescreen(unit, ctx, candidates, unitUsage) {
  if (candidates.length <= MAX_TO_JUDGE) return { keep: candidates, dropped: [] };
  const list = candidates.map((c, i) => ({ i, title: c.meta.title, channel: c.meta.channel }));
  const prompt = `${unitHeader(unit, ctx)}

Candidate YouTube Shorts (title and channel only):
${JSON.stringify(list)}

Rank the candidates most likely to explain EXACTLY this concept in ENGLISH. Drop ones that are clearly about a different concept, clearly not English (Hindi/Hinglish titles, Devanagari), motivational, or clickbait.
Return ONLY JSON: {"ranked":[indices best first, at most ${MAX_TO_JUDGE}],"dropped":[{"i":0,"why":"..."}]}`;
  const j = await geminiJson([{ text: prompt }], { unitUsage });
  const ranked = (j?.ranked || []).map(Number).filter((i) => candidates[i]);
  const keep = [...new Set(ranked)].slice(0, MAX_TO_JUDGE).map((i) => candidates[i]);
  for (const c of candidates) if (keep.length < MAX_TO_JUDGE && !keep.includes(c)) keep.push(c);
  const dropped = (j?.dropped || []).filter((d) => candidates[d.i]).map((d) => ({ videoId: candidates[d.i].videoId, reason: `prescreen: ${String(d.why).slice(0, 80)}` }));
  return { keep, dropped };
}

// ---------- 5. judge ----------
async function judge(videoId, meta, unit, ctx, unitUsage) {
  const cacheKey = `v${AGENT_VERSION}|${videoId}|${ctx.curriculum.id}|${unit.id}`;
  const hit = caches.judge.get(cacheKey);
  if (hit) {
    usage.cacheHits.judge++;
    return hit;
  }
  const s = scopeOf(unit);
  const prompt = `Watch this YouTube Short and judge it as a reel for exactly this concept:
${unitHeader(unit, ctx)}
Short: "${meta.title}" by ${meta.channel}

Score strictly 0-10:
- precision: how exactly it teaches THIS concept and the must-cover items (a neighbouring or more general concept scores <= 5)
- accuracy: physics correctness (any wrong statement caps at 4)
- clarity: clear and well paced for a student
- levelFit: right depth for Class 12 / JEE-NEET
Also:
- coveredItems: the must-cover item numbers (1..${s.mustCover.length}) the reel actually covers
- spokenLanguage: language of the narration: "English" | "Hindi" | "Hinglish" | "None" (music/text only) | other
- onScreenLanguage: language of on-screen text
- isEducational: false for ads, memes, motivation, channel promos
- approxDurationSec: total length
- role: "intuition" | "definition" | "derivation" | "demonstration" | "application" | "problem-solving"
- keyPoints: 3-6 specific statements/formulas/examples the reel actually makes
- issues: errors or problems (empty if none)

Return ONLY JSON: {"precision":0,"accuracy":0,"clarity":0,"levelFit":0,"coveredItems":[],"spokenLanguage":"","onScreenLanguage":"","isEducational":true,"approxDurationSec":0,"role":"","keyPoints":[],"issues":[]}`;
  const j = await geminiJson(
    [{ fileData: { fileUri: `https://www.youtube.com/watch?v=${videoId}` }, videoMetadata: { endOffset: `${JUDGE_WINDOW_SEC}s` } }, { text: prompt }],
    { lowRes: true, unitUsage }
  );
  usage.videoCalls++;
  if (!j) throw new Error('judge returned no JSON');
  const scores = { precision: clamp(j.precision), accuracy: clamp(j.accuracy), clarity: clamp(j.clarity), levelFit: clamp(j.levelFit) };
  scores.overall = Math.round((scores.precision * 0.45 + scores.accuracy * 0.3 + scores.clarity * 0.15 + scores.levelFit * 0.1) * 10) / 10;
  const spoken = String(j.spokenLanguage || 'unknown');
  const onScreen = String(j.onScreenLanguage || 'unknown');
  const result = {
    scores,
    coveredItems: (j.coveredItems || []).map(Number).filter((n) => n >= 1 && n <= s.mustCover.length),
    spokenLanguage: spoken,
    onScreenLanguage: onScreen,
    isEnglish: isEnglishLang(spoken, onScreen),
    isEducational: j.isEducational !== false,
    approxDurationSec: Math.max(0, Math.round(Number(j.approxDurationSec) || 0)) || null,
    role: String(j.role || 'intuition'),
    keyPoints: (j.keyPoints || []).map(String).slice(0, 6),
    issues: (j.issues || []).map(String).slice(0, 5),
  };
  caches.judge.set(cacheKey, result);
  return result;
}

// ---------- 6. select ----------
function rejectionReason(c) {
  const j = c.judgement;
  if (!j.isEducational) return 'not_educational';
  if (!j.isEnglish) return `not_english (${j.spokenLanguage})`;
  if (j.scores.precision < THRESHOLDS.precision) return `not_precise (${j.scores.precision})`;
  if (j.scores.accuracy < THRESHOLDS.accuracy) return `inaccurate (${j.scores.accuracy})`;
  if (j.scores.clarity < THRESHOLDS.clarity) return `unclear (${j.scores.clarity})`;
  return null;
}

function select(judged) {
  const eligible = judged
    .filter((c) => !rejectionReason(c))
    .map((c) => {
      const d = c.judgement.approxDurationSec;
      const ideal = d && d >= IDEAL_REEL_SEC[0] && d <= IDEAL_REEL_SEC[1];
      return { ...c, rank: c.judgement.scores.overall + (ideal ? 0.3 : 0) + c.judgement.coveredItems.length * 0.05 };
    })
    .sort((a, b) => b.rank - a.rank);
  const picked = [];
  const roles = new Set();
  for (const c of eligible) if (picked.length < MAX_REELS && !roles.has(c.judgement.role)) { picked.push(c); roles.add(c.judgement.role); }
  for (const c of eligible) if (picked.length < MAX_REELS && !picked.includes(c)) picked.push(c);
  return picked;
}

// ---------- 7. compose ----------
function validQuiz(list, refToId = {}) {
  return (Array.isArray(list) ? list : [])
    .filter((q) => Array.isArray(q.options) && q.options.map((o) => o.id).join('') === 'abcd' && ['a', 'b', 'c', 'd'].includes(q.correctOptionId))
    .slice(0, 5)
    .map((q, i) => ({
      id: `q${i + 1}`,
      text: String(q.text),
      options: q.options.map((o) => ({ id: o.id, text: String(o.text) })),
      correctOptionId: q.correctOptionId,
      explanation: String(q.explanation || ''),
      basedOnVideoId: refToId[q.basedOn] || null,
    }));
}

async function compose(unit, ctx, picked, unitUsage) {
  const videos = picked.map((c, i) => ({ ref: `V${i + 1}`, videoId: c.videoId, title: c.meta.title, role: c.judgement.role, keyPoints: c.judgement.keyPoints }));
  const prompt = `You are writing the study companion for ${videos.length ? 'a sequence of reels' : 'a concept that has no reel yet'} on:
${unitHeader(unit, ctx)}
${videos.length ? `\nThe reels and what each actually says:\n${JSON.stringify(videos, null, 2)}\n` : ''}
Tasks:
${videos.length ? '1. order: best viewing order of the reel refs (intuition/definition first, then derivation, then applications/problems).\n' : ''}2. keyTakeaway: one sentence, the single idea to remember.
3. summaryNotes: 4-6 crisp revision bullets covering the must-cover items${videos.length ? ', grounded in what the reels say' : ''}.
4. formulas: key formulas in plain text (empty if none).
5. commonMistakes: 2-3 mistakes students make on this exact concept.
6. quiz: exactly 4 multiple-choice questions on this exact concept. Option ids exactly "a","b","c","d"; one correct; plausible distractors; 1-2 sentence explanation${videos.length ? '; "basedOn" = the reel ref it mainly tests' : ''}.

Return ONLY JSON: {${videos.length ? '"order":["V1"],' : ''}"keyTakeaway":"","summaryNotes":[],"formulas":[],"commonMistakes":[],"quiz":[{"text":"","options":[{"id":"a","text":""},{"id":"b","text":""},{"id":"c","text":""},{"id":"d","text":""}],"correctOptionId":"a","explanation":""${videos.length ? ',"basedOn":"V1"' : ''}}]}`;
  const j = await geminiJson([{ text: prompt }], { unitUsage });
  if (!j) throw new Error('compose returned no JSON');
  const refToId = Object.fromEntries(videos.map((v) => [v.ref, v.videoId]));
  const order = (Array.isArray(j.order) ? j.order : []).map((r) => refToId[r]).filter(Boolean);
  for (const v of videos) if (!order.includes(v.videoId)) order.push(v.videoId);
  return {
    order,
    notes: {
      keyTakeaway: String(j.keyTakeaway || ''),
      summaryNotes: (j.summaryNotes || []).map(String).slice(0, 6),
      formulas: (j.formulas || []).map(String).slice(0, 6),
      commonMistakes: (j.commonMistakes || []).map(String).slice(0, 3),
    },
    quiz: validQuiz(j.quiz, refToId),
  };
}

// ---------- per unit ----------
function baseEntry(unit, ctx) {
  return {
    id: `${ctx.curriculum.id}:${unit.id}`,
    slug: unit.id,
    title: unit.title,
    chapterId: ctx.chapter.id,
    ...(unit.ncertRef ? { ncertRef: unit.ncertRef, kind: unit.kind, parentRef: unit.parentRef } : {}),
    ...(unit.scope ? { scopeSummary: unit.scope.summary } : {}),
    agentVersion: AGENT_VERSION,
    curatedAt: new Date().toISOString(),
    reviewStatus: 'auto',
  };
}

function gapReason(stats, judged) {
  if (!stats.discovered) return 'no_shorts_found';
  if (!stats.verifiedShorts) {
    const nonEnglish = stats.rejected.filter((r) => /not_english|channel_non_english/.test(r.reason)).length;
    return nonEnglish ? 'no_english_shorts' : 'no_embeddable_shorts';
  }
  if (!judged.length) return 'judge_failed';
  const reasons = judged.map((c) => rejectionReason(c) || '');
  if (reasons.every((r) => r.startsWith('not_english'))) return 'no_english_shorts';
  if (reasons.some((r) => r.startsWith('not_precise'))) return 'no_precise_shorts';
  if (reasons.some((r) => r.startsWith('inaccurate'))) return 'no_accurate_shorts';
  return 'no_qualifying_shorts';
}

async function curateUnit(unit, ctx) {
  const t0 = Date.now();
  const unitUsage = { calls: 0, tokens: 0 };
  const base = baseEntry(unit, ctx);
  const s = scopeOf(unit);

  if (s.containerOnly) {
    const children = ctx.chapter.topics.filter((t) => t.parentRef === unit.ncertRef).map((t) => `${ctx.curriculum.id}:${t.id}`);
    return { ...base, status: 'container', coveredBy: children, reels: [], notes: null, quiz: [], stats: { ms: Date.now() - t0, ...unitUsage } };
  }

  const found = await discover(unit, ctx, unitUsage);
  const pool = chapterPools.get(ctx.chapter.id) || new Map();
  chapterPools.set(ctx.chapter.id, pool);
  for (const c of found.shorts) pool.set(c.videoId, c);
  const candidates = [...found.shorts];
  for (const c of pool.values()) if (!candidates.some((x) => x.videoId === c.videoId)) candidates.push({ ...c, source: 'chapter_pool' });

  const rejected = [...found.rejected];
  const judged = [];
  const judgeAll = async (list) => {
    for (const c of list) {
      if (judged.some((x) => x.videoId === c.videoId)) continue;
      try {
        judged.push({ ...c, judgement: await judge(c.videoId, c.meta, unit, ctx, unitUsage) });
      } catch (e) {
        rejected.push({ videoId: c.videoId, reason: `judge_failed: ${String(e.message).slice(0, 100)}` });
      }
    }
  };
  const first = await prescreen(unit, ctx, candidates, unitUsage);
  rejected.push(...first.dropped);
  await judgeAll(first.keep);
  let picked = select(judged);

  // Adaptive second round: nothing qualified, so search the unused queries for new candidates.
  let secondRound = null;
  if (!picked.length && found.remainingQueries.length) {
    const more = await discover(unit, ctx, unitUsage, { queries: found.remainingQueries, seen: found.seen });
    rejected.push(...more.rejected);
    for (const c of more.shorts) pool.set(c.videoId, c);
    const fresh = more.shorts.filter((c) => !candidates.some((x) => x.videoId === c.videoId));
    const second = await prescreen(unit, ctx, fresh, unitUsage);
    rejected.push(...second.dropped);
    await judgeAll(second.keep);
    picked = select(judged);
    secondRound = { discovered: more.discovered, verifiedShorts: more.shorts.length, queriesUsed: more.queriesUsed };
  }

  for (const c of judged) {
    const r = rejectionReason(c);
    if (r) rejected.push({ videoId: c.videoId, reason: r });
  }
  const stats = {
    discovered: found.discovered + (secondRound?.discovered || 0),
    verifiedShorts: found.shorts.length + (secondRound?.verifiedShorts || 0),
    queriesUsed: found.queriesUsed + (secondRound?.queriesUsed || 0),
    secondRound: Boolean(secondRound),
    poolCandidates: candidates.length - found.shorts.length,
    judged: judged.length,
    rejected,
  };

  if (!picked.length) {
    const composed = await compose(unit, ctx, [], unitUsage);
    const nearMisses = judged
      .sort((a, b) => b.judgement.scores.overall - a.judgement.scores.overall)
      .slice(0, 3)
      .map((c) => ({
        videoId: c.videoId, title: c.meta.title, channel: c.meta.channel, spokenLanguage: c.judgement.spokenLanguage,
        scores: c.judgement.scores, whyRejected: rejectionReason(c),
      }));
    return {
      ...base,
      status: 'gap',
      gap: {
        reason: gapReason(stats, judged),
        nearMisses,
        studioBrief: {
          title: unit.title,
          ncertRef: unit.ncertRef ?? null,
          objective: s.summary,
          mustCover: s.mustCover,
          keyTerms: s.keyTerms,
          formulas: s.formulas,
          misconceptionsToAddress: s.misconceptions,
          format: 'English, vertical 9:16, 35-55 s, 4-act (hook, intuition, application, takeaway)',
        },
      },
      reels: [],
      notes: composed.notes,
      notesSource: 'ncert-scope',
      quiz: composed.quiz,
      stats: { ...stats, ms: Date.now() - t0, ...unitUsage },
    };
  }

  const composed = await compose(unit, ctx, picked, unitUsage);
  const byId = Object.fromEntries(picked.map((c) => [c.videoId, c]));
  const reels = composed.order.map((videoId, i) => {
    const c = byId[videoId];
    return {
      videoId, order: i + 1, title: c.meta.title, channel: c.meta.channel, channelUrl: c.meta.channelUrl,
      thumbnailUrl: c.meta.thumbnailUrl, isShort: true, orientation: 'portrait', watchUrl: `https://www.youtube.com/shorts/${videoId}`,
      startSec: 0, endSec: null, approxDurationSec: c.judgement.approxDurationSec, language: c.judgement.spokenLanguage,
      role: c.judgement.role, scores: c.judgement.scores, coveredItems: c.judgement.coveredItems, source: c.source,
      keyPoints: c.judgement.keyPoints, issues: c.judgement.issues,
    };
  });
  return { ...base, status: 'curated', reels, notes: composed.notes, notesSource: 'reels+ncert-scope', quiz: composed.quiz, stats: { ...stats, ms: Date.now() - t0, ...unitUsage } };
}

// ---------- catalog io ----------
function loadCatalog(outPath, curriculum) {
  const existing = fs.existsSync(outPath) ? JSON.parse(fs.readFileSync(outPath, 'utf8')) : null;
  const prev = new Map();
  for (const ch of existing?.chapters || []) for (const t of ch.topics || []) prev.set(t.slug, t);
  return {
    id: curriculum.id,
    version: 2,
    title: `${curriculum.board} Class ${curriculum.classLevel} ${curriculum.subject}`,
    board: curriculum.board,
    classLevel: curriculum.classLevel,
    subject: curriculum.subject,
    examTypes: curriculum.examTypes,
    provider: 'youtube',
    policy: { reelsOnly: true, language: 'English', thresholds: THRESHOLDS, maxReelsPerConcept: MAX_REELS },
    index: curriculum.index ?? null,
    generatedAt: existing?.generatedAt || null,
    curator: { model: MODEL(), agentVersion: AGENT_VERSION, discovery: process.env.YOUTUBE_API_KEY ? 'youtube-data-api+gemini-search' : 'gemini-search', verifier: 'youtube-oembed+shorts' },
    chapters: curriculum.chapters.map((ch) => ({
      id: ch.id, number: ch.number, title: ch.title, indexLevel: ch.indexLevel || 'topic',
      topics: ch.topics.map(
        (t) =>
          prev.get(t.id) || {
            id: `${curriculum.id}:${t.id}`, slug: t.id, title: t.title, chapterId: ch.id,
            ...(t.ncertRef ? { ncertRef: t.ncertRef, kind: t.kind, parentRef: t.parentRef } : {}),
            status: 'pending', reels: [], notes: null, quiz: [],
          }
      ),
    })),
  };
}

function summarise(catalog) {
  const topics = catalog.chapters.flatMap((c) => c.topics);
  const count = (s) => topics.filter((t) => t.status === s).length;
  return {
    topics: topics.length, curated: count('curated'), gaps: count('gap'), containers: count('container'),
    pending: count('pending'), errors: count('error'), reels: topics.reduce((n, t) => n + (t.reels?.length || 0), 0),
  };
}

function writeCatalog(outPath, catalog) {
  catalog.generatedAt = new Date().toISOString();
  catalog.summary = summarise(catalog);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath + '.tmp', JSON.stringify(catalog, null, 2) + '\n');
  fs.renameSync(outPath + '.tmp', outPath);
  // The app bundles a slim copy: learner-facing fields only.
  const slim = {
    ...catalog,
    chapters: catalog.chapters.map((ch) => ({
      ...ch,
      topics: ch.topics.map(({ stats, error, gap, ...t }) => ({
        ...t,
        ...(gap ? { gap: { reason: gap.reason } } : {}),
        reels: (t.reels || []).map(({ issues, coveredItems, source, ...r }) => r),
      })),
    })),
  };
  fs.mkdirSync(FRONTEND_DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(FRONTEND_DATA_DIR, `${catalog.id}.json`), JSON.stringify(slim) + '\n');
  flushCaches();
}

/** Human-readable coverage / gap map, one row per unit. */
function writeReport(catalog, chapters) {
  const lines = [`# Reel coverage map: ${catalog.title}`, '', `Generated ${catalog.generatedAt} by curator v${AGENT_VERSION} (${catalog.curator.model}). Policy: English YouTube Shorts only, precision >= ${THRESHOLDS.precision}, accuracy >= ${THRESHOLDS.accuracy}.`, ''];
  for (const ch of catalog.chapters.filter((c) => !chapters || chapters.has(c.number))) {
    const t = ch.topics;
    lines.push(`## Chapter ${ch.number}: ${ch.title}`, '', `${t.filter((x) => x.status === 'curated').length} curated, ${t.filter((x) => x.status === 'gap').length} gaps, ${t.filter((x) => x.status === 'container').length} covered by subtopics, of ${t.length} index entries.`, '');
    lines.push('| NCERT | Concept | Status | Reels / reason |', '|---|---|---|---|');
    for (const x of t) {
      const detail =
        x.status === 'curated'
          ? x.reels.map((r) => `[${r.videoId}](${r.watchUrl}) ${r.channel} (P${r.scores?.precision}/A${r.scores?.accuracy})`).join('<br>')
          : x.status === 'gap'
          ? `**${x.gap?.reason}**${x.gap?.nearMisses?.length ? `; closest: ${x.gap.nearMisses.map((n) => `${n.videoId} (${n.whyRejected})`).join(', ')}` : ''}`
          : x.status === 'container'
          ? `covered by ${x.coveredBy?.length || 0} subtopics`
          : x.error || x.status;
      lines.push(`| ${x.ncertRef || ''} | ${x.title.replace(/\|/g, '/')} | ${x.status} | ${detail} |`);
    }
    lines.push('');
  }
  fs.mkdirSync(REPORT_DIR, { recursive: true });
  const file = path.join(REPORT_DIR, `${catalog.id}-coverage.md`);
  fs.writeFileSync(file, lines.join('\n') + '\n');
  return file;
}

// ---------- refresh ----------
async function refreshCatalog(outPath, catalog) {
  let checked = 0;
  let dropped = 0;
  for (const chapter of catalog.chapters) {
    for (const topic of chapter.topics) {
      if (topic.status !== 'curated') continue;
      const kept = [];
      for (const reel of topic.reels) {
        const meta = await verify(reel.videoId, { fresh: true });
        checked++;
        if (!meta.ok || !meta.isShort) {
          dropped++;
          log(`  dropped ${reel.videoId} from ${topic.slug}: ${meta.ok ? 'not_a_short' : meta.reason}`);
          continue;
        }
        kept.push({ ...reel, title: meta.title, channel: meta.channel, verifiedAt: new Date().toISOString() });
      }
      topic.reels = kept.map((r, i) => ({ ...r, order: i + 1 }));
      if (!kept.length) {
        topic.status = 'pending';
        topic.error = 'all reels became unavailable; re-curate';
      }
    }
  }
  writeCatalog(outPath, catalog);
  log(`refresh: checked ${checked} reels, dropped ${dropped}`);
}

// ---------- main ----------
async function main() {
  const args = parseArgs(process.argv.slice(2));
  loadEnvFile(args.env);
  loadEnvFile(path.join(BACKEND_ROOT, '.env'));
  caches.verify = openCache('verify');
  caches.discovery = openCache('discovery');
  caches.judge = openCache('judge');
  caches.lang = openCache('lang');
  caches.channels = openCache('channels');

  const curriculum = JSON.parse(fs.readFileSync(path.resolve(args.curriculum), 'utf8'));
  const outPath = path.resolve(args.out || path.join(BACKEND_ROOT, 'data/youtube/catalogs', `${curriculum.id}.json`));
  const catalog = loadCatalog(outPath, curriculum);
  if (args.refresh) return refreshCatalog(outPath, catalog);
  if (!process.env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is not set (pass --env <file> or export it)');

  const queue = [];
  for (const chapter of catalog.chapters) {
    if (args.chapters && !args.chapters.has(chapter.number)) continue;
    const srcChapter = curriculum.chapters.find((c) => c.id === chapter.id);
    chapter.topics.forEach((t, idx) => {
      if (args.only && !args.only.has(t.slug)) return;
      const done = ['curated', 'gap', 'container'].includes(t.status) && (t.agentVersion || 1) >= AGENT_VERSION;
      if (!args.force && done) return;
      queue.push({ chapter, srcChapter, idx, unit: srcChapter.topics.find((x) => x.id === t.slug) });
    });
  }
  log(`curating ${queue.length} unit(s) from ${curriculum.id} with ${MODEL()} (agent v${AGENT_VERSION}, concurrency ${args.concurrency})`);

  let done = 0;
  const worker = async () => {
    while (queue.length) {
      const job = queue.shift();
      const ctx = { curriculum, chapter: job.srcChapter };
      let result;
      try {
        result = await withTimeout(curateUnit(job.unit, ctx), UNIT_TIMEOUT_MS, job.unit.id);
      } catch (e) {
        result = { ...baseEntry(job.unit, ctx), status: 'error', error: String(e.message || e).slice(0, 300), reels: [], notes: null, quiz: [] };
      }
      job.chapter.topics[job.idx] = result;
      writeCatalog(outPath, catalog);
      done++;
      const tag = result.status === 'gap' ? `gap:${result.gap.reason}` : result.status;
      log(`[${done}] ${(job.unit.ncertRef || '').padEnd(7)} ${tag.padEnd(24)} ${job.unit.id.slice(0, 48).padEnd(48)} ${(result.reels || []).map((r) => `${r.videoId}(P${r.scores.precision})`).join(' ')} ${result.error || ''} [${result.stats?.calls ?? '-'} calls]`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, args.concurrency) }, worker));
  writeCatalog(outPath, catalog);
  const report = writeReport(catalog, args.chapters);
  log('summary', JSON.stringify(catalog.summary));
  log('gemini', JSON.stringify(usage));
  log('catalog', path.relative(process.cwd(), outPath), '| report', path.relative(process.cwd(), report));
}

main().catch((e) => {
  console.error(e);
  flushCaches();
  process.exit(1);
});
