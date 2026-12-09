export type YoutubeReel = {
  videoId: string;
  order: number;
  title: string;
  channel: string;
  channelUrl?: string;
  thumbnailUrl: string;
  isShort?: boolean;
  orientation: 'portrait' | 'landscape';
  watchUrl: string;
  /** Segment to play; endSec null = play to the end. */
  startSec: number;
  endSec: number | null;
  approxDurationSec: number | null;
  language: string;
  role: string;
  scores: { relevance: number; accuracy: number; clarity: number; levelFit: number; overall: number };
  keyPoints: string[];
};

export type YoutubeQuizQuestion = {
  id: string;
  text: string;
  options: Array<{ id: string; text: string }>;
  correctOptionId: string;
  explanation: string;
  basedOnVideoId: string | null;
};

export type YoutubeTopicNotes = {
  keyTakeaway: string;
  summaryNotes: string[];
  formulas: string[];
  commonMistakes: string[];
};

export type YoutubeTopic = {
  id: string;
  slug: string;
  title: string;
  chapterId?: string;
  /** NCERT section number, e.g. "1.14.1" or "2.9#6" (named point within a section). */
  ncertRef?: string;
  kind?: 'section' | 'subsection' | 'point';
  parentRef?: string | null;
  scopeSummary?: string;
  /**
   * curated: has reels. gap: no English reel precisely matches yet (notes + quiz still provided).
   * container: lead-in section whose content is covered by its subsections.
   */
  status: 'curated' | 'gap' | 'container' | 'no_match' | 'pending' | 'error';
  gap?: { reason: string };
  coveredBy?: string[];
  notesSource?: 'reels+ncert-scope' | 'ncert-scope';
  reviewStatus?: string;
  curatedAt?: string | null;
  reels: YoutubeReel[];
  notes: YoutubeTopicNotes | null;
  quiz: YoutubeQuizQuestion[];
};

export type YoutubeChapter = {
  id: string;
  number: number;
  title: string;
  /** 'absolute' = every NCERT section, subsection and named point is indexed. */
  indexLevel?: 'absolute' | 'topic';
  topics: YoutubeTopic[];
};

export type YoutubeCatalog = {
  id: string;
  version: number;
  title: string;
  board: string;
  classLevel: number;
  subject: string;
  generatedAt: string | null;
  summary?: { topics: number; curated: number; noMatch: number; errors: number; reels: number };
  chapters: YoutubeChapter[];
};
