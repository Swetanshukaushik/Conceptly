import { useQuery } from '@tanstack/react-query';
import { useAppStore } from '@/store/useAppStore';
import { DEFAULT_YOUTUBE_CATALOG_ID, getBundledCatalog, youtubeApi } from './youtubeApi';

/**
 * The whole catalog (chapters, topics, reels, notes, quizzes) is one cached object, so opening a
 * topic is an in-memory lookup. The bundled copy is shown immediately as placeholder data while the
 * live copy (if any) loads in the background.
 */
export function useYoutubeCatalog(catalogId = DEFAULT_YOUTUBE_CATALOG_ID) {
  const apiDataSource = useAppStore((s) => s.apiDataSource);
  return useQuery({
    queryKey: ['youtubeCatalog', catalogId, apiDataSource],
    queryFn: () => youtubeApi.getCatalog(catalogId),
    placeholderData: () => getBundledCatalog(catalogId),
    staleTime: 10 * 60 * 1000,
    gcTime: Infinity,
  });
}
