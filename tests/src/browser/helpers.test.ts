import { describe, expect, it } from 'vitest'
import { parseJSON } from '@orkestrel/contract'
import {
	computeNavigationKey,
	entryToId,
	extractHashPath,
	findAnchor,
	resolveLocationPath,
	supportsNavigation,
} from '../../../src/browser/helpers.js'
import { parseNavigatorEntry } from '../../../src/browser/parsers.js'
import { hideNavigation, safeClick } from '../../setupBrowser.js'

// The test mirror of `src/browser/helpers.ts` — the pure browser-navigation primitives:
// hash → pathname extraction, current-location resolution across both navigation
// modes, and the click-event → anchor lookup that backs link interception.

describe('entryToId', () => {
	it('gives two entries one id only when the index and the series are equal', () => {
		const ids = [
			entryToId({ index: 1, series: 'a' }),
			entryToId({ index: 11, series: 'a' }),
			entryToId({ index: 1, series: '1a' }),
			entryToId({ index: 1, series: 'b' }),
		]
		expect(new Set(ids).size).toBe(4)
		expect(entryToId({ series: 'a', index: 1 })).toBe(ids[0])
	})

	it('writes an id parseNavigatorEntry reads back', () => {
		const entry = { index: 3, series: 'a "quoted" series' }
		expect(parseNavigatorEntry(parseJSON(entryToId(entry)))).toEqual(entry)
	})
})

describe('supportsNavigation', () => {
	it('returns true where window.navigation exists', () => {
		expect(supportsNavigation()).toBe(true)
	})

	it('returns false where window.navigation reads undefined', () => {
		const show = hideNavigation()
		try {
			expect(supportsNavigation()).toBe(false)
		} finally {
			show()
		}
	})
})

describe('computeNavigationKey', () => {
	it('projects the route path through canonical path identity', () => {
		expect(computeNavigationKey({ path: '/users/', meta: {} })).toBe('/users')
	})

	it('leaves a path with no trailing slash unchanged', () => {
		expect(computeNavigationKey({ path: '/users', meta: {} })).toBe('/users')
	})
})

describe('extractHashPath', () => {
	it('extracts the /-prefixed pathname from a #/… hash', () => {
		expect(extractHashPath('#/users/7')).toBe('/users/7')
	})

	it('drops a trailing ?query suffix', () => {
		expect(extractHashPath('#/users/7?x')).toBe('/users/7')
	})

	it('drops a ?query suffix with no path segments beyond the leading slash', () => {
		expect(extractHashPath('#/?x=1')).toBe('/')
	})

	it('returns an empty string for an empty hash', () => {
		expect(extractHashPath('')).toBe('')
	})

	it('returns an empty string for a hash not starting with #/', () => {
		expect(extractHashPath('#other')).toBe('')
	})

	it('returns an empty string for a bare #', () => {
		expect(extractHashPath('#')).toBe('')
	})
})

describe('resolveLocationPath — hash mode', () => {
	it('delegates to extractHashPath, ignoring pathname', () => {
		expect(resolveLocationPath({ hash: '#/tokens', pathname: '/should-be-ignored' }, false)).toBe(
			'/tokens',
		)
	})

	it('returns an empty string for a non-route hash', () => {
		expect(resolveLocationPath({ hash: '', pathname: '/anything' }, false)).toBe('')
	})
})

describe('resolveLocationPath — history mode', () => {
	it('returns the pathname unchanged with no base configured', () => {
		expect(resolveLocationPath({ hash: '', pathname: '/users/7' }, true)).toBe('/users/7')
	})

	it('returns the pathname unchanged when base is an empty string', () => {
		expect(resolveLocationPath({ hash: '', pathname: '/users/7' }, true, '')).toBe('/users/7')
	})

	it('strips a matching base prefix', () => {
		expect(resolveLocationPath({ hash: '', pathname: '/app/users/7' }, true, '/app')).toBe(
			'/users/7',
		)
	})

	it('strips a base prefix that ends with a trailing slash', () => {
		expect(resolveLocationPath({ hash: '', pathname: '/app/users/7' }, true, '/app/')).toBe(
			'/users/7',
		)
	})

	it('maps the bare base pathname to the root', () => {
		expect(resolveLocationPath({ hash: '', pathname: '/app' }, true, '/app')).toBe('/')
	})

	it('returns undefined when the pathname lies outside base', () => {
		expect(
			resolveLocationPath({ hash: '', pathname: '/other/users' }, true, '/app'),
		).toBeUndefined()
	})

	it('returns undefined for a base that only shares a string prefix, not a path segment', () => {
		expect(
			resolveLocationPath({ hash: '', pathname: '/apple/users' }, true, '/app'),
		).toBeUndefined()
	})

	it('returns every pathname under the root base', () => {
		expect(resolveLocationPath({ hash: '', pathname: '/users/7' }, true, '/')).toBe('/users/7')
	})

	it('strips a non-ASCII base from the encoded pathname', () => {
		expect(resolveLocationPath({ hash: '', pathname: '/caf%C3%A9/users/7' }, true, '/café')).toBe(
			'/users/7',
		)
	})

	it('maps the encoded bare pathname of a non-ASCII base to the root', () => {
		expect(resolveLocationPath({ hash: '', pathname: '/caf%C3%A9' }, true, '/café/')).toBe('/')
	})

	it('strips a base given in its encoded form', () => {
		expect(
			resolveLocationPath({ hash: '', pathname: '/caf%C3%A9/users/7' }, true, '/caf%C3%A9'),
		).toBe('/users/7')
	})

	it('keeps an encoded pathname outside a non-ASCII base outside it', () => {
		expect(
			resolveLocationPath({ hash: '', pathname: '/cafe/users/7' }, true, '/café'),
		).toBeUndefined()
	})
})

describe('findAnchor', () => {
	it('finds an anchor that is the event target itself', async () => {
		const anchor = document.createElement('a')
		anchor.href = '/x'
		document.body.append(anchor)
		try {
			const found = Promise.withResolvers<HTMLAnchorElement | undefined>()
			anchor.addEventListener('click', (inner) => {
				found.resolve(findAnchor(inner))
			})
			safeClick(anchor)
			expect(await found.promise).toBe(anchor)
		} finally {
			anchor.remove()
		}
	})

	it('finds an enclosing anchor when the click lands on a nested child', async () => {
		const anchor = document.createElement('a')
		anchor.href = '/x'
		const child = document.createElement('span')
		anchor.append(child)
		document.body.append(anchor)
		try {
			const found = Promise.withResolvers<HTMLAnchorElement | undefined>()
			document.addEventListener('click', (inner) => {
				found.resolve(findAnchor(inner))
			})
			safeClick(child)
			expect(await found.promise).toBe(anchor)
		} finally {
			anchor.remove()
		}
	})

	it('returns undefined when no anchor is on the composed path', () => {
		const div = document.createElement('div')
		document.body.append(div)
		try {
			const results: Array<HTMLAnchorElement | undefined> = []
			document.addEventListener('click', (inner) => {
				results.push(findAnchor(inner))
			})
			safeClick(div)
			expect(results).toEqual([undefined])
		} finally {
			div.remove()
		}
	})
})
