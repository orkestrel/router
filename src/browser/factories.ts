import type { NavigatorDriverInterface, NavigatorInterface, NavigatorOptions } from './types.js'
import { HistoryDriver } from './drivers/HistoryDriver.js'
import { NavigationDriver } from './drivers/NavigationDriver.js'
import { Navigator } from './Navigator.js'

/**
 * Creates a {@link NavigatorDriverInterface} over the History API, which every host has.
 *
 * @returns A driver that observes nothing until `start()`
 *
 * @example
 * ```ts
 * import { createHistoryDriver } from '@src/browser'
 *
 * const driver = createHistoryDriver()
 * driver.emitter.on('land', (place) => console.log(place.href))
 * driver.start()
 * driver.push(new URL('/tokens', location.href)) // the place written; no `land`
 * ```
 */
export function createHistoryDriver(): NavigatorDriverInterface {
	return new HistoryDriver()
}

/**
 * Creates a {@link NavigatorDriverInterface} over the Navigation API of the browser.
 *
 * @remarks
 * Throws a `ContractError` on a host without `window.navigation`; ask `supportsNavigation` first.
 *
 * @returns A driver that observes nothing until `start()`
 *
 * @example
 * ```ts
 * import { createNavigationDriver } from '@src/browser'
 *
 * const driver = createNavigationDriver()
 * driver.emitter.on('land', (place) => console.log(place.href))
 * driver.start()
 * driver.push(new URL('/tokens', location.href)) // the place written; no `land`
 * ```
 */
export function createNavigationDriver(): NavigatorDriverInterface {
	return new NavigationDriver()
}

/**
 * Creates a {@link NavigatorInterface} — the headless History/hash navigation
 * entity composing one core `Router<Meta>`.
 *
 * @remarks
 * Prefer this over `new Navigator(...)` at call sites that only need the
 * interface.
 *
 * @typeParam Meta - The opaque per-route payload a match carries back
 * @param options - The `routes` to register, the `history` toggle (default
 *   `false`, hash mode), an optional `base` (history mode), an optional
 *   `fallback` path, an optional `guard` hook, opt-in link `intercept`
 *   (history mode), an optional `driver` (default `createHistoryDriver()`), the
 *   `sensitive` case toggle, and the Emitter pattern's `on`/`error` wiring
 * @returns A live {@link NavigatorInterface} handle — call `start()` to begin
 *   dispatching
 *
 * @example
 * ```ts
 * import { createNavigator } from '@src/browser'
 *
 * const navigator = createNavigator({
 * 	routes: [
 * 		{ path: '/users/:id', meta: { title: 'User' } },
 * 		{ path: '/tokens', meta: { title: 'Tokens' } },
 * 	],
 * 	on: { navigate: (match) => (document.title = match.meta.title) },
 * })
 * navigator.start()
 * ```
 */
export function createNavigator<Meta>(options: NavigatorOptions<Meta>): NavigatorInterface<Meta> {
	return new Navigator<Meta>(options)
}
