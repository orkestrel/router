import type { NavigatorEntry } from './types.js'
import { isNonNegativeInteger, isRecord, isString } from '@orkestrel/contract'

/**
 * Parses an unknown value, such as `history.state`, to the {@link NavigatorEntry} it holds.
 *
 * @param value - The value to parse
 * @returns The entry with its own two members alone, or `undefined` for any other value
 *
 * @example
 * ```ts
 * parseNavigatorEntry({ index: 2, series: 'a', scroll: 40 }) // { index: 2, series: 'a' }
 * parseNavigatorEntry(null) // undefined
 * ```
 */
export function parseNavigatorEntry(value: unknown): NavigatorEntry | undefined {
	if (!isRecord(value)) return undefined
	const { index, series } = value
	return isNonNegativeInteger(index) && isString(series) ? { index, series } : undefined
}
