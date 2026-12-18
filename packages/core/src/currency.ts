export const DEFAULT_CURRENCY = "USD";

export const ZERO_DECIMAL_CURRENCIES = new Set([
  "BIF",
  "CLP",
  "DJF",
  "GNF",
  "ISK",
  "JPY",
  "KMF",
  "KRW",
  "PYG",
  "RWF",
  "UGX",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF",
]);

export const THREE_DECIMAL_CURRENCIES = new Set([
  "BHD",
  "IQD",
  "JOD",
  "KWD",
  "LYD",
  "OMR",
  "TND",
]);

export const ISO_CURRENCY_RE = /^[A-Z]{3}$/;

export function normalizeCurrencyCode(code: string): string | null {
  const normalized = code.trim().toUpperCase();
  return ISO_CURRENCY_RE.test(normalized) ? normalized : null;
}

export function isValidCurrencyCode(code: string): boolean {
  return normalizeCurrencyCode(code) !== null;
}

export function currencyScale(currency: string): 1 | 100 | 1000 {
  const normalized = currency.trim().toUpperCase();
  if (ZERO_DECIMAL_CURRENCIES.has(normalized)) return 1;
  if (THREE_DECIMAL_CURRENCIES.has(normalized)) return 1000;
  return 100;
}

export function currencyFractionDigits(currency: string): 0 | 2 | 3 {
  const scale = currencyScale(currency);
  if (scale === 1) return 0;
  if (scale === 1000) return 3;
  return 2;
}

export function majorToMinor(majorAmount: number, currency: string): number {
  if (!Number.isFinite(majorAmount)) {
    throw new Error("Currency amount must be finite.");
  }
  const normalized = normalizeCurrencyCode(currency);
  if (!normalized) {
    throw new Error(`Invalid ISO 4217 currency code: ${currency}`);
  }
  const minor = Math.round(majorAmount * currencyScale(normalized));
  if (!Number.isSafeInteger(minor)) {
    throw new Error("Currency minor amount exceeds safe integer precision.");
  }
  return minor;
}

export function minorToMajor(minorAmount: number, currency: string): number {
  if (!Number.isFinite(minorAmount)) {
    throw new Error("Currency minor amount must be finite.");
  }
  const normalized = normalizeCurrencyCode(currency);
  if (!normalized) {
    throw new Error(`Invalid ISO 4217 currency code: ${currency}`);
  }
  return minorAmount / currencyScale(normalized);
}

export function convertMinorWithRate(
  amountMinor: number,
  fromCurrency: string,
  toCurrency: string,
  rateMicros: number,
): number {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new Error("Amount minor must be a safe integer.");
  }
  if (!Number.isFinite(rateMicros) || rateMicros <= 0) {
    throw new Error("FX rateMicros must be positive.");
  }
  const fromCode = normalizeCurrencyCode(fromCurrency);
  const toCode = normalizeCurrencyCode(toCurrency);
  if (!fromCode || !toCode) {
    throw new Error("Invalid currency code for FX conversion.");
  }
  if (fromCode === toCode && rateMicros === 1_000_000) {
    return amountMinor;
  }
  const fromScale = currencyScale(fromCode);
  const toScale = currencyScale(toCode);
  const converted = Math.round((amountMinor * rateMicros * toScale) / (fromScale * 1_000_000));
  if (!Number.isSafeInteger(converted)) {
    throw new Error("Converted minor amount exceeds safe integer precision.");
  }
  return converted;
}

export function addMinorAmounts(a: number, b: number): number {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) {
    throw new Error("Monetary aggregate exceeds safe integer precision.");
  }
  return sum;
}

export function formatMajorCurrency(
  amountMajor: number,
  currency = DEFAULT_CURRENCY,
  opts?: {
    locale?: string;
    compact?: boolean;
    minimumFractionDigits?: number;
    maximumFractionDigits?: number;
  },
): string {
  const code = normalizeCurrencyCode(currency) ?? DEFAULT_CURRENCY;
  const digits = currencyFractionDigits(code);
  const hasFraction = Math.abs(amountMajor % 1) > Number.EPSILON;
  const minDigits = opts?.minimumFractionDigits ?? (hasFraction ? digits : 0);
  const maxDigits = opts?.maximumFractionDigits ?? digits;
  return new Intl.NumberFormat(opts?.locale, {
    style: "currency",
    currency: code,
    notation: opts?.compact ? "compact" : "standard",
    minimumFractionDigits: Math.min(minDigits, maxDigits),
    maximumFractionDigits: maxDigits,
  }).format(amountMajor);
}

export function formatMinorCurrency(
  amountMinor: number,
  currency = DEFAULT_CURRENCY,
  opts?: {
    locale?: string;
    compact?: boolean;
    minimumFractionDigits?: number;
    maximumFractionDigits?: number;
  },
): string {
  const code = normalizeCurrencyCode(currency) ?? DEFAULT_CURRENCY;
  const major = minorToMajor(amountMinor, code);
  return formatMajorCurrency(major, code, opts);
}
