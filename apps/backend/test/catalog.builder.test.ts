import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { buildCatalog, isPlayableVideo, DEFAULT_PLACEHOLDER_HOSTS } from '../src/modules/catalog/catalog.builder';
import type { SubjectRow } from '../src/modules/catalog/catalog.types';

const H = DEFAULT_PLACEHOLDER_HOSTS;
const REAL = 'https://cdn.example.org/reels/a.mp4';
const DEMO = 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4';

const topic = (id: string, url: string, quizzes = 2, dur = 30) => ({
  id, title: id, difficulty: 'easy', reels: [{ id: `reel-${id}`, videoUrl: url, durationSec: dur }], _count: { quizzes },
});
const subject = (over: Partial<SubjectRow> & Pick<SubjectRow, 'id' | 'chapters'>): SubjectRow => ({
  name: over.id, labelEn: over.id, labelHi: over.id, examType: 'SCHOOL', classLevel: 6, iconName: null, ...over,
});
const ch = (id: string, order: number, topics: any[]) => ({ id, titleEn: id, titleHi: id, order, topics });

test('isPlayableVideo rejects placeholders, junk and non-http', () => {
  assert.equal(isPlayableVideo(REAL, H), true);
  assert.equal(isPlayableVideo(DEMO, H), false);
  assert.equal(isPlayableVideo('https://dry-run.invalid/x.mp4', H), false);
  assert.equal(isPlayableVideo('/media/local.mp4', H), false);
  assert.equal(isPlayableVideo('', H), false);
  assert.equal(isPlayableVideo('ftp://x/y.mp4', H), false);
  assert.equal(isPlayableVideo('https://a.sample-videos.com/y.mp4', H), false); // subdomain of a placeholder host
});

test('keeps only nodes with a playable reel and counts what it hid', () => {
  const rows = [
    subject({ id: 'science-6', chapters: [ch('c1', 1, [topic('t1', REAL), topic('t2', DEMO)]), ch('c2', 2, [topic('t3', DEMO)])] }),
    subject({ id: 'demo-only', examType: 'TECH', classLevel: null, chapters: [ch('c3', 1, [topic('t4', DEMO)])] }),
    subject({ id: 'empty', chapters: [] }),
  ];
  const idx = buildCatalog(rows, [], { includeDemo: false, placeholderHosts: H });
  assert.deepEqual(idx.tracks.map((t) => t.id), ['SCHOOL']);
  assert.deepEqual(idx.tracks[0].classLevels, [6]);
  const course = idx.tracks[0].courses[0];
  assert.equal(course.id, 'science-6');
  assert.deepEqual(course.chapters.map((c) => c.id), ['c1']);
  assert.deepEqual(course.chapters[0].topics.map((t) => t.id), ['t1']);
  assert.equal(idx.stats.topics, 1);
  assert.equal(idx.stats.reels, 1);
  assert.equal(idx.stats.quizQuestions, 2);
  assert.equal(idx.stats.durationSec, 30);
  assert.deepEqual(idx.hidden, { placeholderReels: 3, topicsWithoutPlayableReels: 3, chaptersWithoutPlayableTopics: 2, coursesWithoutPlayableChapters: 2 });
});

test('includeDemo shows placeholder reels too', () => {
  const rows = [subject({ id: 'demo-only', examType: 'TECH', classLevel: null, chapters: [ch('c3', 1, [topic('t4', DEMO)])] })];
  const idx = buildCatalog(rows, [], { includeDemo: true, placeholderHosts: H });
  assert.deepEqual(idx.tracks.map((t) => t.id), ['TECH']);
  assert.equal(idx.stats.topics, 1);
});

test('version depends on content, not on the clock or input order', () => {
  const a = subject({ id: 'a', chapters: [ch('c1', 2, [topic('t1', REAL)]), ch('c2', 1, [topic('t2', REAL)])] });
  const b = subject({ id: 'a', chapters: [ch('c2', 1, [topic('t2', REAL)]), ch('c1', 2, [topic('t1', REAL)])] });
  const o = { includeDemo: false, placeholderHosts: H };
  const v1 = buildCatalog([a], [], o, new Date('2026-01-01')).version;
  const v2 = buildCatalog([b], [], o, new Date('2027-01-01')).version;
  assert.equal(v1, v2);
  const changed = subject({ id: 'a', chapters: [ch('c1', 2, [topic('t1', REAL, 3)]), ch('c2', 1, [topic('t2', REAL)])] });
  assert.notEqual(buildCatalog([changed], [], o).version, v1);
});

test('orders tracks by product order, courses by class then name, chapters by order', () => {
  const rows = [
    subject({ id: 'jee', examType: 'IIT_JEE', classLevel: null, chapters: [ch('j1', 1, [topic('jt', REAL)])] }),
    subject({ id: 'sci-10', name: 'Science', classLevel: 10, chapters: [ch('s1', 1, [topic('st', REAL)])] }),
    subject({ id: 'sci-6', name: 'Science', classLevel: 6, chapters: [ch('b', 2, [topic('x', REAL)]), ch('a', 1, [topic('y', REAL)])] }),
    subject({ id: 'tech', examType: 'TECH', classLevel: null, chapters: [ch('k1', 1, [topic('kt', REAL)])] }),
  ];
  const idx = buildCatalog(rows, [], { includeDemo: false, placeholderHosts: H });
  assert.deepEqual(idx.tracks.map((t) => t.id), ['TECH', 'IIT_JEE', 'SCHOOL']);
  const school = idx.tracks.find((t) => t.id === 'SCHOOL')!;
  assert.deepEqual(school.classLevels, [6, 10]);
  assert.deepEqual(school.courses.map((c) => c.id), ['sci-6', 'sci-10']);
  assert.deepEqual(school.courses[0].chapters.map((c) => c.id), ['a', 'b']);
});
