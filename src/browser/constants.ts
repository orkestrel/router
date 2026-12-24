/**
 * Holds how many milliseconds a `HistoryDriver` waits for the landing of a restore before it
 * reports the restore lost.
 *
 * @remarks
 * The browser reports nothing for a `history.go` it drops.
 */
export const TRAVERSAL_LIMIT = 1_000
