import { describe, expect, it } from 'vitest'
import { parseNavigatorEntry } from '../../../src/browser/parsers.js'

// The test mirror of `src/browser/parsers.ts`.

describe('parseNavigatorEntry', () => {
	it('returns the entry with its own two members alone', () => {
		expect(parseNavigatorEntry({ index: 0, series: 'a', scroll: 40 })).toStrictEqual({
			index: 0,
			series: 'a',
		})
	})

	it('returns undefined for a value that is no entry', () => {
		const values = [
			null,
			undefined,
			'a',
			[0, 'a'],
			{},
			{ index: 0 },
			{ series: 'a' },
			{ index: '0', series: 'a' },
			{ index: 1.5, series: 'a' },
			{ index: -1, series: 'a' },
			{ index: Number.NaN, series: 'a' },
			{ index: 0, series: 1 },
		]
		expect(values.map((value) => parseNavigatorEntry(value))).toEqual(values.map(() => undefined))
	})
})
