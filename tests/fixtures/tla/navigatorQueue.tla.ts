// Traces: src/browser/Navigator.ts:199-213
// Traces: src/browser/Navigator.ts:216-239
// Traces: src/browser/Navigator.ts:241-275
// Traces: src/browser/Navigator.ts:304-316
// Traces: src/browser/Navigator.ts:323-339
// Traces: src/browser/Navigator.ts:356-392
// Traces: src/browser/drivers/HistoryDriver.ts:96-121
// Traces: src/browser/drivers/HistoryDriver.ts:193-204
// Traces: src/browser/drivers/HistoryDriver.ts:213-221
// Traces: src/browser/drivers/HistoryDriver.ts:223-245
// Traces: src/browser/drivers/HistoryDriver.ts:259-263
// Contract boundary: src/browser/types.ts:185-186 (an entry a consumer pushed stays shown)

// Three entries, `a` to `c`, that a person presses two times; `d` is what a `navigate` pushes, and
// `e` what a consumer pushes. The driver is its contract: a `restore` ends in one landing or one
// loss, and none begins while the browser shows `e`. `stalled` is a `place` no restore left, and a
// return to it can begin one. `flight` is also the phase `restoring`, and `pending` the phase
// `guarding`. `navigatorRestart` holds `stop` and `start`.
interface NavigatorQueueState {
	destroyed: boolean
	pending: 'none' | 'a' | 'b' | 'c' | 'push'
	waiting: Array<'destroy' | 'navigate'>
	turn: boolean
	lost: boolean
	record: 'a' | 'b' | 'c' | 'd'
	place: 'a' | 'b' | 'c' | 'd'
	location: 'a' | 'b' | 'c' | 'd' | 'e'
	stalled: boolean
	embedded: 'none' | 'free' | 'flight'
	flight: 'none' | 'a' | 'b' | 'c' | 'd'
	flights: number
	pressed: 'none' | 'a' | 'b' | 'c'
	presses: number
	calls: number
	outcome: 'ended' | 'waiting' | 'asked' | 'committed'
	emitted: number
	last: 'a' | 'b' | 'c' | 'd'
	refused: 'none' | 'a' | 'b' | 'c' | 'd'
	commit: 'live' | 'aborted' | 'destroyed'
}

const state: NavigatorQueueState = {
	destroyed: false,
	pending: 'none',
	waiting: [],
	turn: false,
	lost: false,
	record: 'c',
	place: 'c',
	location: 'c',
	stalled: false,
	embedded: 'none',
	flight: 'none',
	flights: 0,
	pressed: 'none',
	presses: 0,
	calls: 0,
	outcome: 'ended',
	emitted: 0,
	last: 'c',
	refused: 'none',
	commit: 'live',
}

function supersede(): void {
	if (state.outcome === 'waiting' || state.outcome === 'asked') state.outcome = 'ended'
}

// #discard: src/browser/Navigator.ts:323-329
function discard(): void {
	if (state.pending === 'none') return
	state.pending = 'none'
	supersede()
}

// A superseding request enters: src/browser/Navigator.ts:199-213
function drop(): void {
	if (state.waiting.includes('navigate')) supersede()
	state.waiting = state.waiting.filter((operation) => operation !== 'navigate')
	state.refused = 'none'
	discard()
}

// #reconcile: src/browser/Navigator.ts:312-316, and restore: src/browser/drivers/HistoryDriver.ts:96-121
function reconcile(): void {
	if (state.flight !== 'none' || state.pending !== 'none') return
	if (state.place === state.record) return
	if (state.embedded !== 'none') {
		state.stalled = true
		return
	}
	state.flight = state.record
	state.flights += 1
}

// #settle: src/browser/Navigator.ts:304-310, and src/browser/drivers/HistoryDriver.ts:259-263
function end(landed: boolean): void {
	state.flight = 'none'
	state.flights -= 1
	state.stalled = !landed
	state.lost = !landed
	state.turn = true
}

// #execute: src/browser/Navigator.ts:241-275
function run(operation: 'destroy' | 'navigate'): void {
	discard()
	if (operation === 'navigate') {
		state.outcome = 'asked'
		state.pending = 'push'
		return
	}
	state.destroyed = true
	state.waiting = []
	state.turn = false
	state.flight = 'none'
	state.flights = 0
	// Only a verdict can still arrive, so the rest folds into one end state.
	state.outcome = 'ended'
	state.emitted = 0
	state.record = 'c'
	state.last = 'c'
	state.place = 'c'
	state.location = 'c'
	state.stalled = false
	state.embedded = 'none'
	state.pressed = 'none'
	state.presses = 2
	state.calls = 2
}

// A person's Back, Forward, or pick from the list of entries, two times at most.
export function press(target: 'a' | 'b' | 'c'): void {
	if (state.destroyed || state.presses === 2 || state.pressed !== 'none') return
	state.presses += 1
	state.pressed = target
}

// A consumer calls `history.pushState`, also from a listener or between a landing and its verdict;
// the driver reports nothing.
export function write(): void {
	if (state.destroyed || state.location === 'e') return
	state.location = 'e'
	state.embedded = state.flight === 'none' ? 'free' : 'flight'
}

// #enter: src/browser/Navigator.ts:199-213; a call during a turn is one that a listener, a guard,
// or an error handler makes.
export function call(operation: 'destroy' | 'navigate'): void {
	if (state.destroyed || state.waiting.includes(operation)) return
	if (operation === 'navigate') {
		if (state.calls === 2) return
		state.calls += 1
		drop()
		state.outcome = 'waiting'
		state.emitted = 0
	} else {
		drop()
	}
	state.waiting.push(operation)
	state.turn = true
}

// One step of #drain: src/browser/Navigator.ts:216-239, the next request that can run, or the end
// of the turn.
export function ask(): void {
	if (!state.turn) return
	const next = state.waiting.find((operation) => state.flight === 'none' || operation === 'destroy')
	if (next === undefined) {
		state.turn = false
		if (!state.lost) reconcile()
		return
	}
	state.waiting = state.waiting.filter((operation) => operation !== next)
	state.lost = false
	run(next)
}

// #ask, `judge`, and #commit: src/browser/Navigator.ts:356-392; the verdict of an aborted handle
// can arrive at any time after a second request.
export function answer(handle: 'live' | 'aborted', verdict: 'allow' | 'refuse'): void {
	const asked = handle === 'live' ? state.pending : 'push'
	if (state.turn || asked === 'none') return
	if (handle === 'aborted' && state.presses + state.calls < 2) return
	const target = asked === 'push' ? 'd' : asked
	if (handle === 'live') state.pending = 'none'
	if (handle === 'aborted') return
	state.lost = false
	state.turn = true
	if (verdict === 'refuse') {
		if (target !== state.record) state.refused = target
		supersede()
		return
	}
	state.last = target
	if (asked === 'push') {
		state.outcome = 'committed'
		state.emitted += 1
		state.location = target
		state.place = target
		state.stalled = false
		state.embedded = 'none'
	}
	state.record = target
	state.commit = handle !== 'live' ? 'aborted' : state.destroyed ? 'destroyed' : 'live'
}

// The browser shows an entry: the driver ends its restore, reports the landing, or on a stalled
// `place` reports `settle` with `true`.
// #arrive, #finish, and #report: src/browser/drivers/HistoryDriver.ts:193-204, 213-221, 223-245
export function land(source: 'press' | 'go'): void {
	const target = source === 'press' ? state.pressed : state.flight
	if (state.turn || target === 'none') return
	if (source === 'press') state.pressed = 'none'
	if (target === state.location) return
	state.location = target
	state.embedded = 'none'
	if (target === state.flight) {
		state.place = target
		end(true)
		return
	}
	if (target === state.place) {
		if (state.flight !== 'none' || !state.stalled) return
		state.stalled = false
		state.lost = false
		state.turn = true
		return
	}
	state.place = target
	state.stalled = false
	drop()
	state.lost = false
	state.turn = true
	if (target !== 'd' && target !== state.record) state.pending = target
}

// The browser drops the traversal, and the driver's timer reports it.
export function settle(): void {
	if (state.turn || state.flight === 'none') return
	end(false)
}

function isQuiet(): boolean {
	return !state.turn && state.flight === 'none' && state.pending === 'none'
}

export function locationShowsActive(): boolean {
	return (
		state.destroyed ||
		!isQuiet() ||
		state.location === state.record ||
		state.embedded !== 'none' ||
		state.lost
	)
}

export function refusedNeverActive(): boolean {
	return state.record !== state.refused
}

export function oneTraversalInFlight(): boolean {
	return state.flights <= 1
}

export function callCommitsOnce(): boolean {
	return state.emitted === (state.outcome === 'committed' ? 1 : 0)
}

export function callEnds(): boolean {
	return !isQuiet() || (state.outcome !== 'waiting' && state.outcome !== 'asked')
}

export function lastAllowedWins(): boolean {
	return state.record === state.last
}

export function consumerEntryStays(): boolean {
	return state.flight === 'none' || state.location !== 'e' || state.embedded !== 'free'
}

export function noCommitAfterDestroy(): boolean {
	return state.commit !== 'destroyed'
}

export function noSupersededCommit(): boolean {
	return state.commit !== 'aborted'
}
