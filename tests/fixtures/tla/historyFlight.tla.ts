// Traces: src/browser/drivers/HistoryDriver.ts:96-121
// Traces: src/browser/drivers/HistoryDriver.ts:193-204
// Traces: src/browser/drivers/HistoryDriver.ts:213-221
// Traces: src/browser/drivers/HistoryDriver.ts:223-245
// Traces: src/browser/drivers/HistoryDriver.ts:259-271

// Four entries of one series, 0 to 3; each restore targets entry 2, and a person presses two times.
// `stray` is the `go` of a restore a person's press ended first. `stalled` is a `place` a lost
// restore left shown; every other landing ends it, and `navigatorQueue` holds the return to it.
interface HistoryFlightState {
	location: number
	place: number
	stalled: boolean
	presses: number
	first: 'none' | 'back' | 'forward'
	second: 'none' | 'back' | 'forward'
	flight: boolean
	offset: number
	indexes: Set<number>
	timer: boolean
	go: 'none' | 'pending' | 'landed' | 'lost'
	stray: number
}

const state: HistoryFlightState = {
	location: 2,
	place: 2,
	stalled: false,
	presses: 0,
	first: 'none',
	second: 'none',
	flight: false,
	offset: 0,
	indexes: new Set<number>(),
	timer: false,
	go: 'none',
	stray: 0,
}

// #finish and #settle: src/browser/drivers/HistoryDriver.ts:213-221, 259-271
function settle(landed: boolean): void {
	if (state.go === 'pending') state.stray = state.offset
	state.stalled = !landed
	state.flight = false
	state.timer = false
	state.offset = 0
	state.indexes = new Set<number>()
	state.go = 'none'
}

// #arrive and #report: src/browser/drivers/HistoryDriver.ts:193-204, 223-245
function arrive(landed: number): void {
	state.location = landed
	if (state.flight && state.indexes.has(landed)) {
		state.place = landed
		settle(true)
		return
	}
	if (state.flight) state.indexes.add(landed + state.offset)
	state.place = landed
	state.stalled = false
}

// A person's Back or Forward, two times at most; the browser runs them in order.
export function press(step: 'back' | 'forward'): void {
	if (state.presses === 2) return
	state.presses += 1
	if (state.first === 'none') state.first = step
	else state.second = step
}

// restore: src/browser/drivers/HistoryDriver.ts:96-121
export function go(): void {
	if (state.flight || state.place === 2) return
	state.offset = 2 - state.location
	state.indexes = new Set<number>([2])
	state.flight = true
	state.timer = true
	state.go = 'pending'
}

// The browser counts a `go` from the entry shown at the call, or from the one shown when it runs.
export function land(source: 'press' | 'go' | 'stray', base: 'called' | 'shown'): void {
	if (source === 'press') {
		if (state.first === 'none') return
		const landed = state.location + (state.first === 'back' ? -1 : 1)
		state.first = state.second
		state.second = 'none'
		if (landed >= 0 && landed <= 3) arrive(landed)
		return
	}
	if (source === 'go') {
		if (state.go !== 'pending') return
		const landed = base === 'called' ? 2 : state.location + state.offset
		if (landed < 0 || landed > 3) return
		state.go = 'landed'
		arrive(landed)
		return
	}
	if (state.stray === 0) return
	const landed = base === 'called' ? 2 : state.location + state.stray
	if (landed < 0 || landed > 3) return
	state.stray = 0
	arrive(landed)
}

// The browser drops a `go` and fires no event.
export function lose(source: 'go' | 'stray'): void {
	if (source === 'stray') state.stray = 0
	else if (state.go === 'pending') state.go = 'lost'
}

// The timer of restore: src/browser/drivers/HistoryDriver.ts:116
export function expire(): void {
	if (!state.timer || state.go !== 'lost') return
	settle(false)
}

export function ownLandingEndsFlight(): boolean {
	return !state.flight || state.go !== 'landed'
}

export function flightEnds(): boolean {
	return !state.flight || state.go === 'pending' || state.timer
}

export function placeIsLive(): boolean {
	return state.place === state.location
}

// No restore begins at the target, so a stall there outlived the landing that set `place`.
export function stallEndsAtLanding(): boolean {
	return !state.stalled || state.place !== 2
}
