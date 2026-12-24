import type {
	NavigatorDriverInterface,
	NavigatorEventMap,
	NavigatorInterface,
	NavigatorOptions,
	NavigatorPlace,
	NavigatorRecord,
	NavigatorRequest,
	NavigatorState,
} from './types.js'
import type { AbortInterface } from '@orkestrel/abort'
import type { EmitterErrorHandler, EmitterInterface } from '@orkestrel/emitter'
import type { RouteEntry, RouterInterface, RouterMatch } from '@src/core'
import { createAbort } from '@orkestrel/abort'
import { Emitter } from '@orkestrel/emitter'
import {
	ContractError,
	defaultOption,
	isArray,
	isBoolean,
	isFunction,
	isObject,
	isString,
	lazyOption,
	objectOf,
	optionFaultToError,
	optionalOption,
	pickDefined,
	preview,
	requiredOption,
	resolveOptions,
} from '@orkestrel/contract'
import { createRouter, joinPaths } from '@src/core'
import { HistoryDriver } from './drivers/HistoryDriver.js'
import { computeNavigationKey, findAnchor, resolveLocationPath } from './helpers.js'

/**
 * Represents the headless History/hash navigation entity — composes one core
 * `Router<Meta>`, resolving the current location on `start()` and
 * every subsequent navigation event, tracking `active`, and emitting
 * `navigate` through the core {@link Emitter}. No `render` /
 * `outlet` — the consumer owns rendering.
 *
 * @typeParam Meta - The opaque per-route payload a match carries back
 *
 * @remarks
 * - **One shared engine.** Each `route.path` is registered on the same `Router` machine the core
 *   `Dispatcher` composes, keyed for dedup by its {@link canonicalizePath}.
 * - **Resolve pipeline.** Read the `/`-prefixed path ({@link resolveLocationPath}), match it
 *   through the router, and on a miss match the `fallback`. A fallback that also misses leaves
 *   `active` `undefined`, emits nothing, and aborts the pending guard.
 * - **The guard runs before the URL moves.** `navigate` and an intercepted link ask the guard
 *   first, and only an allowed one pushes its entry. A push a consumer prevents commits nothing.
 * - **One queue.** Each call, landing, verdict, and restore end is a {@link NavigatorRequest}. A
 *   request made while another runs, runs after it, before the outer call returns.
 * - **Pending guard.** A `navigate`, a landing, `stop`, and `destroy` abort it and drop each
 *   waiting `navigate`; `stop` and `destroy` also drop a waiting `start` and a waiting landing. A
 *   `start` that begins listening aborts a pending verdict too.
 * - **Restores.** When the queue empties and the driver's `place` is not the one `active`
 *   describes, the navigator asks the driver to restore that place, one restore at a time. `start`
 *   and `navigate` wait for the restore to end. A lost restore is not repeated by its own end.
 * - **After `destroy`.** `start` and `navigate` do nothing.
 *
 * @example
 * ```ts
 * const navigator = new Navigator<{ readonly title: string }>({
 * 	routes: [
 * 		{ path: '/users/:id', meta: { title: 'User' } },
 * 		{ path: '/tokens', meta: { title: 'Tokens' } },
 * 	],
 * })
 * navigator.emitter.on('navigate', (match) => (document.title = match.meta.title))
 * navigator.start() // resolves the current hash now, and on every landing
 * navigator.navigate('/tokens')
 * ```
 */
export class Navigator<Meta> implements NavigatorInterface<Meta> {
	readonly #router: RouterInterface<Meta>
	readonly #emitter: Emitter<NavigatorEventMap<Meta>>
	readonly #driver: NavigatorDriverInterface
	readonly #history: boolean
	readonly #base: string | undefined
	readonly #fallback: string | undefined
	readonly #guard: NavigatorOptions<Meta>['guard']
	readonly #error: EmitterErrorHandler | undefined
	readonly #intercept: boolean
	readonly #clickListener: (event: MouseEvent) => void
	readonly #pending = new Set<AbortInterface>()
	readonly #waiting = new Set<NavigatorRequest<Meta>>()
	readonly #running = new Set<NavigatorRequest<Meta>>()
	#state: NavigatorState = { phase: 'idle' }
	#record: NavigatorRecord<Meta> = { match: undefined, place: { id: undefined, href: '' } }

	constructor(options: NavigatorOptions<Meta>) {
		const resolved = resolveOptions(
			options,
			{
				routes: requiredOption(
					(value): value is ReadonlyArray<RouteEntry<Meta>> => isArray(value),
					{ limit: 'an array of route entries' },
				),
				history: defaultOption(isBoolean, false, { limit: 'boolean or undefined' }),
				base: optionalOption(isString, { limit: 'string or undefined' }),
				fallback: optionalOption(isString, { limit: 'string or undefined' }),
				guard: optionalOption(
					(value): value is NonNullable<NavigatorOptions<Meta>['guard']> => isFunction(value),
					{ limit: 'function or undefined' },
				),
				intercept: defaultOption(isBoolean, false, { limit: 'boolean or undefined' }),
				driver: lazyOption(
					(value): value is NavigatorDriverInterface =>
						// Leaves out `place`, whose getter can read the browser before `start`.
						objectOf({
							emitter: objectOf({ on: isFunction }),
							start: isFunction,
							push: isFunction,
							restore: isFunction,
							stop: isFunction,
							destroy: isFunction,
						})(value),
					() => new HistoryDriver(),
					{ limit: 'a navigator driver or undefined' },
				),
				sensitive: optionalOption(isBoolean, { limit: 'boolean or undefined' }),
				on: optionalOption(
					(value): value is NonNullable<NavigatorOptions<Meta>['on']> => isObject(value),
					{ limit: 'an object of listeners or undefined' },
				),
				error: optionalOption((value): value is EmitterErrorHandler => isFunction(value), {
					limit: 'function or undefined',
				}),
			},
			{
				door: 'Navigator',
				path: ['options'],
				refuse: (fault) => {
					const error = optionFaultToError(fault, 'Navigator')
					if (fault.reason !== 'invalid') return error
					return new ContractError(error.message, {
						code: 'literal',
						...pickDefined({ context: error.context }),
					})
				},
				compute: ({ fallback, routes }) => ({ fallback: fallback ?? routes[0]?.path }),
			},
		)
		this.#history = resolved.history
		this.#base = resolved.base
		this.#fallback = resolved.fallback
		this.#guard = resolved.guard
		this.#intercept = resolved.intercept
		this.#error = resolved.error
		this.#emitter = new Emitter<NavigatorEventMap<Meta>>(
			pickDefined({ on: resolved.on, error: resolved.error }),
		)
		this.#router = createRouter<Meta>({
			entries: resolved.routes,
			...pickDefined({ sensitive: resolved.sensitive }),
			key: computeNavigationKey,
		})
		this.#clickListener = this.#intercepted.bind(this)
		this.#driver = resolved.driver
		this.#driver.emitter.on('land', (place) => this.#enter({ operation: 'land', place }))
		this.#driver.emitter.on('settle', (landed) => this.#enter({ operation: 'settle', landed }))
	}

	get router(): RouterInterface<Meta> {
		return this.#router
	}

	get emitter(): EmitterInterface<NavigatorEventMap<Meta>> {
		return this.#emitter
	}

	get active(): RouterMatch<Meta> | undefined {
		return this.#record.match
	}

	start(): void {
		this.#enter({ operation: 'start' })
	}

	stop(): void {
		this.#enter({ operation: 'stop' })
	}

	navigate(path: string): void {
		if (this.#state.phase === 'destroyed') return
		this.#enter({ operation: 'navigate', url: this.#target(path) })
	}

	destroy(): void {
		this.#enter({ operation: 'destroy' })
	}

	// === Private

	// The request joins the queue before the abort, because an abort listener can enter another.
	#enter(request: NavigatorRequest<Meta>): void {
		if (this.#state.phase === 'destroyed') return
		const { operation } = request
		const ending = operation === 'stop' || operation === 'destroy'
		const superseding = ending || operation === 'navigate' || operation === 'land'
		if (superseding) {
			for (const waiting of this.#waiting) {
				const ended = waiting.operation === 'start' || waiting.operation === 'land'
				if (waiting.operation === 'navigate' || (ending && ended)) this.#waiting.delete(waiting)
			}
		}
		this.#waiting.add(request)
		if (superseding) this.#discard()
		if (this.#running.size === 0) this.#drain()
	}

	// The restore begins while the request still runs, so a call made inside it waits.
	#drain(): void {
		const request = this.#next()
		if (request === undefined) return
		this.#waiting.delete(request)
		this.#running.add(request)
		try {
			this.#execute(request)
			const lost = request.operation === 'settle' && !request.landed
			if (!lost && this.#next() === undefined) this.#reconcile()
		} finally {
			this.#running.delete(request)
			this.#drain()
		}
	}

	#next(): NavigatorRequest<Meta> | undefined {
		const { phase } = this.#state
		if (phase === 'destroyed') return undefined
		for (const request of this.#waiting) {
			const held = request.operation === 'start' || request.operation === 'navigate'
			if (phase !== 'restoring' || !held) return request
		}
		return undefined
	}

	#execute(request: NavigatorRequest<Meta>): void {
		switch (request.operation) {
			case 'start':
				this.#open()
				return
			case 'stop':
				this.#close()
				return
			case 'destroy':
				this.#close()
				this.#state = { phase: 'destroyed' }
				this.#waiting.clear()
				this.#driver.destroy()
				this.#emitter.destroy()
				return
			case 'navigate':
				this.#discard()
				this.#request(request.url)
				return
			case 'land':
				if (!this.#started()) return
				this.#discard()
				if (!this.#shows(request.place)) this.#resolve(request.place)
				return
			case 'judge':
				if (!this.#pending.delete(request.handle)) return
				this.#release()
				if (!request.allowed) return
				if (request.target instanceof URL) this.#push(request.match, request.target)
				else this.#commit(request.match, request.target)
				return
			case 'settle':
				this.#settle()
		}
	}

	#started(): boolean {
		const state = this.#state
		return state.phase === 'listening' || ('started' in state && state.started)
	}

	#open(): void {
		if (this.#started()) return
		this.#discard()
		this.#state = { phase: 'listening' }
		this.#driver.start()
		if (this.#history && this.#intercept) {
			document.addEventListener('click', this.#clickListener)
		}
		this.#resolve(this.#driver.place)
	}

	#close(): void {
		this.#discard()
		if (!this.#started()) return
		this.#state =
			this.#state.phase === 'restoring'
				? { phase: 'restoring', started: false, guarding: false }
				: { phase: 'idle' }
		this.#driver.stop()
		document.removeEventListener('click', this.#clickListener)
	}

	#settle(): void {
		const state = this.#state
		if (state.phase !== 'restoring') return
		this.#state = state.guarding
			? { phase: 'guarding', started: state.started }
			: { phase: state.started ? 'listening' : 'idle' }
	}

	#reconcile(): void {
		if (this.#state.phase !== 'listening' || this.#shows(this.#driver.place)) return
		if (!this.#driver.restore(this.#record.place)) return
		this.#state = { phase: 'restoring', started: true, guarding: false }
	}

	#shows(place: NavigatorPlace): boolean {
		const recorded = this.#record.place
		return place.id === recorded.id && place.href === recorded.href
	}

	#discard(): void {
		for (const handle of this.#pending) {
			this.#pending.delete(handle)
			this.#release()
			handle.abort()
		}
	}

	// Leaves the phase that held a pending verdict.
	#release(): void {
		const state = this.#state
		if (state.phase === 'guarding') {
			this.#state = { phase: state.started ? 'listening' : 'idle' }
		} else if (state.phase === 'restoring') {
			this.#state = { phase: 'restoring', started: state.started, guarding: false }
		}
	}

	#request(url: URL): void {
		const match = this.#lookup(url)
		const guard = this.#guard
		if (match === undefined || guard === undefined) this.#push(match, url)
		else void this.#ask(guard, match, url)
	}

	#resolve(place: NavigatorPlace): void {
		const match = this.#lookup(new URL(place.href))
		const guard = this.#guard
		if (match === undefined || guard === undefined) this.#commit(match, place)
		else void this.#ask(guard, match, place)
	}

	// Nothing stands between the verdict and its request, so a later call cannot come between them.
	async #ask(
		guard: NonNullable<NavigatorOptions<Meta>['guard']>,
		match: RouterMatch<Meta>,
		target: URL | NavigatorPlace,
	): Promise<void> {
		const handle = createAbort()
		const state = this.#state
		this.#pending.add(handle)
		this.#state =
			state.phase === 'restoring'
				? { phase: 'restoring', started: state.started, guarding: true }
				: { phase: 'guarding', started: state.phase === 'listening' }
		try {
			const allowed = await guard(match, this.#record.match, handle.signal)
			if (handle.signal.aborted) return
			this.#enter({ operation: 'judge', allowed, match, target, handle })
		} catch (error) {
			if (handle.signal.aborted) return
			this.#surface(error)
			this.#enter({ operation: 'judge', allowed: false, match, target, handle })
		}
	}

	// A hash navigation to the hash shown keeps its entry when the driver's place shows that address.
	#push(match: RouterMatch<Meta> | undefined, url: URL): void {
		const kept =
			!this.#history &&
			url.hash === window.location.hash &&
			this.#driver.place.href === window.location.href
		const written = kept ? this.#driver.place : this.#driver.push(url)
		if (written !== undefined) this.#commit(match, written)
	}

	#commit(match: RouterMatch<Meta> | undefined, place: NavigatorPlace): void {
		this.#record = { match, place }
		if (match !== undefined) this.#emitter.emit('navigate', match)
	}

	// The browser's own parser builds the destination, so the text matched here is the text
	// `location` shows after the push.
	#target(path: string): URL {
		if (!this.#history) return new URL(`#${path}`, window.location.href)
		const url = new URL(
			this.#base === undefined ? path : joinPaths(this.#base, path),
			window.location.href,
		)
		if (url.origin === window.location.origin) return url
		throw new ContractError('a navigator path must resolve on the page origin', {
			code: 'pattern',
			context: { path: ['path'], limit: 'a path on the page origin', received: preview(path) },
		})
	}

	#lookup(location: Pick<Location, 'hash' | 'pathname'>): RouterMatch<Meta> | undefined {
		const path = resolveLocationPath(location, this.#history, this.#base)
		const hit = path === undefined ? undefined : this.#router.match(path)
		if (hit !== undefined || this.#fallback === undefined) return hit
		return this.#router.match(this.#fallback)
	}

	// A guard throw reaches the `error` handler, and a throwing handler is swallowed as the emitter
	// swallows one.
	#surface(error: unknown): void {
		const handler = this.#error
		if (handler === undefined) return
		try {
			handler(error, 'navigate')
		} catch {
			// A throwing error handler is swallowed to prevent recursion.
		}
	}

	// A same-origin link outside `base` is left to the browser.
	#intercepted(event: MouseEvent): void {
		if (event.defaultPrevented || event.button !== 0) return
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
		const anchor = findAnchor(event)
		if (anchor === undefined) return
		if (anchor.target !== '' && anchor.target !== '_self') return
		if (anchor.hasAttribute('download')) return
		const url = new URL(anchor.href, window.location.href)
		if (url.origin !== window.location.origin) return
		const path = resolveLocationPath(url, true, this.#base)
		if (path === undefined) return
		event.preventDefault()
		this.navigate(path)
	}
}
