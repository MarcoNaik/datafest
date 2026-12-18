import { anyApi, cronJobs } from "convex/server";

const crons = cronJobs();

crons.interval(
  "datafest compact dirty rollups",
  { hours: 1 },
  anyApi.datafest.compactDirtyRollups,
  {},
);

crons.interval(
  "datafest purge expired auth sessions",
  { hours: 6 },
  anyApi.datafest.purgeExpiredAuthSessionsInternal,
  {},
);

crons.weekly(
  "datafest weekly reports",
  { dayOfWeek: "monday", hourUTC: 8, minuteUTC: 0 },
  anyApi.datafest.runScheduledReports,
  { kind: "weekly_report" },
);

export default crons;
