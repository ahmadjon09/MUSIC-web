import { t } from '../lib/i18n';
import { Pause, Play, Shuffle } from 'lucide-react';
import type { Track } from '../lib/types';
import { usePlayer } from '../stores/player';
import { Button } from './Button';

/**
 * Play all, and shuffle all. The same pair on every screen that has a set of tracks.
 * If the set is already what is playing, "Play" becomes pause/resume instead of starting over.
 */
export function PlayControls({ tracks, label, href, disabled }: { tracks: readonly Track[]; label: string; href: string; disabled?: boolean }) {
  const originLabel = usePlayer((s) => s.originLabel);
  const isPlaying = usePlayer((s) => s.isPlaying);
  const sameContext = originLabel === label && tracks.length > 0;
  const none = disabled || tracks.length === 0;
  return (
    <div className="flex items-center gap-3">
      <Button
        variant="primary"
        disabled={none}
        icon={sameContext && isPlaying ? <Pause size={20} fill="currentColor" aria-hidden /> : <Play size={20} fill="currentColor" aria-hidden />}
        onClick={() => {
          const player = usePlayer.getState();
          if (sameContext) player.toggle();
          else player.playQueue([...tracks], 0, { label, href });
        }}
      >
        {sameContext && isPlaying ? t("Pause") : sameContext ? t("Resume") : t("Play")}
      </Button>
      <Button
        variant="secondary"
        disabled={none}
        icon={<Shuffle size={20} aria-hidden />}
        onClick={() => {
          const player = usePlayer.getState();
          if (!player.shuffle) player.toggleShuffle();
          player.playQueue([...tracks], Math.floor(Math.random() * tracks.length), { label, href });
        }}
      >
        {t("Shuffle")}</Button>
    </div>
  );
}
