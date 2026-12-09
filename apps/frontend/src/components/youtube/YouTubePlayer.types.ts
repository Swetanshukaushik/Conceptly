import type { StyleProp, ViewStyle } from 'react-native';

export type YouTubePlayerProps = {
  videoId: string;
  startSec?: number;
  /** null/undefined = play to the end of the video. */
  endSec?: number | null;
  thumbnailUrl?: string;
  autoplay?: boolean;
  style?: StyleProp<ViewStyle>;
  onEnded?: () => void;
  /** YouTube error codes: 2 bad id, 5 html5 error, 100 removed/private, 101/150/153 embedding blocked. */
  onError?: (code: number) => void;
  /** First frame is playing; used to measure time-to-play. */
  onPlaying?: () => void;
};

export const YT_STATE = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 } as const;
