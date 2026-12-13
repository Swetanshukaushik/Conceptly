import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma/prisma.service';
import { YoutubeService } from '../youtube/youtube.service';
import { buildCatalog, DEFAULT_PLACEHOLDER_HOSTS } from './catalog.builder';
import { CatalogIndex, SubjectRow } from './catalog.types';

interface Snapshot {
  fingerprint: string;
  rows: SubjectRow[];
  built: Map<boolean, CatalogIndex>; // keyed by includeDemo
}

/**
 * Maintains the catalog index: a derived, versioned view of what the database really holds (see CATALOG_INDEX.md).
 *
 * It never trusts that someone told it about a change. Every `checkIntervalMs` a request re-reads a cheap fingerprint of the tables
 * (row count + latest updatedAt) and rebuilds only when it moved, so content written straight to Postgres by the studio seeder shows up too.
 */
@Injectable()
export class CatalogService {
  private readonly logger = new Logger(CatalogService.name);
  private snapshot: Snapshot | null = null;
  private lastCheck = 0;
  private inflight: Promise<boolean> | null = null;
  stale = false;

  constructor(private readonly prisma: PrismaService, private readonly youtube: YoutubeService) {}

  private get checkIntervalMs(): number {
    return Number(process.env.CATALOG_CHECK_INTERVAL_MS) || 15_000;
  }

  private get placeholderHosts(): string[] {
    const raw = process.env.CATALOG_PLACEHOLDER_HOSTS;
    return raw ? raw.split(',').map((h) => h.trim().toLowerCase()).filter(Boolean) : DEFAULT_PLACEHOLDER_HOSTS;
  }

  get defaultIncludeDemo(): boolean {
    return /^(1|true|yes)$/i.test(process.env.CATALOG_INCLUDE_DEMO ?? '');
  }

  private async fingerprint(): Promise<string> {
    const p = this.prisma;
    const [s, c, t, r, q] = await p.$transaction([
      p.subject.aggregate({ _count: true, _max: { updatedAt: true } }),
      p.chapter.aggregate({ _count: true, _max: { updatedAt: true } }),
      p.topic.aggregate({ _count: true, _max: { updatedAt: true } }),
      p.reel.aggregate({ _count: true, _max: { updatedAt: true } }),
      p.quizQuestion.aggregate({ _count: true, _max: { updatedAt: true } }),
    ]);
    const part = (x: { _count: number; _max: { updatedAt: Date | null } }) => `${x._count}:${x._max.updatedAt?.getTime() ?? 0}`;
    return [s, c, t, r, q].map(part).join('/') + '#' + this.youtube.fingerprint();
  }

  private loadRows(): Promise<SubjectRow[]> {
    return this.prisma.subject.findMany({
      orderBy: { id: 'asc' },
      select: {
        id: true, name: true, labelEn: true, labelHi: true, examType: true, classLevel: true, iconName: true,
        chapters: {
          select: {
            id: true, titleEn: true, titleHi: true, order: true,
            topics: {
              select: {
                id: true, title: true, difficulty: true,
                reels: { select: { id: true, videoUrl: true, durationSec: true } },
                _count: { select: { quizzes: true } },
              },
            },
          },
        },
      },
    }) as unknown as Promise<SubjectRow[]>;
  }

  /** Re-reads the fingerprint (unless checked recently) and rebuilds when it changed. Resolves true when a rebuild happened. */
  private sync(force: boolean): Promise<boolean> {
    if (this.inflight) return this.inflight;
    const fresh = this.snapshot && Date.now() - this.lastCheck < this.checkIntervalMs;
    if (fresh && !force) return Promise.resolve(false);
    this.inflight = (async () => {
      try {
        const fingerprint = await this.fingerprint();
        this.lastCheck = Date.now();
        this.stale = false;
        if (!force && this.snapshot?.fingerprint === fingerprint) return false;
        const rows = await this.loadRows();
        this.snapshot = { fingerprint, rows, built: new Map() };
        this.logger.log(`Catalog index rebuilt (${rows.length} subjects)`);
        return true;
      } catch (e) {
        if (!this.snapshot) throw new ServiceUnavailableException('Catalog index is unavailable: ' + (e as Error).message);
        this.stale = true;
        this.logger.warn(`Serving the cached catalog index; refresh failed: ${(e as Error).message}`);
        return false;
      } finally {
        this.inflight = null;
      }
    })();
    return this.inflight;
  }

  private current(includeDemo: boolean): CatalogIndex {
    const snap = this.snapshot!;
    let index = snap.built.get(includeDemo);
    if (!index) {
      index = buildCatalog(snap.rows, this.youtube.summaries(), { includeDemo, placeholderHosts: this.placeholderHosts });
      snap.built.set(includeDemo, index);
    }
    return index;
  }

  async get(includeDemo = this.defaultIncludeDemo): Promise<CatalogIndex> {
    await this.sync(false);
    return this.current(includeDemo);
  }

  /** Forces a re-read of the database, even if the fingerprint looks unchanged (e.g. a writer that does not bump updatedAt). */
  async refresh(includeDemo = this.defaultIncludeDemo): Promise<{ changed: boolean; index: CatalogIndex }> {
    const before = this.snapshot ? this.current(includeDemo).version : null;
    await this.sync(true);
    const index = this.current(includeDemo);
    return { changed: before !== index.version, index };
  }
}
