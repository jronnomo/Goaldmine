import { Card } from "@/components/Card";
import { PAGE, STRETCH_HELP, UI, reasonLine } from "@/lib/forecast-copy";
import type { ForecastReason } from "@/lib/weight-forecast-core";

export function ForecastNeeds({ reasons }: { reasons: ForecastReason[] }) {
  const stretch = reasons.some((r) => r.code === "runs" || r.code.startsWith("current_run"));
  // With history in place and only the weigh-in stale, "more history" would mislead.
  const onlyWeighIn = reasons.every((r) => r.code === "no_recent_weigh_in");
  return (
    <Card title={onlyWeighIn ? PAGE.weighInTitle : UI.needsTitle} data-testid="forecast-needs">
      <p className="text-sm text-[var(--muted)]">{onlyWeighIn ? PAGE.weighInBody : UI.needsBody}</p>
      <ul className="mt-3 space-y-2">
        {reasons.map((r) => (
          <li key={r.code} className="flex gap-2.5 text-sm tabular-nums">
            <span aria-hidden className="mt-1 h-3.5 w-3.5 shrink-0 rounded-full border-2 border-dashed border-[var(--muted)]" />
            {reasonLine(r)}
          </li>
        ))}
      </ul>
      {stretch && <p className="mt-3 text-xs text-[var(--muted)]">{STRETCH_HELP}</p>}
    </Card>
  );
}
