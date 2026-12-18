import {
  isValidTimeZone,
  validateFunnelSteps,
} from "@datafest/core";
import type { FunnelStep } from "@datafest/core";
import { createHttpError, randomUuid, requireCurrencyCode } from "./crypto";
import { queryFunnelWithFx, rescaleWebsiteCurrency } from "./fx";
import {
  assertPermission,
  authenticateBearerToken,
  handleAuthorizedError,
  jsonByteLength,
  parseAnalyticsFiltersFromUrl,
  parseCurrencyParam,
  parseJsonRecord,
  parseRestWindow,
  parseTimezoneParam,
  readJsonBody,
  resolveAuthorizedWebsiteForToken,
  sanitizeNoSecretsResponse,
  withRateLimit,
  type EngineContext,
  type ResolvedBearerAuth,
} from "./routerShared";

const MAX_MGMT_INPUT_BYTES = 128 * 1024;
const MAX_MGMT_OUTPUT_BYTES = 1024 * 1024;
const MGMT_TIMEOUT_MS = 35_000;

function assertManagementToken(auth: ResolvedBearerAuth): void {
  if (auth.tokenType !== "management") {
    throw Object.assign(
      createHttpError("Management API requires a dfst_m_ management token.", 403, "forbidden"),
      { rateLimit: auth.rateLimit },
    );
  }
}

function slugifyName(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "funnel"
  );
}

function mgmtResponse(auth: ResolvedBearerAuth, payload: unknown, status = 200): Response {
  const clean = sanitizeNoSecretsResponse(payload);
  if (jsonByteLength(clean) > MAX_MGMT_OUTPUT_BYTES) {
    throw Object.assign(
      createHttpError("Management response exceeds 1 MiB budget.", 413, "response_too_large"),
      { rateLimit: auth.rateLimit },
    );
  }
  return withRateLimit(auth, clean, status);
}

async function withMgmtTimeout<T>(work: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(),
      new Promise<T>((_, reject) => {
        timer = setTimeout(
          () => reject(createHttpError("Management operation timed out.", 504, "timeout")),
          MGMT_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function handleManagementRestApi(
  ctx: EngineContext,
  req: Request,
  url: URL,
): Promise<Response | null> {
  if (!url.pathname.startsWith("/api/v1/management/websites/")) {
    return null;
  }

  const rest = url.pathname.slice("/api/v1/management/websites/".length);
  const slashIdx = rest.indexOf("/");
  if (slashIdx <= 0) return null;
  const siteId = decodeURIComponent(rest.slice(0, slashIdx)).trim();
  const tail = rest.slice(slashIdx + 1);
  const method = req.method;

  return withMgmtTimeout(async () => {
    try {
      const auth = await authenticateBearerToken(ctx, req);
      assertManagementToken(auth);

      if (tail === "access" && method === "GET") {
        assertPermission(auth, "websites:read");
        const { website, role } = await resolveAuthorizedWebsiteForToken(ctx, auth, siteId, {
          allowSiteKey: false,
        });
        return mgmtResponse(auth, {
          status: "success",
          data: {
            websiteId: website.websiteId,
            domain: website.domain,
            role,
            permissions: [...auth.permissions],
            preferencesRevision: website.preferencesRevision,
          },
        });
      }

      if (tail === "settings" && (method === "GET" || method === "PUT")) {
        assertPermission(auth, method === "GET" ? "settings:read" : "settings:write");
        const { website } = await resolveAuthorizedWebsiteForToken(ctx, auth, siteId, {
          allowSiteKey: false,
          minRole: method === "GET" ? "viewer" : "owner",
        });

        if (method === "GET") {
          return mgmtResponse(auth, {
            status: "success",
            data: {
              websiteId: website.websiteId,
              domain: website.domain,
              name: website.name ?? null,
              timezone: website.timezone,
              currency: website.currency,
              kpi: website.kpi ?? null,
              kpiColorScheme: website.kpiColorScheme,
              revenueMetric: website.revenueMetric,
              includeRenewalRevenue: website.includeRenewalRevenue,
              isCookieless: website.isCookieless,
              isAttackModeEnabled: website.isAttackModeEnabled,
              isAllHostnamesAllowed: website.isAllHostnamesAllowed,
              allowedHostnames: JSON.parse(website.allowedHostnamesJson || "[]"),
              exclusions: parseJsonRecord(website.exclusionsJson),
              mentionKeywords: JSON.parse(website.mentionKeywordsJson || "[]"),
              preferencesRevision: website.preferencesRevision,
            },
          });
        }

        const body = await readJsonBody<Record<string, unknown>>(req, {
          maxBytes: MAX_MGMT_INPUT_BYTES,
          rejectDuplicateKeys: true,
        });
        const expectedRev =
          typeof body.expectedRevision === "number" ? body.expectedRevision : undefined;
        if (expectedRev !== undefined && expectedRev !== website.preferencesRevision) {
          throw Object.assign(
            createHttpError("Settings revision conflict.", 409, "revision_conflict"),
            { rateLimit: auth.rateLimit },
          );
        }

        const patch: Record<string, unknown> = {};
        if ("name" in body) patch.name = typeof body.name === "string" ? body.name.trim() : null;
        if (typeof body.timezone === "string") {
          if (!isValidTimeZone(body.timezone)) {
            throw createHttpError(`Invalid timezone "${body.timezone}".`, 400, "invalid_timezone");
          }
          patch.timezone = body.timezone;
        }
        if (typeof body.isCookieless === "boolean") patch.isCookieless = body.isCookieless;
        if (typeof body.isAttackModeEnabled === "boolean") {
          patch.isAttackModeEnabled = body.isAttackModeEnabled;
        }
        if (typeof body.isAllHostnamesAllowed === "boolean") {
          patch.isAllHostnamesAllowed = body.isAllHostnamesAllowed;
        }
        if (Array.isArray(body.allowedHostnames)) {
          patch.allowedHostnamesJson = JSON.stringify(body.allowedHostnames);
        }
        if (typeof body.revenueMetric === "string") {
          if (body.revenueMetric !== "gross" && body.revenueMetric !== "net") {
            throw createHttpError("revenueMetric must be 'gross' or 'net'.", 400, "bad_request");
          }
          patch.revenueMetric = body.revenueMetric;
        }
        if (typeof body.includeRenewalRevenue === "boolean") {
          patch.includeRenewalRevenue = body.includeRenewalRevenue;
        }

        let activeWebsite = website;
        let nextExpectedRev = expectedRev;
        if (typeof body.currency === "string") {
          const nextCur = requireCurrencyCode(body.currency);
          if (nextCur !== website.currency) {
            const rescaled = await rescaleWebsiteCurrency(ctx.store, {
              websiteId: website.websiteId,
              nextCurrency: nextCur,
              expectedRevision: expectedRev,
              fxProvider: ctx.deps.fxRates,
              nowMs: ctx.nowMs(),
            });
            activeWebsite = rescaled.website;
            nextExpectedRev = rescaled.website.preferencesRevision;
          }
        }

        const updated =
          Object.keys(patch).length > 0
            ? await ctx.store.updateWebsite(website.websiteId, patch, nextExpectedRev)
            : activeWebsite;
        return mgmtResponse(auth, {
          status: "success",
          data: {
            websiteId: updated.websiteId,
            domain: updated.domain,
            name: updated.name ?? null,
            timezone: updated.timezone,
            currency: updated.currency,
            preferencesRevision: updated.preferencesRevision,
          },
        });
      }

      if (tail === "funnels" && (method === "GET" || method === "POST")) {
        assertPermission(auth, method === "GET" ? "funnels:read" : "funnels:write");
        const { website } = await resolveAuthorizedWebsiteForToken(ctx, auth, siteId, {
          allowSiteKey: false,
          minRole: method === "GET" ? "viewer" : "member",
        });

        if (method === "GET") {
          const funnels = (await ctx.store.listFunnels(website.websiteId)).filter((f) => f.active);
          return mgmtResponse(auth, {
            status: "success",
            data: funnels.map((f) => ({
              id: f.funnelId,
              name: f.name,
              slug: f.slug,
              steps: JSON.parse(f.stepsJson || "[]"),
              sortOrder: f.sortOrder,
              createdAt: f.createdAt,
              updatedAt: f.updatedAt,
            })),
          });
        }

        const body = await readJsonBody<Record<string, unknown>>(req, {
          maxBytes: MAX_MGMT_INPUT_BYTES,
          rejectDuplicateKeys: true,
        });
        const name = typeof body.name === "string" ? body.name.trim() : "";
        if (!name || name.length > 100) {
          throw createHttpError("Funnel name must be 1..100 characters.", 400, "invalid_funnel_name");
        }
        const existing = (await ctx.store.listFunnels(website.websiteId)).filter((f) => f.active);
        if (existing.some((f) => f.name.toLowerCase() === name.toLowerCase())) {
          throw Object.assign(
            createHttpError("A funnel with this name already exists.", 409, "duplicate_funnel_name"),
            { rateLimit: auth.rateLimit },
          );
        }
        const steps = validateFunnelSteps(body.steps, {
          minSteps: 2,
          maxSteps: 20,
          allowOutbound: true,
        });
        const funnelId =
          typeof body.funnelId === "string" && body.funnelId.trim()
            ? body.funnelId.trim()
            : randomUuid();
        const saved = await ctx.store.saveFunnel({
          websiteId: website.websiteId,
          funnelId,
          name,
          slug: slugifyName(name),
          stepsJson: JSON.stringify(steps),
          sortOrder: existing.length,
          active: true,
        });
        await ctx.store.updateWebsite(website.websiteId, {});
        return mgmtResponse(
          auth,
          {
            status: "success",
            data: { id: saved.funnelId, name: saved.name, slug: saved.slug, steps },
          },
          201,
        );
      }

      if (tail.startsWith("funnels/")) {
        const funnelTail = tail.slice("funnels/".length);
        const parts = funnelTail.split("/");
        const funnelId = decodeURIComponent(parts[0] ?? "").trim();
        const isResults = parts[1] === "results" && parts.length === 2;
        if (!funnelId) return null;

        if (isResults && method === "GET") {
          assertPermission(auth, "analytics:read");
          const { website } = await resolveAuthorizedWebsiteForToken(ctx, auth, siteId, {
            allowSiteKey: false,
          });
          const funnels = await ctx.store.listFunnels(website.websiteId);
          const funnel = funnels.find(
            (f) => f.active && (f.funnelId === funnelId || f.id === funnelId),
          );
          if (!funnel) {
            throw Object.assign(createHttpError("Funnel not found or inactive.", 404, "not_found"), {
              rateLimit: auth.rateLimit,
            });
          }
          const tz = parseTimezoneParam(url.searchParams.get("timezone"), website.timezone);
          const currency = parseCurrencyParam(url.searchParams.get("currency"), website.currency);
          const win = parseRestWindow(url, tz, ctx.nowMs(), {
            maxDays: 3660,
            allowOmittedBoth: true,
          });
          const steps = JSON.parse(funnel.stepsJson || "[]") as FunnelStep[];
          const filters = parseAnalyticsFiltersFromUrl(url);
          const result = await queryFunnelWithFx(
            ctx.store,
            {
              websiteId: website.websiteId,
              funnelId: funnel.funnelId,
              steps,
              startAt: win.startAt,
              endAtExclusive: win.endAtExclusive,
              timezone: tz,
              currency,
              filters: filters.length > 0 ? filters : undefined,
            },
            ctx.deps.fxRates,
          );
          return mgmtResponse(auth, {
            status: "success",
            data: {
              funnel: { id: funnel.funnelId, name: funnel.name, slug: funnel.slug, steps },
              metrics: result,
            },
          });
        }

        if (parts.length === 1 && (method === "GET" || method === "PUT" || method === "DELETE")) {
          assertPermission(auth, method === "GET" ? "funnels:read" : "funnels:write");
          const { website } = await resolveAuthorizedWebsiteForToken(ctx, auth, siteId, {
            allowSiteKey: false,
            minRole: method === "GET" ? "viewer" : "member",
          });
          const all = await ctx.store.listFunnels(website.websiteId);
          const target = all.find(
            (f) => f.active && (f.funnelId === funnelId || f.id === funnelId),
          );
          if (!target) {
            throw Object.assign(createHttpError("Funnel not found or inactive.", 404, "not_found"), {
              rateLimit: auth.rateLimit,
            });
          }
          if (method === "GET") {
            return mgmtResponse(auth, {
              status: "success",
              data: {
                id: target.funnelId,
                name: target.name,
                slug: target.slug,
                steps: JSON.parse(target.stepsJson || "[]"),
              },
            });
          }
          if (method === "PUT") {
            const body = await readJsonBody<Record<string, unknown>>(req, {
              maxBytes: MAX_MGMT_INPUT_BYTES,
              rejectDuplicateKeys: true,
            });
            const nextName =
              typeof body.name === "string" && body.name.trim() ? body.name.trim() : target.name;
            if (
              all.some(
                (f) =>
                  f.active &&
                  f.funnelId !== target.funnelId &&
                  f.name.toLowerCase() === nextName.toLowerCase(),
              )
            ) {
              throw Object.assign(
                createHttpError("A funnel with this name already exists.", 409, "duplicate_funnel_name"),
                { rateLimit: auth.rateLimit },
              );
            }
            const nextSteps =
              body.steps !== undefined
                ? validateFunnelSteps(body.steps, {
                    minSteps: 2,
                    maxSteps: 20,
                    allowOutbound: true,
                  })
                : (JSON.parse(target.stepsJson || "[]") as FunnelStep[]);
            const saved = await ctx.store.saveFunnel({
              websiteId: website.websiteId,
              funnelId: target.funnelId,
              name: nextName,
              slug: slugifyName(nextName),
              stepsJson: JSON.stringify(nextSteps),
              sortOrder: target.sortOrder,
              active: true,
            });
            await ctx.store.updateWebsite(website.websiteId, {});
            return mgmtResponse(auth, {
              status: "success",
              data: { id: saved.funnelId, name: saved.name, slug: saved.slug, steps: nextSteps },
            });
          }
          if (method === "DELETE") {
            await ctx.store.deleteFunnel(website.websiteId, target.funnelId);
            await ctx.store.updateWebsite(website.websiteId, {});
            return mgmtResponse(auth, {
              status: "success",
              data: { deleted: true, funnelId: target.funnelId },
            });
          }
        }
      }

      return null;
    } catch (err) {
      return handleAuthorizedError(err);
    }
  });
}
