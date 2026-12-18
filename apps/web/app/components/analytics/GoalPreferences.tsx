"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { GoalDefinitionEntry, GoalDefinitionPatch } from "@datafest/core";
import { useDashboardClient } from "@/lib/dashboardContext";

export type NormalizedGoalSetting = {
  eventName: string;
  displayName?: string;
  color?: string;
  description?: string;
  hidden?: boolean;
  sortOrder?: number;
};

type GoalPreferencesContextValue = {
  settings: Map<string, NormalizedGoalSetting>;
  busy: boolean;
  warning: string;
  saveDefinitions: (patches: GoalDefinitionPatch[]) => Promise<boolean>;
  resetDefinition: (eventName: string) => Promise<boolean>;
};

const GoalPreferencesContext = createContext<GoalPreferencesContextValue | null>(null);

export function normalizeGoalDefinitions(
  raw: Record<string, GoalDefinitionEntry & { label?: string }> | undefined,
): Map<string, NormalizedGoalSetting> {
  const map = new Map<string, NormalizedGoalSetting>();
  if (!raw) return map;
  for (const [eventName, entry] of Object.entries(raw)) {
    if (!entry) continue;
    map.set(eventName, {
      eventName,
      displayName: entry.displayName ?? entry.label,
      color: entry.color,
      description: entry.description,
      hidden: entry.hidden,
      sortOrder: entry.sortOrder,
    });
  }
  return map;
}

export function GoalPreferencesProvider({
  websiteId,
  definitions,
  onDefinitionsChange,
  readOnly = false,
  children,
}: {
  websiteId: string;
  definitions: Record<string, GoalDefinitionEntry>;
  onDefinitionsChange: (next: Record<string, GoalDefinitionEntry>) => void;
  readOnly?: boolean;
  children: ReactNode;
}) {
  const client = useDashboardClient();
  const [localMap, setLocalMap] = useState<Map<string, NormalizedGoalSetting>>(() =>
    normalizeGoalDefinitions(definitions),
  );
  const [busy, setBusy] = useState(false);
  const [warning, setWarning] = useState("");

  useEffect(() => {
    setLocalMap(normalizeGoalDefinitions(definitions));
  }, [definitions]);

  const saveDefinitions = useCallback(
    async (patches: GoalDefinitionPatch[]): Promise<boolean> => {
      if (readOnly) return false;
      setBusy(true);
      setWarning("");
      try {
        const updated = await client.saveGoalDefinitions(websiteId, patches);
        const nextDefs = JSON.parse(updated.goalDefinitionsJson || "{}") as Record<
          string,
          GoalDefinitionEntry
        >;
        setLocalMap(normalizeGoalDefinitions(nextDefs));
        onDefinitionsChange(nextDefs);
        return true;
      } catch (err) {
        setWarning(err instanceof Error ? err.message : "Could not save goal preferences.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [client, websiteId, readOnly, onDefinitionsChange],
  );

  const resetDefinition = useCallback(
    async (eventName: string): Promise<boolean> => {
      if (readOnly) return false;
      setBusy(true);
      setWarning("");
      try {
        const updated = await client.resetGoalDefinition(websiteId, eventName);
        const nextDefs = JSON.parse(updated.goalDefinitionsJson || "{}") as Record<
          string,
          GoalDefinitionEntry
        >;
        setLocalMap(normalizeGoalDefinitions(nextDefs));
        onDefinitionsChange(nextDefs);
        return true;
      } catch (err) {
        setWarning(err instanceof Error ? err.message : "Could not reset goal preference.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [client, websiteId, readOnly, onDefinitionsChange],
  );

  const value = useMemo<GoalPreferencesContextValue>(
    () => ({ settings: localMap, busy, warning, saveDefinitions, resetDefinition }),
    [localMap, busy, warning, saveDefinitions, resetDefinition],
  );

  return (
    <GoalPreferencesContext.Provider value={value}>
      {children}
    </GoalPreferencesContext.Provider>
  );
}

export function useGoalPreferences(): GoalPreferencesContextValue {
  const ctx = useContext(GoalPreferencesContext);
  if (!ctx) {
    return {
      settings: new Map(),
      busy: false,
      warning: "",
      saveDefinitions: async () => false,
      resetDefinition: async () => false,
    };
  }
  return ctx;
}
