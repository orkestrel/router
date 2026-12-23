import type { NavigatorInterface } from '../src/browser/types.js'
import type { PageMeta } from './setupBrowser.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRecorder, waitForDelay } from '@orkestrel/test'
import {
	DOOR_PATHS,
	GUARDED_MODES,
	NavigatorScenarioHarness,
	TestClickVerdict,
	buildDoorRoutes,
	buildNavigatorMatrixCases,
	buildNavigatorMatrixScenarios,
	click,
	createAnchor,
	createScriptedGuard,
	createStubNavigator,
	dispatchOnCommit,
	drainNavigators,
	hideNavigation,
	safeClick,
	setHash,
	settleHash,
	settleHistory,
	startGuardedHistory,
	startNavigator,
	waitForHistory,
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
		try {
			await harness.arrange('listening', { guard: 'unguarded', match: 'hit' })
			expect(harness.readState()).toBe('listening')
			const outcome = await harness.apply('stop')
			expect(outcome).toEqual({ to: 'idle', committed: 'unchanged', restored: 'stayed' })
		} finally {
			await harness.destroy()
		}
		expect(buildNavigatorMatrixScenarios().length).toBeGreaterThan(0)
		expect((await buildNavigatorMatrixCases()).length).toBeGreaterThan(0)
	})
})
