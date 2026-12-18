import { normalizeGoalName, sanitizeGoalMetadata } from "@datafest/core/contracts";

const SELECTOR = "[data-fest-scroll]";
const PREFIX = "data-fest-scroll-";
const RESERVED = new Set([
  "analytics_version",
  "privacy_mode",
  "entry_context",
  "cohort",
  "experiment",
  "__proto__",
  "constructor",
  "prototype",
]);

function stripUnsafeChars(value: string): string {
  return value.replace(/<[^>]*>/g, "").replace(/[<>`"'\\\u0000-\u001f\u007f]/g, "").trim();
}

function extractScrollProperties(element: Element): Record<string, string> | null {
  const result: Record<string, string> = Object.create(null);
  for (const attribute of Array.from(element.attributes)) {
    if (!attribute.name.startsWith(PREFIX)) continue;
    const key = attribute.name.slice(PREFIX.length).replaceAll("-", "_").toLowerCase();
    if (key === "delay" || key === "threshold") continue;
    if (RESERVED.has(key) || Object.hasOwn(result, key)) return null;
    result[key] = stripUnsafeChars(attribute.value);
  }
  return sanitizeGoalMetadata(result);
}

export function observeSectionGoals(
  reported: WeakSet<Element>,
  accepts: (name: string) => boolean,
  emit: (name: string, metadata: Record<string, string>) => void,
): () => void {
  if (
    typeof document === "undefined" ||
    typeof IntersectionObserver === "undefined" ||
    typeof MutationObserver === "undefined"
  ) {
    return () => {};
  }

  const watchers = new Map<Element, () => void>();

  const watch = (element: Element) => {
    if (watchers.has(element) || reported.has(element) || !element.isConnected) return;
    const rawName = element.getAttribute("data-fest-scroll");
    const name = rawName ? normalizeGoalName(rawName) : null;
    if (!name || !accepts(name)) return;
    const threshold = Number(element.getAttribute(PREFIX + "threshold") ?? 0.5);
    const delay = Number(element.getAttribute(PREFIX + "delay") ?? 0);
    if (
      !Number.isFinite(threshold) ||
      threshold < 0 ||
      threshold > 1 ||
      !Number.isSafeInteger(delay) ||
      delay < 0 ||
      delay > 2_147_483_647
    ) {
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
    const stop = () => {
      cancel();
      observer.disconnect();
      watchers.delete(element);
    };
    const qualifies = (entry: IntersectionObserverEntry) =>
      entry.isIntersecting && (threshold === 0 || entry.intersectionRatio >= threshold);

    const send = () => {
      timer = undefined;
      if (
        watchers.get(element) !== stop ||
        !element.isConnected ||
        document.visibilityState !== "visible"
      ) {
        return;
      }
      const metadata = extractScrollProperties(element);
      if (metadata) {
        reported.add(element);
        emit(name, metadata);
      }
      stop();
    };

    const update = (entries: IntersectionObserverEntry[]) => {
      if (watchers.get(element) !== stop) return;
      for (const entry of entries) {
        if (!qualifies(entry) || document.visibilityState !== "visible") {
          cancel();
        } else if (!delay) {
          send();
          return;
        } else if (timer === undefined) {
          timer = setTimeout(() => {
            const pending = observer.takeRecords();
            if (pending.some((item) => !qualifies(item))) {
              cancel();
              update(pending);
            } else {
              send();
            }
          }, delay);
        }
      }
    };

    const observer = new IntersectionObserver(update, { threshold });
    watchers.set(element, stop);
    observer.observe(element);
  };

  const scan = (node: Element) => {
    if (typeof node.matches === "function" && node.matches(SELECTOR)) watch(node);
    if (typeof node.querySelectorAll === "function") {
      node.querySelectorAll(SELECTOR).forEach(watch);
    }
  };

  const mutations = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes") {
        const element = record.target as Element;
        watchers.get(element)?.();
        watch(element);
      } else {
        for (const node of Array.from(record.addedNodes)) {
          if (typeof Element !== "undefined" && node instanceof Element) {
            scan(node);
          }
        }
        if (record.removedNodes.length) {
          for (const [element, stop] of watchers) {
            if (!element.isConnected) stop();
          }
        }
      }
    }
  });

  const root = document.documentElement;
  if (root) {
    mutations.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-fest-scroll", PREFIX + "threshold", PREFIX + "delay"],
    });
    scan(root);
  }

  return () => {
    mutations.disconnect();
    for (const stop of watchers.values()) stop();
  };
}
