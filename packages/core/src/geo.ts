export type CityPoint = [
  longitudeHundredths: number,
  latitudeHundredths: number,
  regionCode: string,
  regionName: string,
];

export type CityResolutionStatus =
  | "city"
  | "ambiguous"
  | "country"
  | "loading"
  | "unavailable"
  | "conflict";

export type CityGazetteer = Record<string, CityPoint[]>;

const AMBIGUOUS_COUNTRY_REGION_CHECK = new Set(["AU", "CA", "US"]);

export function normalizePlaceName(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function cityKey(countryCode: string, city: string): string {
  const normalizedCountry = countryCode.trim().toUpperCase();
  const normalizedCity = normalizePlaceName(city);
  return /^[A-Z]{2}$/.test(normalizedCountry) && normalizedCity
    ? `${normalizedCountry}|${normalizedCity}`
    : "";
}

export function placeShard(key: string): string {
  let hash = 2166136261;
  for (const char of key) {
    hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
  }
  return (hash & 255).toString(16).padStart(2, "0");
}

export function cityShardRelativePath(shard: string): string {
  if (!/^[0-9a-f]{2}$/i.test(shard)) {
    throw new Error(`Invalid city shard identifier: ${shard}`);
  }
  return `/analytics-map/cities/${shard.toLowerCase()}.bin`;
}

export function cityPointCoordinates(point: CityPoint): [longitude: number, latitude: number] {
  return [point[0] / 100, point[1] / 100];
}

export function matchCity(
  countryCode: string,
  regionName: string,
  candidates: readonly CityPoint[],
): {
  city: CityPoint | null;
  choices: CityPoint[];
  status: "country" | "conflict" | "ambiguous" | "city";
} {
  if (!candidates.length) {
    return { city: null, choices: [], status: "country" };
  }
  const normalizedCountry = countryCode.trim().toUpperCase();
  const region = normalizePlaceName(regionName ?? "");
  const matches = region
    ? candidates.filter(
        (candidate) =>
          normalizePlaceName(candidate[2]) === region ||
          normalizePlaceName(candidate[3]) === region,
      )
    : [];
  if (region && !matches.length && AMBIGUOUS_COUNTRY_REGION_CHECK.has(normalizedCountry)) {
    return { city: null, choices: [], status: "conflict" };
  }
  const choices = matches.length ? [...matches] : [...candidates];
  if (choices.length !== 1) {
    return { city: null, choices, status: "ambiguous" };
  }
  return { city: choices[0], choices: [], status: "city" };
}

function isValidCityPoint(value: unknown): value is CityPoint {
  return (
    Array.isArray(value) &&
    value.length === 4 &&
    typeof value[0] === "number" &&
    Number.isFinite(value[0]) &&
    typeof value[1] === "number" &&
    Number.isFinite(value[1]) &&
    typeof value[2] === "string" &&
    typeof value[3] === "string"
  );
}

export function parseCityShardJson(rawJson: string): CityGazetteer {
  const parsed: unknown = JSON.parse(rawJson);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid city shard payload.");
  }
  const gazetteer: CityGazetteer = {};
  for (const [key, points] of Object.entries(parsed)) {
    if (!Array.isArray(points)) {
      throw new Error(`Invalid city shard entry for ${key}.`);
    }
    const validPoints: CityPoint[] = [];
    for (const point of points) {
      if (!isValidCityPoint(point)) {
        throw new Error(`Invalid city coordinate tuple for ${key}.`);
      }
      validPoints.push([point[0], point[1], point[2], point[3]]);
    }
    gazetteer[key] = validPoints;
  }
  return gazetteer;
}

export async function parseCityShardBytes(bytes: Uint8Array): Promise<CityGazetteer> {
  if (bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("gzip"));
    const jsonText = await new Response(stream).text();
    return parseCityShardJson(jsonText);
  }
  const jsonText = new TextDecoder().decode(bytes);
  return parseCityShardJson(jsonText);
}
