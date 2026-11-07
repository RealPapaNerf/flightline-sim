/* =====================================================================
   Flightline payloads — hanging a store under a multirotor, and what
   happens when it goes.

   The whole module is one idea: a loaded aircraft is not the clean
   aircraft with a penalty bolted on, it is a *different aircraft*, and
   the honest way to fly it is to build that aircraft and hand it to the
   same physics. `attach()` takes a built aircraft and a store and
   returns a new built aircraft whose mass, inertia, centre of gravity,
   contact points, camera and drag are all the loaded ones. Nothing
   downstream knows a payload exists: the flight controller, the mixer,
   the battery, the ground contact, the renderer and the HUD's
   thrust-to-weight all read the same fields they always read, and they
   read the loaded values because that is what the aircraft now is.

   What a pilot feels, and where each of it comes from:

     heavy        mass goes up, so hover throttle goes up as sqrt(m) and
                  the pack sags harder at the punch (physics.js already
                  charges current for that)
     lazy pullout thrust-to-weight falls, so there is less to pull out of
                  a dive with, and the motors take the same time to spool.
                  On a 7" with 600 g it costs about 40% more height to
                  arrest the same descent
     won't stop   more mass behind the same drag and the same thrust, so
                  every deceleration takes longer and further
     tucks        the store's own drag acts below the CG, which pitches
                  the nose down as speed builds
     trims off    a store mounted forward or aft moves the CG, so the
                  mixer holds a standing offset to stay level
     leaps        on release the mass goes in one frame and the thrust
                  does not. A rigid body splitting cleanly keeps its
                  angular velocity and changes its CM velocity, which is
                  exactly what `release()` does — no impulse, no fudge

   And the one that matters most, because it is the trap: **how it
   answers the sticks barely changes at all.** The rate controller
   commands an angular *acceleration* and turns it into a moment by
   multiplying by the aircraft's own inertia — `Mx = I[0]·alpha[0] +
   gyro` in stepQuad — so a heavier quad with more inertia has a
   proportionally bigger moment demanded of it, and rotates at the same
   rate for the same stick as long as the mixer can still deliver that
   moment. On these frames it can: a full stick reaches the same peak
   rate loaded as clean, within a few per cent. A loaded quad therefore
   feels *normal* in the air and then will not stop and will not pull
   out, which is exactly the way the real thing bites. Flying the
   loaded aircraft is a throttle and energy problem, not a stick
   problem, and nothing in this module is tuned to make it feel
   otherwise.

   Centre of gravity. The body origin *is* the CG everywhere in
   physics.js, so a store that moves the CG has to move everything else
   instead. `build()` in physics.js already does this for a wing's static
   margin — it shifts strips, the body, the prop, the motors, the contact
   points, the wheels and the camera along x. attach() does the same
   thing with a 3-vector, which is the general case of that same move.

   Ballistics. A released store is a point with mass and a drag area,
   flying through the same wind the aircraft flies in, until it reaches
   the ground the terrain says is there. `fly()` is one step of that;
   `predict()` runs it forward from the aircraft's state to work out
   where a store released *now* would land, which is what draws the
   impact reticle.

   No DOM, no renderer. test/payload_test.js checks the derived aircraft
   against closed-form mass properties, checks that a clean aircraft
   comes back unchanged, and checks the ballistics against a drag-free
   parabola in the limit.
   ===================================================================== */
const PAY = (function (FL) {
  'use strict';
  const G = FL.G, RHO0 = FL.RHO0;
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

  /* ---------------- stores ----------------
     A store is described the way you would weigh one on the bench: grams,
     millimetres and a drag coefficient. `CdA` is worked out from the
     frontal area and Cd rather than given, so changing the size changes
     how it falls.

       mass   grams
       d      body diameter, mm
       len    length, mm
       Cd     drag coefficient on the frontal area, nose-first
       fins   true if it trails nose-first instead of tumbling

     A store without fins tumbles, and a tumbling store has roughly
     twice the drag area of the same store flying nose-first and
     scatters: `spread` is the 1-sigma lateral scatter per second of
     fall, which is what makes an unfinned store a close-range weapon. */
  const STORES = {
    marker: { id: 'marker', name: 'Chalk marker', mass: 250, d: 60, len: 140, Cd: 0.6, fins: false, cls: 7, blurb: 'A 250 g chalk marker. Barely changes how the quad flies, which makes it the one to learn the release point on.' },
    s600: { id: 's600', name: '600 g practice store', mass: 600, d: 75, len: 230, Cd: 0.35, fins: true, cls: 7, blurb: 'Finned, 600 g. What a 7-inch frame carries without arguing: hover throttle up about a sixth, still agile.' },
    s1500: { id: 's1500', name: '1.5 kg practice store', mass: 1500, d: 100, len: 320, Cd: 0.32, fins: true, cls: 10, blurb: 'Finned, 1.5 kg. A 10-inch load: the quad is noticeably lazy and the dive pullout needs planning.' },
    s3000: { id: 's3000', name: '3 kg practice store', mass: 3000, d: 130, len: 420, Cd: 0.3, fins: true, cls: 13, blurb: 'Finned, 3 kg. A 13-inch load. Thrust-to-weight under 2.5:1 — you fly it on the throttle, not on the sticks.' },
    sand: { id: 'sand', name: '1 kg sand bag', mass: 1000, d: 120, len: 160, Cd: 0.9, fins: false, cls: 10, blurb: 'A kilo of sand in a bag. Tumbles, drags hard and scatters: short range only, and the wind owns it.' },
  };
  const STORE_IDS = Object.keys(STORES);

  /* The store each class of frame gets offered first. Keyed by the prop
     diameter in inches, which is the number on the box. */
  function suggest(ac) {
    if (!ac || ac.kind !== 'quad') return null;
    const inch = (ac.motor.D / 0.0254);
    return inch >= 12 ? 's3000' : inch >= 9 ? 's1500' : inch >= 6 ? 's600' : 'marker';
  }

  /* The most a frame should be asked to lift: enough thrust left to stop a
     descent and still have authority, which is 1.7:1 static. Returned in
     grams so it can be a slider limit. */
  function maxLift(ac) {
    if (!ac || ac.kind !== 'quad') return 0;
    const Tmax = 4 * ac.motor.Tmax;
    return Math.max(0, Math.round(((Tmax / 1.7) / G - ac.mass) * 1000));
  }

  /* ---------------- a payload setting ----------------
     What the sim stores and the panel edits. Everything is optional and
     range-checked here, so a setting read back out of old browser
     storage cannot produce a broken aircraft.

       store   a key of STORES, or 'custom'
       mass    grams, when store is 'custom' (otherwise the store's own)
       n       how many are carried, 1…4
       x       mount offset along the nose, mm (+ forward)
       z       mount offset below the frame, mm (+ down), from the belly
       armed   whether the release is live
   */
  function norm(p, ac) {
    const o = p && typeof p === 'object' ? p : {};
    const id = STORES[o.store] ? o.store : o.store === 'custom' ? 'custom' : 'none';
    if (id === 'none') return { store: 'none', mass: 0, n: 0, x: 0, z: 0 };
    const base = id === 'custom' ? null : STORES[id];
    const lift = ac ? maxLift(ac) : 8000;
    const n = clamp(Math.round(+o.n || 1), 1, 4);
    let mass = clamp(+(o.mass !== undefined ? o.mass : base ? base.mass : 500) || 0, 10, 20000);
    if (ac && mass * n > lift) mass = Math.max(10, Math.floor(lift / n));
    return {
      store: id, mass, n,
      x: clamp(+o.x || 0, -200, 200),
      z: clamp(o.z === undefined ? 0 : +o.z, -60, 300),
    };
  }
  /* The shape of one store, for a setting: a custom store is a finless
     slug whose size follows its mass at the density of the finned ones. */
  function shapeOf(p) {
    const base = STORES[p.store];
    if (base) return base;
    const k = Math.cbrt(p.mass / 600);
    return { id: 'custom', name: 'Custom store', mass: p.mass, d: 75 * k, len: 230 * k, Cd: 0.45, fins: false, cls: 0, blurb: '' };
  }
  const totalMass = (p) => (p && p.n ? (p.mass * p.n) / 1000 : 0); // kg

  /* Drag area of one store, m². A tumbling store presents about twice
     its nose-on area on average and drags at its tumbling Cd. */
  function storeCdA(sh) {
    const A = Math.PI * Math.pow(sh.d / 2000, 2);
    return sh.Cd * A * (sh.fins ? 1 : 2);
  }

  /* Where the store's own CG sits in the clean aircraft's body frame
     (FRD: +x nose, +y right, +z down), from a setting. The default z
     hangs it so its top is at the belly — the lowest existing contact
     point — which is where it would actually be strapped. */
  function mountAt(ac, p, sh) {
    const belly = (ac.points || []).reduce((a, pt) => Math.max(a, pt.p[2]), 0);
    return [p.x / 1000, 0, belly + p.z / 1000 + sh.d / 2000];
  }

  /* ---------------- attach ----------------
     The loaded aircraft. Returns the same object that was passed in when
     there is nothing to carry, so the clean case costs nothing and
     cannot drift. */
  function attach(ac, p) {
    if (!ac || ac.kind !== 'quad') return ac;
    const pay = norm(p, ac);
    const mp = totalMass(pay);
    if (mp <= 0) return ac;
    const sh = shapeOf(pay);
    const rp = mountAt(ac, pay, sh);
    const m = ac.mass, mt = m + mp;

    // the new CG, in the clean aircraft's body frame
    const rcg = [(rp[0] * mp) / mt, 0, (rp[2] * mp) / mt];
    // each piece's offset from the new CG
    const db = [-rcg[0], 0, -rcg[2]];        // the clean airframe's CG
    const dp = [rp[0] - rcg[0], 0, rp[2] - rcg[2]]; // the store's CG

    const out = JSON.parse(JSON.stringify(ac));
    out.rates = ac.rates; // shared with settings: keep the reference, don't clone it
    out.mass = mt;

    /* Inertia about the new CG: each piece's own inertia plus its mass
       times the square of its distance from the new axis (parallel
       axis). The store is a solid cylinder lying along the nose. */
    const r2 = Math.pow(sh.d / 2000, 2), L2 = Math.pow(sh.len / 1000, 2);
    const nStack = pay.n > 1 ? pay.n : 1; // several stores side by side, half a diameter apart
    const spread = nStack > 1 ? ((nStack - 1) / 2) * (sh.d / 1000) * 1.1 : 0;
    const Ip = [mp * r2 * 0.5, mp * (3 * r2 + L2) / 12, mp * (3 * r2 + L2) / 12];
    if (spread) { Ip[0] += mp * spread * spread * 0.5; Ip[2] += mp * spread * spread * 0.5; }
    out.I = [
      ac.I[0] + m * (db[1] * db[1] + db[2] * db[2]) + Ip[0] + mp * (dp[1] * dp[1] + dp[2] * dp[2]),
      ac.I[1] + m * (db[0] * db[0] + db[2] * db[2]) + Ip[1] + mp * (dp[0] * dp[0] + dp[2] * dp[2]),
      ac.I[2] + m * (db[0] * db[0] + db[1] * db[1]) + Ip[2] + mp * (dp[0] * dp[0] + dp[1] * dp[1]),
    ];

    /* Re-reference every body-frame position to the new CG. This is the
       same move build() makes for a wing's static margin, with three
       components instead of one. */
    const mv = (q) => { q[0] -= rcg[0]; q[1] -= rcg[1]; q[2] -= rcg[2]; };
    for (const s of out.strips || []) { mv(s.r); if (s.r34) mv(s.r34); }
    if (out.body && out.body.r) mv(out.body.r);
    if (out.prop && out.prop.r) mv(out.prop.r);
    for (const mo of out.motors || []) { mo[0] -= rcg[0]; mo[1] -= rcg[1]; }
    for (const pt of out.points || []) mv(pt.p);
    for (const wh of out.wheels || []) mv(wh.p);
    if (out.fpvCam) mv(out.fpvCam);

    /* The store is a contact point. If it hangs below everything else it
       is what the aircraft rests on, so it carries `foot` — otherwise a
       loaded quad on the ground would read as airborne and refuse to
       arm. A store is tough: it takes a harder arrival than the frame. */
    const bottom = dp[2] + sh.len / 2000 * (sh.fins ? 0.35 : 0) + sh.d / 2000;
    const lowest = (out.points || []).reduce((a, pt) => Math.max(a, pt.p[2]), -Infinity);
    out.points.push({ p: [dp[0], dp[1], bottom], name: 'payload', foot: bottom >= lowest - 1e-6, impact: 4, slide: 99 });

    /* The store's drag, at the store's position — so it makes a moment,
       not just a force. stepQuad() applies ac.dragPts if they are there;
       a clean aircraft has none and is untouched. */
    out.dragPts = (ac.dragPts || []).concat([{ r: [dp[0], dp[1], dp[2]], CdA: storeCdA(sh) * pay.n }]);

    out.payload = {
      pay, shape: sh, mass: mp, r: dp, cg: rcg,
      // the clean aircraft's CG relative to the loaded one: where the CM
      // jumps to on release
      clean: db,
      CdA: storeCdA(sh) * pay.n,
    };
    return out;
  }

  /* ---------------- release ----------------
     A rigid body splitting cleanly: both pieces keep the angular
     velocity they had, and each piece's CM velocity is the old CM
     velocity plus w × (that piece's CM − the old CM). No impulse is
     applied and no energy appears, so the only thing that makes the
     quad leap is that the thrust did not change and the weight did.

     Mutates the aircraft state in place and returns the store's initial
     world state, or null if there was nothing to drop.

       s   the aircraft state (FL.makeState shape)
       ac  the LOADED aircraft, from attach()
   */
  function release(s, ac) {
    const P = ac && ac.payload;
    if (!P) return null;
    const R = FL.quatToMat(s.q), w = s.w;
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const velAt = (r) => {
      const vb = cross(w, r), vw = FL.mulMV(R, vb);
      return [s.v[0] + vw[0], s.v[1] + vw[1], s.v[2] + vw[2]];
    };
    const rw = FL.mulMV(R, P.r);
    const store = {
      p: [s.p[0] + rw[0], s.p[1] + rw[1], s.p[2] + rw[2]],
      v: velAt(P.r),
      mass: P.mass / Math.max(1, P.pay.n), // one of them leaves
      shape: P.shape,
      CdA: storeCdA(P.shape),
      spin: P.shape.fins ? 0 : 1,
      t: 0,
    };
    // the aircraft's CM moves to where the clean (or lighter) aircraft's is
    const vNew = velAt(P.clean);
    s.v[0] = vNew[0]; s.v[1] = vNew[1]; s.v[2] = vNew[2];
    // and the position the state carries is that of the CM, which has moved
    const cw = FL.mulMV(R, P.clean);
    s.p[0] += cw[0]; s.p[1] += cw[1]; s.p[2] += cw[2];
    // w is unchanged: a clean split does not torque either piece
    return store;
  }

  /* ---------------- ballistics ----------------
     One step of a released store: gravity, and drag against the air it
     is actually moving through. A finless store tumbles, which both
     drags harder (already in its CdA) and scatters — `spread` is driven
     by `env.scatter`, a seeded random so a run can be replayed.

     Returns 'air', or the name of what it hit. `terrain` is the same
     object physics.js uses, or null for the flat field at z = 0. */
  function fly(st, env, dt) {
    const wind = (env && env.wind) || [0, 0, 0];
    const rho = (env && env.rho) || RHO0;
    const vr = [st.v[0] - wind[0], st.v[1] - wind[1], st.v[2] - wind[2]];
    const V = Math.hypot(vr[0], vr[1], vr[2]);
    const k = (0.5 * rho * st.CdA * V) / st.mass;
    st.v[0] += (-k * vr[0]) * dt;
    st.v[1] += (-k * vr[1]) * dt;
    st.v[2] += (G - k * vr[2]) * dt;
    if (st.spin) {
      // a tumbling store wanders: a slowly-varying side force, not white noise
      const rnd = (env && env.rnd) || Math.random;
      st.wx = (st.wx || 0) + ((rnd() * 2 - 1) * 6 - (st.wx || 0)) * Math.min(1, dt / 0.25);
      st.wy = (st.wy || 0) + ((rnd() * 2 - 1) * 6 - (st.wy || 0)) * Math.min(1, dt / 0.25);
      st.v[0] += st.wx * st.spin * 0.02 * dt * V * 0.1;
      st.v[1] += st.wy * st.spin * 0.02 * dt * V * 0.1;
    }
    st.p[0] += st.v[0] * dt; st.p[1] += st.v[1] * dt; st.p[2] += st.v[2] * dt;
    st.t += dt;
    const T = (env && env.terrain) || null;
    let gUp = 0;
    if (T) { const g = {}; T.probe(st.p[0], st.p[1], g); gUp = g.up; }
    return st.p[2] + gUp >= 0 ? 'ground' : 'air';
  }

  /* Where a store released right now would land: forward-integrate the
     ballistics from the aircraft's state until it reaches the ground.
     This is what draws the impact reticle, so it has to be cheap — a
     50 ms step and a 30 s ceiling, which is about 600 steps worst case
     and a few microseconds.

     Scatter is left out on purpose: the reticle shows where an unfinned
     store would go *on average*, and the scatter is the thing you are
     meant to discover by missing.

     Returns { n, e, up, t } in the same NED the state uses (p[0] north,
     p[1] east, p[2] down), or null if it never gets there. */
  function predict(s, ac, env, maxT) {
    const P = ac && ac.payload;
    if (!P) return null;
    const R = FL.quatToMat(s.q);
    const rw = FL.mulMV(R, P.r);
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const vb = cross(s.w, P.r), vw = FL.mulMV(R, vb);
    const st = {
      p: [s.p[0] + rw[0], s.p[1] + rw[1], s.p[2] + rw[2]],
      v: [s.v[0] + vw[0], s.v[1] + vw[1], s.v[2] + vw[2]],
      mass: P.mass / Math.max(1, P.pay.n),
      CdA: storeCdA(P.shape),
      spin: 0, t: 0,
    };
    const lim = maxT || 30, dt = 0.05;
    const e2 = { rho: (env && env.rho) || RHO0, wind: (env && env.wind) || [0, 0, 0], terrain: (env && env.terrain) || null };
    let prev = null;
    while (st.t < lim) {
      prev = [st.p[0], st.p[1], st.p[2]];
      if (fly(st, e2, dt) !== 'air') {
        // one linear step back onto the surface, so the reticle does not
        // quantise to 50 ms of fall (which is a metre at terminal)
        const T = e2.terrain, g = {};
        let gUp = 0;
        if (T) { T.probe(st.p[0], st.p[1], g); gUp = g.up; }
        const a = prev[2] + gUp, b = st.p[2] + gUp;
        const u = b !== a ? clamp(-a / (b - a), 0, 1) : 1;
        return { n: prev[0] + (st.p[0] - prev[0]) * u, e: prev[1] + (st.p[1] - prev[1]) * u, up: -(prev[2] + (st.p[2] - prev[2]) * u), t: st.t - dt * (1 - u) };
      }
    }
    return null;
  }

  /* ---------------- bench numbers ----------------
     What the loaded aircraft does, in the numbers a pilot reads off the
     bench — and the clean ones beside them, because the whole point is
     the difference.

     hoverThr is solved the way physics.js solves it: thrust goes as the
     command squared and a sagging pack makes less of it, so the pack
     voltage and the command chase each other to a fixed point.
     rollAccel is the angular acceleration the mixer can actually deliver
     at full differential with nothing left for the collective, which is
     the number that says "sluggish". */
  function bench(ac, rho) {
    if (!ac || ac.kind !== 'quad') return null;
    const B = ac.batt, M = ac.motor, r = (rho || RHO0) / RHO0;
    let base = Math.sqrt((ac.mass * G) / (4 * M.Tmax * r));
    let v = B.cells * 4.2;
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 4; j++) v = B.cells * 4.2 - (B.Iidle + B.Imax * Math.pow(base, 3) * Math.pow(v / B.Vref, 2)) * B.R;
      base = Math.sqrt((ac.mass * G) / (4 * M.Tmax * r * Math.pow(v / B.Vref, 2)));
    }
    const sag = Math.pow(clamp(v / B.Vref, 0, 1.2), 2);
    const Tmax = M.Tmax * sag * r;
    const arm = Math.abs(ac.motors[0][0]);
    // full differential: two motors at the top, two at the bottom of their range
    const dT = (Tmax - Tmax * M.idle * M.idle) / 2;
    return {
      mass: ac.mass,
      I: ac.I.slice(),
      hoverThr: clamp((base - M.idle) / (1 - M.idle), 0, 1.5), // as a stick position
      tw: (4 * M.Tmax * r) / (ac.mass * G),                     // static, full pack
      twSag: (4 * Tmax) / (ac.mass * G),                        // at the hover sag
      rollAccel: (2 * dT * arm) / ac.I[0],                      // rad/s²
      pitchAccel: (2 * dT * arm) / ac.I[1],
      // how long full thrust takes to arrest a 15 m/s descent, spool included
      stopTime: (() => {
        const a = (4 * Tmax) / ac.mass - G;
        return a > 0 ? 15 / a + M.tau : Infinity;
      })(),
      payload: ac.payload ? ac.payload.mass : 0,
      cg: ac.payload ? ac.payload.cg.slice() : [0, 0, 0],
    };
  }

  /* Loaded against clean, as the panel shows it. */
  function compare(clean, p, rho) {
    const loaded = attach(clean, p);
    return { clean: bench(clean, rho), loaded: bench(loaded, rho), ac: loaded };
  }

  return {
    STORES, STORE_IDS, suggest, maxLift, norm, shapeOf, totalMass, storeCdA, mountAt,
    attach, release, fly, predict, bench, compare,
  };
// node: require the model; browser: FL is the const the bundle declared before this file
})(typeof module !== 'undefined' && typeof require === 'function' ? require('./physics.js') : FL);
if (typeof module !== 'undefined') module.exports = PAY;
