import "server-only";
import { withWorkspace, type Tx } from "../../db/rls";

/**
 * How sync code gets a database transaction. It never holds one across a Notion request: it
 * fetches first, then asks the runner for a short transaction to write.
 */
export type TxRunner = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;

/**
 * Inside a transaction the caller already owns (the first import must be all-or-nothing, tests).
 * Each unit is a savepoint, so a failing page rolls back alone.
 */
export const inTransaction =
  (tx: Tx): TxRunner =>
  (fn) =>
    tx.transaction(fn);

/** Own short transactions, scoped to one workspace (webhook, poll and manual syncs, jobs). */
export const detached =
  (workspaceId: string): TxRunner =>
  (fn) =>
    withWorkspace({ workspaceId, userId: null }, fn);
