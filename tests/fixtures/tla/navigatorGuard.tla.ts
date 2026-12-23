// Traces: src/browser/Navigator.ts:157-197
// Traces: src/browser/Navigator.ts:240-260
// Traces: src/browser/Navigator.ts:360-409
// Traces: src/browser/Navigator.ts:462-470
interface NavigatorGuardState {
	destroyed: boolean
	pendingA: boolean
	pendingB: boolean
	inflightA: boolean
	inflightB: boolean
	abortedA: boolean
	abortedB: boolean
	lastCommit: 'none' | 'live' | 'aborted' | 'destroyed'
	lastError: 'none' | 'live' | 'aborted'
}

const state: NavigatorGuardState = {
	destroyed: false,
	pendingA: false,
	pendingB: false,
	inflightA: false,
	inflightB: false,
	abortedA: false,
	abortedB: false,
	lastCommit: 'none',
	lastError: 'none',
}

// src/browser/Navigator.ts:171-192
export function start(id: 'a' | 'b'): void {
	if (state.destroyed) return
	if (id === 'a') {
		if (state.inflightA) return
		if (state.pendingB) {
			state.pendingB = false
			state.abortedB = true
		}
		state.pendingA = true
		state.inflightA = true
		state.abortedA = false
		return
	}
	if (state.inflightB) return
	if (state.pendingA) {
		state.pendingA = false
		state.abortedA = true
	}
	state.pendingB = true
	state.inflightB = true
	state.abortedB = false
}

// src/browser/Navigator.ts:157-169, 194-197
export function interrupt(operation: 'stop' | 'destroy'): void {
	if (operation === 'destroy') state.destroyed = true
	if (state.pendingA) {
		state.pendingA = false
		state.abortedA = true
	}
	if (state.pendingB) {
		state.pendingB = false
		state.abortedB = true
	}
}

// src/browser/Navigator.ts:368-409
export function resolve(id: 'a' | 'b', outcome: 'allow' | 'deny' | 'reject'): void {
	if (id === 'a') {
		if (!state.inflightA) return
		state.inflightA = false
		if (outcome === 'reject') {
			if (state.abortedA) return
			state.pendingA = false
			state.lastError = state.abortedA ? 'aborted' : 'live'
			return
		}
		if (state.abortedA) return
		state.pendingA = false
		if (outcome === 'allow') {
			state.lastCommit = state.destroyed ? 'destroyed' : state.abortedA ? 'aborted' : 'live'
		}
		return
	}
	if (!state.inflightB) return
	state.inflightB = false
	if (outcome === 'reject') {
		if (state.abortedB) return
		state.pendingB = false
		state.lastError = state.abortedB ? 'aborted' : 'live'
		return
	}
	if (state.abortedB) return
	state.pendingB = false
	if (outcome === 'allow') {
		state.lastCommit = state.destroyed ? 'destroyed' : state.abortedB ? 'aborted' : 'live'
	}
}

export function noCommitAfterDestroy(): boolean {
	return state.lastCommit !== 'destroyed'
}

export function noSupersededCommit(): boolean {
	return state.lastCommit !== 'aborted'
}

export function noAbortedErrorSurfaced(): boolean {
	return state.lastError !== 'aborted'
}

export function pendingEmptyAfterDestroy(): boolean {
	return !state.destroyed || (!state.pendingA && !state.pendingB)
}
