// The whole /forecast page for a given load result. Server component.
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { WeightChart } from "@/components/WeightChart";
import { ForecastArchive } from "@/components/forecast/ForecastArchive";
import { ForecastBoard } from "@/components/forecast/ForecastBoard";
import { ForecastInsights } from "@/components/forecast/ForecastInsights";
import { ForecastNeeds } from "@/components/forecast/ForecastNeeds";
import { ForecastNoticeHost } from "@/components/forecast/ForecastNotice";
import { ForecastOutlookView } from "@/components/forecast/ForecastOutlookView";
import { ForecastStatusBlock } from "@/components/forecast/ForecastStatusBlock";
import { LazyDetails } from "@/components/forecast/LazyDetails";
import { PAGE, UI } from "@/lib/forecast-copy";
import type { ForecastPageData } from "@/lib/forecast-types";

function Body({ data }: { data: ForecastPageData }) {
  if (data.state !== "ok") {
    const none = data.state === "no_data";
    return (
      <Card>
        <EmptyState
          data-testid={`forecast-${data.state}`}
          title={none ? UI.noDataTitle : UI.unavailableTitle}
          body={none ? UI.noDataBody : UI.unavailableBody}
        />
      </Card>
    );
  }

  const { active, form, history, reasons, insights } = data;
  const board = form && (
    <ForecastBoard
      key={active?.saved.id ?? "new"}
      history={history}
      form={form}
      activeSummary={active ? { id: active.saved.id, startLabel: active.saved.startLabel } : null}
    />
  );

  if (!active) {
    return (
      <>
        {board ?? <ForecastNeeds reasons={reasons} />}
        <ForecastInsights insights={insights} />
      </>
    );
  }

  return (
    <>
      <ForecastStatusBlock active={active} />
      <Card>
        <WeightChart data={[]} forecast={active.overlay} />
      </Card>
      <ForecastOutlookView outlook={active.outlook} />
      <ForecastInsights insights={insights} />
      {!board && <ForecastNeeds reasons={reasons} />}
      <LazyDetails key={active.saved.id} title={PAGE.change} data-testid="forecast-change">
        {board}
        <ForecastArchive id={active.saved.id} />
      </LazyDetails>
    </>
  );
}

export function ForecastView({ data }: { data: ForecastPageData }) {
  return (
    <div className="max-w-md mx-auto p-4 space-y-4">
      <header className="pt-2">
        <h1 className="text-2xl font-semibold tracking-tight">{PAGE.title}</h1>
        <p className="mt-0.5 text-xs text-[var(--muted)]">{PAGE.subtitle}</p>
      </header>
      <ForecastNoticeHost>
        <Body data={data} />
      </ForecastNoticeHost>
    </div>
  );
}
