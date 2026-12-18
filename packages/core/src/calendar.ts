import type { AnalyticsInterval, Period } from "./types";

export const DEFAULT_TIMEZONE = "UTC";
export const MAX_BUCKETS = 20_000;
const DAY_MS = 86_400_000;

export const PERIODS: readonly Period[] = [
  "Now",
  "Today",
  "Yesterday",
  "Last 7 days",
  "Last 30 days",
  "Last 24 hours",
  "Last 3 months",
  "Last 6 months",
  "Last 12 months",
  "Week to date",
  "Month to date",
  "Year to date",
  "All time",
  "Custom",
] as const;

export const DEFAULT_PINNED_PERIODS: readonly Period[] = [
  "Now",
  "Today",
  "Yesterday",
  "Last 7 days",
  "Last 30 days",
] as const;

export type CalendarWindow = {
  period: Period;
  from: string;
  through: string;
  startAt: string;
  endAt: string;
  timezone: string;
};

export function isValidTimeZone(timezone: string): boolean {
  if (!timezone || timezone.length > 100) return false;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function formatDateInZone(atMs: number, timezone = DEFAULT_TIMEZONE): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(atMs);
}

function shiftCalendarDate(date: string, deltaDays: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + deltaDays * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

function shiftCalendarMonth(date: string, deltaMonths: number): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  const originalDay = parsed.getUTCDate();
  parsed.setUTCDate(1);
  parsed.setUTCMonth(parsed.getUTCMonth() + deltaMonths);
  const lastDayOfMonth = new Date(
    Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth() + 1, 0),
  ).getUTCDate();
  parsed.setUTCDate(Math.min(lastDayOfMonth, originalDay));
  return parsed.toISOString().slice(0, 10);
}

export function calendarRange(
  from: string,
  through: string,
  timezone = DEFAULT_TIMEZONE,
): { startAt: string; endAt: string; timezone: string } {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  const midnight = (date: string): string => {
    if (!/^\d{4}-\d\d-\d\d$/.test(date)) {
      throw new Error("Choose valid calendar dates.");
    }
    const target = Date.parse(`${date}T00:00:00Z`);
    if (!Number.isFinite(target) || new Date(target).toISOString().slice(0, 10) !== date) {
      throw new Error("Choose valid calendar dates.");
    }
    let guess = target;
    for (let attempt = 0; attempt < 4; attempt++) {
      const parts = Object.fromEntries(
        format.formatToParts(guess).map((part) => [part.type, part.value]),
      );
      const represented = Date.UTC(
        Number(parts.year),
        Number(parts.month) - 1,
        Number(parts.day),
        Number(parts.hour),
        Number(parts.minute),
        Number(parts.second),
      );
      const offset = represented - guess;
      const next = target - offset;
      if (next === guess) return new Date(guess).toISOString();
      guess = next;
    }
    throw new Error("This calendar boundary does not exist in the selected timezone.");
  };

  const startAt = midnight(from);
  midnight(through);
  const nextDay = shiftCalendarDate(through, 1);
  const endAt = midnight(nextDay);
  if (Date.parse(startAt) >= Date.parse(endAt)) {
    throw new Error("The end date must follow the start date.");
  }
  return { startAt, endAt, timezone };
}

export function reportCalendar(
  request: { interval: AnalyticsInterval; timezone?: string; anchorAtStart?: boolean },
  start: number,
  end: number,
): { slots: number[]; index(time: number): number } {
  const timezone = request.timezone ?? DEFAULT_TIMEZONE;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
    throw new Error("Invalid report calendar range.");
  }
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  function civil(at: number): number {
    const parts = Object.fromEntries(
      format.formatToParts(at).map((part) => [part.type, part.value]),
    );
    return Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
      Number(parts.second),
    );
  }

  const offset = (at: number) => civil(at) - Math.floor(at / 1000) * 1000;
  const offsets = new Set<number>();
  const transitions: number[] = [];
  const from = start - 2 * DAY_MS;
  const until = end + 2 * DAY_MS;
  let previous = from;
  let prior = offset(from);
  offsets.add(prior);

  for (let probe = from + 6 * 3_600_000; probe <= until + 6 * 3_600_000; probe += 6 * 3_600_000) {
    const current = offset(probe);
    offsets.add(current);
    if (current !== prior) {
      let lo = previous;
      let hi = probe;
      while (hi - lo > 1000) {
        const mid = Math.floor((lo + hi) / 2000) * 1000;
        if (offset(mid) === prior) lo = mid;
        else hi = mid;
      }
      transitions.push(hi);
    }
    previous = probe;
    prior = current;
  }

  function floor(local: number): number {
    const date = new Date(local);
    if (request.interval === "minute") {
      date.setUTCSeconds(0, 0);
    } else if (request.interval === "hour") {
      date.setUTCMinutes(0, 0, 0);
    } else {
      date.setUTCHours(0, 0, 0, 0);
      if (request.interval === "week") {
        date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
      }
      if (request.interval === "month") {
        date.setUTCDate(1);
      }
    }
    return date.getTime();
  }

  function next(local: number): number {
    if (request.interval === "minute") return local + 60_000;
    if (request.interval === "hour") return local + 3_600_000;
    if (request.interval === "day") return local + DAY_MS;
    if (request.interval === "week") return local + 7 * DAY_MS;
    const date = new Date(local);
    if (request.anchorAtStart) {
      const targetDay = date.getUTCDate();
      date.setUTCMonth(date.getUTCMonth() + 2, 0);
      date.setUTCDate(Math.min(date.getUTCDate(), targetDay));
    } else {
      date.setUTCMonth(date.getUTCMonth() + 1);
    }
    return date.getTime();
  }

  const first = request.anchorAtStart ? civil(start) + (start % 1000) : floor(civil(start));
  const last = request.anchorAtStart ? civil(end - 1) + ((end - 1) % 1000) : floor(civil(end - 1));
  if (
    (request.interval === "minute" && (last - first) / 60_000 > MAX_BUCKETS) ||
    (request.interval === "hour" && (last - first) / 3_600_000 > MAX_BUCKETS)
  ) {
    throw new Error("Series exceeds 20,000 buckets; request a smaller window or larger interval.");
  }

  const starts = new Set<number>();
  const elapsedHour = Boolean(request.anchorAtStart && request.interval === "hour");
  if (elapsedHour) {
    for (let time = start; time < end; time += 3_600_000) {
      starts.add(time);
    }
  } else {
    for (let local = first; local <= last; local = next(local)) {
      const candidates = [...offsets].map((value) => local - value);
      const roots = candidates.filter((at) => civil(at) === local - (local % 1000));
      if (roots.length) {
        if (request.anchorAtStart) {
          starts.add(local === first ? start : Math.min(...roots));
        } else {
          for (const at of roots) starts.add(at);
        }
      } else if (!["hour", "minute"].includes(request.interval)) {
        const shifted = candidates
          .filter((at) => civil(at) >= local)
          .sort((a, b) => a - b)[0];
        if (shifted !== undefined) starts.add(shifted);
      }
    }
  }

  if (!request.anchorAtStart && ["hour", "minute"].includes(request.interval)) {
    for (const at of transitions) {
      if (at >= start - DAY_MS && at < end) starts.add(at);
    }
  }

  const ordered = [...starts].sort((a, b) => a - b);
  const atOrBefore = (time: number): number => {
    let lo = 0;
    let hi = ordered.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (ordered[mid] <= time) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  };

  const firstIndex = atOrBefore(start);
  const slots = ordered.slice(Math.max(0, firstIndex)).filter((at) => at < end);
  if (!slots.length || slots[0] > start || slots.length > MAX_BUCKETS) {
    throw new Error("Unable to build bounded calendar series.");
  }

  return {
    slots,
    index(time: number) {
      let lo = 0;
      let hi = slots.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (slots[mid] <= time) lo = mid + 1;
        else hi = mid;
      }
      return lo - 1;
    },
  };
}

export function parseBound(
  value: string,
  timezone = DEFAULT_TIMEZONE,
  inclusiveEnd = false,
): number {
  if (/^\d{4}-\d\d-\d\d$/.test(value)) {
    const bounds = calendarRange(value, value, timezone);
    return Date.parse(inclusiveEnd ? bounds.endAt : bounds.startAt);
  }
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) {
    throw new Error("Use a calendar date or an ISO timestamp with timezone.");
  }
  const time = Date.parse(value);
  if (
    !Number.isFinite(time) ||
    new Date(`${value.slice(0, 10)}T00:00:00Z`).toISOString().slice(0, 10) !== value.slice(0, 10)
  ) {
    throw new Error("Invalid timestamp.");
  }
  return time + (inclusiveEnd ? 1 : 0);
}

export function resolvePeriodWindow(
  period: Period,
  timezone = DEFAULT_TIMEZONE,
  opts?: {
    nowMs?: number;
    firstObservedAt?: number | null;
    from?: string;
    through?: string;
    maxDays?: number;
  },
): CalendarWindow {
  const now = opts?.nowMs ?? Date.now();
  const maxDays = opts?.maxDays ?? 366;

  if (period === "Now" || period === "Last 24 hours") {
    const start = now - (period === "Now" ? 1_800_000 : DAY_MS);
    return {
      period,
      startAt: new Date(start).toISOString(),
      endAt: new Date(now).toISOString(),
      timezone,
      from: formatDateInZone(start, timezone),
      through: formatDateInZone(now - 1, timezone),
    };
  }

  const today = formatDateInZone(now, timezone);
  let from = today;
  let through = today;

  switch (period) {
    case "Today":
      break;
    case "Yesterday":
      from = through = shiftCalendarDate(today, -1);
      break;
    case "Last 7 days":
      from = shiftCalendarDate(today, -6);
      break;
    case "Last 30 days":
      from = shiftCalendarDate(today, -29);
      break;
    case "Last 3 months":
      from = shiftCalendarDate(shiftCalendarMonth(today, -3), 1);
      break;
    case "Last 6 months":
      from = shiftCalendarDate(shiftCalendarMonth(today, -6), 1);
      break;
    case "Last 12 months":
      from = shiftCalendarDate(shiftCalendarMonth(today, -12), 1);
      break;
    case "Week to date": {
      const parsed = new Date(`${today}T00:00:00Z`);
      from = shiftCalendarDate(today, -((parsed.getUTCDay() + 6) % 7));
      break;
    }
    case "Month to date":
      from = `${today.slice(0, 8)}01`;
      break;
    case "Year to date":
      from = `${today.slice(0, 4)}-01-01`;
      break;
    case "All time":
      if (opts?.firstObservedAt == null) {
        throw new Error("Collection has no recorded start.");
      }
      from = formatDateInZone(opts.firstObservedAt, timezone);
      break;
    case "Custom":
      if (!opts?.from || !opts?.through) {
        throw new Error("Custom period requires from and through dates.");
      }
      from = opts.from;
      through = opts.through;
      break;
  }

  const range = calendarRange(from, through, timezone);
  if (period !== "All time" && Date.parse(range.endAt) - Date.parse(range.startAt) > maxDays * DAY_MS) {
    throw new Error(`Choose a period of up to ${maxDays} days.`);
  }
  return { ...range, period, from, through };
}

export function shiftWindow(window: CalendarWindow, direction: -1 | 1): CalendarWindow {
  const start = Date.parse(window.startAt);
  const end = Date.parse(window.endAt);
  const whole = calendarRange(window.from, window.through, window.timezone);
  if (
    window.period === "All time" ||
    whole.startAt !== window.startAt ||
    whole.endAt !== window.endAt
  ) {
    const diff = direction * (end - start);
    const nextStart = start + diff;
    const nextEnd = end + diff;
    return {
      period: "Custom",
      startAt: new Date(nextStart).toISOString(),
      endAt: new Date(nextEnd).toISOString(),
      timezone: window.timezone,
      from: formatDateInZone(nextStart, window.timezone),
      through: formatDateInZone(nextEnd - 1, window.timezone),
    };
  }
  const days = 1 + Math.round((Date.parse(window.through) - Date.parse(window.from)) / DAY_MS);
  return resolvePeriodWindow("Custom", window.timezone, {
    from: shiftCalendarDate(window.from, days * direction),
    through: shiftCalendarDate(window.through, days * direction),
  });
}

export function availableIntervalsForWindow(window: {
  period: Period;
  startAt: string;
  endAt: string;
}): AnalyticsInterval[] {
  if (window.period === "Now") return ["minute"];
  if (
    window.period === "All time" ||
    window.period === "Last 6 months" ||
    window.period === "Last 12 months"
  ) {
    return ["week", "month"];
  }
  if (window.period === "Last 3 months") return ["day", "week", "month"];
  const duration = Date.parse(window.endAt) - Date.parse(window.startAt);
  if (duration <= 3_600_000 && window.period === "Custom") return ["minute", "hour"];
  if (duration <= 25 * 3_600_000) return ["hour"];
  if (duration <= 7 * DAY_MS + 3_600_000) return ["hour", "day"];
  if (duration <= 32 * DAY_MS) return ["day", "week"];
  if (duration <= 100 * DAY_MS) return ["day", "week", "month"];
  return ["week", "month"];
}
