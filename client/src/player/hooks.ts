import { useEffect, useState } from 'react';
import { engine } from '../audio/engine';
import type { Track } from '../lib/types';
import { currentTrack, usePlayer } from '../stores/player';

/** The track now playing, or null. Re-renders only when the track itself changes. */
export function useCurrentTrack(): Track | null {
  return usePlayer((state) => currentTrack(state));
}

/** Position and duration in seconds. These tick several times a second: subscribe in the smallest component that needs them. */
export function usePosition(): { position: number; duration: number; buffered: number } {
  const position = usePlayer((state) => state.currentTime);
  const duration = usePlayer((state) => state.duration);
  const [buffered, setBuffered] = useState(0);
  useEffect(() => {
    setBuffered(engine.bufferedFraction());
  }, [Math.floor(position / 2)]); // twice a second would be wasteful; every couple of seconds is plenty
  return { position, duration, buffered };
}

/** A scrubber's worth of wiring: seek through the store, which the engine obeys. */
export const seekTo = (seconds: number): void => usePlayer.getState().seek(seconds);
