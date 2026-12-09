import React, { useEffect, useMemo, useState } from 'react';
import { Image, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { ScreenContainer } from '@/components/ui/ScreenContainer';
import { AppText } from '@/components/ui/AppText';
import { AppCard } from '@/components/ui/AppCard';
import { Icon } from '@/components/ui/Icon';
import { Loader } from '@/components/ui/Loader';
import { ErrorState } from '@/components/ui/ErrorState';
import { useTheme } from '@/app/providers/ThemeProvider';
import { useAppStore } from '@/store/useAppStore';
import { useYoutubeCatalog } from '@/services/youtube/useYoutubeCatalog';
import { warmUpYouTube } from '@/services/youtube/youtubeApi';
import type { YoutubeTopic } from '@/services/youtube/types';

export function youtubeTopicHref(topicId: string) {
  return `/youtube/${encodeURIComponent(topicId)}` as const;
}

/** YouTube mode home: the curated catalog (NCERT Class 12 Physics) as chapters -> topics. */
export function YouTubeCatalogScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const viewMode = useAppStore((s) => s.viewMode);
  const userProgress = useAppStore((s) => s.userProgress);
  const setReelSource = useAppStore((s) => s.setReelSource);
  const isDesktop = Platform.OS === 'web' && viewMode === 'desktop';
  const { data: catalog, isLoading, isError, refetch } = useYoutubeCatalog();
  const [query, setQuery] = useState('');

  useEffect(() => {
    warmUpYouTube();
  }, []);

  const doneTopics = useMemo(() => {
    const ids = new Set(catalog?.chapters.flatMap((ch) => ch.topics.map((t) => t.id)) ?? []);
    return new Set(userProgress.filter((p) => p.completionPercent >= 100 && ids.has(p.topicId)).map((p) => p.topicId));
  }, [userProgress, catalog]);

  const chapters = useMemo(() => {
    if (!catalog) return [];
    const q = query.trim().toLowerCase();
    return catalog.chapters
      .map((ch) => ({
        ...ch,
        // Every mapped index entry is listed (reels, gaps and section headers); unmapped ones are hidden.
        topics: ch.topics.filter(
          (t) =>
            ['curated', 'gap', 'container'].includes(t.status) &&
            (!q || t.title.toLowerCase().includes(q) || ch.title.toLowerCase().includes(q) || (t.ncertRef ?? '').startsWith(q))
        ),
      }))
      .filter((ch) => ch.topics.length > 0);
  }, [catalog, query]);

  const prefetch = (t: YoutubeTopic) => {
    const first = t.reels[0];
    if (first) Image.prefetch(first.thumbnailUrl).catch(() => {});
  };

  if (isLoading && !catalog) {
    return (
      <ScreenContainer>
        <View style={{ paddingVertical: 80 }}>
          <Loader />
        </View>
      </ScreenContainer>
    );
  }

  if (isError && !catalog) {
    return (
      <ScreenContainer>
        <ErrorState title="Couldn't load YouTube lessons" description="Please try again." actionLabel="Retry" onPressAction={() => refetch()} />
      </ScreenContainer>
    );
  }

  const curatedCount = catalog?.chapters.reduce((n, ch) => n + ch.topics.filter((t) => t.status === 'curated').length, 0) ?? 0;
  const gapCount = catalog?.chapters.reduce((n, ch) => n + ch.topics.filter((t) => t.status === 'gap').length, 0) ?? 0;
  const reelCount = catalog?.chapters.reduce((n, ch) => n + ch.topics.reduce((m, t) => m + t.reels.length, 0), 0) ?? 0;

  return (
    <ScreenContainer scroll>
      <View style={{ paddingTop: 12, paddingBottom: 32 }}>
        <AppCard tone="primarySoft" style={{ marginBottom: 16 }}>
          <View style={styles.headerRow}>
            <View style={styles.ytBadge}>
              <Icon name="logo-youtube" size={16} color="#fff" />
              <AppText variant="micro" style={{ color: '#fff', fontWeight: '800' }}>
                YOUTUBE MODE
              </AppText>
            </View>
            <Pressable onPress={() => setReelSource('conceptly')} accessibilityRole="button">
              <AppText variant="caption" tone="primary" style={{ fontWeight: '700' }}>
                Switch to Conceptly reels
              </AppText>
            </Pressable>
          </View>
          <AppText variant="h2" style={{ fontWeight: '800', marginTop: 8 }}>
            {catalog?.title ?? 'YouTube lessons'}
          </AppText>
          <AppText variant="caption" tone="secondary" style={{ marginTop: 4 }}>
            The best YouTube Shorts reels for every topic, picked and ordered by our curator, with notes and a
            checkpoint quiz written from what the reels teach.
          </AppText>
          <View style={styles.statsRow}>
            <Stat label="Chapters" value={catalog?.chapters.filter((ch) => ch.topics.some((t) => t.status === 'curated')).length ?? 0} />
            <Stat label="With reels" value={curatedCount} />
            <Stat label="Reels" value={reelCount} />
            <Stat label="Reel gaps" value={gapCount} />
            <Stat label="Mastered" value={doneTopics.size} />
          </View>
        </AppCard>

        <View style={[styles.search, { borderColor: colors.border, backgroundColor: colors.surface }]}>
          <Icon name="search" size={16} color={colors.textMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search topics, e.g. Gauss, lens, diode"
            placeholderTextColor={colors.textMuted}
            style={[styles.searchInput, { color: colors.textPrimary }]}
          />
        </View>

        {chapters.map((ch) => (
          <View key={ch.id} style={{ marginTop: 18 }}>
            <AppText variant="micro" tone="muted" style={{ fontWeight: '800', letterSpacing: 0.6 }}>
              CHAPTER {ch.number}
            </AppText>
            <AppText variant="title" style={{ fontWeight: '800', marginBottom: 8 }}>
              {ch.title}
            </AppText>
            {/* Absolute NCERT index: one column so the section > subsection hierarchy reads top to bottom. */}
            <View style={[styles.grid, isDesktop && ch.indexLevel !== 'absolute' && styles.gridDesktop]}>
              {ch.topics.map((t) => {
                const first = t.reels[0];
                const done = doneTopics.has(t.id);
                const nested = t.kind === 'subsection' || t.kind === 'point';
                const ref = t.ncertRef?.replace('#', ' • ');
                if (t.status === 'container') {
                  return (
                    <View key={t.id} style={[styles.containerRow, { borderColor: colors.borderSubtle }]}>
                      {ref ? <RefChip text={ref} /> : null}
                      <AppText variant="bodyMedium" style={{ fontWeight: '800', flex: 1 }} numberOfLines={2}>
                        {t.title}
                      </AppText>
                      <AppText variant="micro" tone="muted">
                        Covered in the {t.coveredBy?.length ?? 0} subtopics below
                      </AppText>
                    </View>
                  );
                }
                const isGap = t.status === 'gap';
                return (
                  <Pressable
                    key={t.id}
                    onPressIn={() => prefetch(t)}
                    onHoverIn={() => prefetch(t)}
                    onPress={() => router.push(youtubeTopicHref(t.id) as any)}
                    style={({ pressed }) => [
                      styles.topicRow,
                      isDesktop && ch.indexLevel !== 'absolute' && styles.topicRowDesktop,
                      nested && { marginLeft: 18 },
                      { borderColor: colors.border, backgroundColor: pressed ? colors.surfaceSubtle : colors.surface },
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={`Open ${t.ncertRef ? `${t.ncertRef} ` : ''}${t.title}`}
                  >
                    <View style={[styles.thumbWrap, isGap && { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surfaceSubtle }]}>
                      {first ? <Image source={{ uri: first.thumbnailUrl }} style={styles.thumb} resizeMode="cover" /> : null}
                      {isGap ? (
                        <Icon name="document-text-outline" size={20} color={colors.textMuted} />
                      ) : (
                        <View style={styles.thumbCount}>
                          <Icon name="play" size={10} color="#fff" />
                          <AppText variant="micro" style={{ color: '#fff', fontWeight: '700' }}>
                            {t.reels.length}
                          </AppText>
                        </View>
                      )}
                    </View>
                    <View style={{ flex: 1, gap: 3 }}>
                      {ref ? <RefChip text={ref} /> : null}
                      <AppText variant="bodyMedium" style={{ fontWeight: '700' }} numberOfLines={2}>
                        {t.title}
                      </AppText>
                      {isGap ? (
                        <AppText variant="micro" style={{ color: colors.warningText, fontWeight: '700' }} numberOfLines={1}>
                          No English reel yet • notes & {t.quiz.length} quiz Qs
                        </AppText>
                      ) : (
                        <AppText variant="micro" tone="muted" numberOfLines={1}>
                          {t.reels.length} reel{t.reels.length === 1 ? '' : 's'} • {t.quiz.length} quiz Qs
                          {first ? ` • ${first.channel}` : ''}
                        </AppText>
                      )}
                    </View>
                    {done ? (
                      <Icon name="checkmark-circle" size={20} color={colors.success} />
                    ) : (
                      <Icon name="chevron-forward" size={18} color={colors.textMuted} />
                    )}
                  </Pressable>
                );
              })}
            </View>
          </View>
        ))}

        {chapters.length === 0 ? (
          <AppText tone="muted" style={{ marginTop: 24, textAlign: 'center' }}>
            {query ? 'No topics match your search.' : 'Curation is still running. Check back shortly.'}
          </AppText>
        ) : null}

        <AppText variant="micro" tone="muted" style={{ marginTop: 24, textAlign: 'center' }}>
          Videos play from YouTube and belong to their creators. Notes and quizzes are generated by Conceptly.
        </AppText>
      </View>
    </ScreenContainer>
  );
}

function RefChip({ text }: { text: string }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.refChip, { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder }]}>
      <AppText variant="micro" tone="primary" style={{ fontWeight: '800' }}>
        NCERT {text}
      </AppText>
    </View>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <View style={{ alignItems: 'flex-start', minWidth: 64 }}>
      <AppText variant="h3" style={{ fontWeight: '800' }}>
        {value}
      </AppText>
      <AppText variant="micro" tone="muted">
        {label}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
  ytBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#FF0000',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
  },
  statsRow: { flexDirection: 'row', gap: 20, marginTop: 14, flexWrap: 'wrap' },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: Platform.OS === 'web' ? 10 : 8,
  },
  searchInput: { flex: 1, fontSize: 14, outlineStyle: 'none' as any },
  grid: { gap: 8 },
  gridDesktop: { flexDirection: 'row', flexWrap: 'wrap' },
  topicRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
    borderRadius: 14,
    padding: 10,
  },
  topicRowDesktop: { width: '49.3%' as any },
  containerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    paddingVertical: 8,
    paddingHorizontal: 4,
    borderBottomWidth: 1,
  },
  refChip: { alignSelf: 'flex-start', borderWidth: 1, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 1 },
  thumbWrap: { width: 54, height: 96, borderRadius: 8, overflow: 'hidden', backgroundColor: '#111' },
  thumb: { width: '100%', height: '100%' },
  thumbCount: {
    position: 'absolute',
    right: 4,
    bottom: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: 'rgba(0,0,0,0.75)',
    borderRadius: 6,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
});
