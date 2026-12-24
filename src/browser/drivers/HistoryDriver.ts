import type {
	NavigatorDriverEventMap,
	NavigatorDriverInterface,
	NavigatorEntry,
	NavigatorPlace,
} from '../types.js'
import type { EmitterInterface } from '@orkestrel/emitter'
import { isNonEmptyString, parseJSON } from '@orkestrel/contract'
import { Emitter } from '@orkestrel/emitter'
import { TRAVERSAL_LIMIT } from '../constants.js'
import { entryToId } from '../helpers.js'
import { parseNavigatorEntry } from '../parsers.js'

/**
 * Represents a {@link NavigatorDriverInterface} over the History API alone.
 *
 * @remarks
 * - **Names.** Each entry the driver writes holds a {@link NavigatorEntry} as its `history.state`.
 *   `start` names an entry that holds none. A landed entry whose state is `null` gets its name when
 *   the driver's `place` has one and `history.length` fell or grew by one since it was last read,
 *   as a link changes it. `restore` moves between named entries of one `series` alone.
 * - **Restores.** `restore` calls `history.go`, and a landing on the target ends it. A browser can
 *   count `go` from an entry a person reached meanwhile, so a landing at that distance from such
 *   an entry ends it too. A restore the browser drops ends after {@link TRAVERSAL_LIMIT}.
 * - **After `destroy`.** `start`, `push`, and `restore` do nothing.
 *
 * @example
 * ```ts
 * const driver = new HistoryDriver()
 * driver.emitter.on('land', (place) => console.log(place.href))
 * driver.start()
 * const { place } = driver
 * driver.push(new URL('/tokens', location.href))
 * driver.restore(place) // true; `settle` reports the end
 * ```
 */
export class HistoryDriver implements NavigatorDriverInterface {
	readonly #emitter = new Emitter<NavigatorDriverEventMap>()
	readonly #writes = new Set<NavigatorPlace>()
	readonly #flights = new Set<{
		readonly target: NavigatorPlace
		readonly series: string
		readonly offset: number
		readonly indexes: Set<number>
		readonly timer: ReturnType<typeof setTimeout>
	}>()
	readonly #listener: () => void
	readonly #hashListener: (event: HashChangeEvent) => void
	#place: NavigatorPlace = { id: undefined, href: '' }
	// The `#place` a restore did not leave. It counts only while `#place` is the same object.
	#stalled: NavigatorPlace | undefined
	#length = 0
	#started = false

	constructor() {
		this.#listener = this.#arrive.bind(this)
		this.#hashListener = this.#rehash.bind(this)
	}

	get emitter(): EmitterInterface<NavigatorDriverEventMap> {
		return this.#emitter
	}

	get place(): NavigatorPlace {
		return this.#started ? this.#place : this.#read()
	}

	/** Begins observing the browser. */
	start(): void {
		if (this.#started || this.#emitter.destroyed) return
		if (this.#entry() === undefined) {
			window.history.replaceState({ index: 0, series: crypto.randomUUID() }, '')
		}
		// A listener of that write can call `destroy`.
		if (this.#emitter.destroyed) return
		this.#place = this.#read()
		this.#length = window.history.length
		this.#started = true
		this.#observe()
	}

	/** Pushes an entry at `url`. */
	push(url: URL): NavigatorPlace | undefined {
		if (this.#emitter.destroyed) return undefined
		const entry = this.#entry()
		return this.#write(
			'push',
			entry === undefined
				? { index: 0, series: crypto.randomUUID() }
				: { index: entry.index + 1, series: entry.series },
			url.href,
		)
	}

	/** Begins one traversal to `place`; one runs at a time. */
	restore(place: NavigatorPlace): boolean {
		if (this.#emitter.destroyed || this.#flights.size > 0) return false
		const shown = this.#entry()
		const target = this.#parse(place)
		if (
			shown === undefined ||
			this.#read().id !== this.place.id ||
			target?.series !== shown.series ||
			// `go(0)` reloads the page, so an entry already shown is not reachable.
			target.index === shown.index
		) {
			this.#stalled = this.#place
			return false
		}
		const offset = target.index - shown.index
		this.#flights.add({
			target: place,
			series: target.series,
			offset,
			indexes: new Set([target.index]),
			timer: setTimeout(this.#settle.bind(this, false), TRAVERSAL_LIMIT),
		})
		this.#observe()
		window.history.go(offset)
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

	#entry(): NavigatorEntry | undefined {
		return parseNavigatorEntry(window.history.state)
	}

	#parse(place: NavigatorPlace | undefined): NavigatorEntry | undefined {
		return place?.id === undefined ? undefined : parseNavigatorEntry(parseJSON(place.id))
	}

	#read(): NavigatorPlace {
		const entry = this.#entry()
		return {
			id: entry === undefined ? undefined : entryToId(entry),
			href: window.location.href,
		}
	}

	#shows(place: NavigatorPlace): boolean {
		const live = this.#read()
		return live.id === place.id && live.href === place.href
	}

	#observe(): void {
		window.addEventListener('popstate', this.#listener)
		window.addEventListener('hashchange', this.#hashListener)
	}

	#ignore(): void {
		window.removeEventListener('popstate', this.#listener)
		window.removeEventListener('hashchange', this.#hashListener)
	}

	// A consumer can write again inside the write, so `place` names the new entry before it begins,
	// and a landing reported meanwhile keeps the `place` it set.
	#write(
		operation: 'push' | 'replace',
		entry: NavigatorEntry,
		href: string,
	): NavigatorPlace | undefined {
		const before = this.#read()
		const last = this.#place
		const next: NavigatorPlace = { id: entryToId(entry), href }
		this.#place = next
		this.#writes.add(next)
		try {
			if (operation === 'push') window.history.pushState(entry, '', href)
			else window.history.replaceState(entry, '', href)
		} finally {
			this.#writes.delete(next)
			this.#length = window.history.length
			if (this.#place === next && this.#shows(before)) this.#place = last
		}
		return this.#shows(before) ? undefined : next
	}

	// Reads the entry shown, never `event.state`: an event can carry the state of an earlier entry.
	#arrive(): void {
		const [flight] = this.#flights
		const entry = this.#entry()
		if (flight !== undefined && entry?.series === flight.series) {
			if (flight.indexes.has(entry.index)) {
				this.#finish(flight.target)
				return
			}
			flight.indexes.add(entry.index + flight.offset)
		}
		this.#report()
	}

	// Covers a fragment write that fires no `popstate`. A consumer can push between a landing and its
	// `hashchange`, whose `newURL` then names an address no longer shown.
	#rehash(event: HashChangeEvent): void {
		if (isNonEmptyString(event.newURL) && event.newURL !== window.location.href) return
		if (this.#flights.size === 0 && window.location.href !== this.#place.href) this.#report()
	}

	#finish(target: NavigatorPlace): void {
		const live = this.#read()
		this.#place = live
		this.#length = window.history.length
		this.#settle(true)
		// A listener of `settle` can stop the driver or push past this place.
		if (!this.#started || this.#place !== live || live.href === target.href) return
		this.#emitter.emit('land', live)
	}

	#report(): void {
		if (!this.#started) return
		const linked = this.#link()
		this.#length = window.history.length
		if (linked !== undefined) {
			const named = this.#write('replace', linked, window.location.href)
			// A listener of that write can call `stop`.
			if (!this.#started) return
			if (named !== undefined) {
				if (this.#place === named) this.#emitter.emit('land', named)
				return
			}
		}
		if (this.#shows(this.#place)) {
			if (this.#flights.size > 0 || this.#stalled !== this.#place) return
			this.#stalled = undefined
			this.#emitter.emit('settle', true)
			return
		}
		const live = this.#read()
		this.#place = live
		this.#emitter.emit('land', live)
	}

	// A traversal keeps `history.length` and one link adds at most one entry, so a larger growth shows
	// a push the driver did not see.
	#link(): NavigatorEntry | undefined {
		if (window.history.state !== null || this.#flights.size > 0 || this.#writes.size > 0) {
			return undefined
		}
		const last = this.#parse(this.#place)
		const growth = window.history.length - this.#length
		if (last === undefined || growth === 0 || growth > 1) return undefined
		return { index: last.index + 1, series: last.series }
	}

	#settle(landed: boolean): void {
		this.#release()
		if (!landed) this.#stalled = this.#place
		this.#emitter.emit('settle', landed)
	}

	#release(): void {
		for (const flight of this.#flights) {
			clearTimeout(flight.timer)
			this.#flights.delete(flight)
		}
		if (!this.#started) this.#ignore()
	}
}
