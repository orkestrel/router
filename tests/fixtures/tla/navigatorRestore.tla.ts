// Traces: src/browser/Navigator.ts:139-217
// Traces: src/browser/Navigator.ts:236-264
// Traces: src/browser/Navigator.ts:290-301
// Traces: src/browser/Navigator.ts:334-391
// Traces: src/browser/Navigator.ts:407-441
// Contract boundary: tests/src/browser/Navigator.test.ts:1572 (a second rejection in a row leaves the location)
// Contract boundary: tests/src/browser/Navigator.test.ts:1488 (a backward restore leaves an entry pushed during it)

// `d` is the entry `navigate` pushes, and `e` the entry a consumer pushes. `events` counts queued
// `hashchange` events; history mode is the case where each one runs before the next traversal.
interface NavigatorRestoreState {
	started: boolean
	location: 'a' | 'b' | 'c' | 'd' | 'e'
	active: 'a' | 'b' | 'c' | 'd' | 'e'
	last: 'a' | 'b' | 'c' | 'd' | 'e'
	refused: 'none' | 'a' | 'b' | 'c' | 'd' | 'e'
	embedded: 'none' | 'free' | 'flight'
	reads: number
	events: number
	pending: 'none' | 'a' | 'b' | 'c' | 'd' | 'e'
	asker: 'none' | 'event' | 'start'
	starting: boolean
	queued: boolean
	deferred: boolean
	outcome: 'none' | 'waiting' | 'asked' | 'committed' | 'refused' | 'superseded'
	made: 'none' | 'started' | 'stopped'
	counted: boolean
	asks: number
	emitted: number
	seen: 'none' | 'a' | 'b' | 'c' | 'd' | 'e'
	restoring: 'none' | 'a' | 'b' | 'c' | 'd' | 'e'
	rejections: number
	flight: 'none' | 'a' | 'b' | 'c' | 'd' | 'e'
	flights: number
	shown: boolean
	moves: number
}

const state: NavigatorRestoreState = {
	started: true,
	location: 'c',
	active: 'c',
	last: 'c',
	refused: 'none',
	embedded: 'none',
	reads: 1,
	events: 0,
	pending: 'none',
	asker: 'none',
	starting: false,
	queued: false,
	deferred: false,
	outcome: 'none',
	made: 'none',
	counted: false,
	asks: 0,
	emitted: 0,
	seen: 'c',
	restoring: 'none',
	rejections: 0,
	flight: 'none',
	flights: 0,
	shown: false,
	moves: 0,
}

// #supersede: src/browser/Navigator.ts:345-351
function supersede(): void {
	state.pending = 'none'
	state.asker = 'none'
	state.queued = false
	state.deferred = false
	if (state.outcome === 'waiting' || state.outcome === 'asked') {
		state.outcome = 'superseded'
		state.made = 'none'
	}
}

// navigate after its deferral: src/browser/Navigator.ts:177-194
function run(): void {
	state.pending = 'none'
	state.asker = 'none'
	if (state.restoring !== 'none') {
		state.queued = true
		state.outcome = 'waiting'
		return
	}
	state.outcome = 'asked'
	state.asks += 1
}

// #settle: src/browser/Navigator.ts:410-425
function settle(): void {
	if (state.pending !== 'none' || state.outcome === 'asked' || state.deferred) return
	if (state.started && state.location === state.seen && state.location !== state.active) {
		if (state.restoring !== 'none') return
		if (state.rejections < 2) {
			state.restoring = state.active
			state.flight = state.active
			state.flights += 1
			return
		}
	}
	if (state.restoring !== 'none' || !state.queued) return
	state.queued = false
	run()
}

function weigh(target: 'a' | 'b' | 'c' | 'd' | 'e', refused: boolean): void {
	if (refused && target !== state.active) state.refused = target
	if (!refused && target === state.refused) state.refused = 'none'
}

// A second consumer push writes another entry, so `e` names it only after nothing reads the first.
function pushEntry(): void {
	if (state.moves === 2 || state.location === 'e' || state.pending === 'e') return
	if (state.active === 'e' || state.flight === 'e') return
	if (state.seen === 'e') state.seen = 'none'
	state.moves += 1
	state.location = 'e'
	state.embedded = state.flight === 'none' ? 'free' : 'flight'
	state.reads = 0
	state.counted = false
}

// #commit of an arrival: src/browser/Navigator.ts:376
function accept(target: 'a' | 'b' | 'c' | 'd' | 'e', listener: 'none' | 'push'): void {
	state.last = target
	state.active = target
	if (target === 'd' && state.counted) state.emitted += 1
	if (listener === 'push') pushEntry()
}

// #resolve: src/browser/Navigator.ts:244-264
function read(asker: 'event' | 'start'): void {
	supersede()
	state.starting = false
	state.seen = state.location
	state.reads += 1
	state.embedded = 'none'
	state.refused = 'none'
	if (state.restoring === 'none') state.rejections = 0
	state.pending = state.location
	state.asker = asker
}

// A person moves the browser.
export function press(target: 'a' | 'b' | 'c'): void {
	if (state.moves === 2 || state.events === 2 || state.location === target) return
	state.moves += 1
	state.events += 1
	state.location = target
	state.embedded = 'none'
	state.reads = 0
	state.counted = false
}

// A consumer calls `history.pushState`.
export function embed(): void {
	pushEntry()
}

// #arrive: src/browser/Navigator.ts:206-217, with the unguarded commit of 257-261
export function arrive(guard: 'present' | 'absent' | 'push'): void {
	if (state.events === 0) return
	state.events -= 1
	if (!state.started) return
	if (state.location === state.restoring) {
		state.seen = state.location
		return
	}
	if (state.location === state.seen) {
		if (state.restoring === 'none') state.rejections = 0
		settle()
		return
	}
	read('event')
	if (guard === 'present') return
	state.pending = 'none'
	state.asker = 'none'
	accept(state.location, guard === 'push' ? 'push' : 'none')
	settle()
}

// #arrival: src/browser/Navigator.ts:366-378; `push` and `navigate` are what a listener does
export function judge(verdict: 'refuse' | 'allow' | 'push' | 'navigate'): void {
	if (state.pending === 'none') return
	const target = state.pending
	state.pending = 'none'
	state.asker = 'none'
	if (state.restoring === 'none') state.rejections = 0
	weigh(target, verdict === 'refuse')
	if (verdict === 'refuse') {
		settle()
		return
	}
	accept(target, verdict === 'push' ? 'push' : 'none')
	if (verdict === 'navigate' && state.outcome === 'none') {
		state.deferred = true
		state.outcome = 'waiting'
		state.made = 'started'
	}
	settle()
}

// navigate: src/browser/Navigator.ts:170-195
export function navigate(): void {
	if (state.outcome !== 'none') return
	state.made = state.started ? 'started' : 'stopped'
	run()
}

// The microtask of #defer: src/browser/Navigator.ts:338-342
export function handoff(): void {
	if (!state.deferred) return
	state.deferred = false
	run()
}

// #request and #push: src/browser/Navigator.ts:353-364, 290-301
export function decide(verdict: 'allow' | 'refuse'): void {
	if (state.outcome !== 'asked') return
	state.rejections = 0
	state.made = 'none'
	weigh('d', verdict === 'refuse')
	if (verdict === 'refuse') {
		state.outcome = 'refused'
		settle()
		return
	}
	state.outcome = 'committed'
	state.location = 'd'
	state.seen = 'd'
	state.embedded = 'none'
	state.reads = 1
	state.last = 'd'
	state.active = 'd'
	state.emitted += 1
	state.counted = true
}

// The browser commits the traversal of src/browser/Navigator.ts:430; its event and the settling of
// `finished` follow in either order.
export function land(): void {
	if (state.flight === 'none' || state.shown || state.events === 2) return
	state.shown = true
	state.events += 1
	state.location = state.flight
	state.embedded = 'none'
	state.reads = 1
	state.counted = false
}

// #restore after `finished`: src/browser/Navigator.ts:432-440; a traversal that never landed rejects
export function finish(): void {
	if (state.flight === 'none') return
	const target = state.flight
	const queued = state.queued
	state.rejections = state.shown || target !== state.active ? 0 : state.rejections + 1
	state.flight = 'none'
	state.flights -= 1
	state.shown = false
	if (state.embedded === 'flight') state.embedded = 'free'
	state.restoring = 'none'
	if (state.location === target) state.seen = target
	if (!state.starting) {
		settle()
		return
	}
	state.queued = false
	state.reads = 0
	state.counted = false
	if (queued) {
		state.starting = false
		state.seen = state.location
		state.reads = 1
		state.embedded = 'none'
		run()
		return
	}
	read('start')
}

// stop: src/browser/Navigator.ts:156-168
export function stop(): void {
	if (!state.started || state.moves === 2) return
	state.moves += 1
	state.started = false
	state.starting = false
	supersede()
}

// start: src/browser/Navigator.ts:139-154
export function start(): void {
	if (state.started) return
	state.started = true
	state.counted = false
	supersede()
	if (state.restoring !== 'none') {
		state.starting = true
		return
	}
	state.reads = 0
	read('start')
}

function isQuiet(): boolean {
	return (
		state.events === 0 &&
		state.flight === 'none' &&
		state.pending === 'none' &&
		state.outcome !== 'asked' &&
		!state.deferred
	)
}

export function locationShowsActive(): boolean {
	return (
		!state.started ||
		!isQuiet() ||
		state.location === state.active ||
		state.embedded !== 'none' ||
		state.rejections === 2
	)
}

export function refusedNeverActive(): boolean {
	return state.active !== state.refused
}

export function landingReadOnce(): boolean {
	return state.reads <= 1
}

export function oneTraversalInFlight(): boolean {
	return state.flights <= 1
}

export function callCommitsOnce(): boolean {
	return state.asks <= 1 && state.emitted === (state.outcome === 'committed' ? 1 : 0)
}

export function callEnds(): boolean {
	return !isQuiet() || state.outcome !== 'waiting'
}

export function traversalAwaited(): boolean {
	return state.flight === 'none' || (state.outcome !== 'asked' && state.asker !== 'start')
}

export function lastAllowedWins(): boolean {
	return state.active === state.last
}

export function consumerEntryStays(): boolean {
	return state.flight === 'none' || state.location !== 'e' || state.embedded !== 'free'
}

export function stopKeepsTraversal(): boolean {
	return (
		state.restoring === state.flight &&
		(state.started || (state.pending === 'none' && !state.starting)) &&
		(state.made === 'none' || state.made === (state.started ? 'started' : 'stopped'))
	)
}
