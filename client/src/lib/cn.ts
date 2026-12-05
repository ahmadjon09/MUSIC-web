import { twMerge } from 'tailwind-merge';

/** Join class names and let later Tailwind utilities win over earlier ones. */
export function cn(...parts: (string | false | null | undefined)[]): string {
  return twMerge(parts.filter(Boolean).join(' '));
}
