import { calendarRange, formatDateInZone, majorToMinor } from "@datafest/core";
import type {
  AnalyticsStore,
  DailyRollupKind,
  DailyRollupMetrics,
  ImportRunRecord,
  ImportRunStats,
  ImportSource,
  IngestEventInput,
  UpsertDailyRollupInput,
  WebsiteRecord,
} from "@datafest/core";
import {
  createHttpError,
  requireCurrencyCode,
  sha256Hex,
  toArrayBuffer,
} from "./crypto";

function dateKeyBounds(
  dateKey: string,
  timezone: string,
): { startAt: number; endAtExclusive: number } {
  const bounds = calendarRange(dateKey, dateKey, timezone);
  return {
    startAt: Date.parse(bounds.startAt),
    endAtExclusive: Date.parse(bounds.endAt),
  };
}

function emptyImportMetrics(): DailyRollupMetrics {
  return {
    visitors: 0,
    newVisitors: 0,
    returningVisitors: 0,
    sessions: 0,
    pageviews: 0,
    bounces: 0,
    durationMsSum: 0,
    payments: 0,
    renewalPayments: 0,
    grossMinor: 0,
    refundsMinor: 0,
    renewalMinor: 0,
    renewalRefundsMinor: 0,
    adSpendMinor: 0,
    clicks: 0,
    impressions: 0,
    crawlerCount: 0,
  };
}

export type ExportPageFile = {
  path: string;
  sha256: string;
  kind: "rollups" | "events";
  rows: number;
};

export type ExportArchiveManifest = {
  version: number;
  domain: string;
  timezone: string;
  currency: string;
  startAt: number;
  endAtExclusive: number;
  pages: ExportPageFile[];
};

export type ImportRunResult = {
  importRunId: string | null;
  source: ImportSource;
  dryRun: boolean;
  status: "complete" | "incomplete" | "dry_run";
  stats: ImportRunStats;
};

async function initOrResumeRun(
  store: AnalyticsStore,
  input: {
    website: WebsiteRecord;
    source: ImportSource;
    startAt: number;
    endAtExclusive: number;
    manifestJson: string;
    checksumSha256: string;
    resumeRunId?: string;
    dryRun?: boolean;
  },
): Promise<{
  run: ImportRunRecord | null;
  cursor: Record<string, unknown>;
  stats: ImportRunStats;
}> {
  const initialStats: ImportRunStats = {
    pages: 0,
    rows: 0,
    events: 0,
    visitors: 0,
    duplicates: 0,
  };
  if (input.dryRun) {
    return { run: null, cursor: {}, stats: initialStats };
  }
  if (input.resumeRunId) {
    const existingList = await store.listImportRuns(input.website.websiteId);
    const existing = existingList.find((r) => r.id === input.resumeRunId);
    if (!existing) {
      throw createHttpError("Import run not found for resume.", 404, "import_run_not_found");
    }
    const cursor = JSON.parse(existing.cursorJson || "{}") as Record<string, unknown>;
    const stats = { ...initialStats, ...(JSON.parse(existing.statsJson || "{}") as Partial<ImportRunStats>) };
    const updated = await store.updateImportRun(existing.id, { status: "running", error: null });
    return { run: updated, cursor, stats };
  }
  const created = await store.createImportRun({
    websiteId: input.website.websiteId,
    source: input.source,
    startAt: input.startAt,
    endAtExclusive: input.endAtExclusive,
    timezone: input.website.timezone,
    manifestJson: input.manifestJson,
    cursorJson: JSON.stringify({ pageIndex: 0 }),
    checksumSha256: input.checksumSha256,
    statsJson: JSON.stringify(initialStats),
  });
  const running = await store.updateImportRun(created.id, { status: "running" });
  return { run: running, cursor: { pageIndex: 0 }, stats: initialStats };
}

export type JsonImportInput = {
  website: WebsiteRecord;
  manifest?: ExportArchiveManifest;
  readPage?: (pagePath: string) => Promise<string>;
  payloadJson?: string;
  payload?: unknown;
  currency?: string;
  resumeRunId?: string;
  dryRun?: boolean;
  maxPagesPerBatch?: number;
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function resolveRollupDateKey(
  raw: Record<string, unknown>,
  timezone: string,
  fallbackNowMs: number,
): string | null {
  const rawDate =
    asNonEmptyString(raw.dateKey) ??
    asNonEmptyString(raw.date) ??
    asNonEmptyString(raw.day);
  if (rawDate) {
    const candidate = rawDate.slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(candidate)) return candidate;
    return null;
  }
  const rawTs = asNonEmptyString(raw.timestamp);
  if (rawTs) {
    const parsedTs = Date.parse(rawTs);
    if (Number.isFinite(parsedTs)) {
      return formatDateInZone(parsedTs, timezone);
    }
    const candidate = rawTs.slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(candidate) ? candidate : null;
  }
  if (typeof raw.startAt === "number" && Number.isFinite(raw.startAt)) {
    return formatDateInZone(raw.startAt, timezone);
  }
  return formatDateInZone(fallbackNowMs, timezone);
}

function normalizeJsonRollupRow(
  raw: Record<string, unknown>,
  ctx: {
    defaultTimezone: string;
    defaultCurrency: string;
    siteCurrency: string;
    importRunId: string | null;
    updatedAt: number;
  },
): { rollup: UpsertDailyRollupInput; visitors: number } | null {
  const rowTz = asNonEmptyString(raw.timezone) ?? ctx.defaultTimezone;
  const dateKey = resolveRollupDateKey(raw, rowTz, ctx.updatedAt);
  if (!dateKey) return null;

  const fallbackBounds = dateKeyBounds(dateKey, rowTz);
  const startAt =
    typeof raw.startAt === "number" && Number.isFinite(raw.startAt)
      ? raw.startAt
      : fallbackBounds.startAt;
  const endAtExclusive =
    typeof raw.endAtExclusive === "number" && Number.isFinite(raw.endAtExclusive)
      ? raw.endAtExclusive
      : raw.startAt !== undefined
        ? startAt + 86_400_000
        : fallbackBounds.endAtExclusive;

  const archiveCurrency = requireCurrencyCode(
    asNonEmptyString(raw.currency) ?? ctx.defaultCurrency,
    ctx.defaultCurrency,
  );
  const hasStructuredMetrics = isPlainRecord(raw.metrics) || raw.kind !== undefined;
  const metricsObj = (isPlainRecord(raw.metrics) ? raw.metrics : raw) as Record<string, unknown>;

  const visitors = Number(metricsObj.visitors ?? 0) || 0;
  const sessions =
    Number(
      metricsObj.sessions ?? metricsObj.visits ?? (hasStructuredMetrics ? 0 : visitors),
    ) || 0;
  const newVisitors =
    metricsObj.newVisitors !== undefined
      ? Number(metricsObj.newVisitors) || 0
      : hasStructuredMetrics
        ? 0
        : visitors;
  const bounces =
    metricsObj.bounces !== undefined
      ? Number(metricsObj.bounces) || 0
      : metricsObj.bounce_rate !== undefined
        ? Math.round((sessions * (Number(metricsObj.bounce_rate) || 0)) / 100)
        : 0;
  const durationMsSum =
    metricsObj.durationMsSum !== undefined
      ? Number(metricsObj.durationMsSum) || 0
      : metricsObj.avg_session_duration !== undefined || metricsObj.visit_duration !== undefined
        ? Math.round(
            sessions *
              (Number(metricsObj.avg_session_duration ?? metricsObj.visit_duration) || 0) *
              1000,
          )
        : 0;
  const grossMinor =
    metricsObj.grossMinor !== undefined
      ? Number(metricsObj.grossMinor) || 0
      : metricsObj.revenue !== undefined
        ? majorToMinor(Number(metricsObj.revenue) || 0, archiveCurrency)
        : 0;

  const normalizedMetrics: DailyRollupMetrics = {
    ...emptyImportMetrics(),
    visitors,
    newVisitors,
    returningVisitors: Number(metricsObj.returningVisitors ?? 0) || 0,
    ...(typeof metricsObj.customers === "number" ? { customers: metricsObj.customers } : {}),
    sessions,
    pageviews: Number(metricsObj.pageviews ?? 0) || 0,
    ...(typeof metricsObj.events === "number" ? { events: metricsObj.events } : {}),
    bounces,
    durationMsSum,
    payments: Number(metricsObj.payments ?? 0) || 0,
    renewalPayments: Number(metricsObj.renewalPayments ?? 0) || 0,
    grossMinor,
    refundsMinor: Number(metricsObj.refundsMinor ?? 0) || 0,
    renewalMinor: Number(metricsObj.renewalMinor ?? 0) || 0,
    renewalRefundsMinor: Number(metricsObj.renewalRefundsMinor ?? 0) || 0,
    adSpendMinor: Number(metricsObj.adSpendMinor ?? 0) || 0,
    clicks: Number(metricsObj.clicks ?? 0) || 0,
    impressions: Number(metricsObj.impressions ?? 0) || 0,
    crawlerCount: Number(metricsObj.crawlerCount ?? 0) || 0,
  };

  const archiveJson = JSON.stringify(normalizedMetrics);
  return {
    visitors: normalizedMetrics.visitors,
    rollup: {
      kind: (raw.kind as DailyRollupKind) ?? "archive_period",
      dateKey,
      startDateKey: typeof raw.startDateKey === "string" ? raw.startDateKey : null,
      endDateKey: typeof raw.endDateKey === "string" ? raw.endDateKey : null,
      startAt,
      endAtExclusive,
      timezone: rowTz,
      siteCurrency: ctx.siteCurrency,
      archiveCurrency,
      archiveMetricsJson: archiveJson,
      dimensionKey: String(raw.dimensionKey ?? "all"),
      dimensionValue: String(raw.dimensionValue ?? "all"),
      shardIndex: Number(raw.shardIndex ?? 0),
      chunkIndex: Number(raw.chunkIndex ?? 0),
      metricsJson: archiveJson,
      importRunId: ctx.importRunId,
      updatedAt: ctx.updatedAt,
    },
  };
}

function normalizeJsonEventRow(
  r: Record<string, unknown>,
  website: WebsiteRecord,
  importRunId: string,
  pageIndex: number,
  rowIndex: number,
  fallbackNowMs: number,
): IngestEventInput {
  const occurredAtRaw =
    typeof r.occurredAt === "number" && Number.isFinite(r.occurredAt)
      ? r.occurredAt
      : typeof r.timestamp === "string" && Number.isFinite(Date.parse(r.timestamp))
        ? Date.parse(r.timestamp)
        : fallbackNowMs;
  const receivedAtRaw =
    typeof r.receivedAt === "number" && Number.isFinite(r.receivedAt)
      ? r.receivedAt
      : occurredAtRaw;
  const metadataJson =
    typeof r.metadataJson === "string"
      ? r.metadataJson
      : isPlainRecord(r.metadata)
        ? JSON.stringify(r.metadata)
        : null;
  const attributionJson =
    typeof r.attributionJson === "string"
      ? r.attributionJson
      : isPlainRecord(r.attribution)
        ? JSON.stringify(r.attribution)
        : null;
  const dimensionsJson =
    typeof r.dimensionsJson === "string"
      ? r.dimensionsJson
      : isPlainRecord(r.dimensions)
        ? JSON.stringify(r.dimensions)
        : null;
  return {
    eventKey: String(r.eventKey ?? `imp:${importRunId}:${pageIndex}:${rowIndex}`),
    kind: (r.kind as IngestEventInput["kind"]) ?? "pageview",
    name: typeof r.name === "string" ? r.name : null,
    occurredAt: occurredAtRaw,
    receivedAt: receivedAtRaw,
    visitorId:
      typeof r.visitorId === "string"
        ? r.visitorId
        : typeof r.datafest_visitor_id === "string"
          ? r.datafest_visitor_id
          : null,
    sessionId: typeof r.sessionId === "string" ? r.sessionId : null,
    hostname: typeof r.hostname === "string" ? r.hostname : website.domain,
    path: typeof r.path === "string" ? r.path : "/",
    referrer: typeof r.referrer === "string" ? r.referrer : null,
    channel: typeof r.channel === "string" ? r.channel : null,
    attributionJson,
    dimensionsJson,
    metadataJson,
    source: "import",
    importRunId,
  };
}

async function resolveJsonImportArchive(
  input: JsonImportInput,
  nowMs: number,
): Promise<{
  manifest: ExportArchiveManifest;
  readPage: (pagePath: string) => Promise<string>;
}> {
  if (input.manifest) {
    return {
      manifest: input.manifest,
      readPage: input.readPage ?? (async () => "[]"),
    };
  }

  let parsed: unknown;
  if (input.payload !== undefined) {
    parsed = input.payload;
  } else {
    const rawText = input.payloadJson?.trim() ?? "";
    if (!rawText) {
      throw createHttpError(
        "JSON import payload or manifest is required.",
        400,
        "invalid_import_payload",
      );
    }
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw createHttpError("Invalid JSON import payload.", 400, "invalid_json");
    }
  }

  if (isPlainRecord(parsed) && isPlainRecord(parsed.manifest) && Array.isArray(parsed.manifest.pages)) {
    const pagesMap = isPlainRecord(parsed.pages) ? parsed.pages : {};
    return {
      manifest: parsed.manifest as ExportArchiveManifest,
      readPage: async (pagePath) => {
        const entry = pagesMap[pagePath];
        return typeof entry === "string" ? entry : JSON.stringify(entry ?? []);
      },
    };
  }

  if (isPlainRecord(parsed) && Array.isArray(parsed.pages) && typeof parsed.version === "number") {
    return {
      manifest: parsed as ExportArchiveManifest,
      readPage: input.readPage ?? (async () => "[]"),
    };
  }

  let rawRollups: unknown[] = [];
  let rawEvents: unknown[] = [];
  let payloadCurrency: string | undefined;
  let payloadTimezone: string | undefined;
  let payloadDomain: string | undefined;

  if (Array.isArray(parsed)) {
    rawRollups = parsed;
  } else if (isPlainRecord(parsed)) {
    const metaObj = isPlainRecord(parsed.metadata) ? parsed.metadata : undefined;
    payloadCurrency = asNonEmptyString(parsed.currency) ?? asNonEmptyString(metaObj?.currency);
    payloadTimezone = asNonEmptyString(parsed.timezone) ?? asNonEmptyString(metaObj?.timezone);
    payloadDomain = asNonEmptyString(parsed.domain) ?? asNonEmptyString(metaObj?.domain);

    if (Array.isArray(parsed.timeseries)) {
      rawRollups = parsed.timeseries;
      rawEvents = Array.isArray(parsed.events) ? parsed.events : [];
    } else if (Array.isArray(parsed.data)) {
      rawRollups = parsed.data;
      rawEvents = Array.isArray(parsed.events) ? parsed.events : [];
    } else if (Array.isArray(parsed.rollups) || Array.isArray(parsed.events)) {
      rawRollups = Array.isArray(parsed.rollups) ? parsed.rollups : [];
      rawEvents = Array.isArray(parsed.events) ? parsed.events : [];
    } else {
      throw createHttpError(
        "JSON import payload must be an array of rollups or contain timeseries, rollups, events, or manifest.",
        400,
        "invalid_import_payload",
      );
    }
  } else {
    throw createHttpError(
      "JSON import payload must be an array or object.",
      400,
      "invalid_import_payload",
    );
  }

  const effectiveTimezone = payloadTimezone ?? input.website.timezone;
  const effectiveCurrency = requireCurrencyCode(
    input.currency ?? payloadCurrency ?? input.website.currency,
    "USD",
  );
  let minAt = Number.MAX_SAFE_INTEGER;
  let maxAt = 0;

  for (const row of rawRollups) {
    if (!isPlainRecord(row)) continue;
    const dateKey = resolveRollupDateKey(row, effectiveTimezone, nowMs);
    if (!dateKey) continue;
    const bounds = dateKeyBounds(dateKey, effectiveTimezone);
    const startAt =
      typeof row.startAt === "number" && Number.isFinite(row.startAt) ? row.startAt : bounds.startAt;
    const endAtExclusive =
      typeof row.endAtExclusive === "number" && Number.isFinite(row.endAtExclusive)
        ? row.endAtExclusive
        : bounds.endAtExclusive;
    minAt = Math.min(minAt, startAt);
    maxAt = Math.max(maxAt, endAtExclusive);
  }
  for (const row of rawEvents) {
    if (!isPlainRecord(row)) continue;
    const ts =
      typeof row.occurredAt === "number" && Number.isFinite(row.occurredAt)
        ? row.occurredAt
        : typeof row.timestamp === "string" && Number.isFinite(Date.parse(row.timestamp))
          ? Date.parse(row.timestamp)
          : undefined;
    if (ts !== undefined) {
      minAt = Math.min(minAt, ts);
      maxAt = Math.max(maxAt, ts + 1);
    }
  }

  const pageContents = new Map<string, string>();
  const pages: ExportPageFile[] = [];

  if (rawRollups.length > 0 || rawEvents.length === 0) {
    const rollupsJson = JSON.stringify(rawRollups);
    pageContents.set("rollups.json", rollupsJson);
    pages.push({
      path: "rollups.json",
      sha256: await sha256Hex(rollupsJson),
      kind: "rollups",
      rows: rawRollups.length,
    });
  }
  if (rawEvents.length > 0) {
    const eventsJson = JSON.stringify(rawEvents);
    pageContents.set("events.json", eventsJson);
    pages.push({
      path: "events.json",
      sha256: await sha256Hex(eventsJson),
      kind: "events",
      rows: rawEvents.length,
    });
  }

  const manifest: ExportArchiveManifest = {
    version: 1,
    domain: payloadDomain ?? input.website.domain,
    timezone: effectiveTimezone,
    currency: effectiveCurrency,
    startAt: minAt < Number.MAX_SAFE_INTEGER ? minAt : 0,
    endAtExclusive: maxAt > 0 ? maxAt : nowMs,
    pages,
  };

  return {
    manifest,
    readPage: async (pagePath) => pageContents.get(pagePath) ?? "[]",
  };
}

export async function runJsonImport(
  store: AnalyticsStore,
  input: JsonImportInput,
): Promise<ImportRunResult> {
  const now = Date.now();
  const { manifest, readPage } = await resolveJsonImportArchive(input, now);
  const manifestJson = JSON.stringify(manifest);
  const manifestHash = await sha256Hex(manifestJson);
  const { run, cursor, stats } = await initOrResumeRun(store, {
    website: input.website,
    source: "json",
    startAt: manifest.startAt,
    endAtExclusive: manifest.endAtExclusive,
    manifestJson,
    checksumSha256: manifestHash,
    resumeRunId: input.resumeRunId,
    dryRun: input.dryRun,
  });

  const startIndex = typeof cursor.pageIndex === "number" ? cursor.pageIndex : 0;
  const maxPages = input.maxPagesPerBatch ?? manifest.pages.length;
  const sourceCurrency = requireCurrencyCode(
    input.currency || manifest.currency || input.website.currency,
    "USD",
  );
  const siteCurrency = requireCurrencyCode(input.website.currency, "USD");
  const defaultTimezone = manifest.timezone || input.website.timezone;

  let processedNow = 0;
  let lastIndex = startIndex;

  try {
    for (let i = startIndex; i < manifest.pages.length; i++) {
      if (processedNow >= maxPages) break;
      const page = manifest.pages[i]!;
      const rawContent = await readPage(page.path);
      const actualSha = await sha256Hex(rawContent);
      if (page.sha256 && actualSha.toLowerCase() !== page.sha256.toLowerCase()) {
        throw createHttpError(
          `Archive checksum mismatch on page ${page.path}.`,
          400,
          "archive_checksum_mismatch",
        );
      }

      const parsed = JSON.parse(rawContent) as unknown;
      const rows = Array.isArray(parsed) ? parsed : [];
      stats.pages += 1;
      stats.rows += rows.length;

      if (page.kind === "rollups") {
        const rollups: UpsertDailyRollupInput[] = [];
        for (const raw of rows) {
          if (!isPlainRecord(raw)) continue;
          const normalized = normalizeJsonRollupRow(raw, {
            defaultTimezone,
            defaultCurrency: sourceCurrency,
            siteCurrency,
            importRunId: run?.id ?? null,
            updatedAt: now,
          });
          if (!normalized) continue;
          stats.visitors += normalized.visitors;
          rollups.push(normalized.rollup);
        }
        if (!input.dryRun && run) {
          for (let j = 0; j < rollups.length; j += 100) {
            await store.upsertDailyRollups(input.website.websiteId, rollups.slice(j, j + 100));
          }
        }
      } else if (page.kind === "events") {
        if (!input.dryRun && run) {
          const events = rows
            .filter(isPlainRecord)
            .map((r, idx) => normalizeJsonEventRow(r, input.website, run.id, i, idx, now));
          for (let j = 0; j < events.length; j += 100) {
            const res = await store.ingestBatch({
              websiteId: input.website.websiteId,
              events: events.slice(j, j + 100),
            });
            stats.events += res.accepted;
            stats.duplicates += res.duplicates;
          }
        }
      }

      if (!input.dryRun && run) {
        await store.updateImportRun(run.id, {
          cursorJson: JSON.stringify({ pageIndex: i + 1 }),
          statsJson: JSON.stringify(stats),
        });
      }
      lastIndex = i + 1;
      processedNow += 1;
    }

    const finished = lastIndex >= manifest.pages.length;
    if (!input.dryRun && run) {
      await store.updateImportRun(run.id, {
        status: finished ? "complete" : "incomplete",
        cursorJson: JSON.stringify({ pageIndex: lastIndex }),
        statsJson: JSON.stringify(stats),
        completedAt: finished ? Date.now() : undefined,
      });
    }
    return {
      importRunId: run?.id ?? null,
      source: "json",
      dryRun: Boolean(input.dryRun),
      status: input.dryRun ? "dry_run" : finished ? "complete" : "incomplete",
      stats,
    };
  } catch (err) {
    if (!input.dryRun && run) {
      await store.updateImportRun(run.id, {
        status: "failed",
        error: err instanceof Error ? err.message : "JSON import failed.",
        statsJson: JSON.stringify(stats),
      });
    }
    throw err;
  }
}

const MAX_ZIP_FILES = 500;
const MAX_ZIP_ENTRY_BYTES = 16 * 1024 * 1024;
const MAX_ZIP_TOTAL_BYTES = 64 * 1024 * 1024;

async function inflateDeflateRaw(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw createHttpError(
      "DecompressionStream is required to extract compressed Plausible ZIP exports.",
      500,
      "zip_decompression_unsupported",
    );
  }
  const ds = new DecompressionStream("deflate-raw");
  const reader = new Blob([toArrayBuffer(compressed)]).stream().pipeThrough(ds).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw createHttpError(
          "ZIP entry exceeds maximum decompressed size limit.",
          400,
          "zip_size_limit_exceeded",
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function extractZipTextFiles(zipBytes: Uint8Array): Promise<Map<string, string>> {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  let eocdOffset = -1;
  const minSearch = Math.max(0, zipBytes.length - 65557);
  for (let i = zipBytes.length - 22; i >= minSearch; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw createHttpError("Invalid ZIP archive: EOCD signature missing.", 400, "invalid_zip_archive");
  }
  const cdEntryCount = view.getUint16(eocdOffset + 10, true);
  if (cdEntryCount > MAX_ZIP_FILES) {
    throw createHttpError(
      `ZIP archive exceeds maximum limit of ${MAX_ZIP_FILES} entries.`,
      400,
      "zip_file_limit_exceeded",
    );
  }
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder();
  const files = new Map<string, string>();
  let pos = cdOffset;
  let totalBytes = 0;
  let fileCount = 0;

  for (let idx = 0; idx < cdEntryCount; idx++) {
    if (pos + 46 > zipBytes.length || view.getUint32(pos, true) !== 0x02014b50) {
      throw createHttpError("Invalid ZIP central directory entry.", 400, "invalid_zip_archive");
    }
    const method = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);
    const fileName = decoder.decode(zipBytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    if (fileName.endsWith("/")) continue;
    fileCount += 1;
    if (fileCount > MAX_ZIP_FILES) {
      throw createHttpError(
        `ZIP archive exceeds maximum limit of ${MAX_ZIP_FILES} files.`,
        400,
        "zip_file_limit_exceeded",
      );
    }
    if (
      localHeaderOffset + 30 > zipBytes.length ||
      view.getUint32(localHeaderOffset, true) !== 0x04034b50
    ) {
      throw createHttpError(`Invalid ZIP local header for ${fileName}.`, 400, "invalid_zip_archive");
    }
    const lhNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lhExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    if (dataStart > zipBytes.length || dataStart + compressedSize > zipBytes.length) {
      throw createHttpError(`Truncated ZIP entry for ${fileName}.`, 400, "invalid_zip_archive");
    }
    if (compressedSize > MAX_ZIP_ENTRY_BYTES || uncompressedSize > MAX_ZIP_ENTRY_BYTES) {
      throw createHttpError(
        `ZIP entry "${fileName}" exceeds maximum size limit.`,
        400,
        "zip_size_limit_exceeded",
      );
    }
    const remainingBudget = MAX_ZIP_TOTAL_BYTES - totalBytes;
    const entryLimit = Math.min(MAX_ZIP_ENTRY_BYTES, remainingBudget);
    const rawSlice = zipBytes.subarray(dataStart, dataStart + compressedSize);

    let inflated: Uint8Array;
    if (method === 0) {
      if (rawSlice.byteLength > entryLimit) {
        throw createHttpError(
          `ZIP entry "${fileName}" exceeds maximum size limit.`,
          400,
          "zip_size_limit_exceeded",
        );
      }
      inflated = rawSlice;
    } else if (method === 8) {
      inflated = await inflateDeflateRaw(rawSlice, entryLimit);
    } else {
      throw createHttpError(`Unsupported ZIP compression method ${method}.`, 400, "invalid_zip_archive");
    }
    totalBytes += inflated.byteLength;
    if (totalBytes > MAX_ZIP_TOTAL_BYTES) {
      throw createHttpError(
        "ZIP archive exceeds maximum total decompressed size limit.",
        400,
        "zip_size_limit_exceeded",
      );
    }
    files.set(fileName, decoder.decode(inflated));
  }
  return files;
}

export function parseCsvRecords(csvText: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i]!;
    if (inQuotes) {
      if (ch === "\"") {
        if (csvText[i + 1] === "\"") {
          cell += "\"";
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === "\"") {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && csvText[i + 1] === "\n") i += 1;
      row.push(cell);
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((c) => c.length > 0)) rows.push(row);
  }
  if (rows.length < 2) return [];
  const headers = rows[0]!.map((h) => h.trim());
  const out: Array<Record<string, string>> = [];
  for (let r = 1; r < rows.length; r++) {
    const vals = rows[r]!;
    const rec: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const key = headers[c]!;
      if (key) rec[key] = (vals[c] ?? "").trim();
    }
    out.push(rec);
  }
  return out;
}

export async function runPlausibleZipImport(
  store: AnalyticsStore,
  input: {
    website: WebsiteRecord;
    zipBytes: Uint8Array;
    currency?: string;
    dryRun?: boolean;
  },
): Promise<ImportRunResult> {
  const checksumSha256 = await sha256Hex(input.zipBytes);
  const files = await extractZipTextFiles(input.zipBytes);
  const siteCurrency = requireCurrencyCode(input.website.currency, "USD");
  const srcCurrency = requireCurrencyCode(input.currency ?? siteCurrency, siteCurrency);
  const fileNames = [...files.keys()].sort();
  const manifestJson = JSON.stringify({ files: fileNames });

  let minAt = Number.MAX_SAFE_INTEGER;
  let maxAt = 0;
  const rollups: UpsertDailyRollupInput[] = [];
  const now = Date.now();
  let totalVisitors = 0;
  let totalRows = 0;

  for (const [name, content] of files.entries()) {
    const baseName = name.split("/").pop()?.toLowerCase() ?? "";
    if (!baseName.endsWith(".csv")) continue;
    const records = parseCsvRecords(content);
    totalRows += records.length;

    if (baseName.includes("visitors") || baseName.includes("imported_visitors")) {
      for (const rec of records) {
        const dateKey = (rec.date ?? "").slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) continue;
        const { startAt, endAtExclusive } = dateKeyBounds(dateKey, input.website.timezone);
        minAt = Math.min(minAt, startAt);
        maxAt = Math.max(maxAt, endAtExclusive);
        const visitors = Number(rec.visitors ?? 0) || 0;
        const visits = Number(rec.visits ?? rec.sessions ?? visitors) || 0;
        const pageviews = Number(rec.pageviews ?? visits) || 0;
        const bounces = Number(rec.bounces ?? 0) || 0;
        const visitDur = Number(rec.visit_duration ?? rec.avg_session_duration ?? 0) || 0;
        totalVisitors += visitors;
        const metrics: DailyRollupMetrics = {
          ...emptyImportMetrics(),
          visitors,
          newVisitors: visitors,
          sessions: visits,
          pageviews,
          ...(rec.events !== undefined ? { events: Number(rec.events) || 0 } : {}),
          bounces,
          durationMsSum: Math.round(visits * visitDur * 1000),
        };
        const archiveJson = JSON.stringify(metrics);
        rollups.push({
          kind: "archive_period",
          dateKey,
          startAt,
          endAtExclusive,
          timezone: input.website.timezone,
          siteCurrency,
          archiveCurrency: srcCurrency,
          archiveMetricsJson: archiveJson,
          dimensionKey: "all",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: archiveJson,
          updatedAt: now,
        });
      }
    } else if (
      baseName.includes("pages") ||
      baseName.includes("sources") ||
      baseName.includes("countries") ||
      baseName.includes("devices") ||
      baseName.includes("browsers") ||
      baseName.includes("operating_systems")
    ) {
      const dimKey = baseName.includes("pages")
        ? "page"
        : baseName.includes("sources")
          ? "referrer"
          : baseName.includes("countries")
            ? "country"
            : baseName.includes("devices")
              ? "device"
              : baseName.includes("browsers")
                ? "browser"
                : "os";
      for (const rec of records) {
        const dateKey = (rec.date ?? formatDateInZone(now, input.website.timezone)).slice(0, 10);
        const { startAt, endAtExclusive } = dateKeyBounds(dateKey, input.website.timezone);
        minAt = Math.min(minAt, startAt);
        maxAt = Math.max(maxAt, endAtExclusive);
        const dimVal =
          rec.page ?? rec.source ?? rec.country ?? rec.device ?? rec.browser ?? rec.os ?? "(unknown)";
        const visitors = Number(rec.visitors ?? 0) || 0;
        const pageviews = Number(rec.pageviews ?? visitors) || 0;
        const metrics: DailyRollupMetrics = {
          ...emptyImportMetrics(),
          visitors,
          newVisitors: visitors,
          sessions: Number(rec.visits ?? visitors) || 0,
          pageviews,
          ...(rec.events !== undefined ? { events: Number(rec.events) || 0 } : {}),
        };
        const archiveJson = JSON.stringify(metrics);
        rollups.push({
          kind: "archive_breakdown",
          dateKey,
          startAt,
          endAtExclusive,
          timezone: input.website.timezone,
          siteCurrency,
          archiveCurrency: srcCurrency,
          archiveMetricsJson: archiveJson,
          dimensionKey: dimKey,
          dimensionValue: dimVal,
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: archiveJson,
          updatedAt: now,
        });
      }
    }
  }

  const startBound = minAt < Number.MAX_SAFE_INTEGER ? minAt : now - 86_400_000;
  const endBound = maxAt > 0 ? maxAt : now;
  const stats: ImportRunStats = {
    pages: fileNames.length,
    rows: totalRows,
    events: 0,
    visitors: totalVisitors,
    duplicates: 0,
  };

  if (input.dryRun) {
    return {
      importRunId: null,
      source: "plausible_zip",
      dryRun: true,
      status: "dry_run",
      stats,
    };
  }

  const { run } = await initOrResumeRun(store, {
    website: input.website,
    source: "plausible_zip",
    startAt: startBound,
    endAtExclusive: endBound,
    manifestJson,
    checksumSha256,
  });

  if (run) {
    const withRunId = rollups.map((r) => ({ ...r, importRunId: run.id }));
    for (let i = 0; i < withRunId.length; i += 100) {
      await store.upsertDailyRollups(input.website.websiteId, withRunId.slice(i, i + 100));
    }
    await store.updateImportRun(run.id, {
      status: "complete",
      statsJson: JSON.stringify(stats),
      cursorJson: JSON.stringify({ completed: true }),
      completedAt: Date.now(),
    });
  }

  return {
    importRunId: run?.id ?? null,
    source: "plausible_zip",
    dryRun: false,
    status: "complete",
    stats,
  };
}

export async function runCsvImport(
  store: AnalyticsStore,
  input: {
    website: WebsiteRecord;
    csvText: string;
    currency?: string;
    resumeRunId?: string;
    dryRun?: boolean;
  },
): Promise<ImportRunResult> {
  const checksumSha256 = await sha256Hex(input.csvText);
  const records = parseCsvRecords(input.csvText);
  const siteCurrency = requireCurrencyCode(input.website.currency, "USD");
  const srcCurrency = requireCurrencyCode(input.currency ?? siteCurrency, siteCurrency);
  const now = Date.now();

  const { run, cursor, stats } = await initOrResumeRun(store, {
    website: input.website,
    source: "csv",
    startAt: 0,
    endAtExclusive: now,
    manifestJson: JSON.stringify({ rowCount: records.length }),
    checksumSha256,
    resumeRunId: input.resumeRunId,
    dryRun: input.dryRun,
  });

  const offset = typeof cursor.rowIndex === "number" ? cursor.rowIndex : 0;
  const rollups: UpsertDailyRollupInput[] = [];
  stats.pages = 1;

  for (let i = offset; i < records.length; i++) {
    const rec = records[i]!;
    const dateKey = (rec.date ?? rec.day ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) continue;
    stats.rows += 1;
    const visitors = Number(rec.visitors ?? 0) || 0;
    const sessions = Number(rec.sessions ?? rec.visits ?? visitors) || 0;
    const pageviews = Number(rec.pageviews ?? sessions) || 0;
    const payments = Number(rec.payments ?? 0) || 0;
    const revMajor = Number(rec.revenue ?? 0) || 0;
    stats.visitors += visitors;
    const { startAt, endAtExclusive } = dateKeyBounds(dateKey, input.website.timezone);
    const metrics: DailyRollupMetrics = {
      ...emptyImportMetrics(),
      visitors,
      newVisitors: visitors,
      sessions,
      pageviews,
      ...(rec.events !== undefined ? { events: Number(rec.events) || 0 } : {}),
      payments,
      grossMinor: majorToMinor(revMajor, srcCurrency),
    };
    const archiveJson = JSON.stringify(metrics);
    rollups.push({
      kind: "archive_period",
      dateKey,
      startAt,
      endAtExclusive,
      timezone: input.website.timezone,
      siteCurrency,
      archiveCurrency: srcCurrency,
      archiveMetricsJson: archiveJson,
      dimensionKey: "all",
      dimensionValue: "all",
      shardIndex: 0,
      chunkIndex: 0,
      metricsJson: archiveJson,
      importRunId: run?.id ?? null,
      updatedAt: now,
    });
  }

  if (!input.dryRun && run) {
    for (let i = 0; i < rollups.length; i += 100) {
      await store.upsertDailyRollups(input.website.websiteId, rollups.slice(i, i + 100));
    }
    await store.updateImportRun(run.id, {
      status: "complete",
      cursorJson: JSON.stringify({ rowIndex: records.length }),
      statsJson: JSON.stringify(stats),
      completedAt: Date.now(),
    });
  }

  return {
    importRunId: run?.id ?? null,
    source: "csv",
    dryRun: Boolean(input.dryRun),
    status: input.dryRun ? "dry_run" : "complete",
    stats,
  };
}

export async function rollbackImportRun(
  store: AnalyticsStore,
  input: { websiteId: string; importRunId: string },
): Promise<{ deletedEvents: number; deletedRollups: number }> {
  const deleted = await store.deleteImportRunData(input.websiteId, input.importRunId);
  await store.updateImportRun(input.importRunId, {
    status: "incomplete",
    error: "Rolled back by operator.",
  });
  return deleted;
}
