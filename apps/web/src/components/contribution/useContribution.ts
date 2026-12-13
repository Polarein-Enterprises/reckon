"use client";

import { startTransition, useCallback, useEffect, useState } from "react";
import { getMyContribution, getProjectBoard, getProjectContribution } from "@/server/actions/contribution";
import type { BoardDTO, MyContributionDTO, ProjectContributionDTO } from "@/server/services/contribution-types";
import type { Result } from "@/server/result";

export interface Loaded<T> {
  data: T | null;
  error: string | null;
  reload: () => void;
}

const OFFLINE = "The server didn’t answer. Check your connection and try again.";

/** Calls a read action when `enabled` and its key change; keeps the last good data while reloading. */
function useRead<T>(key: string | null, read: () => Promise<Result<T>>): Loaded<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  // `read` closes over `key`; the key alone decides when to fetch.
  const reload = useCallback(() => {
    if (key === null) return;
    startTransition(async () => {
      const r = await read().catch(() => null);
      if (r?.ok) {
        setData(r.data);
        setError(null);
      } else setError(r ? r.error.message : OFFLINE);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(reload, [reload]);
  return { data, error, reload };
}

/** 26.1 for the project; `access` says whether the caller sees every row. Loaded once the page mounts. */
export const useProjectContribution = (projectId: string) => useRead<ProjectContributionDTO>(projectId, () => getProjectContribution({ projectId }));

/** The caller's own view (tasks, assessments, standing). Only asked for when `enabled`. */
export const useMyContribution = (projectId: string, enabled: boolean) =>
  useRead<MyContributionDTO>(enabled ? projectId : null, () => getMyContribution({ projectId }));

/** Project board for a month (`YYYY-MM`). Only asked for when `enabled`. */
export const useProjectBoard = (projectId: string, month: string | null, enabled: boolean) =>
  useRead<BoardDTO>(enabled ? `${projectId}|${month ?? ""}` : null, () => getProjectBoard({ projectId, ...(month ? { period: { month } } : {}) }));
