# The Flightline target range format, version 1

A range file is one JSON object holding **targets** laid out around a
**perch**, plus the **paths** anything that moves drives along. The ladder of
six tiers, the scoring and the counter are the sim's and are the same on every
range — a range file decides *where the targets are*, not what a hit is worth.

The engine is `src/range.js`; the ballistics and the loaded aircraft are
`src/payload.js`. `node test/range_test.js` reads the format and then flies
every tier against it with an autopilot that carries the tier's store, dives,
releases on a predicted impact point and scores what it hits —
which is how a tier that cannot be hit, or a layout too sparse to get
repetitions on, gets caught.

**Nothing in a range file is ever executed.** It is read with `JSON.parse` and
then copied field by field against the tables below: every number is
range-checked and clamped, every string trimmed and length-capped, and only
field names that appear in a table are copied at all — so a `__proto__` key is
simply not a name we look for. Everything changed on the way in is reported.
The worst a bad file can do is fail to load.

---

## The one rule: reps

The complaint this whole thing exists to answer is that FPV combat sims make
you fly a long way for very few attempts. So a range is judged on attempts a
minute, and the layout rules follow from that:

- **Everything inside about 250 m of the perch.** At a 7-inch quad's cruise
  that is fifteen seconds to the far corner.
- **No target more than about 90 m from its neighbour**, so there is always
  one in frame and you never transit.
- **At least four targets live on every tier.** The ladder gets harder by
  shrinking targets, adding weight, adding wind and adding *more* kinds —
  never by taking targets away. An early draft had the top tiers drop the
  pads, and the attempt rate fell from twelve a minute to under two.

`test/range_test.js` checks all three as plain geometry, without an autopilot.

---

## Coordinates

The same datum as a tutorial: **metres from where the pilot stands**.

| | |
|---|---|
| `n` | metres north of the pilot |
| `e` | metres east of the pilot |
| `up` | metres above the ground **under the pilot** |

and every angle is a compass heading in degrees: 0 is north, 90 is east.
Because the datum is the pilot and not the map, a range written for the home
field works unchanged on a terrain map. **Lay a range out to the north** —
nothing should ask a pilot to fly behind the flight line.

---

## The file

```json
{
  "format": "flightline-range/1",
  "id": "my-range",
  "name": "My range",
  "blurb": "What this range is for.",
  "author": "Your name",
  "perch": { "n": 40, "e": 0, "up": 90 },
  "paths": [ [[96, -96], [96, 96], [186, 96], [186, -96]] ],
  "targets": [ ... ]
}
```

| field | rule |
|---|---|
| `format` | **required**, `"flightline-range/1"`. A higher version is refused rather than guessed at. |
| `id` | ≤ 32 characters. |
| `name` | ≤ 60 characters. |
| `blurb` | ≤ 400 characters. |
| `author` | ≤ 60 characters. |
| `perch` | where a run starts, and where an impact run respawns. `up` is 2 … 2000 m, default 60. |
| `paths` | up to 8 closed loops, each 2 … 64 `[n, e]` points. A vehicle drives one. |
| `targets` | 1 … 48. |

A path is a **closed** loop measured once on the way in, so a vehicle's
position is a pure function of the range clock — deterministic, which is what
makes a run repeatable and a test reproducible.

## A target

```json
{ "id": "pad-a", "name": "Near pad", "kind": "pad", "n": 70, "e": -28, "r": 9 }
```

| field | range | default | |
|---|---|---|---|
| `id` | ≤ 32 chars | `t1`, `t2`, … | Duplicates get a suffix. |
| `name` | ≤ 40 chars | from the kind | What the counter says when you hit it. |
| `kind` | see below | `pad` | An unknown kind becomes a `pad`. |
| `n`, `e` | ±4000 m | `0` | Ignored for a `vehicle`, which lives on its path. |
| `up` | 0 … 2000 m | `0` | |
| `r` | 0.3 … 200 m | `6` | The scoring radius at full size. The tier shrinks it. |
| `tier` | 1 … 9 | `1` | Advisory: which rung this target is *meant* for. What actually goes live is the tier's `kinds` list. |

### The five kinds

| kind | what it is | extra fields |
|---|---|---|
| `pad` | a circle on the ground | — |
| `hatch` | a circle up on a roof: smaller, and you cannot see it until you are nearly over it | `up` |
| `window` | a rectangle in a vertical wall. You have to arrive **through the frame**, on its heading | `w`, `h` (0.5 … 60 m), `yawDeg` |
| `trench` | a circle at the bottom of a slot. Only counts if you came down **steeper** than the slot allows | `depth` (0 … 60 m), `steep` (5 … 89°) |
| `vehicle` | a circle driving a closed path at a speed. You have to lead it | `speed` (0 … 60 m/s), `phase` (0 … 1 round the loop), `path` (index into `paths`) |

A `vehicle` on a range with no `paths` becomes a `pad` and says so, rather
than standing still and pretending.

**`window` and `trench` are the geometry axis**: they do not test aim, they
test approach. A store that lands dead centre in a trench after a flat pass is
still a miss, and the counter says *"too flat — 38° into a 50° slot"*.

### How small a tier may make a target

The ladder multiplies every `r` by the tier's `rMul`, but a target is a thing
in the world and a 7-inch quad is 350 mm across. So there are floors:

| kind | smallest radius |
|---|---|
| `pad` | 1.5 m |
| `vehicle` | 1.5 m |
| `trench` | 1.2 m |
| `hatch` | 1.0 m |
| `window` | 0.8 m, and the opening never goes below **1.2 m** each way |

Without those, tier 6 was not hard, it was arithmetic: a one-metre window is
not a target, it is a refusal.

---

## Scoring

A hit's worth is `kind × ring × streak`:

| kind | points | | ring | at | ×  |
|---|---|---|---|---|---|
| `pad` | 100 | | bullseye | within 25% of the radius | 2.0 |
| `hatch` | 150 | | inner | within 60% | 1.4 |
| `trench` | 200 | | hit | within 100% | 1.0 |
| `window` | 250 | | | | |
| `vehicle` | 300 | | | | |

A **streak** adds 10% a hit up to +100%, and a miss resets it and costs a flat
25 points. For a `window` the "radius" is the frame: 0 at the middle of the
opening, 1 at its edge, so it scores like everything else.

A **lap of the range** is every live target hit once; close one and it starts
again, and the lap time goes on the card.

The **card** at the end of a run reports the two numbers that matter —
attempts, and attempts a minute — plus the hit rate, the rings, the best
streak, the laps and the score against the tier's par. Medals are 80%, 55% and
30% of par. Hitting **60% of at least 10 attempts** opens the next tier, as a
latch: a later bad run cannot close it again, and either mode opens it.

---

## The ladder

Six tiers, each turning one new screw, stored in `src/range.js` as `TIERS`.

| | targets | size | store | reticle | wind | par |
|---|---|---|---|---|---|---|
| 1 · Find the release point | pads | 100% | 250 g marker | yes | 0 | 1400 |
| 2 · Carry something | pads | 60% | the frame's own | yes | 0 | 1800 |
| 3 · No reticle | + hatches | 50% | the frame's own | **no** | 3 m/s | 2200 |
| 4 · Leading a vehicle | + vehicles | 50% | the frame's own | no | 4 m/s | 2600 |
| 5 · Geometry | + windows, trenches | 45% | the frame's own | no | 5 m/s | 3000 |
| 6 · Everything, loaded, in the wind | all | 40% | the heaviest the frame lifts | no | 8 m/s | 3400 |

"The frame's own" is chosen from the prop diameter: a 250 g marker under 6
inches, 600 g at 7, 1.5 kg at 10, 3 kg at 13. "The heaviest" is as many of
those as the frame will carry with 1.7:1 static thrust left to fly on — but
only in **drop** mode. In **impact** mode the aircraft is the munition, so it
carries one warhead; a rack of four and a 2:1 thrust-to-weight is not a harder
tier, it is an unflyable one.

---

## The two modes

**Drop.** You carry stores on a rack and release them with `N`, or a
controller button mapped to *Target range: release a store*. The store falls on
its own mass and drag, through the wind, and is scored on where it lands. The
rack refills **in the air on a timer** — two to three seconds, per tier. That
one decision is most of the attempt rate: flying home to rearm would cost
twenty seconds a shot and halve it.

**Impact.** The aircraft is the munition. Fly it into the target and it scores
where it arrived, then respawns at the perch about a second later. It carries
its warhead the whole way in, so it is heavy, it will not stop, and the dive
pullout costs real height.

Both modes feed the same counter, the same rings, the same streak and the same
ladder.

---

## Writing one

There is no in-sim builder yet. Write the JSON by hand or in a chat, and check
it by pointing `test/range_test.js` at it — the format checks and the geometry
checks run against whatever `RNG.read()` returns, and the flown checks will
tell you whether a pilot can keep the attempt rate up on it.

The built-in range is `builtinRange()` at the bottom of `src/range.js`, written
in exactly this format and read through exactly this reader, so nothing it does
is something a file cannot do.
