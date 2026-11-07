/* The target range: the format, the geometry of a hit, the counter, the
   ladder — and then every tier flown for real by an autopilot that
   carries a store, dives, releases on a predicted impact point and
   scores what it hit.
     node test/range_test.js [tier]

   Flying it is the part that matters. A tier whose targets cannot be hit
   with the store that tier gives you, or whose par score nobody could
   make, or whose rearm timer is slower than the flying, is a tier that
   wastes the one thing this range exists to produce — attempts. The
   bomber below is deliberately only as good as a competent pilot: it
   aims with the same prediction the sim draws as a reticle and it flies
   the same loaded aircraft, so if it cannot keep a rep rate up, neither
   can a person. */
const FL = require('../src/physics.js');
const PAY = require('../src/payload.js');
const RNG = require('../src/range.js');

let fails = 0, checks = 0;
function ok(name, cond, got, want) {
  checks++;
  if (cond) return;
  fails++;
  console.log(`  FAIL  ${name}` + (got !== undefined ? `\n          got  ${got}\n          want ${want}` : ''));
}
const near = (name, got, want, tol) => ok(name, Math.abs(got - want) <= tol, got, `${want} ±${tol}`);

const R = RNG.BUILTIN[0];
/* The counter only moves for a shot that was actually released, so a
   geometry test that never ticks has to put a store back by hand. */
const shoot = (run, at, from) => { run.stores = 1; RNG.released(run); return RNG.hit(run, at, from); };

/* ---------------- the format ---------------- */
{
  console.log(`range "${R.name}": ${R.targets.length} targets, ${R.paths.length} path`);
  ok('the built-in range reads', !!R && R.targets.length === 12);
  ok('every target is inside 260 m', R.targets.every((t) => Math.hypot(t.n, t.e) < 260 || t.kind === 'vehicle'));
  ok('every target is north of the flight line', R.targets.every((t) => t.n > 20 || t.kind === 'vehicle'));
  ok('the road stays inside the range', R.paths[0].pts.every((p) => Math.hypot(p[0], p[1]) < 260));
  ok('a round trip through write/read is stable', JSON.stringify(RNG.write(RNG.read(RNG.write(R)).range)) === JSON.stringify(RNG.write(R)));

  ok('a non-object is refused', !RNG.read(null).ok);
  ok('a missing format is refused', !RNG.read({ targets: [{}] }).ok);
  ok('a future format is refused', !RNG.read({ format: 'flightline-range/9', targets: [{}] }).ok);
  ok('a range with no targets is refused', !RNG.read({ format: 'flightline-range/1', targets: [] }).ok);
  const bad = RNG.read({ format: 'flightline-range/1', targets: [{ kind: 'pad', n: 99999, r: -5 }] });
  ok('out-of-range numbers are clamped, not refused', bad.ok && bad.range.targets[0].n === 4000 && bad.range.targets[0].r === 0.3);
  ok('clamping is reported', bad.warnings.length >= 2, bad.warnings.length, '>= 2 warnings');
  ok('an unknown kind falls back to a pad', RNG.read({ format: 'flightline-range/1', targets: [{ kind: 'nuke' }] }).range.targets[0].kind === 'pad');
  const proto = RNG.read(JSON.parse('{"format":"flightline-range/1","targets":[{"kind":"pad","__proto__":{"polluted":1}}]}'));
  ok('a prototype key is not a field we look for', proto.ok && !('polluted' in proto.range.targets[0]));
  ok('duplicate ids are made unique', RNG.read({ format: 'flightline-range/1', targets: [{ id: 'x', kind: 'pad' }, { id: 'x', kind: 'pad' }] }).range.targets[1].id !== 'x');
  ok('a vehicle with no path becomes a pad', RNG.read({ format: 'flightline-range/1', targets: [{ kind: 'vehicle' }] }).range.targets[0].kind === 'pad');
}

/* ---------------- density: the whole point, as geometry ----------------
   "They make me fly really far for very few repetitions" is a statement
   about distance, so it gets checked as distance and not only through a
   pilot. Nothing is far from the perch, and nothing is far from the next
   target: at a 7-inch quad's 16 m/s those gaps are seconds. */
{
  const d = (a, b) => Math.hypot(a.n - b.n, a.e - b.e);
  const fixed = R.targets.filter((t) => t.kind !== 'vehicle');
  const fromPerch = fixed.map((t) => d(R.perch, t));
  const nearest = fixed.map((a) => Math.min(...fixed.filter((b) => b !== a).map((b) => d(a, b))));
  const mean = (x) => x.reduce((s, v) => s + v, 0) / x.length;
  const worstPerch = Math.max(...fromPerch), worstGap = Math.max(...nearest);
  console.log(`\ndensity: targets ${Math.min(...fromPerch).toFixed(0)}-${worstPerch.toFixed(0)} m from the perch (mean ${mean(fromPerch).toFixed(0)} m)`);
  console.log(`         nearest neighbour ${Math.min(...nearest).toFixed(0)}-${worstGap.toFixed(0)} m (mean ${mean(nearest).toFixed(0)} m)`);
  console.log(`         at 16 m/s that is ${(mean(nearest) / 16).toFixed(1)} s between targets, ${(worstPerch / 16).toFixed(1)} s to the far one`);
  ok('nothing is more than 250 m from the perch', worstPerch <= 250, worstPerch.toFixed(0), '<= 250 m');
  ok('the mean gap to the next target is under 60 m', mean(nearest) < 60, mean(nearest).toFixed(0), '< 60 m');
  ok('even the loneliest target has a neighbour within 90 m', worstGap < 90, worstGap.toFixed(0), '< 90 m');
  ok('every tier has at least four live targets', RNG.TIERS.every((t) => RNG.liveTargets(R, t).length >= 4));
  ok('the tiers never take a target kind away', RNG.TIERS.every((t, i) => i === 0 || t.kinds.every((k) => RNG.TIERS[i - 1].kinds.includes(k)) || t.kinds.length > RNG.TIERS[i - 1].kinds.length));
  for (let i = 1; i < RNG.TIERS.length; i++) {
    ok(`tier ${i + 1} keeps everything tier ${i} had`, RNG.TIERS[i - 1].kinds.every((k) => RNG.TIERS[i].kinds.includes(k)));
  }
}

/* ---------------- the ladder ---------------- */
{
  ok('six tiers', RNG.TIERS.length === 6);
  for (let i = 1; i < RNG.TIERS.length; i++) {
    ok(`tier ${i + 1} is no bigger than tier ${i}`, RNG.TIERS[i].rMul <= RNG.TIERS[i - 1].rMul);
    ok(`tier ${i + 1} is worth more than tier ${i}`, RNG.TIERS[i].par > RNG.TIERS[i - 1].par);
  }
  ok('the reticle goes away and stays away', RNG.TIERS.map((t) => t.reticle).join() === 'true,true,false,false,false,false');
  ok('every tier has at least one live target', RNG.TIERS.every((t) => RNG.liveTargets(R, t).length > 0));
  for (const t of RNG.TIERS) console.log(`  ${t.id}  ${RNG.liveTargets(R, t).length} live, r x${t.rMul}, ${t.reticle ? 'reticle' : 'no reticle'}, wind ${t.wind} m/s, par ${t.par}`);
  for (const tier of RNG.TIERS) for (const tg of RNG.liveTargets(R, tier)) {
    const rr = RNG.radiusOf(tg, tier);
    ok(`${tg.id} stays flyable on ${tier.id}`, rr >= (RNG.R_FLOOR[tg.kind] || 0.5) - 1e-9, rr, `>= ${RNG.R_FLOOR[tg.kind]}`);
    if (tg.kind === 'window') {
      const [w, h] = RNG.apertureOf(tg, tier);
      ok(`${tg.id} opening is wider than a quad on ${tier.id}`, w >= 1.2 && h >= 1.2, `${w.toFixed(2)} x ${h.toFixed(2)}`, '>= 1.2 m each way');
    }
  }
  ok('tier index is clamped, not wrapped', RNG.tierAt(99).id === 't6' && RNG.tierAt(-5).id === 't1');
  ok('nothing is unlocked to start with', RNG.unlocked({}) === 0);
  ok('passing tier 1 opens tier 2', RNG.unlocked({ t1: { passed: true } }) === 1);
  ok('a gap does not open a later tier', RNG.unlocked({ t1: { passed: true }, t3: { passed: true } }) === 1);
  /* The saved bests are filed per range and mode, so unlocked() has to read
     that shape too — it did not, and the ladder silently never opened. */
  const k = (tier, mode) => RNG.bestKey('close', tier, mode);
  ok('bestKey is stable', k('t1', 'drop') === 'close/t1/drop' && k('t1', 'impact') === 'close/t1/impact');
  ok('an unknown mode files as drop', k('t1', 'nonsense') === 'close/t1/drop');
  const saved = {};
  saved[k('t1', 'drop')] = { passed: true };
  ok('a real saved best opens the next tier', RNG.unlocked(saved, 'close') === 1, RNG.unlocked(saved, 'close'), 1);
  ok('and it works without being told the range', RNG.unlocked(saved) === 1);
  saved[k('t2', 'impact')] = { passed: true };
  ok('either mode counts toward the ladder', RNG.unlocked(saved, 'close') === 2, RNG.unlocked(saved, 'close'), 2);
  saved[k('t3', 'drop')] = { passed: false };
  ok('a run that did not pass opens nothing', RNG.unlocked(saved, 'close') === 2);
  ok('another range does not open this one', RNG.unlocked({ 'other/t1/drop': { passed: true } }, 'close') === 0);

  const q7 = FL.build(FL.DEFS.q7), q13 = FL.build(FL.DEFS.q13);
  ok('tier 1 is the light marker on every frame', RNG.storeFor(0, q7).store === 'marker' && RNG.storeFor(0, q13).store === 'marker');
  ok('tier 2 gives the 7" its own store', RNG.storeFor(1, q7).store === 's600');
  ok('tier 2 gives the 13" its own store', RNG.storeFor(1, q13).store === 's3000');
  ok('a plane is offered no store at all', RNG.storeFor(1, FL.build(FL.DEFS.trainer)).store === 'none');
  ok('impact mode never racks several', RNG.start(R, 5, 'impact', { rack: 4 }).rack === 1);
  for (const ac of [q7, q13]) {
    const heavy = RNG.storeFor(5, ac, 'drop');
    ok(`impact mode carries one warhead on ${ac.id}`, RNG.storeFor(5, ac, 'impact').n === 1);
    const loaded = PAY.attach(ac, PAY.norm(heavy, ac));
    const b = PAY.bench(loaded);
    ok(`the heaviest tier still hovers on ${ac.id}`, b.hoverThr < 0.9, b.hoverThr.toFixed(3), '< 0.9');
    console.log(`  tier 6 on ${ac.id}: ${heavy.n} x ${PAY.STORES[heavy.store].mass} g, hover ${(b.hoverThr * 100).toFixed(0)}%, T/W ${b.tw.toFixed(2)}:1`);
  }
}

/* ---------------- the geometry of a hit ---------------- */
{
  const run = RNG.start(R, 0, 'drop');
  const pad = R.targets.find((t) => t.id === 'pad-a');
  const rr = RNG.radiusOf(pad, run.tier);
  const at = (dn) => ({ n: pad.n + dn, e: pad.e, up: 0 });
  const from = { n: pad.n, e: pad.e, up: 40 };

  const bull = shoot(run, at(0), from);
  ok('dead centre is a bullseye', bull.ring === 'bull', bull.ring, 'bull');
  ok('it names the target it hit', bull.name === pad.name);
  ok('half a radius out is the inner ring', shoot(run, at(rr * 0.45), from).ring === 'inner');
  ok('just inside the edge still counts', shoot(run, at(rr * 0.95), from).ring === 'hit');
  const m = shoot(run, at(rr * 1.4), from);
  ok('outside the circle is a miss', !m.ok && m.ring === null);
  ok('a miss still reports how far out it was', m.metres > rr, m.metres, `> ${rr}`);
  ok('the streak broke', run.streak === 0);
  ok('four shots counted', run.shots === 4, run.shots, 4);
  ok('three hits counted', run.hits === 3, run.hits, 3);

  // the streak multiplier, worked by hand
  const r2 = RNG.start(R, 0, 'drop');
  let want = 0;
  for (let i = 0; i < 5; i++) {
    shoot(r2, at(0), from);
    want += Math.round(RNG.KIND_PTS.pad * 2.0 * (1 + RNG.STREAK_STEP * i));
    near(`score after ${i + 1} bullseyes`, r2.score, want, 0);
  }
  ok('the best streak is remembered', r2.bestStreak === 5);
  const after = r2.score;
  shoot(r2, at(99), from);
  near('a miss costs its fixed charge', r2.score, after - RNG.MISS_COST, 0);
  ok('a hit cannot be scored after the run is over', (r2.over = true, RNG.hit(r2, at(0), from) === null));

  // a trench only counts from above
  const tr = R.targets.find((t) => t.id === 'trench-a');
  const r3 = RNG.start(R, 4, 'drop');
  const flat = shoot(r3, { n: tr.n, e: tr.e, up: 0 }, { n: tr.n - 60, e: tr.e, up: 6 });
  ok('a flat arrival into a trench is refused', !flat.ok && /too flat/.test(flat.why || ''), flat.why, 'too flat');
  const steep = shoot(r3, { n: tr.n, e: tr.e, up: 0 }, { n: tr.n - 2, e: tr.e, up: 30 });
  ok('a steep arrival into the same trench counts', steep.ok, steep.why || steep.ring, 'a hit');
  near('arrival angle straight down', RNG.arrivalAngle({ n: 0, e: 0, up: 0 }, { n: 0, e: 0, up: 10 }), 90, 1e-9);
  near('arrival angle at 45 degrees', RNG.arrivalAngle({ n: 0, e: 0, up: 0 }, { n: -10, e: 0, up: 10 }), 45, 1e-9);

  // a window has to be flown through the frame, on its heading
  const win = R.targets.find((t) => t.id === 'win-s');
  const r4 = RNG.start(R, 4, 'drop');
  const Rw = RNG.radiusOf(win, r4.tier);
  const through = shoot(r4, { n: win.n + 1, e: win.e, up: win.up }, { n: win.n - 1, e: win.e, up: win.up });
  ok('through the middle of the window is a bullseye', through.ok && through.ring === 'bull', through.ring, 'bull');
  const wide = shoot(r4, { n: win.n + 1, e: win.e + 8, up: win.up }, { n: win.n - 1, e: win.e + 8, up: win.up });
  ok('past the side of the wall is not a hit', !wide.ok);
  ok('never reaching the plane is not even a shot at it', !RNG.throughWindow(win, win, Rw, { n: win.n - 5, e: win.e, up: win.up }, { n: win.n - 6, e: win.e, up: win.up }));
}

/* ---------------- movers ---------------- */
{
  const path = R.paths[0];
  const a = RNG.moverAt(path, 10, 0, 0);
  const b = RNG.moverAt(path, 10, 0, path.total / 10);
  near('a lap of the road comes back to the start, north', b.n, a.n, 0.01);
  near('a lap of the road comes back to the start, east', b.e, a.e, 0.01);
  let far = 0, prev = a;
  for (let t = 0; t < path.total / 10; t += 0.1) {
    const p = RNG.moverAt(path, 10, 0, t);
    far = Math.max(far, Math.hypot(p.n - prev.n, p.e - prev.e));
    prev = p;
  }
  ok('a truck never teleports between frames', far < 1.5, far.toFixed(3), '< 1.5 m in 0.1 s at 10 m/s');
  ok('the two trucks are not in the same place', (() => {
    const v = R.targets.filter((t) => t.kind === 'vehicle');
    const p0 = RNG.posOf(R, v[0], 7), p1 = RNG.posOf(R, v[1], 7);
    return Math.hypot(p0.n - p1.n, p0.e - p1.e) > 20;
  })());
  ok('a mover is a pure function of the clock', RNG.moverAt(path, 9, 0.2, 13.5).n === RNG.moverAt(path, 9, 0.2, 13.5).n);
}

/* ---------------- the rearm clock keeps the reps coming ---------------- */
{
  const run = RNG.start(R, 0, 'drop', { runFor: 60 });
  ok('you start with a full rack', run.stores === run.rack && run.rack === 1);
  ok('releasing it uses it up', RNG.released(run) && run.stores === 0);
  ok('you cannot release what you do not have', !RNG.released(run));
  let rearmed = false;
  for (let i = 0; i < 100; i++) for (const e of RNG.tick(run, {}, 1 / 20)) if (e[0] === 'rearm') rearmed = true;
  ok('it rearms on its own, in the air', rearmed && run.stores === 1);
  const r4 = RNG.start(R, 1, 'drop', { runFor: 300, rack: 3 });
  ok('a rack of three starts full', r4.stores === 3);
  RNG.released(r4); RNG.released(r4);
  ok('the rack empties a store at a time', r4.stores === 1);
  for (let i = 0; i < 200; i++) RNG.tick(r4, {}, 1 / 20);
  ok('and refills a store at a time, back to full', r4.stores === 3, r4.stores, 3);
  ok('the rack is clamped', RNG.start(R, 0, 'drop', { rack: 99 }).rack === 4);
  const r2 = RNG.start(R, 0, 'drop', { runFor: 25 });
  ok('the run length has a floor', RNG.start(R, 0, 'drop', { runFor: 5 }).runFor === 20);
  let over = false;
  for (let i = 0; i < 1000; i++) for (const e of RNG.tick(r2, {}, 1 / 20)) if (e[0] === 'over') over = true;
  ok('a run ends itself when the clock runs out', over && r2.over);
  ok('the run length is clamped', RNG.start(R, 0, 'drop', { runFor: 99999 }).runFor === 1800);
}

/* ====================================================================
   Flying it: a bomber that carries the tier's store, works the live
   targets nearest first, dives, and releases when the predicted impact
   point is on the target. Angle mode, because that is what a loaded
   quad wants.
   ==================================================================== */
function bomb(acClean, tierIdx, mode, seconds) {
  const tier = RNG.tierAt(tierIdx);
  const payCfg = PAY.norm(RNG.storeFor(tier, acClean, mode), acClean);
  const loaded = PAY.attach(acClean, payCfg);
  const run = RNG.start(R, tierIdx, mode, { runFor: seconds || 120, rack: payCfg.n || 1 });
  const env = {
    rho: FL.RHO0, wind: [tier.wind * Math.cos(0.6), tier.wind * Math.sin(0.6), 0],
    battery: false, crashes: false, terrain: null,
  };
  const dt = 1 / 200;
  const s = FL.makeState();
  /* Carrying a store and not carrying one are two different aircraft, and
     which one we are flying has to follow the store count rather than be
     tracked by hand. */
  const rack = {}; // one built aircraft per number of stores still on board
  const acNow = () => {
    // in impact mode the aircraft IS the munition, so it is loaded all the way in
    if (mode === 'impact') return loaded;
    if (run.stores <= 0) return acClean;
    const k = run.stores;
    if (!rack[k]) rack[k] = PAY.attach(acClean, PAY.norm(Object.assign({}, payCfg, { n: k }), acClean));
    return rack[k];
  };
  const perch = { n: R.perch.n, e: R.perch.e, aglM: R.perch.up, speedMs: 8, yawDeg: 0 };
  FL.reset(s, loaded, perch, 20, null);

  const snapOf = () => ({ n: s.p[0], e: s.p[1], up: -s.p[2], vn: s.v[0], ve: s.v[1], vd: s.v[2] });
  let prev = snapOf();
  const air = [];
  let target = null, aimT = 0, lastOff = Infinity;

  /* What to shoot next: near, and not the one just shot at. Spreading the
     run over the range is what a rep-rate number is supposed to measure —
     hammering one pad would flatter it. */
  const pick = () => {
    let best = null;
    for (const id of run.live) {
      const tg = R.targets.find((x) => x.id === id);
      const p = RNG.posOf(R, tg, run.clock);
      const d = Math.hypot(p.n - s.p[0], p.e - s.p[1]);
      const k = run.byTarget[id].shots * 18 + d;
      if (!best || k < best.k) best = { t: tg, p, d, k };
    }
    return best;
  };

  for (let i = 0; run.t < run.runFor; i++) {
    RNG.tick(run, snapOf(), dt);
    if (run.over) break;
    if (!target || run.clock - aimT > 10) { target = pick(); aimT = run.clock; lastOff = Infinity; }
    const tp = RNG.posOf(R, target.t, run.clock);
    const kind = target.t.kind;

    /* Where to be, and how fast. A trench only counts if the store comes
       down into it, and a store's arrival angle is atan(height / ground
       run) — so a trench is flown high and SLOW. Dropping from 70 m at
       18 m/s arrives at about 46 degrees and bounces off a 50 degree
       slot; the same height at 8 m/s arrives at 65 and goes in. That is
       a real technique, not a workaround, and it is the reason the
       trenches are in the ladder. */
    const steepNeeded = kind === 'trench' ? target.t.steep : 0;
    let wantN = tp.n, wantE = tp.e;
    const range0 = Math.hypot(tp.n - s.p[0], tp.e - s.p[1]);
    /* Impact mode is perch-and-dive: hold height while closing, then come
       down the last stretch. Flying the whole range at target height just
       puts it in the ground short of everything, which is what the first
       version of this did. */
    /* A dive aimed AT the target, not short of it: height above the
       target proportional to the ground still to run, which is a straight
       30-degree line in. An earlier version levelled off twenty metres
       out and flew into the ground short of every pad on the range. */
    let wantUp = mode === 'impact'
      ? (tp.up || 0) + Math.min(45, range0 * 0.6)
      : kind === 'trench' ? 75 : 55;
    /* A small target is flown at slowly. Diving a 3.6 m pad at 26 m/s
       gives the controller a tenth of a second to be right; the real
       technique is to take the speed off on the way in, and the pilot
       below does the same. */
    let vCap = mode === 'impact'
      ? Math.min(26, 9 + RNG.radiusOf(target.t, tier) * 2.2)
      : kind === 'trench' ? 10 : 16;
    if (kind === 'window') {
      // line up on the window's heading, short of it, at its height
      const hdg = target.t.yawDeg * Math.PI / 180;
      const back = mode === 'impact' ? 30 : 22;
      wantN = tp.n - Math.cos(hdg) * back; wantE = tp.e - Math.sin(hdg) * back;
      wantUp = mode === 'impact' ? (tp.up || 0) + Math.min(30, Math.max(0, range0 - 25) * 0.5) : (tp.up || 0) + 1.0;
      vCap = mode === 'impact' ? 22 : 12;
    }

    /* The release, decided the way the reticle decides it: predict where a
       store let go now would land, and let go when that point is on the
       target — or when it was closer last frame than it is now, which is
       the moment of closest approach and the last chance. */
    if (mode === 'drop' && run.stores > 0 && kind !== 'window') {
      const p = PAY.predict(s, acNow(), env);
      if (p) {
        const fut = RNG.posOf(R, target.t, run.clock + p.t);
        const rr = RNG.radiusOf(target.t, tier);
        const off = Math.hypot(p.n - fut.n, p.e - fut.e) / rr;
        const steepOk = !steepNeeded || RNG.arrivalAngle({ n: p.n, e: p.e, up: 0 }, snapOf()) >= steepNeeded + 3;
        const closing = off > lastOff && lastOff < 1.5;
        if (steepOk && (off < 0.5 || closing)) {
          const flying = acNow();            // the aircraft that still has it
          if (!RNG.released(run)) { lastOff = off; continue; }
          const st = PAY.release(s, flying);
          air.push(st);
          lastOff = Infinity;
        } else lastOff = off;
      }
    }
    /* A window is not dropped at, it is flown through — in drop mode the
       store is released on the run-in so that it carries through the
       frame on the aircraft's own velocity. */
    if (mode === 'drop' && run.stores > 0 && kind === 'window') {
      const hdg = target.t.yawDeg * Math.PI / 180;
      const along = (tp.n - s.p[0]) * Math.cos(hdg) + (tp.e - s.p[1]) * Math.sin(hdg);
      const across = Math.abs(-(tp.n - s.p[0]) * Math.sin(hdg) + (tp.e - s.p[1]) * Math.cos(hdg));
      const dh = Math.abs(-s.p[2] - (tp.up || 0));
      const vfwd = s.v[0] * Math.cos(hdg) + s.v[1] * Math.sin(hdg);
      if (along > 2 && along < 14 && across < 1.0 && dh < 1.0 && vfwd > 6) {
        const flying = acNow();
        if (RNG.released(run)) air.push(PAY.release(s, flying));
      }
    }

    // stores in the air: windows are crossed in flight, everything else lands
    for (let k = air.length - 1; k >= 0; k--) {
      const st = air[k];
      const before = { n: st.p[0], e: st.p[1], up: -st.p[2] };
      const done = PAY.fly(st, env, dt) !== 'air';
      const at = { n: st.p[0], e: st.p[1], up: -st.p[2] };
      if (done) { RNG.hit(run, at, before); air.splice(k, 1); continue; }
      if (RNG.flying(run, at, before)) air.splice(k, 1);
    }

    /* The pilot: angle mode, lean toward the point we want to be over,
       throttle on the height error, nose where we are going. Crude on
       purpose — if a crude pilot keeps the attempt rate up, the layout is
       dense enough, which is the only thing this is measuring. */
    const ac = acNow();
    const dn = wantN - s.p[0], de = wantE - s.p[1];
    const dist = Math.hypot(dn, de);
    const hdgWant = Math.atan2(de, dn);
    const yaw = FL.eulerFromMat(FL.quatToMat(s.q)).yaw;
    const dyaw = Math.atan2(Math.sin(hdgWant - yaw), Math.cos(hdgWant - yaw));
    const hErr = wantUp - -s.p[2];
    const vWant = Math.min(vCap, 0.55 * dist);
    const vFwd = s.v[0] * Math.cos(yaw) + s.v[1] * Math.sin(yaw);
    const hov = PAY.bench(ac).hoverThr;
    const ctl = {
      thr: Math.max(0, Math.min(1, hov + 0.05 * hErr - 0.025 * -s.v[2])),
      e: Math.max(-1, Math.min(1, -(vWant - vFwd) * 0.09)),
      a: Math.max(-1, Math.min(1, dyaw * 0.9)),
      r: Math.max(-1, Math.min(1, dyaw * 0.8)),
      armed: true, mode: 'angle',
    };
    FL.step(s, ac, ctl, env, dt);

    const now = snapOf();
    if (mode === 'impact') {
      if (RNG.strike(run, now, prev)) { FL.reset(s, ac, perch, 20, null); target = null; }
      // flew into the ground: that is a miss, and back to the perch
      else if (now.up <= 0.3 && run.live.every((id) => {
        const tg = R.targets.find((x) => x.id === id), tpp = RNG.posOf(R, tg, run.clock);
        return Math.hypot(now.n - tpp.n, now.e - tpp.e) > RNG.radiusOf(tg, tier) + 3;
      })) {
        RNG.missed(run);
        FL.reset(s, ac, perch, 20, null); target = null;
      }
    }
    prev = now;
    if (!Number.isFinite(s.p[0] + s.p[2])) { FL.reset(s, acNow(), perch, 20, null); }
  }
  return { run, card: RNG.card(run) };
}

/* ---------------- fly every tier ---------------- */
{
  const only = process.argv[2] ? +process.argv[2] - 1 : null;
  const q7 = FL.build(FL.DEFS.q7);
  console.log('\nDrop runs, 7" quad, two minutes a tier:');
  console.log('  tier                                     shots  hits   rate  shots/min  score  medal');
  for (let i = 0; i < RNG.TIERS.length; i++) {
    if (only !== null && i !== only) continue;
    const { card: c } = bomb(q7, i, 'drop', 120);
    const t = RNG.TIERS[i];
    console.log(`  ${t.name.padEnd(40)} ${String(c.shots).padStart(5)} ${String(c.hits).padStart(5)} ${(c.rate * 100).toFixed(0).padStart(5)}% ${c.perMin.toFixed(1).padStart(10)} ${String(c.score).padStart(6)}  ${c.medal || '-'}`);
    /* The complaint this range answers, as a number. The floor is lower on
       the hard tiers because the flying is genuinely slower there — a
       heavy rack, a crawl over a trench, a wait for a truck — but it is
       never allowed near the one-attempt-per-sortie that the combat sims
       give you. The pilot above is crude on purpose, so a person should
       beat these numbers rather than match them. */
    const floor = i < 3 ? 10 : 3;
    ok(`tier ${i + 1} gives at least ${floor} attempts a minute`, c.perMin >= floor, c.perMin, `>= ${floor} / min`);
    ok(`tier ${i + 1} can be hit`, c.hits > 0, c.hits, '> 0 hits');
    ok(`tier ${i + 1} par is reachable`, c.score > 0.2 * t.par, c.score, `> ${Math.round(0.2 * t.par)} (a fifth of par ${t.par})`);
    ok(`tier ${i + 1} counts every shot as a hit or a miss`, c.hits <= c.shots);
  }
}

/* ---------------- the heavy frames the range was asked for ----------------
   The 7-inch is the default, but the point of the payload model is the
   13-inch carrying three kilos, so it gets flown too: a frame at 2.5:1
   loaded still has to produce repetitions, or the ladder is only a ladder
   for the light quad. */
{
  console.log('\nTier 2 (the frame\'s own store), two minutes each:');
  for (const id of ['q7', 'q13']) {
    const ac = FL.build(FL.DEFS[id]);
    const { card: c } = bomb(ac, 1, 'drop', 120);
    const pay = PAY.norm(RNG.storeFor(1, ac, 'drop'), ac);
    const b = PAY.bench(PAY.attach(ac, pay));
    console.log(`  ${ac.name.padEnd(26)} ${(pay.mass * pay.n).toFixed(0).padStart(5)} g  hover ${(b.hoverThr * 100).toFixed(0)}%  T/W ${b.tw.toFixed(2)}:1  ->  ${String(c.shots).padStart(3)} attempts, ${String(c.hits).padStart(3)} hits, ${c.perMin.toFixed(1)}/min`);
    ok(`${id} gets at least 6 attempts a minute loaded`, c.perMin >= 6, c.perMin, '>= 6 / min');
    ok(`${id} can hit something loaded`, c.hits > 0, c.hits, '> 0');
  }
}

/* ---------------- and in impact mode ---------------- */
{
  const q7 = FL.build(FL.DEFS.q7);
  console.log('\nImpact runs (the aircraft is the munition), 7" quad:');
  for (const i of [0, 3, 5]) {
    const { card: c } = bomb(q7, i, 'impact', 120);
    console.log(`  ${RNG.TIERS[i].name.padEnd(40)} ${String(c.hits).padStart(5)} hits in ${c.seconds.toFixed(0)} s   ${c.hitsPerMin.toFixed(1)} / min   score ${c.score}`);
    ok(`impact mode scores on tier ${i + 1}`, c.hits > 0, c.hits, '> 0');
    ok(`impact mode respawns fast enough to rep on tier ${i + 1}`, c.hitsPerMin >= 2, c.hitsPerMin, '>= 2 / min');
  }
}

/* ---------------- the card ---------------- */
{
  const run = RNG.start(R, 0, 'drop', { runFor: 120 });
  const pad = R.targets.find((t) => t.id === 'pad-a');
  const from = { n: pad.n, e: pad.e, up: 40 };
  for (let i = 0; i < 12; i++) { shoot(run, { n: pad.n, e: pad.e, up: 0 }, from); run.t += 5; }
  const c = RNG.card(run);
  ok('the card counts the shots', c.shots === 12);
  ok('twelve of twelve is a full rate', c.rate === 1);
  ok('a full rate unlocks the next tier', c.unlocks);
  ok('the card carries a medal', !!c.medal, c.medal, 'gold/silver/bronze');
  ok('the card reports attempts a minute', c.perMin > 0);
  ok('too few shots does not unlock', !RNG.card(Object.assign(RNG.start(R, 0, 'drop'), { shots: 2, hits: 2, t: 10 })).unlocks);
  ok('a poor rate does not unlock', !RNG.card(Object.assign(RNG.start(R, 0, 'drop'), { shots: 20, hits: 4, t: 60 })).unlocks);
  ok('the top tier unlocks nothing further', !RNG.card(Object.assign(RNG.start(R, 5, 'drop'), { shots: 20, hits: 20, t: 60 })).unlocks);
  ok('medalFor agrees with the card', RNG.medalFor(run.score, 0) === c.medal);
  ok('a lap was timed', c.laps.length === 0 || c.bestLap > 0);
}

/* ---------------- laps ---------------- */
{
  const run = RNG.start(R, 0, 'drop', { runFor: 300 });
  const live = run.live.map((id) => R.targets.find((t) => t.id === id));
  ok('tier 1 has four live pads', live.length === 4);
  for (const t of live) { run.clock += 8; shoot(run, { n: t.n, e: t.e, up: 0 }, { n: t.n, e: t.e, up: 40 }); }
  ok('hitting every live target closes a lap', run.laps.length === 1, run.laps.length, 1);
  near('the lap was timed from the run clock', run.laps[0], 32, 0.01);
  ok('the next lap starts clean', Object.keys(run.engaged).length === 0);
}

console.log(`\n${checks - fails}/${checks} checks passed`);
process.exit(fails ? 1 : 0);
