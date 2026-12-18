import type {
  AdClickIds,
  AttributionContext,
  ClientContext,
  EventKind,
  RequestTechnology,
  RichContext,
  Viewport,
} from "./types";

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const HEX24_RE = /^[a-f0-9]{24}$/i;
export const WEBSITE_ID_RE = /^(?:dfid_[a-f0-9]{20}|[a-f0-9]{24})$/i;
export const DATAFEST_VIRTUAL_URL_RE = /^datafest:\/\/(ios|android)(\/[^\s?#]*)?$/;
export const DATAFEST_VIRTUAL_PREFIX_RE = /^datafest:\/\/(?:(?:ios|android)(?:\/[^\s?#]*)?)?$/;
export const GOAL_NAME_RE = /^[a-z0-9_:-]{1,64}$/;
export const SAFE_ATTRIBUTE_KEY_RE = /^[a-z0-9_-]{1,64}$/;
export const MENTION_KEYWORD_RE = /^[@#]?[a-z0-9][a-z0-9_ -]*[a-z0-9_]$/;

export const VISITOR_COOKIE = "datafest_visitor_id";
export const IGNORE_COOKIE = "datafest_ignore";
export const SESSION_COOKIE = "df_session";

export const MAX_EVENT_BYTES = 16_384;
export const MAX_ATTRIBUTION_ENCODED_BYTES = 240;
export const MAX_REFERRER_ENCODED_BYTES = 512;
export const MAX_SESSION_COOKIE_BYTES = 3500;
export const MAX_GOAL_METADATA_KEYS = 10;
export const MAX_IDENTIFY_ATTRS = 20;
export const MAX_IDENTIFY_IMAGE_LENGTH = 250;
export const MAX_ATTRIBUTE_VALUE_LENGTH = 255;
export const EVENT_PAST_SKEW_MS = 7 * 86_400_000;
export const EVENT_FUTURE_SKEW_MS = 60_000;

export const ATTRIBUTION_KEYS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "via",
  "ref",
  "source",
] as const;

export const AD_CLICK_ID_KEYS = [
  "gclid",
  "fbclid",
  "msclkid",
  "ttclid",
  "li_fat_id",
  "wbraid",
  "gbraid",
  "twclid",
] as const;

export const ELAPSED_MILESTONES = [0, 15, 30, 60, 120, 300, 600, 1800, 3600] as const;
export const ENGAGEMENT_KEYS = ["scroll_depth", "elapsed_seconds", "elapsed_milestone"] as const;
export const PROTECTED_GOAL_NAMES = new Set(["purchase", "refund", "identify"]);
export const PUBLIC_RESERVED_TRAIT_KEYS = [
  "externalUserId",
  "profileId",
  "email",
  "name",
  "image",
] as const;
const PUBLIC_RESERVED_TRAIT_SET = new Set<string>(PUBLIC_RESERVED_TRAIT_KEYS);

export function stripReservedPublicTraits<V>(
  traits: Readonly<Record<string, V>>,
): Record<string, V> {
  const out: Record<string, V> = {};
  for (const [k, v] of Object.entries(traits)) {
    if (!PUBLIC_RESERVED_TRAIT_SET.has(k)) {
      out[k] = v;
    }
  }
  return out;
}

export const CANONICAL_TOKEN_SCOPES = [
  "analytics:read",
  "visitors:read",
  "visitors:details",
  "goals:read",
  "goals:write",
  "identify:write",
  "payments:read",
  "payments:write",
  "access-tokens:read",
  "access-tokens:write",
  "account:read",
  "account:write",
  "account-usage:read",
  "websites:read",
  "websites:write",
  "settings:read",
  "settings:write",
  "api-keys:read",
  "api-keys:write",
  "alerts:read",
  "alerts:write",
  "funnels:read",
  "funnels:write",
  "notes:read",
  "notes:write",
  "bot-credentials:read",
  "bot-credentials:write",
  "team:read",
  "team:write",
] as const;

export const SITE_KEY_DEFAULT_SCOPES = [
  "goals:write",
  "identify:write",
  "payments:write",
  "analytics:read",
  "visitors:read",
] as const;

const CANONICAL_TOKEN_SCOPE_SET = new Set<string>(CANONICAL_TOKEN_SCOPES);

export function isCanonicalTokenScope(scope: string): boolean {
  return CANONICAL_TOKEN_SCOPE_SET.has(scope);
}

export function normalizeTokenScopes(
  scopes: readonly string[],
  options?: { extraAllowed?: readonly string[] },
): string[] {
  const extraSet = options?.extraAllowed
    ? new Set(options.extraAllowed.map((s) => s.trim().toLowerCase()).filter(Boolean))
    : null;
  const out = new Set<string>();
  for (const raw of scopes) {
    const scope = raw.trim().toLowerCase();
    if (!scope || scope === "*") continue;
    if (CANONICAL_TOKEN_SCOPE_SET.has(scope) || extraSet?.has(scope)) {
      out.add(scope);
    }
  }
  return [...out];
}

export function assertValidTokenScopes(
  scopes: readonly string[],
  options?: { allowlist?: readonly string[]; extraAllowed?: readonly string[] },
): string[] {
  const baseAllowlist = options?.allowlist
    ? new Set(options.allowlist.map((s) => s.trim().toLowerCase()).filter(Boolean))
    : CANONICAL_TOKEN_SCOPE_SET;
  const extraSet = options?.extraAllowed
    ? new Set(options.extraAllowed.map((s) => s.trim().toLowerCase()).filter(Boolean))
    : null;
  const out = new Set<string>();
  for (const raw of scopes) {
    const scope = raw.trim().toLowerCase();
    if (!scope || scope === "*") {
      throw new Error(`Invalid or wildcard scope "${raw}" is not permitted.`);
    }
    if (!baseAllowlist.has(scope) && !extraSet?.has(scope)) {
      throw new Error(`Unknown or disallowed scope "${raw}".`);
    }
    out.add(scope);
  }
  return [...out];
}

export type EntryContextResult = {
  attribution: AttributionContext;
  referrer?: string;
  entryContext: "complete" | "limited";
};

export type BrowserEvent = {
  eventId: string;
  kind: Extract<EventKind, "pageview" | "heartbeat" | "exit" | "outbound" | "goal">;
  occurredAt: string;
  visitorId: string;
  sessionId?: string;
  visitOrdinal?: number;
  hostname: string;
  path: string;
  referrer?: string;
  attribution?: AttributionContext;
  adClickIds?: AdClickIds;
  metadata?: Record<string, string>;
  name?: string;
  clientContext?: ClientContext;
};

const PII_METADATA_KEY_RE = /email|name|token|secret|password|authorization|cookie|claim|drip/i;
const PII_REST_KEY_RE = /email|first.?name|last.?name|token|secret|password|authorization|cookie/i;
const EMAIL_VALUE_RE = /[^\s]+@[^\s]+\.[^\s]+/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const SAFE_VALUE_CONTROL_OR_AT_RE = /[\u0000-\u001f\u007f@]/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export function encodedLength(value: string): number {
  try {
    return encodeURIComponent(value).length;
  } catch {
    return Infinity;
  }
}

export function safeValue(value: unknown): string | undefined {
  if (
    typeof value !== "string" ||
    value.length > MAX_ATTRIBUTE_VALUE_LENGTH ||
    SAFE_VALUE_CONTROL_OR_AT_RE.test(value)
  ) {
    return undefined;
  }
  return value;
}

function redactSegments(rawPath: string): string {
  return rawPath
    .split("/")
    .map((segment) => {
      let decoded = segment;
      for (let depth = 0; depth < 2; depth++) {
        try {
          decoded = decodeURIComponent(decoded);
        } catch {
          break;
        }
      }
      return decoded.includes("@") || /[A-Za-z0-9_-]{32,}/.test(decoded)
        ? "[redacted]"
        : segment;
    })
    .join("/");
}

export function sanitizePath(value: string): string {
  const path = value.split(/[?#]/, 1)[0];
  if (path.startsWith("datafest://")) {
    const match = /^datafest:\/\/(ios|android)(\/.*)?$/.exec(path);
    if (!match) return "/";
    const platform = match[1];
    const rest = match[2];
    if (!rest) return `datafest://${platform}`;
    if (rest.startsWith("//")) return `datafest://${platform}/`;
    return `datafest://${platform}${redactSegments(rest)}`.slice(0, 1024);
  }
  if (!path.startsWith("/") || path.startsWith("//")) return "/";
  return redactSegments(path).slice(0, 1024);
}

export function isDataFestVirtualUrl(value: string): boolean {
  return (
    value.length <= 1024 &&
    DATAFEST_VIRTUAL_URL_RE.test(value) &&
    !CONTROL_CHARS_RE.test(value) &&
    sanitizePath(value) === value
  );
}

export function isValidAnalyticsPath(
  value: string,
  opts?: { allowPrefixOnly?: boolean },
): boolean {
  if (typeof value !== "string" || value.length === 0 || value.length > 1024) return false;
  if (CONTROL_CHARS_RE.test(value)) return false;
  if (value.startsWith("datafest://")) {
    if (opts?.allowPrefixOnly && DATAFEST_VIRTUAL_PREFIX_RE.test(value)) {
      if (value === "datafest://") return true;
      return sanitizePath(value) === value;
    }
    return isDataFestVirtualUrl(value);
  }
  return value.startsWith("/") && !value.startsWith("//") && sanitizePath(value) === value;
}

export function sanitizeReferrer(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) {
      return undefined;
    }
    return `${url.origin}${sanitizePath(url.pathname)}`.slice(0, 1200);
  } catch {
    return undefined;
  }
}

export function outboundTarget(
  value: string,
): { destination: string; protocol: string; url: string } | undefined {
  try {
    const url = new URL(value);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      !/^[a-z0-9.-]+(?::[0-9]+)?$/i.test(url.host) ||
      url.host.length + 1 > 255
    ) {
      return undefined;
    }
    const destination = (url.host + sanitizePath(url.pathname)).slice(0, 255);
    const exact = url.protocol + "//" + destination;
    if (sanitizeReferrer(exact) !== exact || new URL(exact).origin !== url.origin) {
      return undefined;
    }
    return { destination, protocol: url.protocol.slice(0, -1), url: exact };
  } catch {
    return undefined;
  }
}

export function outboundUrl(metadata: Record<string, string>): string | undefined {
  if (!["http", "https"].includes(metadata.protocol) || !metadata.destination) return undefined;
  const target = outboundTarget(metadata.protocol + "://" + metadata.destination);
  return target?.destination === metadata.destination && target.protocol === metadata.protocol
    ? target.url
    : undefined;
}

export function outboundFilterUrl(input: string): string | undefined {
  let value = input.startsWith("=")
    ? input.slice(1)
    : input.startsWith("is:")
      ? input.slice(3)
      : input;
  if (value.startsWith("[")) {
    try {
      const values: unknown = JSON.parse(value);
      if (!Array.isArray(values) || values.length !== 1 || typeof values[0] !== "string") {
        return undefined;
      }
      value = values[0];
    } catch {
      return undefined;
    }
  }
  return outboundTarget(value)?.url;
}

export function validateHttpsImageUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_IDENTIFY_IMAGE_LENGTH ||
    CONTROL_CHARS_RE.test(trimmed) ||
    /\s/.test(trimmed)
  ) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      !parsed.hostname
    ) {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

export function normalizeGoalName(raw: unknown): string | null {
  if (typeof raw !== "string" || CONTROL_CHARS_RE.test(raw)) return null;
  const normalized = raw.trim().toLowerCase().replace(/ +/g, "_");
  if (!GOAL_NAME_RE.test(normalized) || PROTECTED_GOAL_NAMES.has(normalized)) {
    return null;
  }
  return normalized;
}

export function isProtectedGoalName(name: string): boolean {
  return PROTECTED_GOAL_NAMES.has(name.trim().toLowerCase());
}

export function captureEntryContext(value: string, referrer = ""): EntryContextResult {
  const result: EntryContextResult = { attribution: {}, entryContext: "complete" };
  try {
    const url = new URL(value);
    for (const key of ATTRIBUTION_KEYS) {
      const raw = url.searchParams.get(key);
      if (!raw) continue;
      const entry = safeValue(raw);
      if (entry && encodedLength(entry) <= MAX_ATTRIBUTION_ENCODED_BYTES) {
        result.attribution[key] = entry;
      } else {
        result.entryContext = "limited";
      }
    }
  } catch {
    result.entryContext = "limited";
  }
  if (referrer) {
    const clean = sanitizeReferrer(referrer);
    if (clean && encodedLength(clean) <= MAX_REFERRER_ENCODED_BYTES) {
      result.referrer = clean;
    } else {
      result.entryContext = "limited";
    }
  }
  return result;
}

export function attributionFromUrl(value: string): AttributionContext {
  return captureEntryContext(value).attribution;
}

export function parseAttribution(value: unknown): AttributionContext | null {
  if (!isPlainObject(value)) return null;
  const result: AttributionContext = {};
  for (const [key, entry] of Object.entries(value)) {
    if (
      !(ATTRIBUTION_KEYS as readonly string[]).includes(key) ||
      !safeValue(entry) ||
      encodedLength(entry as string) > MAX_ATTRIBUTION_ENCODED_BYTES
    ) {
      return null;
    }
    result[key as keyof AttributionContext] = entry as string;
  }
  return result;
}

export function parseAdClickIds(value: unknown): AdClickIds | null {
  if (!isPlainObject(value)) return null;
  const result: AdClickIds = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!(AD_CLICK_ID_KEYS as readonly string[]).includes(key)) return null;
    if (raw === undefined) continue;
    if (
      typeof raw !== "string" ||
      raw.length === 0 ||
      raw.length > 255 ||
      CONTROL_CHARS_RE.test(raw) ||
      /\s/.test(raw)
    ) {
      return null;
    }
    result[key as keyof AdClickIds] = raw;
  }
  return result;
}

export function extractAdClickIdsFromUrl(value: string): AdClickIds {
  const result: AdClickIds = {};
  try {
    const url = new URL(value);
    for (const key of AD_CLICK_ID_KEYS) {
      const raw = url.searchParams.get(key);
      if (
        raw &&
        raw.length <= 255 &&
        !CONTROL_CHARS_RE.test(raw) &&
        !/\s/.test(raw)
      ) {
        result[key] = raw;
      }
    }
  } catch {
    return {};
  }
  return result;
}

export function sanitizeMetadata(
  value: unknown,
  maxKeys = MAX_IDENTIFY_ATTRS,
): Record<string, string> | null {
  if (!isPlainObject(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > maxKeys) return null;
  const result: Record<string, string> = {};
  for (const [key, entry] of entries) {
    if (
      ["__proto__", "constructor", "prototype"].includes(key) ||
      !SAFE_ATTRIBUTE_KEY_RE.test(key) ||
      PII_METADATA_KEY_RE.test(key)
    ) {
      return null;
    }
    const safe = safeValue(entry);
    if (safe === undefined) return null;
    result[key] = safe;
  }
  return result;
}

function sanitizeRestAttributes(
  entries: Array<[string, unknown]>,
  maxKeys: number,
): Record<string, string> | null {
  const result: Record<string, string> = {};
  let count = 0;
  for (const [rawKey, raw] of entries) {
    if (raw === undefined) continue;
    const key = rawKey.trim().toLowerCase();
    if (
      ["__proto__", "constructor", "prototype"].includes(key) ||
      !SAFE_ATTRIBUTE_KEY_RE.test(key)
    ) {
      return null;
    }
    if (PII_REST_KEY_RE.test(key)) continue;
    if (typeof raw !== "string" && typeof raw !== "number" && typeof raw !== "boolean") {
      return null;
    }
    const text = String(raw);
    if (text.length > MAX_ATTRIBUTE_VALUE_LENGTH || CONTROL_CHARS_RE.test(text)) {
      return null;
    }
    if (EMAIL_VALUE_RE.test(text)) continue;
    count++;
    if (count > maxKeys) return null;
    result[key] = text;
  }
  return result;
}

export function sanitizeGoalMetadata(value: unknown): Record<string, string> | null {
  if (!isPlainObject(value)) return null;
  return sanitizeRestAttributes(Object.entries(value), MAX_GOAL_METADATA_KEYS);
}

export function sanitizeIdentifyPayload(value: unknown): {
  userId: string;
  visitorId: string;
  name?: string;
  image?: string;
  traits: Record<string, string>;
} | null {
  if (!isPlainObject(value)) return null;
  const rawUserId = value.user_id;
  const rawVisitorId = value.datafest_visitor_id ?? value.visitorId;
  if (
    typeof rawUserId !== "string" ||
    !rawUserId.trim() ||
    rawUserId.trim().length > MAX_ATTRIBUTE_VALUE_LENGTH ||
    CONTROL_CHARS_RE.test(rawUserId)
  ) {
    return null;
  }
  if (
    value.datafest_visitor_id !== undefined &&
    value.visitorId !== undefined &&
    value.datafest_visitor_id !== value.visitorId
  ) {
    return null;
  }
  if (typeof rawVisitorId !== "string" || !UUID_RE.test(rawVisitorId)) {
    return null;
  }

  let name: string | undefined;
  if (value.name !== undefined) {
    if (
      typeof value.name !== "string" ||
      value.name.length > MAX_ATTRIBUTE_VALUE_LENGTH ||
      CONTROL_CHARS_RE.test(value.name)
    ) {
      return null;
    }
    const trimmedName = value.name.trim();
    if (trimmedName && !EMAIL_VALUE_RE.test(trimmedName)) {
      name = trimmedName;
    }
  }

  let image: string | undefined;
  if (value.image !== undefined) {
    const validImage = validateHttpsImageUrl(value.image);
    if (!validImage) return null;
    image = validImage;
  }

  const reserved = new Set(["user_id", "datafest_visitor_id", "visitorId", "name", "image"]);
  const extraEntries = Object.entries(value).filter(([key]) => !reserved.has(key));
  const traits = sanitizeRestAttributes(extraEntries, MAX_IDENTIFY_ATTRS);
  if (!traits) return null;

  return {
    userId: rawUserId.trim(),
    visitorId: rawVisitorId,
    ...(name !== undefined ? { name } : {}),
    ...(image !== undefined ? { image } : {}),
    traits,
  };
}

export function isWithinClockSkew(occurredAtMs: number, nowMs = Date.now()): boolean {
  return (
    Number.isFinite(occurredAtMs) &&
    occurredAtMs <= nowMs + EVENT_FUTURE_SKEW_MS &&
    occurredAtMs >= nowMs - EVENT_PAST_SKEW_MS
  );
}

export function parseViewport(value: unknown): Viewport | null {
  if (
    !isPlainObject(value) ||
    Object.keys(value).some((key) => !["width", "height"].includes(key))
  ) {
    return null;
  }
  if (
    ![value.width, value.height].every(
      (size) => typeof size === "number" && Number.isSafeInteger(size) && size >= 1 && size <= 32_768,
    )
  ) {
    return null;
  }
  return { width: value.width as number, height: value.height as number };
}

export function parseClientContext(value: unknown): ClientContext | null {
  if (
    !isPlainObject(value) ||
    value.version !== 1 ||
    Object.keys(value).some((key) => !["version", "viewport"].includes(key))
  ) {
    return null;
  }
  const viewport = parseViewport(value.viewport);
  return viewport ? { version: 1, viewport } : null;
}

export function reportedVersion(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 64 &&
    /^[0-9]{1,8}(?:\.[0-9]{1,8}){0,7}$/.test(value)
  );
}

export function parseRequestTechnology(value: unknown): RequestTechnology | null {
  if (
    !isPlainObject(value) ||
    value.version !== 1 ||
    Object.keys(value).some(
      (key) =>
        !["version", "browserVersion", "osVersion", "deviceVendor", "deviceModel"].includes(key),
    )
  ) {
    return null;
  }
  if (
    (value.browserVersion !== undefined && !reportedVersion(value.browserVersion)) ||
    (value.osVersion !== undefined && !reportedVersion(value.osVersion))
  ) {
    return null;
  }
  if (
    (value.deviceVendor !== undefined &&
      (typeof value.deviceVendor !== "string" ||
        value.deviceVendor.length > 64 ||
        CONTROL_CHARS_RE.test(value.deviceVendor))) ||
    (value.deviceModel !== undefined &&
      (typeof value.deviceModel !== "string" ||
        value.deviceModel.length > 64 ||
        CONTROL_CHARS_RE.test(value.deviceModel)))
  ) {
    return null;
  }
  return {
    version: 1,
    ...(value.browserVersion !== undefined ? { browserVersion: value.browserVersion } : {}),
    ...(value.osVersion !== undefined ? { osVersion: value.osVersion } : {}),
    ...(typeof value.deviceVendor === "string" ? { deviceVendor: value.deviceVendor } : {}),
    ...(typeof value.deviceModel === "string" ? { deviceModel: value.deviceModel } : {}),
  };
}

export function parseRichContext(value: unknown): RichContext | null {
  if (!isPlainObject(value)) return null;
  const allowed = new Set([
    "version",
    "browserVersion",
    "osVersion",
    "deviceVendor",
    "deviceModel",
    "viewport",
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key))) return null;
  if (value.version !== undefined && value.version !== 1) return null;
  const viewport = value.viewport === undefined ? undefined : parseViewport(value.viewport);
  if (viewport === null) return null;
  if (
    (value.browserVersion !== undefined && !reportedVersion(value.browserVersion)) ||
    (value.osVersion !== undefined && !reportedVersion(value.osVersion))
  ) {
    return null;
  }
  if (
    (value.deviceVendor !== undefined &&
      (typeof value.deviceVendor !== "string" ||
        value.deviceVendor.length > 64 ||
        CONTROL_CHARS_RE.test(value.deviceVendor))) ||
    (value.deviceModel !== undefined &&
      (typeof value.deviceModel !== "string" ||
        value.deviceModel.length > 64 ||
        CONTROL_CHARS_RE.test(value.deviceModel)))
  ) {
    return null;
  }
  return {
    ...(value.version === 1 ? { version: 1 as const } : {}),
    ...(value.browserVersion !== undefined ? { browserVersion: value.browserVersion } : {}),
    ...(value.osVersion !== undefined ? { osVersion: value.osVersion } : {}),
    ...(typeof value.deviceVendor === "string" ? { deviceVendor: value.deviceVendor } : {}),
    ...(typeof value.deviceModel === "string" ? { deviceModel: value.deviceModel } : {}),
    ...(viewport ? { viewport } : {}),
  };
}

function versionToken(agent: string, expression: RegExp, underscores = false): string | undefined {
  const values = [...agent.matchAll(expression)];
  if (values.length !== 1) return undefined;
  const value = underscores ? values[0][1].replaceAll("_", ".") : values[0][1];
  return reportedVersion(value) ? value : undefined;
}

export function reportedTechnology(agent: string): {
  device: string;
  browser: string;
  os: string;
  browserVersion?: string;
  osVersion?: string;
  deviceVendor?: string;
  deviceModel?: string;
} {
  const tablet =
    /ipad|tablet|kindle|silk\//i.test(agent) ||
    (/android/i.test(agent) && !/mobile/i.test(agent)) ||
    (/macintosh/i.test(agent) && /mobile\//i.test(agent));
  const ios =
    /iphone|ipad|ipod/i.test(agent) || (/macintosh/i.test(agent) && /mobile\//i.test(agent));
  const browser = /edg(?:e|a|ios)?\//i.test(agent)
    ? "Edge"
    : /opr\/|opera|opios\//i.test(agent)
      ? "Opera"
      : /samsungbrowser\//i.test(agent)
        ? "Samsung Internet"
        : /firefox|fxios\//i.test(agent)
          ? "Firefox"
          : /chrome|crios/i.test(agent)
            ? "Chrome"
            : /safari/i.test(agent)
              ? "Safari"
              : "Other";
  const os = /windows phone/i.test(agent)
    ? "Windows Phone"
    : ios
      ? "iOS"
      : /android/i.test(agent)
        ? "Android"
        : /cros/i.test(agent)
          ? "Chrome OS"
          : /windows/i.test(agent)
            ? "Windows"
            : /macintosh|mac os x/i.test(agent)
              ? "Mac OS"
              : /linux/i.test(agent)
                ? "Linux"
                : "Other";
  const browserVersion =
    browser === "Edge"
      ? versionToken(agent, /(?:^|[\s;(])edg(?:e|a|ios)?\/([^\s;)]+)/gi)
      : browser === "Opera"
        ? versionToken(agent, /(?:^|[\s;(])(?:opr|opera|opios)\/([^\s;)]+)/gi)
        : browser === "Samsung Internet"
          ? versionToken(agent, /(?:^|[\s;(])samsungbrowser\/([^\s;)]+)/gi)
          : browser === "Firefox"
            ? versionToken(agent, /(?:^|[\s;(])(?:firefox|fxios)\/([^\s;)]+)/gi)
            : browser === "Chrome"
              ? versionToken(agent, /(?:^|[\s;(])(?:chrome|crios)\/([^\s;)]+)/gi)
              : browser === "Safari"
                ? versionToken(agent, /(?:^|[\s;(])version\/([^\s;)]+)/gi)
                : undefined;
  const osVersion =
    os === "Windows Phone"
      ? versionToken(agent, /windows phone(?: os)? ([^\s;)]+)/gi)
      : os === "iOS"
        ? versionToken(agent, /(?:cpu(?: iphone)? )?os ([^\s;)]+) like mac os x/gi, true)
        : os === "Android"
          ? versionToken(agent, /android ([^\s;)]+)/gi)
          : os === "Chrome OS"
            ? versionToken(agent, /cros [^\s;)]+ ([^\s;)]+)/gi)
            : os === "Windows"
              ? versionToken(agent, /windows nt ([^\s;)]+)/gi)
              : os === "Mac OS"
                ? versionToken(agent, /mac os x ([^\s;)]+)/gi, true)
                : undefined;

  let deviceVendor: string | undefined;
  let deviceModel: string | undefined;
  if (/iphone/i.test(agent)) {
    deviceVendor = "Apple";
    deviceModel = "iPhone";
  } else if (/ipad/i.test(agent)) {
    deviceVendor = "Apple";
    deviceModel = "iPad";
  } else if (os === "Mac OS") {
    deviceVendor = "Apple";
  } else if (/pixel\s+\d+(?:\s+pro|\s+xl|\s+a)?/i.test(agent)) {
    deviceVendor = "Google";
    deviceModel = /(pixel\s+\d+(?:\s+pro|\s+xl|\s+a)?)/i.exec(agent)?.[1];
  } else if (/sm-[a-z0-9]+/i.test(agent)) {
    deviceVendor = "Samsung";
    deviceModel = /(sm-[a-z0-9]+)/i.exec(agent)?.[1];
  }

  return {
    device: tablet
      ? "tablet"
      : /mobile|iphone|ipod|android|windows phone/i.test(agent)
        ? "mobile"
        : "desktop",
    browser,
    os,
    ...(browserVersion ? { browserVersion } : {}),
    ...(osVersion ? { osVersion } : {}),
    ...(deviceVendor ? { deviceVendor } : {}),
    ...(deviceModel ? { deviceModel } : {}),
  };
}

export function parseBrowserEvent(value: unknown, now = Date.now()): BrowserEvent | null {
  if (!isPlainObject(value)) return null;
  const keys = [
    "eventId",
    "kind",
    "occurredAt",
    "visitorId",
    "sessionId",
    "visitOrdinal",
    "hostname",
    "path",
    "referrer",
    "attribution",
    "adClickIds",
    "metadata",
    "name",
    "clientContext",
  ];
  if (Object.keys(value).some((key) => !keys.includes(key))) return null;
  if (
    typeof value.eventId !== "string" ||
    !UUID_RE.test(value.eventId) ||
    typeof value.visitorId !== "string" ||
    !UUID_RE.test(value.visitorId)
  ) {
    return null;
  }
  if (
    value.sessionId !== undefined &&
    (typeof value.sessionId !== "string" || !UUID_RE.test(value.sessionId))
  ) {
    return null;
  }
  if (!["pageview", "heartbeat", "exit", "outbound", "goal"].includes(String(value.kind))) {
    return null;
  }
  if (typeof value.occurredAt !== "string" || !/^\d{4}-\d\d-\d\dT/.test(value.occurredAt)) {
    return null;
  }
  const time = Date.parse(value.occurredAt);
  if (!isWithinClockSkew(time, now)) return null;
  if (typeof value.hostname !== "string" || !/^[a-z0-9.-]{1,253}$/.test(value.hostname)) {
    return null;
  }
  if (
    typeof value.path !== "string" ||
    value.path.length > 1024 ||
    !isValidAnalyticsPath(value.path)
  ) {
    return null;
  }
  if (
    value.name !== undefined &&
    (typeof value.name !== "string" ||
      !GOAL_NAME_RE.test(value.name) ||
      PROTECTED_GOAL_NAMES.has(value.name))
  ) {
    return null;
  }
  if ((value.kind === "goal" && !value.name) || (value.kind !== "goal" && value.name !== undefined)) {
    return null;
  }
  const clientContext =
    value.clientContext === undefined ? undefined : parseClientContext(value.clientContext);
  if (clientContext === null || (clientContext !== undefined && value.kind !== "pageview")) {
    return null;
  }
  if (
    value.referrer !== undefined &&
    (typeof value.referrer !== "string" ||
      sanitizeReferrer(value.referrer) !== value.referrer ||
      encodedLength(value.referrer) > MAX_REFERRER_ENCODED_BYTES)
  ) {
    return null;
  }
  let attribution: AttributionContext | undefined;
  if (value.attribution !== undefined) {
    const clean = parseAttribution(value.attribution);
    if (!clean) return null;
    attribution = clean;
  }
  let adClickIds: AdClickIds | undefined;
  if (value.adClickIds !== undefined) {
    const clean = parseAdClickIds(value.adClickIds);
    if (!clean) return null;
    adClickIds = clean;
  }
  const metadata =
    value.metadata === undefined
      ? undefined
      : sanitizeMetadata(
          value.metadata,
          value.kind === "goal" ? MAX_GOAL_METADATA_KEYS : MAX_IDENTIFY_ATTRS,
        );
  if (metadata === null) return null;
  if (
    metadata?.entry_context !== undefined &&
    !["complete", "limited"].includes(metadata.entry_context)
  ) {
    return null;
  }
  if (
    value.visitOrdinal !== undefined &&
    (typeof value.visitOrdinal !== "number" ||
      !Number.isSafeInteger(value.visitOrdinal) ||
      value.visitOrdinal < 1 ||
      !value.sessionId ||
      metadata?.privacy_mode === "session")
  ) {
    return null;
  }
  if (metadata?.privacy_mode !== undefined && metadata.privacy_mode !== "session") {
    return null;
  }
  if (
    metadata?.page_view_id !== undefined &&
    (!["pageview", "heartbeat", "exit"].includes(String(value.kind)) ||
      !UUID_RE.test(metadata.page_view_id))
  ) {
    return null;
  }
  if (ENGAGEMENT_KEYS.some((key) => metadata?.[key] !== undefined)) {
    if (!["heartbeat", "exit"].includes(String(value.kind)) || !metadata?.page_view_id) {
      return null;
    }
    const integer = (v: string | undefined, max: number) =>
      v !== undefined && /^(0|[1-9]\d*)$/.test(v) && Number(v) <= max;
    if (
      !integer(metadata.scroll_depth, 100) ||
      !integer(metadata.elapsed_seconds, 86_400) ||
      !integer(metadata.elapsed_milestone, 3600) ||
      !(ELAPSED_MILESTONES as readonly number[]).includes(Number(metadata.elapsed_milestone)) ||
      Number(metadata.elapsed_milestone) > Number(metadata.elapsed_seconds)
    ) {
      return null;
    }
  }
  return {
    eventId: value.eventId,
    kind: value.kind as BrowserEvent["kind"],
    occurredAt: value.occurredAt,
    visitorId: value.visitorId,
    ...(typeof value.visitOrdinal === "number" ? { visitOrdinal: value.visitOrdinal } : {}),
    ...(value.sessionId ? { sessionId: value.sessionId as string } : {}),
    hostname: value.hostname,
    path: value.path,
    ...(value.referrer ? { referrer: value.referrer as string } : {}),
    ...(attribution ? { attribution } : {}),
    ...(adClickIds ? { adClickIds } : {}),
    ...(metadata ? { metadata } : {}),
    ...(value.name ? { name: value.name as string } : {}),
    ...(clientContext ? { clientContext } : {}),
  };
}

export function normalizeMentionKeywords(rawKeywords: readonly string[]): string[] | null {
  const out = new Set<string>();
  for (const item of rawKeywords) {
    if (typeof item !== "string") return null;
    const normalized = item.trim().toLowerCase();
    if (!normalized) continue;
    if (
      normalized.length < 4 ||
      normalized.length > 15 ||
      !MENTION_KEYWORD_RE.test(normalized)
    ) {
      return null;
    }
    out.add(normalized);
  }
  if (out.size > 10) return null;
  return [...out];
}

export function sanitizeCsvCell(
  cell: string | number | boolean | null | undefined,
): string {
  if (cell === null || cell === undefined) return "";
  if (typeof cell === "number") return Number.isFinite(cell) ? String(cell) : "";
  if (typeof cell === "boolean") return cell ? "true" : "false";
  return /^(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/u.test(cell) ? `'${cell}` : cell;
}

export function escapeCsvCell(cell: string | number | boolean | null | undefined): string {
  return `"${sanitizeCsvCell(cell).replaceAll('"', '""')}"`;
}

export function toCsv(rows: ReadonlyArray<ReadonlyArray<string | number | boolean | null | undefined>>): string {
  return rows.map((row) => row.map(escapeCsvCell).join(",")).join("\r\n");
}
