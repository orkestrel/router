import type { ServerResponse } from 'node:http'
import type { ListenerStep } from './setupServer.js'
import { describe, expect, it } from 'vitest'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { collectStream, createRecorder, waitForCondition } from '@orkestrel/test'
import { readMatrix } from '@orkestrel/test/server'
import { createTestBody } from './setup.js'
import {
	MATRICES_DIRECTORY,
	IdleBody,
	RawClient,
	ResponseSend,
	UPLOAD_CHUNK,
	WORKSPACE_ROOT,
	abandonUpload,
	answerBareHead,
	answerHead,
	answerJSON,
	answerRequest,
	answerTarget,
	answerWithServerListeners,
	buildAnswers,
	buildClosedRequests,
	buildRouterMatrixCases,
	buildRouterMatrixScenarios,
	buildRouterTransitionGuards,
	cancelPendingUpload,
	cancelUpload,
	captureBody,
	collectResponse,
	conflictMatrixOutcome,
	connectClient,
	countConstructions,
	countListeners,
	countResponseListeners,
	createExchangeDispatcher,
	createFailingBody,
	createMatrixDeadlock,
	createMatrixUnreachable,
	createMessage,
	decodeChunks,
	destroyResponse,
	dropMatrixRow,
	frameBody,
	handleDrain,
	handleExchange,
	holdUpload,
	measureRetention,
	omitMatrixCatalogValue,
	parseResponses,
	postSequentially,
	readAbortErrorClass,
	readBytes,
	readCollector,
	readHeldHeap,
	readUpload,
	receiveMessage,
	refuseHeader,
	RouterScenarioHarness,
	settleHeap,
	startPausedResponse,
	startServer,
	subtractListeners,
	traceUpload,
	ungroundMatrixSpoken,
} from './setupServer.js'

describe('WORKSPACE_ROOT', () => {
	it('anchors to the real workspace root, not an arbitrary ancestor', () => {
		expect(existsSync(WORKSPACE_ROOT + '/package.json')).toBe(true)
		expect(existsSync(WORKSPACE_ROOT + '/vite.config.ts')).toBe(true)
	})
})

describe('startServer', () => {
	it('binds a real socket on 127.0.0.1 and serves the passed listener', async () => {
		const server = await startServer((_request, response) => response.end('router-fixture'))
		try {
			expect(server.url.startsWith('http://127.0.0.1:')).toBe(true)
			expect(server.port).toBeGreaterThan(0)
			const response = await fetch(server.url)
			const body = await response.text()
			expect(body).toBe('router-fixture')
		} finally {
			await server.close()
		}
	})

	it('closes the real listening socket, so a request after close is refused', async () => {
		const server = await startServer((_request, response) => response.end('ok'))
		await server.close()
		await expect(fetch(server.url)).rejects.toThrow('fetch failed')
	})
})

describe('startPausedResponse', () => {
	it('returns a response paused before any body bytes are delivered to the client', async () => {
		const fixture = await startPausedResponse((_request, response) => {
			response.write('chunk')
			response.end()
		})
		try {
			expect(fixture.response.readableFlowing).not.toBe(true)
			expect(fixture.server.url.startsWith('http://127.0.0.1:')).toBe(true)
		} finally {
			fixture.request.destroy()
			await fixture.server.close()
		}
	})
})

describe('countResponseListeners', () => {
	it('reads the real listener totals installed on a live response, rising and falling with them', async () => {
		const server = await startServer((_request, response) => {
			const before = countResponseListeners(response)
			response.on('drain', handleDrain)
			const after = countResponseListeners(response)
			expect(after.drain).toBe(before.drain + 1)
			response.off('drain', handleDrain)
			const restored = countResponseListeners(response)
			expect(restored.drain).toBe(before.drain)
			response.end('done')
		})
		try {
			await fetch(server.url)
		} finally {
			await server.close()
		}
	})
})

describe('parseResponses', () => {
	it('frames a Content-Length response, then a chunked one, on one connection', () => {
		const bytes = Buffer.from(
			'HTTP/1.1 413 Payload Too Large\r\nContent-Length: 0\r\n\r\n' +
				'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n6\r\nsecond\r\n0\r\n\r\n',
		)

		expect(
			parseResponses(bytes, false, []).map((response) => [
				response.status,
				response.body,
				response.complete,
			]),
		).toEqual([
			[413, '', true],
			[200, 'second', true],
		])
	})

	it('ends a 304 at the blank line whatever its Content-Length says', () => {
		const bytes = Buffer.from(
			'HTTP/1.1 304 Not Modified\r\nContent-Length: 5\r\n\r\n' +
				'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok',
		)

		expect(
			parseResponses(bytes, false, []).map((response) => [response.status, response.body]),
		).toEqual([
			[304, ''],
			[200, 'ok'],
		])
	})

	it('ends a response to HEAD at the blank line whatever its Content-Length says', () => {
		const bytes = Buffer.from(
			'HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\n' +
				'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok',
		)

		expect(
			parseResponses(bytes, false, ['HEAD', 'GET']).map((response) => [
				response.status,
				response.body,
			]),
		).toEqual([
			[200, ''],
			[200, 'ok'],
		])
	})

	it('skips a trailer section after the last chunk', () => {
		const bytes = Buffer.from(
			'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\nX-Checksum: 1\r\n\r\n' +
				'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok',
		)

		expect(
			parseResponses(bytes, false, []).map((response) => [response.status, response.body]),
		).toEqual([
			[200, 'abc'],
			[200, 'ok'],
		])
	})

	it('keeps the request method of an interim 1xx for the final response', () => {
		const bytes = Buffer.from(
			'HTTP/1.1 100 Continue\r\n\r\n' +
				'HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\n' +
				'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok',
		)

		expect(
			parseResponses(bytes, false, ['HEAD', 'GET']).map((response) => [
				response.status,
				response.body,
			]),
		).toEqual([
			[100, ''],
			[200, ''],
			[200, 'ok'],
		])
	})

	it('reads a chunked response without its last chunk as incomplete', () => {
		const bytes = Buffer.from(
			'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n7\r\npartial\r\n',
		)

		expect(parseResponses(bytes, true, [])).toEqual([
			{
				status: 200,
				headers: { 'transfer-encoding': 'chunked' },
				body: 'partial',
				complete: false,
			},
		])
	})

	it('completes a close-delimited body only after the connection closed, and a 204 at once', () => {
		const open = Buffer.from('HTTP/1.0 200 OK\r\n\r\n{"url":"x"}')

		expect(parseResponses(open, false, [])[0]?.complete).toBe(false)
		expect(parseResponses(open, true, [])[0]?.body).toBe('{"url":"x"}')
		expect(
			parseResponses(Buffer.from('HTTP/1.1 204 No Content\r\n\r\n'), false, [])[0]?.complete,
		).toBe(true)
	})

	it('returns nothing before a status line and its headers arrived', () => {
		expect(parseResponses(Buffer.from('HTTP/1.1 200 OK\r\nContent-Le'), false, [])).toEqual([])
	})
})

describe('decodeChunks and frameBody', () => {
	it('stops where the chunked framing stops, a trailer section included', () => {
		expect(decodeChunks(Buffer.from('3\r\nabc\r\n0\r\n\r\nrest'), 0)).toEqual({
			body: 'abc',
			complete: true,
			end: 13,
		})
		expect(decodeChunks(Buffer.from('3\r\nabc\r\n0\r\nA: b\r\n\r\nrest'), 0)).toEqual({
			body: 'abc',
			complete: true,
			end: 19,
		})
		expect(decodeChunks(Buffer.from('3\r\nabc\r\n0\r\nA: b\r\n'), 0).complete).toBe(false)
	})

	it('frames by Content-Length, and a null-body response by its status or a HEAD request', () => {
		const bytes = Buffer.from('abcdef')

		expect(frameBody(bytes, 0, 200, { 'content-length': '10' }, false, false)).toEqual({
			body: 'abcdef',
			complete: false,
			end: 10,
		})
		expect(frameBody(bytes, 0, 304, { 'content-length': '6' }, false, false)).toEqual({
			body: '',
			complete: true,
			end: 0,
		})
		expect(frameBody(bytes, 0, 200, { 'content-length': '6' }, false, true)).toEqual({
			body: '',
			complete: true,
			end: 0,
		})
	})
})

describe('target answers, messages, and response sends', () => {
	it('computes expected bare control and adapter answers from buildAnswers', () => {
		expect(
			buildAnswers({
				name: 'plain',
				request: '',
				target: '/x',
				host: 'app.local',
				origin: undefined,
				url: 'http://app.local/x',
			}),
		).toEqual({
			control: { status: 200, body: '{"target":"/x","host":"app.local"}' },
			adapter: { status: 200, body: '{"url":"http://app.local/x"}' },
		})
		expect(
			buildAnswers({
				name: 'missing-target',
				request: '',
				target: undefined,
				host: undefined,
				origin: undefined,
				url: undefined,
			}),
		).toEqual({ control: { status: 400, body: '' }, adapter: { status: 400, body: '' } })
		expect(
			buildAnswers({
				name: 'refused-url',
				request: '',
				target: '*',
				host: 'app.local',
				origin: undefined,
				url: undefined,
			}),
		).toEqual({
			control: { status: 200, body: '{"target":"*","host":"app.local"}' },
			adapter: { status: 400, body: '{"refused":"pattern"}' },
		})
	})

	it('captures request bodies and completes ResponseSend with collectResponse', async () => {
		const recorded = createRecorder<[string]>()
		const bodyServer = await startServer((request, response) => {
			void captureBody(request, response, recorded)
		})
		try {
			const res = await fetch(bodyServer.url, { method: 'POST', body: 'hello-body' })
			expect(await res.text()).toBe('ok')
			expect(recorded.calls).toEqual([['hello-body']])
		} finally {
			await bodyServer.close()
		}

		const send = new ResponseSend()
		const targetRef = Promise.withResolvers<ServerResponse>()
		const paused = await startPausedResponse((_request, response) => {
			targetRef.resolve(response)
			void send.execute(new Response('resumed-payload'), response)
		})
		const target = await targetRef.promise
		const received = new Promise<Buffer>((resolve) => {
			const parts: Buffer[] = []
			paused.response.on('data', (chunk: Buffer) => parts.push(chunk))
			paused.response.on('end', () => resolve(Buffer.concat(parts)))
		})
		const [collected, listeners] = await collectResponse(paused, target, received, send.done)
		expect(collected.toString()).toBe('resumed-payload')
		expect(send.settled).toBe(true)
		expect(send.failure).toBeUndefined()
		expect(listeners).toEqual({ drain: 0, close: 0, error: 0 })

		const failSend = new ResponseSend()
		const failServer = await startServer((_request, response) => {
			response.destroy()
			void failSend.execute(new Response('late'), response)
		})
		try {
			await fetch(failServer.url).catch(() => undefined)
			await failSend.done
			expect(failSend.settled).toBe(true)
		} finally {
			await failServer.close()
		}
	})

	it('builds unconnected IncomingMessages and receives parsed requests over loopback', async () => {
		const plain = createMessage('/items', false)
		const encrypted = createMessage(undefined, true)
		expect(plain.url).toBe('/items')
		expect(encrypted.url).toBe('')

		const parsed = await receiveMessage('GET /wire HTTP/1.1\r\nHost: app.local\r\n\r\n')
		expect(parsed.url).toBe('/wire')
		expect(parsed.headers.host).toBe('app.local')
	})
})

describe('RawClient, head responders, and stream fixtures', () => {
	it('connects RawClient over TCP, frames responses, and supports upload', async () => {
		const server = await startServer((message, response) => {
			if (message.method === 'HEAD') {
				answerBareHead(message, response)
				return
			}
			response.end('ok')
		})
		const client = await connectClient(server.port, ['HEAD', 'POST'])
		try {
			expect(client).toBeInstanceOf(RawClient)
			client.write('HEAD /h HTTP/1.1\r\nHost: app.local\r\n\r\n')
			client.write('POST /u HTTP/1.1\r\nHost: app.local\r\nContent-Length: 4\r\n\r\n')
			await client.upload(new Uint8Array([97, 98]), 2, 1)
			const replies = await client.wait(2, 'two responses arrive')
			expect(replies.map((reply) => [reply.status, reply.body])).toEqual([
				[200, ''],
				[200, 'ok'],
			])
		} finally {
			client.destroy()
			await server.close()
		}
		expect(client.closed).toBe(true)
	})

	it('answers HEAD requests through answerHead without draining the body', async () => {
		const readings = createRecorder<[number]>()
		const send = new ResponseSend()
		const server = await startServer((message, response) => {
			void answerHead(message, response, readings, send)
		})
		const client = await connectClient(server.port, ['HEAD', 'GET'])
		try {
			client.write('HEAD /h HTTP/1.1\r\nHost: app.local\r\n\r\n')
			await send.done
			client.write('GET /next HTTP/1.1\r\nHost: app.local\r\n\r\n')
			const replies = await client.wait(2, 'head and next arrive')
			expect(replies.map((reply) => [reply.status, reply.body])).toEqual([
				[200, ''],
				[200, 'second'],
			])
			expect(readings.count).toBe(1)
		} finally {
			client.destroy()
			await server.close()
		}
	})

	it('produces failing and idle streams and destroys or refuses responses', async () => {
		const failing = createFailingBody('head')
		const reader = failing.getReader()
		const first = await reader.read()
		expect(new TextDecoder().decode(first.value)).toBe('head')
		await expect(reader.read()).rejects.toThrow('the body source failed')

		const cancels = createRecorder<[unknown]>()
		const idle = new IdleBody('start-', cancels)
		idle.release('end')
		const chunks = await collectStream(idle.body)
		expect(Buffer.concat(chunks).toString()).toBe('start-end')

		const refusals = createRecorder<[string | undefined]>()
		const server = await startServer((message, response) => {
			if (message.url === '/destroy') {
				destroyResponse(message, response)
				return
			}
			refuseHeader(message, response, refusals)
		})
		try {
			const refused = await fetch(`${server.url}/refuse`)
			expect(await refused.text()).toBe('ok')
			expect(refusals.calls.at(-1)?.[0]).toBe('ERR_INVALID_CHAR')
			await fetch(`${server.url}/destroy`).catch(() => undefined)
		} finally {
			await server.close()
		}
	})
})

describe('diagnostics, listeners, retention, and construction instrumentation', () => {
	it('counts and subtracts listeners and reads the internal AbortError class', async () => {
		const emitter = new EventEmitter()
		const base = countListeners(emitter)
		emitter.on('close', handleDrain)
		const withListener = countListeners(emitter)
		expect(subtractListeners(withListener, base).close).toBe(1)

		const abortClass = await readAbortErrorClass()
		expect(typeof abortClass).toBe('function')
	})

	it('exposes GC, settles heap, builds closed requests, and measures retention', async () => {
		const collect = readCollector()
		await settleHeap(collect)
		buildClosedRequests(2, undefined)
		const held = await readHeldHeap(5, false, collect)
		expect(Number.isFinite(held)).toBe(true)
		const delta = await measureRetention(5, false)
		expect(Number.isFinite(delta)).toBe(true)
	})

	it('counts constructor calls in-thread with countConstructions', async () => {
		const counts = await countConstructions({ URL }, async () => {
			const first = new URL('http://example.com/a')
			const second = new URL('http://example.com/b')
			expect([first.pathname, second.pathname]).toEqual(['/a', '/b'])
		})
		expect(counts.URL).toBe(2)
	})
})

describe('server exchange and upload trace helpers', () => {
	it('serves JSON, sequential POSTs, target echo, and buildRequest echo', async () => {
		const sent = createRecorder<[string]>()
		const jsonServer = await startServer((message, response) => {
			void answerJSON(message, response, sent)
		})
		try {
			const reply = await fetch(jsonServer.url, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: '{"ok":1}',
			})
			expect(await reply.json()).toEqual({ ok: 1 })
			expect(sent.calls).toEqual([['POST']])
		} finally {
			await jsonServer.close()
		}

		const seqServer = await startServer((message, response) => {
			void message.resume()
			message.once('end', () => response.end('ok'))
		})
		try {
			await postSequentially(seqServer.url, 2)
		} finally {
			await seqServer.close()
		}

		const targetServer = await startServer((message, response) => {
			if (message.url === '/target') {
				answerTarget(message, response)
				return
			}
			answerRequest(message, response, 'https://api.example.com')
		})
		try {
			const t = await (await fetch(`${targetServer.url}/target`)).json()
			expect(t.target).toBe('/target')
			const a = await (await fetch(`${targetServer.url}/req`)).json()
			expect(a.url).toBe('https://api.example.com/req')
		} finally {
			await targetServer.close()
		}
	})

	it('answers server listeners and drives createExchangeDispatcher and handleExchange', async () => {
		const dispatcher = createExchangeDispatcher()
		const server = await startServer((message, response) => {
			if (message.url === '/listeners') {
				void answerWithServerListeners(message, response)
				return
			}
			void handleExchange(dispatcher, { requestId: message.url ?? '' }, message, response)
		})
		try {
			const listenersRes = await fetch(`${server.url}/listeners`, { method: 'POST', body: 'x' })
			expect(listenersRes.status).toBe(200)
			const userRes = await fetch(`${server.url}/users/7`)
			expect(await userRes.json()).toEqual({ id: '7', requestId: '/users/7' })
			const boomRes = await fetch(`${server.url}/boom`)
			expect(boomRes.status).toBe(500)
		} finally {
			await server.close()
			dispatcher.destroy()
		}
	})

	it('traces uploads and handles holdUpload, cancelUpload, cancelPendingUpload, abandonUpload, readUpload, and readBytes', async () => {
		const reader = createTestBody(new Uint8Array([1, 2, 3]), 2).body.getReader()
		await readBytes(reader, 4)
		expect((await reader.read()).done).toBe(true)

		const steps = createRecorder<[ListenerStep]>()
		const traceServer = await startServer((message, response) => {
			void traceUpload(message, response, steps)
		})
		try {
			const r1 = await fetch(`${traceServer.url}/full`, { method: 'POST', body: 'abc' })
			expect(r1.status).toBe(200)
			await waitForCondition('trace completes', () => steps.count >= 5)
			expect(steps.calls.map(([step]) => step.step)).toContain('closed')
		} finally {
			await traceServer.close()
		}

		const readings = createRecorder<[number, boolean]>()
		const requests = createRecorder<[Request]>()
		const holdServer = await startServer((message, response) => {
			void holdUpload(message, response, readings, true)
		})
		try {
			const res = await fetch(`${holdServer.url}/second`)
			expect(await res.text()).toBe('second')
			const up = await fetch(`${holdServer.url}/up`, { method: 'POST', body: 'abc' })
			expect(up.status).toBe(200)
			expect(readings.count).toBe(1)
		} finally {
			await holdServer.close()
		}

		const cancelServer = await startServer((message, response) => {
			if (message.url === '/cancel-now') {
				void cancelUpload(message, response, requests)
				return
			}
			if (message.url === '/cancel-pending') {
				void cancelPendingUpload(message, response, requests)
				return
			}
			if (message.url === '/abandon') {
				void abandonUpload(message, response, requests)
				return
			}
			void readUpload(message, response, requests)
		})
		try {
			expect(
				(await fetch(`${cancelServer.url}/cancel-now`, { method: 'POST', body: 'abc' })).status,
			).toBe(413)
			expect(
				(await fetch(`${cancelServer.url}/abandon`, { method: 'POST', body: 'abc' })).status,
			).toBe(200)
			const pendingClient = await connectClient(cancelServer.port)
			pendingClient.write(
				`POST /cancel-pending HTTP/1.1\r\nHost: app.local\r\nContent-Length: ${UPLOAD_CHUNK.byteLength * 2}\r\n\r\n`,
			)
			pendingClient.write(UPLOAD_CHUNK)
			pendingClient.write(UPLOAD_CHUNK)
			const replies = await pendingClient.wait(1, 'cancelPendingUpload answers')
			expect(replies[0]?.status).toBe(413)
			pendingClient.destroy()

			const unreadClient = await connectClient(cancelServer.port)
			unreadClient.write(
				'POST /read-only HTTP/1.1\r\nHost: app.local\r\nContent-Length: 3\r\n\r\nabc',
			)
			await waitForCondition('readUpload captures request', () => requests.count >= 4)
			unreadClient.destroy()
		} finally {
			await cancelServer.close()
		}
	})
})

describe('router matrix harness and planted-fault mutation helpers', () => {
	it('builds router transition guards, scenarios, and live cases', async () => {
		const guards = buildRouterTransitionGuards()
		expect(guards.length).toBeGreaterThan(0)
		expect(buildRouterMatrixScenarios().length).toBeGreaterThan(0)
		expect((await buildRouterMatrixCases()).length).toBeGreaterThan(0)

		const harness = new RouterScenarioHarness()
		try {
			harness.arrange('empty')
			expect(harness.readState()).toBe('empty')
			const added = await harness.apply('add')
			expect(added.to).toBe('populated')
			expect(added.status).toBe('applied')
		} finally {
			harness.destroy()
		}
	})

	it('mutates copied matrices deterministically for planted-fault controls', () => {
		const matrix = readMatrix(MATRICES_DIRECTORY, 'router')
		expect(dropMatrixRow(matrix, 'router-1').rows).toHaveLength(matrix.rows.length - 1)
		const conflicted = conflictMatrixOutcome(matrix, 'router-1', 'to', 'empty')
		expect(conflicted.rows).toHaveLength(matrix.rows.length + 1)
		const deadlocked = createMatrixDeadlock(matrix, 'cleared')
		expect(deadlocked.rows).toHaveLength(matrix.rows.length)
		const unreachable = createMatrixUnreachable(matrix, 'cleared', 'empty')
		expect(unreachable.rows).toHaveLength(matrix.rows.length)
		const omitted = omitMatrixCatalogValue(matrix, 'method', 'PURGE')
		expect(omitted.rows.length).toBeLessThanOrEqual(matrix.rows.length)
		const ungrounded = ungroundMatrixSpoken(matrix, 'router-1', 'Unchecked prose.')
		expect(ungrounded.rows.find((row) => row.id === 'router-1')?.why).toBe('Unchecked prose.')
	})
})
