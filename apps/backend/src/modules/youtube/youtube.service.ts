import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import type { CatalogYoutubeCourse } from '../catalog/catalog.types';

/**
 * Serves the curated YouTube catalogs (topic -> ordered YouTube videos + notes + quiz) produced by
 * scripts/youtube-curator/curate.mjs. Catalogs are versioned JSON files kept in memory, so every
 * request is a map lookup; files are re-read when they change on disk (checked at most every 30s).
 */
@Injectable()
export class YoutubeService {
  private readonly logger = new Logger(YoutubeService.name);
  private catalogs = new Map<string, any>();
  private topicIndex = new Map<string, { catalogId: string; chapter: any; topic: any }>();
  private mtimes = new Map<string, number>();
  private lastCheck = 0;
  private readonly dir = this.resolveDir();

  constructor() {
    this.reloadIfChanged(true);
  }

  private resolveDir(): string | null {
    const candidates = [
      process.env.YOUTUBE_CATALOG_DIR,
      path.resolve(process.cwd(), 'data/youtube/catalogs'),
      path.resolve(__dirname, '../../../data/youtube/catalogs'),
      path.resolve(__dirname, '../../../../data/youtube/catalogs'),
    ].filter(Boolean) as string[];
    return candidates.find((d) => fs.existsSync(d)) ?? null;
  }

  private reloadIfChanged(force = false) {
    const now = Date.now();
    if (!this.dir || (!force && now - this.lastCheck < 30_000)) return;
    this.lastCheck = now;
    let changed = false;
    for (const file of fs.readdirSync(this.dir).filter((f) => f.endsWith('.json'))) {
      const full = path.join(this.dir, file);
      const mtime = fs.statSync(full).mtimeMs;
      if (this.mtimes.get(full) === mtime) continue;
      try {
        const catalog = JSON.parse(fs.readFileSync(full, 'utf8'));
        this.catalogs.set(catalog.id, catalog);
        this.mtimes.set(full, mtime);
        changed = true;
      } catch (e) {
        this.logger.warn(`Skipping unreadable catalog ${file}: ${(e as Error).message}`);
      }
    }
    if (changed) {
      this.topicIndex.clear();
      for (const [catalogId, catalog] of this.catalogs) {
        for (const chapter of catalog.chapters ?? []) {
          for (const topic of chapter.topics ?? []) this.topicIndex.set(topic.id, { catalogId, chapter, topic });
        }
      }
      this.logger.log(`Loaded ${this.catalogs.size} YouTube catalog(s), ${this.topicIndex.size} topics`);
    }
  }

  /**
   * Public shape of a topic: reels (YouTube Shorts) only, never long-form videos, and no curator
   * internals (rejections, issues, timings).
   */
  private publicTopic(topic: any, chapter: any) {
    const shorts = (topic.reels ?? []).filter((r: any) => r.isShort === true);
    const curated = topic.status === 'curated' && shorts.length > 0;
    // gap: no English reel matches precisely yet; notes and quiz come from the NCERT scope instead.
    const gap = topic.status === 'gap';
    const container = topic.status === 'container';
    return {
      id: topic.id,
      slug: topic.slug,
      title: topic.title,
      chapter: { id: chapter.id, number: chapter.number, title: chapter.title },
      ...(topic.ncertRef ? { ncertRef: topic.ncertRef, kind: topic.kind, parentRef: topic.parentRef } : {}),
      ...(topic.scopeSummary ? { scopeSummary: topic.scopeSummary } : {}),
      status: curated ? 'curated' : gap ? 'gap' : container ? 'container' : topic.status === 'no_match' ? 'no_match' : 'pending',
      ...(gap ? { gap: { reason: topic.gap?.reason ?? 'no_qualifying_shorts' } } : {}),
      ...(container ? { coveredBy: topic.coveredBy ?? [] } : {}),
      notesSource: topic.notesSource ?? null,
      reviewStatus: topic.reviewStatus ?? 'auto',
      curatedAt: topic.curatedAt ?? null,
      reels: curated
        ? shorts.map(({ issues, keyPoints, coveredItems, source, ...reel }: any) => ({ ...reel, keyPoints: keyPoints ?? [] }))
        : [],
      notes: curated || gap ? topic.notes : null,
      quiz: curated || gap ? topic.quiz ?? [] : [],
    };
  }

  private publicCatalog(catalog: any) {
    return {
      id: catalog.id,
      version: catalog.version,
      title: catalog.title,
      board: catalog.board,
      classLevel: catalog.classLevel,
      subject: catalog.subject,
      examTypes: catalog.examTypes,
      provider: catalog.provider,
      generatedAt: catalog.generatedAt,
      summary: catalog.summary,
      chapters: (catalog.chapters ?? []).map((ch: any) => ({
        id: ch.id,
        number: ch.number,
        title: ch.title,
        indexLevel: ch.indexLevel ?? 'topic',
        topics: (ch.topics ?? []).map((t: any) => this.publicTopic(t, ch)),
      })),
    };
  }

  /** Changes whenever a catalog file is added, removed or regenerated; used by the catalog index to know when to rebuild. */
  fingerprint(): string {
    this.reloadIfChanged();
    return [...this.catalogs.values()].map((c) => `${c.id}@${c.version ?? ''}@${c.generatedAt ?? ''}`).sort().join('|');
  }

  /** Availability summary (no notes, quizzes or video details) for the catalog index. */
  summaries(): CatalogYoutubeCourse[] {
    this.reloadIfChanged();
    return [...this.catalogs.values()]
      .map((catalog) => {
        const chapters = (catalog.chapters ?? []).map((ch: any) => {
          const topics = (ch.topics ?? []).map((t: any) => {
            const shorts = (t.reels ?? []).filter((r: any) => r.isShort === true);
            const curated = t.status === 'curated' && shorts.length > 0;
            return { id: t.id, title: t.title, status: curated ? 'curated' : t.status ?? 'pending', reelCount: curated ? shorts.length : 0 };
          });
          return {
            id: ch.id,
            number: ch.number,
            title: ch.title,
            topicCount: topics.length,
            curatedTopicCount: topics.filter((t: any) => t.status === 'curated').length,
            topics,
          };
        });
        const topics = chapters.flatMap((c: any) => c.topics);
        return {
          id: catalog.id,
          source: 'youtube' as const,
          title: catalog.title,
          board: catalog.board,
          classLevel: catalog.classLevel,
          subject: catalog.subject,
          version: catalog.version,
          chapterCount: chapters.length,
          topicCount: topics.length,
          curatedTopicCount: topics.filter((t: any) => t.status === 'curated').length,
          reelCount: topics.reduce((n: number, t: any) => n + t.reelCount, 0),
          chapters,
        };
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  listCatalogs() {
    this.reloadIfChanged();
    return [...this.catalogs.values()].map((c) => ({
      id: c.id,
      title: c.title,
      board: c.board,
      classLevel: c.classLevel,
      subject: c.subject,
      generatedAt: c.generatedAt,
      summary: c.summary,
    }));
  }

  getCatalog(catalogId: string) {
    this.reloadIfChanged();
    const catalog = this.catalogs.get(catalogId);
    if (!catalog) throw new NotFoundException(`YouTube catalog not found: ${catalogId}`);
    return this.publicCatalog(catalog);
  }

  getTopic(topicId: string) {
    this.reloadIfChanged();
    const hit = this.topicIndex.get(topicId);
    if (!hit) throw new NotFoundException(`YouTube topic not found: ${topicId}`);
    return { catalogId: hit.catalogId, ...this.publicTopic(hit.topic, hit.chapter) };
  }
}
