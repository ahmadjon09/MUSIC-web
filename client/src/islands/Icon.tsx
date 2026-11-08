/** Thin React wrapper around the sprite symbols rendered by Icons.astro. */

export type IconName =
  | 'home' | 'search' | 'charts' | 'trending' | 'library' | 'list' | 'disc' | 'music'
  | 'user' | 'badge-check' | 'play' | 'pause' | 'prev' | 'next' | 'shuffle' | 'repeat'
  | 'repeat-one' | 'heart' | 'heart-filled' | 'queue' | 'queue-add' | 'volume'
  | 'volume-low' | 'volume-mute' | 'lyrics' | 'mic' | 'expand' | 'collapse' | 'gauge'
  | 'chevron-down' | 'chevron-right' | 'chevron-left' | 'chevron-up' | 'close' | 'plus' | 'more'
  | 'share' | 'trash' | 'grip' | 'clock' | 'headphones' | 'download' | 'upload'
  | 'external' | 'check' | 'alert' | 'info' | 'spinner' | 'spark'
  | 'menu' | 'panel-close' | 'panel-open' | 'x-circle';

interface Props {
  name: IconName | (string & {});
  size?: number;
  className?: string;
  title?: string;
  strokeWidth?: number;
}

export function Icon({ name, size = 20, className = '', title, strokeWidth = 1.8 }: Props) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`auralis-icon shrink-0 ${className}`}
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      focusable="false"
    >
      {title && <title>{title}</title>}
      <use href={`#a-${name}`} />
    </svg>
  );
}
