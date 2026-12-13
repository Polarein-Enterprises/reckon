"use client";

import { createContext } from "react";

/** Open requests and blockers per task id, for the marker on task rows and cards. */
export const OpenRequestsContext = createContext<ReadonlyMap<string, number>>(new Map());
