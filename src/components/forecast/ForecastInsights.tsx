// Past jumps, and how far to trust the forecast.
import { Card } from "@/components/Card";
import { SPIKES, TRUST, UI, backtestLines } from "@/lib/forecast-copy";
import type { ForecastPageData, SpikeView } from "@/lib/forecast-types";

type Insights = Extract<ForecastPageData, { state: "ok" }>["insights"];

const SUMMARY = "flex min-h-[44px] cursor-pointer items-center text-sm text-[var(--accent)]";

function Spikes({ spikes }: { spikes: SpikeView[] }) {
  const max = Math.max(...spikes.map((s) => s.jumpLb));
  return (
    <details
      data-testid="forecast-spikes"
      className="rounded-2xl border border-[var(--border)] bg-[var(--card)] px-4 shadow-sm"
    >
      <summary className="flex min-h-[52px] cursor-pointer items-center text-base font-semibold tracking-tight">
        {SPIKES.title}
      </summary>
      <p className="text-sm text-[var(--muted)]">{SPIKES.help}</p>
      <ul className="divide-y divide-[var(--border)] pb-2">
        {spikes.map((s) => (
          <li key={s.startKey} className="py-3 text-sm">
            <p className="font-medium">{SPIKES.heading(s)}</p>
            <div aria-hidden className="mt-1.5 flex h-3 gap-0.5" style={{ width: `${(100 * s.jumpLb) / max}%` }}>
              {s.stuckLb > 0 && <span className="rounded-sm bg-[var(--accent)]" style={{ flex: s.stuckLb }} />}
              {s.transientLb > 0 && (
                <span
                  className="rounded-sm border border-[var(--accent)] bg-[var(--accent-soft)]"
                  style={{ flex: s.transientLb }}
                />
              )}
            </div>
            <p className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-xs">
              <span className="flex items-center gap-1.5">
                <span aria-hidden className="h-2.5 w-2.5 rounded-sm bg-[var(--accent)]" />
                {SPIKES.stayed(s.stuckLb)}
              </span>
              <span className="flex items-center gap-1.5">
                <span aria-hidden className="h-2.5 w-2.5 rounded-sm border border-[var(--accent)] bg-[var(--accent-soft)]" />
                {SPIKES.water(s.transientLb)}
              </span>
            </p>
            <p className="mt-0.5 text-xs text-[var(--muted)]">{SPIKES.back(s)}</p>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function ForecastInsights({ insights }: { insights: Insights }) {
  const own = insights ? backtestLines(insights.backtest) : [];
  return (
    <>
      {insights && insights.spikes.length > 0 && <Spikes spikes={insights.spikes} />}

      <Card title={TRUST.title} data-testid="forecast-trust">
        <p className="text-sm">{UI.rangeNote}</p>
        <details>
          <summary className={SUMMARY}>{TRUST.details}</summary>
          <ul className="list-disc space-y-2 pl-5 text-sm">
            {[TRUST.points[0], ...own, ...TRUST.points.slice(1)].map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p className="mt-4 text-sm font-medium">{TRUST.researchTitle}</p>
          <ul>
            {TRUST.research.map((r) => (
              <li key={r.href}>
                <a
                  href={r.href}
                  target="_blank"
                  rel="noreferrer"
                  className="flex min-h-[44px] items-center text-sm text-[var(--muted)]"
                >
                  <span>
                    <span className="text-[var(--accent)] underline">{r.name}</span>: {r.note}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </details>
      </Card>
    </>
  );
}
