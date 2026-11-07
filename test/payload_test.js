/* Payloads: the derived loaded aircraft, the release, and the ballistics.
   node test/payload_test.js [aircraft-id]

   The point of the module is that a loaded aircraft is a real aircraft, so
   this checks it the way you would check any aircraft: the mass properties
   against closed form, the CG against the definition of a CG, the release
   against conservation, and the ballistics against the parabola they have
   to become when the drag goes away. */
const FL = require('../src/physics.js');
const PAY = require('../src/payload.js');

let fails = 0, checks = 0;
const G = FL.G;
function ok(name, cond, got, want) {
  checks++;
  if (cond) return;
  fails++;
  console.log(`  FAIL  ${name}` + (got !== undefined ? `\n          got  ${got}\n          want ${want}` : ''));
}
function near(name, got, want, tol) {
  ok(name, Math.abs(got - want) <= tol, got.toPrecision(6), `${want.toPrecision(6)} ±${tol}`);
}

const which = process.argv[2];
const IDS = (which ? [which] : ['q7', 'q13', 'quad']).filter((id) => FL.DEFS[id]);
if (!IDS.length) { console.error(`no such aircraft: ${which}`); process.exit(1); }

/* ---------- mass properties ---------- */
for (const id of IDS) {
  const clean = FL.build(FL.DEFS[id]);
  console.log(`\n${clean.name}  (${id})`);
  const pay = PAY.norm({ store: PAY.suggest(clean), n: 1 }, clean);
  const sh = PAY.shapeOf(pay);
  const loaded = PAY.attach(clean, pay);
  const mp = PAY.totalMass(pay);

  ok('a clean aircraft comes back as itself', PAY.attach(clean, { store: 'none' }) === clean);
  ok('attach does not touch the aircraft it was given', clean.mass === FL.DEFS[id].mass, clean.mass, FL.DEFS[id].mass);
  near('loaded mass', loaded.mass, clean.mass + mp, 1e-9);

  /* The CG is the point the mass balances about. Sum m·r over both pieces
     in the LOADED frame and it has to come out at the origin, because the
     origin of a built aircraft is its CG — that is the whole invariant the
     re-referencing exists to preserve. */
  const rp = PAY.mountAt(clean, pay, sh);
  const cg = loaded.payload.cg;
  const dBody = [-cg[0], 0, -cg[2]];
  const dStore = [rp[0] - cg[0], 0, rp[2] - cg[2]];
  for (const k of [0, 2]) near(`Σ m·r = 0 on axis ${k}`, clean.mass * dBody[k] + mp * dStore[k], 0, 1e-9);

  /* Inertia: parallel axis, done by hand. */
  const r2 = Math.pow(sh.d / 2000, 2), L2 = Math.pow(sh.len / 1000, 2);
  const Ip = [mp * r2 * 0.5, (mp * (3 * r2 + L2)) / 12, (mp * (3 * r2 + L2)) / 12];
  const want = [
    clean.I[0] + clean.mass * dBody[2] ** 2 + Ip[0] + mp * dStore[2] ** 2,
    clean.I[1] + clean.mass * (dBody[0] ** 2 + dBody[2] ** 2) + Ip[1] + mp * (dStore[0] ** 2 + dStore[2] ** 2),
    clean.I[2] + clean.mass * dBody[0] ** 2 + Ip[2] + mp * dStore[0] ** 2,
  ];
  for (let k = 0; k < 3; k++) near(`I[${k}] by parallel axis`, loaded.I[k], want[k], 1e-9);
  ok('inertia grows faster than mass', loaded.I[1] / clean.I[1] > loaded.mass / clean.mass,
    (loaded.I[1] / clean.I[1]).toFixed(3), `> ${(loaded.mass / clean.mass).toFixed(3)}`);

  /* Everything that lives in the body frame moved by exactly −cg. */
  for (let i = 0; i < 4; i++) {
    near(`motor ${i} x re-referenced`, loaded.motors[i][0], clean.motors[i][0] - cg[0], 1e-12);
    near(`motor ${i} y re-referenced`, loaded.motors[i][1], clean.motors[i][1] - cg[1], 1e-12);
  }
  for (let k = 0; k < 3; k++) near(`FPV camera re-referenced, axis ${k}`, loaded.fpvCam[k], clean.fpvCam[k] - cg[k], 1e-12);
  ok('the store became a contact point', !!loaded.points.find((p) => p.name === 'payload'));
  ok('the store became a drag point', loaded.dragPts && loaded.dragPts.length === 1);
  ok('the clean aircraft has no drag points', !clean.dragPts);

  /* The bench numbers, and the direction each one has to move. */
  const b = PAY.bench(clean), l = PAY.bench(loaded);
  console.log(`  payload        ${(mp * 1000).toFixed(0)} g  (${sh.name})`);
  console.log(`  mass           ${(b.mass * 1000).toFixed(0)} g  ->  ${(l.mass * 1000).toFixed(0)} g`);
  console.log(`  hover throttle ${(b.hoverThr * 100).toFixed(1)}%  ->  ${(l.hoverThr * 100).toFixed(1)}%`);
  console.log(`  thrust/weight  ${b.tw.toFixed(2)}:1  ->  ${l.tw.toFixed(2)}:1   (sagged ${b.twSag.toFixed(2)} -> ${l.twSag.toFixed(2)})`);
  console.log(`  pitch authority${b.pitchAccel.toFixed(0)} ->  ${l.pitchAccel.toFixed(0)} rad/s^2`);
  console.log(`  stop a 15 m/s descent  ${b.stopTime.toFixed(2)} s  ->  ${l.stopTime.toFixed(2)} s`);
  console.log(`  CG moved       ${(l.cg[0] * 1000).toFixed(1)} mm fwd, ${(l.cg[2] * 1000).toFixed(1)} mm down`);
  ok('hover throttle went up', l.hoverThr > b.hoverThr);
  ok('thrust-to-weight went down', l.tw < b.tw);
  ok('pitch authority went down', l.pitchAccel < b.pitchAccel);
  ok('the pullout got slower', l.stopTime > b.stopTime);
  ok('the CG moved down', l.cg[2] > 0);
  ok('it can still hover on the sticks', l.hoverThr < 1, l.hoverThr.toFixed(3), '< 1');
  ok('maxLift leaves 1.7:1', Math.abs((4 * clean.motor.Tmax) / ((clean.mass + PAY.maxLift(clean) / 1000) * G) - 1.7) < 0.02);
}

/* ---------- it actually flies, and it flies worse ---------- */
{
  const clean = FL.build(FL.DEFS.q7);
  const loaded = PAY.attach(clean, PAY.norm({ store: 's600' }, clean));
  const env = { rho: FL.RHO0, wind: [0, 0, 0], battery: true, crashes: false };
  const air = (alt, V) => ({ n: 0, e: 0, aglM: alt, speedMs: V || 0, yawDeg: 0 });
  const fly = (ac, ctl, n, start) => {
    const s = FL.makeState();
    FL.reset(s, ac, start || air(80), 20, null);
    for (let i = 0; i < n; i++) FL.step(s, ac, Object.assign({ a: 0, e: 0, r: 0, armed: true }, ctl), env, 1 / 200);
    return s;
  };

  /* Hold the throttle the bench says holds a hover, and see whether it
     does: a second to settle the pack and the spool, then two seconds
     measured. This is the one check that says the bench numbers are the
     same physics as the sim and not a second opinion about it. */
  const hoverDrift = (ac) => {
    const s = FL.makeState();
    FL.reset(s, ac, air(80), 20, null);
    const thr = PAY.bench(ac).hoverThr;
    const ctl = { thr, a: 0, e: 0, r: 0, armed: true };
    for (let i = 0; i < 200; i++) FL.step(s, ac, ctl, env, 1 / 200);
    const z0 = -s.p[2];
    for (let i = 0; i < 400; i++) FL.step(s, ac, ctl, env, 1 / 200);
    return -s.p[2] - z0;
  };
  const dc = hoverDrift(clean), dl = hoverDrift(loaded);
  console.log(`\n7" quad, two seconds at the bench hover throttle:  clean ${dc.toFixed(2)} m  loaded ${dl.toFixed(2)} m`);
  ok('clean quad holds the bench hover throttle', Math.abs(dc) < 1.5, dc.toFixed(2), '|drift| < 1.5 m');
  ok('loaded quad holds the bench hover throttle', Math.abs(dl) < 1.5, dl.toFixed(2), '|drift| < 1.5 m');

  /* "Sluggish" is not a lower rate — a full stick commands the same rate on
     both and the mixer gets there either way. It is how long it takes to
     get there: the same moment against more inertia. So measure the rise,
     not the steady state. */
  /* The rate loop is inertia-compensated — it commands an angular
     acceleration and multiplies by the aircraft's own inertia to get a
     moment — so the sticks feel the same loaded. That is not a bug to be
     tuned out, it is the trap the loaded aircraft sets, and it is worth a
     check of its own so nobody "fixes" it later. */
  const peakRate = (ac) => {
    const s = FL.makeState();
    FL.reset(s, ac, air(300), 20, null);
    const ctl = { thr: PAY.bench(ac).hoverThr, a: 0, e: 1, r: 0, armed: true };
    let pk = 0;
    for (let i = 0; i < 600; i++) { FL.step(s, ac, ctl, env, 1 / 400); pk = Math.max(pk, Math.abs(s.w[1])); }
    return pk * 57.3;
  };
  const kc = peakRate(clean), kl = peakRate(loaded);
  console.log(`\n7" quad, peak pitch rate on a full stick:  clean ${kc.toFixed(0)} deg/s  loaded ${kl.toFixed(0)} deg/s  (asked for ${FL.actualRate(1, clean.rates.pitch).toFixed(0)})`);
  ok('the mixer still delivers the commanded rate loaded', Math.abs(kl - kc) / kc < 0.08, kl.toFixed(0), `within 8% of ${kc.toFixed(0)}`);

  /* What does degrade: every deceleration. More mass behind the same drag
     and the same thrust. */
  const stopDist = (ac) => {
    const s = FL.makeState();
    FL.reset(s, ac, { n: 0, e: 0, aglM: 300, speedMs: 20, yawDeg: 0 }, 20, null);
    const x0 = s.p[0];
    for (let i = 0; i < 6000; i++) {
      if (Math.hypot(s.v[0], s.v[1]) < 0.5) break;
      FL.step(s, ac, { thr: PAY.bench(ac).hoverThr * 1.3, a: 0, e: -1, r: 0, armed: true, mode: 'angle' }, env, 1 / 400);
    }
    return s.p[0] - x0;
  };
  const sc = stopDist(clean), sl = stopDist(loaded);
  console.log(`7" quad, nose-up deceleration to a stop from 20 m/s:  clean ${sc.toFixed(0)} m  loaded ${sl.toFixed(0)} m`);
  ok('the loaded quad takes longer to stop', sl > sc * 1.05, sl.toFixed(0), `> ${(sc * 1.05).toFixed(0)} m`);

  /* The dive pullout, which is the complaint this whole module exists to
     reproduce: how much height it takes to arrest a 25 m/s descent on full
     throttle and full back stick. Less thrust-to-weight, more height. */
  const pullout = (ac) => {
    const s = FL.makeState();
    FL.reset(s, ac, { n: 0, e: 0, aglM: 400, speedMs: 1, yawDeg: 0 }, 20, null);
    s.v = [0, 0, 25];
    const z0 = -s.p[2];
    for (let i = 0; i < 2000; i++) {
      FL.step(s, ac, { thr: 1, a: 0, e: 1, r: 0, armed: true }, env, 1 / 200);
      if (s.v[2] <= 0) break;
    }
    return z0 - -s.p[2];
  };
  const hc = pullout(clean), hl = pullout(loaded);
  console.log(`7" quad, height to arrest a 25 m/s descent:  clean ${hc.toFixed(1)} m  loaded ${hl.toFixed(1)} m`);
  ok('the loaded pullout costs more height', hl > hc * 1.1, hl.toFixed(1), `> ${(hc * 1.1).toFixed(1)} m`);

  /* The store's drag acts below the CG, so in fast forward flight it
     pitches the nose down. In acro the rate controller holds the rate at
     zero, so the moment does not show up as attitude — it shows up as the
     standing differential the mixer has to hold to cancel it. Front
     motors work harder to keep the nose up. */
  const trimDiff = (ac) => {
    const s = fly(ac, { thr: 0.6 }, 400, air(120, 28));
    return (s.mot[0] + s.mot[1]) - (s.mot[2] + s.mot[3]);
  };
  const tc = trimDiff(clean), tl = trimDiff(loaded);
  console.log(`7" quad at 28 m/s, front-minus-rear motor command:  clean ${tc.toFixed(4)}  loaded ${tl.toFixed(4)}`);
  ok('a slung store makes the quad hold the nose up against its drag', tl > tc + 1e-4, tl.toFixed(4), `> ${tc.toFixed(4)}`);

  /* And the release transient: at the throttle that was holding a loaded
     hover, the clean aircraft climbs away. */
  {
    const s = FL.makeState();
    FL.reset(s, loaded, air(80), 20, null);
    const thr = PAY.bench(loaded).hoverThr;
    const ctl = { thr, a: 0, e: 0, r: 0, armed: true };
    for (let i = 0; i < 200; i++) FL.step(s, loaded, ctl, env, 1 / 200);
    const store = PAY.release(s, loaded);
    ok('the store is released below the aircraft', store.p[2] > s.p[2]);
    for (let i = 0; i < 200; i++) FL.step(s, clean, ctl, env, 1 / 200);
    ok('it leaps when the store goes', s.v[2] < -2, s.v[2].toFixed(2), '< -2 m/s (climbing)');
    console.log(`release at the loaded hover throttle: climbing at ${(-s.v[2]).toFixed(1)} m/s a second later`);
  }
}

/* ---------- release: a clean split conserves what it must ---------- */
{
  const clean = FL.build(FL.DEFS.q13);
  const pay = PAY.norm({ store: 's3000' }, clean);
  const loaded = PAY.attach(clean, pay);
  const s = FL.makeState();
  FL.reset(s, loaded, 'air', 100, null);
  s.v = [12, -3, 2];
  s.w = [0.4, -0.7, 0.2];

  const mt = loaded.mass, mp = loaded.payload.mass, mb = clean.mass;
  const R = FL.quatToMat(s.q);
  const pBefore = [s.v[0] * mt, s.v[1] * mt, s.v[2] * mt];
  const wBefore = s.w.slice();
  const pCM = s.p.slice();

  const store = PAY.release(s, loaded);
  ok('release returns a store', !!store);
  near('the store carries its share of the mass', store.mass, mp, 1e-9);
  for (let k = 0; k < 3; k++) near(`angular velocity is unchanged on axis ${k}`, s.w[k], wBefore[k], 1e-12);
  for (let k = 0; k < 3; k++) {
    near(`linear momentum is conserved on axis ${k}`, mb * s.v[k] + mp * store.v[k], pBefore[k], 1e-9);
    // the two CMs still straddle the old one
    near(`the centre of mass did not move on axis ${k}`, (mb * s.p[k] + mp * store.p[k]) / mt, pCM[k], 1e-9);
  }
  // and the store starts where it hung, not at the aircraft's CG
  const rw = FL.mulMV(R, loaded.payload.r);
  for (let k = 0; k < 3; k++) near(`the store starts where it hung, axis ${k}`, store.p[k], pCM[k] + rw[k], 1e-9);
  ok('releasing nothing returns null', PAY.release(FL.makeState(), clean) === null);
}

/* ---------- ballistics ---------- */
{
  // with the drag taken away it has to be a parabola
  const st = { p: [0, 0, -100], v: [20, 0, 0], mass: 1, CdA: 0, spin: 0, t: 0 };
  const env = { rho: 0, wind: [0, 0, 0], terrain: null };
  let r = 'air';
  while (r === 'air') r = PAY.fly(st, env, 1 / 400);
  const tFall = Math.sqrt((2 * 100) / G);
  near('drag-free fall time', st.t, tFall, 0.01);
  near('drag-free range', st.p[0], 20 * tFall, 0.1);

  // with drag it falls slower and goes less far, and the wind blows it
  const drop = (CdA, wind) => {
    const s2 = { p: [0, 0, -100], v: [20, 0, 0], mass: 0.6, CdA, spin: 0, t: 0 };
    const e2 = { rho: FL.RHO0, wind: wind || [0, 0, 0], terrain: null };
    while (PAY.fly(s2, e2, 1 / 400) === 'air');
    return s2;
  };
  const a = drop(0), b = drop(PAY.storeCdA(PAY.STORES.s600));
  ok('drag shortens the throw', b.p[0] < a.p[0], b.p[0].toFixed(2), `< ${a.p[0].toFixed(2)}`);
  ok('drag lengthens the fall', b.t > a.t, b.t.toFixed(3), `> ${a.t.toFixed(3)}`);
  const w = drop(PAY.storeCdA(PAY.STORES.s600), [0, 8, 0]);
  ok('a crosswind blows it downwind', w.p[1] > 1, w.p[1].toFixed(2), '> 1 m east');
  console.log(`\n600 g store, 20 m/s at 100 m:  no drag ${a.p[0].toFixed(1)} m,  with drag ${b.p[0].toFixed(1)} m,  8 m/s crosswind ${w.p[1].toFixed(1)} m of drift`);
  const sand = drop(PAY.storeCdA(PAY.STORES.sand));
  ok('a tumbling bag drags harder than a finned store', sand.p[0] < b.p[0]);
}

/* ---------- predict agrees with flying it ---------- */
{
  const clean = FL.build(FL.DEFS.q7);
  const loaded = PAY.attach(clean, PAY.norm({ store: 's600' }, clean));
  const s = FL.makeState();
  FL.reset(s, loaded, 'air', 90, null);
  s.v = [18, 4, 1];
  const env = { rho: FL.RHO0, wind: [2, -1, 0], terrain: null };
  const p = PAY.predict(s, loaded, env);
  ok('predict returns an impact point', !!p);

  const st = PAY.release(s, loaded);
  while (PAY.fly(st, env, 1 / 400) === 'air');
  near('predicted north within a metre of flown', p.n, st.p[0], 1.0);
  near('predicted east within a metre of flown', p.e, st.p[1], 1.0);
  near('predicted time of fall', p.t, st.t, 0.1);
  console.log(`predicted impact  ${p.n.toFixed(1)} N ${p.e.toFixed(1)} E after ${p.t.toFixed(2)} s;  flown ${st.p[0].toFixed(1)} N ${st.p[1].toFixed(1)} E after ${st.t.toFixed(2)} s`);

  ok('predict on a clean aircraft returns null', PAY.predict(s, clean, env) === null);
}

/* ---------- settings are range-checked ---------- */
{
  const clean = FL.build(FL.DEFS.q7);
  ok('rubbish gives a clean aircraft', PAY.norm(null, clean).store === 'none');
  ok('an unknown store is refused', PAY.norm({ store: 'nuke' }, clean).store === 'none');
  ok('a prototype key is not a field we look for', !('polluted' in PAY.norm(JSON.parse('{"store":"s600","__proto__":{"polluted":1}}'), clean)));
  const big = PAY.norm({ store: 'custom', mass: 99999, n: 4 }, clean);
  ok('a mass the frame cannot lift is clamped', big.mass * big.n <= PAY.maxLift(clean) + 1, big.mass * big.n, `<= ${PAY.maxLift(clean)}`);
  ok('the count is clamped', PAY.norm({ store: 's600', n: 99 }, clean).n === 4);
  ok('a clamped setting still builds', !!PAY.attach(clean, big).payload);
}

console.log(`\n${checks - fails}/${checks} checks passed`);
process.exit(fails ? 1 : 0);
