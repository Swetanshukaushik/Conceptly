/**
 * Client for the backend's catalog index (see CATALOG_INDEX.md at the repo root): one versioned document that lists every track >
 * course (subject) > chapter > topic that has a playable reel. In live mode the app derives all "what is available" lists from it
 * instead of walking the curriculum endpoints and guessing which rows are empty.
 */
import { apiGet } from './client';
import { offlineCache } from './offlineCache';

export interface CatalogTopic {
  id: string;
  title: string;
  difficulty: string;
  reelCount: number;
  quizCount: number;
  durationSec: number;
  reels: Array<{ id: string; durationSec: number }>;
}

export interface CatalogChapter {
  id: string;
  title: { en: string; hi: string };
  order: number;
  topicCount: number;
  reelCount: number;
  topics: CatalogTopic[];
}

export interface CatalogCourse {
  id: string;
  source: 'core';
  name: string;
  label: { en: string; hi: string };
  examType: string;
  classLevel?: number;
  iconName: string;
  chapterCount: number;
  topicCount: number;
  reelCount: number;
  quizCount: number;
  durationSec: number;
  chapters: CatalogChapter[];
}

export interface CatalogTrack {
  id: string;
  label: string;
  description: string;
  icon: string;
  popularTopics: string[];
  classLevels?: number[];
  courseCount: number;
  courses: CatalogCourse[];
}

export interface CatalogIndex {
  schemaVersion: number;
  version: string;
  generatedAt: string;
  stats: { tracks: number; courses: number; chapters: number; topics: number; reels: number; quizQuestions: number; durationSec: number };
  tracks: CatalogTrack[];
  hidden: Record<string, number>;
}

const MEMORY_TTL_MS = 30_000; // the backend re-checks its own data every ~15 s, so asking more often gains nothing
const CACHE_KEY = 'catalog:index';
const OFFLINE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

let memo: { at: number; promise: Promise<CatalogIndex | null> } | null = null;

export function resetCatalogCache(): void {
  memo = null;
}

async function load(): Promise<CatalogIndex | null> {
  try {
    const index = await apiGet<CatalogIndex>('/v1/catalog');
    if (!index || !Array.isArray(index.tracks)) return null;
    offlineCache.set(CACHE_KEY, index);
    return index;
  } catch (e) {
    const message = String((e as Error)?.message ?? e);
    // A backend that predates the catalog answers 404: tell callers so they can use the older endpoints instead.
    if (message.includes('API error: 404')) return null;
    const cached = await offlineCache.get<CatalogIndex>(CACHE_KEY, OFFLINE_MAX_AGE_MS);
    if (cached) return cached;
    throw e;
  }
}

/** The live catalog index, or null when the backend does not have one yet. Concurrent callers share one request. */
export function getCatalog(): Promise<CatalogIndex | null> {
  if (memo && Date.now() - memo.at < MEMORY_TTL_MS) return memo.promise;
  const promise = load();
  memo = { at: Date.now(), promise };
  promise.catch(() => {
    if (memo?.promise === promise) memo = null; // never remember a failure
  });
  return promise;
}

/** The backend's own aliasing of exam-type ids (e.g. TECH_INTERVIEW -> TECH). */
export function normalizeTrackId(examType: string): string {
  let id = examType.toUpperCase();
  if (id.includes('TECH')) id = 'TECH';
  if (id.includes('PM')) id = 'PM';
  if (id.includes('FIN')) id = 'FINANCE';
  if (id.includes('JEE')) id = 'IIT_JEE';
  return id;
}

export function catalogTopicIds(catalog: CatalogIndex): Set<string> {
  const ids = new Set<string>();
  for (const track of catalog.tracks)
    for (const course of track.courses)
      for (const chapter of course.chapters) for (const topic of chapter.topics) ids.add(topic.id);
  return ids;
}

/**
 * A saved selection (exam type + class) can point at something that is not live (e.g. Class 10 after only Class 6 was published).
 * Snap it to what the catalog really has: keep it when available, otherwise use the first live track / class.
 */
export function resolveLiveSelection(
  catalog: CatalogIndex,
  examType?: string | null,
  classLevel?: number | null
): { examType: string | undefined; classLevel: number | undefined } {
  const track = catalog.tracks.find((t) => t.id === normalizeTrackId(examType ?? '')) ?? catalog.tracks[0];
  if (!track) return { examType: undefined, classLevel: undefined };
  if (track.id !== 'SCHOOL') return { examType: track.id, classLevel: undefined };
  const levels = track.classLevels ?? [];
  const level = classLevel != null && levels.includes(classLevel) ? classLevel : levels[0];
  return { examType: track.id, classLevel: level };
}
