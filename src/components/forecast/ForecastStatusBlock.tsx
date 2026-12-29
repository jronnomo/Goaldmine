import { Card } from "@/components/Card";
import { ForecastCautions } from "@/components/forecast/ForecastOutlookView";
import { PAGE, goalSentence, statusCopy, type StatusIcon } from "@/lib/forecast-copy";
import type { ActiveForecastView } from "@/lib/forecast-types";

const TONE = {
  success: "text-[var(--success)]",
  accent: "text-[var(--accent)]",
  muted: "text-[var(--muted)]",
  foreground: "text-[var(--foreground)]",
} as const;

/** The status is always a shape plus words, never color alone. */
function Icon({ name }: { name: StatusIcon }) {
  const ring = (dashed = false) => (
    <circle cx="14" cy="14" r="11" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray={dashed ? "4 4" : undefined} />
  );
  return (
    <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden className="shrink-0">
      {name === "check" && (
        <>
          {ring()}
          <path d="M8.5 14.5l4 4 7-8" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
      {name === "target" && (
        <>
          {ring()}
          <circle cx="14" cy="14" r="5.5" fill="none" stroke="currentColor" strokeWidth="2" />
          <circle cx="14" cy="14" r="1.5" fill="currentColor" />
        </>
      )}
      {name === "ring_dashed" && ring(true)}
      {name === "pause" && (
        <>
          <rect x="8" y="6" width="4" height="16" rx="1" fill="currentColor" />
          <rect x="16" y="6" width="4" height="16" rx="1" fill="currentColor" />
        </>
      )}
      {name === "dot" && (
        <>
          {ring()}
          <circle cx="14" cy="14" r="5" fill="currentColor" />
        </>
      )}
      {name === "up" && <path d="M14 5l10 17H4z" fill="currentColor" />}
      {name === "down" && <path d="M14 23L4 6h20z" fill="currentColor" />}
    </svg>
  );
}

export function ForecastStatusBlock({ active }: { active: ActiveForecastView }) {
  const { saved, status, outlook, headingKcal } = active;
  const copy = statusCopy(status, {
    goalLb: saved.inputs.goalWeightLb,
    kcal: saved.inputs.dailyKcal,
    heading: headingKcal !== null,
  });
  const finished = status.kind === "goal_reached" || status.kind === "ended";

  return (
    <Card data-testid="forecast-status">
      <div className="flex gap-3">
        <span className={TONE[copy.tone]}>
          <Icon name={copy.icon} />
        </span>
        <div className="min-w-0">
          <h2 className="text-lg font-semibold leading-7 tracking-tight">{copy.title}</h2>
          {copy.body && <p className="mt-1 text-sm">{copy.body}</p>}
          {copy.extra.map((line) => (
            <p key={line} className="mt-1 text-sm text-[var(--muted)]">
              {line}
            </p>
          ))}
        </div>
      </div>

      <div className="mt-3 space-y-2 border-t border-[var(--border)] pt-3">
        {!finished && (
          <>
            <ForecastCautions outlook={outlook} />
            <p className="font-medium" data-testid="forecast-goal-window">
              {goalSentence(outlook.goalWeightLb, outlook.goalWindow)}
            </p>
          </>
        )}
        <p className="text-xs text-[var(--muted)]">
          {PAGE.plan(saved.inputs.goalWeightLb, saved.inputs.dailyKcal, saved.inputs.bigDaysPerMonth)}
        </p>
        <p className="text-xs text-[var(--muted)]">
          {PAGE.made(saved.createdLabel, saved.startLabel)}
          {headingKcal !== null && ` ${PAGE.heading(headingKcal)}`}
        </p>
      </div>
    </Card>
  );
}
