import { ForecastView } from "@/components/forecast/ForecastView";
import { loadForecastPageData } from "@/lib/forecast-data";

export const dynamic = "force-dynamic";

export default async function ForecastPage() {
  return <ForecastView data={await loadForecastPageData()} />;
}
