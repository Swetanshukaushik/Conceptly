import type { ExamType } from '@prisma/client';

export const CATALOG_SCHEMA_VERSION = 1;

export interface Bilingual {
  en: string;
  hi: string;
}

export interface CatalogReel {
  id: string;
  durationSec: number;
}

/** Leaf: one concept. Owns the reels, the quiz and the cheat sheet. */
export interface CatalogTopic {
  id: string;
  title: string;
  difficulty: string;
  reelCount: number;
  quizCount: number;
  durationSec: number;
  reels: CatalogReel[];
}

export interface CatalogChapter {
  id: string;
  title: Bilingual;
  order: number;
  topicCount: number;
  reelCount: number;
  topics: CatalogTopic[];
}

export interface CatalogCourse {
  id: string;
  source: 'core';
  name: string;
  label: Bilingual;
  examType: ExamType;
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
  id: ExamType;
  label: string;
  description: string;
  icon: string;
  popularTopics: string[];
  /** SCHOOL only: the class levels that have at least one course. */
  classLevels?: number[];
  courseCount: number;
  courses: CatalogCourse[];
}

export interface CatalogYoutubeTopic {
  id: string;
  title: string;
  status: string;
  reelCount: number;
}

export interface CatalogYoutubeChapter {
  id: string;
  number: number;
  title: string;
  topicCount: number;
  curatedTopicCount: number;
  topics: CatalogYoutubeTopic[];
}

export interface CatalogYoutubeCourse {
  id: string;
  source: 'youtube';
  title: string;
  board?: string;
  classLevel?: number;
  subject?: string;
  version?: string;
  chapterCount: number;
  topicCount: number;
  curatedTopicCount: number;
  reelCount: number;
  chapters: CatalogYoutubeChapter[];
}

export interface CatalogHidden {
  /** Reels whose video is a demo placeholder (or not a usable URL). */
  placeholderReels: number;
  topicsWithoutPlayableReels: number;
  chaptersWithoutPlayableTopics: number;
  coursesWithoutPlayableChapters: number;
}

export interface CatalogStats {
  tracks: number;
  courses: number;
  chapters: number;
  topics: number;
  reels: number;
  quizQuestions: number;
  durationSec: number;
}

export interface CatalogIndex {
  schemaVersion: number;
  /** Hash of everything below except `generatedAt`; identical content always yields the same version. */
  version: string;
  generatedAt: string;
  stats: CatalogStats;
  tracks: CatalogTrack[];
  youtube: CatalogYoutubeCourse[];
  hidden: CatalogHidden;
}

/** What the builder reads: Subject > Chapter > Topic > Reel rows (and a quiz row count), exactly as Prisma returns them. */
export interface SubjectRow {
  id: string;
  name: string;
  labelEn: string;
  labelHi: string;
  examType: ExamType;
  classLevel: number | null;
  iconName: string | null;
  chapters: Array<{
    id: string;
    titleEn: string;
    titleHi: string;
    order: number;
    topics: Array<{
      id: string;
      title: string;
      difficulty: string;
      reels: Array<{ id: string; videoUrl: string; durationSec: number }>;
      _count: { quizzes: number };
    }>;
  }>;
}

export interface BuildOptions {
  includeDemo: boolean;
  placeholderHosts: string[];
}
