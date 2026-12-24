import { describe, expect, it } from 'vitest'
import {
	createHistoryDriver,
	createNavigationDriver,
	createNavigator,
	HistoryDriver,
	NavigationDriver,
	Navigator,
} from '../../../src/browser/index.js'

// The test mirror of `src/browser/factories.ts` — `createHistoryDriver` and
// `createNavigationDriver` return a stopped driver of their class, and `createNavigator` returns a
// working `Navigator` instance.

describe('createHistoryDriver', () => {
	it('returns a HistoryDriver that writes nothing before start()', () => {
		const state: unknown = window.history.state
		const driver = createHistoryDriver()
		try {
			expect(driver).toBeInstanceOf(HistoryDriver)
			expect(driver.place.href).toBe(window.location.href)
			expect(window.history.state).toEqual(state)
		} finally {
			driver.destroy()
		}
	})
})

describe('createNavigationDriver', () => {
	it('returns a NavigationDriver that observes nothing before start()', () => {
		const driver = createNavigationDriver()
		try {
			expect(driver).toBeInstanceOf(NavigationDriver)
			window.history.replaceState(null, '', '/created')
			expect(driver.place).toEqual({
				id: window.navigation.currentEntry?.key,
				href: window.location.href,
			})
		} finally {
			driver.destroy()
		}
	})
})

describe('createNavigator', () => {
	it('returns a Navigator instance', () => {
		const navigator = createNavigator({ routes: [{ path: '/tokens', meta: undefined }] })
		try {
			expect(navigator).toBeInstanceOf(Navigator)
		} finally {
			navigator.destroy()
		}
	})

	it('is usable immediately — its router answers before start()', () => {
		const navigator = createNavigator({ routes: [{ path: '/users/:id', meta: { page: 'user' } }] })
		try {
			expect(navigator.router.match('/users/7')).toEqual({
				path: '/users/:id',
				params: { id: '7' },
				meta: { page: 'user' },
			})
		} finally {
			navigator.destroy()
		}
	})
})
