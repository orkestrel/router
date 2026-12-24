import type { NavigatorDriverInterface, NavigatorInterface } from '../src/browser/types.js'
import type { PageMeta } from './setupBrowser.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildMatrixSubjects, createRecorder, waitForDelay } from '@orkestrel/test'
import { NavigationDriver } from '../src/browser/drivers/NavigationDriver.js'
import { createHistoryDriver } from '../src/browser/factories.js'
import { entryToId } from '../src/browser/helpers.js'
import { LANDING_AXES, NAVIGATOR_STATES } from './setup.js'
import {
	DOOR_PATHS,
	GUARDED_DRIVERS,
	GUARDED_MODES,
	GUARDED_ROWS,
	GUARD_ROUTES,
	NavigatorScenarioHarness,
	RecordingDriver,
	TestClickVerdict,
	buildDoorRoutes,
	buildLandingCases,
	buildLostPlace,
	buildNavigatorMatrixCases,
	buildNavigatorMatrixScenarios,
	click,
	createAnchor,
	createNavigationNavigator,
	createScriptedGuard,
	createStubNavigator,
	dispatchOnCommit,
	drainDrivers,
	drainNavigators,
	fillHistory,
	hideNavigation,
	observeLanding,
	readEntry,
	readPosition,
	recordDriver,
	refuseHistory,
	refuseNavigation,
	reserveHistory,
	safeClick,
	setHash,
	settleHash,
	settleHistory,
	startGuardedHistory,
	startHistoryDriver,
	startNavigationDriver,
	startNavigationNavigator,
	startNavigator,
	traverseHistory,
	waitForHistory,
	waitForSettle,
} from './setupBrowser.js'

describe('browser setup helpers', () => {
	const navigators: Array<NavigatorInterface<PageMeta | unknown>> = []

	beforeEach(async () => {
		drainNavigators(navigators)
		settleHistory('/')
		await settleHash()
	})

	afterEach(() => {
		drainNavigators(navigators)
	})

	it('destroys every tracked navigator and empties the array from drainNavigators', () => {
		const recorder = createRecorder<readonly [string]>()
		const tracked = [
			createStubNavigator(recorder, 'a'),
			createStubNavigator(recorder, 'b'),
			createStubNavigator(recorder, 'c'),
		]
		drainNavigators(tracked)
		expect(tracked).toHaveLength(0)
		expect(recorder.calls.map(([id]) => id)).toEqual(['c', 'b', 'a'])
	})

	it('leaves an empty array untouched from drainNavigators', () => {
		const tracked: Array<NavigatorInterface<unknown>> = []
		drainNavigators(tracked)
		expect(tracked).toHaveLength(0)
	})

	it('updates and clears window.location.hash from setHash and settleHash', async () => {
		await setHash('#/tokens')
		expect(window.location.hash).toBe('#/tokens')
		await settleHash()
		expect(window.location.hash).toBe('')
	})

	it('resets history pathname from settleHistory and resolves popstate from waitForHistory', async () => {
		settleHistory('/one')
		expect(window.location.pathname).toBe('/one')
		window.history.pushState({ index: 1 }, '', '/two')
		const arrived = waitForHistory('popstate')
		window.history.back()
		const [event] = await arrived
		expect(event.type).toBe('popstate')
		expect(window.location.pathname).toBe('/one')
	})

	it('builds attached anchors and dispatches cancelable clicks safely', () => {
		const anchor = createAnchor('/tokens', { target: '_blank', download: true })
		try {
			expect(anchor.isConnected).toBe(true)
			expect(anchor.target).toBe('_blank')
			expect(anchor.hasAttribute('download')).toBe(true)

			const plain = document.createElement('button')
			document.body.append(plain)
			const clicked = click(plain, { ctrlKey: true, button: 1 })
			expect(clicked.type).toBe('click')
			expect(clicked.ctrlKey).toBe(true)
			expect(clicked.button).toBe(1)

			const verdict = new TestClickVerdict()
			const preventedEvent = new MouseEvent('click', { cancelable: true })
			verdict.prevent(preventedEvent)
			expect(verdict.prevented).toBe(false)
			expect(preventedEvent.defaultPrevented).toBe(true)

			const safe = safeClick(anchor)
			expect(safe.prevented).toBe(false)
			expect(safe.event.defaultPrevented).toBe(true)
			plain.remove()
		} finally {
			anchor.remove()
		}
	})

	it('creates stub navigators, starts navigators, and builds door routes', () => {
		const recorder = createRecorder<readonly [string]>()
		const stub = createStubNavigator(recorder, 'stub')
		stub.start()
		stub.stop()
		stub.navigate('/x')
		stub.destroy()
		expect(recorder.calls).toEqual([['stub']])

		const pageNavigators: Array<NavigatorInterface<PageMeta>> = []
		const started = startNavigator(pageNavigators, buildDoorRoutes('/plain'), { history: true })
		expect(started.active?.path).toBe('/plain')
		expect(buildDoorRoutes('/plain').length).toBe(DOOR_PATHS.length)
		drainNavigators(pageNavigators)
	})

	it('creates scripted guards and starts guarded history scenarios', async () => {
		const plan = new Map<string, boolean | Promise<boolean>>([['/b 0', false]])
		const scripted = createScriptedGuard(plan)
		const matchB = { path: '/b', params: {}, meta: { page: 'b' } }
		const controller = new AbortController()
		expect(scripted.guard(matchB, undefined, controller.signal)).toBe(false)
		expect(scripted.guard(matchB, undefined, controller.signal)).toBe(true)
		expect(scripted.recorder.count).toBe(2)

		const pageNavigators: Array<NavigatorInterface<PageMeta>> = []
		const guarded = await startGuardedHistory(pageNavigators, () => true)
		await waitForDelay()
		expect(guarded.active?.path).toBe('/c')
		drainNavigators(pageNavigators)
	})

	it.for(GUARDED_MODES)('starts a guarded navigator in $mode mode', async ({ start, read }) => {
		const pageNavigators: Array<NavigatorInterface<PageMeta>> = []
		const guarded = await start(pageNavigators, () => true, ['/b'])
		expect(guarded.active?.path).toBe('/b')
		expect(read()).toBe('/b')
		drainNavigators(pageNavigators)
	})

	it.for(GUARDED_DRIVERS)(
		'starts, creates, and reads navigators over a $name',
		async ({ name, create, launch, startHistory, startHash, readState }) => {
			const pageNavigators: Array<NavigatorInterface<PageMeta>> = []
			settleHistory('/a')
			const launched = launch(pageNavigators, GUARD_ROUTES, { history: true })
			launched.navigate('/b')
			expect(readState()).toMatchObject({ index: 1 })
			// Only a `HistoryDriver` writes a state on the entry it pushes.
			expect(window.history.state === null).toBe(name === 'NavigationDriver')
			const created = create({ routes: GUARD_ROUTES, history: true })
			created.navigate('/c')
			expect(window.history.state === null).toBe(name === 'NavigationDriver')
			created.destroy()
			for (const begin of [startHistory, startHash]) {
				const guarded = await begin(pageNavigators, () => true, ['/b', '/c'])
				expect(guarded.active?.path).toBe('/c')
				expect(readState()).toMatchObject({ index: 2 })
				expect(window.history.state === null).toBe(name === 'NavigationDriver')
				drainNavigators(pageNavigators)
			}
		},
	)

	it('lists each location mode on each driver, the default driver first', () => {
		expect(GUARDED_ROWS.map(({ name, mode }) => `${name} ${mode}`)).toEqual([
			'HistoryDriver history',
			'HistoryDriver hash',
			'NavigationDriver history',
			'NavigationDriver hash',
		])
	})

	it.for(GUARDED_ROWS)('starts a guarded navigator in $mode mode over a $name', async (row) => {
		const pageNavigators: Array<NavigatorInterface<PageMeta>> = []
		await row.start(pageNavigators, () => true, ['/b'])
		expect(row.read()).toBe('/b')
		expect(window.history.state === null).toBe(row.name === 'NavigationDriver')
		drainNavigators(pageNavigators)
	})

	it('replaces the driver of the options with a NavigationDriver', () => {
		const pageNavigators: Array<NavigatorInterface<PageMeta>> = []
		settleHistory('/a')
		const driver = createHistoryDriver()
		pageNavigators.push(createNavigationNavigator({ routes: GUARD_ROUTES, history: true, driver }))
		startNavigationNavigator(pageNavigators, GUARD_ROUTES, { history: true, driver })
		expect(window.history.state).toBeNull()
		drainNavigators(pageNavigators)
		expect(driver.emitter.destroyed).toBe(false)
		driver.destroy()
	})

	it('reads the distance from the nearest entry at a path, and throws where none is behind', () => {
		settleHistory('/a')
		expect(readPosition('/a')).toBe(0)
		window.history.pushState(null, '', '/b')
		window.history.pushState(null, '', '/c')
		expect(readPosition('/a')).toBe(2)
		window.history.pushState(null, '', '#/a')
		expect(readPosition('/a')).toBe(0)
		expect(() => readPosition('/never')).toThrow('no entry up to the one shown is at /never')
	})

	it('dispatches one event at the commit of the awaited entry', async () => {
		settleHistory('/first')
		window.history.pushState(null, '', '/second')
		const recorder = createRecorder<readonly [string]>()
		const waiting = dispatchOnCommit('hashchange', () => window.location.pathname === '/first')
		window.addEventListener(
			'hashchange',
			() => {
				recorder.handler(window.location.pathname)
			},
			{ once: true },
		)
		window.history.replaceState(null, '', '/second')
		expect(waiting.signal.aborted).toBe(false)
		const landed = waitForHistory('popstate')
		window.history.back()
		await landed
		expect(waiting.signal.aborted).toBe(true)
		expect(recorder.calls).toEqual([['/first']])
	})

	it('hides window.navigation until the returned function shows it again', () => {
		const present = window.navigation
		const show = hideNavigation()
		expect(window.navigation).toBeUndefined()
		show()
		expect(window.navigation).toBe(present)
	})

	it('runs NavigatorScenarioHarness, scenario builders, and matrix case collectors', async () => {
		const harness = new NavigatorScenarioHarness()
		const arranged: string[] = []
		try {
			for (const state of NAVIGATOR_STATES) {
				await harness.arrange(state, 'stop')
				arranged.push(harness.readState())
			}
			expect(arranged).toEqual([...NAVIGATOR_STATES])
			await harness.arrange('guarding', 'verdict-allow')
			const outcome = await harness.apply('verdict-allow')
			expect(outcome).toEqual({ committed: 'committed', restored: 'stayed' })
			expect(harness.readState()).toBe('listening')
		} finally {
			await harness.destroy()
		}
		expect(buildNavigatorMatrixScenarios().length).toBeGreaterThan(0)
		expect((await buildNavigatorMatrixCases()).length).toBeGreaterThan(0)
	})
})

describe('driver setup helpers', () => {
	const drivers: NavigatorDriverInterface[] = []
	const origin = window.location.origin

	afterEach(() => {
		drainDrivers(drivers)
		settleHistory('/')
	})

	it('makes each read of window.navigation throw until the refusal ends', () => {
		const present = window.navigation
		const refusal = refuseNavigation()
		try {
			expect(refusal.native).toBe(present)
			expect(() => window.navigation).toThrow('window.navigation was read')
		} finally {
			refusal.end()
		}
		expect(window.navigation).toBe(present)
	})

	it('makes each read of window.history throw until the refusal ends', () => {
		const present = window.history
		const refusal = refuseHistory()
		try {
			expect(refusal.native).toBe(present)
			expect(() => window.history).toThrow('window.history was read')
		} finally {
			refusal.end()
		}
		expect(window.history).toBe(present)
	})

	it('records land and settle in the order a driver emits them', async () => {
		const driver = startHistoryDriver(drivers)
		const { place } = driver
		const pushed = driver.push(new URL('/b', origin))
		const recorder = recordDriver(driver)
		const arrived = waitForHistory('popstate')
		expect(driver.restore(place)).toBe(true)
		await arrived
		await traverseHistory(1)
		expect(recorder.calls).toEqual([
			['settle', true],
			['land', pushed],
		])
	})

	it('records the restores and settles of a RecordingDriver, up to waitForSettle', async () => {
		settleHistory('/a')
		const driver = new RecordingDriver()
		drivers.push(driver)
		driver.start()
		const { place } = driver
		expect(driver.restore(place)).toBe(false)
		expect(driver.push(new URL('/b', origin))).toEqual(driver.place)
		expect(driver.restore(place)).toBe(true)
		expect(driver.restores.calls).toEqual([[place]])
		await waitForSettle(driver)
		expect(driver.settles.calls).toEqual([[true]])
		expect(driver.place).toEqual(place)
		driver.stop()
	})

	it('destroys every tracked driver and empties the array from drainDrivers', () => {
		const tracked: NavigatorDriverInterface[] = []
		const started = [startHistoryDriver(tracked), startHistoryDriver(tracked)]
		drainDrivers(tracked)
		expect(tracked).toHaveLength(0)
		expect(started.map((driver) => driver.emitter.destroyed)).toEqual([true, true])
	})

	it('starts a tracked driver on an entry it names at /a', () => {
		const driver = startHistoryDriver(drivers)
		expect(drivers).toEqual([driver])
		expect(window.location.pathname).toBe('/a')
		expect(driver.place).toEqual({ id: entryToId(readEntry()), href: `${origin}/a` })
	})

	it('starts a tracked NavigationDriver on an entry at /a', () => {
		const driver = startNavigationDriver(drivers)
		expect(drivers).toEqual([driver])
		expect(driver).toBeInstanceOf(NavigationDriver)
		expect(driver.place).toEqual({
			id: window.navigation.currentEntry?.key,
			href: `${origin}/a`,
		})
		window.history.pushState(null, '', '/e')
		expect(driver.place.href).toBe(`${origin}/a`)
	})

	it('moves the browser by a distance in either direction from traverseHistory', async () => {
		settleHistory('/one')
		window.history.pushState(null, '', '/two')
		await traverseHistory(-1)
		expect(window.location.pathname).toBe('/one')
		await traverseHistory(1)
		expect(window.location.pathname).toBe('/two')
	})

	it('leaves room for each push after reserveHistory, and none after fillHistory', async () => {
		settleHistory('/full')
		fillHistory()
		const full = window.history.length
		window.history.pushState(null, '', '/last')
		expect(window.history.length).toBe(full)
		await reserveHistory(3)
		expect(window.location.pathname).toBe('/last')
		const lengths = [window.history.length]
		for (const path of ['/one', '/two', '/three']) {
			window.history.pushState(null, '', path)
			lengths.push(window.history.length)
		}
		expect(lengths).toEqual([full, full - 3, full - 2, full - 1])
	})

	it('reads the NavigatorEntry shown and throws where the entry holds none', () => {
		window.history.replaceState({ index: 2, series: 'read' }, '')
		expect(readEntry()).toEqual({ index: 2, series: 'read' })
		settleHistory('/')
		expect(() => readEntry()).toThrow('holds no NavigatorEntry')
	})

	it('builds a place 900 entries past the one shown', () => {
		window.history.replaceState({ index: 2, series: 'lost' }, '')
		expect(buildLostPlace('/lost')).toEqual({
			id: entryToId({ index: 902, series: 'lost' }),
			href: '/lost',
		})
	})

	it('observes one landing of a real driver from observeLanding', async () => {
		const subject = {
			flight: 'none',
			entry: 'unnamed',
			address: 'different',
			length: 'changed',
			stall: 'clear',
		}
		expect(await observeLanding(subject)).toEqual({
			label: 'none:unnamed:different:changed:clear',
			subject,
			observed: { reported: 'reported', ended: 'kept', named: 'named' },
		})
	})

	it('observes every combination of LANDING_AXES from buildLandingCases', async () => {
		const cases = await buildLandingCases()
		expect(cases.map((entry) => entry.subject)).toEqual(buildMatrixSubjects(LANDING_AXES))
	})
})
