/* =====================================================================
   Flightline target range — the targets, the hit, the counter, the ladder.

   This exists because of one complaint about every FPV combat sim: they
   make you fly a long way for very few attempts. So the range is built
   around reps and nothing else. Everything is inside 250 m of the pilot,
   there is always a target in frame, you rearm in the air on a timer
   instead of flying home, and the run is a clock you work against rather
   than a course you complete. A two-minute run on tier 1 is twenty-odd
   releases. Flying out to one target and back would be three.

   Two ways to hit something, the same counter behind both:

     drop     you release a store and the ballistics decide where it
              lands (src/payload.js). Scored on how far from the middle
              it landed, so the skill is the release point
     impact   you fly the aircraft into the target. Scored on where the
              aircraft was when it got there, then it respawns at the
              perch about a second later so the next run starts at once

   Five kinds of target, which are the four difficulty axes made concrete:

     pad      a circle on the ground. Shrinks tier by tier
     hatch    a small circle up on a roof — a smaller target, and one you
              cannot see until you are nearly over it
     window   a rectangle in a vertical wall. You have to arrive on a
              heading, through the frame, which makes the approach the
              problem instead of the aim
     trench   a circle at the bottom of a slot. Only counts if you came
              down steeper than the slot allows, so a flat pass that
              lands dead centre is still a miss
     vehicle  a circle driving a closed path at a speed. You have to lead
              it, with an aircraft that does not stop quickly

   The engine is a pure function of a snapshot — no DOM, no renderer, no
   physics — in the same shape src/tutorial.js takes, so it runs the same
   in the browser and under node, and test/range_test.js flies the whole
   ladder against it.

   Coordinates are the tutorial format's: metres from where the pilot
   stands, `n` north, `e` east, `up` above the ground under the pilot, and
   every angle a compass heading. A range written for the home field
   therefore works unchanged on a terrain map.

   Nothing in a range file is ever executed. It is read with JSON.parse
   and copied field by field against the tables in docs/range-format.md:
   every number is range-checked, every string capped, and only field
   names that appear in a table are copied at all.
   ===================================================================== */
const RNG = (function (FL, PAY) {
  'use strict';
  const FORMAT = 1;
  const D2R = Math.PI / 180, R2D = 180 / Math.PI;
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const round = (x, n) => { const k = Math.pow(10, n || 0); return Math.round(x * k) / k; };
  const clean = (s, max) => String(s).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

  /* ---------------- scoring constants ----------------
     Kept here, named, and quoted in the docs, so a score means the same
     thing on every range and two runs can be compared. */
  const KIND_PTS = { pad: 100, hatch: 150, trench: 200, window: 250, vehicle: 300 };
  const RING = [
    { id: 'bull', at: 0.25, mul: 2.0, name: 'BULLSEYE' },
    { id: 'inner', at: 0.6, mul: 1.4, name: 'INNER' },
    { id: 'hit', at: 1.0, mul: 1.0, name: 'HIT' },
  ];
  const STREAK_STEP = 0.1, STREAK_CAP = 10; // +10% a hit, up to +100%
  const MISS_COST = 25;
  const MEDALS = { gold: 0.8, silver: 0.55, bronze: 0.3 }; // fraction of the tier's par score
  const UNLOCK_RATE = 0.6, UNLOCK_SHOTS = 10; // what opens the next tier

  /* ---------------- the ladder ----------------
     Six tiers, and each one turns exactly one new screw so you can tell
     what got harder. `rMul` shrinks every target, `store` is what you
     carry, `kinds` is what counts, `reticle` is whether the sim draws
     the predicted impact point, `wind` is the wind it asks for, and
     `par` is the score a good run makes — what the medals measure.

     The kinds are **cumulative**: a tier never takes a target away. An
     earlier draft had tier 5 drop the pads so that only the hard
     geometry counted, and test/range_test.js caught what that does —
     the attempt rate fell from twelve a minute to under two, because
     most of the range had stopped being worth shooting at. Reps are the
     product here, so difficulty is only ever allowed to come from
     smaller targets, heavier stores, more wind and harder *additional*
     targets. The hard kinds are worth two and a half to three times a
     pad instead (KIND_PTS), so working them is a choice you make
     against the clock rather than one the tier makes for you. */
  const TIERS = [
    {
      id: 't1', name: '1 · Find the release point', rMul: 1.0, store: 'marker', kinds: ['pad'],
      reticle: true, wind: 0, par: 1400, rearm: 2,
      blurb: 'Big pads, a 250 g marker that barely loads the quad, and the impact reticle on. Learn where a store goes when you let it go — nothing else.',
    },
    {
      id: 't2', name: '2 · Carry something', rMul: 0.6, store: 'class', kinds: ['pad'],
      reticle: true, wind: 0, par: 1800, rearm: 2,
      blurb: 'The same pads at 60% and the store your frame actually carries. Hover throttle climbs, the pullout costs height, and the reticle is still there to tell you the truth.',
    },
    {
      id: 't3', name: '3 · No reticle', rMul: 0.5, store: 'class', kinds: ['pad', 'hatch'],
      reticle: false, wind: 3, par: 2200, rearm: 2.5,
      blurb: 'Reticle off, roof hatches added, a light wind. From here on the release point is in your head.',
    },
    {
      id: 't4', name: '4 · Leading a vehicle', rMul: 0.5, store: 'class', kinds: ['pad', 'hatch', 'vehicle'],
      reticle: false, wind: 4, par: 2600, rearm: 2.5,
      blurb: 'Two vehicles driving the loop. A store takes seconds to fall and the truck does not wait, so you aim where it will be.',
    },
    {
      id: 't5', name: '5 · Geometry', rMul: 0.45, store: 'class', kinds: ['pad', 'hatch', 'window', 'trench', 'vehicle'],
      reticle: false, wind: 5, par: 3000, rearm: 3,
      blurb: 'Windows you have to arrive square to, and trenches that only count if you came down steeply. The pads are still there and still worth the least: the hard targets pay four and five times as much, so working them is a choice you make against the clock.',
    },
    {
      id: 't6', name: '6 · Everything, loaded, in the wind', rMul: 0.4, store: 'heavy', kinds: ['pad', 'hatch', 'window', 'trench', 'vehicle'],
      reticle: false, wind: 8, par: 3400, rearm: 3,
      blurb: 'Every target, the heaviest store the frame will lift, and eight metres a second of wind. The quad will not stop and the store drifts. This is the one worth flying for a month.',
    },
  ];
  const tierAt = (i) => TIERS[clamp(Math.round(i) || 0, 0, TIERS.length - 1)];

  /* Which store a tier asks for, on the frame you are flying. 'class' is
     whatever suits the frame, 'heavy' is the most it will lift with
     1.7:1 left. */
  function storeFor(tier, ac, mode) {
    if (!ac || ac.kind !== 'quad') return { store: 'none' };
    const t = typeof tier === 'number' ? tierAt(tier) : tier;
    /* A rack of several only makes sense in drop mode. In impact mode the
       aircraft is the munition, so it carries one warhead — asking it to
       carry four and then fly itself into a target is not a harder tier,
       it is a quad at 2:1 trying to dive at a three-metre circle, which
       is how the top tier came out unflyable the first time. */
    const many = mode !== 'impact';
    if (t.store === 'class') return { store: PAY.suggest(ac), n: 1 };
    if (t.store === 'heavy') {
      const cls = PAY.STORES[PAY.suggest(ac)];
      // the heaviest whole number of class stores that still leaves 1.7:1
      const n = many ? clamp(Math.floor(PAY.maxLift(ac) / cls.mass), 1, 4) : 1;
      return { store: cls.id, n };
    }
    return { store: t.store, n: 1 };
  }

  /* ---------------- the file format ---------------- */
  const KINDS = ['pad', 'hatch', 'window', 'trench', 'vehicle'];
  // [field, type, range, default] — nothing else is copied
  const T_FIELDS = [
    ['id', 's', 32, ''], ['name', 's', 40, ''],
    ['kind', 'e', KINDS, 'pad'],
    ['n', 'n', [-4000, 4000], 0], ['e', 'n', [-4000, 4000], 0], ['up', 'n', [0, 2000], 0],
    ['r', 'n', [0.3, 200], 6],
    ['w', 'n', [0.5, 60], 2], ['h', 'n', [0.5, 60], 2],      // window
    ['yawDeg', 'n', [-360, 360], 0],                          // window: the heading through it
    ['depth', 'n', [0, 60], 4], ['steep', 'n', [5, 89], 50],  // trench
    ['speed', 'n', [0, 60], 8], ['phase', 'n', [0, 1], 0],    // vehicle
    ['tier', 'i', [1, 9], 1],
  ];
  function copyFields(src, fields, out, errors, path) {
    const o = {};
    for (const [key, type, rng, dflt] of fields) {
      const v = src ? src[key] : undefined;
      if (v === undefined || v === null) { o[key] = Array.isArray(dflt) ? dflt.slice() : dflt; continue; }
      if (type === 's') o[key] = clean(v, rng);
      else if (type === 'e') o[key] = rng.includes(v) ? v : dflt;
      else if (type === 'i' || type === 'n') {
        const x = +v;
        if (!Number.isFinite(x)) { errors.push(`${path}.${key} is not a number`); o[key] = dflt; }
        else { const c = clamp(type === 'i' ? Math.round(x) : x, rng[0], rng[1]); if (c !== x) out.warnings.push(`${path}.${key} ${x} clamped to ${c}`); o[key] = c; }
      }
    }
    return o;
  }
  function read(file) {
    const out = { ok: false, errors: [], warnings: [], range: null };
    const f = file && typeof file === 'object' && !Array.isArray(file) ? file : null;
    if (!f) { out.errors.push('a range file is one JSON object'); return out; }
    const fmt = String(f.format || '');
    const ver = +(fmt.split('/')[1] || 0);
    if (!fmt.startsWith('flightline-range/')) { out.errors.push('format must be "flightline-range/1"'); return out; }
    if (ver > FORMAT) { out.errors.push(`this file is format ${ver} and this sim reads ${FORMAT}`); return out; }
    const r = {
      format: fmt,
      id: clean(f.id || 'range', 32),
      name: clean(f.name || 'Range', 60),
      blurb: clean(f.blurb || '', 400),
      author: clean(f.author || '', 60),
      perch: { n: 0, e: 0, up: 60 },
      targets: [], paths: [],
    };
    const p = f.perch && typeof f.perch === 'object' ? f.perch : {};
    r.perch = {
      n: clamp(+p.n || 0, -4000, 4000), e: clamp(+p.e || 0, -4000, 4000),
      up: clamp(p.up === undefined ? 60 : +p.up || 0, 2, 2000),
    };
    const paths = Array.isArray(f.paths) ? f.paths.slice(0, 8) : [];
    for (let i = 0; i < paths.length; i++) {
      const pts = Array.isArray(paths[i]) ? paths[i].slice(0, 64) : [];
      const pl = [];
      for (const q of pts) {
        if (!Array.isArray(q) || q.length < 2) continue;
        const n = +q[0], e = +q[1];
        if (Number.isFinite(n) && Number.isFinite(e)) pl.push([clamp(n, -4000, 4000), clamp(e, -4000, 4000)]);
      }
      if (pl.length >= 2) r.paths.push(measurePath(pl));
      else out.warnings.push(`path ${i} needs at least two points and was dropped`);
    }
    const ts = Array.isArray(f.targets) ? f.targets.slice(0, 48) : [];
    if (!ts.length) { out.errors.push('a range needs at least one target'); return out; }
    const seen = {};
    for (let i = 0; i < ts.length; i++) {
      const t = copyFields(ts[i], T_FIELDS, out, out.errors, `targets[${i}]`);
      if (!t.id) t.id = `t${i + 1}`;
      if (seen[t.id]) { t.id = `${t.id}-${i + 1}`; out.warnings.push(`two targets called "${seen[t.id]}"; the second is "${t.id}"`); }
      seen[t.id] = t.id;
      if (!t.name) t.name = defaultName(t, i);
      if (t.kind === 'vehicle') {
        const pi = clamp(Math.round(+(ts[i] && ts[i].path) || 0), 0, Math.max(0, r.paths.length - 1));
        if (!r.paths.length) { out.warnings.push(`${t.id} is a vehicle but the range has no paths, so it stands still`); t.kind = 'pad'; }
        else t.path = pi;
      }
      r.targets.push(t);
    }
    if (out.errors.length) return out;
    out.ok = true; out.range = r;
    return out;
  }
  const defaultName = (t, i) => ({ pad: 'Pad', hatch: 'Hatch', window: 'Window', trench: 'Trench', vehicle: 'Vehicle' }[t.kind] || 'Target') + ' ' + (i + 1);
  function write(r) {
    return {
      format: `flightline-range/${FORMAT}`, id: r.id, name: r.name, blurb: r.blurb, author: r.author,
      perch: r.perch,
      paths: r.paths.map((p) => p.pts.map((q) => [round(q[0], 2), round(q[1], 2)])),
      targets: r.targets.map((t) => {
        const o = { id: t.id, name: t.name, kind: t.kind, n: round(t.n, 2), e: round(t.e, 2), tier: t.tier };
        if (t.up) o.up = round(t.up, 2);
        o.r = round(t.r, 2);
        if (t.kind === 'window') { o.w = round(t.w, 2); o.h = round(t.h, 2); o.yawDeg = round(t.yawDeg, 1); }
        if (t.kind === 'trench') { o.depth = round(t.depth, 2); o.steep = round(t.steep, 1); }
        if (t.kind === 'vehicle') { o.speed = round(t.speed, 2); o.phase = round(t.phase, 3); o.path = t.path; }
        return o;
      }),
    };
  }

  /* ---------------- paths and movers ----------------
     A path is a closed loop measured once on the way in, so a vehicle's
     position is a pure function of the clock: deterministic, which is
     what lets a run be replayed and a test be repeatable. */
  function measurePath(pts) {
    const seg = [];
    let total = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      seg.push(l); total += l;
    }
    return { pts, seg, total };
  }
  /* Where a vehicle is at time t, and which way it is going. */
  function moverAt(path, speed, phase, t) {
    if (!path || path.total <= 0) return { n: path ? path.pts[0][0] : 0, e: path ? path.pts[0][1] : 0, hdg: 0 };
    let d = ((speed * t + phase * path.total) % path.total + path.total) % path.total;
    for (let i = 0; i < path.seg.length; i++) {
      if (d <= path.seg[i] || i === path.seg.length - 1) {
        const a = path.pts[i], b = path.pts[(i + 1) % path.pts.length];
        const u = path.seg[i] > 0 ? clamp(d / path.seg[i], 0, 1) : 0;
        return { n: a[0] + (b[0] - a[0]) * u, e: a[1] + (b[1] - a[1]) * u, hdg: Math.atan2(b[1] - a[1], b[0] - a[0]) * R2D };
      }
      d -= path.seg[i];
    }
    return { n: path.pts[0][0], e: path.pts[0][1], hdg: 0 };
  }
  /* A target's position right now: the same for everything that does not
     move, and the mover's for a vehicle. */
  function posOf(range, t, clock) {
    if (t.kind !== 'vehicle') return { n: t.n, e: t.e, up: t.up, hdg: t.yawDeg };
    const m = moverAt(range.paths[t.path || 0], t.speed, t.phase, clock);
    return { n: m.n, e: m.e, up: t.up, hdg: m.hdg };
  }

  /* ---------------- a run ----------------
     Tier decides which targets are live and how big they are, so the
     geometry on screen is the geometry being scored and there is no
     second table to keep in step. */
  function liveTargets(range, tier) {
    const t = typeof tier === 'number' ? tierAt(tier) : tier;
    return range.targets.filter((x) => t.kinds.includes(x.kind));
  }
  /* How small the ladder is allowed to make each kind. `rMul` shrinks
     everything tier by tier, but a target is a thing in the world and a
     7-inch quad is 350 mm across: shrink a window to a metre wide and the
     tier is not hard, it is arithmetic. These floors are what stops tier
     6 from being unflyable, and test/range_test.js flies impact runs
     against them because that is the mode they bind in. */
  const R_FLOOR = { pad: 1.5, hatch: 1.0, window: 0.8, trench: 1.2, vehicle: 1.5 };
  const radiusOf = (t, tier) => Math.max(R_FLOOR[t.kind] || 0.5, t.r * (typeof tier === 'number' ? tierAt(tier) : tier).rMul);
  /* The clear opening of a window, in metres, after the floors. A quad has
     to fit through it with something to spare. */
  const apertureOf = (t, tier) => {
    const k = radiusOf(t, tier) / t.r;
    return [Math.max(1.2, t.w * k), Math.max(1.2, t.h * k)];
  };

  function start(range, tierIdx, mode, opts) {
    const tier = tierAt(tierIdx);
    const o = opts || {};
    const live = liveTargets(range, tier);
    return {
      rangeId: range.id, range, tier, tierIdx: TIERS.indexOf(tier),
      mode: mode === 'impact' ? 'impact' : 'drop',
      runFor: clamp(+o.runFor || 120, 20, 1800), // seconds in a run
      t: 0, clock: 0, over: false,
      shots: 0, hits: 0, score: 0, streak: 0, bestStreak: 0,
      rings: { bull: 0, inner: 0, hit: 0 },
      live: live.map((x) => x.id),
      byTarget: Object.fromEntries(live.map((x) => [x.id, { shots: 0, hits: 0, best: Infinity }])),
      lapT0: 0, laps: [], engaged: {},
      /* The rack: how many stores the aircraft carries at once, which is
         what the tier's loadout says. Releasing one leaves the others on
         board, so the aircraft gets lighter a store at a time and flies
         differently on the last one than on the first. */
      rack: mode === 'impact' ? 1 : clamp(Math.round(+o.rack || 1), 1, 4),
      stores: mode === 'impact' ? 1 : clamp(Math.round(+o.rack || 1), 1, 4),
      rearmLeft: 0, rearm: tier.rearm,
      events: [],
    };
  }

  /* One frame. `snap` is the aircraft as the sim sees it:
       { n, e, up, vn, ve, vd, armed }
     The clock only runs while the run is live, and a run ends on its own
     when the time is up — which is what makes it a rep count rather than
     a course. Returns the events raised this frame. */
  function tick(run, snap, dt) {
    const ev = [];
    if (run.over) return ev;
    run.t += dt; run.clock += dt;
    /* Rearming happens in the air on a timer, not by flying home. That is
       the single biggest reason this range produces reps: a return to the
       perch between every release would cost twenty seconds and halve the
       attempt rate. One store comes back at a time, until the rack is
       full again. */
    if (run.rearmLeft > 0) {
      run.rearmLeft -= dt;
      if (run.rearmLeft <= 0) {
        run.stores = Math.min(run.rack, run.stores + 1);
        run.rearmLeft = run.stores < run.rack ? run.rearm : 0;
        ev.push(['rearm', run.stores]);
      }
    }
    if (run.t >= run.runFor) { run.over = true; ev.push(['over']); }
    run.events.push(...ev);
    return ev;
  }

  /* The store has left: one shot is in the air, so the counter moves now
     and the rearm clock starts now. Keeping these apart from the hit is
     what makes several stores in the air at once work. */
  function released(run) {
    if (run.over || run.stores <= 0) return false;
    run.stores -= 1;
    run.shots += 1;
    if (run.rearmLeft <= 0) run.rearmLeft = run.rearm;
    return true;
  }

  /* ---------------- the hit ----------------
     `at` is where it arrived: { n, e, up }. `from` is where it came from
     the frame before, which is what a window and a trench need — one to
     know whether you came through the frame, the other to know whether
     you came down steeply enough. Both are geometry, not extra rules.

     Returns the scored result, including a miss, because a miss is a rep
     too and the counter has to see it. */
  function hit(run, at, from, only) {
    if (run.over) return null;
    /* In drop mode released() counted the shot when the store left. In
       impact mode nothing leaves, so the pass itself is the attempt and
       it is counted here — otherwise hits climb while shots stay at zero
       and the hit rate, the card and the unlock are all nonsense. */
    if (run.mode === 'impact') run.shots += 1;
    const tier = run.tier;
    const kinds = only ? (Array.isArray(only) ? only : [only]) : null;
    let best = null;
    for (const id of run.live) {
      const t = run.range.targets.find((x) => x.id === id);
      if (kinds && !kinds.includes(t.kind)) continue;
      const p = posOf(run.range, t, run.clock);
      const R = radiusOf(t, tier);
      let miss, gated = null;
      if (t.kind === 'window') {
        const cross = throughWindow(t, p, R, at, from);
        if (!cross) continue;
        miss = cross.off;                       // 0 at the middle of the frame, 1 at its edge
        if (cross.off > 1) gated = 'outside the frame';
      } else {
        const flat = Math.hypot(at.n - p.n, at.e - p.e);
        const dUp = Math.abs((at.up || 0) - (p.up || 0));
        /* Every circle is a circle at its own height, including the ones
           on the ground. Leaving the height out of a pad looked harmless
           — a store that lands is at ground level by definition — until
           flying() started testing mid-air positions, and a store sailing
           five metres over a pad on its way through a window scored as a
           pad hit. */
        if (dUp > Math.max(3, R)) continue;
        miss = flat / R;
        if (t.kind === 'trench' && miss <= 1) {
          const ang = arrivalAngle(at, from);
          if (ang < t.steep) gated = `too flat — ${ang.toFixed(0)}° into a ${t.steep.toFixed(0)}° slot`;
        }
      }
      if (miss === undefined) continue;
      if (!best || miss < best.miss) best = { t, p, R, miss, gated };
    }

    const res = {
      target: best ? best.t : null, name: best ? best.t.name : null,
      miss: best ? best.miss : Infinity,
      metres: best && best.t.kind !== 'window' ? best.miss * best.R : null,
      ring: null, pts: 0, ok: false, why: best && best.gated ? best.gated : null,
    };
    const bt = best && run.byTarget[best.t.id];
    if (bt) bt.shots += 1;

    if (best && !best.gated && best.miss <= 1) {
      const ring = RING.find((x) => best.miss <= x.at) || RING[RING.length - 1];
      const streakMul = 1 + STREAK_STEP * Math.min(run.streak, STREAK_CAP);
      res.ring = ring.id; res.ok = true;
      res.pts = Math.round(KIND_PTS[best.t.kind] * ring.mul * streakMul);
      run.hits += 1; run.score += res.pts; run.streak += 1;
      run.rings[ring.id] += 1;
      run.bestStreak = Math.max(run.bestStreak, run.streak);
      if (bt) { bt.hits += 1; bt.best = Math.min(bt.best, best.miss); }
      // a lap is every live target hit once; hit them all and it starts again
      run.engaged[best.t.id] = true;
      if (Object.keys(run.engaged).length >= run.live.length) {
        run.laps.push(round(run.clock - run.lapT0, 2));
        run.lapT0 = run.clock; run.engaged = {};
        res.lap = run.laps[run.laps.length - 1];
      }
    } else {
      run.score = Math.max(0, run.score - MISS_COST);
      run.streak = 0;
    }
    run.events.push(['hit', res]);
    return res;
  }

  /* Crossing a window's plane between two points, in the window's own
     axes — the same test src/tutorial.js uses for a gate, because it is
     the same question. `off` is 0 at the middle of the frame and 1 at
     its edge, so it scores like every other target's miss. */
  function throughWindow(t, p, R, at, from) {
    if (!from) return null;
    const c = Math.cos(t.yawDeg * D2R), si = Math.sin(t.yawDeg * D2R);
    const loc = (q) => { const dn = q.n - p.n, de = q.e - p.e; return [c * de - si * dn, (q.up || 0) - (p.up || 0), si * de + c * dn]; };
    const a = loc(from), b = loc(at);
    if ((a[2] < 0) === (b[2] < 0)) return null;
    const k = a[2] / (a[2] - b[2]);
    const x = a[0] + (b[0] - a[0]) * k, y = a[1] + (b[1] - a[1]) * k;
    const sc = R / t.r;
    const hw = Math.max(0.6, (t.w / 2) * sc), hh = Math.max(0.6, (t.h / 2) * sc);
    return { off: Math.max(Math.abs(x) / hw, Math.abs(y) / hh) };
  }
  /* How steeply it arrived, in degrees below horizontal. */
  function arrivalAngle(at, from) {
    if (!from) return 90;
    const dh = Math.hypot(at.n - from.n, at.e - from.e), dv = (from.up || 0) - (at.up || 0);
    if (dh < 1e-6) return 90;
    return Math.atan2(Math.max(0, dv), dh) * R2D;
  }

  /* A store in the air, between two frames of its fall. Only the targets
     that can be hit *before* the ground tests here — which is a window,
     because a window is crossed in flight and a store that goes through
     one has hit it whatever the ground does afterwards. Everything else
     is decided where it lands, by hit().

     Without this a store flown cleanly through a window scored nothing
     and then scored a miss on the far wall's ground, which is what
     test/range_test.js noticed when tier 5 produced two hits in two
     minutes. Call it every frame a store is in the air, and call hit()
     when it arrives. */
  function flying(run, at, from) {
    if (run.over || !from) return null;
    for (const id of run.live) {
      const t = run.range.targets.find((x) => x.id === id);
      if (t.kind !== 'window') continue;
      const p = posOf(run.range, t, run.clock);
      if (throughWindow(t, p, radiusOf(t, run.tier), at, from)) return hit(run, at, from, 'window');
    }
    return null;
  }

  /* ---------------- impact mode ----------------
     The aircraft is the munition. One segment of flight against the live
     targets: the same hit test, so a window still has to be flown
     through square and a trench still has to be dived into.

     A pad or a hatch counts when the aircraft actually reaches it, which
     for a circle on the ground means getting down to it — so the height
     above the target has to be inside a strike envelope rather than
     ignored. Scored where it arrived, then the caller respawns. */
  function strike(run, now, prev) {
    if (run.over || run.mode !== 'impact') return null;
    for (const id of run.live) {
      const t = run.range.targets.find((x) => x.id === id);
      const p = posOf(run.range, t, run.clock);
      const R = radiusOf(t, run.tier);
      if (t.kind === 'window') { if (throughWindow(t, p, R, now, prev)) return hit(run, now, prev); continue; }
      const flat = Math.hypot(now.n - p.n, now.e - p.e);
      const dUp = (now.up || 0) - (p.up || 0);
      /* Within a radius of it, and down at it. The envelope is 2.5 m,
         which is about the size of the aircraft plus the frame it takes
         to notice: a dive that arrives a metre high has still arrived.
         A target on the ground can be reached from above and skimmed
         into; one up on a roof or on a truck can be hit from either
         side of its own height. */
      const low = t.kind === 'pad' || t.kind === 'trench';
      if (flat <= Math.max(R, 1.5) && dUp <= 2.5 && dUp > (low ? -4 : -2.5)) return hit(run, now, prev);
    }
    return null;
  }

  /* ---------------- the card ----------------
     What a run was worth, in the numbers the complaint was about: how
     many attempts you got, and how many of them landed. */
  function card(run) {
    const mins = Math.max(1e-6, run.t / 60);
    const par = run.tier.par;
    const rate = run.shots ? run.hits / run.shots : 0;
    let medal = null;
    for (const [k, v] of Object.entries(MEDALS)) if (run.score >= v * par && (!medal || MEDALS[medal] < v)) medal = k;
    return {
      tier: run.tier.id, tierName: run.tier.name, mode: run.mode,
      seconds: round(run.t, 1), shots: run.shots, hits: run.hits,
      rate: round(rate, 3), perMin: round(run.shots / mins, 1), hitsPerMin: round(run.hits / mins, 1),
      score: run.score, par, medal, bestStreak: run.bestStreak,
      rings: Object.assign({}, run.rings),
      laps: run.laps.slice(), bestLap: run.laps.length ? Math.min(...run.laps) : null,
      unlocks: rate >= UNLOCK_RATE && run.shots >= UNLOCK_SHOTS && run.tierIdx < TIERS.length - 1,
      byTarget: Object.fromEntries(Object.entries(run.byTarget).map(([k, v]) => [k, { shots: v.shots, hits: v.hits, best: Number.isFinite(v.best) ? round(v.best, 3) : null }])),
    };
  }
  /* A pass that reached nothing: in impact mode, flying into the ground or
     past everything. Drop mode never needs it — a store always lands
     somewhere and hit() scores where. */
  function missed(run) {
    if (run.over) return null;
    run.shots += 1; run.streak = 0;
    run.score = Math.max(0, run.score - MISS_COST);
    const res = { target: null, name: null, miss: Infinity, metres: null, ring: null, pts: 0, ok: false, why: 'reached nothing' };
    run.events.push(['hit', res]);
    return res;
  }

  const medalFor = (score, tier) => {
    const par = (typeof tier === 'number' ? tierAt(tier) : tier).par;
    let m = null;
    for (const [k, v] of Object.entries(MEDALS)) if (score >= v * par && (!m || MEDALS[m] < v)) m = k;
    return m;
  };
  /* Where a run's best is filed. The engine owns this string because the
     engine is what reads it back: when the app invented its own key format
     and unlocked() went on looking up bare tier ids, nothing ever unlocked
     and the whole ladder was dead. One key function, used by both. */
  const bestKey = (rangeId, tierId, mode) => `${rangeId}/${tierId}/${mode === 'impact' ? 'impact' : 'drop'}`;

  /* How far up the ladder a set of saved bests reaches. A tier opens when
     the one below it has been flown to the unlock rate — a latch, so a
     later bad run cannot take it away — and either mode counts, because
     hitting a target is hitting a target. */
  function unlocked(bests, rangeId) {
    const b = bests && typeof bests === 'object' ? bests : {};
    const passed = (id) => {
      if (b[id] && b[id].passed) return true; // a bare tier id, for a caller that keeps one range
      if (!rangeId) return Object.keys(b).some((k) => k.split('/')[1] === id && b[k] && b[k].passed);
      return ['drop', 'impact'].some((m) => b[bestKey(rangeId, id, m)] && b[bestKey(rangeId, id, m)].passed);
    };
    let top = 0;
    for (let i = 0; i < TIERS.length - 1; i++) if (passed(TIERS[i].id)) top = i + 1; else break;
    return top;
  }

  /* ---------------- the built-in range ----------------
     Dense and close in, which is the whole point. Everything between 55
     and 250 m north of the pilot and inside ±120 m east and west: at the
     7-inch quad's cruise that is eight to fifteen seconds between
     targets, so a two-minute run is a dozen releases and more.

     Laid out north of the flight line, like every course in this sim, so
     nothing ever asks you to fly behind yourself. */
  function builtinRange() {
    const T = [];
    const push = (o) => { T.push(o); return o; };
    // four vehicle-sized pads, the first thing anyone should hit
    push({ id: 'pad-a', name: 'Near pad', kind: 'pad', n: 70, e: -28, r: 9, tier: 1 });
    push({ id: 'pad-b', name: 'Clearing', kind: 'pad', n: 88, e: 24, r: 9, tier: 1 });
    push({ id: 'pad-c', name: 'West pad', kind: 'pad', n: 124, e: -72, r: 8, tier: 1 });
    push({ id: 'pad-d', name: 'East pad', kind: 'pad', n: 134, e: 62, r: 8, tier: 1 });
    // roof hatches: small, and you cannot see them from low down
    push({ id: 'hatch-a', name: 'Shed roof', kind: 'hatch', n: 158, e: -18, up: 6, r: 3, tier: 3 });
    push({ id: 'hatch-b', name: 'Container', kind: 'hatch', n: 176, e: 44, up: 3.2, r: 2.6, tier: 3 });
    // windows: a heading as well as a position
    push({ id: 'win-s', name: 'South window', kind: 'window', n: 200, e: -58, up: 5, r: 1.6, w: 2.6, h: 2.0, yawDeg: 0, tier: 5 });
    push({ id: 'win-w', name: 'West window', kind: 'window', n: 212, e: 84, up: 4.5, r: 1.6, w: 2.4, h: 2.0, yawDeg: 270, tier: 5 });
    // trenches: only count if you came down into them
    push({ id: 'trench-a', name: 'Slot', kind: 'trench', n: 148, e: 2, r: 4, depth: 4, steep: 50, tier: 5 });
    push({ id: 'trench-b', name: 'Deep slot', kind: 'trench', n: 188, e: -104, r: 3.5, depth: 6, steep: 62, tier: 5 });
    // two vehicles on the loop road, going opposite ways at different speeds
    push({ id: 'veh-a', name: 'Truck', kind: 'vehicle', n: 0, e: 0, r: 5, speed: 9, phase: 0, path: 0, tier: 4 });
    push({ id: 'veh-b', name: 'Fast truck', kind: 'vehicle', n: 0, e: 0, r: 4.5, speed: 15, phase: 0.45, path: 0, tier: 4 });

    const file = {
      format: 'flightline-range/1',
      id: 'close', name: 'Close range', author: 'Flightline',
      blurb: 'Twelve targets between 55 and 250 m, so there is always one in frame and a two-minute run is a dozen releases or more. Pads, roof hatches, two windows, two trenches and two trucks on a loop road.',
      perch: { n: 40, e: 0, up: 90 },
      // the loop road the trucks drive: a rounded rectangle through the middle of the range
      paths: [[[96, -96], [96, 96], [120, 112], [168, 112], [186, 96], [186, -96], [168, -112], [120, -112]]],
      targets: T,
    };
    const r = read(file);
    if (!r.ok) throw new Error('the built-in range does not read: ' + r.errors.join('; '));
    return r.range;
  }
  const BUILTIN = [builtinRange()];

  return {
    FORMAT, KINDS, TIERS, RING, KIND_PTS, MEDALS, MISS_COST, STREAK_STEP, STREAK_CAP,
    UNLOCK_RATE, UNLOCK_SHOTS, BUILTIN,
    read, write, tierAt, storeFor, liveTargets, radiusOf, apertureOf, R_FLOOR, measurePath, moverAt, posOf,
    start, tick, released, hit, flying, missed, strike, bestKey, throughWindow, arrivalAngle, card, medalFor, unlocked,
  };
// node: require the modules; browser: FL and PAY are consts the bundle declared before this file
})(
  typeof module !== 'undefined' && typeof require === 'function' ? require('./physics.js') : FL,
  typeof module !== 'undefined' && typeof require === 'function' ? require('./payload.js') : PAY,
);
if (typeof module !== 'undefined') module.exports = RNG;
