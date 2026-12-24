import * as tla from 'tla'
import { describe, expect, it } from 'vitest'
import {
	appendMatrixConflict,
	buildMatrixSubjects,
	collectMatrixOwed,
	dropMatrixRow,
	executeScenarios,
	filterMatrixDistinct,
	renderMatrixFindings,
	replaceMatrixOutcome,
	replaceMatrixWhy,
	renderTLAFindings,
	scanMatrix,
	scanMatrixCases,
	scanMatrixConflicts,
	scanMatrixIdle,
	scanMatrixSilent,
	scanMatrixSpoken,
	scanMatrixTransitions,
	scanMatrixUnlisted,
} from '@orkestrel/test'
import {
	listMatrices,
	listTLASpecs,
	readMatrices,
	readMatrix,
	readTLASpec,
	scanTLA,
	scanTLACitations,
} from '@orkestrel/test/server'
import {
	LANDING_AXES,
	LANDING_SPOKEN,
	NAVIGATOR_EVENTS,
	NAVIGATOR_GUARDS,
	NAVIGATOR_MATCHES,
	NAVIGATOR_PLACES,
	NAVIGATOR_SOURCES,
	NAVIGATOR_SPOKEN,
	NAVIGATOR_STATES,
	buildNavigatorTransitionGuards,
} from './setup.js'
import {
	MATRICES_DIRECTORY,
	ROUTER_ABORTS,
	ROUTER_EVENTS,
	ROUTER_HANDLERS,
	ROUTER_MATCHES,
	ROUTER_METHODS,
	ROUTER_RESPONDERS,
	ROUTER_SPOKEN,
	ROUTER_STATES,
	RouterScenarioHarness,
	buildRouterMatrixCases,
	buildRouterMatrixScenarios,
	buildRouterTransitionGuards,
	omitMatrixCatalogValue,
	TLA_CASES,
	TLA_DIRECTORY,
	WORKSPACE_ROOT,
} from './setupServer.js'

const routerMatrix = readMatrix(MATRICES_DIRECTORY, 'router')
const navigatorMatrix = readMatrix(MATRICES_DIRECTORY, 'navigator')
const landingMatrix = readMatrix(MATRICES_DIRECTORY, 'landing')

describe('decision matrices under tests/fixtures/matrices/', () => {
	it('discovers the landing, navigator, and router matrices with zero owed backlog', () => {
		const scopes = listMatrices(MATRICES_DIRECTORY)
		const all = readMatrices(MATRICES_DIRECTORY)
		expect(scopes).toEqual(['landing', 'navigator', 'router'])
		expect(all).toHaveLength(3)
		expect(collectMatrixOwed(all)).toEqual([])
	})
})

describe('router decision and transition matrix', () => {
	it('passes structural soundness and conflict scans across today and ruled', () => {
		expect(routerMatrix.findings).toEqual([])
		expect(renderMatrixFindings(scanMatrix(routerMatrix))).toBe('')
		expect(scanMatrixConflicts(routerMatrix.rows, 'ruled')).toEqual([])
		expect(scanMatrixConflicts(routerMatrix.rows, 'today')).toEqual([])
	})

	it('proves state-transition completeness, determinism, reachability, and zero sinks', () => {
		const findings = scanMatrixTransitions(routerMatrix, {
			states: ROUTER_STATES,
			events: ROUTER_EVENTS,
			initial: ['empty'],
			terminal: ['destroyed'],
			guards: buildRouterTransitionGuards().map((guard) => ({ ...guard })),
			time: 'ruled',
		})
		expect(renderMatrixFindings(findings)).toBe('')
	})

	it('covers every value in every declared condition catalog', () => {
		expect(scanMatrixUnlisted(routerMatrix, 'from', ROUTER_STATES)).toEqual([])
		expect(scanMatrixUnlisted(routerMatrix, 'event', ROUTER_EVENTS)).toEqual([])
		expect(scanMatrixUnlisted(routerMatrix, 'method', ROUTER_METHODS)).toEqual([])
		expect(scanMatrixUnlisted(routerMatrix, 'match', ROUTER_MATCHES)).toEqual([])
		expect(scanMatrixUnlisted(routerMatrix, 'responder', ROUTER_RESPONDERS)).toEqual([])
		expect(scanMatrixUnlisted(routerMatrix, 'abort', ROUTER_ABORTS)).toEqual([])
		expect(scanMatrixUnlisted(routerMatrix, 'handler', ROUTER_HANDLERS)).toEqual([])
	})

	it('grounds every spoken rationale term in checked condition columns', () => {
		expect(renderMatrixFindings(scanMatrixSpoken(routerMatrix, ROUTER_SPOKEN))).toBe('')
	})

	it('drives every lifecycle transition through real Dispatcher and Router StateScenarios', async () => {
		const harness = new RouterScenarioHarness()
		try {
			await expect(
				executeScenarios(buildRouterMatrixScenarios(), () => harness),
			).resolves.toBeUndefined()
		} finally {
			harness.destroy()
		}
	})

	it('matches real Dispatcher and Router execution across all cases with zero idle rows', async () => {
		const cases = filterMatrixDistinct(await buildRouterMatrixCases())
		const subjects = cases.map((entry) => entry.subject)
		expect(cases.length).toBeGreaterThan(0)
		expect(renderMatrixFindings(scanMatrixCases(routerMatrix, cases, 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixCases(routerMatrix, cases, 'ruled'))).toBe('')
		expect(renderMatrixFindings(scanMatrixIdle(routerMatrix, subjects, 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixSilent(routerMatrix, subjects, 'to', 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixSilent(routerMatrix, subjects, 'status', 'today'))).toBe(
			'',
		)
		expect(renderMatrixFindings(scanMatrixSilent(routerMatrix, subjects, 'emitted', 'today'))).toBe(
			'',
		)
		expect(
			renderMatrixFindings(scanMatrixSilent(routerMatrix, subjects, 'cancelled', 'today')),
		).toBe('')
		expect(renderMatrixFindings(scanMatrixSilent(routerMatrix, subjects, 'allow', 'today'))).toBe(
			'',
		)
	})

	it('catches planted structural, transition, catalog, rationale, and case faults', async () => {
		const guards = buildRouterTransitionGuards().map((guard) => ({ ...guard }))
		const transitionOptions = {
			states: ROUTER_STATES,
			events: ROUTER_EVENTS,
			initial: ['empty'],
			terminal: ['destroyed'],
			guards,
		}
		const missingRow = dropMatrixRow(routerMatrix, 'router-1')
		expect(scanMatrixTransitions(missingRow, transitionOptions).length).toBeGreaterThan(0)
		const cases = filterMatrixDistinct(await buildRouterMatrixCases())
		expect(scanMatrixCases(missingRow, cases, 'today').length).toBeGreaterThan(0)
		expect(
			scanMatrixSilent(
				missingRow,
				cases.map((entry) => entry.subject),
				'to',
				'today',
			).length,
		).toBeGreaterThan(0)

		const conflicted = appendMatrixConflict(routerMatrix, 'router-1', 'to', 'empty', 'router-9999')
		expect(scanMatrix(conflicted).some((finding) => finding.rule === 'conflict')).toBe(true)

		const deadlocked = ['router-1', 'router-2', 'router-8'].reduce(
			(acc, id) => replaceMatrixOutcome(acc, id, 'to', 'cleared'),
			routerMatrix,
		)
		expect(scanMatrixTransitions(deadlocked, transitionOptions).length).toBeGreaterThan(0)

		const unreachable = replaceMatrixOutcome(routerMatrix, 'router-7', 'to', 'empty')
		expect(scanMatrixTransitions(unreachable, transitionOptions).length).toBeGreaterThan(0)

		const omitted = omitMatrixCatalogValue(routerMatrix, 'method', 'PURGE')
		expect(scanMatrixUnlisted(omitted, 'method', ROUTER_METHODS).length).toBeGreaterThan(0)

		const ungrounded = replaceMatrixWhy(routerMatrix, 'router-1', 'Handler throws when aborted.')
		expect(scanMatrixSpoken(ungrounded, ROUTER_SPOKEN).length).toBeGreaterThan(0)
	})
})

describe('navigator lifecycle matrix', () => {
	it('passes structural soundness and conflict scans across today and ruled', () => {
		expect(navigatorMatrix.findings).toEqual([])
		expect(renderMatrixFindings(scanMatrix(navigatorMatrix))).toBe('')
		expect(scanMatrixConflicts(navigatorMatrix.rows, 'ruled')).toEqual([])
		expect(scanMatrixConflicts(navigatorMatrix.rows, 'today')).toEqual([])
	})

	it('proves state-transition completeness, determinism, reachability, and zero sinks', () => {
		const findings = scanMatrixTransitions(navigatorMatrix, {
			states: NAVIGATOR_STATES,
			events: NAVIGATOR_EVENTS,
			initial: ['idle'],
			terminal: ['destroyed'],
			guards: buildNavigatorTransitionGuards(),
			time: 'ruled',
		})
		expect(renderMatrixFindings(findings)).toBe('')
	})

	it('covers every value in every declared condition catalog', () => {
		expect(scanMatrixUnlisted(navigatorMatrix, 'from', NAVIGATOR_STATES)).toEqual([])
		expect(scanMatrixUnlisted(navigatorMatrix, 'event', NAVIGATOR_EVENTS)).toEqual([])
		expect(scanMatrixUnlisted(navigatorMatrix, 'guard', NAVIGATOR_GUARDS)).toEqual([])
		expect(scanMatrixUnlisted(navigatorMatrix, 'match', NAVIGATOR_MATCHES)).toEqual([])
		expect(scanMatrixUnlisted(navigatorMatrix, 'source', NAVIGATOR_SOURCES)).toEqual([])
		expect(scanMatrixUnlisted(navigatorMatrix, 'place', NAVIGATOR_PLACES)).toEqual([])
	})

	it('grounds every spoken rationale term in checked condition columns', () => {
		expect(renderMatrixFindings(scanMatrixSpoken(navigatorMatrix, NAVIGATOR_SPOKEN))).toBe('')
	})

	it('catches planted structural, transition, catalog, and rationale faults', () => {
		const transitionOptions = {
			states: NAVIGATOR_STATES,
			events: NAVIGATOR_EVENTS,
			initial: ['idle'],
			terminal: ['destroyed'],
			guards: buildNavigatorTransitionGuards(),
		}
		const missingRow = dropMatrixRow(navigatorMatrix, 'navigator-1')
		expect(scanMatrixTransitions(missingRow, transitionOptions).length).toBeGreaterThan(0)

		const conflicted = appendMatrixConflict(
			navigatorMatrix,
			'navigator-1',
			'to',
			'idle',
			'navigator-9999',
		)
		expect(scanMatrix(conflicted).some((finding) => finding.rule === 'conflict')).toBe(true)

		const deadlocked = [
			'navigator-10',
			'navigator-23',
			'navigator-36',
			'navigator-42',
			'navigator-45',
		].reduce((acc, id) => replaceMatrixOutcome(acc, id, 'to', 'restoring'), navigatorMatrix)
		expect(scanMatrixTransitions(deadlocked, transitionOptions).length).toBeGreaterThan(0)

		const unreachable = ['navigator-32', 'navigator-54', 'navigator-57', 'navigator-58'].reduce(
			(acc, id) => replaceMatrixOutcome(acc, id, 'to', 'listening'),
			navigatorMatrix,
		)
		expect(scanMatrixTransitions(unreachable, transitionOptions).length).toBeGreaterThan(0)

		const omitted = omitMatrixCatalogValue(navigatorMatrix, 'source', 'browser')
		expect(scanMatrixUnlisted(omitted, 'source', NAVIGATOR_SOURCES).length).toBeGreaterThan(0)

		const ungrounded = replaceMatrixWhy(navigatorMatrix, 'navigator-1', 'Commits at its place.')
		expect(scanMatrixSpoken(ungrounded, NAVIGATOR_SPOKEN).length).toBeGreaterThan(0)
	})
})

describe('history driver landing matrix', () => {
	const subjects = buildMatrixSubjects(LANDING_AXES)

	it('passes structural soundness and conflict scans across today and ruled', () => {
		expect(landingMatrix.findings).toEqual([])
		expect(renderMatrixFindings(scanMatrix(landingMatrix))).toBe('')
		expect(scanMatrixConflicts(landingMatrix.rows, 'ruled')).toEqual([])
		expect(scanMatrixConflicts(landingMatrix.rows, 'today')).toEqual([])
	})

	it('covers every value in every declared condition catalog', () => {
		expect(
			Object.entries(LANDING_AXES).flatMap(([column, values]) =>
				scanMatrixUnlisted(landingMatrix, column, values),
			),
		).toEqual([])
	})

	it('answers every combination of its axes with zero idle rows', () => {
		expect(
			['reported', 'ended', 'named'].flatMap((key) =>
				scanMatrixSilent(landingMatrix, subjects, key, 'today'),
			),
		).toEqual([])
		expect(renderMatrixFindings(scanMatrixIdle(landingMatrix, subjects, 'today'))).toBe('')
	})

	it('grounds every spoken rationale term in checked condition columns', () => {
		expect(renderMatrixFindings(scanMatrixSpoken(landingMatrix, LANDING_SPOKEN))).toBe('')
	})

	it('catches planted structural, coverage, catalog, and rationale faults', () => {
		const missing = dropMatrixRow(landingMatrix, 'landing-6')
		expect(scanMatrixSilent(missing, subjects, 'ended', 'today').length).toBeGreaterThan(0)

		const conflicted = appendMatrixConflict(
			landingMatrix,
			'landing-1',
			'reported',
			'reported',
			'landing-9999',
		)
		expect(scanMatrix(conflicted).some((finding) => finding.rule === 'conflict')).toBe(true)

		const omitted = omitMatrixCatalogValue(landingMatrix, 'length', 'changed')
		expect(scanMatrixUnlisted(omitted, 'length', LANDING_AXES.length).length).toBeGreaterThan(0)

		const ungrounded = replaceMatrixWhy(landingMatrix, 'landing-1', 'The length stays the same.')
		expect(scanMatrixSpoken(ungrounded, LANDING_SPOKEN).length).toBeGreaterThan(0)
	})
})

describe('TLA-ts concurrency models', () => {
	it('lists every tracked TLA-ts specification 1:1 with TLA_CASES', () => {
		const names = TLA_CASES.map((entry) => entry.name)
		expect(listTLASpecs(TLA_DIRECTORY)).toStrictEqual(
			names.toSorted((left, right) => left.localeCompare(right, 'en')),
		)
	})

	it.for(TLA_CASES)(
		'verifies $name TLA-ts model and negative controls',
		{ timeout: 60_000 },
		async (entry) => {
			const source = readTLASpec(TLA_DIRECTORY, entry.name)
			expect(renderTLAFindings(scanTLACitations(WORKSPACE_ROOT, entry, source))).toBe('')
			const result = await scanTLA(tla, entry, source)
			expect(renderTLAFindings(result.findings)).toBe('')
			expect(result.distinct).toBeGreaterThan(0)
		},
	)
})
