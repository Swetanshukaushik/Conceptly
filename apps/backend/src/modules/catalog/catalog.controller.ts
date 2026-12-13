import { Controller, ForbiddenException, Get, Headers, NotFoundException, Post, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { timingSafeEqual } from 'crypto';
import type { Response } from 'express';
import { CatalogService } from './catalog.service';

const CACHE = 'public, max-age=30, stale-while-revalidate=300';
const truthy = (v?: string) => /^(1|true|yes)$/i.test(v ?? '');

@ApiTags('catalog')
@Controller('catalog')
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  @ApiOperation({ summary: 'The catalog index: every track, course, chapter and topic that has playable reels, in one versioned document' })
  async get(@Query('includeDemo') includeDemo: string | undefined, @Res({ passthrough: true }) res: Response) {
    const index = await this.catalog.get(includeDemo === undefined ? undefined : truthy(includeDemo));
    res.setHeader('ETag', `"${index.version}${includeDemo === undefined ? '' : truthy(includeDemo) ? '-demo' : ''}"`);
    res.setHeader('Cache-Control', CACHE);
    if (this.catalog.stale) res.setHeader('X-Catalog-Stale', '1');
    return index; // Express answers 304 itself when If-None-Match matches the ETag set above
  }

  @Get('version')
  @ApiOperation({ summary: 'Cheap check: current catalog version and totals' })
  async version(@Query('includeDemo') includeDemo: string | undefined, @Res({ passthrough: true }) res: Response) {
    const { version, generatedAt, stats, hidden } = await this.catalog.get(includeDemo === undefined ? undefined : truthy(includeDemo));
    res.setHeader('Cache-Control', 'no-cache');
    return { version, generatedAt, stats, hidden, stale: this.catalog.stale };
  }

  @Post('refresh')
  @ApiOperation({ summary: 'Force the index to re-read the database now (publishers call this; needs x-admin-token)' })
  async refresh(@Headers('x-admin-token') token: string | undefined, @Query('includeDemo') includeDemo?: string) {
    const expected = process.env.CATALOG_ADMIN_TOKEN;
    if (!expected) throw new NotFoundException('Catalog refresh is not enabled on this server');
    const a = Buffer.from(token ?? '');
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new ForbiddenException('Invalid admin token');
    const { changed, index } = await this.catalog.refresh(includeDemo === undefined ? undefined : truthy(includeDemo));
    return { changed, version: index.version, generatedAt: index.generatedAt, stats: index.stats, hidden: index.hidden };
  }
}
