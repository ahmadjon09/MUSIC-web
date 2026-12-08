import Link from "next/link";
import type { LucideIcon } from "lucide-react";

/** A page or section with nothing in it yet — never a bare apology. */
export function EmptyState({
  title,
  description,
  icon: Icon,
  action,
}: {
  title: string;
  description: string;
  icon?: LucideIcon;
  action?: { label: string; href: string };
}) {
  return (
    <div className="grid place-items-center rounded-3xl border border-dashed border-line/80 bg-surface/50 px-6 py-14 text-center">
      {Icon && (
        <span className="mb-3 grid size-12 place-items-center rounded-2xl bg-surface-2 text-ink-3">
          <Icon size={22} />
        </span>
      )}
      <h2 className="text-base font-black">{title}</h2>
      <p className="mt-1 max-w-sm text-sm text-ink-3">{description}</p>
      {action && (
        <Link
          href={action.href}
          className="mt-4 inline-flex rounded-full bg-accent px-4 py-2 text-sm font-bold text-white shadow-lg shadow-accent/25 transition hover:brightness-110"
        >
          {action.label}
        </Link>
      )}
    </div>
  );
}
