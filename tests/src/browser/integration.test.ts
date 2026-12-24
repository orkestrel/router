import type { NavigatorInterface } from '../../../src/browser/types.js'
import type { PageMeta } from '../../setupBrowser.js'
import { afterEach, describe, expect, it } from 'vitest'
import {
	executeScenarios,
	filterMatrixDistinct,
	parseMatrix,
	renderMatrixFindings,
	scanMatrixCases,
	scanMatrixIdle,
	scanMatrixSilent,
	waitForCondition,
	waitForDelay,
} from '@orkestrel/test'
import { createDispatcher, encodePath } from '@src/core'
import { createHistoryDriver, createNavigationDriver } from '../../../src/browser/index.js'
import { PATH_REFUSED } from '../../setup.js'
import {
	GUARD_ROUTES,
	NavigatorScenarioHarness,
	buildNavigatorMatrixCases,
	buildNavigatorMatrixScenarios,
	createScriptedGuard,
	drainNavigators,
	settleHistory,
	startNavigator,
	traverseHistory,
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

	describe('entry a consumer pushed', () => {
		const navigators: Array<NavigatorInterface<PageMeta>> = []

		afterEach(async () => {
			drainNavigators(navigators)
			await waitForDelay(10)
			settleHistory('/')
		})

		// navigator-58
		it.for([
			{ mode: 'history', name: 'HistoryDriver', prefix: '', create: createHistoryDriver },
			{ mode: 'hash', name: 'HistoryDriver', prefix: '#', create: createHistoryDriver },
			{ mode: 'history', name: 'NavigationDriver', prefix: '', create: createNavigationDriver },
			{ mode: 'hash', name: 'NavigationDriver', prefix: '#', create: createNavigationDriver },
		])(
			'restores the place of the record with no further ask over a $name in $mode mode',
			async ({ mode, prefix, create }) => {
				const verdict = Promise.withResolvers<boolean>()
				const scripted = createScriptedGuard(
					new Map<string, boolean | Promise<boolean>>([['/b 1', verdict.promise]]),
				)
				settleHistory(`${prefix}/a`)
				const { href } = window.location
				const navigator = startNavigator(navigators, GUARD_ROUTES, {
					history: mode === 'history',
					guard: scripted.guard,
					driver: create(),
				})
				await waitForDelay()
				navigator.navigate('/b')
				await waitForDelay()
				await traverseHistory(-1)
				await waitForDelay()
				await traverseHistory(1)
				window.history.pushState(null, '', `${prefix}/e`)
				const pushed = window.location.href
				verdict.resolve(false)
				await waitForDelay()
				expect(window.location.href).toBe(pushed)
				window.history.back()
				await waitForCondition('the record is shown', () => window.location.href === href)
				await waitForDelay()
				expect(scripted.recorder.calls.map(([path]) => path)).toEqual(['/a', '/b', '/a', '/b'])
				expect(navigator.active?.path).toBe('/a')
			},
		)

		it.for([
			{ name: 'HistoryDriver', create: createHistoryDriver },
			{ name: 'NavigationDriver', create: createNavigationDriver },
		])(
			'writes an entry on a navigate to the hash a consumer pushed over a $name',
			async ({ create }) => {
				settleHistory('#/a')
				const navigator = startNavigator(navigators, GUARD_ROUTES, { driver: create() })
				window.history.pushState(null, '', '#/e')
				const key = window.navigation.currentEntry?.key
				navigator.navigate('/e')
				expect(window.navigation.currentEntry?.key).not.toBe(key)
				expect(navigator.active?.path).toBe('/e')
				await traverseHistory(-1)
				await waitForDelay()
				expect(window.navigation.currentEntry?.key).toBe(key)
				expect(navigator.active?.path).toBe('/e')
				await traverseHistory(-1)
				await waitForDelay()
				expect(window.location.hash).toBe('#/a')
				expect(navigator.active?.path).toBe('/a')
			},
		)

		it.for([
			{ name: 'HistoryDriver', create: createHistoryDriver },
			{ name: 'NavigationDriver', create: createNavigationDriver },
		])('writes no entry on a navigate to the hash the place shows over a $name', ({ create }) => {
			settleHistory('#/a')
			const navigator = startNavigator(navigators, GUARD_ROUTES, { driver: create() })
			const key = window.navigation.currentEntry?.key
			const { length } = window.history
			navigator.navigate('/a')
			expect(window.navigation.currentEntry?.key).toBe(key)
			expect(window.history.length).toBe(length)
			expect(navigator.active?.path).toBe('/a')
		})

		it.for([
			{ name: 'HistoryDriver', create: createHistoryDriver },
			{ name: 'NavigationDriver', create: createNavigationDriver },
		])(
			'writes an entry on a navigate to the active route behind a consumer entry over a $name',
			({ create }) => {
				settleHistory('#/a')
				const navigator = startNavigator(navigators, GUARD_ROUTES, { driver: create() })
				window.history.pushState(null, '', '#/e')
				const key = window.navigation.currentEntry?.key
				navigator.navigate('/a')
				expect(window.navigation.currentEntry?.key).not.toBe(key)
				expect(window.location.hash).toBe('#/a')
				expect(navigator.active?.path).toBe('/a')
			},
		)
	})
})
