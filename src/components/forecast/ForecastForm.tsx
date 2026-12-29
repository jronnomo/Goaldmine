"use client";

// The inputs. Controlled by ForecastBoard; no submit button, results are live.
import type { ReactNode } from "react";
import { PAGE } from "@/lib/forecast-copy";
import { LIMITS } from "@/lib/forecast-types";
import type { FormStrings } from "@/lib/forecast-form-core";

const INPUT =
  "w-full min-w-0 min-h-[44px] rounded-lg border border-[var(--border)] bg-transparent px-3 py-2 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]";

function Field({
  label,
  help,
  children,
}: {
  label: string;
  help?: string;
  children: ReactNode;
}) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-sm text-[var(--muted)]">{label}</span>
      {children}
      {help && <span className="mt-1 block text-xs text-[var(--muted)]">{help}</span>}
    </label>
  );
}

export function ForecastForm({
  fields,
  invalid,
  onChange,
  todayKey,
  bigDayKcal,
  recentAverage,
  macroKcal,
}: {
  fields: FormStrings;
  invalid: keyof FormStrings | null;
  onChange: (patch: Partial<FormStrings>) => void;
  todayKey: string;
  bigDayKcal: number;
  /** True while the calories shown are the logged average. */
  recentAverage: boolean;
  macroKcal: number | null;
}) {
  const number = (key: "goal" | "kcal" | "protein" | "carbs" | "fat" | "bodyFat" | "bodyFatWeight") => (
    <input
      type="text"
      inputMode="decimal"
      autoComplete="off"
      name={key}
      value={fields[key]}
      aria-invalid={invalid === key && fields[key] !== ""}
      onChange={(e) => onChange({ [key]: e.target.value })}
      className={INPUT}
    />
  );

  return (
    <form onSubmit={(e) => e.preventDefault()} className="space-y-3" data-testid="forecast-form">
      <Field label={PAGE.goalLabel}>{number("goal")}</Field>

      <div className="grid grid-cols-2 overflow-hidden rounded-lg border border-[var(--border)]" role="group" aria-label="How to enter your intake">
        {(["kcal", "macros"] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            aria-pressed={fields.mode === mode}
            onClick={() => onChange({ mode })}
            className={`min-h-[44px] text-sm font-medium touch-manipulation ${
              fields.mode === mode ? "bg-[var(--accent)] text-[var(--accent-fg)]!" : "text-[var(--muted)]!"
            }`}
          >
            {mode === "kcal" ? PAGE.modeKcal : PAGE.modeMacros}
          </button>
        ))}
      </div>

      {fields.mode === "kcal" ? (
        <Field label={PAGE.kcalLabel} help={recentAverage ? PAGE.recent : undefined}>
          {number("kcal")}
        </Field>
      ) : (
        <div>
          <div className="grid grid-cols-3 gap-2">
            <Field label={PAGE.protein}>{number("protein")}</Field>
            <Field label={PAGE.carbs}>{number("carbs")}</Field>
            <Field label={PAGE.fat}>{number("fat")}</Field>
          </div>
          {macroKcal !== null && <p className="mt-1 text-xs text-[var(--muted)]">{PAGE.macroTotal(macroKcal)}</p>}
        </div>
      )}

      <details>
        <summary className="flex min-h-[44px] cursor-pointer items-center text-sm text-[var(--accent)]">
          {PAGE.more}
        </summary>
        <div className="space-y-3 pt-1">
          <div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm text-[var(--muted)]">{PAGE.bigDays}</span>
              <span className="flex shrink-0 items-center gap-1">
                {[-1, 1].map((step) => (
                  <button
                    key={step}
                    type="button"
                    aria-label={step < 0 ? "One fewer big day" : "One more big day"}
                    disabled={
                      step < 0
                        ? fields.bigDays <= LIMITS.bigDaysPerMonth[0]
                        : fields.bigDays >= LIMITS.bigDaysPerMonth[1]
                    }
                    onClick={() => onChange({ bigDays: fields.bigDays + step })}
                    className={`h-11 w-11 rounded-lg border border-[var(--border)] text-lg touch-manipulation disabled:opacity-40 ${step > 0 ? "order-3" : "order-1"}`}
                  >
                    {step < 0 ? "−" : "+"}
                  </button>
                ))}
                <output className="order-2 w-8 text-center font-semibold tabular-nums">{fields.bigDays}</output>
              </span>
            </div>
            <p className="mt-1 text-xs text-[var(--muted)]">{PAGE.bigDaysHelp(bigDayKcal)}</p>
          </div>
          <div>
            <div className="grid grid-cols-2 gap-2">
              <Field label={PAGE.bodyFat}>{number("bodyFat")}</Field>
              <Field label={PAGE.bodyFatWeight}>{number("bodyFatWeight")}</Field>
            </div>
            <p className="mt-1 text-xs text-[var(--muted)]">{PAGE.bodyFatHelp}</p>
          </div>
          <Field label={PAGE.milestones}>
            <input
              type="text"
              autoComplete="off"
              name="milestones"
              value={fields.milestones}
              onChange={(e) => onChange({ milestones: e.target.value })}
              className={INPUT}
            />
          </Field>
          <Field label={PAGE.asOf}>
            <input
              type="date"
              name="asOf"
              max={todayKey}
              value={fields.asOf}
              onChange={(e) => onChange({ asOf: e.target.value })}
              className={`${INPUT} appearance-none`}
            />
          </Field>
        </div>
      </details>
    </form>
  );
}
