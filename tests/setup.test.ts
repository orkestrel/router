import { describe, expect, it } from 'vitest'
import { collectStream, createRecorder } from '@orkestrel/test'
import {
	LANDING_AXES,
	LANDING_SPOKEN,
	NAVIGATOR_GUARDS,
	NAVIGATOR_MATCHES,
	NAVIGATOR_PLACES,
	NAVIGATOR_SOURCES,
	TestPullCounter,
	buildEncoderSamples,
	buildMatrixOrders,
	buildMatrixRequests,
	buildNavigatorTransitionGuards,
	buildRequestForms,
	buildSamplePath,
	buildTextRequests,
	compareReference,
	computeReferenceBytes,
	computeReferenceRank,
	createMatrixHandler,
	createTestBody,
	decodeReference,
	deriveReferenceAllow,
	describeRefusedPoints,
	dispatchReference,
	encodeReference,
	encodeReferencePath,
	extractIdentifier,
	extractSegment,
	filterDistinctPaths,
	foldReference,
	matchMethod,
	matchReference,
	matchReferenceParts,
	matchReferenceSegment,
	matchTag,
	matchedResult,
	matchesIdentifierChar,
	matchesIdentifierStart,
	matchesReferenceText,
	measureDispatchCost,
	measureMatchCost,
	orderRoutes,
	parseReference,
	readMatrixOutcome,
	selectReference,
} from './setup.js'

describe('TestPullCounter and createTestBody', () => {
	it('tracks pulls sequentially on TestPullCounter', () => {
		const counter = new TestPullCounter()
		expect(counter.count).toBe(0)
		expect(counter.advance()).toBe(1)
		expect(counter.advance()).toBe(2)
		expect(counter.count).toBe(2)
	})

	it('produces the requested chunk count before closing from createTestBody', async () => {
		const chunk = new Uint8Array([1, 2, 3])
		const fixture = createTestBody(chunk, 3)
		const seen = await collectStream(fixture.body)
		expect(seen).toHaveLength(3)
		for (const value of seen) expect(value).toEqual(chunk)
		expect(fixture.pulls).toBe(3)
	})

	it('reports a live pull total as the stream is consumed', async () => {
		const chunk = new Uint8Array([9])
		const fixture = createTestBody(chunk, 2)
		expect(fixture.pulls).toBe(0)
		const reader = fixture.body.getReader()
		await reader.read()
		expect(fixture.pulls).toBe(1)
		await reader.read()
		expect(fixture.pulls).toBe(2)
	})
})

describe('dispatch result and metadata predicates', () => {
	it('narrows a matched DispatchResult and throws on an unmatched one', () => {
		const hit = matchedResult({
			status: 'matched',
			match: { path: '/a', params: {}, meta: { method: 'GET', handler: () => new Response('ok') } },
		})
		expect(hit.match.path).toBe('/a')
		expect(() => matchedResult({ status: 'unmatched' })).toThrow('expected a "matched"')
	})

	it('filters route metadata by method and tag', () => {
		const getUsers = { method: 'GET' as const, tag: 'users' }
		const postUsers = { method: 'POST' as const, tag: 'audit' }
		expect(matchMethod('GET')(getUsers)).toBe(true)
		expect(matchMethod('GET')(postUsers)).toBe(false)
		expect(matchTag('users')(getUsers)).toBe(true)
		expect(matchTag('users')(postUsers)).toBe(false)
	})
})

describe('reference path encoder and identifier helpers', () => {
	it('builds deterministic seeded encoder samples and refuses control points', () => {
		const first = buildEncoderSamples(42)
		const second = buildEncoderSamples(42)
		expect(first).toHaveLength(2000)
		expect(first).toEqual(second)
		expect(describeRefusedPoints('/a\\\tb\nc\rd')).toEqual(['U+005C', 'U+0009', 'U+000A', 'U+000D'])
		expect(describeRefusedPoints('/ok')).toEqual([])
	})

	it('classifies identifier characters and extracts identifier prefixes', () => {
		expect(matchesIdentifierStart('a')).toBe(true)
		expect(matchesIdentifierStart('_')).toBe(true)
		expect(matchesIdentifierStart('9')).toBe(false)
		expect(matchesIdentifierChar('9')).toBe(true)
		expect(matchesIdentifierChar('-')).toBe(false)
		expect(extractIdentifier('userId.json')).toBe('userId')
		expect(extractIdentifier('1bad')).toBe('')
	})

	it('parses segments and patterns under the reference path grammar', () => {
		expect(extractSegment('users', false)).toEqual({ shape: 'literal', text: 'users' })
		expect(extractSegment(':id.json', false)).toEqual({
			shape: 'param',
			name: 'id',
			suffix: '.json',
		})
		expect(extractSegment('*rest', true)).toEqual({ shape: 'wildcard', name: 'rest' })
		expect(extractSegment('*rest', false)).toBeUndefined()
		expect(parseReference('/users/:id/')).toEqual([
			{ shape: 'literal', text: '' },
			{ shape: 'literal', text: 'users' },
			{ shape: 'param', name: 'id', suffix: '' },
		])
		expect(parseReference('/a/:id/b/:id')).toBeUndefined()
		expect(parseReference('/x/:__proto__')).toBeUndefined()
	})

	it('computes UTF-8 bytes, encodes paths, decodes captures, and folds ASCII case', () => {
		expect(computeReferenceBytes(0x41)).toEqual([0x41])
		expect(computeReferenceBytes(0xe9)).toEqual([0xc3, 0xa9])
		expect(computeReferenceBytes(0x65e5)).toEqual([0xe6, 0x97, 0xa5])
		expect(computeReferenceBytes(0x1f600)).toEqual([0xf0, 0x9f, 0x98, 0x80])
		expect(computeReferenceBytes(0xd800)).toEqual([0xef, 0xbf, 0xbd])
		expect(encodeReference('a b|c')).toBe('a%20b%7Cc')
		expect(encodeReferencePath('/café/a b')).toBe('/caf%C3%A9/a%20b')
		expect(decodeReference('a%2Fb')).toBe('a/b')
		expect(decodeReference('%zz')).toBe('%zz')
		expect(foldReference('AbCÉ')).toBe('abcÉ')
		expect(matchesReferenceText('Users', 'users', true)).toBe(false)
		expect(matchesReferenceText('Users', 'users', false)).toBe(true)
	})
})

describe('reference matcher, ranking, and dispatch semantics', () => {
	it('matches segments, part arrays, and full paths with trailing slash tolerance', () => {
		expect(matchReferenceSegment({ shape: 'literal', text: 'Users' }, 'users', false)).toEqual([])
		expect(
			matchReferenceSegment({ shape: 'param', name: 'id', suffix: '.json' }, '7.json', true),
		).toEqual([['id', '7']])
		expect(matchReferenceSegment({ shape: 'wildcard', name: 'rest' }, 'a/b%20c', true)).toEqual([
			['rest', 'a/b c'],
		])
		const segments = parseReference('/users/:id') ?? []
		expect(matchReferenceParts(segments, ['', 'users', '7'], true)).toEqual({ id: '7' })
		expect(matchReference(segments, '/users/7/', true)).toEqual({ id: '7' })
		expect(matchReference(parseReference('/') ?? [], '/', true)).toEqual({})
	})

	it('ranks patterns by segment tier and encoded literal length', () => {
		const literal = parseReference('/users/me') ?? []
		const param = parseReference('/users/:id') ?? []
		const wildcard = parseReference('/users/*rest') ?? []
		expect(computeReferenceRank(literal[2])).toEqual([2, 2])
		expect(computeReferenceRank(param[2])).toEqual([1, 0])
		expect(computeReferenceRank(wildcard[2])).toEqual([0, 0])
		expect(computeReferenceRank(undefined)).toEqual([-1, 0])
		expect(compareReference(literal, param)).toBeLessThan(0)
		expect(compareReference(param, wildcard)).toBeLessThan(0)
		expect(compareReference(literal, literal)).toBe(0)
	})

	it('selects winning routes, derives Allow headers, and dispatches HTTP semantics', () => {
		const routes = [
			{ method: 'GET' as const, path: '/users/:id' },
			{ method: 'GET' as const, path: '/users/me' },
			{ method: 'POST' as const, path: '/users/:id' },
		]
		expect(selectReference(routes, '/users/me', true)).toEqual({
			path: '/users/me',
			params: {},
			tied: false,
		})
		expect(deriveReferenceAllow(routes, '/users/7', true)).toEqual([
			'GET',
			'POST',
			'HEAD',
			'OPTIONS',
		])
		expect(dispatchReference(routes, 'GET', '/users/7', true).status).toBe(200)
		expect(dispatchReference(routes, 'HEAD', '/users/7', true)).toEqual({
			status: 200,
			allow: undefined,
			body: null,
			cancels: 1,
		})
		expect(dispatchReference(routes, 'OPTIONS', '/users/7', true).status).toBe(204)
		expect(dispatchReference(routes, 'DELETE', '/users/7', true).status).toBe(405)
		expect(dispatchReference(routes, 'GET', '/missing', true).status).toBe(404)
	})
})

describe('matrix table builders, handlers, cost timers, and navigator guards', () => {
	it('builds sample paths, request forms, table requests, and orderings', () => {
		expect(buildSamplePath('/users/:id/files/*rest')).toBe('/users/7/files/a/b.txt')
		const forms = buildRequestForms('/users/7')
		expect(forms.map((entry) => entry.form)).toEqual([
			'exact',
			'slashed',
			'doubled',
			'unreserved',
			'reserved',
			'malformed',
			'upper',
			'lower',
		])
		const table = {
			label: 'sample',
			routes: [
				{ method: 'GET' as const, path: '/users/:id' },
				{ method: 'POST' as const, path: '/users/:id' },
			],
			samples: ['/missing'],
		}
		expect(buildMatrixRequests(table).length).toBeGreaterThan(0)
		expect(buildTextRequests(table).length).toBeGreaterThan(0)
		const orders = buildMatrixOrders(2)
		expect(orders.map((order) => order.label)).toEqual([
			'declared',
			'reversed',
			'shuffle 1',
			'shuffle 2',
			'shuffle 3',
		])
		expect(orderRoutes(table.routes, [1, 0]).map((route) => route.method)).toEqual(['POST', 'GET'])
		expect(filterDistinctPaths(table.routes)).toHaveLength(1)
	})

	it('creates cancelling matrix handlers and reads response outcomes', async () => {
		const cancels = createRecorder<readonly unknown[]>()
		const handler = createMatrixHandler(cancels)
		const response = await handler(new Request('http://x/users/7'), {
			params: { id: '7' },
			pattern: '/users/:id',
			url: new URL('http://x/users/7'),
			state: undefined,
		})
		const outcome = await readMatrixOutcome(response, cancels.count)
		expect(outcome).toEqual({
			status: 200,
			allow: undefined,
			body: { pattern: '/users/:id', params: { id: '7' } },
			cancels: 0,
		})
	})

	it('measures median dispatch and match durations as finite non-negative numbers', async () => {
		const dispatchMs = await measureDispatchCost({ handle: async () => new Response('ok') }, 'abc')
		const matchMs = measureMatchCost({ match: () => undefined }, 'abc')
		expect(Number.isFinite(dispatchMs) && dispatchMs >= 0).toBe(true)
		expect(Number.isFinite(matchMs) && matchMs >= 0).toBe(true)
	})

	it('builds exhaustive navigator transition guard combinations', () => {
		const guards = buildNavigatorTransitionGuards()
		expect(guards).toHaveLength(
			NAVIGATOR_GUARDS.length *
				NAVIGATOR_MATCHES.length *
				NAVIGATOR_SOURCES.length *
				NAVIGATOR_PLACES.length,
		)
	})
})

describe('HistoryDriver verification catalogs', () => {
	it('freezes the condition columns of landing.md with their values', () => {
		expect(Object.isFrozen(LANDING_AXES)).toBe(true)
		expect(Object.values(LANDING_AXES).map((values) => Object.isFrozen(values))).toEqual([
			true,
			true,
			true,
			true,
			true,
		])
		expect(LANDING_AXES).toEqual({
			flight: ['none', 'out'],
			entry: ['expected', 'other index', 'other series', 'unnamed'],
			address: ['equal', 'different'],
			length: ['same', 'changed'],
			stall: ['clear', 'stalled'],
		})
	})

	it('grounds each spoken landing term in a condition column', () => {
		const rationale = 'flight, length, replaced address, another entry, stalled'
		expect(Object.isFrozen(LANDING_SPOKEN)).toBe(true)
		const grounded = LANDING_SPOKEN.map(([pattern, fields]) => [pattern.test(rationale), ...fields])
		expect(grounded).toEqual([
			[true, 'flight'],
			[true, 'length'],
			[true, 'address'],
			[true, 'entry'],
			[true, 'stall'],
		])
	})
})
