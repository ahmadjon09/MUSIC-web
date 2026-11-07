/** Thin React wrapper around the sprite symbols rendered by Icons.astro. */

interface Props {
  name: string;
  size?: number;
  className?: string;
  title?: string;
}

export function Icon({ name, size = 20, className = '', title }: Props) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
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
