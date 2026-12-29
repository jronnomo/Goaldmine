"use client";

// A <details> whose body mounts on first open, so a closed form runs no
// simulations and no chart is measured at zero size.
import { useState, type ReactNode } from "react";

export function LazyDetails({
  title,
  children,
  "data-testid": testId,
}: {
  title: string;
  children: ReactNode;
  "data-testid"?: string;
}) {
  const [opened, setOpened] = useState(false);
  return (
    <details
      data-testid={testId}
      onToggle={(e) => {
        if (e.currentTarget.open) setOpened(true);
      }}
    >
      <summary className="flex min-h-[52px] cursor-pointer items-center rounded-2xl border border-[var(--border)] bg-[var(--card)] px-4 text-base font-semibold tracking-tight shadow-sm">
        {title}
      </summary>
      {/* Outside the summary's card, so the cards inside are not nested in one. */}
      <div className="mt-4 space-y-4">{opened && children}</div>
    </details>
  );
}
