import { t } from '../lib/i18n';
import { Heart } from 'lucide-react';
import { memo } from 'react';
import { cn } from '../lib/cn';
import type { Track } from '../lib/types';
import { useLibrary } from '../stores/library';
import { toast } from '../stores/toast';
import { IconButton } from './Button';

/**
 * Optimistic by construction: the heart flips the instant it is tapped, because the
 * library lives in this browser. The account (if signed in) hears about it through the
 * outbox in its own time, and a poor connection never makes a like feel slow.
 */
export const LikeButton = memo(function LikeButton({ track, className, size = 22 }: { track: Track; className?: string; size?: number }) {
  const liked = useLibrary((state) => Boolean(state.liked[track.id]));
  return (
    <IconButton
      label={liked ? t("Remove {v0} from your likes", { v0: track.title }) : t("Add {v0} to your likes", { v0: track.title })}
      pressed={liked}
      className={cn(liked ? 'text-accent-text' : '', className)}
      onClick={(event) => {
        event.stopPropagation();
        const nowLiked = useLibrary.getState().toggleLike(track);
        if (nowLiked) {
          toast.success(t("Added to your likes"), {
            action: { label: t("Undo"), run: () => useLibrary.getState().toggleLike(track) },
          });
        }
      }}
    >
      <Heart size={size} fill={liked ? 'currentColor' : 'none'} className={cn('transition-transform duration-200', liked && 'scale-110')} aria-hidden />
    </IconButton>
  );
});
