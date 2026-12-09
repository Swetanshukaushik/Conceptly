import React, { useEffect, useRef, useState } from 'react';
import { Image, Pressable, StyleSheet, View } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { Icon } from '@/components/ui/Icon';
import { loadYouTubeIframeApi } from '@/services/youtube/youtubeApi';
import { YT_STATE, type YouTubePlayerProps } from './YouTubePlayer.types';

/**
 * Web player on the official YouTube IFrame API. One player instance is
 * reused across a topic's sequence (loadVideoById), which is much faster than re-creating iframes.
 * The thumbnail is painted instantly and removed as soon as the video plays; YouTube's own player
 * UI and branding are never covered while it plays.
 */
export default function YouTubePlayer({
  videoId,
  startSec = 0,
  endSec,
  thumbnailUrl,
  autoplay = true,
  style,
  onEnded,
  onError,
  onPlaying,
}: YouTubePlayerProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<any>(null);
  const readyRef = useRef(false);
  const callbacks = useRef({ onEnded, onError, onPlaying });
  callbacks.current = { onEnded, onError, onPlaying };
  const [playing, setPlaying] = useState(false);
  const [mutedFallback, setMutedFallback] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const videoArgs = () => ({
    videoId,
    startSeconds: startSec || 0,
    ...(endSec ? { endSeconds: endSec } : {}),
  });

  // If the browser blocks autoplay with sound, start muted and offer a "tap for sound" button.
  const ensureStarted = (player: any) => {
    setTimeout(() => {
      try {
        const state = player.getPlayerState?.();
        if (autoplay && state !== YT_STATE.PLAYING && state !== YT_STATE.BUFFERING) {
          player.mute();
          player.playVideo();
          setMutedFallback(true);
        }
      } catch {}
    }, 1200);
  };

  // Create the player once.
  useEffect(() => {
    let cancelled = false;
    loadYouTubeIframeApi()
      .then((YT) => {
        if (cancelled || !hostRef.current) return;
        const mount = document.createElement('div');
        hostRef.current.appendChild(mount);
        playerRef.current = new YT.Player(mount, {
          width: '100%',
          height: '100%',
          // Default host on purpose: with youtube-nocookie the IFrame API drops onStateChange events,
          // which breaks the thumbnail hand-off and auto-advance through the sequence.
          videoId,
          playerVars: {
            autoplay: autoplay ? 1 : 0,
            start: startSec || 0,
            ...(endSec ? { end: endSec } : {}),
            playsinline: 1,
            rel: 0,
            modestbranding: 1,
            iv_load_policy: 3,
            origin: window.location.origin,
          },
          events: {
            onReady: (e: any) => {
              readyRef.current = true;
              if (autoplay) {
                e.target.playVideo();
                ensureStarted(e.target);
              }
            },
            onStateChange: (e: any) => {
              if (e.data === YT_STATE.PLAYING) {
                setPlaying(true);
                callbacks.current.onPlaying?.();
              }
              if (e.data === YT_STATE.ENDED) callbacks.current.onEnded?.();
            },
            onError: (e: any) => callbacks.current.onError?.(Number(e.data)),
          },
        });
      })
      .catch((e) => !cancelled && setLoadError(String(e?.message || e)));
    return () => {
      cancelled = true;
      try {
        playerRef.current?.destroy();
      } catch {}
      playerRef.current = null;
      readyRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Switch videos in place.
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    setPlaying(false);
    const p = playerRef.current;
    if (!p || !readyRef.current) return;
    if (autoplay) {
      p.loadVideoById(videoArgs());
      ensureStarted(p);
    } else p.cueVideoById(videoArgs());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoId, startSec, endSec]);

  return (
    <View style={[styles.root, style]}>
      <div ref={hostRef} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />
      {!playing && thumbnailUrl ? (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <Image source={{ uri: thumbnailUrl }} style={StyleSheet.absoluteFill} resizeMode="cover" />
          <View style={styles.thumbScrim}>
            <View style={styles.playBadge}>
              <Icon name="logo-youtube" size={28} color="#fff" />
            </View>
          </View>
        </View>
      ) : null}
      {loadError ? (
        <View style={[StyleSheet.absoluteFill, styles.center]}>
          <AppText tone="inverse">Couldn't load the YouTube player. Check your connection.</AppText>
        </View>
      ) : null}
      {mutedFallback && playing ? (
        <Pressable
          onPress={() => {
            try {
              playerRef.current?.unMute();
              playerRef.current?.setVolume(100);
            } catch {}
            setMutedFallback(false);
          }}
          style={styles.soundChip}
          accessibilityRole="button"
          accessibilityLabel="Turn sound on"
        >
          <Icon name="volume-high" size={14} color="#fff" />
          <AppText variant="micro" style={{ color: '#fff', fontWeight: '700' }}>
            Tap for sound
          </AppText>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { position: 'relative', backgroundColor: '#000', overflow: 'hidden' },
  center: { alignItems: 'center', justifyContent: 'center', padding: 16 },
  thumbScrim: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.25)',
  },
  playBadge: {
    width: 64,
    height: 44,
    borderRadius: 12,
    backgroundColor: 'rgba(255,0,0,0.9)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  soundChip: {
    position: 'absolute',
    top: 10,
    left: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(0,0,0,0.7)',
  },
});
