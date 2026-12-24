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
 * @returns The started navigator
 */
export async function startGuardedHistory(
	navigators: Array<NavigatorInterface<PageMeta>>,
	guard: NonNullable<NavigatorOptions<PageMeta>['guard']>,
	paths: readonly string[] = ['/b', '/c'],
): Promise<NavigatorInterface<PageMeta>> {
	settleHistory('/a')
	const navigator = startNavigator(navigators, GUARD_ROUTES, { history: true, guard })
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
 * @returns The started navigator
 */
export async function startGuardedHash(
	navigators: Array<NavigatorInterface<PageMeta>>,
	guard: NonNullable<NavigatorOptions<PageMeta>['guard']>,
	paths: readonly string[] = ['/b', '/c'],
): Promise<NavigatorInterface<PageMeta>> {
	await setHash('#/a')
	const navigator = startNavigator(navigators, GUARD_ROUTES, { guard })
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
 * restore of an `out` flight is one the browser drops, so the flight stays out until the landing.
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
		const states = new Map<unknown, NavigatorEntry | null>([
			['expected', subject.flight === 'out' ? { index: own.index + 900, series: own.series } : own],
			['other index', { index: own.index + 5, series: own.series }],
			['other series', { index: own.index, series: 'other' }],
			['unnamed', null],
		])
		const state = states.get(subject.entry)
		window.history.pushState(state, '', subject.address === 'equal' ? href : '/other')
		window.history.pushState({ index: own.index + 50, series: own.series }, '', '/z')
		if (subject.flight === 'out' && !driver.restore(lost)) throw new Error('no restore began')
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
	readonly indexed: 'indexed' | 'unindexed'
}

/** Records the observed result of driving one `Navigator` transition in Chromium. */
export interface NavigatorObservedOutcome {
	readonly to: NavigatorLifecycleState
	readonly committed: 'committed' | 'unchanged'
	readonly restored: 'restored' | 'stayed'
}

/**
 * Drives real `Navigator` instances in Chromium through every lifecycle state and event of
 * `tests/fixtures/matrices/navigator.md`.
 */
export class NavigatorScenarioHarness {
	readonly #navigators: Array<NavigatorInterface<PageMeta>> = []
	#navigator: NavigatorInterface<PageMeta> | undefined
	#events = createRecorder<readonly [unknown]>()
	#pending: PromiseWithResolvers<boolean> | undefined
	#guardMode: 'unguarded' | 'async' = 'unguarded'
	#hasGuard = false
	#started = false
	#restoring = false
	#source: 'request' | 'browser' = 'request'
	#indexed: 'indexed' | 'unindexed' = 'indexed'

	/** Reads the current lifecycle state of the active `Navigator`. */
	readState(): NavigatorLifecycleState {
		if (this.#navigator === undefined || this.#navigator.emitter.destroyed) return 'destroyed'
		if (this.#restoring) return 'restoring'
		if (this.#pending !== undefined) return this.#started ? 'guarding' : 'idle-guarding'
		return this.#started ? 'listening' : 'idle'
	}

	/** Arranges a real `Navigator` into the requested lifecycle state. */
	async arrange(
		state: NavigatorLifecycleState,
		options?: Partial<NavigatorMatrixGuard>,
	): Promise<void> {
		await this.destroy()
		this.#guardMode = options?.guard ?? 'unguarded'
		this.#source = options?.source ?? 'request'
		this.#indexed = options?.indexed ?? 'indexed'
		this.#started = false
		this.#restoring = false
		this.#pending = undefined
		this.#events = createRecorder<readonly [unknown]>()

		if (state === 'idle') {
			settleHistory('/a')
			this.#navigator = this.#create(this.#guardMode === 'async')
			return
		}
		if (state === 'idle-guarding') {
			settleHistory('/a')
			this.#guardMode = 'async'
			this.#navigator = this.#create(true)
			this.#navigator.navigate('/b')
			return
		}
		if (state === 'listening') {
			settleHistory('/a')
			const guardBefore = this.#guardMode
			this.#guardMode = 'unguarded'
			this.#navigator = this.#create(guardBefore === 'async')
			this.#navigator.start()
			if (guardBefore === 'async') await waitForDelay()
			this.#started = true
			this.#guardMode = guardBefore
			return
		}
		if (state === 'guarding') {
			await this.#arrangeGuarding()
			return
		}
		if (state === 'restoring') {
			await this.#arrangeRestoring()
			return
		}
		settleHistory('/a')
		this.#navigator = this.#create(false)
		this.#navigator.destroy()
	}

	/** Applies one lifecycle event against the real `Navigator` and observes its outcome. */
	async apply(
		event: NavigatorLifecycleEvent,
		guard?: Partial<NavigatorMatrixGuard>,
	): Promise<NavigatorObservedOutcome> {
		if (guard?.guard !== undefined) this.#guardMode = guard.guard
		if (guard?.source !== undefined) this.#source = guard.source
		if (guard?.indexed !== undefined) this.#indexed = guard.indexed
		const match = guard?.match ?? 'hit'
		if (event === 'start') return await this.#applyStart(match)
		if (event === 'stop') return await this.#applyStop()
		if (event === 'navigate') return await this.#applyNavigate(match)
		if (event === 'arrival') return await this.#applyArrival(match)
		if (event === 'verdict-allow') return await this.#applyVerdictAllow()
		if (event === 'verdict-veto') return await this.#applyVerdictVeto()
		if (event === 'guard-throw') return await this.#applyGuardThrow()
		return this.#applyDestroy()
	}

	/** Destroys tracked navigators and settles any pending restore popstate. */
	async destroy(): Promise<void> {
		const restoring = this.#restoring
		this.#pending?.resolve(false)
		this.#pending = undefined
		if (restoring) await waitForHistory('popstate')
		drainNavigators(this.#navigators)
		this.#navigator = undefined
		this.#started = false
		this.#restoring = false
		await waitForDelay(10)
		settleHistory('/')
	}

	#create(withGuard: boolean): NavigatorInterface<PageMeta> {
		this.#hasGuard = withGuard
		const navigator = withGuard
			? createNavigator<PageMeta>({
					routes: GUARD_ROUTES,
					history: true,
					fallback: '/ghost',
					on: { navigate: this.#events.handler },
					error: () => {},
					guard: () => this.#runGuard(),
				})
			: createNavigator<PageMeta>({
					routes: GUARD_ROUTES,
					history: true,
					fallback: '/ghost',
					on: { navigate: this.#events.handler },
					error: () => {},
				})
		this.#navigators.push(navigator)
		return navigator
	}

	#runGuard(): boolean | Promise<boolean> {
		if (this.#guardMode === 'unguarded') return true
		const deferred = Promise.withResolvers<boolean>()
		this.#pending = deferred
		return deferred.promise
	}

	async #arrangeGuarding(): Promise<void> {
		settleHistory('/a')
		this.#guardMode = 'unguarded'
		const navigator = this.#create(true)
		this.#navigator = navigator
		navigator.start()
		await waitForDelay()
		this.#started = true
		if (this.#source === 'browser') {
			navigator.navigate('/b')
			await waitForDelay()
			this.#guardMode = 'async'
			const arrived = waitForHistory('popstate')
			window.history.back()
			await arrived
			if (this.#indexed === 'indexed') return
			const returned = waitForHistory('popstate')
			window.history.forward()
			await returned
			return
		}
		this.#guardMode = 'async'
		navigator.navigate('/b')
	}

	async #arrangeRestoring(): Promise<void> {
		settleHistory('/a')
		this.#guardMode = 'unguarded'
		const navigator = this.#create(true)
		this.#navigator = navigator
		navigator.start()
		await waitForDelay()
		this.#started = true
		navigator.navigate('/b')
		await waitForDelay()
		this.#guardMode = 'async'
		const arrived = waitForHistory('popstate')
		window.history.back()
		await arrived
		const pending = this.#pending
		this.#pending = undefined
		pending?.resolve(false)
		await Promise.resolve()
		await Promise.resolve()
		await Promise.resolve()
		await Promise.resolve()
		this.#restoring = true
	}

	// Resolves a verdict the event must have ended: a navigator that still holds it commits it.
	async #discard(held: PromiseWithResolvers<boolean> | undefined): Promise<void> {
		if (held === undefined) return
		const before = this.#events.count
		held.resolve(true)
		await waitForDelay()
		if (this.#events.count > before) this.#pending = held
	}

	// Lands one browser event and reads whether the navigator commits it or asks the guard for it.
	async #land(target: string): Promise<boolean> {
		const before = this.#events.count
		const held = this.#pending
		const state: NavigatorEntry = { index: 5, series: 'arrival' }
		window.history.pushState(state, '', target)
		window.dispatchEvent(new PopStateEvent('popstate', { state }))
		await waitForDelay()
		return this.#events.count > before || this.#pending !== held
	}

	async #applyStart(match: 'hit' | 'miss'): Promise<NavigatorObservedOutcome> {
		const navigator = this.#navigator
		if (navigator === undefined || navigator.emitter.destroyed) {
			navigator?.start()
			return { to: this.readState(), committed: 'unchanged', restored: 'stayed' }
		}
		const before = this.#events.count
		if (this.#started) {
			navigator.start()
			return {
				to: this.readState(),
				committed: this.#events.count > before ? 'committed' : 'unchanged',
				restored: 'stayed',
			}
		}
		const held = this.#pending
		settleHistory(match === 'hit' ? '/b' : '/missing')
		this.#pending = undefined
		navigator.start()
		if (this.#hasGuard && this.#guardMode === 'unguarded') await waitForDelay()
		await this.#discard(held)
		const committed = this.#events.count > before ? 'committed' : 'unchanged'
		const pending = this.#pending
		this.#started = await this.#land('/d')
		// The guard part of the state is the one the start left, not the one the landing asked for.
		this.#pending = pending
		return { to: this.readState(), committed, restored: 'stayed' }
	}

	async #applyStop(): Promise<NavigatorObservedOutcome> {
		const navigator = this.#navigator
		if (navigator === undefined || navigator.emitter.destroyed) {
			navigator?.stop()
			return { to: this.readState(), committed: 'unchanged', restored: 'stayed' }
		}
		const before = this.#events.count
		const held = this.#pending
		this.#pending = undefined
		navigator.stop()
		if (this.#restoring) await waitForHistory('popstate')
		this.#restoring = false
		await this.#discard(held)
		this.#started = await this.#land('/d')
		return {
			to: this.readState(),
			committed: this.#events.count > before ? 'committed' : 'unchanged',
			restored: 'stayed',
		}
	}

	async #applyNavigate(match: 'hit' | 'miss'): Promise<NavigatorObservedOutcome> {
		const navigator = this.#navigator
		if (navigator === undefined || navigator.emitter.destroyed) {
			navigator?.navigate('/b')
			return { to: this.readState(), committed: 'unchanged', restored: 'stayed' }
		}
		const before = this.#events.count
		const held = this.#pending
		this.#pending = undefined
		navigator.navigate(match === 'hit' ? '/c' : '/missing')
		if (this.#restoring) {
			this.#restoring = this.#pending === undefined
		} else {
			if (this.#hasGuard && this.#guardMode === 'unguarded') await waitForDelay()
			await this.#discard(held)
		}
		return {
			to: this.readState(),
			committed: this.#events.count > before ? 'committed' : 'unchanged',
			restored: 'stayed',
		}
	}

	async #applyArrival(match: 'hit' | 'miss'): Promise<NavigatorObservedOutcome> {
		const navigator = this.#navigator
		if (navigator === undefined || navigator.emitter.destroyed) {
			window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
			return { to: this.readState(), committed: 'unchanged', restored: 'stayed' }
		}
		const before = this.#events.count
		if (this.#restoring) {
			await waitForHistory('popstate')
			this.#restoring = false
		} else if (this.#started) {
			const held = this.#pending
			this.#pending = undefined
			await this.#land(match === 'hit' ? '/d' : '/missing')
			await this.#discard(held)
		} else {
			this.#started = await this.#land('/d')
		}
		return {
			to: this.readState(),
			committed: this.#events.count > before ? 'committed' : 'unchanged',
			restored: 'stayed',
		}
	}

	async #applyVerdictAllow(): Promise<NavigatorObservedOutcome> {
		const pending = this.#pending
		if (pending === undefined) {
			return { to: this.readState(), committed: 'unchanged', restored: 'stayed' }
		}
		const before = this.#events.count
		this.#pending = undefined
		pending.resolve(true)
		await waitForDelay()
		return {
			to: this.readState(),
			committed: this.#events.count > before ? 'committed' : 'unchanged',
			restored: 'stayed',
		}
	}

	async #applyVerdictVeto(): Promise<NavigatorObservedOutcome> {
		const pending = this.#pending
		if (pending === undefined) {
			return { to: this.readState(), committed: 'unchanged', restored: 'stayed' }
		}
		const before = this.#events.count
		this.#pending = undefined
		pending.resolve(false)
		await Promise.resolve()
		const willRestore = this.#started && this.#source === 'browser' && this.#indexed === 'indexed'
		if (willRestore) this.#restoring = true
		else await waitForDelay()
		return {
			to: this.readState(),
			committed: this.#events.count > before ? 'committed' : 'unchanged',
			restored: willRestore ? 'restored' : 'stayed',
		}
	}

	async #applyGuardThrow(): Promise<NavigatorObservedOutcome> {
		const pending = this.#pending
		if (pending === undefined) {
			return { to: this.readState(), committed: 'unchanged', restored: 'stayed' }
		}
		const before = this.#events.count
		this.#pending = undefined
		pending.reject(new Error('guard rejected'))
		await Promise.resolve()
		await Promise.resolve()
		const willRestore = this.#started && this.#source === 'browser' && this.#indexed === 'indexed'
		if (willRestore) this.#restoring = true
		else await waitForDelay()
		return {
			to: this.readState(),
			committed: this.#events.count > before ? 'committed' : 'unchanged',
			restored: willRestore ? 'restored' : 'stayed',
		}
	}

	#applyDestroy(): NavigatorObservedOutcome {
		this.#navigator?.destroy()
		this.#pending = undefined
		this.#started = false
		this.#restoring = false
		return { to: this.readState(), committed: 'unchanged', restored: 'stayed' }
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
		['guarding', 'verdict-veto', 'restoring', { source: 'browser', indexed: 'indexed' }],
		['guarding', 'guard-throw', 'listening', { source: 'request' }],
		['restoring', 'arrival', 'listening', {}],
		['restoring', 'stop', 'idle', {}],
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
			await harness.arrange(state, guard)
		},
		act: async (harness, action) => {
			await harness.apply(action, guard)
		},
		assert: (harness, expected) => {
			if (harness.readState() !== expected) {
				throw new Error(`expected state "${expected}", got "${harness.readState()}"`)
			}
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
		['listening', 'start', {}],
		['guarding', 'start', {}],
		['restoring', 'start', {}],
		['idle', 'stop', {}],
		['idle-guarding', 'stop', {}],
		['listening', 'stop', {}],
		['guarding', 'stop', {}],
		['restoring', 'stop', {}],
		['idle', 'destroy', {}],
		['destroyed', 'start', {}],
		['destroyed', 'stop', {}],
		['destroyed', 'navigate', {}],
		['destroyed', 'arrival', {}],
		['destroyed', 'verdict-allow', {}],
		['destroyed', 'verdict-veto', {}],
		['destroyed', 'guard-throw', {}],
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
		['listening', 'arrival', { guard: 'unguarded', match: 'hit', indexed: 'unindexed' }],
		['listening', 'arrival', { guard: 'unguarded', match: 'miss', indexed: 'unindexed' }],
		['listening', 'arrival', { guard: 'async', match: 'hit', indexed: 'unindexed' }],
		['guarding', 'arrival', { guard: 'async', match: 'hit', indexed: 'unindexed' }],
		['restoring', 'arrival', {}],
		['restoring', 'navigate', { guard: 'async', match: 'hit' }],
		['idle', 'verdict-allow', {}],
		['listening', 'verdict-veto', {}],
		['restoring', 'guard-throw', {}],
		['idle-guarding', 'verdict-allow', {}],
		['idle-guarding', 'verdict-veto', {}],
		['idle-guarding', 'guard-throw', {}],
		['guarding', 'verdict-allow', { source: 'request', indexed: 'indexed' }],
		['guarding', 'verdict-veto', { source: 'request', indexed: 'indexed' }],
		['guarding', 'verdict-veto', { source: 'browser', indexed: 'unindexed' }],
		['guarding', 'verdict-veto', { source: 'browser', indexed: 'indexed' }],
		['guarding', 'guard-throw', { source: 'browser', indexed: 'indexed' }],
	]
	const harness = new NavigatorScenarioHarness()
	const cases: MatrixCase[] = []
	try {
		for (const [from, event, guard] of entries) {
			await harness.arrange(from, guard)
			const observed = await harness.apply(event, guard)
			cases.push({
				label: `${from}:${event}:${guard.guard ?? 'any'}:${guard.match ?? 'any'}:${guard.source ?? 'any'}:${guard.indexed ?? 'any'}`,
				subject: {
					from,
					event,
					guard: guard.guard ?? 'unguarded',
					match: guard.match ?? 'hit',
					source: guard.source ?? 'request',
					indexed: guard.indexed ?? 'indexed',
				},
				observed: { ...observed },
			})
		}
		return cases
	} finally {
		await harness.destroy()
	}
}
