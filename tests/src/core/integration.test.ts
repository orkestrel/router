import { once as waitFor } from 'node:events'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { describe, expect, it } from 'vitest'
import { ContractError, isContractError } from '@orkestrel/contract'
import { captureError, collect, createRecorder } from '@orkestrel/test'
import { compilePath, createDispatcher, createRouter, encodePath, matchPath } from '@src/core'
import {
	ACCEPTED_PATHS,
	ENCODER_PAIRS,
	MATRIX_METHODS,
	MATRIX_TABLES,
	PATH_ENCODED,
	PATH_REFUSED,
	REFUSED_PATHS,
	buildEncoderSamples,
	buildMatrixOrders,
	buildMatrixRequests,
	buildTextRequests,
	CASE_ROWS,
	COST_PATHS,
	COST_UNITS,
	createMatrixHandler,
	describeRefusedPoints,
	dispatchReference,
	encodeReferencePath,
	filterDistinctPaths,
	measureDispatchCost,
	measureMatchCost,
	orderRoutes,
	parseReference,
	readMatrixOutcome,
	selectReference,
} from '../../setup.js'

// The router path matrix: `Router.match` and `Dispatcher.handle` against the reference grammar in
// `tests/setup.ts`, over every table, request form, method, case rule, and registration order.

describe('router path matrix — the encoder', () => {
	// F1
	it('writes each declared pair', () => {
		const drift = ENCODER_PAIRS.flatMap(([text, expected]) => {
			const actual = encodePath(text)
			return actual === expected ? [] : [{ text, expected, actual }]
		})
		expect(drift).toEqual([])
	})

	// F2
	it('agrees with the reference encoder over a seeded domain, never throws, and is idempotent', () => {
		const samples = buildEncoderSamples(20261116)
		const drift = samples.flatMap((text) => {
			const error = captureError(() => encodePath(text))
			if (error !== undefined)
				return [{ text, once: String(error), expected: '', twice: '', stray: [] }]
			const once = encodePath(text)
			const expected = encodeReferencePath(text)
			const stray = [...once].filter(
				(char) => PATH_ENCODED.includes(char) || char < ' ' || char > '~',
			)
			return once === expected && encodePath(once) === once && stray.length === 0
				? []
				: [{ text, once, expected, twice: encodePath(once), stray }]
		})
		expect(samples.length).toBeGreaterThan(0)
		expect(drift).toEqual([])
	})

	// F6
	it('rewrites only the refused code points beyond the encode set on the host', () => {
		const ascii = Array.from({ length: 0x80 }, (_, code) => String.fromCharCode(code))
		const rewritten = ascii.filter((char) => {
			const url = new URL('http://x/')
			url.pathname = `/a${char}b`
			return encodePath(url.pathname) !== encodePath(`/a${char}b`)
		})
		expect(rewritten.toSorted()).toEqual([...PATH_REFUSED].toSorted())
	})
})

describe('router path matrix — Router.match', () => {
	// F3
	it('parses every URL-door request path back to itself on the host', () => {
		const drift = MATRIX_TABLES.flatMap((table) =>
			buildMatrixRequests(table).flatMap((request) => {
				const pathname = new URL(`http://x${request.path}`).pathname
				return pathname === request.path ? [] : [{ path: request.path, pathname }]
			}),
		)
		expect(drift).toEqual([])
	})

	describe.for(
		MATRIX_TABLES.flatMap((table) => {
			const distinct = filterDistinctPaths(table.routes)
			const requests = [
				...buildMatrixRequests(table).map((request) => ({ ...request, door: 'url' })),
				...buildTextRequests(table).map((request) => ({ ...request, door: 'text' })),
			]
			return [true, false].flatMap((sensitive) =>
				buildMatrixOrders(distinct.length).map(
					(order) =>
						[
							table.label,
							sensitive,
							order.label,
							{ distinct, requests, sensitive, order },
						] as const,
				),
			)
		}),
	)('table %s, sensitive %s, %s', ([, , , { distinct, requests, sensitive, order }]) => {
		// F3
		it('answers the reference across every door and registration order', () => {
			const routes = orderRoutes(distinct, order.indices)
			const router = createRouter<string>({ sensitive })
			router.add(routes.map((route) => ({ path: route.path, meta: route.path })))
			const drift = requests.flatMap((request) => {
				const text =
					request.door === 'url' ? new URL(`http://x${request.path}`).pathname : request.path
				const match = selectReference(routes, request.path, sensitive)
				const expected =
					match === undefined ? undefined : { path: match.path, params: match.params }
				const hit = router.match(text)
				const actual = hit === undefined ? undefined : { path: hit.path, params: { ...hit.params } }
				return JSON.stringify(actual) === JSON.stringify(expected)
					? []
					: [{ door: request.door, form: request.form, text, expected, actual }]
			})
			expect(drift).toEqual([])
		})
	})
})

describe('router path matrix — registration order', () => {
	it.for(
		MATRIX_TABLES.flatMap((table) => {
			const distinct = filterDistinctPaths(table.routes)
			const requests = buildMatrixRequests(table)
			return [true, false].map(
				(sensitive) => [table.label, sensitive, { distinct, requests }] as const,
			)
		}),
	)(
		'picks one winner in every order unless the top two rank equal on %s, sensitive %s',
		([, sensitive, { distinct, requests }]) => {
			const routers = buildMatrixOrders(distinct.length).map((order) => {
				const routes = orderRoutes(distinct, order.indices)
				const router = createRouter<string>({ sensitive })
				router.add(routes.map((route) => ({ path: route.path, meta: route.path })))
				return { order, routes, router }
			})
			const drift = requests.flatMap((request) => {
				const tied = routers.some(
					({ routes }) => selectReference(routes, request.path, sensitive)?.tied === true,
				)
				const winners = new Set(routers.map(({ router }) => router.match(request.path)?.path))
				return tied || winners.size === 1 ? [] : [{ path: request.path, winners: [...winners] }]
			})
			expect(drift).toEqual([])
		},
	)
})

describe('router path matrix — Dispatcher.handle', () => {
	it.for(
		MATRIX_TABLES.flatMap((table) => {
			const requests = buildMatrixRequests(table)
			return [true, false].flatMap((sensitive) =>
				buildMatrixOrders(table.routes.length).map(
					(order) =>
						[table.label, sensitive, order.label, { table, requests, sensitive, order }] as const,
				),
			)
		}),
	)(
		'answers the reference on %s, sensitive %s, %s',
		async ([, , , { table, requests, sensitive, order }]) => {
			const routes = orderRoutes(table.routes, order.indices)
			const cancels = createRecorder<readonly unknown[]>()
			const handler = createMatrixHandler(cancels)
			const dispatcher = createDispatcher({ sensitive })
			dispatcher.add(routes.map((route) => ({ ...route, handler })))
			const cells = requests.flatMap((request) =>
				MATRIX_METHODS.map((method) => ({ request, method })),
			)
			const drift = await cells.reduce<
				Promise<ReadonlyArray<{ readonly method: string; readonly path: string }>>
			>(async (previous, { request, method }) => {
				const earlier = await previous
				const expected = dispatchReference(routes, method, request.path, sensitive)
				const before = cancels.count
				const response = await dispatcher.handle(
					new Request(`http://x${request.path}`, { method }),
					undefined,
				)
				const actual = await readMatrixOutcome(response, cancels.count - before)
				return JSON.stringify(actual) === JSON.stringify(expected)
					? earlier
					: [...earlier, { method, path: request.path, expected, actual }]
			}, Promise.resolve([]))
			dispatcher.destroy()
			expect(drift).toEqual([])
		},
	)
})

describe('router path matrix — registration refusals', () => {
	it('refuses every refused shape at compilePath, Router.add, and Dispatcher.add', () => {
		const accepted = REFUSED_PATHS.filter((path) => {
			const router = createRouter<string>()
			const dispatcher = createDispatcher()
			const errors = [
				captureError(() => compilePath(path)),
				captureError(() => router.add({ path, meta: path })),
				captureError(() =>
					dispatcher.add({ method: 'GET', path, handler: () => new Response(null) }),
				),
			]
			return !errors.every((error) => isContractError(error))
		})
		expect(REFUSED_PATHS.filter((path) => parseReference(path) !== undefined)).toEqual([])
		expect(accepted).toEqual([])
	})

	it('accepts the neighbour of every refused shape', () => {
		expect(ACCEPTED_PATHS.filter((path) => parseReference(path) === undefined)).toEqual([])
		const router = createRouter<string>()
		expect(() => router.add(ACCEPTED_PATHS.map((path) => ({ path, meta: path })))).not.toThrow()
		expect(router.count).toBe(ACCEPTED_PATHS.length)
	})
})

describe('router path matrix — the declared path text', () => {
	// F4
	it('reads raw path text in Router.entries and matchPath', () => {
		const router = createRouter<string>()
		router.add({ path: '/café', meta: 'cafe' })
		expect(router.entries('/café').map((entry) => entry.path)).toEqual(['/café'])
		expect(matchPath(compilePath('/café'), '/café')).toEqual({})
		expect(matchPath(compilePath('/files/:name'), '/files/a b')).toEqual({ name: 'a b' })
	})

	// F5
	it('refuses `\\`, tab, line feed, and carriage return with code pattern at every door', () => {
		const refused = REFUSED_PATHS.filter((path) => describeRefusedPoints(path).length > 0)
		const drift = refused.flatMap((path) => {
			const compiled = captureError(() => compilePath(path))
			const routed = captureError(() => createRouter<string>().add({ path, meta: path }))
			const dispatched = captureError(() =>
				createDispatcher().add({ method: 'GET', path, handler: () => new Response(null) }),
			)
			const limit = isContractError(compiled) ? String(compiled.context?.limit) : ''
			const message = isContractError(compiled) ? compiled.message : ''
			const coded = [compiled, routed, dispatched].every(
				(error) => isContractError(error) && error.code === 'pattern',
			)
			const named = describeRefusedPoints(path).every((point) => limit.includes(point))
			const clean = ![...`${message}${limit}`].some((char) => char < ' ' || char === '\u007F')
			return coded && named && clean ? [] : [{ path, compiled: String(compiled), limit }]
		})
		expect(refused).toHaveLength(9)
		expect(drift).toEqual([])
	})

	// F7
	it('folds ASCII letters only under sensitive false', () => {
		const folded = createRouter<string>({ sensitive: false })
		const exact = createRouter<string>({ sensitive: true })
		folded.add({ path: '/café', meta: 'cafe' })
		exact.add({ path: '/café', meta: 'cafe' })
		const drift = CASE_ROWS.flatMap(([text, hitFolded, hitExact]) => {
			const actual = [folded.match(text) !== undefined, exact.match(text) !== undefined]
			return actual[0] === hitFolded && actual[1] === hitExact ? [] : [{ text, actual }]
		})
		expect(drift).toEqual([])
	})

	// F8
	it('answers `/^w` through a raw `^` and through `%5E`', async () => {
		const dispatcher = createDispatcher()
		dispatcher.add({ method: 'GET', path: '/^w', handler: () => new Response('caret') })
		const raw = await dispatcher.handle(new Request('http://x/^w'), undefined)
		const escaped = await dispatcher.handle(new Request('http://x/%5Ew'), undefined)
		const refused = await dispatcher.handle(
			new Request('http://x/%5Ew', { method: 'POST' }),
			undefined,
		)
		expect([raw.status, escaped.status, refused.status]).toEqual([200, 200, 405])
		dispatcher.destroy()
	})

	// F10
	it('keys one canonical pattern once, the later handler answering', async () => {
		const dispatcher = createDispatcher()
		dispatcher.add({ method: 'GET', path: '/café', handler: () => new Response('raw') })
		dispatcher.add({ method: 'GET', path: '/caf%C3%A9', handler: () => new Response('encoded') })
		const response = await dispatcher.handle(new Request('http://x/café'), undefined)
		expect(dispatcher.router.count).toBe(1)
		expect(await response.text()).toBe('encoded')
		dispatcher.destroy()
	})

	// F11
	it('registers nothing at any door when a batch is refused', () => {
		const good = { path: '/ok', meta: 'ok' }
		const bad = { path: '/a\\b', meta: 'bad' }
		const router = createRouter<string>()
		const grouped = createRouter<string>()
		const dispatcher = createDispatcher()
		const nested = createDispatcher()
		const errors = [
			captureError(() => router.add([good, bad])),
			captureError(() => grouped.group('/g').add([good, bad])),
			captureError(() =>
				dispatcher.add([
					{ method: 'GET', path: '/ok', handler: () => new Response('ok') },
					{ method: 'GET', path: '/a\\b', handler: () => new Response('ok') },
				]),
			),
			captureError(() =>
				nested.group('/g').add([
					{ method: 'GET', path: '/ok', handler: () => new Response('ok') },
					{ method: 'GET', path: '/a\\b', handler: () => new Response('ok') },
				]),
			),
		]
		expect(errors.every((error) => isContractError(error))).toBe(true)
		expect([router.count, grouped.count, dispatcher.router.count, nested.router.count]).toEqual([
			0, 0, 0, 0,
		])
		expect([router.match('/ok'), grouped.match('/g/ok')]).toEqual([undefined, undefined])
	})

	// F13
	it('ranks a suffix by its encoded length in every order', () => {
		const routes = [
			{ path: '/e/:aé', meta: 'accent' },
			{ path: '/e/:b%A9', meta: 'escape' },
		]
		const drift = [routes, routes.toReversed()].flatMap((order) => {
			const router = createRouter<string>()
			router.add(order)
			return ['/e/report%C3%A9', '/e/reporté'].flatMap((text) => {
				const hit = router.match(text)
				return hit?.path === '/e/:aé' && hit.params['a'] === 'report' ? [] : [{ text, hit }]
			})
		})
		expect(drift).toEqual([])
	})

	// F14
	it('keeps escapes as sent: no lowercase-hex hit when sensitive, and `%25` is not `%`', () => {
		const router = createRouter<string>()
		router.add([
			{ path: '/café', meta: 'cafe' },
			{ path: '/100%', meta: 'percent' },
		])
		expect(router.match('/caf%c3%a9')).toBeUndefined()
		expect(router.match('/100%25')).toBeUndefined()
		expect(router.match('/100%')?.meta).toBe('percent')
	})
})

describe('router path matrix — the encoder cost on untrusted text', () => {
	// Property: a request full of path-set members costs a bounded multiple of a same-length
	// plain request, with no per-code-point amplification. The text-door row bounds its growth.
	// A1
	it('costs a run of raw `|` a bounded multiple of a run of `a` through Dispatcher.handle', async () => {
		// The precondition: Node's host URL leaves `|` raw (whereas Node encodes `^` per URL Standard), so the dispatched path reaches the encoder raw.
		expect(new Request(`http://x/users/${'|'.repeat(3)}`).url).toBe('http://x/users/|||')
		const dispatcher = createDispatcher()
		dispatcher.add(
			COST_PATHS.map((path) => ({
				method: 'GET' as const,
				path,
				handler: () => new Response('ok'),
			})),
		)
		const pipe = await measureDispatchCost(dispatcher, '|'.repeat(12000))
		const letter = await measureDispatchCost(dispatcher, 'a'.repeat(12000))
		// Ten runs at load 1.3 read 7.41 to 9.85; twice 9.85 is 19.7, so 20; cf9eab1 read 62.73 to 121.22.
		expect(pipe / letter).toBeLessThan(20)
		dispatcher.destroy()
	})

	// Property: through the text door, encoding grows linearly in the run for ASCII members, lone
	// surrogates, astral code points, and a mix, with no superlinear term in either branch.
	// A1
	it('grows a raw run through Router.match by a bounded factor from 500 to 2,000 repetitions', () => {
		const router = createRouter<string>()
		router.add(COST_PATHS.map((path) => ({ path, meta: path })))
		const drift = COST_UNITS.flatMap(([label, unit, bound]) => {
			const growth =
				measureMatchCost(router, unit.repeat(2000)) / measureMatchCost(router, unit.repeat(500))
			return growth < bound ? [] : [{ label, growth, bound }]
		})
		expect(drift).toEqual([])
	})
})

describe('router path matrix — a `|` literal on Node', () => {
	// A2
	it('answers `/a|b` with 200 through Node fetch and a raw socket', async () => {
		const dispatcher = createDispatcher()
		dispatcher.add({ method: 'GET', path: '/a|b', handler: () => new Response('pipe') })
		const server = createServer((message, response) => {
			void dispatcher
				.handle(new Request(`http://127.0.0.1${message.url ?? '/'}`), undefined)
				.then((answer) => {
					response.writeHead(answer.status, { connection: 'close' })
					response.end()
				})
		})
		try {
			server.listen(0, '127.0.0.1')
			await waitFor(server, 'listening')
			const address = server.address()
			const port = typeof address === 'object' && address !== null ? address.port : 0
			const fetched = await fetch(`http://127.0.0.1:${port}/a|b`)
			const socket = connect(port, '127.0.0.1')
			await waitFor(socket, 'connect')
			socket.end('GET /a|b HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n')
			const raw = (await collect<Buffer>(socket)).map((chunk) => chunk.toString('latin1')).join('')
			expect([fetched.status, raw.split('\r\n')[0]]).toEqual([200, 'HTTP/1.1 200 OK'])
		} finally {
			server.closeAllConnections()
			server.close()
			dispatcher.destroy()
		}
	})
})

describe('router path matrix — hand-declared rows', () => {
	// W1
	it('refuses a final `*name` carrying a suffix, and captures the bare `*name`', () => {
		expect(() => compilePath('/files/*rest.json')).toThrow(ContractError)
		const router = createRouter<string>()
		router.add({ path: '/files/*rest', meta: 'rest' })
		expect(router.match('/files/a.json')?.params).toEqual({ rest: 'a.json' })
	})

	// W2
	it('ranks `:name.json` above `:name` in both registration orders', () => {
		const forward = createRouter<string>()
		forward.add([
			{ path: '/files/:name', meta: 'plain' },
			{ path: '/files/:name.json', meta: 'json' },
		])
		const backward = createRouter<string>()
		backward.add([
			{ path: '/files/:name.json', meta: 'json' },
			{ path: '/files/:name', meta: 'plain' },
		])
		expect(forward.match('/files/report.json')).toEqual({
			path: '/files/:name.json',
			params: { name: 'report' },
			meta: 'json',
		})
		expect(backward.match('/files/report.json')).toEqual(forward.match('/files/report.json'))
		expect(forward.match('/files/report')?.meta).toBe('plain')
	})

	// W2
	it('gives a remaining tie to the earlier registration', () => {
		const router = createRouter<string>()
		router.add([
			{ path: '/t/:a.js', meta: 'first' },
			{ path: '/t/:b.js', meta: 'second' },
		])
		expect(router.match('/t/x.js')?.meta).toBe('first')
	})

	// W3
	it('refuses a param named for a prototype key, and keeps an ordinary name', () => {
		expect(() => compilePath('/x/:__proto__')).toThrow(ContractError)
		expect(() => compilePath('/x/:constructor')).toThrow(ContractError)
		const router = createRouter<string>()
		router.add({ path: '/x/:proto', meta: 'x' })
		expect(router.match('/x/value')?.params).toEqual({ proto: 'value' })
	})

	// W4
	it('refuses a duplicate param name', () => {
		expect(() => compilePath('/a/:id/b/:id')).toThrow(ContractError)
	})

	// W5
	it('matches a non-ASCII and a space literal through Dispatcher.handle and the encoded match input', async () => {
		const dispatcher = createDispatcher()
		dispatcher.add([
			{ method: 'GET', path: '/café', handler: () => new Response('cafe') },
			{ method: 'GET', path: '/a b', handler: () => new Response('space') },
		])
		const cafe = await dispatcher.handle(new Request('http://x/café'), undefined)
		const space = await dispatcher.handle(new Request('http://x/a b'), undefined)
		expect([cafe.status, await cafe.text()]).toEqual([200, 'cafe'])
		expect([space.status, await space.text()]).toEqual([200, 'space'])
		expect(dispatcher.router.match('/caf%C3%A9')?.path).toBe('/café')
		dispatcher.destroy()
	})

	// W6
	it('keeps an encoded unreserved letter a miss against its literal', async () => {
		const dispatcher = createDispatcher()
		dispatcher.add({ method: 'GET', path: '/users', handler: () => new Response('users') })
		const encoded = await dispatcher.handle(new Request('http://x/us%65rs'), undefined)
		const plain = await dispatcher.handle(new Request('http://x/users'), undefined)
		expect([encoded.status, plain.status]).toEqual([404, 200])
		dispatcher.destroy()
	})

	// W7
	it('hands a decoded capture over as opaque text', () => {
		const router = createRouter<string>()
		router.add({ path: '/files/*rest', meta: 'files' })
		expect(router.match('/files/..%2F..%2Fetc%2Fpasswd')?.params).toEqual({
			rest: '../../etc/passwd',
		})
		expect(router.match('/files/a%00b')?.params).toEqual({ rest: 'a\u0000b' })
	})

	// W9
	it('carries OPTIONS in the Allow header of a 405', async () => {
		const dispatcher = createDispatcher()
		dispatcher.add({ method: 'GET', path: '/users', handler: () => new Response('ok') })
		const refused = await dispatcher.handle(
			new Request('http://x/users', { method: 'POST' }),
			undefined,
		)
		const options = await dispatcher.handle(
			new Request('http://x/users', { method: 'OPTIONS' }),
			undefined,
		)
		expect([refused.status, refused.headers.get('allow')]).toEqual([405, 'GET, HEAD, OPTIONS'])
		expect([options.status, options.headers.get('allow')]).toEqual([204, 'GET, HEAD, OPTIONS'])
		dispatcher.destroy()
	})

	// W10
	it('cancels the GET body behind an auto-HEAD answer', async () => {
		const cancels = createRecorder<readonly unknown[]>()
		const dispatcher = createDispatcher()
		dispatcher.add({ method: 'GET', path: '/users', handler: createMatrixHandler(cancels) })
		const head = await dispatcher.handle(
			new Request('http://x/users', { method: 'HEAD' }),
			undefined,
		)
		expect(head.body).toBeNull()
		expect(cancels.count).toBe(1)
		const get = await dispatcher.handle(new Request('http://x/users'), undefined)
		expect(await get.json()).toEqual({ pattern: '/users', params: {} })
		expect(cancels.count).toBe(1)
		dispatcher.destroy()
	})
})
