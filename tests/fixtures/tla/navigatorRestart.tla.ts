// Traces: src/browser/Navigator.ts:199-213
// Traces: src/browser/Navigator.ts:216-239
// Traces: src/browser/Navigator.ts:241-275
// Traces: src/browser/Navigator.ts:282-316
// Traces: src/browser/Navigator.ts:323-339
// Traces: src/browser/Navigator.ts:356-392
// Traces: src/browser/drivers/HistoryDriver.ts:96-127

// The queue of `navigatorQueue` with one `stop` and one `start` in place of `destroy` and the
// consumer's push: three entries, two presses, and two calls. A stopped navigator reads no landing,
// and its restore still ends.
interface NavigatorRestartState {
	started: boolean
	restart: 'none' | 'stopped' | 'started'
	pending: 'none' | 'a' | 'b' | 'c' | 'd' | 'push'
	waiting: Array<'start' | 'stop' | 'navigate'>
	turn: boolean
	lost: boolean
	record: 'a' | 'b' | 'c' | 'd'
	location: 'a' | 'b' | 'c' | 'd'
	flight: 'none' | 'a' | 'b' | 'c' | 'd'
	flights: number
	pressed: 'none' | 'a' | 'b' | 'c'
	presses: number
	calls: number
	outcome: 'ended' | 'waiting' | 'asked' | 'committed'
	emitted: number
	last: 'a' | 'b' | 'c' | 'd'
	refused: 'none' | 'a' | 'b' | 'c' | 'd'
}

const state: NavigatorRestartState = {
	started: true,
	restart: 'none',
	pending: 'none',
	waiting: [],
	turn: false,
	lost: false,
	record: 'c',
	location: 'c',
	flight: 'none',
	flights: 0,
	pressed: 'none',
	presses: 0,
	calls: 0,
	outcome: 'ended',
	emitted: 0,
	last: 'c',
	refused: 'none',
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
function drop(ending: boolean): void {
	if (state.waiting.includes('navigate')) supersede()
	state.waiting = state.waiting.filter(
		(operation) => operation !== 'navigate' && (!ending || operation !== 'start'),
	)
	state.refused = 'none'
	discard()
}

// #reconcile: src/browser/Navigator.ts:312-316
function reconcile(): void {
	if (state.flight !== 'none' || !state.started || state.pending !== 'none') return
	if (state.location === state.record) return
	state.flight = state.record
	state.flights += 1
}

// #settle: src/browser/Navigator.ts:304-310
function end(landed: boolean): void {
	state.flight = 'none'
	state.flights -= 1
	state.lost = !landed
	state.turn = true
}

// #execute, #open, and #close: src/browser/Navigator.ts:241-302
function run(operation: 'start' | 'stop' | 'navigate'): void {
	discard()
	state.refused = 'none'
	if (operation === 'stop') {
		state.started = false
		return
	}
	if (operation === 'start') {
		state.started = true
		state.pending = state.location
		return
	}
	state.outcome = 'asked'
	state.pending = 'push'
}

// A person's Back, Forward, or pick from the list of entries, two times at most.
export function press(target: 'a' | 'b' | 'c'): void {
	if (state.presses === 2 || state.pressed !== 'none') return
	state.presses += 1
	state.pressed = target
}

// #enter: src/browser/Navigator.ts:199-213; a call during a turn is one that a listener, a guard,
// or an error handler makes.
export function call(operation: 'start' | 'stop' | 'navigate'): void {
	if (operation === 'navigate') {
		if (state.calls === 2) return
		state.calls += 1
		drop(false)
		state.outcome = 'waiting'
		state.emitted = 0
	} else if (operation === 'start') {
		if (state.restart !== 'stopped') return
		state.restart = 'started'
	} else {
		if (state.restart !== 'none') return
		state.restart = 'stopped'
		drop(true)
	}
	state.waiting.push(operation)
	state.turn = true
}

// One step of #drain: src/browser/Navigator.ts:216-239, the next request that can run, or the end
// of the turn.
export function ask(): void {
	if (!state.turn) return
	const next = state.waiting.find((operation) => state.flight === 'none' || operation === 'stop')
	if (next === undefined) {
		state.turn = false
		if (!state.lost) reconcile()
		return
	}
	state.waiting = state.waiting.filter((operation) => operation !== next)
	state.lost = false
	run(next)
}

// #ask, `judge`, and #commit: src/browser/Navigator.ts:356-392
export function answer(verdict: 'allow' | 'refuse'): void {
	const asked = state.pending
	if (state.turn || asked === 'none') return
	const target = asked === 'push' ? 'd' : asked
	state.pending = 'none'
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
	}
	state.record = target
}

// The browser shows an entry: the driver ends its restore, or reports the landing while started.
export function land(source: 'press' | 'go'): void {
	const target = source === 'press' ? state.pressed : state.flight
	if (state.turn || target === 'none') return
	if (source === 'press') state.pressed = 'none'
	if (target === state.location) return
	state.location = target
	if (target === state.flight) {
		end(true)
		return
	}
	if (!state.started) return
	drop(false)
	state.lost = false
	state.turn = true
	if (target !== state.record) state.pending = target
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
	return !state.started || !isQuiet() || state.location === state.record || state.lost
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
