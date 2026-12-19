// Traces: src/server/helpers.ts:309-400
interface ServerResponseStreamState {
	phase: 'init' | 'streaming' | 'settled'
	reader: 'open' | 'done' | 'error' | 'cancelled'
	target: 'open' | 'finished' | 'closed' | 'errored' | 'destroyed'
	listeners: boolean
}

const state: ServerResponseStreamState = {
	phase: 'init',
	reader: 'open',
	target: 'open',
	listeners: false,
}

export function startStreaming(): void {
	if (state.phase !== 'init') return
	state.phase = 'streaming'
	state.listeners = true
}

export function readerEvent(event: 'done' | 'error'): void {
	if (state.phase !== 'streaming' || state.reader !== 'open') return
	state.reader = event
	if (event === 'error') {
		state.target = 'destroyed'
		state.listeners = false
		state.phase = 'settled'
		return
	}
	state.target = 'finished'
	state.listeners = false
	state.phase = 'settled'
}

export function targetEvent(event: 'closed' | 'errored'): void {
	if (state.phase !== 'streaming' || state.target !== 'open') return
	state.target = event
	if (state.reader === 'open') state.reader = 'cancelled'
	state.listeners = false
	state.phase = 'settled'
}

export function noListenerLeakAfterSettle(): boolean {
	return state.phase !== 'settled' || !state.listeners
}

export function readerCancelledOnPeerClose(): boolean {
	return state.target !== 'closed' || state.reader !== 'open'
}

export function targetDestroyedOnBodyError(): boolean {
	return state.reader !== 'error' || state.target === 'destroyed'
}

export function settledImpliesTerminal(): boolean {
	return state.phase !== 'settled' || state.target !== 'open'
}
