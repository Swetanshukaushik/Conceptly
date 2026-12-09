import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { Icon } from '@/components/ui/Icon';
import { YT_STATE, type YouTubePlayerProps } from './YouTubePlayer.types';

/**
 * iOS / Android player: the official YouTube IFrame API inside a WebView. The page is created once
 * and later videos are switched with loadVideoById, so moving through a sequence stays fast.
 * baseUrl gives the embed a real origin/referrer, which YouTube requires (otherwise error 152/153).
 */
const EMBED_ORIGIN = 'https://conceptly.app';

function buildHtml(videoId: string, startSec: number, endSec: number | null | undefined, autoplay: boolean) {
  const vars = JSON.stringify({
    autoplay: autoplay ? 1 : 0,
    start: startSec || 0,
    ...(endSec ? { end: endSec } : {}),
    playsinline: 1,
    rel: 0,
    modestbranding: 1,
    iv_load_policy: 3,
    origin: EMBED_ORIGIN,
  });
  return `<!doctype html><html><head>
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>html,body{margin:0;padding:0;height:100%;background:#000;overflow:hidden}#p{position:absolute;top:0;left:0;width:100%;height:100%}</style>
</head><body><div id="p"></div>
<script>
var player;
function send(o){ if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(o)); }
function onYouTubeIframeAPIReady(){
  player = new YT.Player('p', {
    width: '100%', height: '100%',
    videoId: ${JSON.stringify(videoId)}, playerVars: ${vars},
    events: {
      onReady: function(e){ ${autoplay ? 'e.target.playVideo();' : ''} send({ t: 'ready' }); },
      onStateChange: function(e){ send({ t: 'state', v: e.data }); },
      onError: function(e){ send({ t: 'error', v: e.data }); }
    }
  });
}
</script>
<script src="https://www.youtube.com/iframe_api"></script>
</body></html>`;
}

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
  const webRef = useRef<WebView>(null);
  const [playing, setPlaying] = useState(false);
  // Build the page once; later changes go through loadVideoById.
  const html = useMemo(() => buildHtml(videoId, startSec, endSec, autoplay), []); // eslint-disable-line react-hooks/exhaustive-deps

  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    setPlaying(false);
    const args = JSON.stringify({ videoId, startSeconds: startSec || 0, ...(endSec ? { endSeconds: endSec } : {}) });
    webRef.current?.injectJavaScript(
      `try{ player && player.${autoplay ? 'loadVideoById' : 'cueVideoById'}(${args}); }catch(e){} true;`
    );
  }, [videoId, startSec, endSec, autoplay]);

  return (
    <View style={[styles.root, style]}>
      <WebView
        ref={webRef}
        source={{ html, baseUrl: EMBED_ORIGIN }}
        style={styles.web}
        originWhitelist={['*']}
        javaScriptEnabled
        allowsInlineMediaPlayback
        allowsFullscreenVideo
        mediaPlaybackRequiresUserAction={false}
        scrollEnabled={false}
        bounces={false}
        setSupportMultipleWindows={false}
        onMessage={(e) => {
          try {
            const msg = JSON.parse(e.nativeEvent.data);
            if (msg.t === 'state' && msg.v === YT_STATE.PLAYING) {
              setPlaying(true);
              onPlaying?.();
            }
            if (msg.t === 'state' && msg.v === YT_STATE.ENDED) onEnded?.();
            if (msg.t === 'error') onError?.(Number(msg.v));
          } catch {}
        }}
      />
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
    </View>
  );
}

const styles = StyleSheet.create({
  root: { position: 'relative', backgroundColor: '#000', overflow: 'hidden' },
  web: { flex: 1, backgroundColor: '#000' },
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
});
