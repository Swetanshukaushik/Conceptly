import { createHash } from 'crypto';
import { EXAM_TRACKS } from './tracks';
import {
  BuildOptions,
  CATALOG_SCHEMA_VERSION,
  CatalogChapter,
  CatalogCourse,
  CatalogIndex,
  CatalogTopic,
  CatalogTrack,
  CatalogYoutubeCourse,
  SubjectRow,
} from './catalog.types';

export const DEFAULT_PLACEHOLDER_HOSTS = [
  'commondatastorage.googleapis.com', // the Google sample videos used by the original demo seed (now answer 403)
  'test-videos.co.uk',
  'sample-videos.com',
  'example.com',
  'dry-run.invalid', // the studio seeder's dry-run URLs
];

/** A reel is playable when its video is a real http(s) URL and not a known placeholder host. */
export function isPlayableVideo(url: string | null | undefined, placeholderHosts: string[]): boolean {
  if (!url) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  return !placeholderHosts.some((p) => host === p || host.endsWith(`.${p}`));
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/**
 * Pure function: database rows in, catalog index out. A topic is kept when it has at least one playable reel
 * (or any reel when `includeDemo`); a chapter when it keeps a topic; a course when it keeps a chapter; a track when it keeps a course.
 */
export function buildCatalog(rows: SubjectRow[], youtube: CatalogYoutubeCourse[], opts: BuildOptions, now = new Date()): CatalogIndex {
  const hidden = { placeholderReels: 0, topicsWithoutPlayableReels: 0, chaptersWithoutPlayableTopics: 0, coursesWithoutPlayableChapters: 0 };
  const trackOrder = new Map(EXAM_TRACKS.map((t, i) => [t.id as string, i]));

  const courses: CatalogCourse[] = [];
  for (const subject of rows) {
    const chapters: CatalogChapter[] = [];
    for (const chapter of [...subject.chapters].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))) {
      const topics: CatalogTopic[] = [];
      for (const topic of [...chapter.topics].sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))) {
        const playable = topic.reels.filter((r) => isPlayableVideo(r.videoUrl, opts.placeholderHosts));
        hidden.placeholderReels += topic.reels.length - playable.length;
        const shown = opts.includeDemo ? topic.reels : playable;
        if (shown.length === 0) {
          hidden.topicsWithoutPlayableReels++;
          continue;
        }
        const reels = [...shown].sort((a, b) => a.id.localeCompare(b.id)).map((r) => ({ id: r.id, durationSec: r.durationSec }));
        topics.push({
          id: topic.id,
          title: topic.title,
          difficulty: topic.difficulty || 'medium',
          reelCount: reels.length,
          quizCount: topic._count.quizzes,
          durationSec: sum(reels.map((r) => r.durationSec)),
          reels,
        });
      }
      if (topics.length === 0) {
        hidden.chaptersWithoutPlayableTopics++;
        continue;
      }
      chapters.push({
        id: chapter.id,
        title: { en: chapter.titleEn, hi: chapter.titleHi },
        order: chapter.order,
        topicCount: topics.length,
        reelCount: sum(topics.map((t) => t.reelCount)),
        topics,
      });
    }
    if (chapters.length === 0) {
      hidden.coursesWithoutPlayableChapters++;
      continue;
    }
    const all = chapters.flatMap((c) => c.topics);
    courses.push({
      id: subject.id,
      source: 'core',
      name: subject.name,
      label: { en: subject.labelEn || subject.name, hi: subject.labelHi || subject.name },
      examType: subject.examType,
      ...(subject.classLevel != null ? { classLevel: subject.classLevel } : {}),
      iconName: subject.iconName ?? (subject.examType === 'SCHOOL' ? 'book-outline' : 'school-outline'),
      chapterCount: chapters.length,
      topicCount: all.length,
      reelCount: sum(all.map((t) => t.reelCount)),
      quizCount: sum(all.map((t) => t.quizCount)),
      durationSec: sum(all.map((t) => t.durationSec)),
      chapters,
    });
  }

  courses.sort((a, b) => (a.classLevel ?? 0) - (b.classLevel ?? 0) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  const tracks: CatalogTrack[] = [];
  for (const meta of [...EXAM_TRACKS].sort((a, b) => (trackOrder.get(a.id) ?? 99) - (trackOrder.get(b.id) ?? 99))) {
    const mine = courses.filter((c) => c.examType === meta.id);
    if (mine.length === 0) continue;
    const levels = [...new Set(mine.map((c) => c.classLevel).filter((l): l is number => typeof l === 'number'))].sort((a, b) => a - b);
    tracks.push({
      id: meta.id,
      label: meta.label,
      description: meta.description,
      icon: meta.icon,
      popularTopics: meta.popularTopics,
      ...(meta.id === 'SCHOOL' ? { classLevels: levels } : {}),
      courseCount: mine.length,
      courses: mine,
    });
  }

  const everyTopic = courses.flatMap((c) => c.chapters.flatMap((ch) => ch.topics));
  const body = {
    schemaVersion: CATALOG_SCHEMA_VERSION,
    stats: {
      tracks: tracks.length,
      courses: courses.length,
      chapters: sum(courses.map((c) => c.chapterCount)),
      topics: everyTopic.length,
      reels: sum(everyTopic.map((t) => t.reelCount)),
      quizQuestions: sum(everyTopic.map((t) => t.quizCount)),
      durationSec: sum(everyTopic.map((t) => t.durationSec)),
    },
    tracks,
    youtube,
    hidden,
  };
  const version = createHash('sha1').update(JSON.stringify(body)).digest('hex').slice(0, 12);
  return { schemaVersion: body.schemaVersion, version, generatedAt: now.toISOString(), stats: body.stats, tracks, youtube, hidden };
}
