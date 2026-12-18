import type { BotTrafficResult, CrawlerCategory } from "@datafest/core";

export const CRAWLER_GROUP_LABELS: Readonly<Record<CrawlerCategory, string>> = {
  answer_fetch: "AI answers",
  search_index: "Indexing",
  training: "Training",
  ai_crawler: "Other",
};

export const CRAWLER_GROUPS: readonly { key: CrawlerCategory; label: string }[] = [
  { key: "answer_fetch", label: "AI answers" },
  { key: "search_index", label: "Indexing" },
  { key: "training", label: "Training" },
  { key: "ai_crawler", label: "Other" },
];

export type ProviderBucketSeries = {
  provider: string;
  group: CrawlerCategory;
  events: number;
  verified: number;
  series: number[];
};

export type CrawlerPlotRow = {
  at: number;
  until: number;
  priorAt?: number;
  [traceKey: string]: number | null | undefined;
};

export function aggregateCrawlerProviders(
  result: BotTrafficResult | null | undefined,
  category: CrawlerCategory,
): ProviderBucketSeries[] {
  if (!result) return [];
  const rows = new Map<string, ProviderBucketSeries>();
  const seriesLen = result.series.length;

  for (const agent of result.crawlers) {
    if (agent.category !== category) continue;
    const provider = agent.company || agent.userAgent || agent.id;
    let entry = rows.get(provider);
    if (!entry) {
      entry = {
        provider,
        group: category,
        events: 0,
        verified: 0,
        series: Array<number>(seriesLen).fill(0),
      };
      rows.set(provider, entry);
    }
    entry.events += agent.requestCount;
    entry.verified += agent.ipVerifiedRequests;
  }

  const slotTotals = result.series.map((bucket) => {
    if (category === "answer_fetch") return bucket.aiAnswerRequests;
    if (category === "search_index") return bucket.indexingRequests;
    if (category === "training") return bucket.trainingRequests;
    return bucket.otherCrawlerRequests;
  });

  const providerList = [...rows.values()];
  const totalCategoryEvents = providerList.reduce((sum, p) => sum + p.events, 0);

  if (totalCategoryEvents > 0 && seriesLen > 0) {
    for (const entry of providerList) {
      const share = entry.events / totalCategoryEvents;
      entry.series = slotTotals.map((total) => Math.round(total * share));
    }
  }

  return providerList.sort((a, b) => b.events - a.events || a.provider.localeCompare(b.provider));
}

export function filterCrawlerPages(
  result: BotTrafficResult | null | undefined,
  category: CrawlerCategory,
  selectedProviders: Set<string>,
  search: string,
): { path: string; requests: number; verified: number }[] {
  if (!result) return [];
  const out: { path: string; requests: number; verified: number }[] = [];
  const parts = search.trim().toLowerCase().split("*").filter(Boolean);

  for (const page of result.pages) {
    const matchingCrawlers = page.crawlers.filter((c) => {
      if (c.category !== category) return false;
      const prov = c.company || c.userAgent || c.id;
      return selectedProviders.size === 0 || selectedProviders.has(prov);
    });
    if (matchingCrawlers.length === 0) continue;

    let from = 0;
    const lowerPath = page.path.toLowerCase();
    const matches = parts.every((part) => {
      const idx = lowerPath.indexOf(part, from);
      if (idx < 0) return false;
      from = idx + part.length;
      return true;
    });
    if (!matches) continue;

    const requests = matchingCrawlers.reduce((s, c) => s + c.requestCount, 0);
    const verified = matchingCrawlers.reduce((s, c) => s + c.ipVerifiedRequests, 0);
    out.push({ path: page.path, requests, verified });
  }

  return out.sort((a, b) => b.requests - a.requests || a.path.localeCompare(b.path));
}
