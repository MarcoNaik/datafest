import { AdminFrame } from "./components/AdminFrame";
import { AnalyticsClient } from "./components/analytics/AnalyticsClient";

export default function HomePage() {
  return (
    <AdminFrame layoutVariant="dashboard">
      <AnalyticsClient />
    </AdminFrame>
  );
}
