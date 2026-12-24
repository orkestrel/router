import type { NavigatorDriverEventMap, NavigatorDriverInterface, NavigatorPlace } from '../types.js'
import type { EmitterInterface } from '@orkestrel/emitter'
import { ContractError, isNonEmptyString } from '@orkestrel/contract'
import { Emitter } from '@orkestrel/emitter'
import { supportsNavigation } from '../helpers.js'

/**
 * Represents a {@link NavigatorDriverInterface} over the Navigation API of the browser.
 *
 * @remarks
 * - **Host.** Construction on a host without `window.navigation` throws a `ContractError`; ask
 *   `supportsNavigation` first.
 * - **Names.** The `id` of a place is the key the browser gives its entry, so an entry another
 *   writer pushed has one too. The driver writes no `history.state`. Inside a `push`, `place` has
 *   no `id` until the browser commits the entry.
 * - **Restores.** `restore` calls `navigation.traverseTo`, and refuses a key the browser no longer
 *   holds. The browser reports a lost traversal, so no time limit applies: one that a consumer's
 *   `precommitHandler` holds stays in flight. In a frame, a write a consumer makes in the
 *   `navigate` event of the traversal is reported as its loss although it lands: `settle` with
 *   `false`, then `land`.
 * - **After `destroy`.** `start`, `push`, and `restore` do nothing.
 *
 * @example
 * ```ts
 * const driver = new NavigationDriver()
 * driver.emitter.on('land', (place) => console.log(place.href))
 * driver.start()
 * const { place } = driver
 * driver.push(new URL('/tokens', location.href))
 * driver.restore(place) // true; `settle` reports the end
 * ```
 */
export class NavigationDriver implements NavigatorDriverInterface {
	readonly #emitter = new Emitter<NavigatorDriverEventMap>()
	// Each place being written, with the index of its entry.
	readonly #writes = new Map<NavigatorPlace, number>()
	// The `info` of the restore in flight, and of the one whose `navigate` event arrived.
	readonly #flights = new Set<symbol>()
	readonly #landings = new Set<symbol>()
	readonly #listener: () => void
	readonly #hashListener: (event: HashChangeEvent) => void
	readonly #navigateListener: (event: NavigateEvent) => void
	#place: NavigatorPlace = { id: undefined, href: '' }
	// The `#place` a restore did not leave. It counts only while `#place` is the same object.
	#stalled: NavigatorPlace | undefined
	#started = false

	constructor() {
		if (!supportsNavigation()) {
			throw new ContractError('a NavigationDriver needs a host with window.navigation', {
				code: 'literal',
				context: {
					path: ['window', 'navigation'],
					limit: 'the Navigation API',
					received: 'undefined',
				},
			})
		}
		this.#listener = this.#arrive.bind(this)
		this.#hashListener = this.#rehash.bind(this)
		this.#navigateListener = this.#approach.bind(this)
	}

	get emitter(): EmitterInterface<NavigatorDriverEventMap> {
		return this.#emitter
	}

	get place(): NavigatorPlace {
		if (!this.#started) return this.#read()
		const index = this.#writes.get(this.#place)
		return index === undefined ? this.#place : this.#name(index, this.#place.href)
	}

	/** Begins observing the browser. */
	start(): void {
		if (this.#started || this.#emitter.destroyed) return
		this.#place = this.#read()
		this.#started = true
		this.#observe()
	}

	/** Pushes an entry at `url`. */
	push(url: URL): NavigatorPlace | undefined {
		if (this.#emitter.destroyed) return undefined
		const before = this.#read()
		const last = this.#place
		const index = this.#next()
		const next: NavigatorPlace = { id: undefined, href: url.href }
		// A consumer can write again inside the write, so `place` holds the address before it begins,
		// and a landing reported meanwhile keeps the `place` it set.
		this.#place = next
		this.#writes.set(next, index)
		try {
			// `navigation.navigate` to another path unloads the document.
			window.history.pushState(null, '', url.href)
		} finally {
			this.#writes.delete(next)
			if (this.#place === next && this.#shows(before)) this.#place = last
		}
		if (this.#shows(before)) return undefined
		const written = this.#name(index, url.href)
		if (this.#place === next) this.#place = written
		return written
	}

	/** Begins one traversal to `place`; one runs at a time. */
	restore(place: NavigatorPlace): boolean {
		if (this.#emitter.destroyed || this.#flights.size > 0) return false
		const { id } = place
		const shown = window.navigation.currentEntry?.key
		if (
			id === undefined ||
			shown !== this.place.id ||
			// The browser reports no landing for a traversal to the entry already shown.
			shown === id ||
			!window.navigation.entries().some((entry) => entry.key === id)
		) {
			this.#stalled = this.#place
			return false
		}
		const info = Symbol('restore')
		this.#flights.add(info)
		this.#observe()
		window.navigation.addEventListener('navigate', this.#navigateListener)
		const { committed, finished } = window.navigation.traverseTo(id, { info })
		committed?.then(this.#finish.bind(this, place), this.#settle.bind(this, false))
		// A consumer that writes inside the landing rejects `finished` after `committed` fulfilled.
		finished?.catch(() => {})
		return true
	}

	/** Stops reporting `land`; a restore in flight still reports its `settle`. */
	stop(): void {
		this.#started = false
		if (this.#flights.size === 0) this.#ignore()
	}

	/** Stops observing the browser and tears down the emitter; nothing is reported after it. */
	destroy(): void {
		this.#started = false
		this.#release()
		this.#emitter.destroy()
	}

	// === Private

	#read(): NavigatorPlace {
		return { id: window.navigation.currentEntry?.key, href: window.location.href }
	}

	#shows(place: NavigatorPlace): boolean {
		const live = this.#read()
		return live.id === place.id && live.href === place.href
	}

	#next(): number {
		return (window.navigation.currentEntry?.index ?? -1) + 1
	}

	// Names the entry a push writes at `index`. Until the browser commits it, that index holds
	// nothing or an entry the push drops.
	#name(index: number, href: string): NavigatorPlace {
		const id = this.#next() > index ? window.navigation.entries()[index]?.key : undefined
		return { id, href }
	}

	#observe(): void {
		window.addEventListener('popstate', this.#listener)
		window.addEventListener('hashchange', this.#hashListener)
	}

	#ignore(): void {
		window.removeEventListener('popstate', this.#listener)
		window.removeEventListener('hashchange', this.#hashListener)
	}

	#approach(event: NavigateEvent): void {
		if (this.#flights.has(event.info)) this.#landings.add(event.info)
	}

	// A `popstate` between the own `navigate` event and the end of `committed` is the own landing's,
	// or that of a write nested in it, which `#finish` reports after `settle`.
	#arrive(): void {
		if (this.#landings.size === 0) this.#report()
	}

	// Covers a fragment write that fires no `popstate`. A consumer can push between a landing and its
	// `hashchange`, whose `newURL` then names an address no longer shown.
	#rehash(event: HashChangeEvent): void {
		if (isNonEmptyString(event.newURL) && event.newURL !== window.location.href) return
		if (this.#flights.size === 0 && window.location.href !== this.#place.href) this.#report()
	}

	#finish(target: NavigatorPlace): void {
		// A consumer can call `push` inside the landing, and `place` then names what is shown.
		const known = this.#shows(target) || this.#shows(this.#place)
		const live = this.#read()
		this.#place = live
		this.#settle(true)
		// A listener of `settle` can stop the driver or push past this place.
		if (known || !this.#started || this.#place !== live) return
		this.#emitter.emit('land', live)
	}

	// Reads the live place, never `event.state`: an event can carry the state of an earlier entry.
	#report(): void {
		if (!this.#started) return
		if (this.#shows(this.place)) {
			if (this.#flights.size > 0 || this.#stalled !== this.#place) return
			this.#stalled = undefined
			this.#emitter.emit('settle', true)
			return
		}
		const live = this.#read()
		this.#place = live
		this.#emitter.emit('land', live)
	}

	#settle(landed: boolean): void {
		this.#release()
		if (!landed) this.#stalled = this.#place
		this.#emitter.emit('settle', landed)
	}

	#release(): void {
		this.#flights.clear()
		this.#landings.clear()
		window.navigation.removeEventListener('navigate', this.#navigateListener)
		if (!this.#started) this.#ignore()
	}
}
