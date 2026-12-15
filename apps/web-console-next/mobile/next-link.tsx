"use client";

import * as React from "react";
import { useMobileRouter } from "./router";

/**
 * `next/link` for the mobile build (up-mesh MS-2): an ordinary anchor that
 * moves the in-page router on a plain click, and lets the platform handle
 * modified clicks, other origins and downloads.
 */

type Href = string | { pathname?: string; query?: Record<string, string>; hash?: string };

export interface LinkProps extends Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  href: Href;
  replace?: boolean;
  prefetch?: boolean | null;
  scroll?: boolean;
  shallow?: boolean;
  legacyBehavior?: boolean;
  passHref?: boolean;
}

function hrefString(href: Href): string {
  if (typeof href === "string") return href;
  const query = href.query ? `?${new URLSearchParams(href.query).toString()}` : "";
  return `${href.pathname ?? ""}${query}${href.hash ? `#${href.hash}` : ""}`;
}

const Link = React.forwardRef<HTMLAnchorElement, LinkProps>(function Link(
  { href, replace, prefetch: _prefetch, scroll: _scroll, shallow: _shallow, legacyBehavior: _legacy, passHref: _pass, onClick, ...rest },
  ref,
) {
  const router = useMobileRouter();
  const target = hrefString(href);
  return (
    <a
      ref={ref}
      href={target}
      {...rest}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (rest.target && rest.target !== "_self") return;
        if (rest.download !== undefined) return;
        const url = new URL(target, window.location.href);
        if (url.origin !== window.location.origin) return;
        event.preventDefault();
        if (replace) router.replace(target);
        else router.push(target);
      }}
    />
  );
});

export default Link;
