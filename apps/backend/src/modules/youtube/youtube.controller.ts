import { Controller, Get, Header, Param } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { YoutubeService } from './youtube.service';

// Curated content changes only when the curator runs, so let browsers/CDNs cache and revalidate.
const CACHE = 'public, max-age=300, stale-while-revalidate=86400';

@ApiTags('youtube')
@Controller('youtube')
export class YoutubeController {
  constructor(private readonly youtube: YoutubeService) {}

  @Get('catalogs')
  @Header('Cache-Control', CACHE)
  @ApiOperation({ summary: 'List curated YouTube catalogs (e.g. NCERT Class 12 Physics)' })
  listCatalogs() {
    return this.youtube.listCatalogs();
  }

  @Get('catalogs/:catalogId')
  @Header('Cache-Control', CACHE)
  @ApiOperation({ summary: 'Full catalog: chapters, topics, ordered YouTube reels, notes and quizzes (one request)' })
  getCatalog(@Param('catalogId') catalogId: string) {
    return this.youtube.getCatalog(catalogId);
  }

  @Get('topics/:topicId')
  @Header('Cache-Control', CACHE)
  @ApiOperation({ summary: 'One topic bundle: ordered YouTube reels, notes and quiz' })
  getTopic(@Param('topicId') topicId: string) {
    return this.youtube.getTopic(topicId);
  }
}
