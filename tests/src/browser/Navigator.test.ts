import type {
	NavigatorDriverInterface,
	NavigatorEntry,
	NavigatorInterface,
	NavigatorOptions,
} from '../../../src/browser/types.js'
import type { NavigationRefusal, PageMeta } from '../../setupBrowser.js'
import type { RouterMatch } from '../../../src/core/types.js'
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from 'vitest'
import { ContractError } from '@orkestrel/contract'
import { TRAVERSAL_LIMIT } from '../../../src/browser/constants.js'
import {
	createHistoryDriver,
	createNavigationDriver,
	createNavigator,
	Navigator,
	supportsNavigation,
} from '../../../src/browser/index.js'
import { createRecorder, waitForCondition, waitForDelay } from '@orkestrel/test'
import {
	BASE_ROUTES,
	DOOR_PATHS,
	ENCODED_BASES,
	ENCODED_HASHES,
	GUARD_ROUTES,
	GUARDED_DRIVERS,
	GUARDED_ROWS,
	HASH_ROUTES,
	RecordingDriver,
	buildDoorRoutes,
	createAnchor,
	createScriptedGuard,
	dispatchOnCommit,
	startNavigator,
	drainNavigators,
	fillHistory,
	hideNavigation,
	refuseNavigation,
	reserveHistory,
	safeClick,
	setHash,
	settleHash,
	settleHistory,
	waitForHistory,
} from '../../setupBrowser.js'

// The test mirror of `src/browser/Navigator.ts` — pinned in a real Chromium (the
// `src:browser` project) against real `location.hash` / `history` + real DOM
// events (no mocks). Covers hash mode, history mode (base stripping +
// link interception), the guard matrix (sync veto, async allow/veto, supersede,
// throw), the `navigate` event payload, lifecycle idempotence, and a lookup
// through the `router` getter.

// Every navigator started in a test is tracked and destroyed after it, so no
// `hashchange`/`popstate`/click listener leaks across cases (the shared teardown
// shape). `location.hash` and `history` are reset before each case.
const navigators: Array<NavigatorInterface<PageMeta>> = []

describe('Navigator', () => {
	beforeEach(async () => {
		drainNavigators(navigators)
		settleHistory('/')
		await settleHash()
	})

	afterEach(() => {
		drainNavigators(navigators)
	})

	describe('hash mode: resolves current hash + navigate lifecycle', () => {
		it('resolves the current hash on start()', async () => {
			await setHash('#/tokens')
			const navigator = startNavigator(navigators, [
				{ path: '/tokens', meta: { page: 'tokens' } },
				{ path: '/palette', meta: { page: 'palette' } },
			])
			expect(navigator.active?.path).toBe('/tokens')
			expect(navigator.active?.meta).toEqual({ page: 'tokens' })
		})

		it('re-resolves on a real hashchange', async () => {
			const navigator = startNavigator(navigators, [
				{ path: '/tokens', meta: { page: 'tokens' } },
				{ path: '/palette', meta: { page: 'palette' } },
			])
			window.location.hash = '#/palette'
			await waitForDelay()
			expect(navigator.active?.path).toBe('/palette')
		})

		it('extracts :param captures into active', async () => {
			await setHash('#/users/7')
			const navigator = startNavigator(navigators, [{ path: '/users/:id', meta: { page: 'user' } }])
			expect(navigator.active?.params).toEqual({ id: '7' })
		})

		it('prefers a literal over a param (order-independent)', async () => {
			await setHash('#/users/me')
			const navigator = startNavigator(navigators, [
				{ path: '/users/:id', meta: { page: 'user' } },
				{ path: '/users/me', meta: { page: 'me' } },
			])
			expect(navigator.active?.path).toBe('/users/me')
		})

		it('navigates by setting the hash and re-resolving on navigate(path)', async () => {
			const navigator = startNavigator(navigators, [
				{ path: '/tokens', meta: { page: 'tokens' } },
				{ path: '/palette', meta: { page: 'palette' } },
			])
			navigator.navigate('/palette')
			await waitForDelay()
			expect(window.location.hash).toBe('#/palette')
			expect(navigator.active?.path).toBe('/palette')
		})

		it('re-resolves synchronously on navigate(path) when the destination is already the active hash', async () => {
			await setHash('#/tokens')
			const navigator = startNavigator(navigators, [{ path: '/tokens', meta: { page: 'tokens' } }])
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			navigator.emitter.on('navigate', recorder.handler)
			navigator.navigate('/tokens') // same hash → no hashchange fires → resolves directly
			expect(recorder.count).toBe(1)
			expect(recorder.calls[0]?.[0].path).toBe('/tokens')
		})

		it('falls back to the first route on an unknown hash', async () => {
			await setHash('#/does-not-exist')
			const navigator = startNavigator(navigators, [
				{ path: '/tokens', meta: { page: 'tokens' } },
				{ path: '/palette', meta: { page: 'palette' } },
			])
			expect(navigator.active?.path).toBe('/tokens')
		})

		it('honors an explicit fallback path', async () => {
			await setHash('#/nope')
			const navigator = startNavigator(
				navigators,
				[
					{ path: '/tokens', meta: { page: 'tokens' } },
					{ path: '/palette', meta: { page: 'palette' } },
				],
				{ fallback: '/palette' },
			)
			expect(navigator.active?.path).toBe('/palette')
		})

		it('leaves active undefined and emits nothing when the fallback itself matches nothing', async () => {
			await setHash('#/nope')
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			const navigator = createNavigator<PageMeta>({
				routes: [{ path: '/tokens', meta: { page: 'tokens' } }],
				fallback: '/ghost',
				on: { navigate: recorder.handler },
			})
			navigators.push(navigator)
			navigator.start()
			expect(navigator.active).toBeUndefined()
			expect(recorder.count).toBe(0)
		})

		// The click fires a `popstate` whose own state is `null`, while the entry keeps its state.
		it.for(GUARDED_DRIVERS)(
			'changes nothing on a click on a plain link to the hash shown with a $name',
			async ({ launch }) => {
				await setHash('#/a')
				const seen: string[] = []
				const navigator = launch(navigators, GUARD_ROUTES, {
					guard: (to) => {
						seen.push(to.path)
						return true
					},
				})
				await waitForDelay()
				const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
				navigator.emitter.on('navigate', recorder.handler)
				const { active } = navigator
				const state: unknown = window.history.state
				const anchor = createAnchor('#/a')
				try {
					const landed = waitForHistory('popstate')
					anchor.click()
					const [event] = await landed
					expect(event).toHaveProperty('state', null)
					await waitForDelay(250)
				} finally {
					anchor.remove()
				}
				expect(seen).toEqual(['/a'])
				expect(recorder.count).toBe(0)
				expect(active?.path).toBe('/a')
				expect(navigator.active).toBe(active)
				expect(window.history.state).toEqual(state)
			},
		)
	})

	describe('history mode: pushState/popstate + base stripping', () => {
		it('resolves the current pathname on start()', () => {
			settleHistory('/tokens')
			const navigator = startNavigator(
				navigators,
				[
					{ path: '/tokens', meta: { page: 'tokens' } },
					{ path: '/palette', meta: { page: 'palette' } },
				],
				{ history: true },
			)
			expect(navigator.active?.path).toBe('/tokens')
		})

		it('pushes state and resolves synchronously on navigate(path)', () => {
			const navigator = startNavigator(
				navigators,
				[
					{ path: '/tokens', meta: { page: 'tokens' } },
					{ path: '/palette', meta: { page: 'palette' } },
				],
				{ history: true },
			)
			navigator.navigate('/palette')
			expect(window.location.pathname).toBe('/palette')
			expect(navigator.active?.path).toBe('/palette')
		})

		it('re-resolves on a real popstate (browser back)', async () => {
			const navigator = startNavigator(
				navigators,
				[
					{ path: '/tokens', meta: { page: 'tokens' } },
					{ path: '/palette', meta: { page: 'palette' } },
				],
				{ history: true },
			)
			navigator.navigate('/tokens') // both traversal entries belong to THIS test — no cross-test history reliance
			navigator.navigate('/palette')
			expect(navigator.active?.path).toBe('/palette')
			const navigated = new Promise<void>((resolve) => {
				navigator.emitter.once('navigate', () => resolve())
			})
			window.history.back()
			await navigated
			expect(navigator.active?.path).toBe('/tokens')
		})

		it('strips a configured base before matching', () => {
			settleHistory('/app/users/7')
			const navigator = startNavigator(
				navigators,
				[{ path: '/users/:id', meta: { page: 'user' } }],
				{
					history: true,
					base: '/app',
				},
			)
			expect(navigator.active?.path).toBe('/users/:id')
			expect(navigator.active?.params).toEqual({ id: '7' })
		})

		it('composes the configured base back onto pushState on navigate(path)', () => {
			settleHistory('/app')
			const navigator = startNavigator(
				navigators,
				[{ path: '/users/:id', meta: { page: 'user' } }],
				{
					history: true,
					base: '/app',
				},
			)
			navigator.navigate('/users/9')
			expect(window.location.pathname).toBe('/app/users/9')
			expect(navigator.active?.params).toEqual({ id: '9' })
		})
	})

	describe('history mode: link interception', () => {
		it('intercepts a plain left-click on a same-origin link when intercept is true', () => {
			settleHistory('/')
			const navigator = startNavigator(
				navigators,
				[
					{ path: '/', meta: { page: 'home' } },
					{ path: '/tokens', meta: { page: 'tokens' } },
				],
				{ history: true, intercept: true },
			)
			const anchor = createAnchor('/tokens')
			try {
				const { prevented } = safeClick(anchor)
				expect(prevented).toBe(true)
				expect(window.location.pathname).toBe('/tokens')
				expect(navigator.active?.path).toBe('/tokens')
			} finally {
				anchor.remove()
			}
		})

		it('skips interception when intercept is false (default)', () => {
			settleHistory('/')
			startNavigator(
				navigators,
				[
					{ path: '/', meta: { page: 'home' } },
					{ path: '/tokens', meta: { page: 'tokens' } },
				],
				{ history: true },
			)
			const anchor = createAnchor('/tokens')
			try {
				const { prevented } = safeClick(anchor)
				expect(prevented).toBe(false)
			} finally {
				anchor.remove()
			}
		})

		it('skips interception for a click carrying a modifier key', () => {
			settleHistory('/')
			startNavigator(
				navigators,
				[
					{ path: '/', meta: { page: 'home' } },
					{ path: '/tokens', meta: { page: 'tokens' } },
				],
				{ history: true, intercept: true },
			)
			const anchor = createAnchor('/tokens')
			try {
				const { prevented } = safeClick(anchor, { metaKey: true })
				expect(prevented).toBe(false)
				expect(window.location.pathname).toBe('/')
			} finally {
				anchor.remove()
			}
		})

		it('skips interception for a targeted link', () => {
			settleHistory('/')
			startNavigator(
				navigators,
				[
					{ path: '/', meta: { page: 'home' } },
					{ path: '/tokens', meta: { page: 'tokens' } },
				],
				{ history: true, intercept: true },
			)
			const anchor = createAnchor('/tokens', { target: '_blank' })
			try {
				const { prevented } = safeClick(anchor)
				expect(prevented).toBe(false)
			} finally {
				anchor.remove()
			}
		})

		it('skips interception for a download link', () => {
			settleHistory('/')
			startNavigator(
				navigators,
				[
					{ path: '/', meta: { page: 'home' } },
					{ path: '/tokens', meta: { page: 'tokens' } },
				],
				{ history: true, intercept: true },
			)
			const anchor = createAnchor('/tokens', { download: true })
			try {
				const { prevented } = safeClick(anchor)
				expect(prevented).toBe(false)
			} finally {
				anchor.remove()
			}
		})
	})

	describe.for(GUARDED_DRIVERS)('guard matrix$over', ({ create, launch }) => {
		it('commits when the guard synchronously allows', async () => {
			await setHash('#/tokens')
			const navigator = launch(navigators, [{ path: '/tokens', meta: { page: 'tokens' } }], {
				guard: () => true,
			})
			await waitForDelay() // the guard's verdict is always awaited, even when returned synchronously
			expect(navigator.active?.path).toBe('/tokens')
		})

		it('vetoes synchronously — active stays unchanged, nothing emitted', async () => {
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			const navigator = create({
				routes: [{ path: '/tokens', meta: { page: 'tokens' } }],
				guard: () => false,
				on: { navigate: recorder.handler },
			})
			navigators.push(navigator)
			navigator.start()
			await waitForDelay()
			expect(navigator.active).toBeUndefined()
			expect(recorder.count).toBe(0)
		})

		it('commits after an async allow', async () => {
			const deferred = Promise.withResolvers<boolean>()
			const navigator = launch(navigators, [{ path: '/tokens', meta: { page: 'tokens' } }], {
				guard: () => deferred.promise,
			})
			expect(navigator.active).toBeUndefined() // guard still pending
			deferred.resolve(true)
			await waitForDelay()
			expect(navigator.active?.path).toBe('/tokens')
		})

		it('discards an async veto — active stays unchanged, nothing emitted', async () => {
			const deferred = Promise.withResolvers<boolean>()
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			const navigator = create({
				routes: [{ path: '/tokens', meta: { page: 'tokens' } }],
				guard: () => deferred.promise,
				on: { navigate: recorder.handler },
			})
			navigators.push(navigator)
			navigator.start()
			deferred.resolve(false)
			await waitForDelay()
			expect(navigator.active).toBeUndefined()
			expect(recorder.count).toBe(0)
		})

		it('discards a slow guard for navigation A when navigation B lands first', async () => {
			const first = Promise.withResolvers<boolean>()
			const seenAborted: boolean[] = []
			const navigator = create({
				routes: [
					{ path: '/a', meta: { page: 'a' } },
					{ path: '/b', meta: { page: 'b' } },
				],
				history: true,
				guard: (to, _from, signal) => {
					if (to.path === '/a') {
						return first.promise.then(() => {
							seenAborted.push(signal.aborted)
							return true
						})
					}
					return true // navigation B allows synchronously
				},
			})
			navigators.push(navigator)
			settleHistory('/')
			navigator.navigate('/a') // guard pending, supersede handle A minted
			navigator.navigate('/b') // supersedes A, B's own guard resolves in a microtask
			await waitForDelay()
			expect(navigator.active?.path).toBe('/b')
			first.resolve(true) // A's stale verdict arrives after supersession
			await waitForDelay()
			// A's verdict must be discarded — active stays on B.
			expect(navigator.active?.path).toBe('/b')
			expect(seenAborted).toEqual([true])
		})

		it('supersedes and aborts a pending guarded navigation on a total miss (no path match, no fallback match)', async () => {
			const deferred = Promise.withResolvers<boolean>()
			const seenAborted: boolean[] = []
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			const navigator = create({
				routes: [{ path: '/a', meta: { page: 'a' } }],
				history: true,
				fallback: '/ghost',
				guard: (_to, _from, signal) =>
					deferred.promise.then((verdict) => {
						seenAborted.push(signal.aborted)
						return verdict
					}),
				on: { navigate: recorder.handler },
			})
			navigators.push(navigator)
			settleHistory('/')
			navigator.navigate('/a') // guard pending, supersede handle minted
			navigator.navigate('/nope') // total miss — path AND fallback both match nothing — must supersede
			expect(navigator.active).toBeUndefined()
			deferred.resolve(true) // the superseded guard's stale verdict arrives after the miss
			await waitForDelay()
			expect(navigator.active).toBeUndefined()
			expect(recorder.count).toBe(0)
			expect(seenAborted).toEqual([true])
		})

		it('vetoes and routes to the error handler when a guard throws', async () => {
			const errors: Array<[error: unknown, event: string]> = []
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			const navigator = create({
				routes: [{ path: '/tokens', meta: { page: 'tokens' } }],
				guard: () => {
					throw new Error('guard exploded')
				},
				on: { navigate: recorder.handler },
				error: (error, event) => {
					errors.push([error, event])
				},
			})
			navigators.push(navigator)
			navigator.start()
			await waitForDelay()
			expect(navigator.active).toBeUndefined()
			expect(recorder.count).toBe(0)
			expect(errors).toHaveLength(1)
			expect(errors[0]?.[1]).toBe('navigate')
			expect(errors[0]?.[0]).toBeInstanceOf(Error)
		})

		it('vetoes without emitting when an async guard rejects', async () => {
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			const errors: unknown[] = []
			const navigator = create({
				routes: [{ path: '/tokens', meta: { page: 'tokens' } }],
				guard: () => Promise.reject(new Error('async guard rejected')),
				on: { navigate: recorder.handler },
				error: (error) => errors.push(error),
			})
			navigators.push(navigator)
			navigator.start()
			await waitForDelay()
			expect(navigator.active).toBeUndefined()
			expect(recorder.count).toBe(0)
			expect(errors).toHaveLength(1)
		})

		it('commits nothing and hands the error to the handler when the browser refuses an allowed push', async () => {
			settleHistory('/a')
			const errors: Array<[error: unknown, event: string]> = []
			const navigator = launch(navigators, GUARD_ROUTES, {
				history: true,
				guard: () => true,
				error: (error, event) => {
					errors.push([error, event])
				},
			})
			await waitForDelay()
			const { length } = window.history
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			navigator.emitter.on('navigate', recorder.handler)
			// The origin leaves out the user name, and `pushState` refuses another one.
			navigator.navigate(`//user@${window.location.host}/b`)
			await waitForDelay()
			expect(errors).toEqual([[expect.objectContaining({ name: 'SecurityError' }), 'navigate']])
			expect(recorder.count).toBe(0)
			expect(navigator.active?.path).toBe('/a')
			expect(window.location.pathname).toBe('/a')
			expect(window.history.length).toBe(length)
		})

		it('commits nothing and rejects nothing when the browser refuses an allowed push where no error handler is set', async () => {
			settleHistory('/a')
			const seen: string[] = []
			const navigator = launch(navigators, GUARD_ROUTES, {
				history: true,
				guard: (to) => {
					seen.push(to.path)
					return true
				},
			})
			await waitForDelay()
			const events = createRecorder<readonly [RouterMatch<PageMeta>]>()
			navigator.emitter.on('navigate', events.handler)
			const rejections = createRecorder<readonly [PromiseRejectionEvent]>()
			const watching = new AbortController()
			window.addEventListener('unhandledrejection', rejections.handler, {
				signal: watching.signal,
			})
			navigator.navigate(`//user@${window.location.host}/b`)
			// The browser reports a rejection in a task of its own, so the case waits past it.
			await waitForDelay(50)
			watching.abort()
			expect(seen).toEqual(['/a', '/b'])
			expect(rejections.count).toBe(0)
			expect(events.count).toBe(0)
			expect(navigator.active?.path).toBe('/a')
			expect(window.location.pathname).toBe('/a')
		})

		it('suppresses error surfacing when a superseded async guard rejects after abort', async () => {
			const errors: unknown[] = []
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			const rejected = Promise.withResolvers<boolean>()
			const navigator = create({
				routes: [
					{ path: '/a', meta: { page: 'a' } },
					{ path: '/b', meta: { page: 'b' } },
				],
				guard: (to, _from, signal) => {
					if (to.path === '/b') return true
					signal.addEventListener(
						'abort',
						() => {
							rejected.reject(new DOMException('aborted', 'AbortError'))
						},
						{ once: true },
					)
					return rejected.promise
				},
				on: { navigate: recorder.handler },
				error: (error) => errors.push(error),
			})
			navigators.push(navigator)
			settleHistory('/')
			navigator.navigate('/a')
			navigator.navigate('/b')
			await waitForDelay()
			expect(navigator.active?.path).toBe('/b')
			expect(recorder.calls.map(([match]) => match.path)).toStrictEqual(['/b'])
			expect(errors).toHaveLength(0)
		})

		it('suppresses error surfacing when an async guard rejects after destroy aborts its signal', async () => {
			const errors: unknown[] = []
			const rejected = Promise.withResolvers<boolean>()
			const navigator = create({
				routes: [{ path: '/a', meta: { page: 'a' } }],
				guard: (_to, _from, signal) => {
					signal.addEventListener(
						'abort',
						() => {
							rejected.reject(new DOMException('destroyed', 'AbortError'))
						},
						{ once: true },
					)
					return rejected.promise
				},
				error: (error) => errors.push(error),
			})
			navigators.push(navigator)
			settleHistory('/')
			navigator.navigate('/a')
			navigator.destroy()
			await waitForDelay()
			expect(navigator.active).toBeUndefined()
			expect(errors).toHaveLength(0)
		})

		it('receives from as undefined on the very first navigation', () => {
			const seen: Array<RouterMatch<PageMeta> | undefined> = []
			const navigator = create({
				routes: [{ path: '/tokens', meta: { page: 'tokens' } }],
				guard: (_to, from) => {
					seen.push(from)
					return true
				},
			})
			navigators.push(navigator)
			navigator.start()
			expect(seen).toEqual([undefined])
		})

		it('receives the previous active match as from on a second navigation', async () => {
			const seen: Array<RouterMatch<PageMeta> | undefined> = []
			const navigator = create({
				routes: [
					{ path: '/tokens', meta: { page: 'tokens' } },
					{ path: '/palette', meta: { page: 'palette' } },
				],
				history: true,
				guard: (_to, from) => {
					seen.push(from)
					return true
				},
			})
			navigators.push(navigator)
			settleHistory('/tokens')
			navigator.start()
			await waitForDelay() // let the first navigation's guard verdict commit before the second
			navigator.navigate('/palette')
			expect(seen).toHaveLength(2)
			expect(seen[0]).toBeUndefined()
			expect(seen[1]?.path).toBe('/tokens')
		})
	})

	describe('a link outside base', () => {
		it('leaves a same-origin link outside base to the browser and keeps location and active', () => {
			settleHistory('/app/users')
			const navigator = startNavigator(navigators, BASE_ROUTES, {
				history: true,
				base: '/app',
				intercept: true,
			})
			const anchor = createAnchor('/other/page')
			try {
				const { prevented } = safeClick(anchor)
				expect(prevented).toBe(false)
				expect(window.location.pathname).toBe('/app/users')
				expect(navigator.active?.path).toBe('/users')
			} finally {
				anchor.remove()
			}
		})

		it('intercepts a same-origin link inside base', () => {
			settleHistory('/app/users')
			const navigator = startNavigator(navigators, BASE_ROUTES, {
				history: true,
				base: '/app',
				intercept: true,
			})
			const anchor = createAnchor('/app/other/page')
			try {
				const { prevented } = safeClick(anchor)
				expect(prevented).toBe(true)
				expect(window.location.pathname).toBe('/app/other/page')
				expect(navigator.active?.path).toBe('/other/page')
			} finally {
				anchor.remove()
			}
		})

		it('resolves the fallback for a location outside base', () => {
			settleHistory('/other/page')
			const navigator = startNavigator(navigators, BASE_ROUTES, { history: true, base: '/app' })
			expect(navigator.active?.path).toBe('/users')
		})
	})

	describe.for(GUARDED_DRIVERS)('the guard runs before the URL moves$over', ({ launch }) => {
		it('leaves location, history length, and active unchanged in history mode when navigate is vetoed', async () => {
			settleHistory('/a')
			const verdict = Promise.withResolvers<boolean>()
			const seen: string[] = []
			const navigator = launch(navigators, GUARD_ROUTES, {
				history: true,
				guard: (to) => {
					seen.push(`${to.path} at ${window.location.pathname}`)
					return to.path === '/b' ? verdict.promise : true
				},
			})
			await waitForDelay()
			const length = window.history.length
			navigator.navigate('/b')
			expect(window.location.pathname).toBe('/a')
			verdict.resolve(false)
			await waitForDelay()
			expect(window.location.pathname).toBe('/a')
			expect(window.history.length).toBe(length)
			expect(navigator.active?.path).toBe('/a')
			expect(seen).toEqual(['/a at /a', '/b at /a'])
		})

		it('moves the URL after the verdict in history mode when navigate is allowed', async () => {
			settleHistory('/a')
			const verdict = Promise.withResolvers<boolean>()
			const navigator = launch(navigators, GUARD_ROUTES, {
				history: true,
				guard: (to) => (to.path === '/b' ? verdict.promise : true),
			})
			await waitForDelay()
			navigator.navigate('/b')
			expect(window.location.pathname).toBe('/a')
			verdict.resolve(true)
			await waitForDelay()
			expect(window.location.pathname).toBe('/b')
			expect(navigator.active?.path).toBe('/b')
		})

		it('leaves location.hash and active unchanged in hash mode when navigate is vetoed', async () => {
			await setHash('#/a')
			const verdict = Promise.withResolvers<boolean>()
			const seen: string[] = []
			const navigator = launch(navigators, GUARD_ROUTES, {
				guard: (to) => {
					seen.push(`${to.path} at ${window.location.hash}`)
					return to.path === '/b' ? verdict.promise : true
				},
			})
			await waitForDelay()
			const length = window.history.length
			navigator.navigate('/b')
			expect(window.location.hash).toBe('#/a')
			verdict.resolve(false)
			await waitForDelay()
			expect(window.location.hash).toBe('#/a')
			expect(window.history.length).toBe(length)
			expect(navigator.active?.path).toBe('/a')
			expect(seen).toEqual(['/a at #/a', '/b at #/a'])
		})

		it('moves the hash after the verdict and asks the guard once in hash mode when navigate is allowed', async () => {
			await setHash('#/a')
			const verdict = Promise.withResolvers<boolean>()
			const seen: string[] = []
			const navigator = launch(navigators, GUARD_ROUTES, {
				guard: (to) => {
					seen.push(to.path)
					return to.path === '/b' ? verdict.promise : true
				},
			})
			await waitForDelay()
			navigator.navigate('/b')
			expect(window.location.hash).toBe('#/a')
			verdict.resolve(true)
			await waitForDelay()
			expect(window.location.hash).toBe('#/b')
			expect(navigator.active?.path).toBe('/b')
			expect(seen).toEqual(['/a', '/b'])
		})

		it('refuses a path on another origin before the guard runs in history mode', () => {
			settleHistory('/a')
			const seen: string[] = []
			const navigator = launch(navigators, GUARD_ROUTES, {
				history: true,
				guard: (to) => {
					seen.push(to.path)
					return true
				},
			})
			expect(() => navigator.navigate('//elsewhere.example/b')).toThrow(
				expect.objectContaining({ code: 'pattern' }),
			)
			expect(() => navigator.navigate('//elsewhere.example/b')).toThrow(ContractError)
			expect(window.location.pathname).toBe('/a')
			expect(seen).toEqual(['/a'])
		})
	})

	describe.for(GUARDED_DRIVERS)('a veto after the browser moved the URL$over', (driver) => {
		const { launch, start, state } = driver

		it('moves the location back to the entry active describes in history mode on a popstate veto', async () => {
			settleHistory('/a')
			const blocked = new Set<string>()
			const seen: string[] = []
			const navigator = launch(navigators, GUARD_ROUTES, {
				history: true,
				guard: (to) => {
					seen.push(to.path)
					return !blocked.has(to.path)
				},
			})
			await waitForDelay()
			navigator.navigate('/b')
			await waitForDelay()
			navigator.navigate('/c')
			await waitForDelay()
			const length = window.history.length
			blocked.add('/a')
			const arrived = waitForHistory('popstate')
			window.history.go(-2)
			await arrived
			await waitForCondition(
				'the vetoed traversal returns to /c',
				() => window.location.pathname === '/c',
			)
			await waitForDelay()
			expect(navigator.active?.path).toBe('/c')
			expect(window.history.length).toBe(length)
			expect(seen).toEqual(['/a', '/b', '/c', '/a'])
		})

		it('moves the hash back to the entry active describes in hash mode on a hashchange veto', async () => {
			await setHash('#/a')
			const blocked = new Set<string>()
			const navigator = launch(navigators, GUARD_ROUTES, {
				guard: (to) => !blocked.has(to.path),
			})
			await waitForDelay()
			navigator.navigate('/b')
			await waitForDelay()
			blocked.add('/a')
			const arrived = waitForHistory('hashchange')
			window.history.back()
			await arrived
			await waitForCondition(
				'the vetoed traversal returns to #/b',
				() => window.location.hash === '#/b',
			)
			await waitForDelay()
			expect(navigator.active?.path).toBe('/b')
		})

		it('moves the hash back in hash mode on a vetoed fragment link the navigator did not write', async () => {
			// The driver names a link's entry by the length its push changes.
			await reserveHistory(2)
			await setHash('#/a')
			const navigator = launch(navigators, GUARD_ROUTES, {
				guard: (to) => to.path !== '/b',
			})
			await waitForDelay()
			const anchor = createAnchor('#/b')
			try {
				const arrived = waitForHistory('hashchange')
				anchor.click()
				await arrived
				await waitForCondition(
					'the vetoed link returns to #/a',
					() => window.location.hash === '#/a',
				)
				expect(navigator.active?.path).toBe('/a')
			} finally {
				anchor.remove()
			}
		})

		it('preserves a navigate issued after a refused back past the restore landing in history mode', async () => {
			// The push of `/d` adds to the length only below the browser's cap.
			await reserveHistory(3)
			const verdict = Promise.withResolvers<boolean>()
			const scripted = createScriptedGuard(
				new Map<string, boolean | Promise<boolean>>([
					['/b 1', false],
					['/d 0', verdict.promise],
				]),
			)
			const navigator = await start.history(navigators, scripted.guard)
			const length = window.history.length
			const arrived = waitForHistory('popstate')
			window.history.back()
			await arrived
			const landed = waitForHistory('popstate')
			navigator.navigate('/d')
			await landed
			expect(window.location.pathname).toBe('/c')
			verdict.resolve(true)
			await waitForDelay()
			const signal = scripted.recorder.calls.find(([path]) => path === '/d')?.[1]
			expect(navigator.active?.path).toBe('/d')
			expect(window.location.pathname).toBe('/d')
			expect(state()).toMatchObject({ index: 3 })
			expect(window.history.length).toBe(length + 1)
			expect(signal?.aborted).toBe(false)
		})

		it('aborts the pending back and emits nothing on a forward traversal back to the active entry in history mode', async () => {
			const verdict = Promise.withResolvers<boolean>()
			const scripted = createScriptedGuard(
				new Map<string, boolean | Promise<boolean>>([['/b 1', verdict.promise]]),
			)
			const navigator = await start.history(navigators, scripted.guard)
			const events = createRecorder<readonly [RouterMatch<PageMeta>]>()
			navigator.emitter.on('navigate', events.handler)
			const arrived = waitForHistory('popstate')
			window.history.back()
			await arrived
			const landed = waitForHistory('popstate')
			window.history.forward()
			await landed
			verdict.resolve(true)
			await waitForDelay()
			const signal = scripted.recorder.calls.filter(([path]) => path === '/b').at(-1)?.[1]
			expect(navigator.active?.path).toBe('/c')
			expect(window.location.pathname).toBe('/c')
			expect(signal?.aborted).toBe(true)
			expect(events.calls).toEqual([])
		})

		it('preserves a navigate issued after a refused go(-2) past the restore landing in history mode', async () => {
			// The push of `/d` adds to the length only below the browser's cap.
			await reserveHistory(3)
			const verdict = Promise.withResolvers<boolean>()
			const scripted = createScriptedGuard(
				new Map<string, boolean | Promise<boolean>>([
					['/a 1', false],
					['/d 0', verdict.promise],
				]),
			)
			const navigator = await start.history(navigators, scripted.guard)
			const length = window.history.length
			const arrived = waitForHistory('popstate')
			window.history.go(-2)
			await arrived
			const landed = waitForHistory('popstate')
			navigator.navigate('/d')
			await landed
			expect(window.location.pathname).toBe('/c')
			verdict.resolve(true)
			await waitForDelay()
			const signal = scripted.recorder.calls.find(([path]) => path === '/d')?.[1]
			expect(navigator.active?.path).toBe('/d')
			expect(window.location.pathname).toBe('/d')
			expect(state()).toMatchObject({ index: 3 })
			expect(window.history.length).toBe(length + 1)
			expect(signal?.aborted).toBe(false)
		})

		it('cancels a pending navigate on a user traversal back to the active entry in history mode', async () => {
			const back = Promise.withResolvers<boolean>()
			const verdict = Promise.withResolvers<boolean>()
			const scripted = createScriptedGuard(
				new Map<string, boolean | Promise<boolean>>([
					['/b 1', back.promise],
					['/d 0', verdict.promise],
				]),
			)
			const navigator = await start.history(navigators, scripted.guard)
			const arrived = waitForHistory('popstate')
			window.history.back()
			await arrived
			navigator.navigate('/d')
			const landed = waitForHistory('popstate')
			window.history.forward()
			await landed
			verdict.resolve(true)
			await waitForDelay()
			const signal = scripted.recorder.calls.find(([path]) => path === '/d')?.[1]
			expect(navigator.active?.path).toBe('/c')
			expect(window.location.pathname).toBe('/c')
			expect(signal?.aborted).toBe(true)
		})

		it('spares only the arrival a restore landing lands in history mode', async () => {
			const verdict = Promise.withResolvers<boolean>()
			const pending = Promise.withResolvers<boolean>()
			const later = Promise.withResolvers<boolean>()
			const scripted = createScriptedGuard(
				new Map<string, boolean | Promise<boolean>>([
					['/b 1', false],
					['/d 0', verdict.promise],
					['/c 1', pending.promise],
					['/b 2', later.promise],
				]),
			)
			const navigator = await start.history(navigators, scripted.guard)
			const refused = waitForHistory('popstate')
			window.history.back()
			await refused
			const restored = waitForHistory('popstate')
			navigator.navigate('/d')
			await restored
			verdict.resolve(true)
			await waitForDelay()
			expect(state()).toMatchObject({ index: 3 })
			const arrived = waitForHistory('popstate')
			window.history.back()
			await arrived
			navigator.navigate('/b')
			const landed = waitForHistory('popstate')
			window.history.forward()
			await landed
			later.resolve(true)
			await waitForDelay()
			const signal = scripted.recorder.calls.filter(([path]) => path === '/b').at(-1)?.[1]
			expect(navigator.active?.path).toBe('/d')
			expect(signal?.aborted).toBe(true)
		})

		it('keeps a pending navigate on a traversal back to the entry a waiting navigate pushed in history mode', async () => {
			const verdict = Promise.withResolvers<boolean>()
			const scripted = createScriptedGuard(
				new Map<string, boolean | Promise<boolean>>([
					['/b 1', false],
					['/a 1', verdict.promise],
				]),
			)
			const navigator = await start.history(navigators, scripted.guard)
			const arrived = waitForHistory('popstate')
			window.history.back()
			await arrived
			navigator.navigate('/d')
			await waitForCondition(
				'the waiting navigate pushes /d',
				() => window.location.pathname === '/d',
			)
			expect(state()).toMatchObject({ index: 3 })
			window.history.pushState(null, '', `${window.location.pathname}#app`)
			navigator.navigate('/a')
			const landed = waitForHistory('popstate')
			window.history.back()
			await landed
			verdict.resolve(true)
			await waitForDelay()
			expect(scripted.recorder.calls.filter(([path]) => path === '/a').at(-1)?.[1].aborted).toBe(
				false,
			)
			expect(navigator.active?.path).toBe('/a')
		})

		it('keeps a pending navigate on a traversal back to the active entry in history mode with no refused restore before it', async () => {
			const verdict = Promise.withResolvers<boolean>()
			const scripted = createScriptedGuard(
				new Map<string, boolean | Promise<boolean>>([['/a 1', verdict.promise]]),
			)
			const navigator = await start.history(navigators, scripted.guard)
			navigator.navigate('/d')
			await waitForDelay()
			expect(state()).toMatchObject({ index: 3 })
			window.history.pushState(null, '', `${window.location.pathname}#app`)
			navigator.navigate('/a')
			const landed = waitForHistory('popstate')
			window.history.back()
			await landed
			verdict.resolve(true)
			await waitForDelay()
			expect(scripted.recorder.calls.filter(([path]) => path === '/a').at(-1)?.[1].aborted).toBe(
				false,
			)
			expect(navigator.active?.path).toBe('/a')
		})

		it('keeps a pending navigate on a traversal back to the active entry after a restore landed while stopped in history mode', async () => {
			const verdict = Promise.withResolvers<boolean>()
			const scripted = createScriptedGuard(
				new Map<string, boolean | Promise<boolean>>([
					['/b 1', false],
					['/a 1', verdict.promise],
				]),
			)
			const navigator = await start.history(navigators, scripted.guard)
			const arrived = waitForHistory('popstate')
			window.history.back()
			await arrived
			const restored = waitForHistory('popstate')
			navigator.stop()
			await restored
			expect(window.location.pathname).toBe('/c')
			navigator.start()
			await waitForDelay()
			window.history.pushState(null, '', `${window.location.pathname}#app`)
			navigator.navigate('/a')
			const landed = waitForHistory('popstate')
			window.history.back()
			await landed
			verdict.resolve(true)
			await waitForDelay()
			expect(scripted.recorder.calls.filter(([path]) => path === '/a').at(-1)?.[1].aborted).toBe(
				false,
			)
			expect(navigator.active?.path).toBe('/a')
		})

		it('keeps a pending navigate on a traversal back to the active entry in history mode with no refused restore before a restart', async () => {
			const verdict = Promise.withResolvers<boolean>()
			const scripted = createScriptedGuard(
				new Map<string, boolean | Promise<boolean>>([['/a 1', verdict.promise]]),
			)
			const navigator = await start.history(navigators, scripted.guard)
			navigator.stop()
			navigator.start()
			await waitForDelay()
			window.history.pushState(null, '', `${window.location.pathname}#app`)
			navigator.navigate('/a')
			const landed = waitForHistory('popstate')
			window.history.back()
			await landed
			verdict.resolve(true)
			await waitForDelay()
			expect(scripted.recorder.calls.filter(([path]) => path === '/a').at(-1)?.[1].aborted).toBe(
				false,
			)
			expect(navigator.active?.path).toBe('/a')
		})

		it('ends on the allowed entry when three Back presses in one task are refused, allowed, and refused in history mode', async () => {
			const seen: string[] = []
			const blocked = new Set<string>()
			const navigator = await start.history(
				navigators,
				(to) => {
					seen.push(to.path)
					return !blocked.has(to.path)
				},
				['/b', '/c', '/d'],
			)
			blocked.add('/a').add('/c')
			seen.length = 0
			window.history.back()
			window.history.back()
			window.history.back()
			// Every landing has to run before the guard calls are complete, and none ends the last one.
			await waitForDelay(250)
			expect(seen).toEqual(['/c', '/b', '/a'])
			expect(window.location.pathname).toBe('/b')
			expect(navigator.active?.path).toBe('/b')
		})

		it('starts one restore at a time when an event reads the landing of the first one in history mode', async () => {
			const blocked = new Set<string>()
			const seen: string[] = []
			const navigator = await start.history(
				navigators,
				(to) => {
					seen.push(to.path)
					return !blocked.has(to.path)
				},
				['/b', '/c', '/d'],
			)
			blocked.add('/a').add('/c')
			seen.length = 0
			const landing = dispatchOnCommit('popstate', () => window.location.pathname === '/d')
			window.history.back()
			window.history.back()
			window.history.back()
			await waitForDelay(250)
			expect(landing.signal.aborted).toBe(true)
			expect(seen).toEqual(['/c', '/b', '/a'])
			expect(window.location.pathname).toBe('/b')
			expect(navigator.active?.path).toBe('/b')
		})

		it('resolves a hash that location.replace writes over the active entry one time in hash mode', async () => {
			settleHistory('#/a')
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			const navigator = launch(navigators, GUARD_ROUTES)
			navigator.navigate('/c')
			navigator.emitter.on('navigate', recorder.handler)
			const changed = waitForHistory('hashchange')
			window.location.replace('#/e')
			await changed
			await waitForDelay()
			expect(recorder.calls.map(([match]) => match.path)).toEqual(['/e'])
			expect(window.location.hash).toBe('#/e')
			expect(navigator.active?.path).toBe('/e')
		})

		it.for<{
			readonly state: string
			readonly plan: ReadonlyArray<readonly [string, boolean]>
			readonly presses: number
			readonly landing: string
		}>([
			{ state: 'pending', plan: [], presses: 1, landing: '/b' },
			{ state: 'waiting', plan: [['/b 1', false]], presses: 2, landing: '/a' },
		])(
			'drops a $state navigate made between a traversal and its event in hash mode',
			async ({ plan, presses, landing }) => {
				const verdict = Promise.withResolvers<boolean>()
				const scripted = createScriptedGuard(
					new Map<string, boolean | Promise<boolean>>([['/d 0', verdict.promise], ...plan]),
				)
				const navigator = await start.hash(navigators, scripted.guard)
				const landed = new AbortController()
				window.navigation.addEventListener(
					'currententrychange',
					() => {
						if (window.location.hash !== `#${landing}`) return
						landed.abort()
						navigator.navigate('/d')
						// The browser's own event can run after the restore commits, which leaves `/a` unread.
						window.dispatchEvent(new Event('hashchange'))
					},
					{ signal: landed.signal },
				)
				for (let press = 0; press < presses; press += 1) window.history.back()
				await waitForDelay(250)
				verdict.resolve(true)
				await waitForDelay()
				expect(landed.signal.aborted).toBe(true)
				expect(window.location.hash).toBe(`#${landing}`)
				expect(navigator.active?.path).toBe(landing)
			},
		)

		it('settles on the active entry after two Back presses in one task when the guard refuses every landing in history mode', async () => {
			const blocked = new Set<string>()
			const seen: string[] = []
			const navigator = await start.history(
				navigators,
				(to) => {
					seen.push(to.path)
					return !blocked.has(to.path)
				},
				['/b', '/c', '/d', '/e'],
			)
			const returned = waitForHistory('popstate')
			window.history.go(-2)
			await returned
			await waitForDelay()
			expect(navigator.active?.path).toBe('/c')
			for (const { path } of GUARD_ROUTES) blocked.add(path)
			seen.length = 0
			window.history.back()
			window.history.back()
			// A traversal lands in a later task, so the case waits long enough for every restore to land.
			await waitForDelay(250)
			expect(seen).toEqual(['/b', '/a'])
			expect(window.location.pathname).toBe('/c')
			expect(navigator.active?.path).toBe('/c')
		})

		it('asks the guard for another entry an arrival reaches while a restore is under way in history mode', async () => {
			const blocked = new Set<string>()
			const seen: string[] = []
			await start.history(navigators, (to) => {
				seen.push(to.path)
				return !blocked.has(to.path)
			})
			blocked.add('/b')
			window.history.back()
			window.history.back()
			// A traversal lands in a later task, so the case waits long enough for both to land.
			await waitForDelay(250)
			expect(seen).toEqual(['/a', '/b', '/c', '/b', '/a'])
		})

		it('restores the active location after a navigate to the hash a restore lands on in hash mode', async () => {
			await setHash('#/a')
			const blocked = new Set<string>()
			const navigator = launch(navigators, GUARD_ROUTES, {
				guard: (to) => !blocked.has(to.path),
			})
			await waitForDelay()
			for (const path of ['/b', '/c']) {
				navigator.navigate(path)
				await waitForDelay()
			}
			const returned = waitForHistory('hashchange')
			window.history.go(-2)
			await returned
			await waitForDelay()
			expect(navigator.active?.path).toBe('/a')
			blocked.add('/b').add('/c')
			const refused = waitForHistory('hashchange')
			window.history.go(2)
			await refused
			const restored = waitForHistory('hashchange')
			navigator.navigate('/a')
			await restored
			const landed = waitForHistory('hashchange')
			window.history.forward()
			await landed
			await waitForCondition(
				'the vetoed Forward returns to #/a',
				() => window.location.hash === '#/a',
			)
			expect(navigator.active?.path).toBe('/a')
		})
	})

	// No event ends the last traversal of a case, so a case that proves a count or an absence waits 250 ms.
	describe.for(GUARDED_ROWS)('a restore by entry key in $mode mode$over', (row) => {
		const { name, event, start, launch, read, state } = row
		// An empty list registers no case, so each list registers its cases on one driver alone.
		const historyRows = [name].filter((driver) => driver === 'HistoryDriver')
		const navigationRows = [name].filter((driver) => driver === 'NavigationDriver')
		// The default driver reads no `window.navigation`, so each read of it throws in its rows. A
		// case that binds a Navigation event of its own ends the refusal first.
		const refusals: NavigationRefusal[] = []

		beforeEach(() => {
			if (name === 'HistoryDriver') refusals.push(refuseNavigation())
		})

		afterEach(() => {
			while (refusals.length > 0) refusals.pop()?.end()
		})

		it('ends on the active entry after two refused Back presses in one task', async () => {
			const blocked = new Set<string>()
			const seen: string[] = []
			const navigator = await start(
				navigators,
				(to) => {
					seen.push(to.path)
					return !blocked.has(to.path)
				},
				['/b', '/c', '/d', '/e'],
			)
			const returned = waitForHistory(event)
			window.history.go(-2)
			await returned
			await waitForDelay()
			blocked.add('/a').add('/b')
			seen.length = 0
			window.history.back()
			window.history.back()
			await waitForDelay(250)
			// A traversal can commit before the `hashchange` of the one before it runs, which leaves that
			// entry unread.
			expect(event === 'popstate' ? ['/b,/a'] : ['/b,/a', '/a', '/b']).toContain(seen.join())
			expect(read()).toBe('/c')
			expect(navigator.active?.path).toBe('/c')
		})

		it('ends on the allowed entry after a refused Back press and an allowed one in one task', async () => {
			refusals.pop()?.end()
			const blocked = new Set<string>()
			const seen: string[] = []
			const navigator = await start(navigators, (to) => {
				seen.push(to.path)
				return !blocked.has(to.path)
			})
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			navigator.emitter.on('navigate', recorder.handler)
			blocked.add('/b')
			seen.length = 0
			const landing = dispatchOnCommit(event, () => read() === '/a')
			window.history.back()
			window.history.back()
			await waitForDelay(250)
			expect(landing.signal.aborted).toBe(true)
			expect(read()).toBe('/a')
			expect(navigator.active?.path).toBe('/a')
			expect(event === 'popstate' ? ['/b,/a'] : ['/b,/a', '/a']).toContain(seen.join())
			expect(recorder.calls.map(([match]) => match.path)).toEqual(['/a'])
		})

		it('resolves an entry one time when a second event reads it before its verdict', async () => {
			const verdict = Promise.withResolvers<boolean>()
			const scripted = createScriptedGuard(
				new Map<string, boolean | Promise<boolean>>([['/b 1', verdict.promise]]),
			)
			const navigator = await start(navigators, scripted.guard)
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			navigator.emitter.on('navigate', recorder.handler)
			const arrived = waitForHistory(event)
			window.history.back()
			await arrived
			window.dispatchEvent(new Event(event))
			verdict.resolve(true)
			await waitForDelay(250)
			expect(scripted.recorder.calls.map(([path]) => path)).toEqual(['/a', '/b', '/c', '/b'])
			expect(recorder.calls.map(([match]) => match.path)).toEqual(['/b'])
			expect(navigator.active?.path).toBe('/b')
		})

		it('asks the guard one time and emits one event for a navigate between a traversal and its event', async () => {
			refusals.pop()?.end()
			const seen: string[] = []
			const navigator = await start(navigators, (to) => {
				seen.push(to.path)
				return true
			})
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			navigator.emitter.on('navigate', recorder.handler)
			seen.length = 0
			// A traversal fires `currententrychange` as it commits, before `popstate` and `hashchange`.
			window.navigation.addEventListener(
				'currententrychange',
				() => {
					navigator.navigate('/d')
				},
				{ once: true },
			)
			window.history.back()
			await waitForDelay(250)
			expect(seen).toEqual(['/d'])
			expect(recorder.calls.map(([match]) => match.path)).toEqual(['/d'])
			expect(read()).toBe('/d')
			expect(navigator.active?.path).toBe('/d')
		})

		it('keeps a waiting navigate when a second event reads the refused entry', async () => {
			const blocked = new Set<string>()
			const seen: string[] = []
			const navigator = await start(navigators, (to) => {
				seen.push(to.path)
				return !blocked.has(to.path)
			})
			blocked.add('/b')
			seen.length = 0
			const arrived = waitForHistory(event)
			window.history.back()
			await arrived
			navigator.navigate('/d')
			window.dispatchEvent(new Event(event))
			await waitForDelay(250)
			expect(seen).toEqual(['/b', '/d'])
			expect(read()).toBe('/d')
			expect(navigator.active?.path).toBe('/d')
		})

		it('moves to an entry whose verdict allows it after the restore landed', async () => {
			refusals.pop()?.end()
			const verdict = Promise.withResolvers<boolean>()
			const scripted = createScriptedGuard(
				new Map<string, boolean | Promise<boolean>>([
					['/b 1', false],
					['/a 1', verdict.promise],
				]),
			)
			const navigator = await start(navigators, scripted.guard)
			dispatchOnCommit(event, () => read() === '/b')
			const landing = dispatchOnCommit(event, () => read() === '/a')
			window.history.back()
			window.history.back()
			await waitForDelay(250)
			expect(landing.signal.aborted).toBe(true)
			expect(read()).toBe('/c')
			verdict.resolve(true)
			await waitForCondition('the allowed entry is restored', () => read() === '/a')
			expect(navigator.active?.path).toBe('/a')
		})

		it.for([
			{ direction: 'backward', first: -2, refused: 2, landing: '/a', veto: '/c', index: 1 },
			{ direction: 'forward', first: -1, refused: -1, landing: '/b', veto: '/a', index: 2 },
		])(
			'commits one entry and emits one event for a navigate during a $direction restore',
			async ({ first, refused, landing, veto, index }) => {
				const blocked = new Set<string>()
				const seen: string[] = []
				const navigator = await start(navigators, (to) => {
					seen.push(`${to.path} at ${read()}`)
					return !blocked.has(to.path)
				})
				const returned = waitForHistory(event)
				window.history.go(first)
				await returned
				await waitForDelay()
				expect(navigator.active?.path).toBe(landing)
				const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
				navigator.emitter.on('navigate', recorder.handler)
				blocked.add(veto)
				const arrived = waitForHistory(event)
				window.history.go(refused)
				await arrived
				seen.length = 0
				navigator.navigate('/d')
				await waitForDelay(250)
				expect(seen).toEqual([`/d at ${landing}`])
				expect(read()).toBe('/d')
				expect(navigator.active?.path).toBe('/d')
				expect(state()).toMatchObject({ index })
				expect(recorder.calls.map(([match]) => match.path)).toEqual(['/d'])
			},
		)

		it('restores after a refused navigate made during a restore', async () => {
			const blocked = new Set<string>()
			const navigator = await start(navigators, (to) => !blocked.has(to.path))
			blocked.add('/b').add('/d')
			const arrived = waitForHistory(event)
			window.history.back()
			await arrived
			navigator.navigate('/d')
			await waitForCondition('the active entry is restored', () => read() === '/c')
			expect(navigator.active?.path).toBe('/c')
		})

		it('drops a waiting navigate on stop during a restore, and a later start reads the location', async () => {
			const blocked = new Set<string>()
			const seen: string[] = []
			const navigator = await start(navigators, (to) => {
				seen.push(to.path)
				return !blocked.has(to.path)
			})
			blocked.add('/b')
			const arrived = waitForHistory(event)
			window.history.back()
			await arrived
			seen.length = 0
			navigator.navigate('/d')
			navigator.stop()
			await waitForDelay(250)
			expect(seen).toEqual([])
			expect(read()).toBe('/c')
			const moved = waitForHistory(event)
			window.history.go(-2)
			await moved
			expect(seen).toEqual([])
			navigator.start()
			await waitForDelay()
			expect(seen).toEqual(['/a'])
			expect(read()).toBe('/a')
			expect(navigator.active?.path).toBe('/a')
		})

		it.for([
			{ direction: 'backward', first: -2, refused: 2, veto: '/c', index: 1 },
			{ direction: 'forward', first: -1, refused: -1, veto: '/a', index: 2 },
		])(
			'commits a navigate made after stop during a $direction restore on the entry the restore lands on',
			async ({ first, refused, veto, index }) => {
				const blocked = new Set<string>()
				const navigator = await start(navigators, (to) => !blocked.has(to.path))
				const returned = waitForHistory(event)
				window.history.go(first)
				await returned
				await waitForDelay()
				blocked.add(veto)
				const arrived = waitForHistory(event)
				window.history.go(refused)
				await arrived
				navigator.stop()
				navigator.navigate('/d')
				await waitForDelay(250)
				expect(read()).toBe('/d')
				expect(state()).toMatchObject({ index })
				expect(navigator.active?.path).toBe('/d')
			},
		)

		it('resolves the entry a backward restore lands on one time after stop and start during it', async () => {
			const blocked = new Set<string>()
			const seen: string[] = []
			const navigator = await start(navigators, (to) => {
				seen.push(to.path)
				return !blocked.has(to.path)
			})
			const returned = waitForHistory(event)
			window.history.go(-2)
			await returned
			await waitForDelay()
			blocked.add('/c')
			const arrived = waitForHistory(event)
			window.history.go(2)
			await arrived
			blocked.clear()
			seen.length = 0
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			navigator.emitter.on('navigate', recorder.handler)
			navigator.stop()
			navigator.start()
			await waitForDelay(250)
			expect(seen).toEqual(['/a'])
			expect(recorder.calls.map(([match]) => match.path)).toEqual(['/a'])
			expect(read()).toBe('/a')
			expect(navigator.active?.path).toBe('/a')
		})

		it('keeps an entry a navigate listener pushes on an arrival where no guard is set', async () => {
			settleHistory(event === 'popstate' ? '/a' : '#/a')
			const navigator = launch(navigators, GUARD_ROUTES, {
				history: event === 'popstate',
			})
			navigator.navigate('/b')
			navigator.navigate('/c')
			navigator.emitter.on('navigate', (match) => {
				if (match.path !== '/b') return
				window.history.pushState(null, '', event === 'hashchange' ? '#/e' : '/e')
			})
			window.history.back()
			await waitForDelay(250)
			expect(read()).toBe('/e')
			expect(navigator.active?.path).toBe('/b')
		})

		it('keeps an entry a navigate listener pushes on the first start where no guard is set', async () => {
			settleHistory(event === 'popstate' ? '/a' : '#/a')
			const navigator = launch(navigators, GUARD_ROUTES, {
				history: event === 'popstate',
				on: {
					navigate: () => {
						window.history.pushState(null, '', event === 'hashchange' ? '#/e' : '/e')
					},
				},
			})
			await waitForDelay(250)
			expect(read()).toBe('/e')
			expect(navigator.active?.path).toBe('/a')
		})

		it('keeps an entry a consumer pushed while a landing awaits a verdict that allows it', async () => {
			const verdict = Promise.withResolvers<boolean>()
			const scripted = createScriptedGuard(
				new Map<string, boolean | Promise<boolean>>([['/b 1', verdict.promise]]),
			)
			const navigator = await start(navigators, scripted.guard)
			const arrived = waitForHistory(event)
			window.history.back()
			await arrived
			window.history.pushState(null, '', event === 'hashchange' ? '#/e' : '/e')
			verdict.resolve(true)
			await waitForDelay(250)
			expect(read()).toBe('/e')
			expect(navigator.active?.path).toBe('/b')
		})

		it('restores off a refused entry a traversal returns to without asking the guard again', async () => {
			const verdict = Promise.withResolvers<boolean>()
			const scripted = createScriptedGuard(
				new Map<string, boolean | Promise<boolean>>([['/c 1', verdict.promise]]),
			)
			const navigator = await start(navigators, scripted.guard)
			const returned = waitForHistory(event)
			window.history.go(-2)
			await returned
			await waitForDelay()
			const arrived = waitForHistory(event)
			window.history.go(2)
			await arrived
			window.history.pushState(null, '', event === 'hashchange' ? '#/e' : '/e')
			verdict.resolve(false)
			await waitForDelay()
			expect(read()).toBe('/e')
			window.history.back()
			await waitForCondition('the active entry is restored', () => read() === '/a')
			await waitForDelay()
			expect(scripted.recorder.calls.filter(([path]) => path === '/c')).toHaveLength(2)
			expect(navigator.active?.path).toBe('/a')
		})

		// The History API reports no lost traversal, and the Navigation API rejects it at once.
		it.for(historyRows)(
			'runs the navigate that waited for a restore a consumer push drops when the traversal limit ends it',
			async () => {
				const scripted = createScriptedGuard(new Map([['/b 1', false]]))
				const navigator = await start(navigators, scripted.guard)
				const arrived = waitForHistory(event)
				window.history.back()
				await arrived
				navigator.navigate('/d')
				window.history.pushState(null, '', event === 'hashchange' ? '#/e' : '/e')
				await waitForDelay(250)
				expect(read()).toBe('/e')
				await waitForCondition('the waiting navigate commits', () => read() === '/d', {
					budget: TRAVERSAL_LIMIT * 2,
				})
				expect(navigator.active?.path).toBe('/d')
				// The consumer's entry holds no series, so the push opens one.
				expect(window.history.state).toEqual({ index: 0, series: expect.any(String) })
			},
		)

		it.for(navigationRows)(
			'runs the navigate that waited for a restore a consumer push drops when the browser rejects it',
			async () => {
				const scripted = createScriptedGuard(new Map([['/b 1', false]]))
				const navigator = await start(navigators, scripted.guard)
				const arrived = waitForHistory(event)
				window.history.back()
				await arrived
				navigator.navigate('/d')
				window.history.pushState(null, '', event === 'hashchange' ? '#/e' : '/e')
				// The budget ends before `TRAVERSAL_LIMIT`.
				await waitForCondition('the waiting navigate commits', () => read() === '/d', {
					budget: TRAVERSAL_LIMIT / 2,
				})
				expect(navigator.active?.path).toBe('/d')
				expect(window.history.state).toBeNull()
			},
		)

		it('leaves an entry a consumer pushed during a backward restore', async () => {
			const navigator = await start(
				navigators,
				createScriptedGuard(new Map([['/c 1', false]])).guard,
			)
			const returned = waitForHistory(event)
			window.history.go(-2)
			await returned
			await waitForDelay()
			const arrived = waitForHistory(event)
			window.history.go(2)
			await arrived
			window.history.pushState(null, '', event === 'hashchange' ? '#/e' : '/e')
			await waitForCondition('the restore lands', () => read() === '/a')
			expect(navigator.active?.path).toBe('/a')
		})

		it('moves off a refused entry the navigator did not write when its push changed the history length', async () => {
			// Hash mode pushes `/a`, `/b`, and `/c` before the consumer pushes `/d`.
			await reserveHistory(4)
			const navigator = await start(navigators, (to) => to.path !== '/d')
			const target = event === 'hashchange' ? '#/d' : '/d'
			window.history.pushState(null, '', target)
			window.dispatchEvent(new Event(event))
			await waitForCondition('the active entry is restored', () => read() === '/c')
			expect(navigator.active?.path).toBe('/c')
		})

		// Only a `HistoryDriver` names an entry of another writer by the length.
		it.for(historyRows)(
			'leaves a refused entry the navigator did not write when its push kept the history length',
			async () => {
				fillHistory()
				const navigator = await start(navigators, (to) => to.path !== '/d')
				window.history.pushState(null, '', event === 'hashchange' ? '#/d' : '/d')
				window.dispatchEvent(new Event(event))
				await waitForDelay(250)
				expect(read()).toBe('/d')
				expect(navigator.active?.path).toBe('/c')
			},
		)

		it.for(navigationRows)(
			'moves off a refused entry the navigator did not write when its push kept the history length',
			async () => {
				fillHistory()
				const navigator = await start(navigators, (to) => to.path !== '/d')
				const { length } = window.history
				window.history.pushState(null, '', event === 'hashchange' ? '#/d' : '/d')
				expect(window.history.length).toBe(length)
				window.dispatchEvent(new Event(event))
				await waitForCondition('the active entry is restored', () => read() === '/c')
				expect(navigator.active?.path).toBe('/c')
			},
		)

		// A `HistoryDriver` cannot name an entry reached past more than one push it did not see.
		it.for(historyRows)(
			'leaves a refused entry a Back reaches after three pushes no event reported',
			async () => {
				// Hash mode pushes `/a`, `/b`, and `/c` before the consumer pushes three entries.
				await reserveHistory(6)
				const blocked = new Set<string>()
				const seen: string[] = []
				const navigator = await start(navigators, (to) => {
					seen.push(to.path)
					return !blocked.has(to.path)
				})
				blocked.add('/d').add('/e')
				seen.length = 0
				const { length } = window.history
				for (const path of ['/d', '/e', '/a']) {
					window.history.pushState(null, '', event === 'hashchange' ? `#${path}` : path)
				}
				expect(window.history.length).toBe(length + 3)
				window.history.back()
				await waitForDelay(250)
				expect(seen).toEqual(['/e'])
				expect(read()).toBe('/e')
				expect(navigator.active?.path).toBe('/c')
			},
		)

		it('leaves an entry a consumer pushed after a refused navigate', async () => {
			const navigator = await start(navigators, (to) => to.path !== '/d')
			window.history.pushState(null, '', event === 'hashchange' ? '#/e' : '/e')
			navigator.navigate('/d')
			await waitForDelay(250)
			expect(read()).toBe('/e')
			expect(navigator.active?.path).toBe('/c')
		})

		it('leaves an entry a consumer pushed while a navigate on the active entry awaits its verdict', async () => {
			const verdict = Promise.withResolvers<boolean>()
			const scripted = createScriptedGuard(
				new Map<string, boolean | Promise<boolean>>([
					['/c 1', new Promise<boolean>(() => {})],
					['/d 0', verdict.promise],
				]),
			)
			const navigator = await start(navigators, scripted.guard)
			navigator.stop()
			navigator.start()
			navigator.navigate('/d')
			window.history.pushState(null, '', event === 'hashchange' ? '#/e' : '/e')
			verdict.resolve(false)
			await waitForDelay(250)
			expect(read()).toBe('/e')
			expect(navigator.active?.path).toBe('/c')
		})

		it('restores after a refused navigate supersedes the verdict of a landing', async () => {
			const verdict = Promise.withResolvers<boolean>()
			const scripted = createScriptedGuard(
				new Map<string, boolean | Promise<boolean>>([
					['/b 1', verdict.promise],
					['/d 0', false],
				]),
			)
			const navigator = await start(navigators, scripted.guard)
			const arrived = waitForHistory(event)
			window.history.back()
			await arrived
			navigator.navigate('/d')
			await waitForCondition('the active entry is restored', () => read() === '/c')
			expect(navigator.active?.path).toBe('/c')
		})

		it('resolves a URL replaced on the active entry one time', async () => {
			const navigator = await start(navigators, () => true)
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			navigator.emitter.on('navigate', recorder.handler)
			const target = event === 'hashchange' ? '#/e' : '/e'
			window.history.replaceState(window.history.state, '', target)
			window.dispatchEvent(new Event(event))
			window.dispatchEvent(new Event(event))
			await waitForDelay()
			expect(read()).toBe('/e')
			expect(recorder.calls.map(([match]) => match.path)).toEqual(['/e'])
			expect(navigator.active?.path).toBe('/e')
		})

		it('leaves the location and commits a later navigate when the active entry is gone', async () => {
			const blocked = new Set<string>()
			const seen: string[] = []
			const navigator = await start(navigators, (to) => {
				seen.push(to.path)
				return !blocked.has(to.path)
			})
			for (const path of ['/b', '/a']) {
				window.history.back()
				await waitForCondition('the landing commits', () => navigator.active?.path === path)
			}
			navigator.stop()
			const returned = waitForHistory(event)
			window.history.forward()
			await returned
			navigator.start()
			await waitForDelay()
			expect(navigator.active?.path).toBe('/b')
			navigator.stop()
			const left = waitForHistory(event)
			window.history.back()
			await left
			window.history.pushState(null, '', event === 'hashchange' ? '#/d' : '/d')
			blocked.add('/d')
			seen.length = 0
			navigator.start()
			await waitForDelay(250)
			expect(seen).toEqual(['/d'])
			expect(read()).toBe('/d')
			expect(navigator.active?.path).toBe('/b')
			navigator.navigate('/e')
			await waitForDelay()
			expect(read()).toBe('/e')
			expect(navigator.active?.path).toBe('/e')
		})

		it('keeps a second entry a consumer pushes as the restore from the first one commits', async () => {
			refusals.pop()?.end()
			// The driver restores from the first entry only when its push changed the length.
			await reserveHistory(4)
			const seen: string[] = []
			const navigator = await start(navigators, (to) => {
				seen.push(to.path)
				return to.path !== '/d'
			})
			seen.length = 0
			window.history.pushState(null, '', event === 'hashchange' ? '#/d' : '/d')
			const landed = new AbortController()
			window.navigation.addEventListener(
				'currententrychange',
				() => {
					// The driver's naming write on the first entry fires this event too.
					if (read() !== '/c') return
					landed.abort()
					window.history.pushState(null, '', event === 'hashchange' ? '#/e' : '/e')
				},
				{ signal: landed.signal },
			)
			window.dispatchEvent(new Event(event))
			await waitForCondition('the second entry is active', () => navigator.active?.path === '/e')
			await waitForDelay(250)
			expect(seen).toEqual(['/d', '/e'])
			expect(read()).toBe('/e')
			expect(navigator.active?.path).toBe('/e')
		})

		// A `NavigationDriver` cannot be constructed where `window.navigation` is absent.
		it.for(historyRows)(
			'restores through history.go where window.navigation is absent',
			async () => {
				const show = hideNavigation()
				try {
					// Each push keeps the length, so the driver cannot name the entry the consumer pushes.
					fillHistory()
					const blocked = new Set<string>()
					const seen: string[] = []
					const navigator = await start(navigators, (to) => {
						seen.push(to.path)
						return !blocked.has(to.path)
					})
					blocked.add('/a').add('/d')
					seen.length = 0
					window.history.go(-2)
					await waitForDelay(250)
					expect(seen).toEqual(['/a'])
					expect(read()).toBe('/c')
					expect(navigator.active?.path).toBe('/c')
					window.history.pushState(null, '', event === 'hashchange' ? '#/d' : '/d')
					window.dispatchEvent(new Event(event))
					await waitForDelay(250)
					expect(read()).toBe('/d')
					expect(navigator.active?.path).toBe('/c')
				} finally {
					show()
				}
			},
		)

		it.for(
			[
				{ presses: 'two Back presses', offsets: [-1, -1], asked: ['/b', '/a'] },
				{
					presses: 'two Back presses and a Forward press',
					offsets: [-1, -1, 1],
					asked: ['/b', '/a', '/b'],
				},
			].filter(() => name === 'HistoryDriver'),
		)(
			'rests on the active entry after $presses are refused in one task where window.navigation is absent',
			async ({ offsets, asked }) => {
				const show = hideNavigation()
				try {
					const blocked = new Set<string>()
					const seen: string[] = []
					const navigator = await start(
						navigators,
						(to) => {
							seen.push(to.path)
							return !blocked.has(to.path)
						},
						['/b', '/c', '/d', '/e'],
					)
					const returned = waitForHistory(event)
					window.history.go(-2)
					await returned
					await waitForDelay()
					expect(navigator.active?.path).toBe('/c')
					for (const { path } of GUARD_ROUTES) blocked.add(path)
					seen.length = 0
					for (const offset of offsets) window.history.go(offset)
					await waitForDelay(250)
					// Coalesced `hashchange` events can ask for one landing again, so hash mode reads only the
					// entries a second `go` walks to.
					expect(
						seen.filter((path) => event === 'popstate' || path === '/d' || path === '/e'),
					).toEqual(event === 'popstate' ? asked : [])
					expect(read()).toBe('/c')
					expect(navigator.active?.path).toBe('/c')
				} finally {
					show()
				}
			},
		)

		it.for(historyRows)(
			'asks the guard one time and issues one go for two events at a refused entry where window.navigation is absent',
			async () => {
				const show = hideNavigation()
				try {
					const blocked = new Set<string>()
					const seen: string[] = []
					const navigator = await start(
						navigators,
						(to) => {
							seen.push(to.path)
							return !blocked.has(to.path)
						},
						['/b', '/c', '/d', '/e'],
					)
					const returned = waitForHistory(event)
					window.history.go(-2)
					await returned
					await waitForDelay()
					for (const { path } of GUARD_ROUTES) blocked.add(path)
					seen.length = 0
					const arrived = waitForHistory(event)
					window.history.back()
					await arrived
					window.dispatchEvent(new Event(event))
					await waitForDelay(250)
					expect(seen).toEqual(['/b'])
					expect(read()).toBe('/c')
					expect(navigator.active?.path).toBe('/c')
				} finally {
					show()
				}
			},
		)

		it.for(
			[
				{ presses: 'a Forward press and a go(-2)', offsets: [1, -2] },
				{ presses: 'a Back press and a go(2)', offsets: [-1, 2] },
			].filter(() => name === 'HistoryDriver'),
		)(
			'rests on the middle one of three entries after $presses are refused where window.navigation is absent',
			async ({ offsets }) => {
				const show = hideNavigation()
				try {
					const blocked = new Set<string>()
					const navigator = await start(navigators, (to) => !blocked.has(to.path))
					const returned = waitForHistory(event)
					window.history.back()
					await returned
					await waitForDelay()
					expect(navigator.active?.path).toBe('/b')
					for (const { path } of GUARD_ROUTES) blocked.add(path)
					for (const offset of offsets) window.history.go(offset)
					await waitForDelay(250)
					expect(read()).toBe('/b')
					expect(navigator.active?.path).toBe('/b')
				} finally {
					show()
				}
			},
		)

		it.for<{
			readonly call: string
			readonly act: (navigator: NavigatorInterface<PageMeta>) => void
		}>([
			{ call: 'stop', act: (navigator) => navigator.stop() },
			{ call: 'destroy', act: (navigator) => navigator.destroy() },
		])('changes nothing after a $call two steps after a verdict', async ({ act }) => {
			const verdict = Promise.withResolvers<boolean>()
			const scripted = createScriptedGuard(
				new Map<string, boolean | Promise<boolean>>([['/d 0', verdict.promise]]),
			)
			const navigator = await start(navigators, scripted.guard)
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			navigator.emitter.on('navigate', recorder.handler)
			navigator.navigate('/d')
			const ended = verdict.promise
				.then(() => {})
				.then(() => {
					act(navigator)
					return [read(), navigator.active?.path, recorder.calls.length]
				})
			verdict.resolve(true)
			const left = await ended
			await waitForDelay()
			expect([read(), navigator.active?.path, recorder.calls.length]).toEqual(left)
		})

		it('changes nothing after a stop two steps after the verdict of a landing', async () => {
			const verdict = Promise.withResolvers<boolean>()
			const scripted = createScriptedGuard(
				new Map<string, boolean | Promise<boolean>>([['/b 1', verdict.promise]]),
			)
			const navigator = await start(navigators, scripted.guard)
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			navigator.emitter.on('navigate', recorder.handler)
			const arrived = waitForHistory(event)
			window.history.back()
			await arrived
			const ended = verdict.promise
				.then(() => {})
				.then(() => {
					navigator.stop()
					return [navigator.active?.path, recorder.calls.length]
				})
			verdict.resolve(true)
			const left = await ended
			await waitForDelay()
			expect([navigator.active?.path, recorder.calls.length]).toEqual(left)
		})

		it('commits no older navigate after a navigate two steps after its verdict', async () => {
			const verdict = Promise.withResolvers<boolean>()
			const scripted = createScriptedGuard(
				new Map<string, boolean | Promise<boolean>>([['/d 0', verdict.promise]]),
			)
			const navigator = await start(navigators, scripted.guard)
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			navigator.navigate('/d')
			const ended = verdict.promise
				.then(() => {})
				.then(() => {
					navigator.emitter.on('navigate', recorder.handler)
					navigator.navigate('/e')
				})
			verdict.resolve(true)
			await ended
			await waitForDelay()
			expect(recorder.calls.map(([match]) => match.path)).toEqual(['/e'])
			expect(read()).toBe('/e')
			expect(navigator.active?.path).toBe('/e')
		})

		it.for([
			{ target: 'a matched path', path: '/d', events: ['/d', '/e'] },
			{ target: 'a path no route matches', path: '/none', events: ['/e'] },
		])(
			'commits a navigate made while the browser adds the entry of $target',
			async ({ path, events }) => {
				refusals.pop()?.end()
				settleHistory(event === 'popstate' ? '/a' : '#/a')
				const navigator = launch(navigators, GUARD_ROUTES, {
					history: event === 'popstate',
					fallback: '/none',
				})
				const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
				navigator.emitter.on('navigate', recorder.handler)
				window.navigation.addEventListener(
					'currententrychange',
					() => {
						navigator.navigate('/e')
					},
					{ once: true },
				)
				navigator.navigate(path)
				await waitForDelay()
				expect(recorder.calls.map(([match]) => match.path)).toEqual(events)
				expect(read()).toBe('/e')
				expect(navigator.active?.path).toBe('/e')
			},
		)

		it('keeps the address of a refused URL replaced on the active entry', async () => {
			const navigator = await start(navigators, (to) => to.path !== '/e')
			window.history.replaceState(null, '', event === 'hashchange' ? '#/e' : '/e')
			window.dispatchEvent(new Event(event))
			await waitForDelay(250)
			expect(read()).toBe('/e')
			expect(navigator.active?.path).toBe('/c')
		})

		it.for(historyRows)(
			'asks the guard on a popstate, not on a hashchange, after a state without the members of the driver replaces the active one',
			async () => {
				const seen: string[] = []
				const navigator = await start(navigators, (to) => {
					seen.push(to.path)
					return true
				})
				seen.length = 0
				window.history.replaceState({ scroll: 1 }, '')
				window.dispatchEvent(new Event(event))
				await waitForDelay()
				// A `hashchange` is read by its address alone, which the write kept.
				expect(seen).toEqual(event === 'popstate' ? ['/c'] : [])
				expect(navigator.active?.path).toBe('/c')
			},
		)

		// A `NavigationDriver` names an entry by its key, which no state changes.
		it.for(navigationRows)(
			'asks the guard nothing after a state another writer made replaces the active one',
			async () => {
				const seen: string[] = []
				const navigator = await start(navigators, (to) => {
					seen.push(to.path)
					return true
				})
				seen.length = 0
				window.history.replaceState({ scroll: 1 }, '')
				window.dispatchEvent(new Event('popstate'))
				window.dispatchEvent(new Event('hashchange'))
				await waitForDelay()
				expect(seen).toEqual([])
				expect(navigator.active?.path).toBe('/c')
			},
		)

		// Hash mode alone, because the first of these cases dispatches the `popstate` of history mode.
		it.for(historyRows.filter(() => event === 'hashchange'))(
			'asks the guard on a popstate after a state without the members of the driver replaces the active one',
			async () => {
				const seen: string[] = []
				const navigator = await start(navigators, (to) => {
					seen.push(to.path)
					return true
				})
				seen.length = 0
				window.history.replaceState({ scroll: 1 }, '')
				window.dispatchEvent(new Event('popstate'))
				await waitForDelay()
				expect(seen).toEqual(['/c'])
				expect(read()).toBe('/c')
				expect(navigator.active?.path).toBe('/c')
			},
		)

		it('resolves nothing for a replaced state that spreads the state of the active entry', async () => {
			const seen: string[] = []
			await start(navigators, (to) => {
				seen.push(to.path)
				return true
			})
			seen.length = 0
			window.history.replaceState({ ...window.history.state, scroll: 1 }, '')
			window.dispatchEvent(new Event(event))
			await waitForDelay()
			expect(seen).toEqual([])
		})

		it('drops a navigate made after stop during a restore on a second stop', async () => {
			const scripted = createScriptedGuard(new Map([['/c 1', false]]))
			const navigator = await start(navigators, scripted.guard)
			const returned = waitForHistory(event)
			window.history.go(-2)
			await returned
			await waitForDelay()
			const arrived = waitForHistory(event)
			window.history.go(2)
			await arrived
			const asked = scripted.recorder.count
			navigator.stop()
			navigator.navigate('/d')
			navigator.stop()
			await waitForDelay(250)
			expect(scripted.recorder.count).toBe(asked)
			expect(read()).toBe('/a')
			expect(navigator.active?.path).toBe('/a')
		})

		it('drops a waiting navigate when the guard of a waiting start stops the navigator', async () => {
			const stopping = new Set<string>()
			const seen: string[] = []
			const navigator = await start(navigators, (to) => {
				seen.push(to.path)
				if (stopping.has(to.path)) navigator.stop()
				return !stopping.has('/a') || to.path !== '/c'
			})
			const returned = waitForHistory(event)
			window.history.go(-2)
			await returned
			await waitForDelay()
			stopping.add('/a')
			const arrived = waitForHistory(event)
			window.history.go(2)
			await arrived
			seen.length = 0
			navigator.stop()
			navigator.start()
			navigator.navigate('/d')
			await waitForDelay(250)
			expect(seen).toEqual(['/a'])
			expect(read()).toBe('/a')
			expect(navigator.active?.path).toBe('/a')
		})

		it('asks the guard nothing after stop, start, and stop during a backward restore', async () => {
			const scripted = createScriptedGuard(new Map([['/c 1', false]]))
			const navigator = await start(navigators, scripted.guard)
			const returned = waitForHistory(event)
			window.history.go(-2)
			await returned
			await waitForDelay()
			const arrived = waitForHistory(event)
			window.history.go(2)
			await arrived
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			navigator.emitter.on('navigate', recorder.handler)
			const asked = scripted.recorder.count
			navigator.stop()
			navigator.start()
			navigator.stop()
			await waitForDelay(250)
			expect(scripted.recorder.count).toBe(asked)
			expect(recorder.calls).toEqual([])
			expect(read()).toBe('/a')
		})

		it('commits a navigate made after stop and start during a backward restore one time', async () => {
			const scripted = createScriptedGuard(new Map([['/c 1', false]]))
			const navigator = await start(navigators, scripted.guard)
			const returned = waitForHistory(event)
			window.history.go(-2)
			await returned
			await waitForDelay()
			const arrived = waitForHistory(event)
			window.history.go(2)
			await arrived
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			navigator.emitter.on('navigate', recorder.handler)
			navigator.stop()
			navigator.start()
			navigator.navigate('/d')
			await waitForDelay(250)
			expect(recorder.calls.map(([match]) => match.path)).toEqual(['/d'])
			expect(read()).toBe('/d')
			expect(navigator.active?.path).toBe('/d')
		})

		it('asks the guard nothing for an event that reads the restored entry before the restore ends', async () => {
			refusals.pop()?.end()
			const scripted = createScriptedGuard(new Map([['/b 1', false]]))
			const navigator = await start(navigators, scripted.guard)
			const asked = scripted.recorder.count
			const arrived = waitForHistory(event)
			window.history.back()
			await arrived
			const landing = dispatchOnCommit(event, () => read() === '/c')
			await waitForDelay(250)
			expect(landing.signal.aborted).toBe(true)
			expect(scripted.recorder.calls.slice(asked).map(([path]) => path)).toEqual(['/b'])
			expect(read()).toBe('/c')
			expect(navigator.active?.path).toBe('/c')
		})
	})

	// A restart is `destroy` on one navigator and a start of the next on the same history entry, the
	// state a page reload leaves behind.
	describe.for(GUARDED_DRIVERS)('a landing after a restart$over', ({ name, launch }) => {
		// An empty list registers no case, so each list registers its cases on one driver alone.
		const historyRows = [name].filter((driver) => driver === 'HistoryDriver')
		const navigationRows = [name].filter((driver) => driver === 'NavigationDriver')

		it('resolves the entry Back returns to after a restart on a linked entry in hash mode', async () => {
			await setHash('#/a')
			const first = launch(navigators, GUARD_ROUTES)
			const anchor = createAnchor('#/b')
			try {
				const linked = waitForHistory('hashchange')
				anchor.click()
				await linked
			} finally {
				anchor.remove()
			}
			first.destroy()
			const navigator = launch(navigators, GUARD_ROUTES)
			expect(navigator.active?.path).toBe('/b')
			const landed = waitForHistory('hashchange')
			window.history.back()
			await landed
			expect(window.location.hash).toBe('#/a')
			expect(navigator.active?.path).toBe('/a')
		})

		it('resolves the entry Back returns to after a restart on an unwritten entry in history mode', async () => {
			settleHistory('/a')
			const first = launch(navigators, GUARD_ROUTES, { history: true })
			first.destroy()
			window.history.pushState(null, '', '/b')
			const navigator = launch(navigators, GUARD_ROUTES, { history: true })
			expect(navigator.active?.path).toBe('/b')
			const landed = waitForHistory('popstate')
			window.history.back()
			await landed
			expect(window.location.pathname).toBe('/a')
			expect(navigator.active?.path).toBe('/a')
		})

		it('emits on each landing of a traversal between two entries with one hash', async () => {
			await setHash('#/b')
			const first = launch(navigators, GUARD_ROUTES)
			const anchor = createAnchor('#/a')
			try {
				const linked = waitForHistory('hashchange')
				anchor.click()
				await linked
			} finally {
				anchor.remove()
			}
			window.history.replaceState(window.history.state, '', '#/b')
			first.destroy()
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			launch(navigators, GUARD_ROUTES, { on: { navigate: recorder.handler } })
			const returned = waitForHistory('popstate')
			window.history.back()
			await returned
			window.history.replaceState(window.history.state, '', '#/a')
			const landed = waitForHistory('hashchange')
			window.history.forward()
			await landed
			expect(window.location.hash).toBe('#/b')
			// `start` emits first, then the landing of Back and the landing of Forward.
			expect(recorder.calls.map(([match]) => match.path)).toEqual(['/b', '/b', '/b'])
		})

		it('resolves nothing on a landing on the active entry when no restore is under way', async () => {
			settleHistory('/a')
			const navigator = launch(navigators, GUARD_ROUTES, { history: true })
			navigator.navigate('/b')
			window.history.pushState(null, '', '/b#app')
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			navigator.emitter.on('navigate', recorder.handler)
			const landed = waitForHistory('popstate')
			window.history.back()
			await landed
			expect(recorder.calls).toEqual([])
			expect(navigator.active?.path).toBe('/b')
		})

		// A `HistoryDriver` names an entry by the state it writes there, and restores inside one series.
		// A `NavigationDriver` writes no state, and restores to any entry by its key.
		it.for(historyRows)(
			'leaves the location on a vetoed Back when another start wrote the entry',
			async () => {
				settleHistory('/a')
				const first = launch(navigators, GUARD_ROUTES, { history: true })
				first.navigate('/b')
				first.destroy()
				window.history.pushState(null, '', '/c')
				const navigator = launch(navigators, GUARD_ROUTES, {
					history: true,
					guard: (to) => to.path !== '/b',
				})
				await waitForDelay()
				const landed = waitForHistory('popstate')
				window.history.back()
				await landed
				// No event ends a restore that never begins, so the case waits past the landing of one.
				await waitForDelay(250)
				expect(window.location.pathname).toBe('/b')
				expect(navigator.active?.path).toBe('/c')
			},
		)

		it.for(historyRows)(
			'writes one series over the entries it pushes and another at a start on an unwritten entry',
			() => {
				settleHistory('/a')
				const first = launch(navigators, GUARD_ROUTES, { history: true })
				const opened: NavigatorEntry = window.history.state
				first.navigate('/b')
				const pushed: NavigatorEntry = window.history.state
				first.destroy()
				window.history.pushState(null, '', '/c')
				launch(navigators, GUARD_ROUTES, { history: true })
				const reopened: NavigatorEntry = window.history.state
				expect(opened).toEqual({ index: 0, series: expect.any(String) })
				expect(pushed).toEqual({ index: 1, series: opened.series })
				expect(reopened).toEqual({ index: 0, series: expect.any(String) })
				expect(reopened.series).not.toBe(opened.series)
			},
		)

		it.for(historyRows)(
			'opens a series at a start on an entry that holds an index and no series',
			() => {
				window.history.replaceState({ index: 7 }, '', '/a')
				const navigator = launch(navigators, GUARD_ROUTES, { history: true })
				expect(window.history.state).toEqual({ index: 0, series: expect.any(String) })
				expect(navigator.active?.path).toBe('/a')
			},
		)

		it.for(navigationRows)(
			'moves the location back on a vetoed Back when another start wrote the entry',
			async () => {
				settleHistory('/a')
				const first = launch(navigators, GUARD_ROUTES, { history: true })
				first.navigate('/b')
				first.destroy()
				window.history.pushState(null, '', '/c')
				const navigator = launch(navigators, GUARD_ROUTES, {
					history: true,
					guard: (to) => to.path !== '/b',
				})
				await waitForDelay()
				const refused = waitForHistory('popstate')
				window.history.back()
				await refused
				await waitForCondition(
					'the active entry is restored',
					() => window.location.pathname === '/c',
				)
				expect(navigator.active?.path).toBe('/c')
			},
		)

		it.for(navigationRows)(
			'writes no state on the entries it pushes, nor at a start on an unwritten entry',
			() => {
				settleHistory('/a')
				const first = launch(navigators, GUARD_ROUTES, { history: true })
				const states: unknown[] = [window.history.state]
				first.navigate('/b')
				states.push(window.history.state)
				first.destroy()
				window.history.pushState(null, '', '/c')
				launch(navigators, GUARD_ROUTES, { history: true })
				states.push(window.history.state)
				expect(states).toEqual([null, null, null])
				expect(window.location.pathname).toBe('/c')
			},
		)

		it.for(navigationRows)('keeps the state of another writer at a start on its entry', () => {
			window.history.replaceState({ index: 7 }, '', '/a')
			const navigator = launch(navigators, GUARD_ROUTES, { history: true })
			expect(window.history.state).toEqual({ index: 7 })
			expect(navigator.active?.path).toBe('/a')
		})

		it('moves the location back on a veto after a restart on an entry the navigator wrote', async () => {
			settleHistory('/a')
			const first = launch(navigators, GUARD_ROUTES, { history: true })
			first.navigate('/b')
			first.destroy()
			const navigator = launch(navigators, GUARD_ROUTES, {
				history: true,
				guard: (to) => to.path !== '/a',
			})
			await waitForDelay()
			const refused = waitForHistory('popstate')
			window.history.back()
			await refused
			expect(window.location.pathname).toBe('/a')
			const restored = waitForHistory('popstate')
			await restored
			expect(window.location.pathname).toBe('/b')
			expect(navigator.active?.path).toBe('/b')
		})
	})

	describe.for(GUARDED_DRIVERS)('a navigate from a navigate listener$over', ({ create }) => {
		it('runs after the emission, so each listener reads active equal to the match it receives', async () => {
			settleHistory('/a')
			const navigator = create({ routes: GUARD_ROUTES, history: true })
			navigators.push(navigator)
			const deliveries: string[] = []
			navigator.emitter.on('navigate', (match) => {
				deliveries.push(`first ${match.path} ${navigator.active?.path}`)
				if (match.path === '/b') navigator.navigate('/c')
			})
			navigator.emitter.on('navigate', (match) => {
				deliveries.push(`second ${match.path} ${navigator.active?.path}`)
			})
			navigator.navigate('/b')
			await waitForDelay()
			expect(deliveries).toEqual(['first /b /b', 'second /b /b', 'first /c /c', 'second /c /c'])
			expect(navigator.active?.path).toBe('/c')
			expect(window.location.pathname).toBe('/c')
		})

		it('commits before the outer navigate returns, ahead of a later outer navigate', async () => {
			settleHistory('/a')
			const navigator = create({ routes: GUARD_ROUTES, history: true })
			navigators.push(navigator)
			const delivered: string[] = []
			navigator.emitter.on('navigate', (match) => {
				delivered.push(match.path)
				if (match.path === '/b') navigator.navigate('/a')
			})
			navigator.navigate('/b')
			expect(navigator.active?.path).toBe('/a')
			navigator.navigate('/c')
			await waitForDelay()
			expect(delivered).toEqual(['/b', '/a', '/c'])
			expect(navigator.active?.path).toBe('/c')
			expect(window.location.pathname).toBe('/c')
		})

		it('throws at the call for a path on another origin in history mode', async () => {
			settleHistory('/a')
			const navigator = create({ routes: GUARD_ROUTES, history: true })
			navigators.push(navigator)
			const thrown: unknown[] = []
			navigator.emitter.on('navigate', () => {
				try {
					navigator.navigate('//elsewhere.example/b')
				} catch (error) {
					thrown.push(error)
				}
			})
			navigator.navigate('/b')
			await waitForDelay()
			expect(thrown).toEqual([expect.any(ContractError)])
			expect(navigator.active?.path).toBe('/b')
			expect(window.location.pathname).toBe('/b')
		})
	})

	describe.for(GUARDED_DRIVERS)(
		'a hash write from a navigate listener before an ending call$over',
		({ launch }) => {
			it.for<{
				readonly call: string
				readonly act: (navigator: NavigatorInterface<PageMeta>) => void
			}>([
				{ call: 'stop', act: (navigator) => navigator.stop() },
				{ call: 'destroy', act: (navigator) => navigator.destroy() },
			])('asks the guard nothing for the hash after $call', async ({ act }) => {
				await setHash('#/a')
				const scripted = createScriptedGuard(new Map())
				const navigator = launch(navigators, GUARD_ROUTES, { guard: scripted.guard })
				await waitForDelay()
				const events: string[] = []
				navigator.emitter.on('navigate', (match) => {
					events.push(match.path)
					window.location.hash = '/c'
					act(navigator)
				})
				navigator.navigate('/b')
				await waitForDelay(50)
				expect(window.location.hash).toBe('#/c')
				expect(scripted.recorder.calls.map(([path]) => path)).toEqual(['/a', '/b'])
				expect(events).toEqual(['/b'])
				expect(navigator.active?.path).toBe('/b')
			})

			it.for<{
				readonly call: string
				readonly act: (navigator: NavigatorInterface<PageMeta>) => void
			}>([
				{ call: 'stop', act: (navigator) => navigator.stop() },
				{ call: 'destroy', act: (navigator) => navigator.destroy() },
			])('emits nothing for the hash after $call where no guard is set', async ({ act }) => {
				await setHash('#/a')
				const navigator = launch(navigators, GUARD_ROUTES)
				const events: string[] = []
				navigator.emitter.on('navigate', (match) => {
					events.push(match.path)
					window.location.hash = '/c'
					act(navigator)
				})
				navigator.navigate('/b')
				await waitForDelay(50)
				expect(window.location.hash).toBe('#/c')
				expect(events).toEqual(['/b'])
				expect(navigator.active?.path).toBe('/b')
			})

			it('resolves the hash one time on a start after the stop', async () => {
				await setHash('#/a')
				const navigator = launch(navigators, GUARD_ROUTES)
				navigator.emitter.once('navigate', () => {
					window.location.hash = '/c'
					navigator.stop()
				})
				const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
				navigator.emitter.on('navigate', recorder.handler)
				navigator.navigate('/b')
				navigator.start()
				await waitForDelay(50)
				expect(recorder.calls.map(([match]) => match.path)).toEqual(['/b', '/c'])
				expect(navigator.active?.path).toBe('/c')
			})
		},
	)

	describe('after destroy', () => {
		it('pushes no entry and emits nothing from navigate after destroy', () => {
			settleHistory('/a')
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			const navigator = startNavigator(navigators, GUARD_ROUTES, {
				history: true,
				on: { navigate: recorder.handler },
			})
			navigator.destroy()
			const length = window.history.length
			navigator.navigate('/b')
			expect(window.location.pathname).toBe('/a')
			expect(window.history.length).toBe(length)
			expect(navigator.active?.path).toBe('/a')
			expect(recorder.count).toBe(1)
		})

		it('binds no listener and resolves nothing from start after destroy', async () => {
			await setHash('#/a')
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			const navigator = createNavigator<PageMeta>({
				routes: GUARD_ROUTES,
				on: { navigate: recorder.handler },
			})
			navigators.push(navigator)
			navigator.destroy()
			navigator.start()
			expect(navigator.active).toBeUndefined()
			window.location.hash = '#/b'
			await waitForDelay()
			expect(navigator.active).toBeUndefined()
			expect(recorder.count).toBe(0)
		})
	})

	describe('the pending registry', () => {
		it.for<{
			readonly call: string
			readonly act: (navigator: NavigatorInterface<PageMeta>) => void
			readonly landing: string
		}>([
			{ call: 'stop', act: (navigator) => navigator.stop(), landing: '/a' },
			{ call: 'destroy', act: (navigator) => navigator.destroy(), landing: '/a' },
			{ call: 'navigate', act: (navigator) => navigator.navigate('/c'), landing: '/c' },
		])('aborts the signal of a guard before its own $call returns', async ({ act, landing }) => {
			settleHistory('/a')
			const aborted: boolean[] = []
			const navigator = startNavigator(navigators, GUARD_ROUTES, {
				history: true,
				guard: (to, _from, signal) => {
					if (to.path !== '/b') return true
					act(navigator)
					aborted.push(signal.aborted)
					return true
				},
			})
			await waitForDelay()
			navigator.navigate('/b')
			await waitForDelay()
			expect(aborted).toEqual([true])
			expect(window.location.pathname).toBe(landing)
			expect(navigator.active?.path).toBe(landing)
		})

		it('aborts the pending navigation and discards its verdict on stop', async () => {
			settleHistory('/a')
			const verdict = Promise.withResolvers<boolean>()
			const signals: AbortSignal[] = []
			const navigator = startNavigator(navigators, GUARD_ROUTES, {
				history: true,
				guard: (to, _from, signal) => {
					signals.push(signal)
					return to.path === '/b' ? verdict.promise : true
				},
			})
			await waitForDelay()
			navigator.navigate('/b')
			navigator.stop()
			expect(signals.map((signal) => signal.aborted)).toEqual([false, true])
			verdict.resolve(true)
			await waitForDelay()
			expect(window.location.pathname).toBe('/a')
			expect(navigator.active?.path).toBe('/a')
		})

		it('aborts a pending navigation on destroy when the navigator never started', async () => {
			settleHistory('/a')
			const verdict = Promise.withResolvers<boolean>()
			const signals: AbortSignal[] = []
			const navigator = createNavigator<PageMeta>({
				routes: GUARD_ROUTES,
				history: true,
				guard: (_to, _from, signal) => {
					signals.push(signal)
					return verdict.promise
				},
			})
			navigators.push(navigator)
			navigator.navigate('/b')
			navigator.destroy()
			expect(signals.map((signal) => signal.aborted)).toEqual([true])
			verdict.resolve(true)
			await waitForDelay()
			expect(window.location.pathname).toBe('/a')
			expect(navigator.active).toBeUndefined()
		})
	})

	describe('location text compared in one form', () => {
		it.each(ENCODED_BASES)(
			'strips the non-ASCII base $base from the encoded pathname',
			({ base, location, pathname, route, params }) => {
				settleHistory(location)
				const routes = [{ path: '/home', meta: { page: 'home' } }, route]
				const navigator = startNavigator(navigators, routes, { history: true, base })
				expect(window.location.pathname).toBe(pathname)
				expect(navigator.active?.path).toBe(route.path)
				expect(navigator.active?.params).toEqual(params)
			},
		)

		it.each(ENCODED_HASHES)('resolves a navigate to the hash %s it already shows', async (path) => {
			await setHash(`#${path}`)
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			const navigator = startNavigator(navigators, HASH_ROUTES, {
				on: { navigate: recorder.handler },
			})
			const shown = window.location.hash
			const length = window.history.length
			navigator.navigate(path)
			expect(recorder.count).toBe(2)
			expect(recorder.calls[1]?.[0].path).toBe('/w/:name')
			await waitForDelay()
			expect(window.location.hash).toBe(shown)
			expect(window.history.length).toBe(length)
			expect(recorder.count).toBe(2)
		})
	})

	describe('the navigate event', () => {
		it('emits navigate with the resolved match on every navigation', async () => {
			await setHash('#/tokens')
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			const navigator = startNavigator(navigators, [
				{ path: '/tokens', meta: { page: 'tokens' } },
				{ path: '/users/:id', meta: { page: 'user' } },
			])
			navigator.emitter.on('navigate', recorder.handler)
			navigator.navigate('/users/7')
			await waitForDelay()
			expect(recorder.count).toBe(1)
			expect(recorder.calls[0]?.[0]).toEqual({
				path: '/users/:id',
				params: { id: '7' },
				meta: { page: 'user' },
			})
		})

		it('wires an initial navigate listener from options.on', async () => {
			await setHash('#/tokens')
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			const navigator = createNavigator<PageMeta>({
				routes: [{ path: '/tokens', meta: { page: 'tokens' } }],
				on: { navigate: recorder.handler },
			})
			navigators.push(navigator)
			navigator.start()
			expect(recorder.count).toBe(1)
			expect(recorder.calls[0]?.[0]).toEqual({
				path: '/tokens',
				params: {},
				meta: { page: 'tokens' },
			})
		})

		it('delivers the initial resolve to a listener registered before start', async () => {
			await setHash('#/tokens')
			const navigator = createNavigator<PageMeta>({
				routes: [
					{ path: '/tokens', meta: { page: 'tokens' } },
					{ path: '/palette', meta: { page: 'palette' } },
				],
			})
			navigators.push(navigator)
			const seen: string[] = []
			navigator.emitter.on('navigate', (match) => seen.push(match.path))
			navigator.start()
			expect(seen).toEqual(['/tokens'])
			navigator.navigate('/palette')
			await waitForDelay()
			expect(seen).toEqual(['/tokens', '/palette'])
		})
	})

	describe('start / stop / destroy lifecycle', () => {
		it('removes the listener on stop() so a later hashchange no longer resolves', async () => {
			await setHash('#/tokens')
			const navigator = startNavigator(navigators, [
				{ path: '/tokens', meta: { page: 'tokens' } },
				{ path: '/palette', meta: { page: 'palette' } },
			])
			navigator.stop()
			window.location.hash = '#/palette'
			await waitForDelay()
			expect(navigator.active?.path).toBe('/tokens')
		})

		it('avoids double-registering the listener when start() runs twice', async () => {
			await setHash('#/tokens')
			const navigator = startNavigator(navigators, [
				{ path: '/tokens', meta: { page: 'tokens' } },
				{ path: '/palette', meta: { page: 'palette' } },
			])
			navigator.start() // second call — must be a no-op
			const recorder = createRecorder<readonly [RouterMatch<PageMeta>]>()
			navigator.emitter.on('navigate', recorder.handler)
			window.location.hash = '#/palette'
			await waitForDelay()
			// Exactly ONE navigate from the single hashchange (not two from a doubled listener).
			expect(recorder.count).toBe(1)
		})

		it('ignores a second stop() call', () => {
			const navigator = startNavigator(navigators, [{ path: '/tokens', meta: { page: 'tokens' } }])
			navigator.stop()
			expect(() => navigator.stop()).not.toThrow()
		})

		it('stops listening and tears down the emitter on destroy()', async () => {
			await setHash('#/tokens')
			const navigator = startNavigator(navigators, [
				{ path: '/tokens', meta: { page: 'tokens' } },
				{ path: '/palette', meta: { page: 'palette' } },
			])
			navigator.destroy()
			expect(navigator.emitter.destroyed).toBe(true)
			window.location.hash = '#/palette'
			await waitForDelay()
			expect(navigator.active?.path).toBe('/tokens')
		})

		it('returns a Navigator instance from createNavigator', () => {
			const navigator = createNavigator<PageMeta>({
				routes: [{ path: '/tokens', meta: { page: 'tokens' } }],
			})
			navigators.push(navigator)
			expect(navigator).toBeInstanceOf(Navigator)
		})
	})

	describe('a lookup goes through the router getter', () => {
		it('answers through navigator.router.match without touching active or the location', () => {
			settleHistory('/other')
			const navigator = createNavigator<PageMeta>({
				routes: [
					{ path: '/users/:id', meta: { page: 'user' } },
					{ path: '/users/me', meta: { page: 'me' } },
				],
				history: true,
			})
			navigators.push(navigator)
			expect(navigator.router.match('/users/7')).toEqual({
				path: '/users/:id',
				params: { id: '7' },
				meta: { page: 'user' },
			})
			expect(navigator.router.match('/users/me')).toEqual({
				path: '/users/me',
				params: {},
				meta: { page: 'me' },
			})
			expect(navigator.active).toBeUndefined()
			expect(window.location.pathname).toBe('/other')
		})

		it('returns undefined for a non-matching path with no fallback applied', () => {
			const navigator = createNavigator<PageMeta>({
				routes: [{ path: '/tokens', meta: { page: 'tokens' } }],
			})
			navigators.push(navigator)
			expect(navigator.router.match('/nope')).toBeUndefined()
		})

		it('exposes no match method of its own', () => {
			const navigator = createNavigator<PageMeta>({
				routes: [{ path: '/tokens', meta: { page: 'tokens' } }],
			})
			navigators.push(navigator)
			expect('match' in navigator).toBe(false)
		})
	})

	describe('every door reaches an encoded literal (F9)', () => {
		const doors = DOOR_PATHS.map(
			(path) => [path, DOOR_PATHS.find((candidate) => candidate !== path) ?? path] as const,
		)

		it.for(doors)('resolves %s through history navigate', ([path, other]) => {
			const navigator = startNavigator(navigators, buildDoorRoutes(other), { history: true })
			expect(navigator.active?.path).toBe(other)
			navigator.navigate(path)
			expect(navigator.active?.path).toBe(path)
		})

		it.for(doors)('resolves %s through hash navigate', async ([path, other]) => {
			const navigator = startNavigator(navigators, buildDoorRoutes(other))
			expect(navigator.active?.path).toBe(other)
			navigator.navigate(path)
			await waitForDelay()
			expect(navigator.active?.path).toBe(path)
		})

		it.for(doors)('resolves %s as the configured fallback', async ([path, other]) => {
			await setHash('#/nowhere')
			const navigator = startNavigator(navigators, buildDoorRoutes(other), { fallback: path })
			expect(navigator.active?.path).toBe(path)
		})

		it.for(doors)('resolves %s as the default fallback', async ([path]) => {
			await setHash('#/nowhere')
			const navigator = startNavigator(navigators, buildDoorRoutes(path))
			expect(navigator.active?.path).toBe(path)
		})

		it.for(doors)('matches %s as raw text and as the encoded pathname', ([path]) => {
			const navigator = startNavigator(navigators, buildDoorRoutes(path))
			const encoded = new URL(path, window.location.origin).pathname
			expect([navigator.router.match(path)?.path, navigator.router.match(encoded)?.path]).toEqual([
				path,
				path,
			])
		})
	})

	describe('construction guards', () => {
		it('throws a ContractError coded `literal` when guard is not a function', () => {
			// A malformed guard, arriving the way it would from an untyped boundary (parsed JSON) —
			// `JSON.parse` returns `any`, so assigning it to the following declared guard type needs no
			// `as` (the value is genuinely a runtime string).
			const malformedGuard: NonNullable<NavigatorOptions<PageMeta>['guard']> = JSON.parse('"nope"')
			expect(
				() =>
					new Navigator<PageMeta>({
						routes: [{ path: '/tokens', meta: { page: 'tokens' } }],
						guard: malformedGuard,
					}),
			).toThrow(ContractError)
			expect(
				() =>
					new Navigator<PageMeta>({
						routes: [{ path: '/tokens', meta: { page: 'tokens' } }],
						guard: malformedGuard,
					}),
			).toThrow(expect.objectContaining({ code: 'literal' }))
			expect(
				() =>
					new Navigator<PageMeta>({
						routes: [{ path: '/tokens', meta: { page: 'tokens' } }],
						guard: malformedGuard,
					}),
			).toThrow('Navigator: options.guard must be function or undefined')
		})

		it('throws a ContractError coded `literal` when fallback is not a string', () => {
			// A fallback sourced from an untyped boundary (parsed JSON) — assigned to the declared
			// `string` type with no `as` (the value is genuinely a runtime number).
			const malformedFallback: string = JSON.parse('7')
			expect(
				() =>
					new Navigator<PageMeta>({
						routes: [{ path: '/tokens', meta: { page: 'tokens' } }],
						fallback: malformedFallback,
					}),
			).toThrow(ContractError)
			expect(
				() =>
					new Navigator<PageMeta>({
						routes: [{ path: '/tokens', meta: { page: 'tokens' } }],
						fallback: malformedFallback,
					}),
			).toThrow(expect.objectContaining({ code: 'literal' }))
			expect(
				() =>
					new Navigator<PageMeta>({
						routes: [{ path: '/tokens', meta: { page: 'tokens' } }],
						fallback: malformedFallback,
					}),
			).toThrow('Navigator: options.fallback must be string or undefined')
		})

		it('throws a ContractError coded `literal` when base is not a string', () => {
			// A base sourced from an untyped boundary (parsed JSON) — assigned to the declared
			// `string` type with no `as` (the value is genuinely a runtime number).
			const malformedBase: string = JSON.parse('7')
			expect(
				() =>
					new Navigator<PageMeta>({
						routes: [{ path: '/tokens', meta: { page: 'tokens' } }],
						base: malformedBase,
					}),
			).toThrow(ContractError)
			expect(
				() =>
					new Navigator<PageMeta>({
						routes: [{ path: '/tokens', meta: { page: 'tokens' } }],
						base: malformedBase,
					}),
			).toThrow(expect.objectContaining({ code: 'literal' }))
			expect(
				() =>
					new Navigator<PageMeta>({
						routes: [{ path: '/tokens', meta: { page: 'tokens' } }],
						base: malformedBase,
					}),
			).toThrow('Navigator: options.base must be string or undefined')
		})

		it.for([
			{ driver: 'an empty object', source: '{}' },
			{ driver: 'an array', source: '[]' },
			{ driver: 'an object whose members are no functions', source: '{"emitter":{"on":1}}' },
		])('throws a ContractError coded `literal` when driver is $driver', ({ source }) => {
			// A driver from an untyped boundary: `JSON.parse` returns `any`, so it needs no `as`.
			const driver: NavigatorDriverInterface = JSON.parse(source)
			const routes = [{ path: '/tokens', meta: { page: 'tokens' } }]
			expect(() => new Navigator<PageMeta>({ routes, driver })).toThrow(ContractError)
			expect(() => new Navigator<PageMeta>({ routes, driver })).toThrow(
				expect.objectContaining({ code: 'literal' }),
			)
			expect(() => new Navigator<PageMeta>({ routes, driver })).toThrow(
				'Navigator: options.driver must be a navigator driver or undefined',
			)
		})

		it.for(['emitter', 'start', 'push', 'restore', 'stop', 'destroy'])(
			'throws a ContractError when the driver holds no %s',
			(member) => {
				const driver = createHistoryDriver()
				Object.defineProperty(driver, member, { value: undefined })
				const routes = [{ path: '/tokens', meta: { page: 'tokens' } }]
				expect(() => new Navigator<PageMeta>({ routes, driver })).toThrow(ContractError)
			},
		)

		it.for([
			{ driver: 'a HistoryDriver', create: createHistoryDriver },
			{ driver: 'a NavigationDriver', create: createNavigationDriver },
			{ driver: 'another class of the interface', create: () => new RecordingDriver() },
		])('admits $driver and reads no place of it', ({ create }) => {
			const driver = create()
			Object.defineProperty(driver, 'place', {
				get: () => {
					throw new Error('place was read')
				},
			})
			const routes = [{ path: '/tokens', meta: { page: 'tokens' } }]
			const navigator = new Navigator<PageMeta>({ routes, driver })
			expect(navigator.active).toBeUndefined()
			navigator.destroy()
			expect(driver.emitter.destroyed).toBe(true)
		})

		it('throws a ContractError when the options hold an unknown key', () => {
			const options = { routes: [], guards: true }
			expect(() => new Navigator<PageMeta>(options)).toThrow(ContractError)
			expect(() => new Navigator<PageMeta>(options)).toThrow('guards')
		})

		it('throws a ContractError coded `pattern` from the underlying Router when a route path is malformed', () => {
			expect(
				() =>
					new Navigator<PageMeta>({ routes: [{ path: 'no-leading-slash', meta: { page: 'x' } }] }),
			).toThrow(ContractError)
			expect(
				() =>
					new Navigator<PageMeta>({ routes: [{ path: 'no-leading-slash', meta: { page: 'x' } }] }),
			).toThrow(expect.objectContaining({ code: 'pattern' }))
		})
	})

	describe('the published router getter', () => {
		it('carries the route payload as meta, the same shape the navigate event delivers', () => {
			settleHistory('/tokens')
			const navigator = startNavigator(
				navigators,
				[{ path: '/tokens', meta: { page: 'tokens' } }],
				{
					history: true,
				},
			)
			const inner = navigator.router.match('/tokens')
			expect(inner?.meta).toEqual({ page: 'tokens' })
			expect(inner).toEqual(navigator.active)
		})

		it('registers each route once on the shared engine', () => {
			const navigator = createNavigator<PageMeta>({
				routes: [
					{ path: '/tokens', meta: { page: 'tokens' } },
					{ path: '/tokens/', meta: { page: 'replaced' } },
				],
			})
			navigators.push(navigator)
			expect(navigator.router.count).toBe(1)
			expect(navigator.router.match('/tokens')?.meta).toEqual({ page: 'replaced' })
		})
	})

	describe('destroy() idempotence', () => {
		it('ignores a second destroy() call', () => {
			const navigator = createNavigator<PageMeta>({
				routes: [{ path: '/tokens', meta: { page: 'tokens' } }],
			})
			navigator.destroy()
			expect(() => navigator.destroy()).not.toThrow()
			expect(navigator.emitter.destroyed).toBe(true)
		})
	})

	describe('member shape of NavigatorInterface', () => {
		it('exposes router, emitter, active, start, stop, navigate, destroy', () => {
			expectTypeOf<NavigatorInterface<PageMeta>>().toHaveProperty('router')
			expectTypeOf<NavigatorInterface<PageMeta>>().toHaveProperty('emitter')
			expectTypeOf<NavigatorInterface<PageMeta>>().toHaveProperty('active')
			expectTypeOf<NavigatorInterface<PageMeta>['start']>().toBeFunction()
			expectTypeOf<NavigatorInterface<PageMeta>['stop']>().toBeFunction()
			expectTypeOf<NavigatorInterface<PageMeta>['navigate']>().toBeFunction()
			expectTypeOf<NavigatorInterface<PageMeta>>().not.toHaveProperty('match')
			expectTypeOf<NavigatorInterface<PageMeta>['destroy']>().toBeFunction()
		})
	})

	// ── Cross-face grammar parity fixture (the similar-surface pin) ─────────────
	//
	// The SAME table as `core/Router.test.ts` and `core/Dispatcher.test.ts` — one
	// one `it` case per face — driven here through a history-mode `navigate`, the Navigator's own
	// door, and read back from `active`.
	const CROSS_FACE_TABLE = [
		{ pattern: '/users/:id', request: '/users/7', params: { id: '7' } },
		{ pattern: '/users/me', request: '/users/me', params: {} },
		{ pattern: '/files/*rest', request: '/files/a/b.png', params: { rest: 'a/b.png' } },
		{ pattern: '/about', request: '/about/', params: {} },
	] as const

	describe('cross-face grammar parity fixture', () => {
		it('resolves every fixture case to its expected pattern + params through navigate', () => {
			settleHistory('/')
			const navigator = createNavigator<PageMeta>({
				routes: CROSS_FACE_TABLE.map((row) => ({ path: row.pattern, meta: { page: row.pattern } })),
				history: true,
			})
			navigators.push(navigator)
			for (const row of CROSS_FACE_TABLE) {
				navigator.navigate(row.request)
				expect(navigator.active?.path).toBe(row.pattern)
				expect(navigator.active?.params).toEqual(row.params)
			}
		})
	})
})

// ── Flagship fence transcriptions ────────────────────────────────────────────
//
// Each block that follows is one `guides/router.md` fence importing `@orkestrel/router/browser`,
// run against the real barrel and asserting what its comments claim. The `guides` project runs in
// Node with the browser disabled, so it cannot execute a fence that touches `window` — the
// core fences are transcribed in `tests/guides.test.ts` and these browser ones live here
// instead. Change a fence, change its transcription.

interface TitleMeta {
	readonly title: string
}

// The fences carry their own `{ title }` payload, so they need their own tracked list — the
// shared `navigators` array is pinned to `PageMeta`.
const fenceNavigators: Array<NavigatorInterface<TitleMeta>> = []

describe('flagship fences', () => {
	afterEach(() => {
		drainNavigators(fenceNavigators)
	})

	it('navigates in hash mode and tears down (guides/router.md — Hash-mode navigation)', async () => {
		await settleHash()
		const navigator = createNavigator<TitleMeta>({
			routes: [
				{ path: '/', meta: { title: 'Home' } },
				{ path: '/about', meta: { title: 'About' } },
			],
		})
		fenceNavigators.push(navigator)
		const titles: string[] = []
		navigator.emitter.on('navigate', (match) => titles.push(match.meta.title))
		navigator.start()
		expect(navigator.router.match('/about')?.meta.title).toBe('About')
		navigator.navigate('/about')
		expect(window.location.hash).toBe('#/about')
		expect(navigator.active?.path).toBe('/about')
		await waitForDelay()
		expect(titles).toEqual(['Home', 'About'])
		navigator.stop()
		navigator.destroy()
		expect(navigator.emitter.destroyed).toBe(true)
	})

	it('binds popstate and link interception in history mode (guides/router.md — History mode with link interception)', () => {
		settleHistory('/app/users/7')
		const navigator = createNavigator<TitleMeta>({
			routes: [{ path: '/users/:id', meta: { title: 'User' } }],
			history: true,
			base: '/app',
			intercept: true,
		})
		fenceNavigators.push(navigator)
		navigator.start()
		expect(navigator.active?.path).toBe('/users/:id')
		expect(navigator.active?.params).toEqual({ id: '7' })
		const anchor = createAnchor('/app/users/9')
		try {
			const { prevented } = safeClick(anchor)
			expect(prevented).toBe(true)
			expect(window.location.pathname).toBe('/app/users/9')
			expect(navigator.active?.params).toEqual({ id: '9' })
		} finally {
			anchor.remove()
		}
	})

	it('runs an async guard before committing (guides/router.md — Guarding navigation)', async () => {
		await setHash('#/')
		const navigator = createNavigator<TitleMeta>({
			routes: [
				{ path: '/private', meta: { title: 'Private' } },
				{ path: '/', meta: { title: 'Home' } },
			],
			guard: async (_to, _from, signal) => {
				const allowed = await Promise.resolve(true)
				return signal.aborted ? false : allowed
			},
		})
		fenceNavigators.push(navigator)
		navigator.start()
		expect(navigator.active).toBeUndefined()
		await waitForDelay()
		expect(navigator.active?.path).toBe('/')
		navigator.navigate('/private')
		await waitForDelay()
		expect(navigator.active?.path).toBe('/private')
	})

	it('returns a refused landing to the active entry from a bare address (guides/router.md — Choosing the Navigation driver)', async () => {
		settleHistory('/')
		const navigator = createNavigator<TitleMeta>({
			routes: [
				{ path: '/', meta: { title: 'Home' } },
				{ path: '/private', meta: { title: 'Private' } },
			],
			driver: supportsNavigation() ? createNavigationDriver() : createHistoryDriver(),
			guard: (to) => to.path !== '/private',
		})
		fenceNavigators.push(navigator)
		navigator.start()
		await waitForDelay()
		expect(window.location.hash).toBe('')
		expect(navigator.active?.path).toBe('/')
		const anchor = createAnchor('#/private')
		try {
			// The `hashchange` proves the refused address was shown.
			const landed = waitForHistory('hashchange')
			anchor.click()
			await landed
			await waitForCondition('the active entry is restored', () => window.location.hash === '')
			// No event ends the case, so it waits past a traversal before it reads the rest state.
			await waitForDelay(250)
			expect(window.location.hash).toBe('')
			expect(navigator.active?.path).toBe('/')
		} finally {
			anchor.remove()
		}
		window.history.pushState({ foreign: true }, '', '#/private')
		window.dispatchEvent(new Event('popstate'))
		await waitForCondition('the active entry is restored', () => window.location.hash === '')
		expect(navigator.active?.path).toBe('/')
	})
})
