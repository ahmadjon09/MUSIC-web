import type { HTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

/** A quiet placeholder that keeps the layout from jumping. */
export function Skeleton({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div aria-hidden className={cn('skeleton', className)} {...rest} />;
}
