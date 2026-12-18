"use client";

import { Suspense, useEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { getDataFestClient } from "./browser";

export type NextPageviewTrackerProps = {
  trackSearchParams?: boolean;
  ignorePrefix?: string;
};

function NextPageviewObserver({
  trackSearchParams = true,
  ignorePrefix,
}: NextPageviewTrackerProps) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const lastTrackedRef = useRef<string>("");

  const search = trackSearchParams ? searchParams?.toString() ?? "" : "";
  const fullPath = search ? `${pathname}?${search}` : pathname;

  useEffect(() => {
    if (!pathname) return;
    if (ignorePrefix && pathname.startsWith(ignorePrefix)) return;
    if (lastTrackedRef.current === fullPath) return;
    lastTrackedRef.current = fullPath;

    const client = getDataFestClient();
    if (client) {
      client.trackPageview(fullPath);
    }
  }, [pathname, fullPath, ignorePrefix]);

  return null;
}

export function NextPageviewTracker(props: NextPageviewTrackerProps) {
  return (
    <Suspense fallback={null}>
      <NextPageviewObserver {...props} />
    </Suspense>
  );
}
