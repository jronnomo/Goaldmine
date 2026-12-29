"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { TwoTapButton } from "@/components/forecast/TwoTapButton";
import { useForecastNotice } from "@/components/forecast/ForecastNotice";
import { archiveWeightForecast } from "@/lib/forecast-actions";
import { PAGE, UI, errorCopy } from "@/lib/forecast-copy";

export function ForecastArchive({ id }: { id: string }) {
  const router = useRouter();
  const notify = useForecastNotice();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function archive() {
    setError(null);
    notify("");
    startTransition(async () => {
      try {
        const result = await archiveWeightForecast(id);
        if (!result.ok) return setError(errorCopy(result, false));
        notify(PAGE.archived);
        router.refresh();
      } catch {
        setError(errorCopy({ ok: false, code: "save_failed", message: "" }, false));
      }
    });
  }

  return (
    <div className="space-y-2 px-4">
      <p className="text-sm text-[var(--muted)]">{UI.archiveNote}</p>
      <TwoTapButton
        data-testid="forecast-archive"
        label={pending ? PAGE.archiving : UI.archive}
        armLabel={UI.archiveArm}
        disabled={pending}
        onConfirm={archive}
        className="border-[var(--border)] text-[var(--muted)]!"
      />
      {error && (
        <p role="alert" className="text-sm">
          {error}
        </p>
      )}
    </div>
  );
}
