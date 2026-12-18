"use client";

import { useEffect, useRef, useState } from "react";
import {
  cityKey,
  matchCity,
  placeShard,
  type CityPoint,
  type LiveVisitor,
} from "@datafest/core";
import { WORLD_COUNTRIES } from "./worldCountries";

export { placeShard, type CityPoint } from "@datafest/core";

const countries = new Map(
  WORLD_COUNTRIES.flatMap((country) => [
    [country.code.toLowerCase(), country] as const,
    [country.name.toLowerCase(), country] as const,
  ]),
);

export const locate = (value: string) =>
  countries.get(value.trim().toLowerCase());

export const countryName = (value: string) =>
  locate(value)?.name ?? (value || "Unknown country");

type Gazetteer = Record<string, CityPoint[]>;

export type Place = {
  point: [number, number] | null;
  city: CityPoint | null;
  choices: CityPoint[];
  status:
    | "city"
    | "ambiguous"
    | "country"
    | "loading"
    | "unavailable"
    | "conflict";
};

export const placeKey = (v: Pick<LiveVisitor, "country" | "city">) =>
  cityKey(locate(v.country)?.code ?? "", v.city);

export function resolvePlace(
  v: Pick<LiveVisitor, "country" | "city" | "region">,
  candidates: CityPoint[] | undefined | null,
): Place {
  const country = locate(v.country);
  const center = country?.pin;
  const result: Place = {
    point: center ? [center[0] - 180, 90 - center[1]] : null,
    city: null,
    choices: [],
    status: "country",
  };
  if (!placeKey(v)) return result;
  if (candidates === undefined) return { ...result, status: "loading" };
  if (candidates === null) return { ...result, status: "unavailable" };
  const match = matchCity(country!.code, v.region, candidates);
  return {
    ...result,
    ...match,
    point: match.city ? [match.city[0] / 100, match.city[1] / 100] : result.point,
  };
}

export function useCityPlaces(visitors: LiveVisitor[]) {
  const keys = JSON.stringify(
    [...new Set(visitors.map(placeKey).filter(Boolean))].sort(),
  );
  const known = useRef<Gazetteer>({});
  const [results, setResults] = useState<Record<string, CityPoint[] | null>>({});

  useEffect(() => {
    let active = true;
    const requested: string[] = JSON.parse(keys);
    const buckets = new Map<string, string[]>();
    const result: Record<string, CityPoint[] | null> = {};
    for (const key of requested) {
      if (known.current[key]) {
        result[key] = known.current[key];
        continue;
      }
      const shard = placeShard(key);
      const group = buckets.get(shard) ?? [];
      group.push(key);
      buckets.set(shard, group);
    }
    const pending = [...buckets.entries()];
    async function read() {
      while (active && pending.length) {
        const [shard, cities] = pending.pop()!;
        try {
          const response = await fetch(`/analytics-map/cities/${shard}.bin`);
          if (!response.ok || !response.body) {
            throw new Error("City index unavailable.");
          }
          const data: Gazetteer = await new Response(
            response.body.pipeThrough(new DecompressionStream("gzip")),
          ).json();
          if (!active) return;
          for (const city of cities) {
            result[city] = known.current[city] = data[city] ?? [];
          }
        } catch {
          for (const city of cities) result[city] = null;
        }
      }
    }
    void Promise.all(Array.from({ length: Math.min(4, pending.length) }, read)).then(
      () => {
        if (active) setResults(result);
      },
    );
    return () => {
      active = false;
    };
  }, [keys]);

  return new Map(
    visitors.map((v) => [v.id, resolvePlace(v, results[placeKey(v)])]),
  );
}
