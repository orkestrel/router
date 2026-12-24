import type { NavigatorDriverInterface, NavigatorPlace } from '../../../../src/browser/types.js'
import type { NavigationRefusal } from '../../../setupBrowser.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
	parseMatrix,
	renderMatrixFindings,
	scanMatrixCases,
	scanMatrixIdle,
	waitForCondition,
	waitForDelay,
} from '@orkestrel/test'
import { TRAVERSAL_LIMIT } from '../../../../src/browser/constants.js'
import { HistoryDriver } from '../../../../src/browser/drivers/HistoryDriver.js'
import { entryToId } from '../../../../src/browser/helpers.js'
import {
	buildLandingCases,
	buildLostPlace,
	createAnchor,
	drainDrivers,
	readEntry,
	recordDriver,
	refuseHistory,
	refuseNavigation,
	reserveHistory,
	settleHistory,
	startHistoryDriver,
	traverseHistory,
	waitForHistory,
} from '../../../setupBrowser.js'
import landingMatrixSource from '../../../fixtures/matrices/landing.md?raw'

// The test mirror of `src/browser/drivers/HistoryDriver.ts`, over the real history of Chromium.
// `window.navigation` throws on each read for the length of a case.

const drivers: NavigatorDriverInterface[] = []
const origin = window.location.origin

describe('HistoryDriver', () => {
	const refusals: NavigationRefusal[] = []

	beforeEach(() => {
		refusals.push(refuseNavigation())
	})

	afterEach(async () => {
		drainDrivers(drivers)
		while (refusals.length > 0) refusals.pop()?.end()
		await waitForDelay()
		settleHistory('/')
	})

	it('exposes exactly the members of NavigatorDriverInterface', () => {
		expect(Object.getOwnPropertyNames(HistoryDriver.prototype).toSorted()).toEqual([
			'constructor',
			'destroy',
			'emitter',
			'place',
			'push',
			'restore',
			'start',
			'stop',
		])
		expect(Object.keys(new HistoryDriver())).toEqual([])
	})

	it('matches landing.md on a real traversal for every combination of its axes', async () => {
		const matrix = parseMatrix('landing', landingMatrixSource)
		const cases = await buildLandingCases()
		const subjects = cases.map((entry) => entry.subject)
		expect(cases).toHaveLength(64)
		expect(renderMatrixFindings(scanMatrixCases(matrix, cases, 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixIdle(matrix, subjects, 'today'))).toBe('')
	})

	describe('start', () => {
		it('is not preceded by a read of the history at construction', () => {
			settleHistory('/a')
			const refusal = refuseHistory()
			try {
				drivers.push(new HistoryDriver())
			} finally {
				refusal.end()
			}
			expect(drivers[0]?.place).toEqual({ id: undefined, href: `${origin}/a` })
		})

		it('names an unnamed entry with index 0 of a new series', () => {
			const first = startHistoryDriver(drivers)
			const entry = readEntry()
			expect(entry.index).toBe(0)
			expect(first.place).toEqual({ id: entryToId(entry), href: `${origin}/a` })
			startHistoryDriver(drivers)
			expect(readEntry().series).not.toBe(entry.series)
		})

		it('keeps the name of a named entry', () => {
			window.history.replaceState({ index: 4, series: 'kept' }, '', '/a')
			const driver = new HistoryDriver()
			drivers.push(driver)
			driver.start()
			expect(driver.place.id).toBe(entryToId({ index: 4, series: 'kept' }))
		})

		it('binds nothing when a listener of its write destroys the driver', async () => {
			settleHistory('/a')
			const driver = new HistoryDriver()
			drivers.push(driver)
			refusals[0]?.native.addEventListener('currententrychange', () => driver.destroy(), {
				once: true,
			})
			driver.start()
			window.history.pushState(null, '', '/b')
			await traverseHistory(-1)
			expect(driver.place.href).toBe(window.location.href)
		})
	})

	describe('push', () => {
		it('writes the next index of the series and reports nothing', () => {
			const driver = startHistoryDriver(drivers)
			const recorder = recordDriver(driver)
			const { index, series } = readEntry()
			const written = driver.push(new URL('/b', origin))
			expect(written).toEqual({
				id: entryToId({ index: index + 1, series }),
				href: `${origin}/b`,
			})
			expect(readEntry()).toEqual({ index: index + 1, series })
			expect(window.location.pathname).toBe('/b')
			expect(driver.place).toEqual(written)
			expect(recorder.calls).toEqual([])
		})

		it('writes index 0 of a new series from an unnamed entry', () => {
			const driver = startHistoryDriver(drivers)
			const { series } = readEntry()
			window.history.pushState(null, '', '/e')
			driver.push(new URL('/b', origin))
			expect(readEntry().index).toBe(0)
			expect(readEntry().series).not.toBe(series)
		})

		it('reports a fragment write a consumer makes inside it, after place names the push', async () => {
			const driver = startHistoryDriver(drivers)
			const recorder = recordDriver(driver)
			const inside: NavigatorPlace[] = []
			refusals[0]?.native.addEventListener(
				'currententrychange',
				() => {
					inside.push(driver.place)
					window.location.hash = 'x'
				},
				{ once: true },
			)
			const written = driver.push(new URL('/d', origin))
			const landed = { id: undefined, href: `${origin}/d#x` }
			expect(written?.href).toBe(`${origin}/d`)
			expect(inside).toEqual([written])
			expect(driver.place).toEqual(landed)
			await waitForDelay()
			expect(recorder.calls).toEqual([['land', landed]])
		})

		it('returns the place written when a consumer replaces the entry inside it', () => {
			const driver = startHistoryDriver(drivers)
			const { index, series } = readEntry()
			refusals[0]?.native.addEventListener(
				'currententrychange',
				() => window.history.replaceState(null, '', '/inner'),
				{ once: true },
			)
			const written = driver.push(new URL('/d', origin))
			expect(written).toEqual({
				id: entryToId({ index: index + 1, series }),
				href: `${origin}/d`,
			})
			expect(window.location.pathname).toBe('/inner')
			expect(window.history.state).toBeNull()
		})

		it('returns undefined and reverts place when a consumer prevents the write', () => {
			const driver = startHistoryDriver(drivers)
			const recorder = recordDriver(driver)
			const { place } = driver
			refusals[0]?.native.addEventListener('navigate', (event) => event.preventDefault(), {
				once: true,
			})
			expect(driver.push(new URL('/b', origin))).toBeUndefined()
			expect(driver.place).toEqual(place)
			expect(window.location.pathname).toBe('/a')
			expect(recorder.calls).toEqual([])
		})

		it('throws and reverts place for an address of another origin', () => {
			const driver = startHistoryDriver(drivers)
			const { place } = driver
			expect(() => driver.push(new URL('https://example.com/'))).toThrow('pushState')
			expect(driver.place).toEqual(place)
		})
	})

	describe('landings', () => {
		it('reports a traversal between two entries with one address', async () => {
			const driver = startHistoryDriver(drivers)
			const { place } = driver
			driver.push(new URL('/a', origin))
			const recorder = recordDriver(driver)
			await traverseHistory(-1)
			expect(recorder.calls).toEqual([['land', place]])
			expect(driver.place).toEqual(place)
		})

		it('reports nothing for a landing on place', async () => {
			const driver = startHistoryDriver(drivers)
			const recorder = recordDriver(driver)
			window.history.pushState(null, '', '/e')
			await traverseHistory(-1)
			expect(recorder.calls).toEqual([])
		})

		it('reports location.replace of a fragment one time, as an unnamed place', async () => {
			const driver = startHistoryDriver(drivers)
			const recorder = recordDriver(driver)
			const changed = waitForHistory('hashchange')
			window.location.replace('#x')
			await changed
			expect(recorder.calls).toEqual([['land', { id: undefined, href: `${origin}/a#x` }]])
		})

		it('reports an address a hashchange alone tells of', () => {
			const driver = startHistoryDriver(drivers)
			const recorder = recordDriver(driver)
			const { id } = driver.place
			window.history.replaceState(window.history.state, '', '#x')
			window.dispatchEvent(new HashChangeEvent('hashchange'))
			window.dispatchEvent(new HashChangeEvent('hashchange'))
			expect(recorder.calls).toEqual([['land', { id, href: `${origin}/a#x` }]])
		})

		it('reads a hashchange that carries no newURL or the address shown', () => {
			const driver = startHistoryDriver(drivers)
			const recorder = recordDriver(driver)
			const { id } = driver.place
			window.history.replaceState(window.history.state, '', '#x')
			window.dispatchEvent(new Event('hashchange'))
			window.history.replaceState(window.history.state, '', '#y')
			window.dispatchEvent(new HashChangeEvent('hashchange', { newURL: `${origin}/a#y` }))
			expect(recorder.calls).toEqual([
				['land', { id, href: `${origin}/a#x` }],
				['land', { id, href: `${origin}/a#y` }],
			])
		})

		it('reports nothing for a hashchange whose newURL a consumer has pushed past', async () => {
			const driver = startHistoryDriver(drivers)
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

		it('ignores a hashchange during a restore', () => {
			const driver = startHistoryDriver(drivers)
			const recorder = recordDriver(driver)
			expect(driver.restore(buildLostPlace('/lost'))).toBe(true)
			window.history.replaceState(window.history.state, '', '#x')
			window.dispatchEvent(new HashChangeEvent('hashchange'))
			expect(recorder.calls).toEqual([])
		})

		it('names the entry of a fragment link that changed the length, so a restore can leave it', async () => {
			const driver = startHistoryDriver(drivers)
			const { index, series } = readEntry()
			const { place } = driver
			driver.push(new URL('/b', origin))
			driver.push(new URL('/c', origin))
			await traverseHistory(-2)
			const recorder = recordDriver(driver)
			const anchor = createAnchor('#x')
			const clicked = waitForHistory('popstate')
			anchor.click()
			await clicked
			anchor.remove()
			const linked = {
				id: entryToId({ index: index + 1, series }),
				href: `${origin}/a#x`,
			}
			expect(readEntry()).toEqual({ index: index + 1, series })
			expect(driver.place).toEqual(linked)
			const arrived = waitForHistory('popstate')
			expect(driver.restore(place)).toBe(true)
			await arrived
			expect(recorder.calls).toEqual([
				['land', linked],
				['settle', true],
			])
			expect(window.location.href).toBe(place.href)
		})

		it('names the entry of a fragment link that dropped more than one entry', async () => {
			const driver = startHistoryDriver(drivers)
			const { index, series } = readEntry()
			const { place } = driver
			for (const path of ['/b', '/c', '/d', '/e', '/f']) driver.push(new URL(path, origin))
			const length = window.history.length
			await traverseHistory(-5)
			const recorder = recordDriver(driver)
			const anchor = createAnchor('#x')
			const clicked = waitForHistory('popstate')
			anchor.click()
			await clicked
			anchor.remove()
			expect(length - window.history.length).toBeGreaterThan(1)
			const linked = {
				id: entryToId({ index: index + 1, series }),
				href: `${origin}/a#x`,
			}
			expect(driver.place).toEqual(linked)
			const arrived = waitForHistory('popstate')
			expect(driver.restore(place)).toBe(true)
			await arrived
			expect(recorder.calls).toEqual([
				['land', linked],
				['settle', true],
			])
			expect(window.location.href).toBe(place.href)
		})

		it('leaves the entry of a fragment link unnamed when the length stays equal', async () => {
			const driver = startHistoryDriver(drivers)
			const { place } = driver
			driver.push(new URL('/b', origin))
			await traverseHistory(-1)
			const recorder = recordDriver(driver)
			const anchor = createAnchor('#x')
			const clicked = waitForHistory('popstate')
			anchor.click()
			await clicked
			anchor.remove()
			expect(recorder.calls).toEqual([['land', { id: undefined, href: `${origin}/a#x` }]])
			expect(window.history.state).toBeNull()
			expect(driver.restore(place)).toBe(false)
		})

		it('leaves the entry a Back reaches after three pushes no event reported unnamed', async () => {
			// Each push adds to the length only below the browser's cap.
			await reserveHistory(4)
			const driver = startHistoryDriver(drivers)
			// This push drops the entries `reserveHistory` left ahead.
			driver.push(new URL('/b', origin))
			const recorder = recordDriver(driver)
			const { length } = window.history
			for (const path of ['/c', '/d', '/e']) window.history.pushState(null, '', path)
			expect(window.history.length).toBe(length + 3)
			await traverseHistory(-1)
			const landed = { id: undefined, href: `${origin}/d` }
			expect(driver.place).toEqual(landed)
			expect(window.history.state).toBeNull()
			expect(recorder.calls).toEqual([['land', landed]])
		})

		it('reports no land when a listener of the naming write stops the driver', async () => {
			const driver = startHistoryDriver(drivers)
			const { index, series } = readEntry()
			driver.push(new URL('/b', origin))
			driver.push(new URL('/c', origin))
			await traverseHistory(-2)
			const recorder = recordDriver(driver)
			const watching = new AbortController()
			// The link's own push also changes the current entry, so only the naming write stops.
			refusals[0]?.native.addEventListener(
				'currententrychange',
				(event) => {
					if (event.navigationType !== 'replace') return
					watching.abort()
					driver.stop()
				},
				{ signal: watching.signal },
			)
			const anchor = createAnchor('#x')
			const clicked = waitForHistory('popstate')
			anchor.click()
			await clicked
			anchor.remove()
			await waitForDelay()
			expect(watching.signal.aborted).toBe(true)
			expect(readEntry()).toEqual({ index: index + 1, series })
			expect(recorder.calls).toEqual([])
		})
	})

	describe('restore', () => {
		it('ends in one settle and reports no land for its own landing', async () => {
			const driver = startHistoryDriver(drivers)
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

		it('returns false for a place it cannot reach', () => {
			const driver = startHistoryDriver(drivers)
			const { index } = readEntry()
			const places: readonly NavigatorPlace[] = [
				driver.place,
				{ id: undefined, href: `${origin}/a` },
				{ id: entryToId({ index: index + 1, series: 'other' }), href: `${origin}/a` },
				{ id: 'not an entry', href: `${origin}/a` },
			]
			expect(places.map((place) => driver.restore(place))).toEqual([false, false, false, false])
		})

		it.for([
			{ entry: 'an unnamed entry', step: 0 },
			{ entry: 'an entry named past place', step: 5 },
		])(
			'refuses to leave $entry a consumer pushed, and settles with true one time on the return to place',
			async ({ step }) => {
				const driver = startHistoryDriver(drivers)
				const { place } = driver
				const refused = driver.push(new URL('/b', origin))
				const { index, series } = readEntry()
				window.history.pushState(step === 0 ? null : { index: index + step, series }, '', '/e')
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
				expect(recorder.calls).toEqual([
					['settle', true],
					['settle', true],
				])
				expect(driver.place).toEqual(place)
			},
		)

		it('settles with true on the return to place after a restore the browser dropped', async () => {
			const driver = startHistoryDriver(drivers)
			driver.push(new URL('/b', origin))
			const recorder = recordDriver(driver)
			expect(driver.restore(buildLostPlace(`${origin}/lost`))).toBe(true)
			window.history.pushState(null, '', '/e')
			await waitForCondition('the restore ends', () => recorder.count > 0, {
				budget: TRAVERSAL_LIMIT * 3,
			})
			await traverseHistory(-1)
			window.dispatchEvent(new PopStateEvent('popstate'))
			expect(recorder.calls).toEqual([
				['settle', false],
				['settle', true],
			])
		})

		it('leaves the entry place names when a consumer replaced its address', async () => {
			const driver = startHistoryDriver(drivers)
			const { place } = driver
			driver.push(new URL('/b', origin))
			window.history.replaceState(window.history.state, '', '/e')
			const recorder = recordDriver(driver)
			const arrived = waitForHistory('popstate')
			expect(driver.restore(place)).toBe(true)
			await arrived
			expect(recorder.calls).toEqual([['settle', true]])
			expect(window.location.href).toBe(place.href)
		})

		it('reports settle, then land, when the address of the target was replaced', async () => {
			const driver = startHistoryDriver(drivers)
			const { place } = driver
			window.history.replaceState(window.history.state, '', '/e')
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
			const driver = startHistoryDriver(drivers)
			const { place } = driver
			window.history.replaceState(window.history.state, '', '/e')
			driver.push(new URL('/b', origin))
			const recorder = recordDriver(driver)
			driver.emitter.once('settle', () => driver.push(new URL('/d', origin)))
			const arrived = waitForHistory('popstate')
			expect(driver.restore(place)).toBe(true)
			await arrived
			expect(recorder.calls).toEqual([['settle', true]])
			expect(driver.place.href).toBe(`${origin}/d`)
		})

		it('ends one time when a person presses Back twice and the go lands from either entry', async () => {
			const driver = startHistoryDriver(drivers)
			const a = driver.place
			const b = driver.push(new URL('/b', origin))
			const c = driver.push(new URL('/c', origin))
			const recorder = recordDriver(driver)
			const begun: boolean[] = []
			driver.emitter.once('land', () => {
				begun.push(driver.restore({ id: c?.id, href: `${origin}/c` }))
			})
			window.history.back()
			window.history.back()
			await waitForCondition(
				'the restore ends',
				() => recorder.calls.some(([event]) => event === 'settle'),
				{ budget: TRAVERSAL_LIMIT * 2 },
			)
			await waitForDelay(50)
			const settled = recorder.calls.findIndex(([event]) => event === 'settle')
			expect(begun).toEqual([true])
			expect(recorder.calls.slice(0, settled)).toEqual([
				['land', b],
				['land', a],
			])
			expect(recorder.calls.filter(([event]) => event === 'settle')).toEqual([['settle', true]])
			expect([b, c]).toContainEqual(driver.place)
			expect(driver.place.href).toBe(window.location.href)
		})

		it('ends on the entry its go reaches from one a person landed on meanwhile', async () => {
			const driver = startHistoryDriver(drivers)
			const { index, series } = readEntry()
			const lost = buildLostPlace(`${origin}/lost`)
			driver.push(new URL('/b', origin))
			window.history.pushState({ index: index + 5 + 899, series }, '', '/reached')
			window.history.pushState({ index: index + 5, series }, '', '/person')
			window.history.pushState({ index: index + 1, series }, '', '/shown')
			const recorder = recordDriver(driver)
			expect(driver.restore(lost)).toBe(true)
			await traverseHistory(-1)
			await traverseHistory(-1)
			expect(recorder.calls.map(([event]) => event)).toEqual(['land', 'settle', 'land'])
			expect(recorder.calls[1]).toEqual(['settle', true])
			expect(driver.place.href).toBe(`${origin}/reached`)
		})

		it('ends with false at TRAVERSAL_LIMIT when the browser drops the go', async () => {
			const driver = startHistoryDriver(drivers)
			const { place } = driver
			driver.push(new URL('/b', origin))
			const recorder = recordDriver(driver)
			const begun = performance.now()
			expect(driver.restore(buildLostPlace(`${origin}/lost`))).toBe(true)
			await waitForCondition('the restore ends', () => recorder.count > 0, {
				budget: TRAVERSAL_LIMIT * 3,
			})
			expect(performance.now() - begun).toBeGreaterThanOrEqual(TRAVERSAL_LIMIT - 5)
			await traverseHistory(-1)
			expect(recorder.calls).toEqual([
				['settle', false],
				['land', place],
			])
		})
	})

	describe('stop and destroy', () => {
		it('reads the live place while stopped', () => {
			const driver = startHistoryDriver(drivers)
			const { place } = driver
			window.history.pushState(null, '', '/e')
			expect(driver.place).toEqual(place)
			driver.stop()
			expect(driver.place).toEqual({ id: undefined, href: `${origin}/e` })
		})

		it('reports nothing after stop, and the landings after a second start', async () => {
			const driver = startHistoryDriver(drivers)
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
			const driver = startHistoryDriver(drivers)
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
			const driver = startHistoryDriver(drivers)
			const { place } = driver
			window.history.replaceState(window.history.state, '', '/e')
			driver.push(new URL('/b', origin))
			const recorder = recordDriver(driver)
			const arrived = waitForHistory('popstate')
			expect(driver.restore(place)).toBe(true)
			driver.stop()
			await arrived
			await traverseHistory(1)
			expect(recorder.calls).toEqual([['settle', true]])
		})

		it('reports no land for a person who presses Back during a restore it was stopped in', async () => {
			const driver = startHistoryDriver(drivers)
			driver.push(new URL('/b', origin))
			const recorder = recordDriver(driver)
			expect(driver.restore(buildLostPlace(`${origin}/lost`))).toBe(true)
			driver.stop()
			await traverseHistory(-1)
			expect(recorder.calls).toEqual([])
		})

		it('reports nothing after destroy, also for a restore in flight', async () => {
			const driver = startHistoryDriver(drivers)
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
			const driver = startHistoryDriver(drivers)
			const { place } = driver
			driver.push(new URL('/b', origin))
			driver.destroy()
			window.history.replaceState(null, '', '/e')
			driver.start()
			expect(window.history.state).toBeNull()
			expect(driver.push(new URL('/c', origin))).toBeUndefined()
			expect(driver.restore(place)).toBe(false)
			expect(window.location.pathname).toBe('/e')
		})
	})
})
