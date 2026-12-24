import type { NavigatorDriverInterface, NavigatorPlace } from '../../../../src/browser/types.js'
import { afterEach, describe, expect, it } from 'vitest'
import { ContractError } from '@orkestrel/contract'
import { waitForCondition, waitForDelay } from '@orkestrel/test'
import { TRAVERSAL_LIMIT } from '../../../../src/browser/constants.js'
import { NavigationDriver } from '../../../../src/browser/drivers/NavigationDriver.js'
import {
	createAnchor,
	drainDrivers,
	hideNavigation,
	recordDriver,
	refuseHistory,
	settleHistory,
	startNavigationDriver,
	traverseHistory,
	waitForHistory,
} from '../../../setupBrowser.js'

// The test mirror of `src/browser/drivers/NavigationDriver.ts`, over the real Navigation API of
// Chromium. The suite runs in a frame, where no traversal is cancelable.

const drivers: NavigatorDriverInterface[] = []
const origin = window.location.origin

describe('NavigationDriver', () => {
	afterEach(async () => {
		drainDrivers(drivers)
		await waitForDelay(10)
		settleHistory('/')
	})

	it('exposes exactly the members of NavigatorDriverInterface', () => {
		expect(Object.getOwnPropertyNames(NavigationDriver.prototype).toSorted()).toEqual([
			'constructor',
			'destroy',
			'emitter',
			'place',
			'push',
			'restore',
			'start',
			'stop',
		])
		expect(Object.keys(new NavigationDriver())).toEqual([])
	})

	it('refuses construction with a ContractError where window.navigation reads undefined', () => {
		const show = hideNavigation()
		try {
			expect(() => new NavigationDriver()).toThrow(ContractError)
		} finally {
			show()
		}
	})

	describe('start', () => {
		it('is not preceded by a read of the history at construction', () => {
			settleHistory('/a')
			const refusal = refuseHistory()
			try {
				drivers.push(new NavigationDriver())
			} finally {
				refusal.end()
			}
			expect(drivers[0]?.place).toEqual({
				id: window.navigation.currentEntry?.key,
				href: `${origin}/a`,
			})
		})

		it('names the entry shown by its key and writes nothing', () => {
			window.history.replaceState({ kept: true }, '', '/a')
			const driver = new NavigationDriver()
			drivers.push(driver)
			driver.start()
			const key = window.navigation.currentEntry?.key
			expect(key).toEqual(expect.any(String))
			expect(driver.place).toEqual({ id: key, href: `${origin}/a` })
			expect(window.history.state).toEqual({ kept: true })
		})
	})

	describe('push', () => {
		it('returns the key of its entry and reports nothing', () => {
			const driver = startNavigationDriver(drivers)
			const { place } = driver
			const recorder = recordDriver(driver)
			const written = driver.push(new URL('/b', origin))
			expect(written).toEqual({
				id: window.navigation.currentEntry?.key,
				href: `${origin}/b`,
			})
			expect(written?.id).not.toBe(place.id)
			expect(driver.place).toEqual(written)
			expect(window.location.pathname).toBe('/b')
			expect(window.history.state).toBeNull()
			expect(recorder.calls).toEqual([])
		})

		it('gives a second entry at one address a key of its own', () => {
			const driver = startNavigationDriver(drivers)
			const { place } = driver
			const written = driver.push(new URL(place.href))
			expect(written?.href).toBe(place.href)
			expect(written?.id).toEqual(expect.any(String))
			expect(written?.id).not.toBe(place.id)
		})

		it('holds the place being written from before the write, named after the browser commits it', async () => {
			const driver = startNavigationDriver(drivers)
			// The entry after this one has a key the push must not take for its own.
			driver.push(new URL('/b', origin))
			await traverseHistory(-1)
			const inside: NavigatorPlace[] = []
			window.navigation.addEventListener('navigate', () => inside.push(driver.place), {
				once: true,
			})
			window.navigation.addEventListener('currententrychange', () => inside.push(driver.place), {
				once: true,
			})
			const written = driver.push(new URL('/d', origin))
			expect(written?.id).toBe(window.navigation.currentEntry?.key)
			expect(inside).toEqual([{ id: undefined, href: `${origin}/d` }, written])
		})

		it('returns the key of its entry when a consumer writes a fragment inside it', async () => {
			const driver = startNavigationDriver(drivers)
			const recorder = recordDriver(driver)
			const keys: Array<string | undefined> = []
			window.navigation.addEventListener(
				'currententrychange',
				() => {
					keys.push(window.navigation.currentEntry?.key)
					window.location.hash = 'x'
				},
				{ once: true },
			)
			const written = driver.push(new URL('/d', origin))
			const landed = { id: window.navigation.currentEntry?.key, href: `${origin}/d#x` }
			expect(written).toEqual({ id: keys[0], href: `${origin}/d` })
			expect(landed.id).not.toBe(written?.id)
			expect(driver.place).toEqual(landed)
			await waitForDelay()
			expect(recorder.calls).toEqual([['land', landed]])
		})

		it('returns the key of its entry when a consumer pushes inside it', () => {
			const driver = startNavigationDriver(drivers)
			const keys: Array<string | undefined> = []
			window.navigation.addEventListener(
				'currententrychange',
				() => {
					keys.push(window.navigation.currentEntry?.key)
					window.history.pushState(null, '', '/inner')
				},
				{ once: true },
			)
			const written = driver.push(new URL('/d', origin))
			expect(written).toEqual({ id: keys[0], href: `${origin}/d` })
			expect(window.navigation.currentEntry?.key).not.toBe(keys[0])
			expect(window.location.pathname).toBe('/inner')
		})

		it('returns the key of its entry when a consumer replaces the entry inside it', () => {
			const driver = startNavigationDriver(drivers)
			window.navigation.addEventListener(
				'currententrychange',
				() => window.history.replaceState(null, '', '/inner'),
				{ once: true },
			)
			const written = driver.push(new URL('/d', origin))
			expect(written).toEqual({
				id: window.navigation.currentEntry?.key,
				href: `${origin}/d`,
			})
			expect(window.location.pathname).toBe('/inner')
		})

		it('returns the key of its entry after the browser dropped its oldest entries', async () => {
			const driver = startNavigationDriver(drivers)
			const { place } = driver
			const readings = Array.from({ length: 55 }, (_, index) => ({
				written: driver.push(new URL(`/p${index}`, origin))?.id,
				shown: window.navigation.currentEntry?.key,
			}))
			// Chromium keeps 50 entries and drops the others after the push returned.
			await waitForCondition(
				'the browser drops the oldest entries',
				() => window.navigation.entries().length <= 50,
				{ budget: TRAVERSAL_LIMIT },
			)
			const written = driver.push(new URL('/last', origin))
			expect(readings.filter((reading) => reading.written !== reading.shown)).toEqual([])
			expect(written?.id).toEqual(expect.any(String))
			expect(written?.id).toBe(window.navigation.currentEntry?.key)
			expect(driver.restore(place)).toBe(false)
		})

		it('returns undefined and reverts place when a consumer prevents the write', () => {
			const driver = startNavigationDriver(drivers)
			const recorder = recordDriver(driver)
			const { place } = driver
			window.navigation.addEventListener('navigate', (event) => event.preventDefault(), {
				once: true,
			})
			expect(driver.push(new URL('/b', origin))).toBeUndefined()
			expect(driver.place).toEqual(place)
			expect(window.location.pathname).toBe('/a')
			expect(recorder.calls).toEqual([])
		})

		it('throws and reverts place for an address of another origin', () => {
			const driver = startNavigationDriver(drivers)
			const { place } = driver
			expect(() => driver.push(new URL('https://example.com/'))).toThrow('pushState')
			expect(driver.place).toEqual(place)
		})
	})

	describe('landings', () => {
		it('reports a traversal between two entries with one address', async () => {
			const driver = startNavigationDriver(drivers)
			const { place } = driver
			driver.push(new URL('/a', origin))
			const recorder = recordDriver(driver)
			await traverseHistory(-1)
			expect(recorder.calls).toEqual([['land', place]])
			expect(driver.place).toEqual(place)
		})

		it('reports nothing for a landing on place', async () => {
			const driver = startNavigationDriver(drivers)
			const recorder = recordDriver(driver)
			window.history.pushState(null, '', '/e')
			await traverseHistory(-1)
			expect(recorder.calls).toEqual([])
		})

		it('reports location.replace of a fragment one time, under the key of the entry', async () => {
			const driver = startNavigationDriver(drivers)
			const recorder = recordDriver(driver)
			const { id } = driver.place
			const changed = waitForHistory('hashchange')
			window.location.replace('#x')
			await changed
			expect(recorder.calls).toEqual([['land', { id, href: `${origin}/a#x` }]])
		})

		it('reports an address a hashchange alone tells of', () => {
			const driver = startNavigationDriver(drivers)
			const recorder = recordDriver(driver)
			const { id } = driver.place
			window.history.replaceState(null, '', '#x')
			window.dispatchEvent(new HashChangeEvent('hashchange'))
			window.dispatchEvent(new HashChangeEvent('hashchange'))
			expect(recorder.calls).toEqual([['land', { id, href: `${origin}/a#x` }]])
		})

		it('reads a hashchange that carries no newURL or the address shown', () => {
			const driver = startNavigationDriver(drivers)
			const recorder = recordDriver(driver)
			const { id } = driver.place
			window.history.replaceState(null, '', '#x')
			window.dispatchEvent(new Event('hashchange'))
			window.history.replaceState(null, '', '#y')
			window.dispatchEvent(new HashChangeEvent('hashchange', { newURL: `${origin}/a#y` }))
			expect(recorder.calls).toEqual([
				['land', { id, href: `${origin}/a#x` }],
				['land', { id, href: `${origin}/a#y` }],
			])
		})

		it('reports nothing for a hashchange whose newURL a consumer has pushed past', async () => {
			const driver = startNavigationDriver(drivers)
			const landed = driver.push(new URL('/a#b', origin))
			driver.push(new URL('/a#c', origin))
			const recorder = recordDriver(driver)
			driver.emitter.once('land', () => window.history.pushState(null, '', '#e'))
			const changed = waitForHistory('hashchange')
			window.history.back()
			const [event] = await changed
			expect(event).toHaveProperty('newURL', `${origin}/a#b`)
			expect(window.location.hash).toBe('#e')
			expect(recorder.calls).toEqual([['land', landed]])
			expect(driver.place).toEqual(landed)
		})

		it('ignores a hashchange during a restore', async () => {
			const driver = startNavigationDriver(drivers)
			const { place } = driver
			driver.push(new URL('/b', origin))
			const recorder = recordDriver(driver)
			const arrived = waitForHistory('popstate')
			expect(driver.restore(place)).toBe(true)
			window.history.replaceState(null, '', '#x')
			window.dispatchEvent(new HashChangeEvent('hashchange'))
			expect(recorder.calls).toEqual([])
			await arrived
			expect(recorder.calls).toEqual([['settle', true]])
		})

		it('names the entry of a fragment link that keeps the length, so a restore can leave it', async () => {
			const driver = startNavigationDriver(drivers)
			const { place } = driver
			driver.push(new URL('/b', origin))
			await traverseHistory(-1)
			const recorder = recordDriver(driver)
			const { length } = window.history
			const anchor = createAnchor('#x')
			const clicked = waitForHistory('popstate')
			anchor.click()
			await clicked
			anchor.remove()
			expect(window.history.length).toBe(length)
			const linked = { id: window.navigation.currentEntry?.key, href: `${origin}/a#x` }
			expect(linked.id).not.toBe(place.id)
			const arrived = waitForHistory('popstate')
			expect(driver.restore(place)).toBe(true)
			await arrived
			await waitForDelay()
			expect(recorder.calls).toEqual([
				['land', linked],
				['settle', true],
			])
			expect(window.location.href).toBe(place.href)
		})
	})

	describe('restore', () => {
		it('ends in one settle and reports no land for its own landing', async () => {
			const driver = startNavigationDriver(drivers)
			const { place } = driver
			driver.push(new URL('/b', origin))
			const recorder = recordDriver(driver)
			const arrived = waitForHistory('popstate')
			expect(driver.restore(place)).toBe(true)
			expect(driver.restore(place)).toBe(false)
			await arrived
			await waitForDelay()
			expect(recorder.calls).toEqual([['settle', true]])
			expect(driver.place).toEqual(place)
		})

		it.for([null, { foreign: true }])(
			'leaves a reported entry another writer pushed with the state %o',
			async (state) => {
				const driver = startNavigationDriver(drivers)
				const { place } = driver
				window.history.pushState(state, '', '/e')
				window.dispatchEvent(new PopStateEvent('popstate'))
				const recorder = recordDriver(driver)
				const arrived = waitForHistory('popstate')
				expect(driver.restore(place)).toBe(true)
				await arrived
				expect(recorder.calls).toEqual([['settle', true]])
				expect(window.location.href).toBe(place.href)
				expect(driver.place).toEqual(place)
			},
		)

		it.for([null, { foreign: true }])(
			'refuses to leave an unreported entry with the state %o, and settles with true one time on the return to place',
			async (state) => {
				const driver = startNavigationDriver(drivers)
				const { place } = driver
				const refused = driver.push(new URL('/b', origin))
				window.history.pushState(state, '', '/e')
				const recorder = recordDriver(driver)
				expect(driver.restore(place)).toBe(false)
				await waitForDelay()
				expect(window.location.pathname).toBe('/e')
				expect(recorder.calls).toEqual([])
				await traverseHistory(-1)
				window.dispatchEvent(new PopStateEvent('popstate'))
				expect(recorder.calls).toEqual([['settle', true]])
				expect(driver.place).toEqual(refused)
				const arrived = waitForHistory('popstate')
				expect(driver.restore(place)).toBe(true)
				await arrived
				await waitForDelay()
				expect(recorder.calls).toEqual([
					['settle', true],
					['settle', true],
				])
				expect(driver.place).toEqual(place)
			},
		)

		it('leaves the entry place names when a consumer replaced its address', async () => {
			const driver = startNavigationDriver(drivers)
			const { place } = driver
			driver.push(new URL('/b', origin))
			window.history.replaceState(null, '', '/e')
			const recorder = recordDriver(driver)
			const arrived = waitForHistory('popstate')
			expect(driver.restore(place)).toBe(true)
			await arrived
			expect(recorder.calls).toEqual([['settle', true]])
			expect(window.location.href).toBe(place.href)
		})

		it('returns false for a place it cannot reach', () => {
			const driver = startNavigationDriver(drivers)
			const recorder = recordDriver(driver)
			const places: readonly NavigatorPlace[] = [
				driver.place,
				{ id: undefined, href: `${origin}/a` },
				{ id: 'not a key', href: `${origin}/a` },
			]
			expect(places.map((place) => driver.restore(place))).toEqual([false, false, false])
			expect(recorder.calls).toEqual([])
		})

		it('returns false for a place whose entry a push dropped', async () => {
			const driver = startNavigationDriver(drivers)
			const dropped = driver.push(new URL('/b', origin))
			await traverseHistory(-1)
			driver.push(new URL('/c', origin))
			const recorder = recordDriver(driver)
			expect(dropped?.id).toEqual(expect.any(String))
			expect(driver.restore({ id: dropped?.id, href: `${origin}/b` })).toBe(false)
			await waitForDelay()
			expect(recorder.calls).toEqual([])
		})

		it('ends with false before TRAVERSAL_LIMIT when the browser rejects the traversal', async () => {
			const driver = startNavigationDriver(drivers)
			const forward = driver.push(new URL('/b', origin))
			await traverseHistory(-1)
			const { place } = driver
			const recorder = recordDriver(driver)
			const begun = performance.now()
			expect(driver.restore({ id: forward?.id, href: `${origin}/b` })).toBe(true)
			// This push drops the entry the traversal is on its way to.
			window.history.pushState(null, '', '/e')
			await waitForCondition('the restore ends', () => recorder.count > 0, {
				budget: TRAVERSAL_LIMIT,
			})
			expect(performance.now() - begun).toBeLessThan(TRAVERSAL_LIMIT / 2)
			expect(recorder.calls).toEqual([['settle', false]])
			expect(driver.place).toEqual(place)
			expect(driver.restore(place)).toBe(false)
			await traverseHistory(-1)
			window.dispatchEvent(new PopStateEvent('popstate'))
			expect(recorder.calls).toEqual([
				['settle', false],
				['settle', true],
			])
			expect(window.location.href).toBe(place.href)
		})

		it('settles with true on the return to place after a restore the browser rejected', async () => {
			const driver = startNavigationDriver(drivers)
			const forward = driver.push(new URL('/b', origin))
			await traverseHistory(-1)
			const recorder = recordDriver(driver)
			expect(driver.restore({ id: forward?.id, href: `${origin}/b` })).toBe(true)
			window.history.pushState(null, '', '/e')
			await waitForCondition('the restore ends', () => recorder.count > 0, {
				budget: TRAVERSAL_LIMIT,
			})
			await traverseHistory(-1)
			expect(recorder.calls).toEqual([
				['settle', false],
				['settle', true],
			])
		})

		it('reports settle, then land, when the address of the target was replaced', async () => {
			const driver = startNavigationDriver(drivers)
			const { place } = driver
			window.history.replaceState(null, '', '/e')
			driver.push(new URL('/b', origin))
			const recorder = recordDriver(driver)
			const arrived = waitForHistory('popstate')
			expect(driver.restore(place)).toBe(true)
			await arrived
			const landed = { id: place.id, href: `${origin}/e` }
			expect(recorder.calls).toEqual([
				['settle', true],
				['land', landed],
			])
			expect(driver.place).toEqual(landed)
		})

		it('reports no land for a replaced address a settle listener pushed past', async () => {
			const driver = startNavigationDriver(drivers)
			const { place } = driver
			window.history.replaceState(null, '', '/e')
			driver.push(new URL('/b', origin))
			const recorder = recordDriver(driver)
			driver.emitter.once('settle', () => driver.push(new URL('/d', origin)))
			const arrived = waitForHistory('popstate')
			expect(driver.restore(place)).toBe(true)
			await arrived
			expect(recorder.calls).toEqual([['settle', true]])
			expect(driver.place.href).toBe(`${origin}/d`)
		})

		it('reports settle, then land, for a fragment a consumer writes inside its landing', async () => {
			const driver = startNavigationDriver(drivers)
			const { place } = driver
			driver.push(new URL('/b', origin))
			const recorder = recordDriver(driver)
			window.navigation.addEventListener(
				'currententrychange',
				() => {
					window.location.hash = 'y'
				},
				{ once: true },
			)
			const changed = waitForHistory('hashchange')
			expect(driver.restore(place)).toBe(true)
			await changed
			await waitForDelay()
			const landed = { id: window.navigation.currentEntry?.key, href: `${origin}/a#y` }
			expect(landed.id).not.toBe(place.id)
			expect(recorder.calls).toEqual([
				['settle', true],
				['land', landed],
			])
			expect(driver.place).toEqual(landed)
		})

		it('reports no land for its own push inside its landing', async () => {
			const driver = startNavigationDriver(drivers)
			const { place } = driver
			driver.push(new URL('/b', origin))
			const recorder = recordDriver(driver)
			const pushed: Array<NavigatorPlace | undefined> = []
			window.navigation.addEventListener(
				'currententrychange',
				() => pushed.push(driver.push(new URL('/d', origin))),
				{ once: true },
			)
			const arrived = waitForHistory('popstate')
			expect(driver.restore(place)).toBe(true)
			await arrived
			await waitForDelay()
			expect(recorder.calls).toEqual([['settle', true]])
			expect(pushed).toEqual([driver.place])
			expect(driver.place.href).toBe(`${origin}/d`)
		})

		// In a frame the browser rejects `committed` here and lands the traversal all the same.
		it('ends with false, then reports the landing, when a consumer pushes before the commit', async () => {
			const driver = startNavigationDriver(drivers)
			const { place } = driver
			driver.push(new URL('/b', origin))
			const recorder = recordDriver(driver)
			window.navigation.addEventListener(
				'navigate',
				() => window.history.pushState(null, '', '/inner'),
				{ once: true },
			)
			const arrived = waitForHistory('popstate')
			expect(driver.restore(place)).toBe(true)
			await arrived
			await waitForDelay()
			expect(recorder.calls).toEqual([
				['settle', false],
				['land', place],
			])
			expect(driver.place).toEqual(place)
			expect(window.location.href).toBe(place.href)
		})

		it('reports the landing of a person who presses Back before it, then its settle', async () => {
			const driver = startNavigationDriver(drivers)
			const a = driver.place
			const b = driver.push(new URL('/b', origin))
			driver.push(new URL('/c', origin))
			const recorder = recordDriver(driver)
			window.history.back()
			expect(driver.restore(a)).toBe(true)
			await waitForCondition(
				'the restore ends',
				() => recorder.calls.some(([event]) => event === 'settle'),
				{ budget: TRAVERSAL_LIMIT },
			)
			await waitForDelay()
			expect(recorder.calls).toEqual([
				['land', b],
				['settle', true],
			])
			expect(driver.place).toEqual(a)
		})
	})

	describe('stop and destroy', () => {
		it('reads the live place while stopped', () => {
			const driver = startNavigationDriver(drivers)
			const { place } = driver
			window.history.pushState(null, '', '/e')
			expect(driver.place).toEqual(place)
			driver.stop()
			expect(driver.place).toEqual({
				id: window.navigation.currentEntry?.key,
				href: `${origin}/e`,
			})
		})

		it('reports nothing after stop, and the landings after a second start', async () => {
			const driver = startNavigationDriver(drivers)
			const { place } = driver
			const pushed = driver.push(new URL('/b', origin))
			const recorder = recordDriver(driver)
			driver.stop()
			await traverseHistory(-1)
			expect(recorder.calls).toEqual([])
			driver.start()
			expect(driver.place).toEqual(place)
			await traverseHistory(1)
			expect(recorder.calls).toEqual([['land', pushed]])
		})

		it('reports no return to a refused place after stop, nor after a second start', async () => {
			const driver = startNavigationDriver(drivers)
			const { place } = driver
			const refused = driver.push(new URL('/b', origin))
			window.history.pushState(null, '', '/e')
			const recorder = recordDriver(driver)
			expect(driver.restore(place)).toBe(false)
			driver.stop()
			await traverseHistory(-1)
			driver.start()
			window.dispatchEvent(new PopStateEvent('popstate'))
			expect(recorder.calls).toEqual([])
			expect(driver.place).toEqual(refused)
		})

		it('reports the settle of a restore after stop and no land', async () => {
			const driver = startNavigationDriver(drivers)
			const { place } = driver
			window.history.replaceState(null, '', '/e')
			driver.push(new URL('/b', origin))
			const recorder = recordDriver(driver)
			const arrived = waitForHistory('popstate')
			expect(driver.restore(place)).toBe(true)
			driver.stop()
			await arrived
			await traverseHistory(1)
			expect(recorder.calls).toEqual([['settle', true]])
		})

		it('reports nothing after destroy, also for a restore in flight', async () => {
			const driver = startNavigationDriver(drivers)
			const { place } = driver
			driver.push(new URL('/b', origin))
			const recorder = recordDriver(driver)
			const arrived = waitForHistory('popstate')
			expect(driver.restore(place)).toBe(true)
			driver.destroy()
			await arrived
			expect(recorder.calls).toEqual([])
			expect(driver.emitter.destroyed).toBe(true)
		})

		it('writes and restores nothing after destroy', () => {
			const driver = startNavigationDriver(drivers)
			const { place } = driver
			driver.push(new URL('/b', origin))
			driver.destroy()
			driver.start()
			expect(driver.push(new URL('/c', origin))).toBeUndefined()
			expect(driver.restore(place)).toBe(false)
			expect(window.location.pathname).toBe('/b')
			window.history.replaceState(null, '', '/e')
			expect(driver.place.href).toBe(`${origin}/e`)
		})
	})
})
