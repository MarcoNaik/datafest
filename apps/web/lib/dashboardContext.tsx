"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { DashboardClient } from "@datafest/core";
import { FetchDashboardClient } from "./fetchDashboardClient";

const DashboardClientContext = createContext<DashboardClient | null>(null);

export function DashboardClientProvider({
  children,
  client,
  baseUrl = "",
}: {
  children: ReactNode;
  client?: DashboardClient;
  baseUrl?: string;
}) {
  const resolvedClient = useMemo(
    () => client ?? new FetchDashboardClient(baseUrl),
    [client, baseUrl],
  );
  return (
    <DashboardClientContext.Provider value={resolvedClient}>
      {children}
    </DashboardClientContext.Provider>
  );
}

export function useDashboardClient(): DashboardClient {
  const client = useContext(DashboardClientContext);
  if (!client) {
    throw new Error("useDashboardClient must be used inside DashboardClientProvider.");
  }
  return client;
}
