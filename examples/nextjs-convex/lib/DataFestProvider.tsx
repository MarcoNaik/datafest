"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { ConvexProvider, ConvexReactClient } from "convex/react";
import { anyApi } from "convex/server";
import {
  createConvexDashboardClient,
  type ConvexDataFestFunctionRefs,
  type ConvexDataFestNodeFunctionRefs,
} from "@datafest/adapter-convex/react";
import type { DashboardClient } from "@datafest/core";

const DataFestDashboardContext = createContext<DashboardClient | null>(null);

export type DataFestConvexProviderProps = {
  convexUrl: string;
  httpBaseUrl?: string;
  children: ReactNode;
};

export function DataFestProvider({
  convexUrl,
  httpBaseUrl,
  children,
}: DataFestConvexProviderProps) {
  const convexClient = useMemo(() => new ConvexReactClient(convexUrl), [convexUrl]);

  const dashboardClient = useMemo(
    () =>
      createConvexDashboardClient({
        client: convexClient,
        functions: anyApi.datafest as unknown as ConvexDataFestFunctionRefs,
        nodeFunctions: anyApi.datafestNode as unknown as ConvexDataFestNodeFunctionRefs,
        httpBaseUrl,
      }),
    [convexClient, httpBaseUrl],
  );

  return (
    <ConvexProvider client={convexClient}>
      <DataFestDashboardContext.Provider value={dashboardClient}>
        {children}
      </DataFestDashboardContext.Provider>
    </ConvexProvider>
  );
}

export function useDataFestDashboard(): DashboardClient {
  const client = useContext(DataFestDashboardContext);
  if (!client) {
    throw new Error("useDataFestDashboard must be used inside DataFestProvider.");
  }
  return client;
}
