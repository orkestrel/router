# Router

How do the core `Router` and `Dispatcher` transition across registration, clearing, teardown, and multi-axis HTTP dispatch?

## Reading

- Every condition cell is checked against the evaluated subject; a blank cell matches any value.
- `from` and `to` name the lifecycle state of the `Dispatcher` and its `Router` before and after an operation; `destroyed` is terminal.
- `event` names the operation invoked; `method`, `match`, `responder`, `abort`, and `handler` constrain `dispatch` operations and remain blank on lifecycle-only rows.
- Every row concludes `to`, `status`, `emitted`, `cancelled`, and `allow` as single positive scalars; `holds` rules apply to both `today` and `ruled`.

## Axes

| column    | part      | from                                                                                            |
| --------- | --------- | ----------------------------------------------------------------------------------------------- |
| from      | condition | `ROUTER_STATES` (`empty`, `populated`, `cleared`, `destroyed`)                                  |
| event     | condition | `ROUTER_EVENTS` (`add`, `group-add`, `add-invalid`, `clear`, `dispatch`, `destroy`)             |
| method    | condition | `ROUTER_METHODS` (`GET`, `HEAD`, `OPTIONS`, `DELETE`, `PURGE`)                                  |
| match     | condition | `ROUTER_MATCHES` (`exact`, `get-only`, `other-method`, `unmatched`)                             |
| responder | condition | `ROUTER_RESPONDERS` (`default`, `custom`)                                                       |
| abort     | condition | `ROUTER_ABORTS` (`fresh`, `aborted`)                                                            |
| handler   | condition | `ROUTER_HANDLERS` (`ok`, `throws`)                                                              |
| to        | outcome   | Next lifecycle state in `ROUTER_STATES`                                                         |
| status    | outcome   | Operation outcome (`applied`, `refused`, `200`, `204`, `404`, `405`, `499`, `custom`, `thrown`) |
| emitted   | outcome   | Emitter event fired (`silent`, `match`, `miss`)                                                 |
| cancelled | outcome   | Whether an auto-HEAD answer cancelled the GET body (`cancelled`, `kept`)                        |
| allow     | outcome   | Whether the response carries an `Allow` header (`present`, `absent`)                            |

## Lifecycle transitions

| id        | from                                       | event                     | method | match | responder | abort | handler | to        | status  | emitted | cancelled | allow  | why                                                               | state | today |
| --------- | ------------------------------------------ | ------------------------- | ------ | ----- | --------- | ----- | ------- | --------- | ------- | ------- | --------- | ------ | ----------------------------------------------------------------- | ----- | ----- |
| router-1  | empty \| cleared \| populated              | add                       |        |       |           |       |         | populated | applied | silent  | kept      | absent | Adding a valid route populates the router.                        | holds |       |
| router-2  | empty \| cleared \| populated              | group-add                 |        |       |           |       |         | populated | applied | silent  | kept      | absent | Adding a valid grouped route populates the router.                | holds |       |
| router-3  | empty                                      | add-invalid               |        |       |           |       |         | empty     | refused | silent  | kept      | absent | An invalid registration is refused and keeps empty unchanged.     | holds |       |
| router-4  | populated                                  | add-invalid               |        |       |           |       |         | populated | refused | silent  | kept      | absent | An invalid registration is refused and keeps populated unchanged. | holds |       |
| router-5  | cleared                                    | add-invalid               |        |       |           |       |         | cleared   | refused | silent  | kept      | absent | An invalid registration is refused and keeps cleared unchanged.   | holds |       |
| router-6  | empty                                      | clear                     |        |       |           |       |         | empty     | applied | silent  | kept      | absent | Clearing an empty router keeps empty.                             | holds |       |
| router-7  | populated \| cleared                       | clear                     |        |       |           |       |         | cleared   | applied | silent  | kept      | absent | Clearing a populated or cleared router yields cleared.            | holds |       |
| router-8  | empty \| populated \| cleared \| destroyed | destroy                   |        |       |           |       |         | destroyed | applied | silent  | kept      | absent | Destroying any state enters terminal destroyed.                   | holds |       |
| router-9  | destroyed                                  | add \| group-add \| clear |        |       |           |       |         | destroyed | applied | silent  | kept      | absent | Lifecycle writes after destroyed remain destroyed.                | holds |       |
| router-10 | destroyed                                  | add-invalid               |        |       |           |       |         | destroyed | refused | silent  | kept      | absent | An invalid registration after destroyed stays destroyed.          | holds |       |

## Dispatch from empty or cleared

| id        | from    | event    | method | match | responder | abort | handler | to      | status | emitted | cancelled | allow  | why                                                                   | state | today |
| --------- | ------- | -------- | ------ | ----- | --------- | ----- | ------- | ------- | ------ | ------- | --------- | ------ | --------------------------------------------------------------------- | ----- | ----- |
| router-11 | empty   | dispatch |        |       | default   |       |         | empty   | 404    | miss    | kept      | absent | Dispatching from empty with default responder misses with 404.        | holds |       |
| router-12 | empty   | dispatch |        |       | custom    |       |         | empty   | custom | miss    | kept      | absent | Dispatching from empty with custom responder returns custom status.   | holds |       |
| router-13 | cleared | dispatch |        |       | default   |       |         | cleared | 404    | miss    | kept      | absent | Dispatching from cleared with default responder misses with 404.      | holds |       |
| router-14 | cleared | dispatch |        |       | custom    |       |         | cleared | custom | miss    | kept      | absent | Dispatching from cleared with custom responder returns custom status. | holds |       |

## Dispatch from populated

| id        | from      | event    | method                           | match                    | responder | abort   | handler | to        | status | emitted | cancelled | allow   | why                                                                                          | state | today |
| --------- | --------- | -------- | -------------------------------- | ------------------------ | --------- | ------- | ------- | --------- | ------ | ------- | --------- | ------- | -------------------------------------------------------------------------------------------- | ----- | ----- |
| router-15 | populated | dispatch | GET \| HEAD \| OPTIONS \| DELETE | exact                    |           | fresh   | ok      | populated | 200    | match   | kept      | absent  | An exact match with fresh signal returns 200 and emits match.                                | holds |       |
| router-16 | populated | dispatch | GET \| HEAD \| OPTIONS \| DELETE | exact                    |           | aborted | ok      | populated | 499    | match   | kept      | absent  | An exact match with an aborted signal observes abort and returns 499.                        | holds |       |
| router-17 | populated | dispatch | GET \| HEAD \| OPTIONS \| DELETE | exact                    |           |         | throws  | populated | thrown | match   | kept      | absent  | An exact match whose handler throws propagates after emitting match.                         | holds |       |
| router-18 | populated | dispatch | HEAD                             | get-only                 |           | fresh   | ok      | populated | 200    | match   | cancelled | absent  | An auto-HEAD match with fresh signal runs GET, cancels its body, and returns 200.            | holds |       |
| router-19 | populated | dispatch | HEAD                             | get-only                 |           | aborted | ok      | populated | 499    | match   | cancelled | absent  | An auto-HEAD match with an aborted signal observes abort, cancels its body, and returns 499. | holds |       |
| router-20 | populated | dispatch | HEAD                             | get-only                 |           |         | throws  | populated | thrown | match   | kept      | absent  | An auto-HEAD match whose handler throws propagates after emitting match.                     | holds |       |
| router-21 | populated | dispatch | OPTIONS                          | get-only \| other-method |           |         |         | populated | 204    | match   | kept      | present | An auto-OPTIONS match returns 204 with Allow header and emits match.                         | holds |       |
| router-22 | populated | dispatch | DELETE \| PURGE                  | get-only                 | default   |         |         | populated | 405    | miss    | kept      | present | A GET-only path miss by DELETE or PURGE with default responder returns 405 and Allow.        | holds |       |
| router-23 | populated | dispatch | DELETE \| PURGE                  | get-only                 | custom    |         |         | populated | custom | miss    | kept      | absent  | A GET-only path miss by DELETE or PURGE with custom responder returns custom status.         | holds |       |
| router-24 | populated | dispatch | GET \| HEAD \| DELETE \| PURGE   | other-method             | default   |         |         | populated | 405    | miss    | kept      | present | An unmethoded path hit with default responder returns 405 with Allow header.                 | holds |       |
| router-25 | populated | dispatch | GET \| HEAD \| DELETE \| PURGE   | other-method             | custom    |         |         | populated | custom | miss    | kept      | absent  | An unmethoded path hit with custom responder returns custom status.                          | holds |       |
| router-26 | populated | dispatch |                                  | unmatched                | default   |         |         | populated | 404    | miss    | kept      | absent  | An unmatched path with default responder misses with 404.                                    | holds |       |
| router-27 | populated | dispatch |                                  | unmatched                | custom    |         |         | populated | custom | miss    | kept      | absent  | An unmatched path with custom responder misses with custom status.                           | holds |       |

## Dispatch from destroyed

| id        | from      | event    | method                           | match                    | responder | abort   | handler | to        | status | emitted | cancelled | allow   | why                                                                                                   | state | today |
| --------- | --------- | -------- | -------------------------------- | ------------------------ | --------- | ------- | ------- | --------- | ------ | ------- | --------- | ------- | ----------------------------------------------------------------------------------------------------- | ----- | ----- |
| router-28 | destroyed | dispatch | GET \| HEAD \| OPTIONS \| DELETE | exact                    |           | fresh   | ok      | destroyed | 200    | silent  | kept      | absent  | An exact match after destroyed returns 200 and remains silent.                                        | holds |       |
| router-29 | destroyed | dispatch | GET \| HEAD \| OPTIONS \| DELETE | exact                    |           | aborted | ok      | destroyed | 499    | silent  | kept      | absent  | An exact match with an aborted signal after destroyed returns 499 and remains silent.                 | holds |       |
| router-30 | destroyed | dispatch | GET \| HEAD \| OPTIONS \| DELETE | exact                    |           |         | throws  | destroyed | thrown | silent  | kept      | absent  | An exact match whose handler throws after destroyed propagates and remains silent.                    | holds |       |
| router-31 | destroyed | dispatch | HEAD                             | get-only                 |           | fresh   | ok      | destroyed | 200    | silent  | cancelled | absent  | An auto-HEAD match after destroyed cancels its body, returns 200, and remains silent.                 | holds |       |
| router-32 | destroyed | dispatch | HEAD                             | get-only                 |           | aborted | ok      | destroyed | 499    | silent  | cancelled | absent  | An auto-HEAD match with an aborted signal after destroyed cancels its body and returns 499.           | holds |       |
| router-33 | destroyed | dispatch | HEAD                             | get-only                 |           |         | throws  | destroyed | thrown | silent  | kept      | absent  | An auto-HEAD match whose handler throws after destroyed propagates and remains silent.                | holds |       |
| router-34 | destroyed | dispatch | OPTIONS                          | get-only \| other-method |           |         |         | destroyed | 204    | silent  | kept      | present | An auto-OPTIONS match after destroyed returns 204 with Allow header and remains silent.               | holds |       |
| router-35 | destroyed | dispatch | DELETE \| PURGE                  | get-only                 | default   |         |         | destroyed | 405    | silent  | kept      | present | A GET-only path miss by DELETE or PURGE after destroyed with default responder returns 405 and Allow. | holds |       |
| router-36 | destroyed | dispatch | DELETE \| PURGE                  | get-only                 | custom    |         |         | destroyed | custom | silent  | kept      | absent  | A GET-only path miss by DELETE or PURGE after destroyed with custom responder returns custom status.  | holds |       |
| router-37 | destroyed | dispatch | GET \| HEAD \| DELETE \| PURGE   | other-method             | default   |         |         | destroyed | 405    | silent  | kept      | present | An unmethoded path hit after destroyed with default responder returns 405 with Allow header.          | holds |       |
| router-38 | destroyed | dispatch | GET \| HEAD \| DELETE \| PURGE   | other-method             | custom    |         |         | destroyed | custom | silent  | kept      | absent  | An unmethoded path hit after destroyed with custom responder returns custom status.                   | holds |       |
| router-39 | destroyed | dispatch |                                  | unmatched                | default   |         |         | destroyed | 404    | silent  | kept      | absent  | An unmatched path after destroyed with default responder returns 404 and remains silent.              | holds |       |
| router-40 | destroyed | dispatch |                                  | unmatched                | custom    |         |         | destroyed | custom | silent  | kept      | absent  | An unmatched path after destroyed with custom responder returns custom status and remains silent.     | holds |       |
