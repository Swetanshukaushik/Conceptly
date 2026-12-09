import { Platform } from 'react-native';
import { apiGet } from '@/services/api/client';
import { isMockMode } from '@/services/api/educationApi';
import type { YoutubeCatalog, YoutubeChapter, YoutubeTopic } from './types';

export const DEFAULT_YOUTUBE_CATALOG_ID = 'ncert-12-physics';

// The curator writes this file next to the backend copy, so YouTube mode works offline and the
// first paint never waits on the network (Render cold starts can take tens of seconds).
// eslint-disable-next-line @typescript-eslint/no-var-requires
const bundledCatalogs: Record<string, YoutubeCatalog> = {
  'ncert-12-physics': require('@/data/youtube/ncert-12-physics.json') as YoutubeCatalog,
};

/**
 * Only curated topics are shown to learners, and only reels (YouTube Shorts): Conceptly never shows
 * long-form videos. A topic left with no reels is treated as not curated yet.
 */
function toPublicCatalog(raw: any): YoutubeCatalog {
  return {
    ...raw,
    chapters: (raw.chapters ?? []).map((ch: any) => ({
      id: ch.id,
      number: ch.number,
      title: ch.title,
      indexLevel: ch.indexLevel,
      topics: (ch.topics ?? []).map((t: any) => {
        const reels = t.status === 'curated' ? (t.reels ?? []).filter((r: any) => r.isShort === true) : [];
        const curated = t.status === 'curated' && reels.length > 0;
        const gap = t.status === 'gap';
        return {
          id: t.id,
          slug: t.slug,
          title: t.title,
          chapterId: ch.id,
          ncertRef: t.ncertRef,
          kind: t.kind,
          parentRef: t.parentRef,
          scopeSummary: t.scopeSummary,
          status: curated ? 'curated' : t.status === 'curated' ? 'pending' : t.status,
          gap: gap ? { reason: t.gap?.reason ?? 'no_qualifying_shorts' } : undefined,
          coveredBy: t.status === 'container' ? t.coveredBy ?? [] : undefined,
          notesSource: t.notesSource,
          reviewStatus: t.reviewStatus,
          curatedAt: t.curatedAt,
          reels: curated ? reels : [],
          notes: curated || gap ? t.notes : null,
          quiz: curated || gap ? t.quiz ?? [] : [],
        };
      }),
    })),
  };
}

export function getBundledCatalog(catalogId = DEFAULT_YOUTUBE_CATALOG_ID): YoutubeCatalog | undefined {
  const raw = bundledCatalogs[catalogId];
  return raw ? toPublicCatalog(raw) : undefined;
}

export const youtubeApi = {
  /**
   * Live mode: the backend's copy (may be newer than the app build), with a 4s budget and the
   * bundled copy as fallback. Mock mode: bundled copy only.
   */
  async getCatalog(catalogId = DEFAULT_YOUTUBE_CATALOG_ID): Promise<YoutubeCatalog> {
    const bundled = getBundledCatalog(catalogId);
    if (isMockMode()) {
      if (!bundled) throw new Error(`No offline YouTube catalog for ${catalogId}`);
      return bundled;
    }
    try {
      const live = await Promise.race([
        apiGet<YoutubeCatalog>(`/youtube/catalogs/${encodeURIComponent(catalogId)}`),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000)),
      ]);
      return toPublicCatalog(live);
    } catch (e) {
      if (bundled) return bundled;
      throw e;
    }
  },
};

export function findTopic(
  catalog: YoutubeCatalog | undefined,
  topicId: string
): { topic: YoutubeTopic; chapter: YoutubeChapter } | null {
  if (!catalog) return null;
  for (const chapter of catalog.chapters) {
    const topic = chapter.topics.find((t) => t.id === topicId);
    if (topic) return { topic, chapter };
  }
  return null;
}

let warmedUp = false;
/**
 * Web: open connections to YouTube's hosts and fetch the IFrame API before the learner taps a
 * topic, so the player can start within the 2s budget. No-op on native (the WebView handles it).
 */
export function warmUpYouTube() {
  if (warmedUp || Platform.OS !== 'web' || typeof document === 'undefined') return;
  warmedUp = true;
  for (const href of [
    'https://www.youtube.com',
    'https://i.ytimg.com',
    'https://www.google.com',
    'https://googleads.g.doubleclick.net',
  ]) {
    const link = document.createElement('link');
    link.rel = 'preconnect';
    link.href = href;
    link.crossOrigin = 'anonymous';
    document.head.appendChild(link);
  }
  loadYouTubeIframeApi().catch(() => {});
}

let iframeApiPromise: Promise<any> | null = null;
/** Loads https://www.youtube.com/iframe_api once (web only). */
export function loadYouTubeIframeApi(): Promise<any> {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return Promise.reject(new Error('web only'));
  const w = window as any;
  if (w.YT?.Player) return Promise.resolve(w.YT);
  if (iframeApiPromise) return iframeApiPromise;
  iframeApiPromise = new Promise((resolve, reject) => {
    const prev = w.onYouTubeIframeAPIReady;
    w.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve(w.YT);
    };
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.onerror = () => {
      iframeApiPromise = null;
      reject(new Error('Failed to load the YouTube player'));
    };
    document.head.appendChild(script);
  });
  return iframeApiPromise;
}
