import Link from "next/link";
import { Card } from "@/components/Card";
import { WeightChart } from "@/components/WeightChart";
import { ForecastLinkRow } from "@/components/forecast/ForecastLinkRow";
import { loadForecastChartSlot } from "@/lib/forecast-data";
import { getDb } from "@/lib/db";
import { USER_TZ } from "@/lib/calendar-core";

// Labels are formatted SERVER-side in USER_TZ and handed to WeightChart, the
// same escape hatch BodyCompositionCard uses — a client-side
// toLocaleDateString(undefined, …) resolves locale/TZ differently at SSR
// (UTC on Vercel) than at hydration.
const labelFmt = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: USER_TZ,
});

export const dynamic = "force-dynamic";

export default async function HistoryPage() {
  const db = await getDb();
  const [workouts, weighIns, forecast] = await Promise.all([
    db.workout.findMany({
      where: { status: { not: "planned" } },
      orderBy: { startedAt: "desc" },
      take: 50,
      include: { exercises: { select: { id: true } } },
    }),
    // Deliberately UNBOUNDED: the chart offers an "All" range, and any `take`
    // here silently turns that into "the last N". One small row per weigh-in.
    db.measurement.findMany({
      where: { weightLb: { not: null } },
      orderBy: [{ date: "asc" }, { id: "asc" }],
      select: { date: true, weightLb: true },
    }),
    loadForecastChartSlot("now"),
  ]);

  return (
    <div className="max-w-md mx-auto p-4 space-y-4">
      <header className="pt-2 flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">History</h1>
        <Link
          href="/import"
          className="text-xs rounded-full border border-[var(--border)] px-2.5 py-1 text-[var(--muted)] hover:text-foreground"
        >
          + Import
        </Link>
      </header>

      <Card title="Weight trend">
        {weighIns.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">No measurements yet. Log your first weight from the Log tab below.</p>
        ) : (
          <>
            <WeightChart
              data={weighIns.map((m) => ({
                date: m.date.toISOString(),
                weight: m.weightLb!,
                label: labelFmt.format(m.date),
              }))}
              forecast={forecast.overlay}
            />
            <ForecastLinkRow link={forecast.link} />
          </>
        )}
      </Card>

      <Card title="Workouts">
        {workouts.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">
            No workouts logged yet.{" "}
            <Link href="/import" className="text-[var(--accent)]">
              Import one
            </Link>
            .
          </p>
        ) : (
          <ul className="divide-y divide-[var(--border)]">
            {workouts.map((w) => {
              const isSkipped = w.status === "skipped";
              return (
                <li key={w.id}>
                  <Link
                    href={`/workouts/${w.id}`}
                    className="flex items-center justify-between py-3 gap-2"
                  >
                    <div>
                      <p className={`font-medium${isSkipped ? " text-[var(--muted)]" : ""}`}>
                        {w.title ?? "Workout"}
                        {isSkipped && (
                          <span className="ml-2 text-xs rounded-full px-2 py-0.5 border border-[var(--border)] text-[var(--muted)]">
                            Skipped
                          </span>
                        )}
                      </p>
                      <p className="text-xs text-[var(--muted)]">
                        {new Date(w.startedAt).toLocaleString()}
                        {w.source ? ` · ${w.source}` : ""}
                      </p>
                    </div>
                    <span className="text-sm text-[var(--muted)]">
                      {w.exercises.length} ex
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
