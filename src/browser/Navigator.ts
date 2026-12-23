import type {
	NavigatorEntry,
	NavigatorEventMap,
	NavigatorInterface,
	NavigatorOptions,
} from './types.js'
import type { AbortInterface } from '@orkestrel/abort'
import type { EmitterErrorHandler, EmitterInterface } from '@orkestrel/emitter'
import type { RouterInterface, RouterMatch } from '@src/core'
import { createAbort } from '@orkestrel/abort'
import { Emitter } from '@orkestrel/emitter'
import {
	ContractError,
	isFunction,
	isInteger,
	isRecord,
	isString,
	preview,
	refuseValue,
} from '@orkestrel/contract'
import { createRouter, joinPaths } from '@src/core'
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
 *   `active` `undefined`, emits nothing, and aborts any pending navigation.
 * - **The guard runs before the URL moves.** `navigate` and an intercepted link ask the guard
 *   first, and only an allowed navigation pushes the entry (or the hash) and commits.
 * - **A veto after the browser moved the URL.** On a `popstate` or `hashchange` veto, the
 *   navigator restores the entry `active` describes with `navigation.traverseTo`, one restore at a
 *   time, and a `navigate` made meanwhile waits for the restore to end. Without
 *   `window.navigation` it restores with `history.go`, when both entries carry one `series` of the
 *   {@link NavigatorEntry} it writes into `history.state`; any other entry leaves the location
 *   where the browser put it.
 * - **Pending navigations.** Each navigation holds an `@orkestrel/abort` handle until its verdict
 *   arrives; a newer navigation, `stop`, and `destroy` abort every pending handle.
 * - **Re-entrancy.** A `navigate` called during a `navigate` emission runs in a microtask after
 *   the emission, unless a later navigation supersedes it first.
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
 * navigator.start() // resolves the current hash now, and on every hashchange
 * navigator.navigate('/tokens')
 * ```
 */
export class Navigator<Meta> implements NavigatorInterface<Meta> {
	readonly #router: RouterInterface<Meta>
	readonly #emitter: Emitter<NavigatorEventMap<Meta>>
	readonly #history: boolean
	readonly #base: string | undefined
	readonly #fallback: string | undefined
	readonly #guard: NavigatorOptions<Meta>['guard']
	readonly #error: EmitterErrorHandler | undefined
	readonly #intercept: boolean
	readonly #listener: () => void
	readonly #clickListener: (event: MouseEvent) => void
	readonly #pending = new Set<AbortInterface>()
	readonly #emissions = new Set<AbortInterface>()
	#active: RouterMatch<Meta> | undefined
	#entry: NavigatorEntry | undefined
	#key: string | undefined
	#seen: string | undefined
	#address: string | undefined
	#restoring: string | undefined
	#queued: string | undefined
	#starting = false
	#rewinding: (NavigatorEntry & { readonly offset: number }) | undefined
	#started = false

	constructor(options: NavigatorOptions<Meta>) {
		refuseValue(
			options.guard,
			(value): value is NavigatorOptions<Meta>['guard'] => value === undefined || isFunction(value),
			'Navigator',
			{ path: ['options', 'guard'], limit: 'function or undefined', code: 'literal' },
		)
		refuseValue(
			options.fallback,
			(value): value is string | undefined => value === undefined || isString(value),
			'Navigator',
			{ path: ['options', 'fallback'], limit: 'string or undefined', code: 'literal' },
		)
		refuseValue(
			options.base,
			(value): value is string | undefined => value === undefined || isString(value),
			'Navigator',
			{ path: ['options', 'base'], limit: 'string or undefined', code: 'literal' },
		)
		this.#history = options.history ?? false
		this.#base = options.base
		this.#intercept = options.intercept ?? false
		this.#guard = options.guard
		this.#error = options.error
		this.#emitter = new Emitter<NavigatorEventMap<Meta>>({
			...(options.on === undefined ? {} : { on: options.on }),
			...(options.error === undefined ? {} : { error: options.error }),
		})
		this.#router = createRouter<Meta>({
			entries: options.routes,
			...(options.sensitive === undefined ? {} : { sensitive: options.sensitive }),
			key: computeNavigationKey,
		})
		this.#fallback = options.fallback ?? options.routes[0]?.path
		this.#listener = this.#arrive.bind(this)
		this.#clickListener = this.#intercepted.bind(this)
	}

	get router(): RouterInterface<Meta> {
		return this.#router
	}

	get emitter(): EmitterInterface<NavigatorEventMap<Meta>> {
		return this.#emitter
	}

	get active(): RouterMatch<Meta> | undefined {
		return this.#active
	}

	start(): void {
		if (this.#started || this.#emitter.destroyed) return
		this.#started = true
		if (!this.#history) {
			window.addEventListener('hashchange', this.#listener)
		} else {
			window.addEventListener('popstate', this.#listener)
			if (this.#intercept) document.addEventListener('click', this.#clickListener)
		}
		if (this.#restoring !== undefined) {
			this.#supersede()
			this.#starting = true
			return
		}
		this.#open()
	}

	stop(): void {
		this.#supersede()
		if (!this.#started) return
		this.#started = false
		if (!this.#history) {
			window.removeEventListener('hashchange', this.#listener)
		} else {
			window.removeEventListener('popstate', this.#listener)
			if (this.#intercept) document.removeEventListener('click', this.#clickListener)
		}
		this.#starting = false
		this.#rewinding = undefined
	}

	navigate(path: string): void {
		if (this.#emitter.destroyed) return
		const url = this.#target(path)
		if (this.#emissions.size > 0) {
			this.#defer(path)
			return
		}
		const to = this.#lookup(url)
		this.#supersede()
		if (this.#restoring !== undefined) {
			this.#queued = path
			return
		}
		const handle = createAbort()
		const guard = this.#guard
		if (to === undefined || guard === undefined) {
			this.#advance(to, url, handle)
			return
		}
		this.#pending.add(handle)
		void this.#request(guard, to, this.#active, url, handle)
	}

	destroy(): void {
		this.stop()
		this.#emitter.destroy()
	}

	// === Private

	// `hashchange` is a queued event, so it reads the entry shown when it runs: the entry decides.
	#arrive(): void {
		const key = this.#locate()
		if (key === undefined) {
			this.#rewound()
		} else if (key === this.#restoring) {
			this.#mark()
		} else if (key === this.#seen && window.location.href === this.#address) {
			this.#settle()
		} else {
			this.#resolve(this.#position())
		}
	}

	// Without an entry key, a landing on the active entry or where the outstanding `go` leads is its
	// own. A browser can count `go` from the entry shown when it runs, so any other landing in the
	// series moves the entry it leads to.
	#rewound(): void {
		const landed = this.#position()
		const rewinding = this.#rewinding
		this.#rewinding = undefined
		if (rewinding !== undefined && landed?.series === rewinding.series) {
			if (landed.index === rewinding.index || landed.index === this.#entry?.index) {
				this.#settle()
				return
			}
			this.#rewinding = { ...rewinding, index: landed.index + rewinding.offset }
		}
		this.#resolve(landed)
	}

	#open(): void {
		if (this.#position() === undefined) {
			window.history.replaceState({ index: 0, series: crypto.randomUUID() }, '')
		}
		this.#resolve(this.#position())
	}

	// Resolve the location the browser already shows; `landed` is that entry.
	#resolve(landed: NavigatorEntry | undefined): void {
		const to = this.#lookup(window.location)
		const key = this.#locate()
		this.#supersede()
		this.#starting = false
		this.#mark()
		if (to === undefined) {
			this.#miss(landed, key)
			this.#settle()
			return
		}
		const handle = createAbort()
		const guard = this.#guard
		if (guard === undefined) {
			this.#commit(to, landed, key, handle)
			this.#settle()
			return
		}
		this.#pending.add(handle)
		void this.#arrival(guard, to, this.#active, landed, key, handle)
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

	// A hash navigation to the hash the location shows keeps its entry, and a push from an entry
	// the navigator did not write writes none.
	#push(url: URL): NavigatorEntry | undefined {
		const current = this.#position()
		this.#rewinding = undefined
		if (!this.#history && url.hash === window.location.hash) {
			this.#mark()
			return current
		}
		const next = current === undefined ? undefined : { ...current, index: current.index + 1 }
		window.history.pushState(next ?? null, '', this.#history ? url.href : url.hash)
		this.#mark()
		return next
	}

	// Push an entry and commit it. `pushState` fires `currententrychange` before it returns, so the
	// handle joins the emissions first, and a `navigate` made there defers.
	#advance(to: RouterMatch<Meta> | undefined, url: URL, handle: AbortInterface): void {
		this.#emissions.add(handle)
		try {
			const entry = this.#push(url)
			if (to === undefined) this.#miss(entry, this.#locate())
			else this.#commit(to, entry, this.#locate(), handle)
		} finally {
			this.#emissions.delete(handle)
		}
	}

	// `replaceState` and `location.replace` keep the key, so the address stands beside it.
	#mark(): void {
		this.#seen = this.#locate()
		this.#address = window.location.href
	}

	#locate(): string | undefined {
		const navigation: Navigation | undefined = window.navigation
		return navigation?.currentEntry?.key
	}

	#position(): NavigatorEntry | undefined {
		const state: unknown = window.history.state
		if (!isRecord(state) || !isInteger(state.index) || !isString(state.series)) return undefined
		return { index: state.index, series: state.series }
	}

	#commit(
		to: RouterMatch<Meta>,
		entry: NavigatorEntry | undefined,
		key: string | undefined,
		handle: AbortInterface,
	): void {
		this.#active = to
		this.#entry = entry
		this.#key = key
		this.#emissions.add(handle)
		this.#emitter.emit('navigate', to)
		this.#emissions.delete(handle)
	}

	#miss(entry: NavigatorEntry | undefined, key: string | undefined): void {
		this.#active = undefined
		this.#entry = entry
		this.#key = key
	}

	#defer(path: string): void {
		this.#supersede()
		const handle = createAbort()
		this.#pending.add(handle)
		queueMicrotask(() => {
			if (handle.signal.aborted) return
			this.#pending.delete(handle)
			this.navigate(path)
		})
	}

	#supersede(): void {
		this.#queued = undefined
		for (const handle of this.#pending) {
			this.#pending.delete(handle)
			handle.abort()
		}
	}

	async #request(
		guard: NonNullable<NavigatorOptions<Meta>['guard']>,
		to: RouterMatch<Meta>,
		from: RouterMatch<Meta> | undefined,
		url: URL,
		handle: AbortInterface,
	): Promise<void> {
		const allowed = await this.#judge(guard, to, from, handle.signal)
		if (handle.signal.aborted) return
		this.#pending.delete(handle)
		if (allowed) this.#advance(to, url, handle)
		else this.#settle()
	}

	async #arrival(
		guard: NonNullable<NavigatorOptions<Meta>['guard']>,
		to: RouterMatch<Meta>,
		from: RouterMatch<Meta> | undefined,
		landed: NavigatorEntry | undefined,
		key: string | undefined,
		handle: AbortInterface,
	): Promise<void> {
		const allowed = await this.#judge(guard, to, from, handle.signal)
		if (handle.signal.aborted) return
		this.#pending.delete(handle)
		if (allowed) this.#commit(to, landed, key, handle)
		this.#settle()
	}

	async #judge(
		guard: NonNullable<NavigatorOptions<Meta>['guard']>,
		to: RouterMatch<Meta>,
		from: RouterMatch<Meta> | undefined,
		signal: AbortSignal,
	): Promise<boolean> {
		try {
			return await guard(to, from, signal)
		} catch (error) {
			if (!signal.aborted) this.#surface(error)
			return false
		}
	}

	// Restore the active entry from an entry an event resolved, then run the `navigate` that waited.
	// An entry a consumer pushed stays until an event resolves it, except one pushed during a
	// backward restore, which the browser leaves. `rejections` counts the restores rejected in a row;
	// a second one means the entry is gone.
	#settle(rejections = 0): void {
		if (this.#restoring !== undefined || this.#pending.size > 0) return
		if (this.#started) {
			const key = this.#key
			const shown = this.#locate()
			if (shown === undefined) {
				this.#rewind()
			} else if (key !== undefined && shown === this.#seen && shown !== key && rejections < 2) {
				void this.#restore(key, rejections)
				return
			}
		}
		const path = this.#queued
		this.#queued = undefined
		if (path !== undefined) this.navigate(path)
	}

	// `stop` leaves the traversal in flight, so `start` and `navigate` wait for its end here.
	async #restore(key: string, rejections: number): Promise<void> {
		this.#restoring = key
		const { committed, finished } = window.navigation.traverseTo(key)
		const [end] = await Promise.allSettled([finished, committed])
		this.#restoring = undefined
		if (this.#locate() === key) this.#mark()
		if (!this.#starting) {
			this.#settle(end.status === 'fulfilled' || key !== this.#key ? 0 : rejections + 1)
			return
		}
		const path = this.#queued
		this.#open()
		if (path !== undefined && this.#started) this.navigate(path)
	}

	// The distance between two entries is known only inside one series, so any other entry leaves the
	// location where the browser put it.
	#rewind(): void {
		const landed = this.#position()
		const entry = this.#entry
		if (this.#rewinding !== undefined || landed === undefined || entry === undefined) return
		if (landed.series !== entry.series || landed.index === entry.index) return
		const offset = entry.index - landed.index
		this.#rewinding = { ...entry, offset }
		window.history.go(offset)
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
