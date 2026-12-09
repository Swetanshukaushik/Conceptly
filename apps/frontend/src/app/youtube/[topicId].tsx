import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Image, Linking, Platform, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScreenContainer } from '@/components/ui/ScreenContainer';
import { AppHeader } from '@/components/ui/AppHeader';
import { AppText } from '@/components/ui/AppText';
import { AppCard } from '@/components/ui/AppCard';
import { Icon } from '@/components/ui/Icon';
import { Loader } from '@/components/ui/Loader';
import { ErrorState } from '@/components/ui/ErrorState';
import YouTubePlayer from '@/components/youtube/YouTubePlayer';
import { YouTubeTopicQuiz } from '@/components/youtube/YouTubeTopicQuiz';
import { useTheme } from '@/app/providers/ThemeProvider';
import { useAppStore } from '@/store/useAppStore';
import { useYoutubeCatalog } from '@/services/youtube/useYoutubeCatalog';
import { findTopic, warmUpYouTube } from '@/services/youtube/youtubeApi';
import { educationApi } from '@/services/api/educationApi';
import type { YoutubeReel, YoutubeTopic, YoutubeTopicNotes } from '@/services/youtube/types';

const ROLE_LABEL: Record<string, string> = {
  intuition: 'Intuition',
  definition: 'Concept',
  derivation: 'Derivation',
  demonstration: 'Demo',
  application: 'Application',
  'problem-solving': 'Problem solving',
};

const GAP_REASON: Record<string, string> = {
  no_shorts_found: 'no Shorts found',
  no_embeddable_shorts: 'the Shorts found cannot be embedded',
  no_english_shorts: 'the Shorts found were in Hindi or Hinglish',
  no_precise_shorts: 'the Shorts found covered neighbouring ideas, not this one',
  no_accurate_shorts: 'the Shorts found had physics errors',
  no_qualifying_shorts: 'no Short met the quality bar',
  judge_failed: 'the Shorts could not be checked',
};

function fmt(sec?: number | null) {
  if (sec == null) return '';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function segmentLabel(r: YoutubeReel) {
  return r.approxDurationSec ? `${fmt(r.approxDurationSec)} reel` : 'Reel';
}

export default function YouTubeTopicScreen() {
  const router = useRouter();
  const { topicId: rawId } = useLocalSearchParams<{ topicId: string }>();
  const topicId = decodeURIComponent(String(rawId ?? ''));
  const { colors } = useTheme();
  const viewMode = useAppStore((s) => s.viewMode);
  const updateUserProgress = useAppStore((s) => s.updateUserProgress);
  const markReelWatched = useAppStore((s) => s.markReelWatched);
  const isDesktop = Platform.OS === 'web' && viewMode === 'desktop';
  const { height: windowHeight } = useWindowDimensions();

  const { data: catalog, isLoading } = useYoutubeCatalog();
  const hit = findTopic(catalog, topicId);
  const topic = hit?.topic;

  const [index, setIndex] = useState(0);
  const [tab, setTab] = useState<'notes' | 'quiz'>('notes');
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  const openedAt = useRef(Date.now());
  const reported = useRef(false);

  useEffect(() => {
    warmUpYouTube();
  }, []);

  useEffect(() => {
    openedAt.current = Date.now();
    reported.current = false;
    setIndex(0);
    setTab('notes');
    if (topic) educationApi.trackAnalyticsEvent('youtube_topic_opened', { topicId: topic.id, reels: topic.reels.length }).catch?.(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topicId]);

  const reels = (topic?.reels ?? []).filter((r) => !failed[r.videoId]);
  const reel = reels[Math.min(index, Math.max(0, reels.length - 1))];

  const goTo = useCallback((i: number) => setIndex(Math.max(0, Math.min(i, reels.length - 1))), [reels.length]);

  const onEnded = useCallback(() => {
    if (reel) markReelWatched(`yt:${reel.videoId}`);
    if (index < reels.length - 1) setIndex(index + 1);
    else setTab('quiz');
  }, [index, reels.length, reel, markReelWatched]);

  const onError = useCallback(
    (code: number) => {
      if (!reel) return;
      educationApi.trackAnalyticsEvent('youtube_reel_error', { topicId, videoId: reel.videoId, code }).catch?.(() => {});
      setFailed((f) => ({ ...f, [reel.videoId]: true }));
    },
    [reel, topicId]
  );

  const onPlaying = useCallback(() => {
    if (reported.current) return;
    reported.current = true;
    const ms = Date.now() - openedAt.current;
    if (__DEV__) console.info(`[youtube] time-to-play ${ms}ms (${topicId})`);
    educationApi.trackAnalyticsEvent('youtube_time_to_play', { topicId, ms }).catch?.(() => {});
  }, [topicId]);

  const onQuizComplete = (correct: number, total: number) => {
    if (!topic || !hit) return;
    updateUserProgress(topic.id, Math.round((correct / total) * 100) >= 75 ? 100 : 60, {
      title: topic.title,
      difficulty: 'medium',
      chapter: { id: hit.chapter.id, title: hit.chapter.title },
      subject: { id: catalog?.id, name: `${catalog?.subject} (YouTube)`, classLevel: catalog?.classLevel },
    });
  };

  if (!topic) {
    return (
      <ScreenContainer>
        <AppHeader title="YouTube lesson" fallbackRoute="/explore" onBack={() => router.back()} />
        {isLoading ? (
          <View style={{ paddingVertical: 80 }}>
            <Loader />
          </View>
        ) : (
          <ErrorState title="Topic not found" description="This topic isn't in the YouTube catalog." actionLabel="Back to topics" onPressAction={() => router.replace('/explore')} />
        )}
      </ScreenContainer>
    );
  }

  // Every item is a reel (YouTube Short): a vertical 9:16 player sized to fit the screen height,
  // leaving the header and the part indicator visible.
  const reelHeight = Math.max(360, Math.min(windowHeight - (isDesktop ? 220 : 300), 760));
  const playerStyle = { height: reelHeight, width: (reelHeight * 9) / 16, maxWidth: '100%' as const, alignSelf: 'center' as const };

  const playerBlock = reel ? (
    <View>
      <View style={[styles.playerShell, { borderColor: colors.border }]}>
        <YouTubePlayer
          key={topic.id}
          videoId={reel.videoId}
          startSec={reel.startSec}
          endSec={reel.endSec}
          thumbnailUrl={reel.thumbnailUrl}
          style={playerStyle}
          onEnded={onEnded}
          onError={onError}
          onPlaying={onPlaying}
        />
      </View>
      <ReelMeta reel={reel} index={index} total={reels.length} onPrev={() => goTo(index - 1)} onNext={() => goTo(index + 1)} />
      <Sequence reels={reels} index={index} onSelect={goTo} />
    </View>
  ) : topic.status === 'gap' ? (
    <AppCard tone="warningSoft">
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 }}>
        <Icon name="film-outline" size={18} color={colors.warningText} />
        <AppText variant="bodyMedium" style={{ fontWeight: '800', color: colors.warningText }}>
          No English reel for this concept yet
        </AppText>
      </View>
      <AppText variant="caption" tone="secondary">
        Our curator checked YouTube Shorts for {topic.ncertRef ? `NCERT ${topic.ncertRef.replace('#', ' point ')}` : 'this concept'} and none explained it precisely enough in
        English ({GAP_REASON[topic.gap?.reason ?? ''] ?? 'no qualifying reel'}). It's queued for a Conceptly reel. Until then, the notes and quiz
        here are written from the NCERT textbook.
      </AppText>
      {topic.scopeSummary ? (
        <AppText variant="caption" style={{ marginTop: 8 }}>
          {topic.scopeSummary}
        </AppText>
      ) : null}
    </AppCard>
  ) : (
    <AppCard tone="warningSoft">
      <AppText>None of this topic's reels can be played right now. The notes and quiz are still available.</AppText>
    </AppCard>
  );

  const companion = (
    <View>
      <View style={[styles.tabs, { backgroundColor: colors.surfaceSubtle, borderColor: colors.border }]}>
        {(['notes', 'quiz'] as const).map((t) => (
          <Pressable
            key={t}
            onPress={() => setTab(t)}
            style={[styles.tab, tab === t && { backgroundColor: colors.surface, borderColor: colors.primaryBorder }]}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === t }}
          >
            <Icon name={t === 'notes' ? 'document-text-outline' : 'help-circle-outline'} size={16} color={tab === t ? colors.primaryText : colors.textMuted} />
            <AppText variant="caption" style={{ fontWeight: '700', color: tab === t ? colors.primaryText : colors.textMuted }}>
              {t === 'notes' ? 'Notes' : `Quiz (${topic.quiz.length})`}
            </AppText>
          </Pressable>
        ))}
      </View>
      {tab === 'notes' ? <Notes notes={topic.notes} topic={topic} /> : <YouTubeTopicQuiz key={topic.id} questions={topic.quiz} onComplete={onQuizComplete} />}
    </View>
  );

  return (
    <ScreenContainer scroll>
      <AppHeader
        title={topic.title}
        subtitle={`${topic.ncertRef ? `NCERT ${topic.ncertRef.replace('#', ' • ')} • ` : ''}Ch ${hit!.chapter.number} • ${hit!.chapter.title}`}
        fallbackRoute="/explore"
        onBack={() => router.back()}
      />
      <View style={{ paddingTop: 12, paddingBottom: 40 }}>
        {isDesktop ? (
          <View style={styles.desktopRow}>
            <View style={{ flex: 3, minWidth: 0 }}>{playerBlock}</View>
            <View style={{ flex: 2, minWidth: 0 }}>{companion}</View>
          </View>
        ) : (
          <View style={{ gap: 16 }}>
            {playerBlock}
            {companion}
          </View>
        )}
      </View>
    </ScreenContainer>
  );
}

function ReelMeta({ reel, index, total, onPrev, onNext }: { reel: YoutubeReel; index: number; total: number; onPrev: () => void; onNext: () => void }) {
  const { colors } = useTheme();
  return (
    <View style={{ marginTop: 10, gap: 6 }}>
      <View style={styles.metaRow}>
        <View style={[styles.pill, { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder }]}>
          <AppText variant="micro" tone="primary" style={{ fontWeight: '800' }}>
            PART {index + 1} OF {total} • {(ROLE_LABEL[reel.role] ?? reel.role).toUpperCase()}
          </AppText>
        </View>
        <View style={{ flexDirection: 'row', gap: 6 }}>
          <NavBtn icon="chevron-back" disabled={index === 0} onPress={onPrev} label="Previous video" />
          <NavBtn icon="chevron-forward" disabled={index >= total - 1} onPress={onNext} label="Next video" />
        </View>
      </View>
      <AppText variant="bodyMedium" style={{ fontWeight: '700' }} numberOfLines={2}>
        {reel.title}
      </AppText>
      <Pressable onPress={() => Linking.openURL(reel.watchUrl)} style={styles.attribution} accessibilityRole="link">
        <Icon name="logo-youtube" size={14} color="#FF0000" />
        <AppText variant="caption" tone="secondary">
          {reel.channel} • {segmentLabel(reel)} • {reel.language} • Watch on YouTube
        </AppText>
      </Pressable>
    </View>
  );
}

function NavBtn({ icon, disabled, onPress, label }: { icon: string; disabled: boolean; onPress: () => void; label: string }) {
  const { colors } = useTheme();
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={[styles.navBtn, { borderColor: colors.border, backgroundColor: colors.surface, opacity: disabled ? 0.4 : 1 }]}
    >
      <Icon name={icon} size={16} color={colors.textPrimary} />
    </Pressable>
  );
}

function Sequence({ reels, index, onSelect }: { reels: YoutubeReel[]; index: number; onSelect: (i: number) => void }) {
  const { colors } = useTheme();
  if (reels.length < 2) return null;
  return (
    <View style={{ marginTop: 14, gap: 8 }}>
      <AppText variant="micro" tone="muted" style={{ fontWeight: '800', letterSpacing: 0.6 }}>
        LEARNING SEQUENCE
      </AppText>
      {reels.map((r, i) => (
        <Pressable
          key={r.videoId}
          onPress={() => onSelect(i)}
          style={[
            styles.seqRow,
            { borderColor: i === index ? colors.primary : colors.border, backgroundColor: i === index ? colors.primarySoft : colors.surface },
          ]}
          accessibilityRole="button"
          accessibilityState={{ selected: i === index }}
        >
          <Image source={{ uri: r.thumbnailUrl }} style={styles.seqThumb} />
          <View style={{ flex: 1 }}>
            <AppText variant="caption" style={{ fontWeight: '700' }} numberOfLines={1}>
              {i + 1}. {r.title}
            </AppText>
            <AppText variant="micro" tone="muted" numberOfLines={1}>
              {ROLE_LABEL[r.role] ?? r.role} • {r.channel} • {segmentLabel(r)}
            </AppText>
          </View>
          {i === index ? <Icon name="volume-medium" size={16} color={colors.primary} /> : null}
        </Pressable>
      ))}
    </View>
  );
}

function Notes({ notes, topic }: { notes: YoutubeTopicNotes | null; topic: YoutubeTopic }) {
  const { colors } = useTheme();
  if (!notes) return <AppText tone="muted">No notes for this topic yet.</AppText>;
  return (
    <View style={{ gap: 12 }}>
      <View style={[styles.takeaway, { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder }]}>
        <AppText variant="micro" tone="primary" style={{ fontWeight: '800', marginBottom: 4 }}>
          ⚡ KEY TAKEAWAY
        </AppText>
        <AppText variant="bodyMedium" style={{ fontWeight: '700' }}>
          {notes.keyTakeaway}
        </AppText>
      </View>
      <Section title="Revision notes" items={notes.summaryNotes} bullet="•" />
      {notes.formulas.length ? (
        <View style={[styles.box, { borderColor: colors.border, backgroundColor: colors.surface }]}>
          <AppText variant="micro" tone="muted" style={{ fontWeight: '800', marginBottom: 6 }}>
            FORMULAS
          </AppText>
          {notes.formulas.map((f, i) => (
            <AppText key={i} variant="caption" style={{ fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }), marginBottom: 4 }}>
              {f}
            </AppText>
          ))}
        </View>
      ) : null}
      <Section title="Common mistakes" items={notes.commonMistakes} bullet="⚠" />
      <AppText variant="micro" tone="muted">
        {topic.notesSource === 'ncert-scope'
          ? "Notes written by Conceptly's curator from the NCERT textbook section"
          : "Notes written by Conceptly's curator from the reels in this lesson and the NCERT textbook section"}
        {topic.reviewStatus === 'auto' ? ' (auto-generated, not yet reviewed by a teacher)' : ''}.
      </AppText>
    </View>
  );
}

function Section({ title, items, bullet }: { title: string; items: string[]; bullet: string }) {
  const { colors } = useTheme();
  if (!items?.length) return null;
  return (
    <View style={[styles.box, { borderColor: colors.border, backgroundColor: colors.surface }]}>
      <AppText variant="micro" tone="muted" style={{ fontWeight: '800', marginBottom: 6 }}>
        {title.toUpperCase()}
      </AppText>
      {items.map((it, i) => (
        <View key={i} style={{ flexDirection: 'row', gap: 8, marginBottom: 6 }}>
          <AppText variant="caption" tone="primary">
            {bullet}
          </AppText>
          <AppText variant="caption" style={{ flex: 1 }}>
            {it}
          </AppText>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  desktopRow: { flexDirection: 'row', gap: 24, alignItems: 'flex-start' },
  playerShell: { borderRadius: 18, overflow: 'hidden', borderWidth: 1, backgroundColor: '#000', alignSelf: 'center', maxWidth: '100%' },
  metaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  pill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 },
  attribution: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  navBtn: { width: 32, height: 32, borderRadius: 8, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  seqRow: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: 12, padding: 8 },
  seqThumb: { width: 36, height: 64, borderRadius: 6, backgroundColor: '#111' },
  tabs: { flexDirection: 'row', gap: 6, padding: 4, borderRadius: 12, borderWidth: 1, marginBottom: 12 },
  tab: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 8,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  takeaway: { borderWidth: 1, borderRadius: 14, padding: 14 },
  box: { borderWidth: 1, borderRadius: 14, padding: 14 },
});
