// ============================================================================
//  `Navigator` — the browser navigation face's public contract (the types.ts source
//  of truth; the impl file holds only the class, every type lives here).
//  Headless History/hash navigation over one core `Router<Meta>`:
//  it registers each route's PATTERN once through the shared matching engine,
//  so `:param` extraction, literal-over-param precedence, and trailing-slash
//  insensitivity all come from the SAME machine the core `Dispatcher` composes
//  (one shared engine, native overrides only for a genuine faster path). There is no `render`/`outlet` —
//  the consumer (vanilla DOM, Vue, React) owns rendering; the `Navigator`
//  resolves, tracks `active`, and emits `navigate`.
//
//  `EmitterHooks` / `EmitterErrorHandler` / `EmitterInterface` are imported as
//  types from `@orkestrel/emitter` and never re-exported — consumers import
//  them directly from the emitter package. `RouteEntry` /
//  `RouterInterface` / `RouterMatch` are imported from `@src/core` — the
//  Navigator composes the SAME registry types the core `Router` and
//  `Dispatcher` use, never a local re-declaration.
// ============================================================================

import type { AbortInterface } from '@orkestrel/abort'
import type { EmitterErrorHandler, EmitterHooks, EmitterInterface } from '@orkestrel/emitter'
import type { RouteEntry, RouterInterface, RouterMatch } from '@src/core'

/**
 * Represents the `Navigator`'s event map — the single `navigate` signal a
 * consumer observes.
 *
 * @typeParam Meta - The opaque per-route payload the resolved match carries
 *
 * @remarks
 * `navigate` fires once per successful resolution (`start`, a landing the driver reports,
 * `navigate()`, link interception) — never for a vetoed or superseded navigation
 * ({@link NavigatorOptions.guard}), and never when a miss's fallback also
 * misses — honest to the one-shared-engine rule: `active` is left `undefined`, nothing emitted.
 * `active` equals the delivered match for every listener of one emission: a `navigate` a
 * listener calls runs after the emission ends, before the outer call returns, or after the end of
 * a restore in flight.
 */
export type NavigatorEventMap<Meta> = {
	readonly navigate: readonly [match: RouterMatch<Meta>]
}

/**
 * Represents the `history.state` a `HistoryDriver` writes on a history entry.
 *
 * @remarks
 * - `index`: the place of the entry in its series, from 0.
 * - `series`: the id of one unbroken count of entries. `start` on an entry that holds none, and a
 *   `push` from one, open a series; each other entry the driver writes carries the series on. Two
 *   indexes compare only inside one series.
 */
export interface NavigatorEntry {
	readonly index: number
	readonly series: string
}

/**
 * Represents one history entry at one address.
 *
 * @remarks
 * - `id`: the driver's name for the entry, or `undefined` for an entry it cannot name.
 * - `href`: the full address the entry shows.
 */
export interface NavigatorPlace {
	readonly id: string | undefined
	readonly href: string
}

/**
 * Represents what a `Navigator` last resolved and the place it resolved it at.
 *
 * @typeParam Meta - The opaque per-route payload the match carries
 *
 * @remarks
 * - `match`: the match `active` reads, or `undefined` when nothing resolved.
 * - `place`: the place a push returned or a landing reported, or the driver's `place` at `start`
 *   and at a hash navigation that kept its entry.
 */
export interface NavigatorRecord<Meta> {
	readonly match: RouterMatch<Meta> | undefined
	readonly place: NavigatorPlace
}

/**
 * Represents the lifecycle state of a `Navigator`.
 *
 * @remarks
 * - `started`: if `true`, the navigator returns to `listening` when the phase ends; if `false`,
 *   to `idle`. A restore that ends while `guarding` is `true` goes to the `guarding` phase first.
 * - `guarding`: if `true`, a landing reported during the restore has its verdict pending; if
 *   `false`, no verdict is pending.
 */
export type NavigatorState =
	| { readonly phase: 'idle' }
	| { readonly phase: 'listening' }
	| { readonly phase: 'guarding'; readonly started: boolean }
	| { readonly phase: 'restoring'; readonly started: boolean; readonly guarding: boolean }
	| { readonly phase: 'destroyed' }

/**
 * Represents one request in the queue of a `Navigator`.
 *
 * @typeParam Meta - The opaque per-route payload a judged match carries
 *
 * @remarks
 * - `navigate`: `url` is the address to push.
 * - `land`: `place` is the place the driver reported.
 * - `judge`: the guard's verdict on `match`. A `URL` as `target` is pushed when `allowed` is
 *   `true`; a {@link NavigatorPlace} is already shown. An aborted `handle` voids the verdict.
 * - `settle`: `landed` is the outcome the driver reported for its restore.
 */
export type NavigatorRequest<Meta> =
	| { readonly operation: 'start' }
	| { readonly operation: 'stop' }
	| { readonly operation: 'destroy' }
	| { readonly operation: 'navigate'; readonly url: URL }
	| { readonly operation: 'land'; readonly place: NavigatorPlace }
	| {
			readonly operation: 'judge'
			readonly allowed: boolean
			readonly match: RouterMatch<Meta>
			readonly target: URL | NavigatorPlace
			readonly handle: AbortInterface
	  }
	| { readonly operation: 'settle'; readonly landed: boolean }

/**
 * Represents the event map of a {@link NavigatorDriverInterface}.
 *
 * @remarks
 * - `land`: the browser shows `place`.
 * - `settle`: a restore ended; `landed` is `false` when it reached nothing. A `true` can also
 *   arrive with no restore in flight, when the browser shows `place` again after a `restore` made
 *   there returned `false` or settled `false`: a restore can begin.
 */
export type NavigatorDriverEventMap = {
	readonly land: readonly [place: NavigatorPlace]
	readonly settle: readonly [landed: boolean]
}

/**
 * Represents the contract between a `Navigator` and the browser history it writes, restores, and
 * observes.
 */
export interface NavigatorDriverInterface {
	/**
	 * Holds the observable surface for {@link NavigatorDriverEventMap}.
	 *
	 * @remarks
	 * `land` and `settle` arrive in the order the browser showed the places. With no restore in
	 * flight, a landing equal to `place`, as after the driver's own write, reports no `land`. The
	 * landing that ends a restore, on the entry and at the address restored, reports `settle` and no
	 * `land`; a restore that lands elsewhere, or on an entry whose name a consumer's state replaced,
	 * can report `land`. A landing equal to `place` after a `restore` made there returned `false` or
	 * settled `false` can report `settle` with `true`.
	 */
	readonly emitter: EmitterInterface<NavigatorDriverEventMap>
	/**
	 * Holds the last place written, restored, or reported while started, and the live place while
	 * stopped.
	 */
	readonly place: NavigatorPlace
	/** Begins observing the browser. */
	start(): void
	/**
	 * Pushes an entry at `url`.
	 *
	 * @returns The place written, also when a consumer wrote again inside the write, or
	 * `undefined` when nothing was written
	 *
	 * @remarks
	 * `place` holds the address being written before the write begins, and the `id` of the entry as
	 * soon as the driver has it. When the live place is still the one before the call, nothing was
	 * written and `place` reverts.
	 */
	push(url: URL): NavigatorPlace | undefined
	/**
	 * Begins one traversal to `place`; one runs at a time.
	 *
	 * @returns True if the traversal began; false when `place` is not reachable, or while the browser
	 * shows an entry other than the one the driver's own `place` names
	 *
	 * @remarks
	 * Each `true` ends in exactly one `settle`, unless `destroy` comes first. An own landing whose
	 * live address differs from the target reports `settle`, then `land`. An entry a consumer pushed
	 * and the driver did not report stays shown. After a `false`, or a `settle` with `false`, the
	 * return to the driver's `place` can report `settle` with `true`.
	 */
	restore(place: NavigatorPlace): boolean
	/** Stops reporting `land`; a restore in flight still reports its `settle`. */
	stop(): void
	/** Stops observing the browser and tears down the emitter; nothing is reported after it. */
	destroy(): void
}

/**
 * Represents the options for `createNavigator` — the `routes` to dispatch between, the
 * navigation substrate, the optional guard hook, and the Emitter pattern's
 * wiring.
 *
 * @typeParam Meta - The opaque payload each route may carry
 *
 * @remarks
 * - `routes` — the route entries to register once with the shared core
 *   `Router` (each `path` compiled once); specificity decides precedence (tier,
 *   then literal length), and registration order decides only a remaining tie.
 * - `history` — `false` (default, hash mode: the path is the `#/…` of the address, zero
 *   server configuration) or `true` (history mode: the path is `location.pathname`). The
 *   events the `driver` observes are the same in both modes.
 * - `base` — a history-mode path prefix stripped from `location.pathname`
 *   before matching, and prepended when navigating (`navigate`, link
 *   interception). It is compared in the encoded form `location.pathname`
 *   carries, and a location outside it resolves the `fallback`. Ignored unless
 *   `history` is set.
 * - `fallback` — the route PATTERN to resolve when the current location
 *   matches NOTHING. Omitted ⇒ the first route's path. A `fallback` that
 *   itself matches no registered route leaves `active` `undefined` and emits
 *   nothing — honest to the one-shared-engine rule: no phantom match is fabricated.
 * - `guard` — `(to, from, signal) => boolean | Promise<boolean>`, called
 *   before a navigation commits; a `false`/rejected verdict, or one arriving
 *   after the navigation was SUPERSEDED (`signal.aborted`), is discarded —
 *   `active` stays unchanged and nothing is emitted. `navigate` and an
 *   intercepted link ask the guard before the URL moves, so a vetoed `navigate`
 *   writes no address. `start`, and each landing the `driver` reports except
 *   one at the entry and address the navigator already recorded, ask
 *   it one time for the location shown, when that matches a route or the
 *   `fallback`. After a veto there, the navigator asks the `driver` to
 *   restore the entry `active` describes. Where the driver cannot, the refused
 *   location stays shown for the consumer to reconcile with `active`. `signal`
 *   fires when a NEWER navigation starts (or on `stop`/`destroy`), so a slow
 *   async guard can cancel its own work off it. A throw routes to the `error`
 *   handler described later in this list and vetoes the navigation.
 * - `intercept` — opt-in same-origin `<a>` click interception (history mode
 *   only): a plain left-click on a same-origin link inside `base` with no
 *   modifier keys, no `target` but `_self`, and no `download` attribute is
 *   intercepted into `navigate`; a link outside `base` navigates natively.
 * - `driver` — the {@link NavigatorDriverInterface} the navigator writes, restores, and observes
 *   history through. Omitted ⇒ `createHistoryDriver()`, on every host; `createNavigationDriver()`
 *   needs a host where `supportsNavigation()` is `true`. One driver serves one navigator and is
 *   destroyed with it.
 * - `sensitive` — forwarded to the underlying `Router` (default `true`).
 * - `on` — initial `NavigatorEventMap` listeners (the Emitter pattern's
 *   similar-surface pin).
 * - `error` — the emitter's listener-error handler; ALSO the
 *   handler a thrown {@link guard} routes to (the Navigator's own pipeline,
 *   not a listener throw, so it is surfaced through the same channel). A write
 *   the browser refuses after an allowed verdict reaches it as a guard throw
 *   does, and commits nothing. Omitted ⇒ both are silent.
 */
export interface NavigatorOptions<Meta> {
	readonly routes: ReadonlyArray<RouteEntry<Meta>>
	readonly history?: boolean
	readonly base?: string
	readonly fallback?: string
	readonly guard?: (
		to: RouterMatch<Meta>,
		from: RouterMatch<Meta> | undefined,
		signal: AbortSignal,
	) => boolean | Promise<boolean>
	readonly intercept?: boolean
	readonly driver?: NavigatorDriverInterface
	readonly sensitive?: boolean
	readonly on?: EmitterHooks<NavigatorEventMap<Meta>>
	readonly error?: EmitterErrorHandler
}

/**
 * Represents the headless History/hash navigation entity contract (the
 * behavioral-interface role for the one-class-per-file `Navigator`). Composes a core
 * `Router<Meta>`, resolves the current location on `start()` and on every subsequent
 * navigation event, tracks `active`, and emits `navigate` through the
 * {@link EmitterInterface}.
 *
 * @typeParam Meta - The opaque per-route payload a match carries back
 *
 * @remarks
 * Rendering stays outside this contract: a consumer subscribes to `navigate` and
 * renders whatever the resolved match names.
 */
export interface NavigatorInterface<Meta> {
	/**
	 * Holds the underlying registry, exposed readonly for introspection — the same
	 * object the routes were registered on.
	 */
	readonly router: RouterInterface<Meta>
	/** Holds the observable surface for {@link NavigatorEventMap}. */
	readonly emitter: EmitterInterface<NavigatorEventMap<Meta>>
	/**
	 * Holds the resolved {@link RouterMatch}, or `undefined` before the first resolve
	 * and whenever a miss's fallback also misses.
	 */
	readonly active: RouterMatch<Meta> | undefined
	/**
	 * Begins listening and resolves the current location — idempotent, so a second call
	 * resolves nothing.
	 *
	 * @remarks
	 * Both modes start the driver; history mode with `intercept` also binds same-origin link
	 * interception. The default driver replaces the `history.state` of an entry that holds no
	 * {@link NavigatorEntry} with one at `index` 0 in a `series` of its own. A call made while a
	 * restore is in flight resolves after the restore ends. After `destroy`, it does nothing.
	 */
	start(): void
	/** Stops listening and aborts any pending guard — idempotent. */
	stop(): void
	/**
	 * Navigates programmatically — runs the guard, then pushes the entry (`#path` in hash
	 * mode, the `base`-joined path in history mode) and commits.
	 *
	 * @remarks
	 * A push a consumer prevents commits nothing. Under the default driver the pushed entry's
	 * `history.state` is a {@link NavigatorEntry} in the current entry's `series`, one past its
	 * `index`, or at `index` 0 of another `series` when the current entry holds none. A hash
	 * navigation to the hash the location shows keeps its entry when the driver's `place` holds the
	 * address shown, and pushes one otherwise. A history-mode path that resolves on another
	 * origin throws a `ContractError` coded `pattern`. A call made while a restore is in flight waits
	 * for the restore to end. After `destroy`, it does nothing.
	 */
	navigate(path: string): void
	/** Stops listening, aborts any pending guard, and tears down the emitter. */
	destroy(): void
}
