import Link from "next/link";
import { UI, linkTitle } from "@/lib/forecast-copy";
import type { ForecastLinkModel } from "@/lib/forecast-types";

/** The one row under a weight chart that leads to /forecast. */
export function ForecastLinkRow({ link }: { link: ForecastLinkModel | null }) {
  if (!link) return null;
  return (
    <Link
      href="/forecast"
      data-testid="forecast-link-row"
      className="mt-2 flex min-h-[44px] items-center border-t border-[var(--border)] pt-2 text-sm text-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:rounded"
    >
      {link.kind === "saved" ? UI.linkSaved(linkTitle(link.status)) : UI.linkNone}
    </Link>
  );
}
