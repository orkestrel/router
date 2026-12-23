# Navigator

How does the browser `Navigator` transition across start, stop, guarded navigation, browser arrival, history restore, and teardown?

## Reading

- Every condition cell is checked against the evaluated subject; a blank cell matches any value.
- `from` and `to` name the lifecycle state of a `Navigator` instance; `destroyed` is terminal.
- `guard`, `match`, `source`, and `indexed` constrain navigation, arrival, and verdict transitions; blank cells apply across all values of that axis.
- `indexed` means the landed entry holds an index in the series of the active entry; `unindexed` covers an entry of another series and an entry the navigator did not write.
- `arrival` covers a landing on the active entry too, and it resolves by the `listening` and `guarding` rows. From `restoring`, `arrival` is the landing of the restore; an arrival at another entry there resolves by the `listening` rows.
- Stated limit in hash mode: a traversal between two entries with one hash fires no `hashchange`, so it is no `arrival`. A restore between two such entries reports no landing, and `restoring` lasts until the next arrival, push, or stop.
- Every row concludes `to`, `committed`, and `restored` as single positive scalars; `holds` rules apply to both `today` and `ruled`.

## Axes

| column    | part      | from                                                                                                                   |
| --------- | --------- | ---------------------------------------------------------------------------------------------------------------------- |
| from      | condition | `NAVIGATOR_STATES` (`idle`, `idle-guarding`, `listening`, `guarding`, `restoring`, `destroyed`)                        |
| event     | condition | `NAVIGATOR_EVENTS` (`start`, `stop`, `navigate`, `arrival`, `verdict-allow`, `verdict-veto`, `guard-throw`, `destroy`) |
| guard     | condition | `NAVIGATOR_GUARDS` (`unguarded`, `async`)                                                                              |
| match     | condition | `NAVIGATOR_MATCHES` (`hit`, `miss`)                                                                                    |
| source    | condition | `NAVIGATOR_SOURCES` (`request`, `browser`)                                                                             |
| indexed   | condition | `NAVIGATOR_INDEXED` (`indexed`, `unindexed`)                                                                           |
| to        | outcome   | Next lifecycle state in `NAVIGATOR_STATES`                                                                             |
| committed | outcome   | Whether `active` updated and `navigate` emitted (`committed`, `unchanged`)                                             |
| restored  | outcome   | Whether `history.go` started a restore to the active entry (`restored`, `stayed`)                                      |

## Start and stop lifecycle

| id           | from                                                                     | event                                                                                | guard     | match | source | indexed | to            | committed | restored | why                                                                    | state | today |
| ------------ | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ | --------- | ----- | ------ | ------- | ------------- | --------- | -------- | ---------------------------------------------------------------------- | ----- | ----- |
| navigator-1  | idle \| idle-guarding                                                    | start                                                                                | unguarded | hit   |        |         | listening     | committed | stayed   | Starting without a guard on a hit commits and listens.                 | holds |       |
| navigator-2  | idle \| idle-guarding                                                    | start                                                                                |           | miss  |        |         | listening     | unchanged | stayed   | Starting on a total miss clears active and listens.                    | holds |       |
| navigator-3  | idle \| idle-guarding                                                    | start                                                                                | async     | hit   |        |         | guarding      | unchanged | stayed   | Starting with an async guard on a hit enters guarding.                 | holds |       |
| navigator-4  | listening                                                                | start                                                                                |           |       |        |         | listening     | unchanged | stayed   | Starting while already listening is a no-op.                           | holds |       |
| navigator-5  | guarding                                                                 | start                                                                                |           |       |        |         | guarding      | unchanged | stayed   | Starting while guarding is a no-op.                                    | holds |       |
| navigator-6  | restoring                                                                | start                                                                                |           |       |        |         | restoring     | unchanged | stayed   | Starting while restoring is a no-op.                                   | holds |       |
| navigator-7  | idle                                                                     | stop                                                                                 |           |       |        |         | idle          | unchanged | stayed   | Stopping while idle is a no-op.                                        | holds |       |
| navigator-8  | idle-guarding                                                            | stop                                                                                 |           |       |        |         | idle-guarding | unchanged | stayed   | Stopping before start leaves an unstarted pending guard intact.        | holds |       |
| navigator-9  | listening \| guarding \| restoring                                       | stop                                                                                 |           |       |        |         | idle          | unchanged | stayed   | Stopping an active navigator removes listeners, supersedes, and idles. | holds |       |
| navigator-10 | idle \| idle-guarding \| listening \| guarding \| restoring \| destroyed | destroy                                                                              |           |       |        |         | destroyed     | unchanged | stayed   | Destroying any state enters terminal destroyed.                        | holds |       |
| navigator-11 | destroyed                                                                | start \| stop \| navigate \| arrival \| verdict-allow \| verdict-veto \| guard-throw |           |       |        |         | destroyed     | unchanged | stayed   | Every operation after destroyed stays destroyed.                       | holds |       |

## Programmatic navigate

| id           | from                               | event    | guard     | match | source | indexed | to            | committed | restored | why                                                                       | state | today |
| ------------ | ---------------------------------- | -------- | --------- | ----- | ------ | ------- | ------------- | --------- | -------- | ------------------------------------------------------------------------- | ----- | ----- |
| navigator-12 | idle \| idle-guarding              | navigate | unguarded | hit   |        |         | idle          | committed | stayed   | Navigating unstarted without a guard on a hit commits and stays idle.     | holds |       |
| navigator-13 | idle \| idle-guarding              | navigate |           | miss  |        |         | idle          | unchanged | stayed   | Navigating unstarted on a miss clears active and stays idle.              | holds |       |
| navigator-14 | idle \| idle-guarding              | navigate | async     | hit   |        |         | idle-guarding | unchanged | stayed   | Navigating unstarted with an async guard on a hit enters idle-guarding.   | holds |       |
| navigator-15 | listening \| guarding \| restoring | navigate | unguarded | hit   |        |         | listening     | committed | stayed   | Navigating started without a guard on a hit commits and listens.          | holds |       |
| navigator-16 | listening \| guarding \| restoring | navigate |           | miss  |        |         | listening     | unchanged | stayed   | Navigating started on a miss clears active and listens.                   | holds |       |
| navigator-17 | listening \| guarding \| restoring | navigate | async     | hit   |        |         | guarding      | unchanged | stayed   | Navigating started with an async guard on a hit supersedes into guarding. | holds |       |

## Browser arrival

| id           | from                  | event   | guard     | match | source | indexed | to            | committed | restored | why                                                                      | state | today |
| ------------ | --------------------- | ------- | --------- | ----- | ------ | ------- | ------------- | --------- | -------- | ------------------------------------------------------------------------ | ----- | ----- |
| navigator-18 | idle                  | arrival |           |       |        |         | idle          | unchanged | stayed   | Browser arrival while idle is ignored without a bound listener.          | holds |       |
| navigator-19 | idle-guarding         | arrival |           |       |        |         | idle-guarding | unchanged | stayed   | Browser arrival while idle-guarding is ignored without a bound listener. | holds |       |
| navigator-20 | listening \| guarding | arrival | unguarded | hit   |        |         | listening     | committed | stayed   | Browser arrival without a guard on a hit commits and listens.            | holds |       |
| navigator-21 | listening \| guarding | arrival |           | miss  |        |         | listening     | unchanged | stayed   | Browser arrival on a miss clears active and listens.                     | holds |       |
| navigator-22 | listening \| guarding | arrival | async     | hit   |        |         | guarding      | unchanged | stayed   | Browser arrival with an async guard on a hit enters guarding.            | holds |       |
| navigator-23 | restoring             | arrival |           |       |        |         | listening     | unchanged | stayed   | Browser arrival landing a restore clears restoring without committing.   | holds |       |

## Guard verdicts

| id           | from          | event                                        | guard | match | source  | indexed   | to        | committed | restored | why                                                                     | state | today |
| ------------ | ------------- | -------------------------------------------- | ----- | ----- | ------- | --------- | --------- | --------- | -------- | ----------------------------------------------------------------------- | ----- | ----- |
| navigator-24 | idle          | verdict-allow \| verdict-veto \| guard-throw |       |       |         |           | idle      | unchanged | stayed   | Verdicts while idle have no pending guard to resolve.                   | holds |       |
| navigator-25 | listening     | verdict-allow \| verdict-veto \| guard-throw |       |       |         |           | listening | unchanged | stayed   | Verdicts while listening have no pending guard to resolve.              | holds |       |
| navigator-26 | restoring     | verdict-allow \| verdict-veto \| guard-throw |       |       |         |           | restoring | unchanged | stayed   | Verdicts while restoring have no pending guard to resolve.              | holds |       |
| navigator-27 | idle-guarding | verdict-allow                                |       |       |         |           | idle      | committed | stayed   | Allowing an unstarted pending guard commits and returns to idle.        | holds |       |
| navigator-28 | idle-guarding | verdict-veto \| guard-throw                  |       |       |         |           | idle      | unchanged | stayed   | Vetoing or throwing an unstarted guard discards it and returns to idle. | holds |       |
| navigator-29 | guarding      | verdict-allow                                |       |       |         |           | listening | committed | stayed   | Allowing a started pending guard commits and returns to listening.      | holds |       |
| navigator-30 | guarding      | verdict-veto \| guard-throw                  |       |       | request |           | listening | unchanged | stayed   | Vetoing or throwing a request guard leaves URL unchanged and listens.   | holds |       |
| navigator-31 | guarding      | verdict-veto \| guard-throw                  |       |       | browser | unindexed | listening | unchanged | stayed   | Vetoing an unindexed browser arrival leaves location and listens.       | holds |       |
| navigator-32 | guarding      | verdict-veto \| guard-throw                  |       |       | browser | indexed   | restoring | unchanged | restored | Vetoing an indexed browser arrival starts history restore.              | holds |       |
