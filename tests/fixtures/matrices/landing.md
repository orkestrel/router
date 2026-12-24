# Landing

What does the `HistoryDriver` do when the browser shows an entry while the driver is started?

## Reading

- Every condition cell is checked against the evaluated subject; a blank cell matches any value.
- `flight` is `out` from a `restore` that returned `true` to its `settle`.
- `entry` is read from `history.state`. `expected` is the entry `place` names while `flight` is `none`, and an entry the restore can land on while it is `out`. `unnamed` is an entry whose state is `null`.
- `address` compares the address shown with the address of `place`, and at an `expected` entry of a restore with the address of its target.
- `length` is `changed` when `history.length` fell by any size or grew by one since the driver last read it. A growth by more than one is on no row: the entry stays unnamed, which `HistoryDriver.test.ts` pins.
- `stall` is `stalled` after a `restore` made at `place` returned `false` or settled `false`, until the driver reports the return to `place` or `place` changes.
- Every subject has a named `place`. From an unnamed `place`, a landing on another unnamed entry at an equal address is not reported.
- A landing at `place` itself during a restore is not reported, and the restore goes on.
- Every row concludes `reported`, `ended`, and `named` as single positive scalars; `holds` rules apply to both `today` and `ruled`.

## Axes

| column   | part      | from                                                                             |
| -------- | --------- | -------------------------------------------------------------------------------- |
| flight   | condition | `LANDING_AXES` (`none`, `out`)                                                   |
| entry    | condition | `LANDING_AXES` (`expected`, `other index`, `other series`, `unnamed`)            |
| address  | condition | `LANDING_AXES` (`equal`, `different`)                                            |
| length   | condition | `LANDING_AXES` (`same`, `changed`)                                               |
| stall    | condition | `LANDING_AXES` (`clear`, `stalled`)                                              |
| reported | outcome   | Whether the driver emitted `land` (`reported`, `silent`)                         |
| ended    | outcome   | Whether the driver emitted `settle` with `true` (`ended`, `kept`)                |
| named    | outcome   | Whether the driver wrote a `NavigatorEntry` on the entry shown (`named`, `left`) |

## Without a restore

| id        | flight | entry                       | address   | length  | stall   | reported | ended | named | why                                                                | state | today |
| --------- | ------ | --------------------------- | --------- | ------- | ------- | -------- | ----- | ----- | ------------------------------------------------------------------ | ----- | ----- |
| landing-1 | "none" | expected                    | equal     |         | clear   | silent   | kept  | left  | The entry and the address both equal the place.                    | holds |       |
| landing-9 | "none" | expected                    | equal     |         | stalled | silent   | ended | left  | A stalled driver reports that a restore can begin from the place.  | holds |       |
| landing-2 | "none" | expected                    | different |         |         | reported | kept  | left  | A replaced address shows another place on one entry.               | holds |       |
| landing-3 | "none" | other index \| other series |           |         |         | reported | kept  | left  | Another entry is another place, also at an equal address.          | holds |       |
| landing-4 | "none" | unnamed                     |           | same    |         | reported | kept  | left  | A length that stays the same does not show where the entry stands. | holds |       |
| landing-5 | "none" | unnamed                     |           | changed |         | reported | kept  | named | A length that fell or grew by one changed as a link changes it.    | holds |       |

## During a restore

| id        | flight | entry                                  | address   | length | stall | reported | ended | named | why                                                              | state | today |
| --------- | ------ | -------------------------------------- | --------- | ------ | ----- | -------- | ----- | ----- | ---------------------------------------------------------------- | ----- | ----- |
| landing-6 | out    | expected                               | equal     |        |       | silent   | ended | left  | The landing the restore names ends its flight.                   | holds |       |
| landing-7 | out    | expected                               | different |        |       | reported | ended | left  | A replaced address is reported after the flight ends.            | holds |       |
| landing-8 | out    | other index \| other series \| unnamed |           |        |       | reported | kept  | left  | A person reached another entry, and the flight is still pending. | holds |       |
