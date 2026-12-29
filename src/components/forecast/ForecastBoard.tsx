"use client";

// The form with its live result, and save or replace. The simulation runs in
// the browser on the fit the server sent; only a new start day or body-fat
// reading needs the server again.
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/Card";
import { WeightChart } from "@/components/WeightChart";
import { ForecastForm } from "@/components/forecast/ForecastForm";
import { useForecastNotice } from "@/components/forecast/ForecastNotice";
import { ForecastCautions, ForecastOutlookView } from "@/components/forecast/ForecastOutlookView";
import { TwoTapButton } from "@/components/forecast/TwoTapButton";
import { refitWeightForecast, saveWeightForecast } from "@/lib/forecast-actions";
import { PAGE, UI, errorCopy, goalSentence } from "@/lib/forecast-copy";
import {
  goalError,
  initialFields,
  milestoneList,
  parseForecastForm,
  parseReference,
  previewOverlay,
  previewText,
  projectGoal,
  projectMilestone,
  type FormStrings,
  type PreviewRequest,
} from "@/lib/forecast-form-core";
import type { ForecastFormData, ForecastHistory, MilestoneDays } from "@/lib/forecast-types";
import { LOW_KCAL } from "@/lib/weight-forecast-core";

const TYPING_PAUSE_MS = 250;
const REFIT_PAUSE_MS = 600;

const fitKeyOf = (asOf: string, ref: { bodyFatPct: number; weightLb: number } | null) =>
  `${asOf}|${ref ? `${ref.bodyFatPct}|${ref.weightLb}` : ""}`;

function useDebounced<T>(value: T, ms: number): T | null {
  const [settled, setSettled] = useState<T | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

export function ForecastBoard({
  history,
  form,
  activeSummary,
}: {
  history: ForecastHistory;
  form: ForecastFormData;
  activeSummary: { id: string; startLabel: string } | null;
}) {
  const router = useRouter();
  const notify = useForecastNotice();
  const [fields, setFields] = useState<FormStrings>(() => initialFields(form));
  const [fitted, setFitted] = useState(() => ({
    data: form,
    key: fitKeyOf(form.todayKey, form.defaults.reference),
  }));
  const [fitError, setFitError] = useState<{ key: string; message: string } | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();
  const { data } = fitted;

  const patch = (change: Partial<FormStrings>) => {
    setSaveError(null);
    notify("");
    setFields((f) => ({ ...f, ...change }));
  };

  // A new start day or a complete (or cleared) body-fat pair needs a new fit.
  const reference = parseReference(fields);
  const asOf = fields.asOf || form.todayKey;
  const wantedKey = reference === undefined ? fitted.key : fitKeyOf(asOf, reference);
  const stale = wantedKey !== fitted.key;
  const latestKey = useRef(wantedKey);

  useEffect(() => {
    latestKey.current = wantedKey;
    if (!stale) return;
    const timer = setTimeout(async () => {
      const [day, pct, weight] = wantedKey.split("|");
      const fail = (message: string) => setFitError({ key: wantedKey, message });
      try {
        const result = await refitWeightForecast({
          asOf: day,
          ...(pct ? { refBodyFatPct: Number(pct), refWeightLb: Number(weight) } : {}),
        });
        if (latestKey.current !== wantedKey) return; // a newer change is on its way
        if (!result.ok) return fail(errorCopy(result, false));
        setFitError(null);
        setFitted({ data: result.form, key: wantedKey });
      } catch {
        if (latestKey.current === wantedKey) {
          fail(errorCopy({ ok: false, code: "unavailable", message: "" }, false));
        }
      }
    }, REFIT_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [wantedKey, stale]);

  // Simulate once typing pauses; nothing runs during server render or hydration.
  const parsed = useMemo(() => parseForecastForm(fields), [fields]);
  const requestJson = parsed.ok
    ? JSON.stringify({ ...parsed.req, dailyKcal: parsed.dailyKcal })
    : "";
  const settledJson = useDebounced(requestJson, TYPING_PAUSE_MS);
  const request = useMemo<PreviewRequest | null>(
    () => (settledJson ? (JSON.parse(settledJson) as PreviewRequest) : null),
    [settledJson],
  );

  const tooHigh = request ? goalError(data, request.goalWeightLb) : null;
  const projection = useMemo(
    () => (request && !goalError(data, request.goalWeightLb) ? projectGoal(data, request) : null),
    [data, request],
  );
  const overlay = useMemo(
    () => (request && projection ? previewOverlay(data, history, request, projection) : null),
    [data, history, request, projection],
  );

  // Milestones are one simulation each: run them one per task so typing stays smooth.
  const [steps, setSteps] = useState<{ for: unknown; list: MilestoneDays[] } | null>(null);
  useEffect(() => {
    if (!request || !projection) return;
    const weights = milestoneList(data, request);
    const list: MilestoneDays[] = [];
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      const lb = weights[list.length];
      list.push(
        lb === request.goalWeightLb
          ? { lb, ...projection.goalDays }
          : projectMilestone(data, request, lb),
      );
      if (list.length === weights.length) setSteps({ for: projection, list });
      else timer = setTimeout(next, 0);
    };
    timer = setTimeout(next, 0);
    return () => clearTimeout(timer);
  }, [data, request, projection]);
  const milestones = steps && steps.for === projection ? steps.list : null;

  const outlook = useMemo(
    () =>
      request && projection
        ? previewText(data, history, request, projection, milestones ?? [])
        : null,
    [data, history, request, projection, milestones],
  );

  const failedFit = fitError && fitError.key === wantedKey ? fitError.message : null;
  const waiting = parsed.ok && (requestJson !== settledJson || (stale && !failedFit));
  const hint = !parsed.ok ? parsed.hint : waiting ? null : tooHigh;
  const show = parsed.ok && !tooHigh && !failedFit && outlook !== null;
  const lowKcal = parsed.ok && parsed.dailyKcal < LOW_KCAL;
  const canSave = show && !waiting && !lowKcal && !saving;

  function save() {
    if (!parsed.ok || !canSave) return;
    setSaveError(null);
    notify("");
    startSaving(async () => {
      try {
        const result = await saveWeightForecast({ ...parsed.req, asOf: data.startKey });
        if (!result.ok) return setSaveError(errorCopy(result, !!activeSummary));
        notify(result.replacedId ? UI.replaced : UI.saved(result.startLabel));
        router.refresh();
      } catch {
        setSaveError(errorCopy({ ok: false, code: "save_failed", message: "" }, !!activeSummary));
      }
    });
  }

  const past = data.startKey < data.todayKey && data.weighInsAfterStart > 0;
  const saveButton =
    "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]!";

  return (
    <>
      <Card title={activeSummary ? undefined : PAGE.newTitle} data-testid="forecast-board">
        <ForecastForm
          fields={fields}
          invalid={parsed.ok ? null : parsed.field}
          onChange={patch}
          todayKey={form.todayKey}
          bigDayKcal={data.fit.bigDayKcal}
          recentAverage={
            form.defaults.kcalSource === "recent" && fields.kcal === String(form.defaults.dailyKcal)
          }
          macroKcal={fields.mode === "macros" && parsed.ok ? parsed.dailyKcal : null}
        />
        {past && (
          <p className="mt-2 text-xs text-[var(--muted)]">
            {UI.pastStart(data.startLabel, data.weighInsAfterStart)}
          </p>
        )}

        <div role="status" className="mt-3 space-y-2 border-t border-[var(--border)] pt-3" data-testid="forecast-result">
          {failedFit ? (
            <p className="text-sm">{failedFit}</p>
          ) : hint ? (
            <p className="text-sm text-[var(--muted)]">{hint}</p>
          ) : show && outlook ? (
            <div className={`space-y-2 ${waiting ? "opacity-50" : ""}`}>
              <ForecastCautions outlook={outlook} />
              <p className="text-lg font-semibold leading-snug">
                {goalSentence(outlook.goalWeightLb, outlook.goalWindow)}
              </p>
            </div>
          ) : (
            <p className="text-sm text-[var(--muted)]">{PAGE.updating}</p>
          )}
        </div>

        {parsed.ok && !tooHigh && (
          <div className="mt-3 space-y-2">
            {/* Under 1,200 the caution above already says why Save is off. */}
            {!lowKcal && (
              <p className="text-sm text-[var(--muted)]">
                {activeSummary ? UI.replaceNote(activeSummary.startLabel) : UI.locks}
              </p>
            )}
            {activeSummary ? (
              <TwoTapButton
                data-testid="forecast-save"
                label={saving ? PAGE.saving : UI.replace}
                armLabel={UI.replaceArm}
                disabled={!canSave}
                onConfirm={save}
                className={saveButton}
              />
            ) : (
              <button
                type="button"
                data-testid="forecast-save"
                disabled={!canSave}
                onClick={save}
                className={`min-h-[44px] w-full rounded-lg border px-4 py-2 font-medium touch-manipulation disabled:opacity-50 ${saveButton}`}
              >
                {saving ? PAGE.saving : UI.save}
              </button>
            )}
            {saveError && (
              <p role="alert" className="text-sm">
                {saveError}
              </p>
            )}
          </div>
        )}
      </Card>

      {show && outlook && overlay && (
        <div className="space-y-4" data-testid="forecast-preview">
          <Card title={PAGE.result}>
            <WeightChart data={[]} forecast={overlay} />
          </Card>
          <ForecastOutlookView
            outlook={outlook}
            bodyFatNow={projection?.bodyFat?.nowPct ?? null}
            milestonesPending={milestones === null}
          />
        </div>
      )}
    </>
  );
}
