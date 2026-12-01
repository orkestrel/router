import { describe, expect, it } from 'vitest'
import {
	executeScenarios,
	filterMatrixDistinct,
	parseMatrix,
	renderMatrixFindings,
	scanMatrixCases,
	scanMatrixIdle,
	scanMatrixSilent,
} from '@orkestrel/test'
import { createDispatcher, encodePath } from '@src/core'
import { PATH_REFUSED } from '../../setup.js'
import {
	NavigatorScenarioHarness,
	buildNavigatorMatrixCases,
	buildNavigatorMatrixScenarios,
} from '../../setupBrowser.js'
import navigatorMatrixSource from '../../fixtures/matrices/navigator.md?raw'

// The core path grammar on the Chromium host: the host row, and a `|` literal through Chromium's
// URL parser, whose `new URL` and `history.pushState` text is handed to `new Request` and the real
// dispatcher. No fetch, no navigation, and no socket runs; the Node row crosses a real socket.

describe('router path text on Chromium', () => {
	// F6
	it('rewrites only the refused code points beyond the encode set on the Chromium host', () => {
		const ascii = Array.from({ length: 0x80 }, (_, code) => String.fromCharCode(code))
		const rewritten = ascii.filter((char) => {
			const url = new URL('http://x/')
			url.pathname = `/a${char}b`
			return encodePath(url.pathname) !== encodePath(`/a${char}b`)
		})
		expect(rewritten.toSorted()).toEqual([...PATH_REFUSED].toSorted())
	})

	// A2
	it('answers `/a|b` with 200 through Chromium URL parsing of `new URL` and `history.pushState`, handed to `new Request`', async () => {
		const dispatcher = createDispatcher()
		dispatcher.add({ method: 'GET', path: '/a|b', handler: () => new Response('pipe') })
		const fetched = await dispatcher.handle(
			new Request(new URL('/a|b', window.location.origin)),
			undefined,
		)
		const before = window.location.href
		window.history.pushState(null, '', '/a|b')
		const navigated = await dispatcher.handle(new Request(window.location.href), undefined)
		window.history.replaceState(null, '', before)
		expect([fetched.status, navigated.status]).toEqual([200, 200])
		dispatcher.destroy()
	})
})

describe('navigator lifecycle matrix on Chromium', () => {
	const matrix = parseMatrix('navigator', navigatorMatrixSource)

	it('drives StateScenarios through real Navigator instances in Chromium', async () => {
		const harness = new NavigatorScenarioHarness()
		try {
			await expect(
				executeScenarios(buildNavigatorMatrixScenarios(), () => harness),
			).resolves.toBeUndefined()
		} finally {
			await harness.destroy()
		}
	})

	it('matches real Navigator behavior across all matrix rows with zero idle rows', async () => {
		const cases = filterMatrixDistinct(await buildNavigatorMatrixCases())
		const subjects = cases.map((entry) => entry.subject)
		expect(renderMatrixFindings(scanMatrixCases(matrix, cases, 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixIdle(matrix, subjects, 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixSilent(matrix, subjects, 'to', 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixSilent(matrix, subjects, 'committed', 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixSilent(matrix, subjects, 'restored', 'today'))).toBe('')
	})
})
