import type {
	NavigatorDriverInterface,
	NavigatorEntry,
	NavigatorInterface,
	NavigatorOptions,
	NavigatorPlace,
} from '../src/browser/types.js'
import type { MatrixCase, RecorderInterface, StateScenario } from '@orkestrel/test'
import type { NavigatorLifecycleEvent, NavigatorLifecycleState } from './setup.js'
import { buildMatrixSubjects, createRecorder, waitForDelay, waitForEvent } from '@orkestrel/test'
import { createRouter } from '@src/core'
import { createEmitter } from '@orkestrel/emitter'
import {
	createHistoryDriver,
	createNavigationDriver,
	createNavigator,
	entryToId,
	parseNavigatorEntry,
} from '../src/browser/index.js'
import { LANDING_AXES } from './setup.js'

// ── Browser-test setup ─────────────────────────────────────────────────────────
//
// Loaded after `setup.ts` for the `src:browser` project, which runs in a real
// Chromium (DOM available, no `node:*`). Holds the `Navigator` teardown +
// scenario helpers every `src/browser` test reuses — real `location.hash` /
// `history` + real DOM events, no mocks.

/**
 * Destroys and forgets every tracked navigator, so no `hashchange` / `popstate`
 * / click listener leaks across test cases — the shared `afterEach` teardown
 * (the array is emptied in place).
 *
 * @param navigators - The tracked navigators to tear down (emptied in place)
 */
export function drainNavigators(navigators: Array<NavigatorInterface<unknown>>): void {
	while (navigators.length > 0) navigators.pop()?.destroy()
}

/**
 * Resets `location.hash` to empty and lets a pending ASYNC `hashchange` flush
 * (a macrotask) — the shared `beforeEach` pause so a case starts from a
 * quiescent `#''` before any navigator is listening.
 */
export async function settleHash(): Promise<void> {
	window.location.hash = ''
	await waitForDelay()
}

/**
 * Sets `location.hash` and lets its ASYNC `hashchange` flush (a macrotask)
 * BEFORE any navigator is listening — so a test counting `navigate`
 * emissions sees only the navigator's own resolve(s), not a spurious replay.
 *
 * @param value - The hash to set (for example `'#/tokens'`)
 */
export async function setHash(value: string): Promise<void> {
	window.location.hash = value
	await waitForDelay()
}

/**
 * Resets `history` state to a plain root pathname (through `replaceState`) — the
 * `'history'`-mode counterpart of {@link settleHash}, so each `'history'`-mode
 * case starts from a known location with no leftover `pushState` entries
 * driving the next test's resolve.
 *
 * @param pathname - The pathname to reset to (default `'/'`)
 */
export function settleHistory(pathname = '/'): void {
	window.history.replaceState(null, '', pathname)
}

/**
 * Waits for the next `popstate` or `hashchange` the window dispatches, so a case reads what follows
 * a traversal only after the browser has moved the location.
 *
 * @param type - The history event to wait for
 * @returns The delivered event
 */
export function waitForHistory(type: 'popstate' | 'hashchange'): Promise<readonly [Event]> {
	return waitForEvent<readonly [Event]>((listener) => {
		window.addEventListener(type, listener, { once: true })
		return () => window.removeEventListener(type, listener)
	}, type)
}

/**
 * Builds a synthetic same-origin `<a>` element (attached to `document.body`
 * so it participates in `event.composedPath()`) — the fixture every
 * `'history'`-mode link-interception test clicks. Caller removes it (or lets
 * the test's own DOM teardown handle it).
 *
 * @param href - The anchor's `href` (a same-origin path, for example `'/tokens'`)
 * @param options - `target` / `download` set the matching anchor attributes
 * @returns The attached anchor element
 */
export function createAnchor(
	href: string,
	options?: { readonly target?: string; readonly download?: boolean },
): HTMLAnchorElement {
	const anchor = document.createElement('a')
	anchor.href = href
	if (options?.target !== undefined) anchor.target = options.target
	if (options?.download === true) anchor.setAttribute('download', '')
	document.body.append(anchor)
	return anchor
}

/**
 * Dispatches a real, bubbling, cancelable `MouseEvent` for the primary button
 * on a node — the interception test fixture, so a case can assert
 * `event.defaultPrevented` after dispatch without hand-rolling `MouseEvent`
 * init options each time.
 *
 * @param target - The node to click
 * @param options - Modifier keys / button override (defaults: primary button,
 *   no modifiers)
 * @returns The dispatched event (post-dispatch, so `defaultPrevented` reads live)
 */
export function click(
	target: EventTarget,
	options?: {
		readonly metaKey?: boolean
		readonly ctrlKey?: boolean
		readonly shiftKey?: boolean
		readonly altKey?: boolean
		readonly button?: number
	},
): MouseEvent {
	const event = new MouseEvent('click', {
		bubbles: true,
		cancelable: true,
		composed: true,
		button: options?.button ?? 0,
		metaKey: options?.metaKey ?? false,
		ctrlKey: options?.ctrlKey ?? false,
		shiftKey: options?.shiftKey ?? false,
		altKey: options?.altKey ?? false,
	})
	target.dispatchEvent(event)
	return event
}

/**
 * Dispatches a real click through {@link click} while guaranteeing the iframe can
 * NEVER actually navigate — a bubble-phase `window` listener (registered
 * before dispatch, `{ once: true }`) runs AFTER the `Navigator`'s own
 * `document`-level click listener (bubble order: `document` before `window`),
 * records the Navigator's verdict (`event.defaultPrevented`) into `prevented`,
 * then unconditionally calls `event.preventDefault()` so a declined
 * interception can't fall through to the browser's default navigation and
 * kill the test iframe. Assert against the RETURNED `prevented`, not
 * `event.defaultPrevented` read afterward (this guard always leaves it
 * `true`).
 *
 * @param target - The node to click
 * @param options - Forwarded to {@link click} (modifier keys / button)
 * @returns The dispatched `event` plus the recorded `prevented` verdict
 */
export function safeClick(
	target: EventTarget,
	options?: Parameters<typeof click>[1],
): { readonly event: MouseEvent; readonly prevented: boolean } {
	const verdict = new TestClickVerdict()
	window.addEventListener(
		'click',
		(event) => {
			verdict.prevent(event)
		},
		{ once: true },
	)
	const event = click(target, options)
	return { event, prevented: verdict.prevented }
}

/** Records the interception verdict before preventing one click's native action. */
export class TestClickVerdict {
	#prevented = false

	get prevented(): boolean {
		return this.#prevented
	}

	prevent(event: Event): void {
		this.#prevented = event.defaultPrevented
		event.preventDefault()
	}
}

/** Describes a page route's metadata. */
export interface PageMeta {
	readonly page: string
}

/** Creates an inert navigator that records its destruction. */
export function createStubNavigator(
	recorder: ReturnType<typeof createRecorder<readonly [string]>>,
	id: string,
): NavigatorInterface<unknown> {
	return {
		router: createRouter(),
		emitter: createEmitter(),
		active: undefined,
		start: () => {},
		stop: () => {},
		navigate: () => {},
		destroy: () => recorder.handler(id),
	}
}

/** Describes one route a page scenario registers. */
export interface PageRoute {
	readonly path: string
	readonly meta: PageMeta
}

/**
 * Lists the routes the base rows register under `base: '/app'`: `/users` lies inside the base, and
 * `/other/page` is the pattern a link to `/other/page` would hit if the navigator rewrote it under
 * the base.
 */
export const BASE_ROUTES: readonly PageRoute[] = Object.freeze([
	{ path: '/users', meta: { page: 'users' } },
	{ path: '/other/page', meta: { page: 'other' } },
])

/** Lists the routes the guard, veto, re-entrancy, and teardown rows navigate between. */
export const GUARD_ROUTES: readonly PageRoute[] = Object.freeze([
	{ path: '/a', meta: { page: 'a' } },
	{ path: '/b', meta: { page: 'b' } },
	{ path: '/c', meta: { page: 'c' } },
	{ path: '/d', meta: { page: 'd' } },
	{ path: '/e', meta: { page: 'e' } },
])

/** Describes a base whose text the browser encodes in `location.pathname`. */
export interface EncodedBase {
	readonly base: string
	readonly location: string
	readonly pathname: string
	readonly route: PageRoute
	readonly params: Readonly<Record<string, string>>
}

/** Lists the non-ASCII bases the one-form rows strip from the encoded `location.pathname`. */
export const ENCODED_BASES: readonly EncodedBase[] = Object.freeze([
	{
		base: '/café',
		location: '/café/users/7',
		pathname: '/caf%C3%A9/users/7',
		route: { path: '/users/:id', meta: { page: 'user' } },
		params: { id: '7' },
	},
	{
		base: '/日本/',
		location: '/日本/users/8',
		pathname: '/%E6%97%A5%E6%9C%AC/users/8',
		route: { path: '/users/:id', meta: { page: 'user' } },
		params: { id: '8' },
	},
])

/** Lists the hash paths the one-form rows navigate to while the hash already names them. */
export const ENCODED_HASHES: readonly string[] = Object.freeze(['/w/{c}^', '/w/a b', '/w/`q`'])

/** Lists the route a hash row registers, which captures the whole segment under `/w/`. */
export const HASH_ROUTES: readonly PageRoute[] = Object.freeze([
	{ path: '/home', meta: { page: 'home' } },
	{ path: '/w/:name', meta: { page: 'word' } },
])

/** Creates, tracks, and starts a navigator for a page scenario. */
export function startNavigator(
	navigators: Array<NavigatorInterface<PageMeta>>,
	routes: readonly PageRoute[],
	options?: Omit<Partial<NavigatorOptions<PageMeta>>, 'routes'>,
): NavigatorInterface<PageMeta> {
	const navigator = createNavigator<PageMeta>({ routes, ...options })
	navigators.push(navigator)
	navigator.start()
	return navigator
}

/**
 * Creates a navigator over a `NavigationDriver` of its own.
 *
 * @param options - The options of the navigator; a `driver` in them is replaced
 * @returns The navigator
 */
export function createNavigationNavigator(
	options: NavigatorOptions<PageMeta>,
): NavigatorInterface<PageMeta> {
	return createNavigator<PageMeta>({ ...options, driver: createNavigationDriver() })
}

/** Creates, tracks, and starts a navigator over a `NavigationDriver` of its own. */
export function startNavigationNavigator(
	navigators: Array<NavigatorInterface<PageMeta>>,
	routes: readonly PageRoute[],
	options?: Omit<Partial<NavigatorOptions<PageMeta>>, 'routes'>,
): NavigatorInterface<PageMeta> {
	return startNavigator(navigators, routes, { ...options, driver: createNavigationDriver() })
}

/** Describes a guard that answers from a plan and the calls it recorded. */
export interface ScriptedGuard {
	readonly guard: NonNullable<NavigatorOptions<PageMeta>['guard']>
	readonly recorder: RecorderInterface<readonly [path: string, signal: AbortSignal]>
}

/**
 * Creates a guard that records each call's destination and signal, and answers from a plan keyed
 * `<path> <n>`, where `n` counts that path's earlier calls from 0. A call the plan does not name is
 * allowed.
 *
 * @param plan - The verdicts by call key
 * @returns The guard and its recorder
 */
export function createScriptedGuard(
	plan: ReadonlyMap<string, boolean | Promise<boolean>>,
): ScriptedGuard {
	const recorder = createRecorder<readonly [path: string, signal: AbortSignal]>()
	return {
		recorder,
		guard: (to, _from, signal) => {
			const count = recorder.calls.filter(([path]) => path === to.path).length
			recorder.handler(to.path, signal)
			return plan.get(`${to.path} ${count}`) ?? true
		},
	}
}

/**
 * Starts a guarded history-mode navigator at `/a` and navigates it along the paths, so `/a` carries
 * the index 0, each path the next index, and `active` is the last path.
 *
 * @param navigators - The tracked navigators the new one joins
 * @param guard - The guard the navigator asks
 * @param paths - The paths to navigate after `/a`, in order (default `/b`, then `/c`)
 * @param launch - The function that starts the navigator (default {@link startNavigator})
 * @returns The started navigator
 */
export async function startGuardedHistory(
	navigators: Array<NavigatorInterface<PageMeta>>,
	guard: NonNullable<NavigatorOptions<PageMeta>['guard']>,
	paths: readonly string[] = ['/b', '/c'],
	launch: typeof startNavigator = startNavigator,
): Promise<NavigatorInterface<PageMeta>> {
	settleHistory('/a')
	const navigator = launch(navigators, GUARD_ROUTES, { history: true, guard })
	await waitForDelay()
	for (const path of paths) {
		navigator.navigate(path)
		await waitForDelay()
	}
	return navigator
}

/**
 * Starts a guarded hash-mode navigator at `#/a` and navigates it along the paths.
 *
 * @param navigators - The tracked navigators the new one joins
 * @param guard - The guard the navigator asks
 * @param paths - The paths to navigate after `/a`, in order (default `/b`, then `/c`)
 * @param launch - The function that starts the navigator (default {@link startNavigator})
 * @returns The started navigator
 */
export async function startGuardedHash(
	navigators: Array<NavigatorInterface<PageMeta>>,
	guard: NonNullable<NavigatorOptions<PageMeta>['guard']>,
	paths: readonly string[] = ['/b', '/c'],
	launch: typeof startNavigator = startNavigator,
): Promise<NavigatorInterface<PageMeta>> {
	await setHash('#/a')
	const navigator = launch(navigators, GUARD_ROUTES, { guard })
	await waitForDelay()
	for (const path of paths) {
		navigator.navigate(path)
		await waitForDelay()
	}
	return navigator
}

/** Represents one location mode the restore cases run in. */
export interface GuardedMode {
	readonly mode: 'history' | 'hash'
	readonly event: 'popstate' | 'hashchange'
	readonly start: typeof startGuardedHistory
	readonly read: () => string
}

/** Lists the location modes the restore cases run in. */
export const GUARDED_MODES: readonly GuardedMode[] = Object.freeze([
	{
		mode: 'history',
		event: 'popstate',
		start: startGuardedHistory,
		read: () => window.location.pathname,
	},
	{
		mode: 'hash',
		event: 'hashchange',
		start: startGuardedHash,
		read: () => window.location.hash.slice(1),
	},
])

/**
 * Reads how many entries lie between the entry shown and the nearest one at a path up to it.
 *
 * @param path - The path the address of that entry ends with, in its pathname or its hash
 * @returns The distance, 0 on such an entry itself
 */
export function readPosition(path: string): number {
	const shown = window.navigation.currentEntry?.index ?? -1
	const opened = window.navigation
		.entries()
		.slice(0, shown + 1)
		.findLastIndex(({ url }) => url?.endsWith(path))
	if (opened === -1) throw new Error(`no entry up to the one shown is at ${path}`)
	return shown - opened
}

/** Represents one driver the driver-dependent sections run on, with the functions bound to it. */
export interface GuardedDriver {
	readonly name: 'HistoryDriver' | 'NavigationDriver'
	/** Ends the title of a section; empty for the default driver. */
	readonly over: string
	readonly create: (options: NavigatorOptions<PageMeta>) => NavigatorInterface<PageMeta>
	readonly launch: typeof startNavigator
	/** Holds the function that starts a guarded navigator in each location mode. */
	readonly start: {
		readonly history: typeof startGuardedHistory
		readonly hash: typeof startGuardedHash
	}
	/** Reads the state of the entry shown, whose `index` counts the entries from the one at `/a`. */
	readonly state: () => unknown
}

/**
 * Lists the drivers the driver-dependent sections run on. The default driver is the one a navigator
 * makes itself when no `driver` option is given.
 */
export const GUARDED_DRIVERS: readonly GuardedDriver[] = Object.freeze([
	{
		name: 'HistoryDriver',
		over: '',
		create: (options) => createNavigator<PageMeta>(options),
		launch: startNavigator,
		start: { history: startGuardedHistory, hash: startGuardedHash },
		state: () => window.history.state,
	},
	{
		name: 'NavigationDriver',
		over: ' over a NavigationDriver',
		create: createNavigationNavigator,
		launch: startNavigationNavigator,
		start: {
			history: (navigators, guard, paths) =>
				startGuardedHistory(navigators, guard, paths, startNavigationNavigator),
			hash: (navigators, guard, paths) =>
				startGuardedHash(navigators, guard, paths, startNavigationNavigator),
		},
		// This driver writes no state, so the browser's own list gives the index.
		state: () => ({ index: readPosition('/a') }),
	},
])

/** Represents one location mode on one driver; `start` is the one of that mode. */
export interface GuardedRow extends Omit<GuardedDriver, 'start'>, GuardedMode {}

/** Lists each location mode on each driver, the default driver first. */
export const GUARDED_ROWS: readonly GuardedRow[] = Object.freeze(
	GUARDED_DRIVERS.flatMap((driver) =>
		GUARDED_MODES.map((row) => ({
			...driver,
			...row,
			start: driver.start[row.mode],
		})),
	),
)

/**
 * Dispatches one history event as a traversal commits, before the browser's own event and before
 * `finished` settles.
 *
 * @param type - The history event to dispatch
 * @param reached - Reports whether the entry shown is the awaited one
 * @returns A controller that is aborted after the dispatch
 */
export function dispatchOnCommit(
	type: 'popstate' | 'hashchange',
	reached: () => boolean,
): AbortController {
	const waiting = new AbortController()
	window.navigation.addEventListener(
		'currententrychange',
		() => {
			if (!reached()) return
			waiting.abort()
			window.dispatchEvent(new Event(type))
		},
		{ signal: waiting.signal },
	)
	return waiting
}

/**
 * Hides `window.navigation`, the state of a browser without the Navigation API.
 *
 * @returns A function that shows it again
 */
export function hideNavigation(): () => void {
	const descriptor = Object.getOwnPropertyDescriptor(window, 'navigation')
	Object.defineProperty(window, 'navigation', { configurable: true, value: undefined })
	return () => {
		if (descriptor !== undefined) Object.defineProperty(window, 'navigation', descriptor)
	}
}

/** Describes the hold {@link refuseNavigation} keeps on `window.navigation`. */
export interface NavigationRefusal {
	/** Holds the real object, so a case can listen to what the code under test must not read. */
	readonly native: Navigation
	/** Shows the real object at `window.navigation` again. */
	readonly end: () => void
}

/**
 * Makes each read of `window.navigation` throw.
 *
 * @returns The real object and the function that ends the refusal
 */
export function refuseNavigation(): NavigationRefusal {
	const native = window.navigation
	const descriptor = Object.getOwnPropertyDescriptor(window, 'navigation')
	Object.defineProperty(window, 'navigation', {
		configurable: true,
		get: () => {
			throw new Error('window.navigation was read')
		},
	})
	return {
		native,
		end: () => {
			if (descriptor !== undefined) Object.defineProperty(window, 'navigation', descriptor)
		},
	}
}

/** Describes the hold {@link refuseHistory} keeps on `window.history`. */
export interface HistoryRefusal {
	/** Holds the real object. */
	readonly native: History
	/** Shows the real object at `window.history` again. */
	readonly end: () => void
}

/**
 * Makes each read of `window.history` throw.
 *
 * @returns The real object and the function that ends the refusal
 */
export function refuseHistory(): HistoryRefusal {
	const native = window.history
	const descriptor = Object.getOwnPropertyDescriptor(window, 'history')
	Object.defineProperty(window, 'history', {
		configurable: true,
		get: () => {
			throw new Error('window.history was read')
		},
	})
	return {
		native,
		end: () => {
			if (descriptor !== undefined) Object.defineProperty(window, 'history', descriptor)
		},
	}
}

// ── HistoryDriver harness ─────────────────────────────────────────────────────

/** Represents one event of a driver as its name and its payload. */
export type DriverCall = readonly [event: 'land' | 'settle', value: NavigatorPlace | boolean]

/**
 * Records both events of a driver in the order they arrive.
 *
 * @param driver - The driver to observe
 * @returns The recorder of its events
 */
export function recordDriver(driver: NavigatorDriverInterface): RecorderInterface<DriverCall> {
	const recorder = createRecorder<DriverCall>()
	driver.emitter.on('land', (place) => recorder.handler('land', place))
	driver.emitter.on('settle', (landed) => recorder.handler('settle', landed))
	return recorder
}

/**
 * Destroys and forgets every tracked driver, which also ends the timer of a pending restore.
 *
 * @param drivers - The tracked drivers to tear down (emptied in place)
 */
export function drainDrivers(drivers: NavigatorDriverInterface[]): void {
	while (drivers.length > 0) drivers.pop()?.destroy()
}

/**
 * Starts a tracked `HistoryDriver` on an entry it names itself at `/a`.
 *
 * @param drivers - The tracked drivers the new one joins
 * @returns The started driver
 */
export function startHistoryDriver(drivers: NavigatorDriverInterface[]): NavigatorDriverInterface {
	settleHistory('/a')
	const driver = createHistoryDriver()
	drivers.push(driver)
	driver.start()
	return driver
}

/**
 * Starts a tracked `NavigationDriver` on an entry at `/a`.
 *
 * @param drivers - The tracked drivers the new one joins
 * @returns The started driver
 */
export function startNavigationDriver(
	drivers: NavigatorDriverInterface[],
): NavigatorDriverInterface {
	settleHistory('/a')
	const driver = createNavigationDriver()
	drivers.push(driver)
	driver.start()
	return driver
}

/**
 * Moves the browser by a distance and waits for the `popstate` of the landing.
 *
 * @param offset - The entries to move, negative for backward
 */
export async function traverseHistory(offset: number): Promise<void> {
	const arrived = waitForHistory('popstate')
	window.history.go(offset)
	await arrived
}

/**
 * Makes room below the browser's cap on `history.length`, so each of the next pushes changes the
 * length.
 *
 * @param count - The pushes that need room, at least 1
 */
export async function reserveHistory(count: number): Promise<void> {
	for (let entry = 0; entry <= count; entry += 1) window.history.pushState(null, '')
	await traverseHistory(-count - 1)
}

/**
 * Pushes entries up to the browser's cap on `history.length`, so no push from the last entry
 * changes the length.
 */
export function fillHistory(): void {
	// The first push drops any forward entries, so each later one adds to the length below the cap.
	window.history.pushState(null, '')
	const lengths = new Set<number>()
	while (!lengths.has(window.history.length)) {
		lengths.add(window.history.length)
		window.history.pushState(null, '')
	}
}

/**
 * Reads the entry the browser shows.
 *
 * @returns The entry `history.state` holds
 */
export function readEntry(): NavigatorEntry {
	const entry = parseNavigatorEntry(window.history.state)
	if (entry === undefined) throw new Error('the entry shown holds no NavigatorEntry')
	return entry
}

/**
 * Builds a place far beyond the last entry, so a restore to it is a `go` the browser drops.
 *
 * @param href - The address the place carries
 * @returns The place, 900 entries past the one shown
 */
export function buildLostPlace(href: string): NavigatorPlace {
	const { index, series } = readEntry()
	return { id: entryToId({ index: index + 900, series }), href }
}

/**
 * Lands a started `HistoryDriver` on one entry of `landing.md` with a real traversal.
 *
 * @remarks
 * The entries are written past the driver, so it first sees each one when the traversal lands. The
 * restore of an `out` flight begins at `place` and is one the browser drops, so the flight stays
 * out until the landing. A refused restore stalls the driver at `place` before it.
 *
 * @param subject - One combination of `LANDING_AXES`
 * @returns The observed case
 */
export async function observeLanding(subject: MatrixCase['subject']): Promise<MatrixCase> {
	const drivers: NavigatorDriverInterface[] = []
	const driver = startHistoryDriver(drivers)
	const recorder = recordDriver(driver)
	try {
		const { href } = driver.place
		const own = readEntry()
		const lost = buildLostPlace(href)
		// Two writes replace these forward entries, so the length stays equal or falls by two.
		const forward = ['/f1', '/f2', '/f3', '/f4'].slice(subject.length === 'same' ? 2 : 0)
		for (const path of forward) window.history.pushState(null, '', path)
		await traverseHistory(-forward.length)
		if (subject.stall === 'stalled' && driver.restore(driver.place)) {
			throw new Error('a restore to the entry shown began')
		}
		if (subject.flight === 'out' && !driver.restore(lost)) throw new Error('no restore began')
		const states = new Map<unknown, NavigatorEntry | null>([
			['expected', subject.flight === 'out' ? { index: own.index + 900, series: own.series } : own],
			['other index', { index: own.index + 5, series: own.series }],
			['other series', { index: own.index, series: 'other' }],
			['unnamed', null],
		])
		const state = states.get(subject.entry)
		window.history.pushState(state, '', subject.address === 'equal' ? href : '/other')
		window.history.pushState({ index: own.index + 50, series: own.series }, '', '/z')
		await traverseHistory(-1)
		const written = JSON.stringify(window.history.state) !== JSON.stringify(state)
		return {
			label: Object.values(subject).join(':'),
			subject,
			observed: {
				reported: recorder.calls.some(([event]) => event === 'land') ? 'reported' : 'silent',
				ended: recorder.calls.some(([, value]) => value === true) ? 'ended' : 'kept',
				named: written ? 'named' : 'left',
			},
		}
	} finally {
		drainDrivers(drivers)
	}
}

/**
 * Drives a real `HistoryDriver` through every combination of `LANDING_AXES`.
 *
 * @returns The observed cases
 */
export async function buildLandingCases(): Promise<readonly MatrixCase[]> {
	const cases: MatrixCase[] = []
	for (const subject of buildMatrixSubjects(LANDING_AXES)) cases.push(await observeLanding(subject))
	return cases
}

/**
 * Lists the route patterns the Navigator door rows drive: literals the path encoder changes
 * (`é`, `{` and `}`, a space, `^`) beside a plain one.
 */
export const DOOR_PATHS: readonly string[] = Object.freeze([
	'/café',
	'/{c}',
	'/a b',
	'/^w',
	'/plain',
])

/**
 * Builds the door-row route table with one pattern first, so the default fallback names it.
 *
 * @param first - The pattern to register first
 * @returns The routes, each carrying its own pattern as its page
 */
export function buildDoorRoutes(first: string): readonly PageRoute[] {
	return [first, ...DOOR_PATHS.filter((path) => path !== first)].map((path) => ({
		path,
		meta: { page: path },
	}))
}

// ── Navigator matrix browser harness ─────────────────────────────────────────

/** Represents one guard assignment driven against `Navigator` in Chromium. */
export interface NavigatorMatrixGuard {
	readonly guard: 'unguarded' | 'async'
	readonly match: 'hit' | 'miss'
	readonly source: 'request' | 'browser'
	readonly place: 'record' | 'elsewhere'
}

/** Records what one event did to a `Navigator` in Chromium. */
export interface NavigatorObservedOutcome {
	readonly committed: 'committed' | 'unchanged'
	readonly restored: 'restored' | 'stayed'
}

/** Delegates to a real `HistoryDriver` and records each restore that began and each that ended. */
export class RecordingDriver implements NavigatorDriverInterface {
	readonly #driver = createHistoryDriver()
	readonly restores = createRecorder<readonly [NavigatorPlace]>()
	readonly settles = createRecorder<readonly [boolean]>()

	constructor() {
		this.#driver.emitter.on('settle', this.settles.handler)
	}

	get emitter(): NavigatorDriverInterface['emitter'] {
		return this.#driver.emitter
	}

	get place(): NavigatorPlace {
		return this.#driver.place
	}

	start(): void {
		this.#driver.start()
	}

	push(url: URL): NavigatorPlace | undefined {
		return this.#driver.push(url)
	}

	restore(place: NavigatorPlace): boolean {
		const began = this.#driver.restore(place)
		if (began) this.restores.handler(place)
		return began
	}

	stop(): void {
		this.#driver.stop()
	}

	destroy(): void {
		this.#driver.destroy()
	}
}

/**
 * Waits for the end of a restore, also of one the browser drops.
 *
 * @param driver - The driver whose restore is in flight
 */
export async function waitForSettle(driver: NavigatorDriverInterface): Promise<void> {
	await waitForEvent<readonly [boolean]>(
		(listener) => driver.emitter.once('settle', listener),
		'settle',
		{ budget: 5000 },
	)
}

/**
 * Drives real `Navigator` instances over a real `HistoryDriver` in Chromium through every
 * lifecycle state and event of `tests/fixtures/matrices/navigator.md`.
 *
 * @remarks
 * It keeps recorders and the guard's script alone, and reads each state from what the navigator
 * does. From the start of a restore to the reading only microtasks run, so the traversal cannot
 * land between them.
 */
export class NavigatorScenarioHarness {
	readonly #events = createRecorder<readonly [unknown]>()
	readonly #asks = createRecorder<readonly [AbortSignal]>()
	readonly #verdicts = new Map<AbortSignal, PromiseWithResolvers<boolean>>()
	#mode: NavigatorMatrixGuard['guard'] = 'unguarded'
	#driver = new RecordingDriver()
	#navigator = this.#create(this.#driver)

	/**
	 * Reads the lifecycle state from the behavior of the navigator, which ends the scenario.
	 *
	 * @remarks
	 * A restore holds a `navigate` back from the guard, and only a started navigator asks the guard
	 * for a landing.
	 */
	readState(): NavigatorLifecycleState {
		if (this.#navigator.emitter.destroyed) return 'destroyed'
		const guarding = [...this.#verdicts.keys()].some((signal) => !signal.aborted)
		this.#mode = 'async'
		const called = this.#asks.count
		this.#navigator.navigate('/e')
		const restoring = this.#asks.count === called
		const landed = this.#asks.count
		this.#visit('/d?probe')
		const started = this.#asks.count > landed
		if (restoring && !started) return 'idle-restoring'
		if (restoring) return guarding ? 'restoring-guarding' : 'restoring'
		if (guarding) return started ? 'guarding' : 'idle-guarding'
		return started ? 'listening' : 'idle'
	}

	/**
	 * Arranges a fresh `Navigator` into a lifecycle state, at the place and with the pending verdict
	 * the event needs.
	 */
	async arrange(
		from: NavigatorLifecycleState,
		event: NavigatorLifecycleEvent,
		guard: Partial<NavigatorMatrixGuard> = {},
	): Promise<void> {
		await this.destroy()
		settleHistory('/a')
		// The driver must show another place for a landing to reach the place of the record.
		const returning = event === 'arrival' && guard.place === 'record'
		const away = returning || (event !== 'arrival' && guard.place === 'elsewhere')
		switch (from) {
			case 'idle':
				return
			case 'destroyed':
				this.#navigator.destroy()
				return
			case 'idle-guarding':
				this.#mode = 'async'
				this.#navigator.navigate('/b')
				return
			case 'listening':
				if (!away) {
					await this.#listen()
					return
				}
				await this.#rest()
				await this.#settle(false)
				return
			case 'guarding': {
				if (guard.source !== 'browser' && !away) {
					await this.#listen()
					this.#mode = 'async'
					this.#navigator.navigate('/b')
					return
				}
				await this.#arrive()
				if (returning) return
				if (guard.source !== 'browser') {
					this.#navigator.navigate('/c')
				} else if (away === (event === 'verdict-allow')) {
					await this.#answer('verdict-veto')
					this.#visit('/d')
					await this.#settle(true)
				}
				return
			}
			case 'restoring':
				await this.#rest()
				if (!away) return
				await this.#move()
				await this.#answer('verdict-veto')
				return
			case 'restoring-guarding':
				await this.#rest()
				if (away) await this.#move()
				else this.#visit('/c')
				return
			case 'idle-restoring':
				await this.#rest()
				this.#navigator.stop()
		}
	}

	/** Applies one lifecycle event, allows each aborted verdict, and observes the outcome. */
	async apply(
		event: NavigatorLifecycleEvent,
		guard: Partial<NavigatorMatrixGuard> = {},
	): Promise<NavigatorObservedOutcome> {
		const commits = this.#events.count
		const restores = this.#driver.restores.count
		this.#mode = guard.guard ?? 'unguarded'
		switch (event) {
			case 'start':
				if (guard.match === 'miss') settleHistory('/missing')
				this.#navigator.start()
				break
			case 'stop':
				this.#navigator.stop()
				break
			case 'destroy':
				this.#navigator.destroy()
				break
			case 'navigate':
				this.#navigator.navigate(guard.match === 'miss' ? '/missing' : '/c')
				break
			case 'arrival':
				if (guard.place === 'record') this.#return()
				else this.#visit(guard.match === 'miss' ? '/missing' : '/d')
				break
			case 'settle-landed':
			case 'settle-lost':
				await this.#settle(event === 'settle-landed')
				break
			default:
				await this.#answer(event)
		}
		for (const [signal, verdict] of this.#verdicts) if (signal.aborted) verdict.resolve(true)
		await Promise.resolve()
		return {
			committed: this.#events.count > commits ? 'committed' : 'unchanged',
			restored: this.#driver.restores.count > restores ? 'restored' : 'stayed',
		}
	}

	/** Ends any restore in flight, destroys the navigator, and holds a fresh one. */
	async destroy(): Promise<void> {
		this.#navigator.stop()
		if (this.#flying()) {
			if (this.#navigator.emitter.destroyed) await waitForHistory('popstate')
			else await waitForSettle(this.#driver)
		}
		this.#navigator.destroy()
		for (const verdict of this.#verdicts.values()) verdict.resolve(false)
		this.#verdicts.clear()
		settleHistory('/')
		this.#driver = new RecordingDriver()
		this.#navigator = this.#create(this.#driver)
	}

	#create(driver: NavigatorDriverInterface): NavigatorInterface<PageMeta> {
		return createNavigator<PageMeta>({
			routes: GUARD_ROUTES,
			history: true,
			fallback: '/ghost',
			driver,
			on: { navigate: this.#events.handler },
			error: () => {},
			guard: (_to, _from, signal) => this.#judge(signal),
		})
	}

	#judge(signal: AbortSignal): boolean | Promise<boolean> {
		this.#asks.handler(signal)
		if (this.#mode === 'unguarded') return true
		const verdict = Promise.withResolvers<boolean>()
		this.#verdicts.set(signal, verdict)
		return verdict.promise
	}

	#flying(): boolean {
		return this.#driver.restores.count > this.#driver.settles.count
	}

	// Starts at `/a` with a guard that allows.
	async #listen(): Promise<void> {
		this.#mode = 'unguarded'
		this.#navigator.start()
		await Promise.resolve()
	}

	// Lands back on `/a` from `/b` with the verdict pending.
	async #arrive(): Promise<void> {
		await this.#listen()
		this.#navigator.navigate('/b')
		await Promise.resolve()
		this.#mode = 'async'
		await traverseHistory(-1)
	}

	// Refuses that landing, so a real `go(1)` to `/b` is in flight.
	async #rest(): Promise<void> {
		await this.#arrive()
		await this.#answer('verdict-veto')
	}

	// Commits a landing during the restore, so the record leaves `/b`, and lands on `/c`.
	async #move(): Promise<void> {
		this.#mode = 'unguarded'
		this.#visit('/d')
		await Promise.resolve()
		this.#mode = 'async'
		this.#visit('/c')
	}

	// Shows an address on the entry shown and reports it, which leaves a `go` in flight.
	#visit(href: string, state: unknown = window.history.state): void {
		window.history.replaceState(state, '', href)
		window.dispatchEvent(new PopStateEvent('popstate', { state }))
	}

	// Lands on the place of the record: the landing `#move` committed, or the entry pushed last.
	#return(): void {
		if (this.#flying()) {
			this.#visit('/d')
			return
		}
		const { index, series } = readEntry()
		this.#visit('/b', { index: index + 1, series })
	}

	async #answer(event: 'verdict-allow' | 'verdict-veto' | 'guard-throw'): Promise<void> {
		for (const [signal, verdict] of this.#verdicts) {
			if (signal.aborted) continue
			this.#verdicts.delete(signal)
			if (event === 'guard-throw') verdict.reject(new Error('guard rejected'))
			else verdict.resolve(event === 'verdict-allow')
		}
		await Promise.resolve()
	}

	// A push drops the `go` in flight, and the driver reports the loss after its limit. With no
	// restore out, the event reaches the navigator from the driver's emitter.
	async #settle(landed: boolean): Promise<void> {
		if (!this.#flying()) {
			this.#driver.emitter.emit('settle', landed)
			return
		}
		if (!landed) window.history.pushState(window.history.state, '', '/z')
		await waitForSettle(this.#driver)
	}
}

/**
 * Builds typed `StateScenario` entries covering core lifecycle transitions of `navigator.md`
 * against real `Navigator` instances in Chromium.
 *
 * @returns Ordered `StateScenario` definitions
 */
export function buildNavigatorMatrixScenarios(): ReadonlyArray<
	StateScenario<NavigatorLifecycleState, NavigatorLifecycleEvent, NavigatorScenarioHarness>
> {
	const transitions: ReadonlyArray<
		readonly [
			NavigatorLifecycleState,
			NavigatorLifecycleEvent,
			NavigatorLifecycleState,
			Partial<NavigatorMatrixGuard>,
		]
	> = [
		['idle', 'start', 'listening', { guard: 'unguarded', match: 'hit' }],
		['idle', 'start', 'guarding', { guard: 'async', match: 'hit' }],
		['idle', 'navigate', 'idle-guarding', { guard: 'async', match: 'hit' }],
		['idle-guarding', 'verdict-allow', 'idle', {}],
		['idle-guarding', 'verdict-veto', 'idle', {}],
		['idle-guarding', 'stop', 'idle', {}],
		['listening', 'navigate', 'guarding', { guard: 'async', match: 'hit' }],
		['listening', 'stop', 'idle', {}],
		['guarding', 'verdict-allow', 'listening', { source: 'request' }],
		['guarding', 'verdict-veto', 'restoring', { source: 'browser', place: 'elsewhere' }],
		['guarding', 'guard-throw', 'listening', { source: 'request' }],
		['restoring', 'settle-landed', 'listening', { place: 'record' }],
		['restoring', 'arrival', 'restoring-guarding', { guard: 'async', place: 'elsewhere' }],
		['restoring-guarding', 'settle-landed', 'guarding', {}],
		['restoring', 'stop', 'idle-restoring', {}],
		['idle-restoring', 'settle-landed', 'idle', {}],
		['listening', 'destroy', 'destroyed', {}],
		['destroyed', 'start', 'destroyed', {}],
	]
	return transitions.map(([from, event, to, guard]) => ({
		transition: {
			name: `${from} + ${event} -> ${to}`,
			from,
			event,
			to,
		},
		arrange: async (harness, state) => {
			await harness.arrange(state, event, guard)
		},
		act: async (harness, action) => {
			await harness.apply(action, guard)
		},
		assert: (harness, expected) => {
			const state = harness.readState()
			if (state !== expected) throw new Error(`expected state "${expected}", got "${state}"`)
		},
	}))
}

/**
 * Drives real `Navigator` instances in Chromium across representative cases covering every row
 * of `tests/fixtures/matrices/navigator.md`.
 *
 * @returns Observed `MatrixCase` records
 */
export async function buildNavigatorMatrixCases(): Promise<readonly MatrixCase[]> {
	const entries: ReadonlyArray<
		readonly [NavigatorLifecycleState, NavigatorLifecycleEvent, Partial<NavigatorMatrixGuard>]
	> = [
		['idle', 'start', { guard: 'unguarded', match: 'hit' }],
		['idle', 'start', { guard: 'async', match: 'miss' }],
		['idle', 'start', { guard: 'async', match: 'hit' }],
		['idle-guarding', 'start', { guard: 'unguarded', match: 'hit' }],
		['listening', 'start', { place: 'record' }],
		['listening', 'start', { place: 'elsewhere' }],
		['guarding', 'start', {}],
		['restoring', 'start', {}],
		['idle-restoring', 'start', {}],
		['restoring-guarding', 'start', {}],
		['idle', 'stop', {}],
		['idle-guarding', 'stop', {}],
		['listening', 'stop', {}],
		['guarding', 'stop', {}],
		['restoring', 'stop', {}],
		['restoring-guarding', 'stop', {}],
		['idle-restoring', 'stop', {}],
		['idle', 'destroy', {}],
		['idle-guarding', 'destroy', {}],
		['listening', 'destroy', {}],
		['guarding', 'destroy', {}],
		['restoring', 'destroy', {}],
		['restoring-guarding', 'destroy', {}],
		['idle-restoring', 'destroy', {}],
		['destroyed', 'start', {}],
		['destroyed', 'stop', {}],
		['destroyed', 'navigate', {}],
		['destroyed', 'arrival', {}],
		['destroyed', 'verdict-allow', {}],
		['destroyed', 'verdict-veto', {}],
		['destroyed', 'guard-throw', {}],
		['destroyed', 'settle-landed', {}],
		['destroyed', 'settle-lost', {}],
		['destroyed', 'destroy', {}],
		['idle', 'navigate', { guard: 'unguarded', match: 'hit' }],
		['idle', 'navigate', { guard: 'unguarded', match: 'miss' }],
		['idle', 'navigate', { guard: 'async', match: 'hit' }],
		['listening', 'navigate', { guard: 'unguarded', match: 'hit' }],
		['listening', 'navigate', { guard: 'unguarded', match: 'miss' }],
		['listening', 'navigate', { guard: 'async', match: 'hit' }],
		['guarding', 'navigate', { guard: 'async', match: 'hit' }],
		['idle', 'arrival', {}],
		['idle-guarding', 'arrival', {}],
		['idle-restoring', 'arrival', {}],
		['listening', 'arrival', { guard: 'unguarded', match: 'hit', place: 'elsewhere' }],
		['listening', 'arrival', { guard: 'unguarded', match: 'miss', place: 'elsewhere' }],
		['listening', 'arrival', { guard: 'async', match: 'hit', place: 'elsewhere' }],
		['listening', 'arrival', { guard: 'async', match: 'hit', place: 'record' }],
		['guarding', 'arrival', { guard: 'unguarded', match: 'hit', place: 'elsewhere' }],
		['guarding', 'arrival', { guard: 'async', match: 'hit', place: 'elsewhere' }],
		['guarding', 'arrival', { guard: 'async', match: 'hit', source: 'browser', place: 'record' }],
		['restoring', 'arrival', { guard: 'unguarded', match: 'hit', place: 'elsewhere' }],
		['restoring', 'arrival', { guard: 'unguarded', match: 'miss', place: 'elsewhere' }],
		['restoring', 'arrival', { guard: 'async', match: 'hit', place: 'elsewhere' }],
		['restoring', 'arrival', { guard: 'async', match: 'hit', place: 'record' }],
		['restoring-guarding', 'arrival', { guard: 'unguarded', match: 'hit', place: 'elsewhere' }],
		['restoring-guarding', 'arrival', { guard: 'async', match: 'miss', place: 'elsewhere' }],
		['restoring-guarding', 'arrival', { guard: 'async', match: 'hit', place: 'elsewhere' }],
		['restoring-guarding', 'arrival', { guard: 'async', match: 'hit', place: 'record' }],
		['restoring', 'navigate', { guard: 'async', match: 'hit' }],
		['restoring-guarding', 'navigate', { guard: 'unguarded', match: 'hit' }],
		['idle-restoring', 'navigate', { guard: 'unguarded', match: 'hit' }],
		['restoring', 'settle-landed', { place: 'record' }],
		['restoring', 'settle-landed', { place: 'elsewhere' }],
		['restoring', 'settle-lost', { place: 'elsewhere' }],
		['restoring-guarding', 'settle-landed', {}],
		['restoring-guarding', 'settle-lost', {}],
		['idle-restoring', 'settle-landed', {}],
		['idle-restoring', 'settle-lost', {}],
		['idle', 'settle-landed', {}],
		['idle-guarding', 'settle-lost', {}],
		['listening', 'settle-landed', { place: 'record' }],
		['listening', 'settle-landed', { place: 'elsewhere' }],
		['listening', 'settle-lost', { place: 'elsewhere' }],
		['guarding', 'settle-landed', {}],
		['idle', 'verdict-allow', {}],
		['listening', 'verdict-veto', {}],
		['restoring', 'guard-throw', {}],
		['idle-restoring', 'verdict-allow', {}],
		['restoring-guarding', 'verdict-allow', {}],
		['restoring-guarding', 'verdict-veto', {}],
		['restoring-guarding', 'guard-throw', {}],
		['idle-guarding', 'verdict-allow', {}],
		['idle-guarding', 'verdict-veto', {}],
		['idle-guarding', 'guard-throw', {}],
		['guarding', 'verdict-allow', { source: 'request', place: 'record' }],
		['guarding', 'verdict-allow', { source: 'browser', place: 'record' }],
		['guarding', 'verdict-allow', { source: 'browser', place: 'elsewhere' }],
		['guarding', 'verdict-veto', { source: 'request', place: 'record' }],
		['guarding', 'verdict-veto', { source: 'request', place: 'elsewhere' }],
		['guarding', 'verdict-veto', { source: 'browser', place: 'record' }],
		['guarding', 'verdict-veto', { source: 'browser', place: 'elsewhere' }],
		['guarding', 'guard-throw', { source: 'browser', place: 'elsewhere' }],
	]
	const harness = new NavigatorScenarioHarness()
	const cases: MatrixCase[] = []
	try {
		for (const [from, event, guard] of entries) {
			await harness.arrange(from, event, guard)
			const observed = await harness.apply(event, guard)
			cases.push({
				label: `${from}:${event}:${guard.guard ?? 'any'}:${guard.match ?? 'any'}:${guard.source ?? 'any'}:${guard.place ?? 'any'}`,
				subject: {
					from,
					event,
					guard: guard.guard ?? 'unguarded',
					match: guard.match ?? 'hit',
					source: guard.source ?? 'request',
					place: guard.place ?? 'record',
				},
				observed: { to: harness.readState(), ...observed },
			})
		}
		return cases
	} finally {
		await harness.destroy()
	}
}
