import {
  isValidAnalyticsPath,
  normalizeGoalName,
  outboundTarget,
  sanitizePath,
} from "./contracts";
import type {
  FunnelStep,
  FunnelStepResult,
  FunnelUrlMatchType,
  FunnelWindowResult,
} from "./types";

export const MIN_FUNNEL_STEPS = 2;
export const MAX_FUNNEL_STEPS = 20;
export const REST_CREATE_MAX_FUNNEL_STEPS = 8;
export const REST_UPDATE_MAX_FUNNEL_STEPS = 10;

export const FUNNEL_URL_MATCH_TYPES: readonly FunnelUrlMatchType[] = [
  "equals",
  "exact",
  "contains",
  "starts_with",
  "ends_with",
  "not_equals",
  "not_contains",
  "wildcard",
  "regex",
] as const;

export const FUNNEL_ORDERING_DESCRIPTION =
  "Events are evaluated per visitor in strict chronological (occurredAt, receivedAt, eventKey) order within the query window. Step revenue totals overlap across reached steps, and origin attribution uses each visitor's first matched step.";

export type FunnelEvaluatableEvent = {
  eventKey: string;
  kind: string;
  name?: string | null;
  occurredAt: number;
  receivedAt: number;
  visitorId?: string | null;
  hostname?: string | null;
  path?: string | null;
  referrer?: string | null;
  country?: string | null;
  metadata?: Record<string, string> | null;
  amountMinor?: number | null;
  siteAmountMinor?: number | null;
  conversionEligible?: boolean;
  eligibilityReceivedAt?: number | null;
  deletedAt?: number | null;
};

export class FunnelValidationError extends Error {
  readonly status = 400;

  constructor(message: string) {
    super(message);
    this.name = "FunnelValidationError";
  }
}

type ShorthandClass = "d" | "D" | "w" | "W" | "s" | "S";

type RegexCharMatcher =
  | { kind: "any" }
  | { kind: "literal"; code: number }
  | { kind: "shorthand"; code: ShorthandClass }
  | {
      kind: "class";
      negated: boolean;
      ranges: Array<[number, number]>;
      shorthands: ShorthandClass[];
    };

type RegexNode =
  | { kind: "char"; matcher: RegexCharMatcher; min: number; max: number }
  | { kind: "anchor"; min: number; max: number }
  | {
      kind: "group";
      alternatives: RegexNode[][];
      min: number;
      max: number;
      isLookaround: boolean;
    };

function isWordCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

function isSpaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 11 || code === 12;
}

function shorthandMatchesCode(shorthand: ShorthandClass, code: number): boolean {
  switch (shorthand) {
    case "d":
      return code >= 48 && code <= 57;
    case "D":
      return !(code >= 48 && code <= 57);
    case "w":
      return isWordCode(code);
    case "W":
      return !isWordCode(code);
    case "s":
      return isSpaceCode(code);
    case "S":
      return !isSpaceCode(code);
  }
}

function matcherMatchesCode(matcher: RegexCharMatcher, code: number): boolean {
  switch (matcher.kind) {
    case "any":
      return code !== 10 && code !== 13;
    case "literal":
      return code === matcher.code;
    case "shorthand":
      return shorthandMatchesCode(matcher.code, code);
    case "class": {
      let matched = false;
      for (const [lo, hi] of matcher.ranges) {
        if (code >= lo && code <= hi) {
          matched = true;
          break;
        }
      }
      if (!matched) {
        for (const sh of matcher.shorthands) {
          if (shorthandMatchesCode(sh, code)) {
            matched = true;
            break;
          }
        }
      }
      return matcher.negated ? !matched : matched;
    }
  }
}

function matchersIntersect(a: RegexCharMatcher, b: RegexCharMatcher): boolean {
  if (
    a.kind === "literal" &&
    b.kind === "literal" &&
    a.code > 127 &&
    b.code > 127
  ) {
    return a.code === b.code;
  }
  for (let code = 0; code <= 127; code++) {
    if (matcherMatchesCode(a, code) && matcherMatchesCode(b, code)) {
      return true;
    }
  }
  return matcherMatchesCode(a, 0x100) && matcherMatchesCode(b, 0x100);
}

function parseEscapedAtom(
  pattern: string,
  startIdx: number,
  inCharClass: boolean,
):
  | { kind: "backref" }
  | { kind: "anchor"; nextIdx: number }
  | { kind: "shorthand"; code: ShorthandClass; nextIdx: number }
  | { kind: "any"; nextIdx: number }
  | { kind: "literal"; code: number; nextIdx: number } {
  const ch = pattern[startIdx];
  if (!ch) return { kind: "literal", code: 92, nextIdx: startIdx };
  if (!inCharClass && ch >= "1" && ch <= "9") return { kind: "backref" };
  if (!inCharClass && ch === "k" && pattern[startIdx + 1] === "<") return { kind: "backref" };
  if (!inCharClass && (ch === "b" || ch === "B")) {
    return { kind: "anchor", nextIdx: startIdx + 1 };
  }
  if (inCharClass && ch === "b") {
    return { kind: "literal", code: 8, nextIdx: startIdx + 1 };
  }
  if (ch === "d" || ch === "D" || ch === "w" || ch === "W" || ch === "s" || ch === "S") {
    return { kind: "shorthand", code: ch, nextIdx: startIdx + 1 };
  }
  if ((ch === "p" || ch === "P") && pattern[startIdx + 1] === "{") {
    const endBrace = pattern.indexOf("}", startIdx + 2);
    if (endBrace !== -1) {
      return { kind: "any", nextIdx: endBrace + 1 };
    }
  }
  if (ch === "x" && /^[0-9a-fA-F]{2}/.test(pattern.slice(startIdx + 1, startIdx + 3))) {
    return {
      kind: "literal",
      code: Number.parseInt(pattern.slice(startIdx + 1, startIdx + 3), 16),
      nextIdx: startIdx + 3,
    };
  }
  if (ch === "u") {
    if (pattern[startIdx + 1] === "{") {
      const endBrace = pattern.indexOf("}", startIdx + 2);
      if (endBrace !== -1) {
        const hex = pattern.slice(startIdx + 2, endBrace);
        if (/^[0-9a-fA-F]+$/.test(hex)) {
          return { kind: "literal", code: Number.parseInt(hex, 16), nextIdx: endBrace + 1 };
        }
      }
    }
    if (/^[0-9a-fA-F]{4}/.test(pattern.slice(startIdx + 1, startIdx + 5))) {
      return {
        kind: "literal",
        code: Number.parseInt(pattern.slice(startIdx + 1, startIdx + 5), 16),
        nextIdx: startIdx + 5,
      };
    }
  }
  if (ch === "c" && pattern[startIdx + 1] && /[A-Za-z]/.test(pattern[startIdx + 1]!)) {
    return {
      kind: "literal",
      code: pattern.charCodeAt(startIdx + 1) % 32,
      nextIdx: startIdx + 2,
    };
  }
  const simpleMap: Record<string, number> = {
    n: 10,
    r: 13,
    t: 9,
    f: 12,
    v: 11,
    "0": 0,
  };
  return {
    kind: "literal",
    code: simpleMap[ch] ?? ch.charCodeAt(0),
    nextIdx: startIdx + 1,
  };
}

function parseCharClass(
  pattern: string,
  startIdx: number,
): { matcher: RegexCharMatcher; nextIdx: number } | null {
  let pos = startIdx + 1;
  let negated = false;
  if (pattern[pos] === "^") {
    negated = true;
    pos++;
  }
  const ranges: Array<[number, number]> = [];
  const shorthands: ShorthandClass[] = [];
  while (pos < pattern.length && pattern[pos] !== "]") {
    const first = readClassItem(pattern, pos);
    if (!first) return null;
    pos = first.nextIdx;
    if (
      pattern[pos] === "-" &&
      pattern[pos + 1] !== undefined &&
      pattern[pos + 1] !== "]" &&
      first.code !== null
    ) {
      const second = readClassItem(pattern, pos + 1);
      if (!second) return null;
      pos = second.nextIdx;
      if (second.code !== null && first.code <= second.code) {
        ranges.push([first.code, second.code]);
      } else {
        ranges.push([first.code, first.code]);
        ranges.push([45, 45]);
        if (second.code !== null) ranges.push([second.code, second.code]);
        if (second.shorthand) shorthands.push(second.shorthand);
      }
      continue;
    }
    if (first.shorthand) shorthands.push(first.shorthand);
    else if (first.code !== null) ranges.push([first.code, first.code]);
  }
  if (pattern[pos] !== "]") return null;
  return {
    matcher: { kind: "class", negated, ranges, shorthands },
    nextIdx: pos + 1,
  };
}

function readClassItem(
  pattern: string,
  pos: number,
): { code: number | null; shorthand?: ShorthandClass; nextIdx: number } | null {
  const ch = pattern[pos];
  if (ch === undefined) return null;
  if (ch === "\\") {
    const esc = parseEscapedAtom(pattern, pos + 1, true);
    if (esc.kind === "backref" || esc.kind === "anchor") return null;
    if (esc.kind === "shorthand") return { code: null, shorthand: esc.code, nextIdx: esc.nextIdx };
    if (esc.kind === "any") return { code: null, nextIdx: esc.nextIdx };
    return { code: esc.code, nextIdx: esc.nextIdx };
  }
  return { code: ch.charCodeAt(0), nextIdx: pos + 1 };
}

function parseQuantifier(
  pattern: string,
  idx: number,
): { min: number; max: number; nextIdx: number } {
  const ch = pattern[idx];
  let min = 1;
  let max = 1;
  let nextIdx = idx;
  if (ch === "*") {
    min = 0;
    max = Infinity;
    nextIdx = idx + 1;
  } else if (ch === "+") {
    min = 1;
    max = Infinity;
    nextIdx = idx + 1;
  } else if (ch === "?") {
    min = 0;
    max = 1;
    nextIdx = idx + 1;
  } else if (ch === "{") {
    const match = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(idx));
    if (match) {
      min = Number.parseInt(match[1]!, 10);
      if (match[2] === undefined) {
        max = min;
      } else if (match[2] === "") {
        max = Infinity;
      } else {
        max = Number.parseInt(match[2], 10);
      }
      nextIdx = idx + match[0].length;
    }
  }
  if (nextIdx > idx && pattern[nextIdx] === "?") {
    nextIdx++;
  }
  return { min, max, nextIdx };
}

function parseRegexAlternation(
  pattern: string,
  startIdx: number,
  stopOnCloseParen: boolean,
): { alternatives: RegexNode[][]; nextIdx: number } | null {
  const alternatives: RegexNode[][] = [];
  let current: RegexNode[] = [];
  let pos = startIdx;

  while (pos < pattern.length) {
    const ch = pattern[pos]!;
    if (stopOnCloseParen && ch === ")") {
      alternatives.push(current);
      return { alternatives, nextIdx: pos + 1 };
    }
    if (ch === "|") {
      alternatives.push(current);
      current = [];
      pos++;
      continue;
    }
    if (ch === "(") {
      let groupStart = pos + 1;
      let isLookaround = false;
      if (pattern[groupStart] === "?") {
        if (pattern[groupStart + 1] === ":" || pattern[groupStart + 1] === "=" || pattern[groupStart + 1] === "!") {
          isLookaround = pattern[groupStart + 1] !== ":";
          groupStart += 2;
        } else if (
          pattern[groupStart + 1] === "<" &&
          (pattern[groupStart + 2] === "=" || pattern[groupStart + 2] === "!")
        ) {
          isLookaround = true;
          groupStart += 3;
        } else if (pattern[groupStart + 1] === "<") {
          const endName = pattern.indexOf(">", groupStart + 2);
          if (endName === -1) return null;
          groupStart = endName + 1;
        } else {
          return null;
        }
      }
      const sub = parseRegexAlternation(pattern, groupStart, true);
      if (!sub) return null;
      const q = parseQuantifier(pattern, sub.nextIdx);
      pos = q.nextIdx;
      current.push({
        kind: "group",
        alternatives: sub.alternatives,
        min: q.min,
        max: q.max,
        isLookaround,
      });
      continue;
    }
    if (ch === "[") {
      const cc = parseCharClass(pattern, pos);
      if (!cc) return null;
      const q = parseQuantifier(pattern, cc.nextIdx);
      pos = q.nextIdx;
      current.push({ kind: "char", matcher: cc.matcher, min: q.min, max: q.max });
      continue;
    }
    if (ch === "^" || ch === "$") {
      const q = parseQuantifier(pattern, pos + 1);
      pos = q.nextIdx;
      current.push({ kind: "anchor", min: q.min, max: q.max });
      continue;
    }
    if (ch === "\\") {
      const esc = parseEscapedAtom(pattern, pos + 1, false);
      if (esc.kind === "backref") return null;
      const q = parseQuantifier(pattern, esc.nextIdx);
      pos = q.nextIdx;
      if (esc.kind === "anchor") {
        current.push({ kind: "anchor", min: q.min, max: q.max });
      } else {
        const matcher: RegexCharMatcher =
          esc.kind === "any"
            ? { kind: "any" }
            : esc.kind === "shorthand"
              ? { kind: "shorthand", code: esc.code }
              : { kind: "literal", code: esc.code };
        current.push({ kind: "char", matcher, min: q.min, max: q.max });
      }
      continue;
    }
    if (ch === ".") {
      const q = parseQuantifier(pattern, pos + 1);
      pos = q.nextIdx;
      current.push({ kind: "char", matcher: { kind: "any" }, min: q.min, max: q.max });
      continue;
    }
    const q = parseQuantifier(pattern, pos + 1);
    pos = q.nextIdx;
    current.push({
      kind: "char",
      matcher: { kind: "literal", code: ch.charCodeAt(0) },
      min: q.min,
      max: q.max,
    });
  }

  if (stopOnCloseParen) return null;
  alternatives.push(current);
  return { alternatives, nextIdx: pos };
}

function hasRepeatingQuantifier(nodes: readonly RegexNode[]): boolean {
  for (const node of nodes) {
    if (node.max > 1) return true;
    if (node.kind === "group" && node.alternatives.some(hasRepeatingQuantifier)) return true;
  }
  return false;
}

function isNullableBranch(nodes: readonly RegexNode[]): boolean {
  for (const node of nodes) {
    if (node.kind === "anchor") continue;
    if (node.min === 0) continue;
    if (node.kind === "group" && node.alternatives.some(isNullableBranch)) continue;
    return false;
  }
  return true;
}

function expandBranchPaths(nodes: readonly RegexNode[], limit = 64): RegexCharMatcher[][] | null {
  let paths: RegexCharMatcher[][] = [[]];
  for (const node of nodes) {
    if (node.kind === "anchor") continue;
    if (node.max > 1) return null;
    if (node.kind === "char") {
      if (node.min === 0 && node.max === 1) {
        const next: RegexCharMatcher[][] = [];
        for (const p of paths) {
          next.push(p);
          next.push([...p, node.matcher]);
          if (next.length > limit) return null;
        }
        paths = next;
      } else {
        paths = paths.map((p) => [...p, node.matcher]);
      }
      continue;
    }
    if (node.isLookaround) return null;
    const subPaths = expandGroupAlternatives(node.alternatives, limit);
    if (!subPaths) return null;
    const next: RegexCharMatcher[][] = [];
    for (const p of paths) {
      if (node.min === 0) {
        next.push(p);
        if (next.length > limit) return null;
      }
      for (const sp of subPaths) {
        next.push([...p, ...sp]);
        if (next.length > limit) return null;
      }
    }
    paths = next;
  }
  return paths;
}

function expandGroupAlternatives(
  alternatives: readonly RegexNode[][],
  limit = 64,
): RegexCharMatcher[][] | null {
  const out: RegexCharMatcher[][] = [];
  for (const branch of alternatives) {
    const expanded = expandBranchPaths(branch, limit);
    if (!expanded) return null;
    for (const p of expanded) {
      out.push(p);
      if (out.length > limit) return null;
    }
  }
  return out;
}

function branchesOverlap(a: readonly RegexCharMatcher[], b: readonly RegexCharMatcher[]): boolean {
  const minLen = Math.min(a.length, b.length);
  for (let i = 0; i < minLen; i++) {
    if (!matchersIntersect(a[i]!, b[i]!)) {
      return false;
    }
  }
  return true;
}

function nodeMayBeEmpty(node: RegexNode): boolean {
  if (node.kind === "anchor") return true;
  if (node.min === 0) return true;
  if (node.kind === "group") {
    return node.isLookaround || node.alternatives.some(isNullableBranch);
  }
  return false;
}

function collectBoundaryMatchers(
  nodes: readonly RegexNode[],
  fromEnd: boolean,
  limit = 64,
): RegexCharMatcher[] | null {
  const out: RegexCharMatcher[] = [];
  const step = fromEnd ? -1 : 1;
  const start = fromEnd ? nodes.length - 1 : 0;
  for (let i = start; i >= 0 && i < nodes.length; i += step) {
    const node = nodes[i]!;
    if (node.kind === "anchor") continue;
    if (node.kind === "char") {
      out.push(node.matcher);
      if (out.length > limit) return null;
      if (node.min > 0) break;
      continue;
    }
    if (node.isLookaround) return null;
    for (const alt of node.alternatives) {
      const sub = collectBoundaryMatchers(alt, fromEnd, limit);
      if (!sub) return null;
      for (const m of sub) {
        out.push(m);
        if (out.length > limit) return null;
      }
    }
    if (!nodeMayBeEmpty(node)) break;
  }
  return out;
}

function nodeBoundaryMatchers(
  node: RegexNode,
  fromEnd: boolean,
  limit = 64,
): RegexCharMatcher[] | null {
  if (node.kind === "anchor") return [];
  if (node.kind === "char") return [node.matcher];
  if (node.isLookaround) return null;
  const out: RegexCharMatcher[] = [];
  for (const alt of node.alternatives) {
    const sub = collectBoundaryMatchers(alt, fromEnd, limit);
    if (!sub) return null;
    for (const m of sub) {
      out.push(m);
      if (out.length > limit) return null;
    }
  }
  return out;
}

function matcherSetsIntersect(
  a: readonly RegexCharMatcher[] | null,
  b: readonly RegexCharMatcher[] | null,
): boolean {
  if (!a || !b) return true;
  for (const ma of a) {
    for (const mb of b) {
      if (matchersIntersect(ma, mb)) return true;
    }
  }
  return false;
}

function isSafeNodeList(nodes: readonly RegexNode[]): boolean {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    if (node.kind === "anchor") {
      if (node.min !== 1 || node.max !== 1) return false;
      continue;
    }
    if (node.max > 1) {
      const currFirst = nodeBoundaryMatchers(node, false);
      for (let j = i - 1; j >= 0; j--) {
        const prev = nodes[j]!;
        if (prev.kind === "anchor") continue;
        if (prev.max > 1) {
          const prevLast = nodeBoundaryMatchers(prev, true);
          if (matcherSetsIntersect(prevLast, currFirst)) {
            return false;
          }
        }
        if (!nodeMayBeEmpty(prev)) break;
      }
    }
    if (node.kind === "group") {
      if (node.isLookaround && (node.min !== 1 || node.max !== 1)) return false;
      if (!node.alternatives.every(isSafeNodeList)) return false;
      if (node.max > 1) {
        if (node.alternatives.some(hasRepeatingQuantifier)) return false;
        if (node.alternatives.some(isNullableBranch)) return false;
        const expanded = expandGroupAlternatives(node.alternatives);
        if (!expanded) return false;
        for (let x = 0; x < expanded.length; x++) {
          for (let y = x + 1; y < expanded.length; y++) {
            if (branchesOverlap(expanded[x]!, expanded[y]!)) {
              return false;
            }
          }
        }
      }
    }
  }
  return true;
}

export function isSafeFunnelRegex(pattern: string): boolean {
  if (!pattern || pattern.length > 256) return false;
  try {
    new RegExp(pattern);
  } catch {
    return false;
  }
  const parsed = parseRegexAlternation(pattern, 0, false);
  if (!parsed) return false;
  return parsed.alternatives.every(isSafeNodeList);
}

export function matchesWildcardPath(path: string, pattern: string): boolean {
  if (!pattern.includes("*")) return path === pattern;
  const parts = pattern.split("*");
  const prefix = parts.shift()!;
  const suffix = parts.pop()!;
  if (!path.startsWith(prefix) || !path.endsWith(suffix)) return false;
  let position = prefix.length;
  const limit = path.length - suffix.length;
  if (position > limit) return false;
  for (const part of parts) {
    if (!part) continue;
    const index = path.indexOf(part, position);
    if (index < 0 || index + part.length > limit) return false;
    position = index + part.length;
  }
  return position <= limit;
}

export function matchesPageviewUrl(
  path: string | null | undefined,
  target: string,
  matchType: FunnelUrlMatchType = "exact",
): boolean {
  if (typeof path !== "string") return false;
  switch (matchType) {
    case "exact":
    case "equals":
      return path === target;
    case "contains":
      return path.includes(target);
    case "starts_with":
      return path.startsWith(target);
    case "ends_with":
      return path.endsWith(target);
    case "not_equals":
      return path !== target;
    case "not_contains":
      return !path.includes(target);
    case "wildcard":
      return matchesWildcardPath(path, target);
    case "regex":
      if (!isSafeFunnelRegex(target)) return false;
      return new RegExp(target).test(path);
  }
}

function isValidPageviewStepValue(value: string, matchType: FunnelUrlMatchType): boolean {
  if (!value || value.length > 1024) return false;
  if (matchType === "regex") return isSafeFunnelRegex(value);
  if (
    matchType === "contains" ||
    matchType === "ends_with" ||
    matchType === "not_contains"
  ) {
    return !/[\u0000-\u001f\u007f]/.test(value);
  }
  if (matchType === "wildcard") {
    return (
      (value.startsWith("/") || value.startsWith("datafest://")) &&
      !/[\u0000-\u001f\u007f]/.test(value)
    );
  }
  return isValidAnalyticsPath(value, { allowPrefixOnly: matchType === "starts_with" });
}

export function validateFunnelSteps(
  rawSteps: unknown,
  opts?: {
    minSteps?: number;
    maxSteps?: number;
    allowOutbound?: boolean;
    allowedUrlMatchTypes?: readonly FunnelUrlMatchType[];
  },
): FunnelStep[] {
  const minSteps = opts?.minSteps ?? MIN_FUNNEL_STEPS;
  const maxSteps = opts?.maxSteps ?? MAX_FUNNEL_STEPS;
  const allowOutbound = opts?.allowOutbound ?? true;
  const allowedMatchTypes = opts?.allowedUrlMatchTypes ?? FUNNEL_URL_MATCH_TYPES;

  if (!Array.isArray(rawSteps) || rawSteps.length < minSteps || rawSteps.length > maxSteps) {
    throw new FunnelValidationError(
      `Supply between ${minSteps} and ${maxSteps} funnel steps.`,
    );
  }

  const normalizedSteps: FunnelStep[] = [];
  for (const item of rawSteps) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new FunnelValidationError("Each funnel step must be an object.");
    }
    const row = item as Record<string, unknown>;
    const rawKind = (row.kind ?? row.type) as unknown;
    if (rawKind !== "goal" && rawKind !== "pageview" && rawKind !== "outbound") {
      throw new FunnelValidationError("Invalid funnel step kind.");
    }
    if (rawKind === "outbound" && !allowOutbound) {
      throw new FunnelValidationError("Outbound funnel steps are not allowed on this endpoint.");
    }
    const rawName = typeof row.name === "string" ? row.name.trim() : "";
    if (!rawName || rawName.length > 80) {
      throw new FunnelValidationError("Each funnel step requires a name of 1 to 80 characters.");
    }

    if (rawKind === "pageview") {
      const rawValue = typeof (row.value ?? row.url) === "string" ? String(row.value ?? row.url).trim() : "";
      const matchType = (row.urlMatchType ?? "exact") as FunnelUrlMatchType;
      if (!allowedMatchTypes.includes(matchType)) {
        throw new FunnelValidationError(`Unsupported urlMatchType: ${String(matchType)}`);
      }
      if (!isValidPageviewStepValue(rawValue, matchType)) {
        throw new FunnelValidationError(
          "Pageview funnel steps require a valid '/' path or 'datafest://(ios|android)/...' virtual URL.",
        );
      }
      const hostname =
        typeof row.hostname === "string" && row.hostname.trim()
          ? row.hostname.trim().toLowerCase()
          : undefined;
      if (hostname !== undefined && (!/^[a-z0-9.-]{1,253}$/.test(hostname))) {
        throw new FunnelValidationError("Invalid step hostname.");
      }
      normalizedSteps.push({
        ...(typeof row.id === "string" && row.id ? { id: row.id } : {}),
        name: rawName,
        kind: "pageview",
        value: rawValue,
        urlMatchType: matchType,
        ...(hostname ? { hostname } : {}),
      });
      continue;
    }

    if (rawKind === "outbound") {
      const rawValue = typeof row.value === "string" ? row.value.trim() : "";
      const target = outboundTarget(rawValue);
      if (!target) {
        throw new FunnelValidationError("Outbound steps require a valid HTTP(S) destination URL.");
      }
      const hostname =
        typeof row.hostname === "string" && row.hostname.trim()
          ? row.hostname.trim().toLowerCase()
          : undefined;
      normalizedSteps.push({
        ...(typeof row.id === "string" && row.id ? { id: row.id } : {}),
        name: rawName,
        kind: "outbound",
        value: target.url,
        ...(hostname ? { hostname } : {}),
      });
      continue;
    }

    const rawGoal = typeof (row.value ?? row.goalName) === "string" ? String(row.value ?? row.goalName).trim() : "";
    const goalCompletionType = (row.goalCompletionType ?? "completed") as "completed" | "not_completed";
    if (goalCompletionType !== "completed" && goalCompletionType !== "not_completed") {
      throw new FunnelValidationError("Invalid goalCompletionType.");
    }
    const lowerGoal = rawGoal.toLowerCase();
    let goalValue: string;
    if (lowerGoal === "payment" || lowerGoal === "@payment") {
      goalValue = "@payment";
    } else {
      const normalized = normalizeGoalName(rawGoal);
      if (!normalized) {
        throw new FunnelValidationError("Invalid funnel goal name.");
      }
      goalValue = normalized;
    }
    const hostname =
      typeof row.hostname === "string" && row.hostname.trim()
        ? row.hostname.trim().toLowerCase()
        : undefined;
    normalizedSteps.push({
      ...(typeof row.id === "string" && row.id ? { id: row.id } : {}),
      name: rawName,
      kind: "goal",
      value: goalValue,
      goalCompletionType,
      ...(hostname ? { hostname } : {}),
    });
  }

  return normalizedSteps;
}

function eventMatchesGoalStep(
  event: FunnelEvaluatableEvent,
  step: FunnelStep,
  asOf?: number,
): boolean {
  if (step.hostname && event.hostname?.toLowerCase() !== step.hostname.toLowerCase()) {
    return false;
  }
  if (step.value === "@payment" || step.value === "payment") {
    if (event.kind !== "capture") return false;
    if (!event.conversionEligible) return false;
    if (
      asOf !== undefined &&
      (event.eligibilityReceivedAt ?? event.receivedAt) > asOf
    ) {
      return false;
    }
    return true;
  }
  return event.kind === "goal" && event.name === step.value;
}

function eventMatchesPositiveStep(
  event: FunnelEvaluatableEvent,
  step: FunnelStep,
  asOf?: number,
): boolean {
  if (step.hostname && event.hostname?.toLowerCase() !== step.hostname.toLowerCase()) {
    return false;
  }
  if (step.kind === "pageview") {
    if (event.kind !== "pageview") return false;
    const normalizedPath = event.path ? sanitizePath(event.path) : event.path;
    return matchesPageviewUrl(normalizedPath, step.value, step.urlMatchType ?? "exact");
  }
  if (step.kind === "outbound") {
    if (event.kind !== "outbound") return false;
    const metadata = event.metadata ?? {};
    if (!metadata.protocol || !metadata.destination) return false;
    const eventUrl = outboundTarget(`${metadata.protocol}://${metadata.destination}`)?.url;
    const expectedUrl = outboundTarget(step.value)?.url;
    return Boolean(eventUrl && expectedUrl && eventUrl === expectedUrl);
  }
  return eventMatchesGoalStep(event, step, asOf);
}

function normalizedReferrerOrigin(referrer?: string | null): string | null {
  if (!referrer) return null;
  try {
    return new URL(referrer).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return referrer.trim().toLowerCase() || null;
  }
}

function bestOriginKey(totals: Map<string, number>): string | null {
  let bestKey: string | null = null;
  let bestValue = 0;
  for (const [key, value] of totals) {
    if (value <= 0) continue;
    if (
      bestKey === null ||
      value > bestValue ||
      (value === bestValue && key.localeCompare(bestKey) < 0)
    ) {
      bestKey = key;
      bestValue = value;
    }
  }
  return bestKey;
}

export function evaluateFunnel(
  steps: readonly FunnelStep[],
  events: readonly FunnelEvaluatableEvent[],
  opts?: {
    funnelId?: string;
    startAt?: number | null;
    endAtExclusive?: number | null;
    asOf?: number;
  },
): FunnelWindowResult {
  const startAt = opts?.startAt ?? null;
  const endAtExclusive = opts?.endAtExclusive ?? null;
  const asOf = opts?.asOf;

  const filtered = events.filter((event) => {
    if (asOf !== undefined && event.receivedAt > asOf) return false;
    if (event.deletedAt !== undefined && event.deletedAt !== null) {
      if (asOf === undefined || event.deletedAt <= asOf) return false;
    }
    if (startAt !== null && event.occurredAt < startAt) return false;
    if (endAtExclusive !== null && event.occurredAt >= endAtExclusive) return false;
    return true;
  });

  const sorted = [...filtered].sort(
    (a, b) =>
      a.occurredAt - b.occurredAt ||
      a.receivedAt - b.receivedAt ||
      a.eventKey.localeCompare(b.eventKey),
  );

  const byVisitor = new Map<string, FunnelEvaluatableEvent[]>();
  const netRevenueByVisitor = new Map<string, number>();

  for (const event of sorted) {
    if (!event.visitorId) continue;
    let list = byVisitor.get(event.visitorId);
    if (!list) {
      list = [];
      byVisitor.set(event.visitorId, list);
    }
    list.push(event);

    if (event.kind === "capture") {
      const eligible =
        event.conversionEligible === true &&
        (asOf === undefined || (event.eligibilityReceivedAt ?? event.receivedAt) <= asOf);
      if (eligible) {
        const amount = event.siteAmountMinor ?? event.amountMinor ?? 0;
        netRevenueByVisitor.set(
          event.visitorId,
          (netRevenueByVisitor.get(event.visitorId) ?? 0) + amount,
        );
      }
    } else if (event.kind === "refund") {
      const amount = event.siteAmountMinor ?? event.amountMinor ?? 0;
      netRevenueByVisitor.set(
        event.visitorId,
        (netRevenueByVisitor.get(event.visitorId) ?? 0) - amount,
      );
    }
  }

  const reachedVisitorsByStep: Array<
    Array<{ visitorId: string; country: string | null; referrer: string | null }>
  > = steps.map(() => []);

  for (const [visitorId, visitorEvents] of byVisitor) {
    let cursorIndex = -1;
    let originCountry: string | null = null;
    let originReferrer: string | null = null;
    let capturedOrigin = false;

    for (let stepIndex = 0; stepIndex < steps.length; stepIndex++) {
      const step = steps[stepIndex];
      const isNegativeGoal =
        step.kind === "goal" && step.goalCompletionType === "not_completed";

      if (isNegativeGoal) {
        let completedAfterCursor = false;
        for (let idx = cursorIndex + 1; idx < visitorEvents.length; idx++) {
          if (eventMatchesGoalStep(visitorEvents[idx], step, asOf)) {
            completedAfterCursor = true;
            break;
          }
        }
        if (completedAfterCursor) break;

        if (!capturedOrigin && visitorEvents.length > 0) {
          const anchorEvent = visitorEvents[Math.max(0, cursorIndex)];
          originCountry = anchorEvent.country ?? null;
          originReferrer = normalizedReferrerOrigin(anchorEvent.referrer);
          capturedOrigin = true;
        }
        reachedVisitorsByStep[stepIndex].push({
          visitorId,
          country: originCountry,
          referrer: originReferrer,
        });
        continue;
      }

      let matchedIndex = -1;
      for (let idx = cursorIndex + 1; idx < visitorEvents.length; idx++) {
        if (eventMatchesPositiveStep(visitorEvents[idx], step, asOf)) {
          matchedIndex = idx;
          break;
        }
      }
      if (matchedIndex === -1) break;

      cursorIndex = matchedIndex;
      if (!capturedOrigin) {
        const firstEvent = visitorEvents[matchedIndex];
        originCountry = firstEvent.country ?? null;
        originReferrer = normalizedReferrerOrigin(firstEvent.referrer);
        capturedOrigin = true;
      }
      reachedVisitorsByStep[stepIndex].push({
        visitorId,
        country: originCountry,
        referrer: originReferrer,
      });
    }
  }

  const firstStepVisitors = reachedVisitorsByStep[0]?.length ?? 0;
  const stepResults: FunnelStepResult[] = steps.map((step, index) => {
    const reached = reachedVisitorsByStep[index];
    const visitors = reached.length;
    const prevVisitors = index > 0 ? reachedVisitorsByStep[index - 1].length : visitors;
    const dropoff = index > 0 ? Math.max(0, prevVisitors - visitors) : 0;
    const dropoffPercent =
      index > 0 && prevVisitors > 0 ? Number(((dropoff / prevVisitors) * 100).toFixed(2)) : 0;
    const ratePercent =
      firstStepVisitors > 0 ? Number(((visitors / firstStepVisitors) * 100).toFixed(2)) : null;

    let revenueMinor = 0;
    const countryRevenue = new Map<string, number>();
    const referrerRevenue = new Map<string, number>();
    let completeCountry = true;
    let completeReferrer = true;

    for (const entry of reached) {
      const value = netRevenueByVisitor.get(entry.visitorId) ?? 0;
      if (value === 0) continue;
      revenueMinor += value;
      if (entry.country) {
        countryRevenue.set(entry.country, (countryRevenue.get(entry.country) ?? 0) + value);
      } else {
        completeCountry = false;
      }
      if (entry.referrer) {
        referrerRevenue.set(entry.referrer, (referrerRevenue.get(entry.referrer) ?? 0) + value);
      } else {
        completeReferrer = false;
      }
    }

    return {
      ...(step.id ? { id: step.id } : {}),
      name: step.name,
      kind: step.kind,
      visitors,
      ratePercent,
      dropoff,
      dropoffPercent,
      revenueMinor,
      bestCountry: completeCountry ? bestOriginKey(countryRevenue) : null,
      bestReferrer: completeReferrer ? bestOriginKey(referrerRevenue) : null,
    };
  });

  return {
    ...(opts?.funnelId ? { funnelId: opts.funnelId } : {}),
    steps: stepResults,
  };
}
