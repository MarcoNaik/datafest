import {
  convertMinorWithRate,
  formatDateInZone,
  majorToMinor,
  normalizeMentionKeywords,
} from "@datafest/core";
import type {
  AnalyticsStore,
  DailyRollupMetrics,
  ExternalSourceProviderId,
  FxRateProvider,
  IntegrationConnectionRecord,
  UpsertDailyRollupInput,
  WebsiteRecord,
} from "@datafest/core";
import {
  createHttpError,
  decryptSecretWithAad,
  encryptSecretWithAad,
  integrationAad,
  requireCurrencyCode,
  signRs256Jwt,
  type EncryptionKeyRing,
  type FetchLike,
} from "./crypto";

function emptyConnectorMetrics(): DailyRollupMetrics {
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

function validateSourceCredentials(
  provider: ExternalSourceProviderId,
  credentials: Record<string, string>,
): void {
  if (provider === "gsc") {
    const hasSa = Boolean(credentials.clientEmail && credentials.privateKey);
    const hasToken = Boolean(credentials.accessToken);
    if ((!hasSa && !hasToken) || !credentials.siteUrl) {
      throw createHttpError(
        "Google Search Console requires siteUrl and service account (clientEmail, privateKey) or accessToken.",
        400,
        "invalid_credentials",
      );
    }
    return;
  }
  if (provider === "meta_ads") {
    const actId = (credentials.adAccountId ?? "").trim().replace(/^act_/, "");
    if (!credentials.accessToken || !/^\d+$/.test(actId)) {
      throw createHttpError(
        "Meta Ads requires accessToken and numeric adAccountId.",
        400,
        "invalid_credentials",
      );
    }
    return;
  }
  if (provider === "github") {
    const repo = (credentials.repo ?? "").trim();
    if (!credentials.token || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
      throw createHttpError(
        "GitHub requires token and repo (owner/name).",
        400,
        "invalid_credentials",
      );
    }
    return;
  }
  if (provider === "x") {
    if (!credentials.bearerToken) {
      throw createHttpError("X connector requires bearerToken.", 400, "invalid_credentials");
    }
    return;
  }
  if (provider === "reddit") {
    if (!credentials.accessToken && !(credentials.clientId && credentials.clientSecret)) {
      throw createHttpError(
        "Reddit connector requires accessToken or clientId + clientSecret.",
        400,
        "invalid_credentials",
      );
    }
  }
}

export async function connectSourceIntegration(input: {
  store: AnalyticsStore;
  websiteId: string;
  provider: ExternalSourceProviderId;
  credentials: Record<string, string>;
  config?: Record<string, unknown>;
  keyRing: EncryptionKeyRing;
}): Promise<IntegrationConnectionRecord> {
  validateSourceCredentials(input.provider, input.credentials);
  const encrypted = await encryptSecretWithAad(
    JSON.stringify(input.credentials),
    integrationAad(input.websiteId, input.provider),
    input.keyRing,
  );
  return input.store.upsertIntegrationConnection({
    websiteId: input.websiteId,
    provider: input.provider,
    category: "source",
    connected: true,
    credentialsEncryptedJson: encrypted,
    configJson: input.config ? JSON.stringify(input.config) : null,
    lastSyncStatus: "pending",
    lastSyncError: null,
  });
}

async function resolveGscAccessToken(
  creds: Record<string, string>,
  fetchFn: FetchLike,
  nowMs: number,
): Promise<string> {
  if (creds.accessToken) return creds.accessToken;
  const nowSec = Math.floor(nowMs / 1000);
  const assertion = await signRs256Jwt(
    {
      iss: creds.clientEmail,
      scope: "https://www.googleapis.com/auth/webmasters.readonly",
      aud: "https://oauth2.googleapis.com/token",
      iat: nowSec,
      exp: nowSec + 3600,
    },
    creds.privateKey!,
    creds.privateKeyId,
  );
  const form = new URLSearchParams();
  form.set("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer");
  form.set("assertion", assertion);
  const res = await fetchFn("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
    redirect: "error",
  });
  if (!res.ok) {
    throw createHttpError(`Google OAuth token exchange failed (${res.status}).`, 502, "gsc_auth_error");
  }
  const data = (await res.json()) as { access_token?: string };
  if (!data.access_token) {
    throw createHttpError("Google OAuth token response missing access_token.", 502, "gsc_auth_error");
  }
  return data.access_token;
}

export async function syncSourceIntegration(input: {
  store: AnalyticsStore;
  website: WebsiteRecord;
  provider: ExternalSourceProviderId;
  keyRing: EncryptionKeyRing;
  fxProvider?: FxRateProvider;
  fetchFn?: FetchLike;
  startDate?: string;
  endDate?: string;
  nowMs?: number;
}): Promise<{ synced: number; provider: ExternalSourceProviderId }> {
  const fetchFn: FetchLike = input.fetchFn ?? fetch;
  const now = input.nowMs ?? Date.now();
  const conn = await input.store.getIntegrationConnection(input.website.websiteId, input.provider);
  if (!conn || !conn.connected) {
    throw createHttpError(`Integration ${input.provider} is not connected.`, 404, "integration_not_connected");
  }

  let creds: Record<string, string>;
  try {
    const plain = await decryptSecretWithAad(
      conn.credentialsEncryptedJson,
      integrationAad(input.website.websiteId, input.provider),
      input.keyRing,
    );
    creds = JSON.parse(plain) as Record<string, string>;
  } catch (err) {
    await input.store.upsertIntegrationConnection({
      websiteId: input.website.websiteId,
      provider: input.provider,
      category: "source",
      connected: conn.connected,
      credentialsEncryptedJson: conn.credentialsEncryptedJson,
      configJson: conn.configJson,
      lastSyncedAt: now,
      lastSyncStatus: "error",
      lastSyncError: err instanceof Error ? err.message : "Failed to decrypt credentials.",
    });
    throw err;
  }

  const endDate = input.endDate ?? formatDateInZone(now, input.website.timezone);
  const startDate =
    input.startDate ?? formatDateInZone(now - 30 * 86_400_000, input.website.timezone);

  try {
    let synced = 0;

    if (input.provider === "gsc") {
      const accessToken = await resolveGscAccessToken(creds, fetchFn, now);
      const encodedSite = encodeURIComponent(creds.siteUrl!);
      const res = await fetchFn(
        `https://www.googleapis.com/webmasters/v3/sites/${encodedSite}/searchAnalytics/query`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${accessToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            startDate,
            endDate,
            dimensions: ["date", "page", "query"],
            rowLimit: 500,
          }),
          redirect: "error",
        },
      );
      if (!res.ok) {
        throw createHttpError(`GSC query failed (${res.status}).`, 502, "gsc_sync_error");
      }
      const data = (await res.json()) as {
        rows?: Array<{ keys?: string[]; clicks?: number; impressions?: number; position?: number }>;
      };
      const rollups: UpsertDailyRollupInput[] = [];
      for (const row of data.rows ?? []) {
        const [dateKey, page, query] = row.keys ?? [];
        if (!dateKey || !query) continue;
        const dayStart = Date.parse(`${dateKey}T00:00:00.000Z`);
        const metrics: DailyRollupMetrics & { position?: number } = {
          ...emptyConnectorMetrics(),
          clicks: Math.round(row.clicks ?? 0),
          impressions: Math.round(row.impressions ?? 0),
          position: typeof row.position === "number" ? row.position : 0,
        };
        rollups.push({
          kind: "search_day",
          dateKey,
          startAt: dayStart,
          endAtExclusive: dayStart + 86_400_000,
          timezone: input.website.timezone,
          siteCurrency: requireCurrencyCode(input.website.currency, "USD"),
          dimensionKey: page || "/",
          dimensionValue: query,
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify(metrics),
          updatedAt: now,
        });
      }
      for (let i = 0; i < rollups.length; i += 100) {
        await input.store.upsertDailyRollups(input.website.websiteId, rollups.slice(i, i + 100));
      }
      synced = rollups.length;
    } else if (input.provider === "meta_ads") {
      const actId = creds.adAccountId!.trim().replace(/^act_/, "");
      if (!/^\d+$/.test(actId)) {
        throw createHttpError("Meta Ads adAccountId must be numeric.", 400, "invalid_credentials");
      }
      const url = new URL(`https://graph.facebook.com/v19.0/act_${actId}/insights`);
      url.searchParams.set("fields", "campaign_id,campaign_name,spend,clicks,impressions,account_currency,date_start");
      url.searchParams.set("level", "campaign");
      url.searchParams.set("time_increment", "1");
      url.searchParams.set("time_range", JSON.stringify({ since: startDate, until: endDate }));
      url.searchParams.set("access_token", creds.accessToken!);
      const res = await fetchFn(url.toString(), { redirect: "error" });
      if (!res.ok) {
        throw createHttpError(`Meta Ads sync failed (${res.status}).`, 502, "meta_sync_error");
      }
      const json = (await res.json()) as {
        data?: Array<{
          campaign_id?: string;
          spend?: string;
          clicks?: string;
          impressions?: string;
          account_currency?: string;
          date_start?: string;
        }>;
      };
      const siteCurrency = requireCurrencyCode(input.website.currency, "USD");
      const rollups: UpsertDailyRollupInput[] = [];
      for (const item of json.data ?? []) {
        const dateKey = item.date_start;
        if (!dateKey) continue;
        const srcCur = requireCurrencyCode(item.account_currency ?? siteCurrency, siteCurrency);
        const spendNum = Number.parseFloat(item.spend ?? "0");
        const rawSpendMinor = majorToMinor(Number.isFinite(spendNum) ? spendNum : 0, srcCur);
        let siteSpendMinor = rawSpendMinor;
        const dayStart = Date.parse(`${dateKey}T00:00:00.000Z`);
        if (srcCur !== siteCurrency && input.fxProvider) {
          const fx = await input.fxProvider.getRate({
            fromCurrency: srcCur,
            toCurrency: siteCurrency,
            atMs: dayStart + 43_200_000,
          });
          siteSpendMinor = convertMinorWithRate(rawSpendMinor, srcCur, siteCurrency, fx.rateMicros);
        }
        const archiveMetrics: DailyRollupMetrics = {
          ...emptyConnectorMetrics(),
          adSpendMinor: rawSpendMinor,
          clicks: Number.parseInt(item.clicks ?? "0", 10) || 0,
          impressions: Number.parseInt(item.impressions ?? "0", 10) || 0,
        };
        const siteMetrics: DailyRollupMetrics = {
          ...archiveMetrics,
          adSpendMinor: siteSpendMinor,
        };
        rollups.push({
          kind: "roas_day",
          dateKey,
          startAt: dayStart,
          endAtExclusive: dayStart + 86_400_000,
          timezone: input.website.timezone,
          siteCurrency,
          archiveCurrency: srcCur,
          archiveMetricsJson: JSON.stringify(archiveMetrics),
          dimensionKey: "campaign",
          dimensionValue: item.campaign_id ?? "default",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify(siteMetrics),
          updatedAt: now,
        });
      }
      for (let i = 0; i < rollups.length; i += 100) {
        await input.store.upsertDailyRollups(input.website.websiteId, rollups.slice(i, i + 100));
      }
      synced = rollups.length;
    } else if (input.provider === "github") {
      const repo = creds.repo!.trim();
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
        throw createHttpError("GitHub repo must match owner/name.", 400, "invalid_credentials");
      }
      const res = await fetchFn(`https://api.github.com/repos/${repo}/commits?per_page=30`, {
        headers: {
          authorization: `Bearer ${creds.token!}`,
          accept: "application/vnd.github+json",
          "user-agent": "DataFest-Connector/1.0",
        },
        redirect: "error",
      });
      if (!res.ok) {
        throw createHttpError(`GitHub commits sync failed (${res.status}).`, 502, "github_sync_error");
      }
      const commits = (await res.json()) as Array<{
        sha?: string;
        html_url?: string;
        commit?: { message?: string; author?: { name?: string; date?: string } };
      }>;
      for (const c of commits) {
        if (!c.sha) continue;
        const msg = (c.commit?.message ?? "Commit").split("\n")[0]!.slice(0, 500);
        const ts = c.commit?.author?.date ? Date.parse(c.commit.author.date) : now;
        await input.store.upsertNoteIdempotent({
          websiteId: input.website.websiteId,
          authorUserId: input.website.ownerUserId,
          authorName: c.commit?.author?.name ?? "GitHub",
          source: "github",
          externalId: c.sha,
          externalUrl: c.html_url ?? null,
          timestamp: Number.isFinite(ts) ? ts : now,
          text: msg,
          idempotencyKey: `github:${repo}:${c.sha}`,
        });
        synced += 1;
      }
    } else if (input.provider === "x" || input.provider === "reddit") {
      let extraKeywords: string[] = [];
      try {
        const parsedKw = JSON.parse(input.website.mentionKeywordsJson || "[]");
        if (Array.isArray(parsedKw)) {
          extraKeywords = parsedKw.filter((k): k is string => typeof k === "string");
        }
      } catch {
        extraKeywords = [];
      }
      const keywords = normalizeMentionKeywords([input.website.domain, ...extraKeywords]) ?? [
        input.website.domain,
      ];
      const queryStr = keywords.slice(0, 5).map((k) => `"${k}"`).join(" OR ") || input.website.domain;
      if (input.provider === "x") {
        const url = new URL("https://api.twitter.com/2/tweets/search/recent");
        url.searchParams.set("query", `${queryStr} -is:retweet`);
        url.searchParams.set("max_results", "25");
        url.searchParams.set("tweet.fields", "created_at,author_id,public_metrics");
        const res = await fetchFn(url.toString(), {
          headers: { authorization: `Bearer ${creds.bearerToken!}` },
          redirect: "error",
        });
        if (!res.ok) {
          throw createHttpError(`X mentions sync failed (${res.status}).`, 502, "x_sync_error");
        }
        const json = (await res.json()) as {
          data?: Array<{
            id: string;
            text: string;
            created_at?: string;
            author_id?: string;
            public_metrics?: { like_count?: number; reply_count?: number };
          }>;
        };
        for (const tweet of json.data ?? []) {
          const ts = tweet.created_at ? Date.parse(tweet.created_at) : now;
          await input.store.upsertNoteIdempotent({
            websiteId: input.website.websiteId,
            authorUserId: input.website.ownerUserId,
            source: "x",
            externalId: tweet.id,
            externalUrl: `https://x.com/i/web/status/${tweet.id}`,
            timestamp: Number.isFinite(ts) ? ts : now,
            text: tweet.text.slice(0, 1000),
            idempotencyKey: `x:${tweet.id}`,
            metadataJson: JSON.stringify({
              authorHandle: tweet.author_id ?? null,
              score: tweet.public_metrics?.like_count ?? 0,
              commentsCount: tweet.public_metrics?.reply_count ?? 0,
              relevant: true,
            }),
          });
          synced += 1;
        }
      } else {
        const headers: Record<string, string> = { "user-agent": "DataFest-Connector/1.0" };
        if (creds.accessToken) headers.authorization = `Bearer ${creds.accessToken}`;
        const endpoint = creds.accessToken
          ? "https://oauth.reddit.com/search.json"
          : "https://www.reddit.com/search.json";
        const url = new URL(endpoint);
        url.searchParams.set("q", queryStr);
        url.searchParams.set("sort", "new");
        url.searchParams.set("limit", "25");
        const res = await fetchFn(url.toString(), { headers, redirect: "error" });
        if (!res.ok) {
          throw createHttpError(`Reddit mentions sync failed (${res.status}).`, 502, "reddit_sync_error");
        }
        const json = (await res.json()) as {
          data?: {
            children?: Array<{
              data?: {
                id?: string;
                title?: string;
                selftext?: string;
                permalink?: string;
                subreddit?: string;
                author?: string;
                score?: number;
                num_comments?: number;
                created_utc?: number;
              };
            }>;
          };
        };
        for (const child of json.data?.children ?? []) {
          const post = child.data;
          if (!post?.id) continue;
          const text = [post.title, post.selftext].filter(Boolean).join(" - ").slice(0, 1000);
          const ts = post.created_utc ? post.created_utc * 1000 : now;
          await input.store.upsertNoteIdempotent({
            websiteId: input.website.websiteId,
            authorUserId: input.website.ownerUserId,
            source: "reddit",
            externalId: post.id,
            externalUrl: post.permalink ? `https://www.reddit.com${post.permalink}` : null,
            timestamp: ts,
            text,
            idempotencyKey: `reddit:${post.id}`,
            metadataJson: JSON.stringify({
              authorHandle: post.author ?? null,
              subreddit: post.subreddit ?? null,
              score: post.score ?? 0,
              commentsCount: post.num_comments ?? 0,
              relevant: true,
            }),
          });
          synced += 1;
        }
      }
    }

    await input.store.upsertIntegrationConnection({
      websiteId: input.website.websiteId,
      provider: input.provider,
      category: "source",
      connected: true,
      credentialsEncryptedJson: conn.credentialsEncryptedJson,
      configJson: conn.configJson,
      lastSyncedAt: now,
      lastSyncStatus: "ok",
      lastSyncError: null,
    });

    return { synced, provider: input.provider };
  } catch (err) {
    await input.store.upsertIntegrationConnection({
      websiteId: input.website.websiteId,
      provider: input.provider,
      category: "source",
      connected: conn.connected,
      credentialsEncryptedJson: conn.credentialsEncryptedJson,
      configJson: conn.configJson,
      lastSyncedAt: now,
      lastSyncStatus: "error",
      lastSyncError: err instanceof Error ? err.message : "Connector sync failed.",
    });
    throw err;
  }
}
