// Milestones, week table, days per pound and body fat. Shared by the saved
// view and the live preview. No hooks, so it renders on either side.
import { Card } from "@/components/Card";
import { PAGE, UI, cautionsFor, fmtLb, weekLabel, windowText } from "@/lib/forecast-copy";
import type { ForecastOutlook, WeekRow } from "@/lib/forecast-types";

const OPEN_WEEKS = 4;
const STEPS_PER_ROW = 8;
const BAR_MAX_PX = 56;

export function ForecastCautions({ outlook }: { outlook: ForecastOutlook }) {
  const cautions = cautionsFor(outlook);
  if (cautions.length === 0) return null;
  return (
    <ul className="space-y-2" data-testid="forecast-cautions">
      {cautions.map((text) => (
        <li key={text} className="rounded-lg border-l-4 border-[var(--accent)] bg-[var(--accent-soft)] px-3 py-2 text-sm">
          {text}
        </li>
      ))}
    </ul>
  );
}

function WeekTable({ rows, head }: { rows: WeekRow[]; head: boolean }) {
  return (
    <table className="w-full table-fixed text-sm tabular-nums">
      <colgroup>
        <col className="w-[13%]" />
        <col />
        <col className="w-[34%]" />
        <col className="w-[17%]" />
      </colgroup>
      <thead className={head ? "" : "sr-only"}>
        <tr className="border-b border-[var(--border)] text-xs text-[var(--muted)]">
          <th scope="col" className="py-1 text-left font-medium">Week</th>
          <th scope="col" className="py-1 text-left font-medium">Ends</th>
          <th scope="col" className="py-1 text-right font-medium">Likely range</th>
          <th scope="col" className="py-1 text-right font-medium">Middle</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.week} className="border-b border-[var(--border)]">
            <th scope="row" className="py-1.5 text-left font-normal">
              <span aria-hidden>{r.week}</span>
              <span className="sr-only">{weekLabel(r.week)}</span>
            </th>
            <td className="whitespace-nowrap py-1.5 text-[var(--muted)]">{r.label}</td>
            <td className="py-1.5 text-right">
              {r.lo.toFixed(1)}–{r.hi.toFixed(1)}
            </td>
            <td className="py-1.5 text-right font-medium">{r.mid.toFixed(1)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function DaysPerPound({ outlook }: { outlook: ForecastOutlook }) {
  const steps = outlook.daysPerPound;
  const max = Math.max(1, ...steps.map((s) => s.days));
  const rows = Array.from({ length: Math.ceil(steps.length / STEPS_PER_ROW) }, (_, i) =>
    steps.slice(i * STEPS_PER_ROW, (i + 1) * STEPS_PER_ROW),
  );
  return (
    <Card title={PAGE.stepsTitle} data-testid="forecast-days-per-pound">
      {steps.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">{PAGE.stepsNone}</p>
      ) : (
        <>
          <p className="mb-3 text-sm text-[var(--muted)]">
            {PAGE.stepsHelp(steps[0].stepLb, steps[0].bodyFatPct !== null)}
          </p>
          <div className="space-y-4">
            {rows.map((row) => (
              <ul key={row[0].toLb} className="grid grid-cols-8 items-end gap-1 text-center tabular-nums">
                {row.map((s) => (
                  <li key={s.toLb} className="min-w-0">
                    <span className="block text-xs font-semibold">
                      {s.days < 1 ? "<1" : Math.round(s.days)}
                      <span className="sr-only"> days to reach</span>
                    </span>
                    <span
                      aria-hidden
                      className={`mx-auto mt-0.5 block w-full max-w-6 rounded-t bg-[var(--accent)] ${s.partial ? "opacity-50" : ""}`}
                      style={{ height: Math.max(2, Math.round((BAR_MAX_PX * s.days) / max)) }}
                    />
                    <span className="block border-t border-[var(--border)] pt-1 text-xs">
                      {fmtLb(s.toLb)}
                      <span className="sr-only"> lb</span>
                    </span>
                    {s.bodyFatPct !== null && (
                      <span className="block text-[11px] text-[var(--muted)]">
                        {Math.round(s.bodyFatPct)}%<span className="sr-only"> body fat</span>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            ))}
          </div>
          {steps[0].partial && <p className="mt-2 text-xs text-[var(--muted)]">{PAGE.stepsPartial}</p>}
        </>
      )}
    </Card>
  );
}

export function ForecastOutlookView({
  outlook,
  bodyFatNow = null,
  milestonesPending = false,
}: {
  outlook: ForecastOutlook;
  /** Known only in the live preview. */
  bodyFatNow?: number | null;
  milestonesPending?: boolean;
}) {
  const { weeks, milestones, bodyFat } = outlook;
  return (
    <>
      <Card title={PAGE.milestonesTitle} data-testid="forecast-milestones">
        {milestonesPending ? (
          <p className="text-sm text-[var(--muted)]">{PAGE.updating}</p>
        ) : (
          <ul className="divide-y divide-[var(--border)]">
            {milestones.map((m) => (
              <li key={m.lb} className="flex items-baseline justify-between gap-3 py-2 text-sm tabular-nums">
                <span className="shrink-0 font-semibold">{fmtLb(m.lb)} lb</span>
                <span className="text-right">{windowText(m.window)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title={PAGE.weeksTitle} data-testid="forecast-weeks">
        <p className="mb-2 text-sm text-[var(--muted)]">{PAGE.weeksHelp}</p>
        <WeekTable rows={weeks.slice(0, OPEN_WEEKS)} head />
        {weeks.length > OPEN_WEEKS && (
          <details className="group">
            <summary className="flex min-h-[44px] cursor-pointer items-center text-sm text-[var(--accent)] group-open:text-[var(--muted)]">
              {PAGE.allWeeks(weeks.length)}
            </summary>
            <WeekTable rows={weeks.slice(OPEN_WEEKS)} head={false} />
          </details>
        )}
      </Card>

      <DaysPerPound outlook={outlook} />

      <Card title={PAGE.bodyFatTitle} data-testid="forecast-body-fat">
        <p className="text-sm">
          {bodyFat
            ? PAGE.bodyFatLine(bodyFatNow, bodyFat.goalPct, bodyFat.goalLowPct, bodyFat.goalHighPct)
            : UI.noReference}
        </p>
      </Card>
    </>
  );
}
