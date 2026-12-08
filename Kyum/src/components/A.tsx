"use client";

import Link from "next/link";
import type { ComponentProps } from "react";
import { useRouterPath } from "@/lib/router";

/**
 * A link that knows which world it lives in:
 *  - entity routes (`/track/…`) → the app's own router (no static page exists,
 *    and a full reload would restart the music);
 *  - everything else → Next's Link: soft navigation between prerendered pages,
 *    the JS context — and the audio element — stays alive.
 */
export function A({ href, children, ...rest }: ComponentProps<typeof Link>) {
  const navigate = useRouterPath((state) => state.navigate);
  const isEntity = typeof href === "string" && /^\/(track|playlist|artist|album)\//.test(href);

  if (isEntity) {
    return (
      <Link
        href={href}
        {...rest}
        onClick={(event) => {
          rest.onClick?.(event);
          if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          navigate(href as string);
        }}
      >
        {children}
      </Link>
    );
  }
  return (
    <Link href={href} {...rest}>
      {children}
    </Link>
  );
}
