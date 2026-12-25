/* =====================================================================
   Flightline app: world, aircraft models, cameras, OSD, input, UI, loop.
   Depends on FL (physics.js) and GLR (render.js).
   Render world is Y-up: x = east, y = up, z = south. The pilot stands at
   the origin facing north (-z). The runway runs east–west 12 m north of him.
   ===================================================================== */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const D2R = Math.PI / 180, R2D = 180 / Math.PI;
  const DT = 1 / 400;
  const { M4, Geo } = GLR;
  const clamp = FL.clamp;
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const mixc = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
  const scl = (c, k) => [c[0] * k, c[1] * k, c[2] * k];

  /* ---------------------------------------------------------------- settings */
  const SKEY = 'flightline.settings.v1', RKEY = 'flightline.radio.v1';
  const DEF = {
    aircraft: 'goblin', view: 'los', splitSwap: false, mode: 'manual',
    start: { goblin: 'launch', trainer: 'runway' },
    losZoom: 'mild', fpvFov: 110, osd: 'full', losInfo: true, stallCue: false,
    tilt: { goblin: 5, trainer: 0, quad: 30, heli: 5 }, // FPV camera tilt per aircraft (°)
    // a tail-sitter's camera instead has two angles, one per end of the transition,
    // per aircraft: { hover: ° up from the horizon, fwd: ° from the direction of flight }
    camVtol: {},
    // limits (°) for Stabilised/Angle and Trainer modes, separately for planes and rotorcraft
    lim: { plane: { bank: 45, pitch: 30, tBank: 60, tPitch: 45 }, rotary: { bank: 55, pitch: 55, tBank: 60, tPitch: 60 } },
    fc: {}, // Betaflight-style rates per rotorcraft, filled from the aircraft defaults
    stickMode: '2', touch: 'auto',
    rates: { a: 100, e: 100, r: 100 }, expo: { a: 25, e: 20, r: 15 },
    windSpd: 2, windDir: 90, gust: 30, elevFt: 0, tempF: 59,
    // weather: turbulence %, humidity %, altimeter inHg, precipitation, fog/mist visibility (m, 10000 = clear),
    // cloud ceiling (ft above the field, 0 = none), pack pre-warmed, ice indicator, last preset picked
    turb: 15, rh: 40, altim: 29.92, precip: 'none', fogVis: 10000, ceilFt: 0, packWarm: false, iceCue: true, wxPreset: 'clear',
    battery: true, crashes: true, autoReset: true, aero: 'std',
    quality: 1, scenery: 'med', aa: false, fps: false, eng: false, sound: true, units: 'imp',
    author: '', // your name, written into aircraft files you export
    trim: {}, // user trims per aircraft, stick units, set from controller trim buttons
    course: true, best: {}, // gate course lap timer, best lap per aircraft (s)
    // training: the last lesson opened, and the best score on every lesson ever flown
    tut: { course: '', lesson: '', best: {} },
    // racing: ghost source ('off' | 'best' = your best lap with this aircraft | 'pick' = the lap chosen in
    // Settings → Racing), which lap is picked, and the name put on laps you export and on your aircraft online
    ghost: 'best', ghostPick: null, pilot: '',
    // live racing: relay and its address, room code, your colour, spectating, how often state
    // goes out (Hz), how far behind other pilots are drawn (ms), and whether aircraft bump
    net: { relay: 'off', room: '', url: '', key: '', ws: '', cdn: '', col: 0, spec: false, rate: 20, delay: 120, coll: 'off', laps: 3 },
    curve: 'normal', // helicopter pitch curve: 'normal' or '3d' (idle up)
    sheetTab: 'aircraft', // last settings tab
    // terrain maps: which of the open map's starts a reset uses, and where to list maps from
    mapStart: '', mapLib: '',
    // where you stand on each map, by map id: { sel, n, e }. `sel` is a site
    // id, 'map' for the one the document chose, or 'custom' for a spot you
    // flew to and kept. Per map, because a flying site belongs to a place.
    mapStand: {},
    terrainWind: true, // upslope lift, lee sink and canyon channelling, on a map
    hud: 'hud', // FPV OSD style: 'hud' (pitch ladder and tapes) or 'classic'
    // link and sensors: downward lidar, RC link, video transmitter, interference (%), RTL altitude (m) for planes / rotorcraft
    lidar: 'tf02', rcLink: 'elrs24', vtx: 'a600', rfNoise: 0, rtlAlt: { plane: 50, rotary: 15 },
    // model the radio link at all. Off = full LQ and a clean picture at any range,
    // which is how you go and look at a mountain ten kilometres away.
    linkLoss: true,
    // payload per aircraft: { store, mass (g), n, x (mm fwd), z (mm below the belly) }
    pay: {},
    /* the target range: which range, how far up the ladder, drop or impact,
       how long a run is, whether the impact reticle is drawn ('auto' lets
       the tier decide), and the best run on every tier and mode */
    rng: { range: 'close', tier: 0, mode: 'drop', runFor: 120, reticle: 'auto', best: {} },
  };
  const load = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage blocked */ } };
  const S = JSON.parse(JSON.stringify(DEF));
  {
    const sv = load(SKEY);
    if (sv && typeof sv === 'object')
      for (const k of Object.keys(DEF)) if (k in sv) S[k] = DEF[k] && typeof DEF[k] === 'object' ? Object.assign({}, DEF[k], sv[k]) : sv[k];
  }
  for (const g of ['plane', 'rotary']) S.lim[g] = Object.assign({}, DEF.lim[g], S.lim[g]);
  S.rtlAlt = Object.assign({}, DEF.rtlAlt, S.rtlAlt);
  const saveS = () => store(SKEY, S);

  const U = {
    alt: (m) => (S.units === 'imp' ? `${Math.round(m * 3.2808)} ft` : `${Math.round(m)} m`),
    spd: (v) => (S.units === 'imp' ? `${Math.round(v * 2.23694)} mph` : `${Math.round(v * 3.6)} km/h`),
    dist: (m) => (S.units === 'imp' ? `${Math.round(m * 3.2808)} ft` : `${Math.round(m)} m`),
    wind: (v) => (S.units === 'imp' ? `${(v * 2.23694).toFixed(0)} mph` : `${v.toFixed(1)} m/s`),
  };
  const fToC = (f) => ((f - 32) * 5) / 9;
  const UW = {
    temp: (f) => (S.units === 'imp' ? `${Math.round(f)}°F` : `${Math.round(fToC(f))}°C`),
    tempC: (c) => (S.units === 'imp' ? `${Math.round((c * 9) / 5 + 32)}°F` : `${Math.round(c)}°C`),
    vis: (m) => (m >= 10000 ? 'Unlimited' : S.units === 'imp' ? (m < 1609 ? `${Math.round(m * 3.2808 / 50) * 50} ft` : `${(m / 1609.34).toFixed(1)} mi`) : m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`),
    ceil: (ftv) => (!ftv ? 'None' : S.units === 'imp' ? `${ftv.toLocaleString()} ft` : `${Math.round(ftv * 0.3048)} m`),
    press: (inHg) => (S.units === 'imp' ? `${inHg.toFixed(2)} inHg` : `${Math.round(inHg * 33.8639)} hPa`),
  };
  /* Weather presets. Each sets the conditions listed; field elevation and wind direction stay yours
     unless the preset is about them. */
  const WX_PRESETS = [
    ['clear', 'Clear day', 'Light breeze, mild, dry.', { windSpd: 2, gust: 30, turb: 15, tempF: 68, rh: 40, altim: 29.92, precip: 'none', fogVis: 10000, ceilFt: 0 }],
    ['hot', 'High & hot', 'Utah July afternoon at 6,000 ft: density altitude near 10,000 ft, thermal bumps, gusty.', { elevFt: 6000, windSpd: 5, gust: 50, turb: 45, tempF: 98, rh: 12, altim: 30.05, precip: 'none', fogVis: 10000, ceilFt: 0 }],
    ['humid', 'Hot & humid', 'Muggy summer day: humidity adds a few hundred feet of density altitude.', { windSpd: 3, gust: 30, turb: 25, tempF: 94, rh: 85, altim: 29.85, precip: 'none', fogVis: 8000, ceilFt: 0 }],
    ['front', 'Cold front', 'Gusty, turbulent, showers, ragged 1,500 ft ceiling.', { windSpd: 10, gust: 60, turb: 55, tempF: 45, rh: 75, altim: 29.65, precip: 'rain', fogVis: 10000, ceilFt: 1500 }],
    ['storm', 'Storm outflow', 'Thunderstorm gust front: strong gusts, severe turbulence, heavy rain.', { windSpd: 13, gust: 90, turb: 85, tempF: 72, rh: 85, altim: 29.8, precip: 'heavy', fogVis: 10000, ceilFt: 2500 }],
    ['winter', 'Cold & clear', 'Winter high pressure: dense air, cold packs.', { windSpd: 3, gust: 30, turb: 10, tempF: 12, rh: 60, altim: 30.4, precip: 'none', fogVis: 10000, ceilFt: 0 }],
    ['fzfog', 'Freezing fog', '27°F, 300 m visibility: the fog itself is supercooled water. Props and lens ice.', { windSpd: 1.5, gust: 20, turb: 5, tempF: 27, rh: 100, altim: 30.3, precip: 'none', fogVis: 300, ceilFt: 0 }],
    ['fzdz', 'Freezing drizzle', '30°F drizzle under a 500 ft overcast. Climb into the cloud and you ice up fast.', { windSpd: 4, gust: 30, turb: 20, tempF: 30, rh: 98, altim: 29.9, precip: 'drizzle', fogVis: 10000, ceilFt: 500 }],
    ['snow', 'Snow squall', 'Heavy snow, 400 m visibility, gusty. Wet snow sticks near freezing.', { windSpd: 8, gust: 60, turb: 40, tempF: 28, rh: 92, altim: 29.75, precip: 'heavysnow', fogVis: 10000, ceilFt: 900 }],
  ];
  const WX_KEYS = ['elevFt', 'windSpd', 'gust', 'turb', 'tempF', 'rh', 'altim', 'precip', 'fogVis', 'ceilFt'];
  const compass = (deg) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round((((deg % 360) + 360) % 360) / 45) % 8];

  /* ---------------------------------------------------------------- aircraft
     The built-in aircraft plus any imported from a file. An imported aircraft
     is kept in browser storage as the file it arrived as (so it can be
     re-validated and re-exported), and rebuilt on every load. */
  const AKEY = 'flightline.aircraft.v1';
  const ACS = {};          // id -> built aircraft (strips, bench numbers)
  const SRC = {};          // id -> { def, meta, spec, builtin } the file it came from
  const START_LABEL = { launch: 'Hand launch', runway: 'Runway', air: 'In the air', pad: 'Launch pad' };
  const ROTARY = (ac) => ac.kind === 'quad' || ac.kind === 'heli' || ac.kind === 'gyro' || ac.kind === 'vtol';
  /* Has a main rotor: a helicopter, a tip-driven one, or an autogyro. Almost
     everything that used to ask "is it a heli" means this, because what it
     actually wanted was the headspeed, the blades or the collective. The few
     places that really do mean a collective ask for `ac.rotor.curves`, which an
     autogyro does not have. */
  const ROTOR = (ac) => ac.kind === 'heli' || ac.kind === 'gyro';
  const COLL = (ac) => !!(ac.rotor && ac.rotor.curves);
  /* What throttle hold does to this machine, in the words that fit it. On a
     helicopter it stops the motor and leaves the collective live. On a gyrodyne
     it is the mode switch into being an autogyro. On an autogyro there is no
     rotor drive to hold, so it is simply the engine. */
  const HOLD_LABEL = (ac) => (ac.kind === 'gyro' ? 'ENGINE OFF'
    : ac.thrusters && ac.thrusters.length ? 'AUTOGYRO MODE'
    : ROTOR(ac) ? 'THROTTLE HOLD' : 'THROTTLE CUT');
  function installDef(def, meta, spec, builtin) {
    const ac = FL.build(def, { fine: S.aero === 'fine' });
    ACS[def.id] = ac;
    SRC[def.id] = { def, meta: meta || {}, spec: spec || null, builtin: !!builtin };
    if (ac.rates) { // rotorcraft rates live in settings so they persist
      const d0 = ac.rates, cur = S.fc[def.id] || {};
      S.fc[def.id] = Object.fromEntries(Object.keys(d0).map((k) => [k, Object.assign({}, d0[k], cur[k])]));
      ac.rates = S.fc[def.id];
    }
    return ac;
  }
  for (const id of Object.keys(FL.DEFS)) installDef(FL.DEFS[id], { author: 'Flightline', version: '1' }, null, true);
  const userFiles = (() => { const v = load(AKEY); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; })();
  const importNotes = [];
  for (const id of Object.keys(userFiles)) {
    const r = ACF.read(userFiles[id]);
    if (r.ok && !ACS[r.def.id]) installDef(r.def, r.meta, r.spec);
    else importNotes.push(`${id}: ${r.ok ? 'id already taken' : r.errors.join('; ')}`);
  }
  function saveAircraft() {
    store(AKEY, userFiles);
    // storage can be switched off or full; better to say so than to lose it quietly
    if (Object.keys(userFiles).length && load(AKEY) === null) toast('This browser would not save the aircraft — export it to a file to keep it');
  }
  if (!ACS[S.aircraft]) S.aircraft = 'goblin';
  /* AC is the aircraft being FLOWN, which is not always the aircraft in
     ACS: hang a store under a quad and src/payload.js builds a different
     aircraft, and that is the one everything downstream should see. It is
     set through applyPayload(), below. */
  let AC = ACS[S.aircraft];
  const MODES = ['manual', 'horizon', 'trainer', 'stab'];
  const AP_NAME = { althold: 'Alt hold', loiter: 'Loiter', rtl: 'RTL' }, AP_OSD = { althold: 'ALTH', loiter: 'LOIT', rtl: 'RTL' };
  let nav = null, fsActive = false; // set up with the sim state below
  const apMode = () => (nav && nav.ap.mode) || null;
  const baseName = (m) => (ROTARY(AC) ? { manual: 'Acro', horizon: 'Horizon', trainer: 'Acro trainer', stab: 'Angle' } : { manual: 'Manual', horizon: 'Horizon', trainer: 'Trainer', stab: 'Stabilised' })[m] || 'Manual';
  const modeName = (m) => (apMode() ? AP_NAME[apMode()] : baseName(m));
  const modeOsd = (m) => (apMode() ? AP_OSD[apMode()] + (fsActive ? ' FS' : '') : (ROTARY(AC) ? { manual: 'ACRO', horizon: 'HORZ', trainer: 'TRNR', stab: 'ANGL' } : { manual: 'MANU', horizon: 'HORZ', trainer: 'TRNR', stab: 'STAB' })[m] || 'MANU');
  const limNow = () => S.lim[ROTARY(AC) ? 'rotary' : 'plane'];
  const tiltOf = () => (S.tilt[AC.id] !== undefined ? S.tilt[AC.id] : AC.camTilt || 0);
  const startOf = (id) => (ACS[id].starts.includes(S.start[id]) ? S.start[id] : ACS[id].starts[0]);

  /* ---- tail-sitter camera tilt -----------------------------------------------
     A tail-sitter's camera is bolted to the airframe, and in the hover the
     airframe points at the sky: a camera looking along the nose shows you nothing
     but cloud until the thing tips over. So the mount gets a servo and the
     transition drives it.

     The two numbers to set are the ones a pilot thinks in, not mount angles:
     where the camera looks while hovering (degrees up from the horizon) and where
     it looks in cruise (degrees from the direction of flight). The aircraft holds
     a known attitude at each end of the transition - vertical in the hover,
     trans.pitch in forward flight - so each of those is one fixed mount angle,
     and the mount sweeps between them on s.fwd. With the defaults, 10 degrees
     down at both ends, that sweep is 90 degrees less the cruise trim - about 86
     on the blown wing, 88 on the two four-motor tail-sitters.

     Nothing here tracks the horizon part-way through. A strapped-down camera
     cannot, and a gimbal that did would take the attitude out of the picture -
     the view would stay level while the aircraft rolled, which is exactly what
     you need to see during a transition.

     camSchedule is pure so test/camera_test.js can lift it out of this file.
     CAM_HOVER and CAM_FWD are the ranges the settings sliders and the aircraft
     file both allow; they are here so the one list cannot drift from the other. */
  const CAM_HOVER = [-30, 30], CAM_FWD = [-10, 0];
  function camSchedule(hover, fwd, cruiseDeg, f) {
    const want = hover + (fwd - hover) * f;        // where it should be looking, against the horizon
    const frame = (1 - f) * 90 + f * cruiseDeg;    // the attitude it is holding there, nose up from level
    return want - frame;                           // so this is what to ask of a mount bolted to the airframe
  }
  /* ---- end tail-sitter camera tilt ---- */
  // the two angles for one aircraft: what its file asks for, or what you have set here
  function camPair(ac) {
    const t = ac.trans || {}, u = S.camVtol[ac.id] || {};
    const pick = (a, b, d) => (a !== undefined ? a : b !== undefined ? b : d);
    return { hover: pick(u.hover, t.camHover, -10), fwd: pick(u.fwd, t.camFwd, -10) };
  }
  function setCamPair(end, v) {
    const lim = end === 'hover' ? CAM_HOVER : CAM_FWD;
    S.camVtol[AC.id] = Object.assign(camPair(AC), { [end]: clamp(Math.round(v), lim[0], lim[1]) });
  }

  /* ---------------------------------------------------------------- renderer */
  const stage = $('#stage'), canvas = $('#gl'), osd = $('#osd'), ctx = osd.getContext('2d');
  let R = null;
  try { R = GLR.create(canvas, S.aa); } catch (e) { console.error(e); }
  if (!R) {
    stage.insertAdjacentHTML('beforeend', '<div id="err"><p>This browser could not start WebGL, so the 3-D view can’t run.<br>In Chrome, open chrome://gpu and check that hardware acceleration is on.</p></div>');
    return;
  }
  const gl = R.gl, L = R.L;
  const FOG = [0.79, 0.86, 0.92];
  {
    const sun = [0.35, 0.85, 0.4], l = Math.hypot(...sun);
    gl.uniform3fv(L.uSun, sun.map((v) => v / l));
    gl.uniform3fv(L.uSkyAmb, [0.52, 0.56, 0.62]);
    gl.uniform3fv(L.uGndAmb, [0.34, 0.31, 0.27]);
    gl.uniform3fv(L.uFog, FOG);
    gl.uniform2fv(L.uFogRange, [350, 2700]);
    gl.uniform1f(L.uFogK, 0); gl.uniform3fv(L.uSunCol, [0.8, 0.76, 0.68]);
    gl.enable(gl.DEPTH_TEST); gl.enable(gl.SCISSOR_TEST); gl.disable(gl.CULL_FACE);
    gl.clearColor(FOG[0], FOG[1], FOG[2], 1); gl.clearStencil(0);
  }

  /* ---------------------------------------------------------------- procedural helpers */
  function mulberry32(a) { return function () { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function hash2(x, y) { let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967295; }
  function vnoise(x, y, P) {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const w = (v) => (P ? ((v % P) + P) % P : v);
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = hash2(w(xi), w(yi)), b = hash2(w(xi + 1), w(yi)), c = hash2(w(xi), w(yi + 1)), d = hash2(w(xi + 1), w(yi + 1));
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  const fbm = (x, y) => vnoise(x, y) * 0.5 + vnoise(x * 2.07 + 5.1, y * 2.07 - 3.3) * 0.3 + vnoise(x * 4.3 - 1.7, y * 4.3 + 8.2) * 0.2;

  function grassTexture() {
    const N = 256, c = document.createElement('canvas'); c.width = c.height = N;
    const g = c.getContext('2d'), img = g.createImageData(N, N), rnd = mulberry32(7);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const stripe = x < N / 2 ? 1.0 : 0.9; // mowing stripes, 4 m wide (tile = 8 m)
      const blotch = 0.9 + 0.1 * vnoise(x / 16, y / 16, N / 16);
      const v = 255 * stripe * blotch * (0.82 + 0.18 * rnd());
      const i = (y * N + x) * 4;
      img.data[i] = v * 0.98; img.data[i + 1] = v; img.data[i + 2] = v * 0.93; img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    return c;
  }
  function runwayTexture() {
    const W = 1024, H = 128, c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d'), rnd = mulberry32(3);
    g.fillStyle = '#5a5d60'; g.fillRect(0, 0, W, H);
    for (let i = 0; i < 9000; i++) { const v = 70 + rnd() * 50; g.fillStyle = `rgb(${v},${v + 2},${v + 4})`; g.fillRect(rnd() * W, rnd() * H, 2, 2); }
    g.fillStyle = '#e9ecee';
    g.fillRect(0, 5, W, 3); g.fillRect(0, H - 8, W, 3); // edge lines
    for (let x = 110; x < W - 110; x += 52) g.fillRect(x, H / 2 - 2, 26, 4); // centre dashes (3 m)
    for (const x0 of [10, W - 58]) for (let k = 0; k < 6; k++) g.fillRect(x0, 16 + k * 17, 48, 9); // threshold bars
    g.font = '700 46px "Chakra Petch", Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.save(); g.translate(92, H / 2); g.rotate(Math.PI / 2); g.fillText('09', 0, 0); g.restore();
    g.save(); g.translate(W - 92, H / 2); g.rotate(-Math.PI / 2); g.fillText('27', 0, 0); g.restore();
    return c;
  }
  const grassTex = GLR.texture(R, grassTexture());
  const runwayTex = GLR.texture(R, runwayTexture());

  /* ---------------------------------------------------------------- world */
  const C = {
    near: [0.42, 0.56, 0.25], far: [0.63, 0.58, 0.41], tree: [0.2, 0.37, 0.17], tree2: [0.27, 0.41, 0.2], juniper: [0.31, 0.4, 0.27],
    trunk: [0.36, 0.26, 0.17], bush: [0.45, 0.48, 0.3], sage: [0.56, 0.58, 0.45], mesa: [[0.73, 0.42, 0.3], [0.79, 0.5, 0.36], [0.66, 0.37, 0.27]],
    post: [0.5, 0.44, 0.36], rope: [1.0, 0.5, 0.1], orange: [1.0, 0.45, 0.1], white: [0.94, 0.94, 0.95], wall: [0.76, 0.73, 0.67], roof: [0.55, 0.2, 0.18],
    blue: [0.15, 0.5, 0.82], mat: [0.2, 0.21, 0.22],
  };
  const SOCK_POS = [20, 4.1, -24]; // render coords, relative to where you stand
  // where the windsock stands, in NED metres: beside the pilot, whoever's field it is
  const sockNE = () => (mapInfo
    ? { n: mapInfo.pilot.n - SOCK_POS[2], e: mapInfo.pilot.e + SOCK_POS[0] }
    : { n: -SOCK_POS[2], e: SOCK_POS[0] });
  let world = null; // { ground, runway, decal, scenery, obstacles }

  /* ---------------------------------------------------------------- terrain
     A map's heightfield, or the flat ground the sim shipped with. `terrain`
     always answers, so nothing downstream has to ask whether a map is open;
     `mapInfo` is null for the built-in field and is what everything else
     branches on. env.terrain stays null for the built-in field so the physics
     keeps its original flat-ground path exactly. */
  let terrain = TERRAIN.FLAT;
  let mapInfo = null;
  let chunks = null; // [{ info, lod, want, mesh }], one per terrain chunk
  let colorTex = null;
  let drawnTris = 0, drawnChunks = 0; // what the last frame actually sent
  const rayOut = {};
  const EYE = [0, 1.7, 0]; // where you stand, in render coords (x east, y up, z south)
  const agl = () => -st.p[2] - terrain.heightAt(st.p[0], st.p[1]);
  const mapRange = () => (mapInfo ? mapInfo.rangeM : 1500);
  const homeNE = () => (mapInfo ? [mapInfo.home.n, mapInfo.home.e] : [0, 0]);

  /* Level of detail. Each chunk is sized from how close it is to the nearer of
     the camera and the aircraft, and at most one chunk is rebuilt per frame: a
     full-detail chunk takes 0.6 ms to build, so rebuilding a whole ring at
     once would blow a 16.7 ms frame, while one a frame is invisible.
     Thresholds are in chunk widths, so they follow the map's cell size. */
  const LOD_AT = [0.4, 1.3, 3.2];
  // distance from a point to a chunk's footprint: zero inside it, and the
  // real gap outside. Measuring to the centre instead would size a chunk by
  // where its middle is rather than where its near edge is.
  function boxDist(px, pz, i) {
    const dx = Math.max(0, i.x0 - px, px - i.x1);
    const dz = Math.max(0, i.z0 - pz, pz - i.z1);
    return Math.hypot(dx, dz);
  }
  function updateChunkLods(camPos) {
    if (!chunks) return;
    const chunkM = TERRAIN.CHUNK * terrain.cell;
    const ax = st.p[1], az = -st.p[0];
    let pick = null, best = -1;
    for (const ch of chunks) {
      const i = ch.info;
      const d = Math.min(boxDist(camPos[0], camPos[2], i), boxDist(ax, az, i)) / chunkM;
      let want = TERRAIN.LODS.length - 1;
      for (let l = 0; l < LOD_AT.length; l++) if (d < LOD_AT[l]) { want = l; break; }
      ch.want = want;
      // nearest chunk needing the biggest change goes first
      if (want !== ch.lod) { const score = Math.abs(want - ch.lod) * 1000 - d; if (score > best) { best = score; pick = ch; } }
    }
    if (pick) {
      GLR.freeMesh(R, pick.mesh);
      pick.mesh = GLR.meshIdx(R, terrain.chunkMesh(pick.info.k, pick.want));
      pick.lod = pick.want;
    }
  }

  /* Is this chunk worth sending? Anything well behind the camera is not. The
     view matrix's third row is minus the camera's forward direction. */
  function chunkAhead(ch, cam) {
    const v = cam.view, i = ch.info;
    const fx = -v[2], fy = -v[6], fz = -v[10];
    const dx = i.cxM - cam.pos[0], dy = (i.top + terrain.minUp) / 2 - cam.pos[1], dz = i.czM - cam.pos[2];
    return dx * fx + dy * fy + dz * fz > -(i.radius + 80);
  }

  function buildWorld(density) {
    const counts = { low: [110, 160], med: [240, 420], high: [420, 800] }[density] || [240, 420];
    const rnd = mulberry32(1234);
    const obstacles = [];
    // ground: grid with cells that grow away from the pilot, vertex-coloured
    const gg = new Geo(), N = 72, EXT = 3200;
    const map = (u) => Math.sign(u) * EXT * u * u;
    const colAt = (x, z) => {
      const d = Math.hypot(x, z + 12);
      const base = mixc(C.near, C.far, smooth(220, 900, d));
      const k = 0.8 + 0.34 * fbm(x / 160 + 9, z / 160 - 4);
      return scl(base, k);
    };
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      const x0 = map(-1 + (2 * i) / N), x1 = map(-1 + (2 * (i + 1)) / N), z0 = map(-1 + (2 * j) / N), z1 = map(-1 + (2 * (j + 1)) / N);
      const a = [x0, 0, z0], b = [x1, 0, z0], c = [x1, 0, z1], d = [x0, 0, z1];
      gg.triV(a, c, b, colAt(x0, z0), colAt(x1, z1), colAt(x1, z0));
      gg.triV(a, d, c, colAt(x0, z0), colAt(x0, z1), colAt(x1, z1));
    }
    // runway (uv mapped) and the pilot's mat
    const gr = new Geo();
    gr.quad([-60, 0, -17], [60, 0, -17], [60, 0, -7], [-60, 0, -7], [1, 1, 1], [[0, 0], [1, 0], [1, 1], [0, 1]]);
    const gd = new Geo();
    gd.quad([-1.5, 0, -1.2], [1.5, 0, -1.2], [1.5, 0, 1.2], [-1.5, 0, 1.2], C.mat);
    for (const x of [-1.5, 1.45]) gd.quad([x, 0, -1.2], [x + 0.05, 0, -1.2], [x + 0.05, 0, 1.2], [x, 0, 1.2], C.orange);

    const g = new Geo(rnd); g.jit = 0.14;
    const clearOf = (x, z, pad) => Math.abs(z + 12) > pad + 6 || Math.abs(x) > 70 + pad; // runway strip
    // trees
    const tree = (x, z, h, cr, kind) => {
      g.cyl(x, 0, z, 0.25, 0.18, h * 0.35, 5, C.trunk, false);
      if (kind < 0.45) { g.cyl(x, h * 0.25, z, cr, 0, h * 0.55, 7, C.tree); g.cyl(x, h * 0.55, z, cr * 0.7, 0, h * 0.45, 7, C.tree2); }
      else if (kind < 0.8) g.blob(x, h * 0.62, z, cr, h * 0.42, cr, kind < 0.62 ? C.tree2 : C.tree);
      else g.blob(x, h * 0.45, z, cr * 0.75, h * 0.45, cr * 0.75, C.juniper);
      obstacles.push({ x, z, r: cr * 0.75, h });
    };
    const keepClear = (x, z) =>
      (Math.abs(z + 12) < 45 && Math.abs(x) < 450) || // runway approach corridors
      (Math.abs(x) < 115 && z < -35 && z > -200) || // race course
      Math.hypot(x - 195, z + 108) < 30 || Math.hypot(x + 200, z + 250) < 18 || Math.hypot(x - 260, z + 390) < 22 || // farm, tower, search scene
      Math.abs(z + 330) < 8; // under the power line
    let placed = 0, tries = 0;
    while (placed < counts[0] && tries++ < 6000) {
      const ang = rnd() * Math.PI * 2, r = 120 + Math.pow(rnd(), 0.8) * 850;
      const x = Math.cos(ang) * r, z = Math.sin(ang) * r;
      if (keepClear(x, z)) continue;
      tree(x, z, 5 + rnd() * 7, 1.6 + rnd() * 2.2, rnd());
      placed++;
    }
    // bushes and sage (low, no collision)
    for (let i = 0; i < counts[1]; i++) {
      const ang = rnd() * Math.PI * 2, r = 18 + Math.pow(rnd(), 1.4) * 600;
      const x = Math.cos(ang) * r, z = Math.sin(ang) * r;
      if (!clearOf(x, z, 4) || Math.hypot(x, z) < 12) continue;
      const s = 0.3 + rnd() * 0.7;
      g.blob(x, s * 0.35, z, s * (0.8 + rnd() * 0.5), s * 0.55, s * (0.8 + rnd() * 0.5), rnd() < 0.5 ? C.bush : C.sage);
    }
    // mesas on the horizon
    g.jit = 0.06;
    for (let i = 0; i < 17; i++) {
      const ang = (i / 17) * Math.PI * 2 + rnd() * 0.25, r = 1750 + rnd() * 800;
      const x = Math.cos(ang) * r, z = Math.sin(ang) * r, rad = 110 + rnd() * 230, h = 45 + rnd() * 120;
      const col = C.mesa[i % 3];
      g.cyl(x, 0, z, rad, rad * 0.86, h, 7, col, true, rnd());
      if (rnd() < 0.55) g.cyl(x + rad * 0.2, h, z - rad * 0.1, rad * 0.5, rad * 0.4, h * 0.45, 6, C.mesa[(i + 1) % 3], true, rnd());
    }
    g.jit = 0.1;
    // flight-line fence between the pilot and the runway
    for (let x = -30; x <= 30; x += 3) g.box(x - 0.05, 0, -4.05, x + 0.05, 1.0, -3.95, C.post);
    g.box(-30, 0.9, -4.02, 30, 0.94, -3.98, C.rope);
    // runway edge markers
    for (let x = -60; x <= 60; x += 15) for (const z of [-6.5, -17.5]) g.box(x - 0.2, 0, z - 0.12, x + 0.2, 0.28, z + 0.12, C.white);
    // shed and tables behind the pilot
    g.box(-18, 0, 5, -14, 2.6, 8, { top: C.roof, bottom: C.wall, side: C.wall });
    g.quad([-18.3, 2.6, 4.7], [-13.7, 2.6, 4.7], [-13.7, 3.3, 6.5], [-18.3, 3.3, 6.5], C.roof);
    g.quad([-18.3, 3.3, 6.5], [-13.7, 3.3, 6.5], [-13.7, 2.6, 8.3], [-18.3, 2.6, 8.3], C.roof);
    obstacles.push({ x: -16, z: 6.5, r: 2.2, h: 3.3 });
    g.box(4, 0.7, 3, 6, 0.75, 4, C.wall); for (const [x, z] of [[4.1, 3.1], [5.85, 3.1], [4.1, 3.85], [5.85, 3.85]]) g.box(x, 0, z, x + 0.06, 0.7, z + 0.06, C.post);
    // ---------- obstacles ----------
    // Collision shapes: {x,z,r,h} cylinders standing on the ground, {k:'cyl', x,z,r,y0,y1},
    // axis-aligned {k:'box'}, and {k:'seg', a,b,r} for wires, bars and posts at any angle.
    const seg = (a2, b2, r) => obstacles.push({ k: 'seg', a: a2, b: b2, r });
    const tf = (m, q) => [m[0] * q[0] + m[4] * q[1] + m[8] * q[2] + m[12], m[1] * q[0] + m[5] * q[1] + m[9] * q[2] + m[13], m[2] * q[0] + m[6] * q[1] + m[10] * q[2] + m[14]];
    // pylons for plane patterns
    for (const x of [-150, 150]) { g.cyl(x, 0, -120, 0.7, 0.05, 3.2, 8, C.orange); g.cyl(x, 1.4, -120, 0.4, 0.33, 0.4, 8, C.white, false); obstacles.push({ x, z: -120, r: 0.6, h: 3.2 }); }
    // big gates for planes
    const bigGate = (m) => g.with(m, () => {
      for (const x of [-10, 10]) g.cyl(x, 0, 0, 0.25, 0.25, 9.6, 8, C.white);
      g.box(-10.3, 9.0, -0.25, 10.3, 9.6, 0.25, C.white);
      g.box(-9.7, 7.5, -0.08, 9.7, 9.0, 0.08, C.blue);
    });
    bigGate(M4.trans(0, 0, -240));
    bigGate(M4.mul(M4.trans(-250, 0, -70), M4.rotY(Math.PI / 2)));
    for (const [x, z] of [[-10, -240], [10, -240], [-250, -60], [-250, -80]]) obstacles.push({ x, z, r: 0.35, h: 9.6 });
    seg([-10, 9.3, -240], [10, 9.3, -240], 0.4); seg([-250, 9.3, -60], [-250, 9.3, -80], 0.4);

    // FPV race course: 8 gates on an oval north of the runway, flown in order
    const gates = [];
    const NG = 8, ocx = 0, ocz = -118, orx = 78, orz = 52, raise = [0, 0, 0, 3, 0, 0, 1.5, 0];
    for (let k = 0; k < NG; k++) {
      const th = Math.PI / 2 + (k / NG) * Math.PI * 2;
      const x = ocx + orx * Math.cos(th), z = ocz + orz * Math.sin(th);
      const tx = -orx * Math.sin(th), tz = orz * Math.cos(th);
      const psi = Math.atan2(tx, tz); // gate normal along the course direction
      const bb = raise[k], W = 2.2, H = 2.0, col = k % 2 ? C.blue : C.orange;
      const m = M4.mul(M4.trans(x, 0, z), M4.rotY(psi));
      g.with(m, () => {
        g.box(-W / 2 - 0.2, bb, -0.1, -W / 2, bb + H + 0.2, 0.1, col);
        g.box(W / 2, bb, -0.1, W / 2 + 0.2, bb + H + 0.2, 0.1, col);
        g.box(-W / 2 - 0.2, bb + H, -0.1, W / 2 + 0.2, bb + H + 0.2, 0.1, col);
        if (bb > 0) {
          g.box(-W / 2 - 0.2, bb - 0.2, -0.1, W / 2 + 0.2, bb, 0.1, col);
          for (const sx of [-1, 1]) g.box(sx * (W / 2 + 0.1) - 0.05, 0, -0.05, sx * (W / 2 + 0.1) + 0.05, bb - 0.2, 0.05, C.post);
        } else for (const sx of [-1, 1]) g.box(sx * (W / 2 + 0.1) - 0.25, 0, -0.35, sx * (W / 2 + 0.1) + 0.25, 0.06, 0.35, C.post);
      });
      const P = (lx, ly) => tf(m, [lx, ly, 0]);
      seg(P(-W / 2 - 0.1, 0), P(-W / 2 - 0.1, bb + H + 0.2), 0.12);
      seg(P(W / 2 + 0.1, 0), P(W / 2 + 0.1, bb + H + 0.2), 0.12);
      seg(P(-W / 2 - 0.2, bb + H + 0.1), P(W / 2 + 0.2, bb + H + 0.1), 0.12);
      if (bb > 0) seg(P(-W / 2 - 0.2, bb - 0.1), P(W / 2 + 0.2, bb - 0.1), 0.12);
      gates.push({ x, z, psi, b: bb, W, H, top: bb + H + 0.2 });
    }

    // slalom poles east of the runway
    for (let x = 70; x <= 170; x += 20) {
      for (let k = 0; k < 5; k++) g.cyl(x, k, -40, 0.09, 0.09, 1, 8, k % 2 ? C.white : [0.85, 0.15, 0.12], false);
      obstacles.push({ x, z: -40, r: 0.09, h: 5 });
    }
    // tree line west of the course, and one big lone tree
    for (let z = -20; z >= -200; z -= 14) tree(-170 + (rnd() - 0.5) * 4, z, 8 + rnd() * 5, 2 + rnd() * 1.4, rnd() * 0.8);
    tree(70, -215, 15, 5, 0.7);

    // power line across the north end; the wires are thin and hard to see, like real ones
    const wireCol = [0.13, 0.13, 0.14];
    const ribbon = (a2, b2, w) => {
      const d = [b2[0] - a2[0], b2[1] - a2[1], b2[2] - a2[2]];
      const sd = Math.hypot(d[0], d[2]) || 1, s2 = [-d[2] / sd * w / 2, 0, d[0] / sd * w / 2], u = [0, w / 2, 0];
      const add = (p2, q) => [p2[0] + q[0], p2[1] + q[1], p2[2] + q[2]], sub = (p2, q) => [p2[0] - q[0], p2[1] - q[1], p2[2] - q[2]];
      g.quad(add(a2, u), add(b2, u), sub(b2, u), sub(a2, u), wireCol);
      g.quad(add(a2, s2), add(b2, s2), sub(b2, s2), sub(a2, s2), wireCol);
    };
    const PLZ = -330, poles = [];
    for (let x = -630; x <= 630; x += 70) poles.push(x);
    for (const x of poles) {
      g.cyl(x, 0, PLZ, 0.16, 0.13, 10, 6, [0.42, 0.32, 0.22]);
      g.box(x - 0.08, 9.1, PLZ - 1.4, x + 0.08, 9.3, PLZ + 1.4, [0.42, 0.32, 0.22]);
      obstacles.push({ x, z: PLZ, r: 0.16, h: 10 });
      obstacles.push({ k: 'box', x0: x - 0.1, x1: x + 0.1, y0: 9.1, y1: 9.3, z0: PLZ - 1.4, z1: PLZ + 1.4 });
    }
    for (let i = 0; i < poles.length - 1; i++) for (const dz of [-1.2, 0, 1.2]) {
      const x0 = poles[i], x1 = poles[i + 1], sag = 0.9, n = 4;
      for (let k = 0; k < n; k++) {
        const t0 = k / n, t1 = (k + 1) / n;
        const A = [lerp(x0, x1, t0), 9.45 - 4 * sag * t0 * (1 - t0), PLZ + dz], B = [lerp(x0, x1, t1), 9.45 - 4 * sag * t1 * (1 - t1), PLZ + dz];
        ribbon(A, B, 0.05);
        seg(A, B, 0.04);
      }
    }

    // farm: barn and silo
    const red = [0.62, 0.16, 0.12], roofC = [0.3, 0.3, 0.32];
    g.box(184, 0, -116, 196, 6, -104, { top: roofC, bottom: red, side: red });
    g.quad([183.5, 6, -116.5], [196.5, 6, -116.5], [196.5, 9, -110], [183.5, 9, -110], roofC);
    g.quad([183.5, 9, -110], [196.5, 9, -110], [196.5, 6, -103.5], [183.5, 6, -103.5], roofC);
    for (const x of [184, 196]) g.tri([x, 6, -116], [x, 9, -110], [x, 6, -104], red);
    g.box(188, 0, -103.98, 192, 4, -103.9, C.white);
    obstacles.push({ k: 'box', x0: 184, x1: 196, y0: 0, y1: 6, z0: -116, z1: -104 });
    obstacles.push({ k: 'box', x0: 184, x1: 196, y0: 6, y1: 9, z0: -113, z1: -107 });
    g.cyl(203, 0, -112, 2.6, 2.6, 13, 10, [0.62, 0.66, 0.7]);
    g.blob(203, 13, -112, 2.6, 1.6, 2.6, [0.55, 0.58, 0.62]);
    obstacles.push({ x: 203, z: -112, r: 2.6, h: 14.6 });

    // water tower
    for (const [dx, dz] of [[-3, -3], [3, -3], [-3, 3], [3, 3]]) { g.cyl(-200 + dx, 0, -250 + dz, 0.18, 0.18, 15, 6, [0.7, 0.72, 0.75], false); obstacles.push({ x: -200 + dx, z: -250 + dz, r: 0.18, h: 15 }); }
    g.cyl(-200, 15, -250, 4, 4, 6, 14, [0.82, 0.86, 0.9]);
    g.cyl(-200, 21, -250, 4.2, 0, 2, 14, [0.5, 0.56, 0.62]);
    obstacles.push({ k: 'cyl', x: -200, z: -250, r: 4.1, y0: 15, y1: 23 });

    // search scene in the scrub: parked car, tent, and a person in a red jacket
    g.box(256, 0.3, -392, 260.4, 1.0, -390.2, [0.2, 0.35, 0.65]);
    g.box(257, 1.0, -391.8, 259.4, 1.5, -390.4, [0.16, 0.25, 0.45]);
    for (const [x, z] of [[256.8, -392.05], [259.6, -392.05], [256.8, -390.15], [259.6, -390.15]]) g.with(M4.mul(M4.trans(x, 0.32, z), M4.rotX(Math.PI / 2)), () => g.cyl(0, -0.12, 0, 0.32, 0.32, 0.24, 8, [0.08, 0.08, 0.09]));
    obstacles.push({ k: 'box', x0: 256, x1: 260.4, y0: 0, y1: 1.5, z0: -392, z1: -390.2 });
    g.tri([264, 0, -386], [266, 1.4, -386], [268, 0, -386], [1.0, 0.5, 0.1]);
    g.tri([264, 0, -389], [266, 1.4, -389], [268, 0, -389], [1.0, 0.5, 0.1]);
    g.quad([264, 0, -386], [266, 1.4, -386], [266, 1.4, -389], [264, 0, -389], [1.0, 0.5, 0.1]);
    g.quad([268, 0, -386], [266, 1.4, -386], [266, 1.4, -389], [268, 0, -389], [0.9, 0.44, 0.08]);
    g.box(271.1, 0, -383.1, 271.5, 0.85, -382.9, [0.2, 0.22, 0.28]);
    g.box(271, 0.85, -383.15, 271.6, 1.45, -382.85, [0.85, 0.12, 0.1]);
    g.blob(271.3, 1.6, -383, 0.13, 0.15, 0.13, [0.85, 0.68, 0.55]);

    // windsock pole
    g.cyl(SOCK_POS[0], 0, SOCK_POS[2], 0.07, 0.05, SOCK_POS[1], 6, C.white);
    obstacles.push({ x: SOCK_POS[0], z: SOCK_POS[2], r: 0.2, h: SOCK_POS[1] });

    if (world) for (const k of ['ground', 'runway', 'decal', 'scenery']) GLR.freeMesh(R, world[k]);
    // normalise collision shapes and keep a coarse radius for quick rejection
    const shapes = obstacles.map((o) => (o.k ? o : { k: 'cyl', x: o.x, z: o.z, r: o.r, y0: 0, y1: o.h }));
    for (const o of shapes) {
      if (o.k === 'cyl') { o.cx = o.x; o.cz = o.z; o.br = o.r; }
      else if (o.k === 'box') { o.cx = (o.x0 + o.x1) / 2; o.cz = (o.z0 + o.z1) / 2; o.br = Math.hypot(o.x1 - o.x0, o.z1 - o.z0) / 2; }
      else { o.cx = (o.a[0] + o.b[0]) / 2; o.cz = (o.a[2] + o.b[2]) / 2; o.br = Math.hypot(o.b[0] - o.a[0], o.b[2] - o.a[2]) / 2 + o.r; }
    }
    // things tall and wide enough to make a turbulent wake downwind (trees, barn, silo, shed)
    const blockers = [];
    for (const o of shapes) {
      if (o.k === 'cyl' && o.y0 < 2 && o.y1 >= 3.5 && o.r >= 0.5) blockers.push({ n: -o.z, e: o.x, r: o.r * 1.3, h: o.y1 });
      else if (o.k === 'box' && o.y0 < 2 && o.y1 >= 3 && o.x1 - o.x0 > 2) blockers.push({ n: -(o.z0 + o.z1) / 2, e: (o.x0 + o.x1) / 2, r: Math.hypot(o.x1 - o.x0, o.z1 - o.z0) / 2, h: o.y1 });
    }
    world = { courseId: 'oval8', ground: GLR.mesh(R, gg), runway: GLR.mesh(R, gr), decal: GLR.mesh(R, gd), scenery: GLR.mesh(R, g), obstacles: shapes, gates, blockers };
  }

  /* ---------------------------------------------------------------- a map's world
     The terrain is NOT in `scenery`: it is drawn chunk by chunk so the level of
     detail can follow the camera. Everything else — pads, trees, buildings,
     poles, wires, gates, search targets — is built here from map.json, with
     every height measured up from the ground at that point, so the same
     obstacle list works whatever the terrain does underneath it. */
  function buildMapWorld(map) {
    const T = map.terrain, up = (n, e) => T.heightAt(n, e);
    const obstacles = [], gates = [];
    const P = (n, e, u) => [e, u, -n]; // NED + up -> render (x east, y up, z south)

    // --- pads and runways, subdivided so one on sloping ground follows it
    const gr = new Geo();
    for (const pad of map.pads) {
      const c = Math.cos(pad.yawDeg * D2R), s = Math.sin(pad.yawDeg * D2R);
      const hl = pad.lengthM / 2, hw = pad.widthM / 2;
      const NL = clamp(Math.ceil(pad.lengthM / 8), 1, 64), NW = clamp(Math.ceil(pad.widthM / 8), 1, 64);
      const at = (u, v) => {
        const n = pad.n + c * hl * u - s * hw * v, e = pad.e + s * hl * u + c * hw * v;
        return P(n, e, up(n, e) + 0.05);
      };
      for (let i = 0; i < NL; i++) for (let j = 0; j < NW; j++) {
        const u0 = -1 + (2 * i) / NL, u1 = -1 + (2 * (i + 1)) / NL, v0 = -1 + (2 * j) / NW, v1 = -1 + (2 * (j + 1)) / NW;
        gr.quad(at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1), [1, 1, 1],
          [[(u0 + 1) / 2, (v0 + 1) / 2], [(u1 + 1) / 2, (v0 + 1) / 2], [(u1 + 1) / 2, (v1 + 1) / 2], [(u0 + 1) / 2, (v1 + 1) / 2]]);
      }
    }

    // --- the pilot's mat, so you can see where you are standing
    const gd = new Geo();
    {
      const pn = map.pilot.n, pe = map.pilot.e, pu = up(pn, pe) + 0.06;
      gd.quad(P(pn - 1.2, pe - 1.5, pu), P(pn - 1.2, pe + 1.5, pu), P(pn + 1.2, pe + 1.5, pu), P(pn + 1.2, pe - 1.5, pu), C.mat);
    }

    const g = new Geo(mulberry32(7717)); g.jit = 0.12;
    const seg = (a, b, r) => obstacles.push({ k: 'seg', a, b, r });

    // the windsock's pole, beside where you stand
    {
      const sn = map.pilot.n - SOCK_POS[2], se2 = map.pilot.e + SOCK_POS[0], sb = up(sn, se2);
      g.cyl(se2, sb, -sn, 0.07, 0.05, SOCK_POS[1], 6, C.white);
      obstacles.push({ k: 'cyl', x: se2, z: -sn, r: 0.2, y0: sb, y1: sb + SOCK_POS[1] });
    }

    for (const o of map.obstacles) {
      const n = +o.n || 0, e = +o.e || 0;
      if (o.t === 'tree') {
        const base = up(n, e), h = +o.h || 8, cr = +o.r || 2;
        const kind = o.kind === 'pine' ? 0.2 : o.kind === 'juniper' ? 0.9 : o.kind === 'broadleaf' ? 0.6 : 0.5;
        g.cyl(e, base, -n, 0.25, 0.18, h * 0.35, 5, C.trunk, false);
        if (kind < 0.45) { g.cyl(e, base + h * 0.25, -n, cr, 0, h * 0.55, 7, C.tree); g.cyl(e, base + h * 0.55, -n, cr * 0.7, 0, h * 0.45, 7, C.tree2); }
        else if (kind < 0.8) g.blob(e, base + h * 0.62, -n, cr, h * 0.42, cr, C.tree2);
        else g.blob(e, base + h * 0.45, -n, cr * 0.75, h * 0.45, cr * 0.75, C.juniper);
        obstacles.push({ k: 'cyl', x: e, z: -n, r: cr * 0.75, y0: base, y1: base + h });
      } else if (o.t === 'building') {
        const sn = +o.sizeN || 4, se2 = +o.sizeE || 4, h = +o.h || 3;
        // the floor sits on the lowest corner, so it never floats on a slope
        const base = Math.min(up(n - sn / 2, e - se2 / 2), up(n - sn / 2, e + se2 / 2), up(n + sn / 2, e - se2 / 2), up(n + sn / 2, e + se2 / 2));
        const x0 = e - se2 / 2, x1 = e + se2 / 2, z0 = -n - sn / 2, z1 = -n + sn / 2;
        g.box(x0, base, z0, x1, base + h, z1, { top: C.roof, bottom: C.wall, side: C.wall });
        if (o.roof === 'gable') {
          g.quad([x0, base + h, z0], [x1, base + h, z0], [x1, base + h + sn * 0.25, (z0 + z1) / 2], [x0, base + h + sn * 0.25, (z0 + z1) / 2], C.roof);
          g.quad([x0, base + h + sn * 0.25, (z0 + z1) / 2], [x1, base + h + sn * 0.25, (z0 + z1) / 2], [x1, base + h, z1], [x0, base + h, z1], C.roof);
        }
        obstacles.push({ k: 'box', x0, y0: base, z0, x1, y1: base + h + (o.roof === 'gable' ? sn * 0.25 : 0), z1 });
      } else if (o.t === 'pole') {
        const base = up(n, e), h = +o.h || 10, r = +o.r || 0.16;
        g.cyl(e, base, -n, r, r * 0.8, h, 6, [0.42, 0.32, 0.22]);
        obstacles.push({ k: 'cyl', x: e, z: -n, r, y0: base, y1: base + h });
      } else if (o.t === 'wire') {
        const a = o.a || {}, b = o.b || {};
        const an = +a.n || 0, ae = +a.e || 0, bn = +b.n || 0, be = +b.e || 0;
        const au = up(an, ae) + (+a.up || 0), bu = up(bn, be) + (+b.up || 0);
        const r = +o.r || 0.02, sag = +o.sagM || 0, N = sag > 0.01 ? 6 : 1;
        const wireCol = [0.13, 0.13, 0.14];
        let prev = null;
        for (let i = 0; i <= N; i++) {
          const f = i / N, dip = 4 * sag * f * (1 - f); // parabola, deepest in the middle
          const q = P(an + (bn - an) * f, ae + (be - ae) * f, au + (bu - au) * f - dip);
          if (prev) {
            // two crossed ribbons, so a thin wire is visible from any angle
            const d = [q[0] - prev[0], q[1] - prev[1], q[2] - prev[2]];
            const sd = Math.hypot(d[0], d[2]) || 1, sv = [(-d[2] / sd) * r, 0, (d[0] / sd) * r], uv = [0, r, 0];
            const add = (x, y) => [x[0] + y[0], x[1] + y[1], x[2] + y[2]], sub = (x, y) => [x[0] - y[0], x[1] - y[1], x[2] - y[2]];
            g.quad(add(prev, uv), add(q, uv), sub(q, uv), sub(prev, uv), wireCol);
            g.quad(add(prev, sv), add(q, sv), sub(q, sv), sub(prev, sv), wireCol);
            seg(prev, q, Math.max(r, 0.04));
          }
          prev = q;
        }
      } else if (o.t === 'gate') {
        addGate(g, o, up, obstacles, null);
      } else if (o.t === 'target') {
        const base = up(n, e);
        g.blob(e, base + 0.45, -n, 0.3, 0.45, 0.22, o.kind === 'hiker' ? [0.9, 0.3, 0.1] : [0.85, 0.8, 0.2]);
      }
    }
    for (const gt of map.gates) addGate(g, gt, up, obstacles, gates);

    // --- wind shelter: anything tall and wide enough to shed a wake downwind
    const blockers = [];
    for (const o of obstacles) {
      if (o.k === 'cyl' && o.r >= 0.5 && o.y1 - o.y0 >= 3.5) blockers.push({ n: -o.z, e: o.x, r: o.r * 1.3, h: o.y1 - o.y0 });
      else if (o.k === 'box' && o.y1 - o.y0 >= 3 && o.x1 - o.x0 > 2) blockers.push({ n: -(o.z0 + o.z1) / 2, e: (o.x0 + o.x1) / 2, r: Math.hypot(o.x1 - o.x0, o.z1 - o.z0) / 2, h: o.y1 - o.y0 });
    }
    for (const o of obstacles) {
      if (o.k === 'cyl') { o.cx = o.x; o.cz = o.z; o.br = o.r; }
      else if (o.k === 'box') { o.cx = (o.x0 + o.x1) / 2; o.cz = (o.z0 + o.z1) / 2; o.br = Math.hypot(o.x1 - o.x0, o.z1 - o.z0) / 2; }
      else { o.cx = (o.a[0] + o.b[0]) / 2; o.cz = (o.a[2] + o.b[2]) / 2; o.br = Math.hypot(o.b[0] - o.a[0], o.b[2] - o.a[2]) / 2 + o.r; }
    }

    freeWorld();
    world = {
      courseId: `${map.id}/${map.gates.length}`, // ghost laps belong to one map's course
      ground: null, runway: GLR.mesh(R, gr), decal: GLR.mesh(R, gd), scenery: GLR.mesh(R, g),
      obstacles, gates, blockers,
    };
    chunks = [];
    for (let k = 0; k < T.chunkCount; k++) {
      const info = T.chunkInfo(k);
      // start coarse: the first frame then promotes what is near, one a frame
      chunks.push({ info, lod: TERRAIN.LODS.length - 1, want: TERRAIN.LODS.length - 1, mesh: GLR.meshIdx(R, T.chunkMesh(k, TERRAIN.LODS.length - 1)) });
    }
  }

  // a gate, standing on the ground, shared by course gates and scenery gates
  function addGate(g, o, up, obstacles, gates) {
    const n = +o.n || 0, e = +o.e || 0, psi = (+o.yawDeg || 0) * D2R;
    const W = +o.widthM || 2.2, H = +o.heightM || 2.0, bb = +o.baseM || 0, base = up(n, e);
    const col = (gates ? gates.length : obstacles.length) % 2 ? C.blue : C.orange;
    const m = M4.chain(M4.trans(e, base, -n), M4.rotY(psi));
    g.with(m, () => {
      g.box(-W / 2 - 0.2, bb, -0.1, -W / 2, bb + H + 0.2, 0.1, col);
      g.box(W / 2, bb, -0.1, W / 2 + 0.2, bb + H + 0.2, 0.1, col);
      g.box(-W / 2 - 0.2, bb + H, -0.1, W / 2 + 0.2, bb + H + 0.2, 0.1, col);
      if (bb > 0) for (const sx of [-1, 1]) g.box(sx * (W / 2 + 0.1) - 0.05, 0, -0.05, sx * (W / 2 + 0.1) + 0.05, bb, 0.05, C.post);
    });
    const tf = (q) => [m[0] * q[0] + m[4] * q[1] + m[8] * q[2] + m[12], m[1] * q[0] + m[5] * q[1] + m[9] * q[2] + m[13], m[2] * q[0] + m[6] * q[1] + m[10] * q[2] + m[14]];
    const A = (lx, ly) => tf([lx, ly, 0]);
    obstacles.push({ k: 'seg', a: A(-W / 2 - 0.1, 0), b: A(-W / 2 - 0.1, bb + H + 0.2), r: 0.12 });
    obstacles.push({ k: 'seg', a: A(W / 2 + 0.1, 0), b: A(W / 2 + 0.1, bb + H + 0.2), r: 0.12 });
    obstacles.push({ k: 'seg', a: A(-W / 2 - 0.2, bb + H + 0.1), b: A(W / 2 + 0.2, bb + H + 0.1), r: 0.12 });
    if (bb > 0) obstacles.push({ k: 'seg', a: A(-W / 2 - 0.2, bb - 0.1), b: A(W / 2 + 0.2, bb - 0.1), r: 0.12 });
    if (gates) gates.push({ x: e, z: -n, psi, b: base + bb, W, H, top: base + bb + H + 0.2 });
  }

  /* ---------------------------------------------------------------- opening a map
     `loaded` is what MAPS.fetchMap or MAPS.fromFiles handed back:
     { json, heights, surface, image }. terrain.js does the decoding and the
     checking; this puts the result into the running sim. */
  let mapStatus = '';
  /* Which of a map's starts a reset uses.

     The aircraft already has a start the player chose in the bar — hand
     launch, runway, in the air. A map offers its own list using the same
     ids, so the two have to be reconciled, and the old rule was simply
     "the map's first one", which is the pad. That silently turned every
     hand-launch model into one sitting on the ground the moment a map was
     opened, and the bar went on claiming "Hand launch" while it happened.
     The aircraft's choice wins wherever the map can honour it. */
  function pickMapStart(map, keepChoice) {
    if (!map.starts.length) return '';
    const has = (id) => map.starts.some((s) => s.id === id);
    // Opening a map keeps a choice already made in "Reset puts you", but only
    // if this aircraft could use it: a wheeled trainer must not inherit the
    // hand launch the last model was on.
    if (keepChoice && has(S.mapStart) && AC.starts.includes(S.mapStart)) return S.mapStart;
    // the start the player chose in the bar, then anything else this
    // aircraft knows how to begin from, and only then the map's first
    for (const want of [startOf(AC.id), ...AC.starts]) if (has(want)) return want;
    return map.starts[0].id;
  }

  /* ------------------------------------------------------------ where you stand

     A terrain map is kilometres across and the document picks one spot on it
     to stand. On a 6 km canyon that spot is a guess, and the builder's guess
     is the centre of the box — which in Zion is a wall. So the stand point is
     a setting, not a property of the map: a named site the map shipped, or a
     place you flew to and kept.

     Moving it moves the camera, the mat under your feet, the windsock, and
     the density altitude, because all of those are "where you are". It does
     NOT move the aircraft: you fly somewhere, decide you like the view, and
     keep flying from there. */

  /* Everywhere you could stand on this map, in the order the picker shows. */
  function standSites(map) {
    const out = [{ id: 'map', name: 'Where the map puts you', n: map.basePilot.n, e: map.basePilot.e }];
    for (const s of map.sites) out.push(s);
    const rec = S.mapStand[map.id];
    if (rec && rec.sel === 'custom') out.push({ id: 'custom', name: 'Where I flew to', n: rec.n, e: rec.e });
    return out;
  }

  /* The point the settings ask for, falling back to the document's own when
     a saved site id is not in this map — which happens when a map is rebuilt
     with different sites under a settings file that remembers the old ones.

     A remembered spot belongs to the map it was chosen on. Move the stand
     point in the map builder and the document is its author saying "stand
     HERE now", so it has to outrank what the player picked last time —
     otherwise the edit is invisible in the sim and the picker still reads the
     old choice, which is exactly how an afternoon goes missing. `base` is the
     document pilot the choice was made against; a record written before the
     sim kept that cannot be checked against anything, so it is stale too. */
  function standPoint(map) {
    const rec = S.mapStand[map.id];
    if (!rec) return { ...map.basePilot, sel: 'map' };
    if (!rec.base || Math.abs(rec.base.n - map.basePilot.n) > 0.01 || Math.abs(rec.base.e - map.basePilot.e) > 0.01) {
      delete S.mapStand[map.id]; saveS();
      map.standStale = true;
      return { ...map.basePilot, sel: 'map' };
    }
    if (rec.sel === 'custom') return { n: rec.n, e: rec.e, sel: 'custom' };
    const site = map.sites.find((x) => x.id === rec.sel);
    if (site) return { n: site.n, e: site.e, sel: site.id };
    return { ...map.basePilot, sel: 'map' };
  }

  /* Put the pilot at a point and move everything that is "you" with them. */
  function applyStand(map) {
    const pt = standPoint(map);
    map.pilot = { n: pt.n, e: pt.e, up: map.terrain.heightAt(pt.n, pt.e), yawDeg: map.pilot ? map.pilot.yawDeg : 0 };
    map.standSel = pt.sel;
    // you stand where the map says, 1.7 m above the ground there
    EYE[0] = map.pilot.e; EYE[1] = map.pilot.up + 1.7; EYE[2] = -map.pilot.n;
    // density altitude follows the ground you are standing on, not the
    // elevation the builder measured at a spot you have since left
    S.elevFt = Math.round(((map.datumElevM + map.pilot.up) / 0.3048) / 250) * 250;
    applySetting('elevFt');
    buildMapWorld(map);
    return map.pilot;
  }

  /* How far the stand point has moved from the one the document chose. The
     starts that belong to you are carried by this; the ones that belong to
     the map are not. */
  function standDelta() {
    if (!mapInfo || !mapInfo.basePilot) return { n: 0, e: 0 };
    return { n: mapInfo.pilot.n - mapInfo.basePilot.n, e: mapInfo.pilot.e - mapInfo.basePilot.e };
  }

  /* Stand where the aircraft is now. The whole point of the feature: fly
     down the canyon, find somewhere with a view, and make it the flight line. */
  function standHere() {
    if (!mapInfo) { toast('Stand points are a terrain-map thing — the built-in field has one place to stand.'); return; }
    const n = st.p[0], e = st.p[1], T = mapInfo.terrain;
    if (n < T.nMin || n > T.nMax || e < T.eMin || e > T.eMax) { toast('That is off the edge of the map.'); return; }
    S.mapStand[mapInfo.id] = { sel: 'custom', n, e, base: { n: mapInfo.basePilot.n, e: mapInfo.basePilot.e } };
    saveS();
    const p = applyStand(mapInfo);
    toast(`Standing here — ${Math.round(mapInfo.datumElevM + p.up)} m, ${Math.round(Math.hypot(n - mapInfo.basePilot.n, e - mapInfo.basePilot.e))} m from where the map put you`);
    refreshBar();
  }

  function openMap(loaded) {
    const map = TERRAIN.loadMap(loaded.json, loaded.heights, loaded.surface);
    terrain = map.terrain;
    mapInfo = map;
    env.terrain = terrain;
    GLR.freeTex(R, colorTex); colorTex = null;
    if (loaded.image) colorTex = GLR.imageTex(R, loaded.image);
    // the document's own pilot spot, kept so a stand point can be measured
    // from it and so "where the map puts you" can always be gone back to
    map.basePilot = { n: map.pilot.n, e: map.pilot.e };
    applyStand(map);
    S.mapStart = pickMapStart(map, true);
    applySetting('elevFt');
    saveS();
    doReset();
    mapStatus = `${map.name}${map.region ? ` — ${map.region}` : ''}: ${terrain.cols}x${terrain.rows} posts at ${terrain.cell} m, ` +
      `${(terrain.widthM / 1000).toFixed(2)} x ${(terrain.heightM / 1000).toFixed(2)} km, ` +
      `${Math.round(terrain.maxUp - terrain.minUp)} m of relief, field ${Math.round(map.fieldElevM)} m` +
      (colorTex ? `, imagery ${colorTex.w}x${colorTex.h}${colorTex.pot ? '' : ' (not a power of two: no mipmaps, so it will shimmer at distance)'}` : ', no imagery');
    for (const w of map.warnings) mapStatus += `\nWarning: ${w}`;
    if (tut.lesson) tutBuildMarks(tut.lesson);
    toast(map.standStale
      ? `Flying ${map.name} — this map moved where you stand, so you are at its new spot. Press B to stand somewhere else.`
      : `Flying ${map.name}`);
    return map;
  }

  function closeMap() {
    GLR.freeTex(R, colorTex); colorTex = null;
    // the chunk list has to go before the terrain does, or the next frame asks
    // flat terrain for a chunk mesh
    if (chunks) for (const ch of chunks) GLR.freeMesh(R, ch.mesh);
    chunks = null;
    terrain = TERRAIN.FLAT; mapInfo = null; env.terrain = null;
    EYE[0] = 0; EYE[1] = 1.7; EYE[2] = 0;
    mapStatus = '';
    buildWorld(S.scenery);
    doReset();
    if (tut.lesson) tutBuildMarks(tut.lesson);
  }

  /* ---------------------------------------------------------------- the map panel
     Two ways in. A URL library is one fetch of index.json and then the map's
     folder; a local folder is a directory picker, which is the only route the
     claude.ai artifact build has, because it cannot reach another server at
     all. The panel says which of those apply rather than letting a fetch fail
     silently in the network tab. */
  let libCache = null, mapBusy = false;
  function buildMapPanel(box) {
    const remote = MAPS.canFetchRemote();
    const cur = mapInfo
      ? `<b>${esc(mapInfo.name)}</b>${mapInfo.region ? ` · ${esc(mapInfo.region)}` : ''}`
      : '<b>The built-in field</b> · flat ground, the eight-gate course, the power line and the search scene';
    box.innerHTML = `
      <div class="kv"><span>Flying</span><span>${cur}</span></div>
      ${mapStatus ? `<div class="help" style="white-space:pre-line">${esc(mapStatus)}</div>` : ''}
      ${mapInfo && mapInfo.attribution ? `<div class="help">${esc(mapInfo.attribution)}${mapInfo.author ? ` · by ${esc(mapInfo.author)}` : ''}${mapInfo.license ? ` · ${esc(mapInfo.license)}` : ''}</div>` : ''}
      <div class="actions" style="justify-content:flex-start;flex-wrap:wrap">
        <button class="btn small" id="mpOpen">Open a map folder…</button>
        ${remote ? '<button class="btn small" id="mpList">List the public maps</button>' : ''}
        ${mapInfo ? '<button class="btn small" id="mpOff">Back to the built-in field</button>' : ''}
      </div>
      <input type="file" id="mpFiles" multiple webkitdirectory directory style="position:absolute;width:1px;height:1px;opacity:0;pointer-events:none">
      ${remote ? `<label class="lab" for="mpLib" style="margin-top:6px"><span>Map library</span></label>
      <input type="text" id="mpLib" class="txt" spellcheck="false" autocomplete="off"
        value="${esc(S.mapLib || MAPS.DEFAULT_LIBRARY)}" placeholder="${esc(MAPS.DEFAULT_LIBRARY)}">` : ''}
      <div id="mpMsg" class="help"></div>
      <div id="mpList2"></div>
      <div class="help">A map is a folder holding <code>map.json</code>, <code>height.u16</code> and
        optionally <code>surface.u8</code> and a colour image — the format is in
        <code>docs/map-format.md</code>. Pick the folder itself, or a whole library folder and the
        first map in it opens.${remote ? '' : ' This build cannot reach another server, so the folder picker is the only way in — which is also how it works offline at the field.'}</div>`;

    const msg = box.querySelector('#mpMsg');
    const say = (s) => { msg.textContent = s; };
    const fail = (e) => { msg.innerHTML = `<b style="color:#ff8a80">${esc(e.message || String(e))}</b>`; };
    const guard = async (fn) => {
      if (mapBusy) return;
      mapBusy = true;
      try { await fn(); } catch (e) { fail(e); } finally { mapBusy = false; }
    };

    const files = box.querySelector('#mpFiles');
    box.querySelector('#mpOpen').addEventListener('click', () => files.click());
    files.addEventListener('change', () => guard(async () => {
      const loaded = await MAPS.fromFiles(files.files, say);
      openMap(loaded);
      buildSheet();
    }));
    const off = box.querySelector('#mpOff');
    if (off) off.addEventListener('click', () => { closeMap(); buildSheet(); });

    const listEl = box.querySelector('#mpList2');
    const renderList = (lib) => {
      listEl.innerHTML = `<div class="lab"><span>${esc(lib.name)}${lib.updated ? ` · ${esc(lib.updated)}` : ''}</span></div>` +
        (lib.maps.length
          ? `<div class="seg wrap" role="group" aria-label="Maps">${lib.maps.map((m, i) => `<button type="button" data-i="${i}">${esc(m.name || m.id)}${m.bytes ? ` · ${(m.bytes / 1e6).toFixed(1)} MB` : ''}</button>`).join('')}</div>`
          : '<div class="help">That library lists no maps yet.</div>');
      listEl.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => guard(async () => {
        const entry = lib.maps[Number(b.dataset.i)];
        const loaded = await MAPS.fetchMap(lib.base, entry, say);
        openMap(loaded);
        buildSheet();
      })));
    };
    const libEl = box.querySelector('#mpLib');
    if (libEl) libEl.addEventListener('change', () => {
      // a map library is any static folder with an index.json in it, so the
      // repo can be renamed or a library hosted anywhere without a code change
      S.mapLib = libEl.value.trim() === MAPS.DEFAULT_LIBRARY ? '' : libEl.value.trim();
      libCache = null; listEl.innerHTML = ''; saveS();
    });
    const listBtn = box.querySelector('#mpList');
    if (listBtn) listBtn.addEventListener('click', () => guard(async () => {
      if (libEl) S.mapLib = libEl.value.trim() === MAPS.DEFAULT_LIBRARY ? '' : libEl.value.trim();
      say('Reading the map library…');
      libCache = await MAPS.fetchLibrary(S.mapLib || MAPS.DEFAULT_LIBRARY);
      say(`${libCache.maps.length} map${libCache.maps.length === 1 ? '' : 's'}.`);
      renderList(libCache);
    }));
    if (libCache) renderList(libCache);
  }

  function freeWorld() {
    if (world) for (const k of ['ground', 'runway', 'decal', 'scenery']) GLR.freeMesh(R, world[k]);
    if (chunks) for (const ch of chunks) GLR.freeMesh(R, ch.mesh);
    chunks = null;
  }

  // sky dome (unlit, follows the camera)
  const skyMesh = (() => {
    const g = new Geo(), seg = 24, rad = 5000;
    const rings = [-0.4, 0, 0.06, 0.15, 0.3, 0.55, 0.9, Math.PI / 2];
    const zen = [0.33, 0.56, 0.84];
    const colAt = (el) => (el <= 0 ? FOG : mixc(FOG, zen, Math.pow(Math.min(1, el / 1.0), 0.7)));
    for (let r = 0; r < rings.length - 1; r++) for (let i = 0; i < seg; i++) {
      const e0 = rings[r], e1 = rings[r + 1], a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      const P = (e, a) => [rad * Math.cos(e) * Math.cos(a), rad * Math.sin(e), rad * Math.cos(e) * Math.sin(a)];
      g.triV(P(e0, a0), P(e0, a1), P(e1, a1), colAt(e0), colAt(e0), colAt(e1));
      g.triV(P(e0, a0), P(e1, a1), P(e1, a0), colAt(e0), colAt(e1), colAt(e1));
    }
    return GLR.mesh(R, g);
  })();

  // weather: an overcast dome drawn over the sky, and a cloud deck (rings, finer near the camera so the
  // per-vertex fog distance stays right) that follows the camera at the ceiling height
  const overMesh = (() => {
    const g = new Geo(), seg = 24, rad = 4900, rings = [-0.4, 0, 0.15, 0.5, Math.PI / 2];
    for (let r = 0; r < rings.length - 1; r++) for (let i = 0; i < seg; i++) {
      const e0 = rings[r], e1 = rings[r + 1], a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      const P = (e, a) => [rad * Math.cos(e) * Math.cos(a), rad * Math.sin(e), rad * Math.cos(e) * Math.sin(a)];
      g.triV(P(e0, a0), P(e0, a1), P(e1, a1), [1, 1, 1], [1, 1, 1], [1, 1, 1]);
      g.triV(P(e0, a0), P(e1, a1), P(e1, a0), [1, 1, 1], [1, 1, 1], [1, 1, 1]);
    }
    return GLR.mesh(R, g);
  })();
  const cloudMesh = (() => {
    const g = new Geo(), seg = 28, radii = [0, 25, 60, 120, 240, 480, 960, 1900, 3800, 6000];
    for (let r = 0; r < radii.length - 1; r++) for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2, r0 = radii[r], r1 = radii[r + 1];
      const P = (rr, a) => [rr * Math.cos(a), 0, rr * Math.sin(a)];
      g.quad(P(r0, a0), P(r1, a0), P(r1, a1), P(r0, a1), [1, 1, 1]);
    }
    return GLR.mesh(R, g);
  })();
  /* How the scene looks from a camera at height camH: fog colour and extinction from the visibility,
     how overcast it is, sun strength. Clear weather keeps the original haze-only look. */
  const SKY_AMB = [0.52, 0.56, 0.62], GND_AMB = [0.34, 0.31, 0.27];
  function lookFrom(camH) {
    const w = FL.weatherAt(wxBase, Math.max(0, camH)), P = S.precip, snow = P === 'snow' || P === 'heavysnow';
    const clear = !w.inCloud && P === 'none' && S.fogVis >= 10000;
    const over = w.inCloud ? 1 : clamp((S.ceilFt > 0 ? 0.85 : 0) + (P !== 'none' ? 0.6 : 0) + (S.fogVis < 3000 ? 0.7 : S.fogVis < 10000 ? 0.3 : 0), 0, 1);
    const grey = w.inCloud ? [0.8, 0.82, 0.84] : snow ? [0.8, 0.82, 0.85] : P === 'heavy' ? [0.5, 0.53, 0.57] : P !== 'none' ? [0.6, 0.63, 0.67] : S.ceilFt > 0 ? [0.66, 0.69, 0.72] : [0.74, 0.76, 0.78];
    const fog = mixc(FOG, grey, over), k = clear ? 0 : 3.912 / w.visM;
    return { fog, k, over, sky: Math.max(over, 1 - Math.exp(-k * 1500)), sun: 1 - 0.75 * over, inCloud: w.inCloud, snow, w };
  }
  function applyLook(lk) {
    gl.uniform3fv(L.uFog, lk.fog); gl.uniform1f(L.uFogK, lk.k);
    gl.uniform3fv(L.uSunCol, [0.8 * lk.sun, 0.76 * lk.sun, 0.68 * lk.sun]);
    gl.uniform3fv(L.uSkyAmb, mixc(SKY_AMB, [0.66, 0.67, 0.69], lk.over));
    gl.uniform3fv(L.uGndAmb, mixc(GND_AMB, [0.42, 0.42, 0.42], lk.over * 0.6));
    gl.clearColor(lk.fog[0], lk.fog[1], lk.fog[2], 1);
  }
  // ground under snow: only when it's snowing and cold enough to lie
  const snowCover = () => ((S.precip === 'snow' || S.precip === 'heavysnow') && atmo.Tc <= 1 ? (S.precip === 'heavysnow' ? 0.72 : 0.5) : 0);
  // ice the pilot can see: plane surfaces whiten with relative ice height; props and blades with prop ice
  const propChord = (ac) => (ac.motor ? 0.09 * ac.motor.D : ROTOR(ac) ? ac.rotor.chord : ac.prop ? 0.08 * ac.prop.D + 0.006 : 0.03);
  function iceInfo() {
    let kc = 0;
    if (st.ice && AC.strips) { let a = 0; AC.strips.forEach((sp, i) => { if (sp.role === 'wing') { kc += (st.ice[i] / sp.chord) * sp.area; a += sp.area; } }); kc = a ? kc / a : 0; }
    const pen = FL.icePenalty(kc, st.iceGl), pi = FL.propIce(st.iceProp / propChord(AC));
    return { kc, lift: pen.dCL, prop: 1 - pi.thrust, mass: st.iceMass };
  }
  const markerMesh = (() => { const g = new Geo(); g.blob(0, 0, 0, 1, 1, 1, [1.0, 0.55, 0.1]); return GLR.mesh(R, g); })();

  // windsock: three tapering bands along +x, origin at the pole top
  const sockMesh = (() => {
    const g = new Geo();
    g.with(M4.rotZ(-Math.PI / 2), () => {
      const r = [0.24, 0.2, 0.16, 0.12];
      for (let i = 0; i < 3; i++) g.cyl(0, i * 0.4, 0, r[i], r[i + 1], 0.4, 10, i % 2 ? C.white : C.orange, false);
    });
    return GLR.mesh(R, g);
  })();

  /* ---------------------------------------------------------------- aircraft meshes
     Every mesh below is built in `MR` rather than in `R`. They are the same
     renderer almost all the time — but the builder's preview has a second
     WebGL context of its own, and a buffer belongs to the context that
     created it, so the preview sets MR to its own renderer for the length of
     one modelFor() call. Nothing else in the file has two renderers to choose
     between, which is why this is the only place the indirection exists. */
  let MR = R; // the renderer the meshes below are built in
  const BR = (p) => [p[1], -p[2], -p[0]]; // body FRD -> render local (x right, y up, z aft)
  // closed slab from 4 mid-plane corners; thickness along `dir` (render local)
  function slab(g, a, b, c, d, t0, t1, top, bot, side, dir = [0, 1, 0]) {
    const off = (p, t) => [p[0] + (dir[0] * t) / 2, p[1] + (dir[1] * t) / 2, p[2] + (dir[2] * t) / 2];
    const neg = (p, t) => off(p, -t);
    const A = off(a, t0), B = off(b, t1), Cc = off(c, t1), D = off(d, t0);
    const a2 = neg(a, t0), b2 = neg(b, t1), c2 = neg(c, t1), d2 = neg(d, t0);
    g.quad(A, B, Cc, D, top); g.quad(a2, d2, c2, b2, bot);
    g.quad(a2, b2, B, A, side); g.quad(d2, D, Cc, c2, side); g.quad(a2, A, D, d2, side); g.quad(b2, c2, Cc, B, side);
  }
  function propMeshes(g, blades, rad, col, discCol) {
    const gb = new Geo();
    for (let i = 0; i < blades; i++) gb.with(M4.rotZ((i / blades) * Math.PI * 2), () => gb.box(0, -rad * 0.07, -0.004, rad, rad * 0.07, 0.004, col));
    const gd = new Geo(); gd.disc(rad, 24, discCol || [0.75, 0.77, 0.8]);
    return { blades: GLR.mesh(MR, gb), disc: GLR.mesh(MR, gd) };
  }
  const flapDefl = (ac, st, s) => clamp(st.ka * s.sa + st.ke * s.se + st.kr * s.sr + (st.kf || 0) * s.sf, -ac.defl.flapMax, ac.defl.flapMax);

  function buildGoblin(ac) {
    const X = (x) => x - ac.xShift; // definition x -> body x (CG at origin)
    const P = (x, y, z) => BR([X(x), y, z]);
    const top = [1.0, 0.46, 0.1], bot = [0.15, 0.16, 0.19], side = [0.8, 0.38, 0.1], tip = [0.55, 0.95, 0.25];
    const pod = [0.22, 0.23, 0.26], dark = [0.08, 0.09, 0.1];
    const g = new Geo();
    const leAt = (y) => 0.23 - (0.15 * y) / 0.29;
    for (const s of [1, -1]) {
      slab(g, P(0.23, 0, 0), P(leAt(0.05), 0.05 * s, 0), P(0, 0.05 * s, 0), P(0, 0, 0), 0.03, 0.026, top, bot, side);
      slab(g, P(leAt(0.05), 0.05 * s, 0), P(leAt(0.285), 0.285 * s, 0), P(0.035, 0.285 * s, 0), P(0.035, 0.05 * s, 0), 0.026, 0.012, top, bot, side);
      slab(g, P(leAt(0.285), 0.285 * s, 0), P(0.08, 0.29 * s, 0), P(0, 0.29 * s, 0), P(0, 0.285 * s, 0), 0.012, 0.01, tip, tip, tip);
      // orientation stripe on the right wing top only
      if (s > 0) g.quad(P(0.17, 0.12, -0.0135), P(0.13, 0.2, -0.0115), P(0.1, 0.2, -0.0115), P(0.14, 0.12, -0.0135), [0.05, 0.05, 0.06]);
    }
    const z0 = -X(0.26), z1 = -X(-0.02);
    g.taper(z0, 0.05, 0.05, 0.0, z1, 0.04, 0.032, 0.002, { top: pod, bottom: pod, side: pod, front: dark, back: pod });
    g.box(-0.02, 0.02, z0 + 0.03, 0.02, 0.042, z0 + 0.1, dark); // camera / canopy
    // fin
    slab(g, P(0.07, 0, -0.015), P(0.035, 0, -0.09), P(-0.005, 0, -0.09), P(-0.01, 0, -0.015), 0.006, 0.004, top, top, side, [1, 0, 0]);
    // motor
    g.with(M4.trans(0, 0, -X(-0.022)), () => g.with(M4.rotX(Math.PI / 2), () => g.cyl(0, -0.006, 0, 0.012, 0.012, 0.014, 8, [0.6, 0.6, 0.62])));
    const parts = [{ mesh: GLR.mesh(MR, g), mat: M4.ident() }];
    // elevons
    const hingeZ = -X(0.035);
    for (const s of [1, -1]) {
      const ge = new Geo();
      slab(ge, [0.05 * s, 0, 0], [0.285 * s, 0, 0], [0.285 * s, 0, 0.035], [0.05 * s, 0, 0.035], 0.012, 0.008, top, bot, side);
      const st = ac.strips.find((x) => x.role === 'wing' && x.side === s && x.tau > 0);
      parts.push({ mesh: GLR.mesh(MR, ge), mat: M4.trans(0, 0, hingeZ), anim: (st0) => M4.rotX(flapDefl(ac, st, st0)) });
    }
    const pm = propMeshes(g, 3, 0.038, dark);
    const propZ = -ac.prop.r[0];
    return { parts, props: [{ blades: pm.blades, disc: pm.disc, mat: M4.trans(0, 0, propZ), spin: (s0) => s0.n, dir: 1, ang: 0 }], cam: BR(ac.fpvCam) };
  }

  function buildTrainer(ac) {
    const top = [1.0, 0.78, 0.16], bot = [0.66, 0.1, 0.12], side = [0.9, 0.7, 0.14], white = [0.93, 0.93, 0.91], blue = [0.12, 0.32, 0.7], dark = [0.1, 0.1, 0.12];
    const G2 = 4 * D2R;
    const g = new Geo();
    for (const s of [1, -1]) g.with(M4.mul(M4.trans(0, 0.1, 0), M4.rotZ(s * G2)), () => {
      slab(g, [0, 0, -0.066], [0.36 * s, 0, -0.066], [0.36 * s, 0, 0.154], [0, 0, 0.154], 0.03, 0.03, top, bot, side);
      slab(g, [0.36 * s, 0, -0.066], [0.75 * s, 0, -0.066], [0.75 * s, 0, 0.104], [0.36 * s, 0, 0.104], 0.03, 0.026, top, bot, side);
      if (s > 0) g.quad([0.5, 0.0155, -0.03], [0.62, 0.0155, -0.03], [0.62, 0.0155, 0.06], [0.5, 0.0155, 0.06], dark); // orientation patch
    });
    g.box(-0.06, -0.07, -0.42, 0.06, 0.07, 0.0, { top: white, bottom: blue, side: white, front: dark, back: white });
    g.taper(0.0, 0.12, 0.14, 0, 0.82, 0.04, 0.05, 0.02, { top: white, bottom: blue, side: white, back: white });
    g.box(-0.045, 0.07, -0.3, 0.045, 0.1, -0.08, [0.1, 0.16, 0.24]); // canopy
    g.box(-0.05, -0.055, -0.45, 0.05, 0.055, -0.42, dark); // cowl
    g.with(M4.trans(0, 0, -0.45), () => g.with(M4.rotX(-Math.PI / 2), () => g.cyl(0, 0, 0, 0.03, 0, 0.05, 8, [0.85, 0.85, 0.87])));
    // stab and fin (fixed parts)
    slab(g, [-0.25, 0, 0.64], [0.25, 0, 0.64], [0.25, 0, 0.715], [-0.25, 0, 0.715], 0.012, 0.012, top, bot, side);
    slab(g, [0, 0.03, 0.66], [0, 0.2, 0.7], [0, 0.2, 0.735], [0, 0.03, 0.735], 0.01, 0.008, white, white, white, [1, 0, 0]);
    // landing gear
    const wheel = (x, z) => g.with(M4.trans(x, -0.135, z), () => g.with(M4.rotZ(Math.PI / 2), () => g.cyl(0, -0.012, 0, 0.035, 0.035, 0.024, 10, dark)));
    g.box(-0.006, -0.135, -0.326, 0.006, -0.07, -0.314, [0.7, 0.7, 0.72]);
    g.box(-0.17, -0.08, 0.044, 0.17, -0.07, 0.056, [0.7, 0.7, 0.72]);
    for (const x of [-0.17, 0.17]) g.box(x - 0.006, -0.135, 0.044, x + 0.006, -0.07, 0.056, [0.7, 0.7, 0.72]);
    wheel(0, -0.32); wheel(-0.185, 0.05); wheel(0.185, 0.05);
    const parts = [{ mesh: GLR.mesh(MR, g), mat: M4.ident() }];
    for (const s of [1, -1]) {
      const ga = new Geo();
      slab(ga, [0.36 * s, 0, 0], [0.75 * s, 0, 0], [0.75 * s, 0, 0.05], [0.36 * s, 0, 0.05], 0.022, 0.018, top, bot, side);
      const st = ac.strips.find((x) => x.role === 'wing' && x.side === s && x.tau > 0);
      parts.push({ mesh: GLR.mesh(MR, ga), mat: M4.chain(M4.trans(0, 0.1, 0), M4.rotZ(s * G2), M4.trans(0, 0, 0.104)), anim: (st0) => M4.rotX(flapDefl(ac, st, st0)) });
    }
    const gE = new Geo(); slab(gE, [-0.25, 0, 0], [0.25, 0, 0], [0.25, 0, 0.045], [-0.25, 0, 0.045], 0.01, 0.008, top, bot, side);
    const stE = ac.strips.find((x) => x.role === 'tail' && x.tau > 0);
    parts.push({ mesh: GLR.mesh(MR, gE), mat: M4.trans(0, 0, 0.715), anim: (st0) => M4.rotX(flapDefl(ac, stE, st0)) });
    const gR = new Geo(); slab(gR, [0, 0.03, 0], [0, 0.2, 0], [0, 0.2, 0.055], [0, 0.03, 0.055], 0.008, 0.006, bot, bot, bot, [1, 0, 0]);
    const stR = ac.strips.find((x) => x.role === 'fin' && x.tau > 0);
    parts.push({ mesh: GLR.mesh(MR, gR), mat: M4.trans(0, 0, 0.735), anim: (st0) => M4.rotY(-flapDefl(ac, stR, st0)) });
    const pm = propMeshes(g, 2, 0.127, dark);
    return { parts, props: [{ blades: pm.blades, disc: pm.disc, mat: M4.trans(0, 0, -0.455), spin: (s0) => s0.n, dir: 1, ang: 0 }], cam: BR(ac.fpvCam) };
  }
  /* ---- quad fit ----------------------------------------------------------------
     Where the landing gear, the pack and the camera sit on a quad, in render
     coordinates, read out of the definition's own contact points.

     This is the piece that keeps a quad the right way up, so it is worth
     spelling out. The body frame is FRD: +x forward, +y right, **+z down**.
     The render frame is Y-up. So a point 160 mm below the centre of gravity
     has p[2] = +0.16 and belongs at render y = −0.16, and BR() is what does
     that (`-p[2]`). Negating it a second time on the way into the geometry is
     exactly the bug that used to stand the 13-inch and 10-inch quads on their
     landing gear with the battery hanging off the underside.

     Nothing here invents a position: the feet are under the frame because the
     file says they are 160 mm down, and the pack is on top because the file
     says it is 88 mm up. test/quadmodel_test.js checks the signs against every
     built-in quad and every file in aircraft/. */
  function quadFit(ac) {
    const down = (p) => -p[2]; // body down -> render height
    const feet = (ac.points || []).filter((pt) => pt.foot);
    const pack = (ac.points || []).find((pt) => pt.name === 'battery');
    const eye = (ac.points || []).find((pt) => pt.name === 'camera' || pt.name === 'gimbal');
    const reach = (f) => feet.reduce((a, pt) => Math.max(a, Math.abs(f(pt))), 0);
    const gear = feet.length
      // y: the lowest foot, which is where the skid rests. x: how far out the
      // feet are to the sides. z: how far fore and aft, with the skid running
      // a quarter past the feet at each end, the way a real skid does.
      ? { y: -Math.max(...feet.map((pt) => pt.p[2])), x: Math.max(reach((pt) => pt.p[1]), 0.02), z: Math.max(1.25 * reach((pt) => pt.p[0]), 0.03) }
      : null;
    return {
      gear,
      // up: the pack is on top of the frame rather than slung underneath
      pack: pack ? { y: down(pack.p), up: pack.p[2] < 0 } : { y: 0.03, up: true },
      cam: eye ? [eye.p[1], down(eye.p), -eye.p[0]] : [0, 0, 0],
    };
  }
  /* ---- end quad fit ---- */
  function buildQuad(ac) {
    const LK = ac.look || {}, k = Math.abs(ac.motors[0][0]) / 0.078, D = ac.motor.D;
    const carbon = LK.frame || [0.14, 0.14, 0.15], dark = [0.06, 0.06, 0.07], bell = [0.72, 0.74, 0.78];
    const frontC = LK.front || [1.0, 0.45, 0.1], rearC = LK.rear || [0.85, 0.87, 0.9];
    const g = new Geo();
    const bar = (a, b, w, t, col) => {
      const dx = b[0] - a[0], dz = b[2] - a[2], l = Math.hypot(dx, dz) || 1, nx = (-dz / l) * (w / 2), nz = (dx / l) * (w / 2);
      slab(g, [a[0] + nx, a[1], a[2] + nz], [b[0] + nx, b[1], b[2] + nz], [b[0] - nx, b[1], b[2] - nz], [a[0] - nx, a[1], a[2] - nz], t, t, col, col, col);
    };
    for (const [x, y] of ac.motors) bar([0, 0, 0], BR([x, y, 0]), 0.022 * Math.sqrt(k), 0.006 * Math.sqrt(k), carbon);
    g.box(-0.03 * k, -0.004, -0.055 * k, 0.03 * k, 0.004, 0.055 * k, carbon); // bottom plate
    g.box(-0.02 * k, 0.004, -0.028 * k, 0.02 * k, 0.026, 0.028 * k, dark); // stack
    g.box(-0.028 * k, 0.026, -0.05 * k, 0.028 * k, 0.03, 0.05 * k, carbon); // top plate
    const B = ac.batt, fit = quadFit(ac), up = fit.pack.up;
    // the plate the pack is strapped to: the top one if it rides on top, the bottom one if it hangs under
    const deck = up ? 0.03 : -0.004;
    if (B.cell) { // Li-ion pack: the cells themselves, lying fore–aft in rows
      const d = B.cell.d, len = B.cell.l, n = B.series * B.parallel, rows = n > 6 ? 2 : 1, per = Math.ceil(n / rows);
      const y0 = up ? deck : deck - rows * d, wrap = LK.wrap || [0.2, 0.5, 0.8];
      for (let r = 0; r < rows; r++) for (let i = 0; i < per; i++) {
        const x = (i - (per - 1) / 2) * d, y = y0 + (r + 0.5) * d;
        g.with(M4.mul(M4.trans(x, y, len / 2), M4.rotX(-Math.PI / 2)), () => g.cyl(0, 0, 0, d / 2, d / 2, len, 7, (i + r) % 2 ? wrap : scl(wrap, 0.85)));
      }
      const sy = up ? y0 + rows * d : y0; // the strap goes over the outer face
      g.box(-per * d / 2 - 0.002, sy - 0.003, -0.01, per * d / 2 + 0.002, sy + 0.003, 0.01, dark); // strap
    } else {
      const t = 0.032, y0 = up ? deck : deck - t;
      g.box(-0.018, y0, -0.038, 0.018, y0 + t, 0.038, { top: [0.98, 0.78, 0.15], bottom: dark, side: [0.98, 0.78, 0.15], front: dark, back: dark }); // LiPo
      const sy = up ? y0 + t : y0;
      g.box(-0.019, sy - 0.0015, -0.008, 0.019, sy + 0.0015, 0.008, dark); // strap
    }
    const cam = fit.cam;
    if (ac.gimbal) { // three-camera pod (day, night, thermal) under the nose
      g.box(-0.004, cam[1] + 0.03, cam[2] + 0.01, 0.004, 0.0, cam[2] + 0.02, dark);
      g.box(-0.045, cam[1] - 0.025, cam[2] - 0.02, 0.045, cam[1] + 0.03, cam[2] + 0.035, [0.2, 0.21, 0.23]);
      for (const [x, y, c] of [[-0.022, 0.012, [0.1, 0.1, 0.12]], [0.022, 0.012, [0.12, 0.08, 0.06]], [0, -0.012, [0.35, 0.2, 0.1]]]) g.with(M4.trans(x, cam[1] + y, cam[2] - 0.02), () => g.with(M4.rotX(-Math.PI / 2), () => g.cyl(0, 0, 0, 0.009, 0.008, 0.008, 8, c)));
    } else g.box(-0.016 * Math.sqrt(k), cam[1] - 0.015, cam[2] - 0.012, 0.016 * Math.sqrt(k), cam[1] + 0.015, cam[2] + 0.012, dark); // FPV camera
    g.box(-0.004, 0.005, 0.05 * k, 0.004, 0.06 * Math.sqrt(k), 0.056 * k, dark); // antenna
    if (ac.gear && fit.gear) { // landing gear: two skids under the frame, on a pair of struts each
      const G = fit.gear, rail = 0.006 * Math.sqrt(k);
      for (const sx of [-1, 1]) {
        g.box(sx * G.x - rail, G.y, -G.z, sx * G.x + rail, G.y + 2 * rail, G.z, dark); // skid
        for (const z of [-0.75 * G.z, 0.75 * G.z]) g.box(sx * G.x * 0.55 - rail, G.y, z - rail, sx * G.x * 0.55 + rail, 0, z + rail, carbon); // strut
        g.box(Math.min(sx * G.x * 0.55, sx * G.x), G.y, -rail, Math.max(sx * G.x * 0.55, sx * G.x), G.y + 2 * rail, rail, carbon); // out to the rail
      }
    }
    /* A lifting body, if it has one: a wing across the middle of the frame,
       pitched leading-edge-up out of the plane of the props by its own angle.
       Rotating about the render x axis is what does that — the leading edge
       is at negative z (forward), so a positive rotation lifts it. Seeing the
       angle is most of the value of drawing it at all: a plate lying flat in
       the prop plane and a wing rigged at 35° are the same five numbers on
       the build sheet and completely different aircraft. */
    if (ac.lift) {
      const LB = ac.lift, b2 = LB.span / 2, cR = LB.rootChord, cT = LB.tipChord;
      const xLE0 = 0.25 * cR, xLE1 = xLE0 - b2 * Math.tan((LB.sweep || 0) * D2R);
      const wTop = LK.front || [1.0, 0.45, 0.1], wBot = scl(carbon, 1.6), wSide = LK.rear || [0.85, 0.87, 0.9];
      g.with(M4.rotX(LB.angle * D2R), () => {
        for (const sx of [1, -1]) {
          slab(g, [0, 0, -xLE0], [sx * b2, 0, -xLE1], [sx * b2, 0, cT - xLE1], [0, 0, cR - xLE0],
            0.1 * cR, 0.1 * cT, wTop, wBot, wSide);
          // a band at the tip, the right way up, so you can see which way it is rigged
          if (sx > 0) g.quad([sx * b2 * 0.6, 0.05 * cR + 0.001, -xLE1 * 0.8], [sx * b2 * 0.95, 0.05 * cT + 0.001, -xLE1 * 0.95],
            [sx * b2 * 0.95, 0.05 * cT + 0.001, 0.6 * cT - xLE1 * 0.95], [sx * b2 * 0.6, 0.05 * cR + 0.001, 0.6 * cR - xLE1 * 0.8], dark);
        }
      });
    }
    const props = [], blades = LK.blades || 3, mr = 0.013 * (D / 0.127), mh = 0.018 * Math.sqrt(D / 0.127);
    ac.motors.forEach(([x, y, q], i) => {
      const P = BR([x, y, 0]);
      g.cyl(P[0], -0.004, P[2], mr, mr, mh, 10, bell);
      const col = x > 0 ? frontC : rearC;
      const pm = propMeshes(g, blades, D / 2, col, col);
      props.push({ blades: pm.blades, disc: pm.disc, mat: M4.mul(M4.trans(P[0], mh + 0.002, P[2]), M4.rotX(-Math.PI / 2)), spin: (s0) => s0.mot[i], dir: q, ang: i, hideFpv: true });
    });
    return { parts: [{ mesh: GLR.mesh(MR, g), mat: M4.ident() }], props, cam: BR(ac.fpvCam) };
  }
  function buildHeli(ac) {
    const Ro = ac.rotor;
    const red = [0.92, 0.16, 0.12], white = [0.95, 0.95, 0.93], dark = [0.08, 0.08, 0.09], frame = [0.22, 0.23, 0.25], alu = [0.72, 0.74, 0.78];
    const blade = [0.12, 0.12, 0.13], tip = [1.0, 0.85, 0.15];
    const g = new Geo();
    g.box(-0.026, -0.08, -0.02, 0.026, 0.1, 0.11, frame); // side frames
    g.box(-0.02, -0.075, 0.02, 0.02, -0.04, 0.12, { top: [0.2, 0.45, 0.9], bottom: dark, side: [0.2, 0.45, 0.9] }); // battery
    g.blob(0, 0.015, -0.07, 0.06, 0.092, 0.2, red); // canopy
    g.blob(0, 0.05, -0.17, 0.04, 0.042, 0.085, [0.12, 0.16, 0.22]); // windscreen
    g.blob(0.024, -0.005, -0.08, 0.04, 0.06, 0.15, white); // white flash on the right side, for orientation
    g.cyl(0, 0.1, 0, 0.005, 0.005, 0.08, 6, alu); // main shaft
    g.box(-0.016, 0.168, -0.016, 0.016, 0.19, 0.016, alu); // rotor head
    g.taper(0.1, 0.022, 0.022, 0.03, 0.62, 0.014, 0.014, 0.03, alu); // tail boom
    slab(g, [-0.075, 0.03, 0.44], [0.075, 0.03, 0.44], [0.075, 0.03, 0.49], [-0.075, 0.03, 0.49], 0.004, 0.004, dark, dark, dark); // horizontal stab
    slab(g, [0, -0.05, 0.6], [0, 0.11, 0.6], [0, 0.11, 0.655], [0, -0.05, 0.665], 0.004, 0.004, white, white, white, [1, 0, 0]); // fin
    g.box(-0.012, 0.015, 0.6, 0.012, 0.045, 0.64, frame); // tail gearbox
    // landing gear: two skids and four struts
    for (const x of [-0.075, 0.075]) {
      g.box(x - 0.005, -0.175, -0.17, x + 0.005, -0.165, 0.16, dark);
      for (const z of [-0.09, 0.09]) g.box(x * 0.6 - 0.004, -0.17, z - 0.006, x * 0.6 + 0.004, -0.08, z + 0.006, dark);
      g.box(x - 0.004, -0.168, -0.2, x + 0.004, -0.15, -0.17, dark); // upturned skid tip
    }
    const parts = [{ mesh: GLR.mesh(MR, g), mat: M4.ident() }];
    // main rotor: two blades with yellow tips; the disc tilts with the cyclic
    const gb = new Geo();
    for (const s of [1, -1]) {
      gb.box(s > 0 ? 0.02 : -Ro.R * 0.85, -Ro.chord / 2, -0.003, s > 0 ? Ro.R * 0.85 : -0.02, Ro.chord / 2, 0.003, blade);
      gb.box(s > 0 ? Ro.R * 0.85 : -Ro.R, -Ro.chord / 2, -0.003, s > 0 ? Ro.R : -Ro.R * 0.85, Ro.chord / 2, 0.003, tip);
    }
    const gd = new Geo(); gd.disc(Ro.R, 32, [0.55, 0.57, 0.6]);
    const main = { blades: GLR.mesh(MR, gb), disc: GLR.mesh(MR, gd), mat: M4.trans(0, 0.185, 0), post: M4.rotX(-Math.PI / 2),
      tilt: (s0) => M4.mul(M4.rotZ(-1.5 * s0.tilt[0]), M4.rotX(1.5 * s0.tilt[1])), spin: (s0) => s0.om / Ro.om0, dir: -1, ang: 0, hideFpv: true };
    const tp = propMeshes(g, 2, 0.055, blade, [0.6, 0.6, 0.62]);
    const tail = { blades: tp.blades, disc: tp.disc, mat: M4.mul(M4.trans(-0.03, 0.03, 0.62), M4.rotY(Math.PI / 2)), spin: (s0) => s0.om / Ro.om0, dir: 1, ang: 0 };
    return { parts, props: [main, tail], cam: BR(ac.fpvCam) };
  }

  /* A rotorcraft drawn from its own definition: a pod, a mast, a rotor with as
     many blades as the file says, and then whichever of the three drives it has.
     Propellers out on the blade tips ride round inside the blade mesh, because
     that is where they are; propellers on stub booms are ordinary spinning props
     bolted to the airframe; a tail rotor is a prop on the end of a boom. Skids
     or wheels, a fin or a V-tail, and the derotated camera on top of the head if
     it has one.

     The 450 keeps its hand-made mesh. Everything else with a rotor comes through
     here, built-in or imported, so a file describing a machine nobody has ever
     drawn still looks like what it is rather than like a 450. */
  function buildRotorcraft(ac) {
    const Ro = ac.rotor, L = ac.look || {};
    const shell = L.front || [0.25, 0.3, 0.4], top = L.rear || [0.88, 0.9, 0.92];
    const frame = L.frame || [0.18, 0.19, 0.21], wrap = L.wrap || [0.28, 0.31, 0.37];
    const dark = [0.08, 0.08, 0.09], alu = [0.72, 0.74, 0.78];
    const blade = [0.12, 0.12, 0.13], tipCol = [1.0, 0.85, 0.15], glass = [0.12, 0.17, 0.24];
    const P = (x, y, z) => BR([x, y, z]);
    const pts = ac.points.filter((p) => !p.rotor);
    const noseX = Math.max(0.1, ...pts.map((p) => p.p[0]));
    const tailX = Math.min(-0.1, ...pts.map((p) => p.p[0]));
    const footZ = Math.max(0.08, ...pts.filter((p) => p.foot).map((p) => p.p[2]),
      ...ac.wheels.map((w) => w.p[2]));
    const hw = 0.13 * Ro.R, hh = 0.15 * Ro.R;           // pod half-width and half-height
    const podBack = Math.max(tailX * 0.45, -0.5 * Ro.R);
    const g = new Geo();

    // --- the pod, and a canopy over the front of it ---
    g.blob(0, 0, -(noseX + podBack) / 2, hw, hh, (noseX - podBack) / 2, { top: top, bottom: shell, side: shell });
    g.blob(0, hh * 0.55, -(noseX * 0.55), hw * 0.72, hh * 0.5, (noseX - podBack) * 0.26, glass);
    // --- tail boom, and the tail on the end of it ---
    const hasVee = !!(ac.thrusters && ac.thrusters.length > 1);
    g.taper(-podBack * 0.5, hw * 0.9, hh * 0.9, hh * 0.1, -tailX, 0.035 * Ro.R, 0.035 * Ro.R, hh * 0.1, frame);
    const tz = -tailX, fin = Math.max(0.1, 0.42 * Ro.R);
    if (hasVee) {
      // a V-tail, which is what a machine with its propellers out on booms wants:
      // nothing to put a fin in front of, and the rotor wash misses both halves
      for (const sx of [-1, 1]) {
        slab(g, [0, hh * 0.1, tz - fin * 0.75], [sx * fin * 0.62, -fin * 0.42, tz - fin * 0.2],
          [sx * fin * 0.62, -fin * 0.42, tz], [0, hh * 0.1, tz], 0.006, 0.004, top, shell, wrap);
      }
    } else {
      slab(g, [0, hh * 0.1, tz - fin * 0.8], [0, fin * 0.7, tz - fin * 0.45],
        [0, fin * 0.7, tz], [0, hh * 0.1, tz], 0.006, 0.004, top, top, wrap, [1, 0, 0]);
      slab(g, [-fin * 0.45, hh * 0.1, tz - fin * 0.5], [fin * 0.45, hh * 0.1, tz - fin * 0.5],
        [fin * 0.45, hh * 0.1, tz - fin * 0.1], [-fin * 0.45, hh * 0.1, tz - fin * 0.1], 0.005, 0.004, shell, shell, shell);
    }
    // --- mast, head, and the derotated camera on top of it if it has one ---
    g.cyl(0, hh * 0.3, 0, 0.016 * Ro.R + 0.004, 0.014 * Ro.R + 0.004, Ro.h - hh * 0.3, 8, alu);
    g.box(-0.03 * Ro.R - 0.008, Ro.h - 0.012, -0.03 * Ro.R - 0.008, 0.03 * Ro.R + 0.008, Ro.h + 0.012, 0.03 * Ro.R + 0.008, frame);
    if (ac.hubCam) {
      /* The derotated head: a motor and a pack under a housing, with the lens
         on top of it. The camera point itself has to sit in clear air above the
         glass or the first thing it shows you is the inside of its own dome —
         test/camera_test.js checks exactly that, for this and for every file. */
      const c = P(ac.hubCam[0], ac.hubCam[1], ac.hubCam[2]);
      const rr = 0.04 * Ro.R + 0.012, lens = Math.max(0.03, c[1] - Ro.h - 0.02);
      g.cyl(c[0], Ro.h + 0.012, c[2], rr, rr * 0.82, lens * 0.62, 10, [0.16, 0.2, 0.34]);
      g.blob(c[0], Ro.h + 0.012 + lens * 0.62, c[2], rr * 0.82, lens * 0.28, rr * 0.82, glass);
    }
    // --- feet: wheels if it has them, skids if it does not ---
    if (ac.wheels.length) {
      for (const wh of ac.wheels) {
        const w = P(wh.p[0], wh.p[1], wh.p[2]);
        const r = 0.055 * Ro.R + 0.018;
        g.cyl(w[0] - 0.012, w[1], w[2], r, r, 0.024, 10, dark);
        g.box(w[0] - 0.006, w[1], w[2] - 0.006, w[0] + 0.006, Math.min(0, w[1] + footZ * 0.8), w[2] + 0.006, frame);
      }
    } else {
      const feet = pts.filter((p) => p.foot);
      const sy = feet.length ? Math.max(...feet.map((p) => Math.abs(p.p[1]))) : hw * 1.3;
      const sx0 = feet.length ? Math.min(...feet.map((p) => p.p[0])) : podBack;
      const sx1 = feet.length ? Math.max(...feet.map((p) => p.p[0])) : noseX * 0.5;
      for (const s of [-1, 1]) {
        g.box(s * sy - 0.008, -footZ - 0.01, -sx1 - 0.06, s * sy + 0.008, -footZ + 0.004, -sx0 + 0.06, dark);
        for (const x of [sx0, sx1]) g.box(s * sy * 0.62 - 0.006, -footZ, -x - 0.008, s * sy * 0.62 + 0.006, -hh * 0.5, -x + 0.008, dark);
      }
    }

    const parts = [{ mesh: GLR.mesh(MR, g), mat: M4.ident() }];
    const props = [];

    /* --- the rotor ---
       Blades in their own frame, laid flat by `post`, turned by `spin` and
       leaned by `tilt`. Tip propellers live in this mesh rather than in the prop
       list, because they are bolted to the blades and go round with them: what
       you see out at the tips is two blurred discs orbiting the mast, which is
       exactly what the real thing looks like. */
    const gb = new Geo(), ch = Ro.chord;
    for (let b = 0; b < Ro.blades; b++) {
      gb.with(M4.rotZ((b / Ro.blades) * Math.PI * 2), () => {
        gb.box(0.03 * Ro.R, -ch / 2, -ch * 0.03, Ro.R * 0.86, ch / 2, ch * 0.03, blade);
        gb.box(Ro.R * 0.86, -ch / 2, -ch * 0.03, Ro.R, ch / 2, ch * 0.03, tipCol);
        if (Ro.tip && b < Ro.tip.n) {
          const pr = Math.max(0.05, 0.9 * ch), r = Ro.tip.r;
          gb.box(r - ch * 0.45, -ch * 0.3, -ch * 0.26, r + ch * 0.45, ch * 0.3, ch * 0.26, frame); // the pod
          gb.cyl(r, -ch * 0.34 - 0.004, 0, pr, pr, 0.005, 16, [0.5, 0.52, 0.56]);                  // its propeller, blurred
        }
      });
    }
    const gd = new Geo(); gd.disc(Ro.R, 32, [0.55, 0.57, 0.6]);
    props.push({
      blades: GLR.mesh(MR, gb), disc: GLR.mesh(MR, gd),
      mat: M4.trans(0, Ro.h + 0.016, 0), post: M4.rotX(-Math.PI / 2),
      // the disc leans with the cyclic, and on a raked head it leans with the rake too
      tilt: (s0) => M4.mul(M4.rotZ(-1.5 * s0.tilt[0]), M4.rotX(1.5 * s0.tilt[1] + (s0.rk || 0))),
      spin: (s0) => s0.om / Ro.om0, dir: Ro.spin >= 0 ? 1 : -1, ang: 0, showFpv: !!ac.fpvOnHub,
    });

    // --- propellers on the airframe: an autogyro's engine, a gyrodyne's pair ---
    if (ac.thrusters) {
      ac.thrusters.forEach((Th, i) => {
        const w = P(Th.p[0], Th.p[1], Th.p[2]);
        if (Math.abs(Th.p[1]) > hw * 1.4) { // out on a boom: draw the boom and a nacelle
          const g2 = new Geo();
          const sgn = Math.sign(Th.p[1]);
          g2.box(Math.min(0, w[0]), w[1] - 0.012, -Th.p[0] - 0.02, Math.max(0, w[0]), w[1] + 0.012, -Th.p[0] + 0.02, frame);
          g2.blob(w[0], w[1], -Th.p[0] + 0.045, 0.05 * Ro.R + 0.012, 0.05 * Ro.R + 0.012, 0.1 * Ro.R + 0.02, { top, bottom: shell, side: shell });
          parts.push({ mesh: GLR.mesh(MR, g2), mat: M4.ident() });
          void sgn;
        }
        const pm = propMeshes(g, 2, Th.D / 2, blade, [0.62, 0.64, 0.68]);
        props.push({
          blades: pm.blades, disc: pm.disc,
          mat: M4.trans(w[0], w[1], w[2] - 0.03),
          spin: (s0) => Math.min(1, Math.abs((s0.tp && s0.tp[i]) || 0) / Th.Tmax),
          dir: i % 2 ? 1 : -1, ang: i * 0.8,
        });
      });
    }
    // --- and a tail rotor, for the ones that still have one ---
    if (Ro.TtMax > 0 && Ro.lt > 0) {
      const tp = propMeshes(g, 2, Math.max(0.06, 0.16 * Ro.R), blade, [0.6, 0.6, 0.62]);
      props.push({
        blades: tp.blades, disc: tp.disc,
        mat: M4.mul(M4.trans(-0.03, hh * 0.1, Ro.lt), M4.rotY(Math.PI / 2)),
        spin: (s0) => s0.om / Ro.om0, dir: 1, ang: 0,
      });
    }
    return { parts, props, cam: BR(ac.fpvCam) };
  }
  /* A plane drawn from its definition: every lifting surface with its moving
     control surfaces, a fuselage, landing gear (retracting if it has them) and
     the prop. This is what an imported or just-built aircraft looks like; the
     Goblin and the trainer keep their hand-made meshes. */
  function buildPlane(ac) {
    const X = (x) => x - ac.xShift; // definition x -> body x (CG at the origin)
    const LK = ac.look || {}, C = (k, d) => LK[k] || d;
    const top = C('top', [1, 0.52, 0.12]), bot = C('bottom', [0.16, 0.17, 0.2]), sideC = C('side', [0.85, 0.42, 0.1]);
    const tipC = C('tip', [0.55, 0.95, 0.25]), fuseC = C('fuse', [0.93, 0.93, 0.91]), fuseB = C('fuseBottom', [0.12, 0.3, 0.68]);
    const canopyC = C('canopy', [0.1, 0.16, 0.24]), dark = C('dark', [0.09, 0.09, 0.11]), metal = C('metal', [0.72, 0.74, 0.78]);
    const accent = C('accent', [0.05, 0.05, 0.06]);
    const g = new Geo(), parts = [], moving = [];
    const plank = ac.kind === 'wing', tailsit = ac.kind === 'vtol';

    for (const sf of ac.surfaces) {
      if (sf.hidden) continue; // a lifting body standing in for the fuselage: already drawn as the fuselage
      const vert = !!sf.vertical, sides = vert ? [0] : sf.mirror ? [1, -1] : [1];
      const span = sf.y1 - sf.y0;
      const at = (y) => (span > 1e-6 ? (y - sf.y0) / span : 0);
      const le = (y) => lerp(sf.xLE0, sf.xLE1, at(y)), ch = (y) => lerp(sf.c0, sf.c1, at(y));
      const thick = (y) => (sf.role === 'wing' ? 0.11 : 0.085) * ch(y);
      const flaps = (sf.flaps || []).filter((fl) => fl.chord > 0);
      // the fixed part stops at the hinge where there is a moving surface behind it
      const hingeAt = (y) => { for (const fl of flaps) if (y > fl.y0 - 1e-9 && y < fl.y1 + 1e-9) return ch(y) - fl.chord; return ch(y); };
      const cuts = [sf.y0, sf.y1];
      for (const fl of flaps) for (const y of [fl.y0, fl.y1]) if (y > sf.y0 + 1e-6 && y < sf.y1 - 1e-6) cuts.push(y);
      if (sf.role === 'wing' && span > 0.1) cuts.push(sf.y1 - 0.07 * span); // a tip band, for orientation
      cuts.sort((p, q) => p - q);
      const dih = (sf.dihedral || 0) * D2R;
      for (const sd of sides) {
        const frame = vert ? M4.ident() : M4.mul(M4.trans(0, -sf.z0, 0), M4.rotZ(sd * dih));
        // P: a point on the surface's mid-plane, in that frame
        const P = vert ? (y, x) => [0, y - sf.z0, -X(x)] : (y, x) => [sd * y, 0, -X(x)];
        g.with(frame, () => {
          for (let k = 0; k + 1 < cuts.length; k++) {
            const ya = cuts[k], yb = cuts[k + 1];
            if (yb - ya < 1e-6) continue;
            const tip = Math.abs(yb - sf.y1) < 1e-9 && sf.role === 'wing' && span > 0.1;
            const colT = tip ? tipC : top, colB = tip ? tipC : bot, colS = tip ? tipC : sideC;
            slab(g, P(ya, le(ya)), P(yb, le(yb)), P(yb, le(yb) - hingeAt(yb)), P(ya, le(ya) - hingeAt(ya)),
              thick(ya), thick(yb), colT, colB, colS, vert ? [1, 0, 0] : [0, 1, 0]);
          }
          // an orientation stripe on the right wing top, as on the built-in planes
          if (sf.role === 'wing' && sd > 0 && !vert && span > 0.1) {
            const y0 = sf.y0 + 0.35 * span, y1 = sf.y0 + 0.6 * span, t = thick(y0) / 2 + 0.0012;
            g.quad(P(y0, le(y0) - 0.25 * ch(y0)).map((v, i) => v + (i === 1 ? t : 0)),
              P(y1, le(y1) - 0.25 * ch(y1)).map((v, i) => v + (i === 1 ? t : 0)),
              P(y1, le(y1) - 0.55 * ch(y1)).map((v, i) => v + (i === 1 ? t : 0)),
              P(y0, le(y0) - 0.55 * ch(y0)).map((v, i) => v + (i === 1 ? t : 0)), accent);
          }
        });
        // moving surfaces: their own mesh, hinged at the flap leading edge
        for (const fl of flaps) {
          const ya = Math.max(fl.y0, sf.y0), yb = Math.min(fl.y1, sf.y1);
          if (yb - ya < 1e-6) continue;
          const mid = (ya + yb) / 2, hingeX = le(mid) - (ch(mid) - fl.chord);
          const gm = new Geo();
          const Q = vert ? (y, dx) => [0, y - sf.z0, -(X(hingeX) + dx)] : (y, dx) => [sd * y, 0, -(X(hingeX) + dx)];
          // local frame: the hinge line at the origin, so the animation is a rotation about it
          const rel = (y, x) => { const p = Q(y, x - hingeX); return [p[0], p[1], p[2] + X(hingeX)]; };
          slab(gm, rel(ya, hingeX), rel(yb, hingeX), rel(yb, hingeX - fl.chord), rel(ya, hingeX - fl.chord),
            0.6 * thick(ya), 0.6 * thick(yb), top, bot, sideC, vert ? [1, 0, 0] : [0, 1, 0]);
          const sgn = fl.side === 'mirror' ? sd : 1;
          const stub = { ka: (fl.a || 0) * sgn, ke: fl.e || 0, kr: fl.r || 0, kf: fl.f || 0 };
          const base = M4.mul(vert ? M4.ident() : M4.mul(M4.trans(0, -sf.z0, 0), M4.rotZ(sd * dih)), M4.trans(0, 0, -X(hingeX)));
          moving.push({ mesh: GLR.mesh(MR, gm), mat: base, anim: vert ? (s0) => M4.rotY(-flapDefl(ac, stub, s0)) : (s0) => M4.rotX(flapDefl(ac, stub, s0)) });
        }
      }
    }

    // --- fuselage ---
    const F = fuseExtent(ac), { w, h, nose, tail, wingTE } = F, sh = ac.shape || {};
    const wing = ac.surfaces.find((s) => s.role === 'wing') || ac.surfaces[0];
    if (tailsit) { // a body of revolution: a pointed nose, a parallel middle, a tapered tail
      const mid1 = nose - 0.35 * (nose - tail), mid2 = tail + 0.25 * (nose - tail);
      const col = { top: fuseC, bottom: fuseC, side: fuseC, front: dark, back: dark };
      g.taper(-nose, w * 0.18, h * 0.18, 0, -mid1, w, h, 0, col);
      g.taper(-mid1, w, h, 0, -mid2, w, h, 0, col);
      g.taper(-mid2, w, h, 0, -tail, w * 0.55, h * 0.55, 0, { top: accent, bottom: accent, side: accent, back: dark });
      // the ring it stands on
      for (const pt of ac.points) if (pt.foot) {
        const q = BR(pt.p);
        g.box(q[0] - w * 0.08, q[1] - h * 0.08, q[2] - 0.004, q[0] + w * 0.08, q[1] + h * 0.08, q[2] + 0.02, metal);
      }
    } else if (plank) { // a pod on top of the wing, like the Goblin's
      const f0 = X(wing.xLE0) + 0.13 * wing.c0, f1 = wingTE - 0.09 * wing.c0;
      g.taper(-f0, w, h * 0.95, 0, -f1, w * 0.8, h * 0.62, 0.0015, { top: fuseC, bottom: fuseC, side: fuseC, front: dark, back: fuseC });
      g.box(-w * 0.35, h * 0.45, -f0 + 0.02 * wing.c0, w * 0.35, h * 0.8, -f0 + 0.08 * wing.c0, canopyC);
    } else {
      const mid = Math.min(wingTE, nose - 0.25 * w);
      g.taper(-nose, w * 0.7, h * 0.66, 0, -mid, w, h, 0, { top: fuseC, bottom: fuseB, side: fuseC, front: dark, back: fuseC });
      g.taper(-mid, w, h, 0, -tail, w * 0.3, h * 0.36, -0.08 * h, { top: fuseC, bottom: fuseB, side: fuseC, back: fuseC });
      g.box(-w * 0.38, 0.5 * h, -nose + 0.22 * (nose - mid), w * 0.38, 0.9 * h, -nose + 0.8 * (nose - mid), canopyC); // canopy
      g.box(-w * 0.42, -0.42 * h, -nose - 0.01, w * 0.42, 0.42 * h, -nose + 0.02, dark); // cowl face
    }
    // --- landing gear: a strut and a wheel per contact wheel, retracting as a part ---
    const rW = sh.wheelR || clamp(0.12 * Math.abs(ac.wheels.length ? ac.wheels[0].p[2] : 0.1) + 0.012, 0.012, 0.1);
    for (const wh of ac.wheels) {
      const p = BR(wh.p), legTop = Math.min(0, p[1] + 0.95 * Math.abs(p[1]));
      const gw = ac.retract ? new Geo() : g;
      const o = ac.retract ? [-p[0], -legTop, -p[2]] : [0, 0, 0]; // retracting legs are drawn about their pivot
      const tx = (q) => [q[0] + o[0], q[1] + o[1], q[2] + o[2]];
      gw.box(...tx([p[0] - rW * 0.22, p[1], p[2] - rW * 0.22]), ...tx([p[0] + rW * 0.22, legTop, p[2] + rW * 0.22]), metal);
      gw.with(M4.trans(...tx([p[0], p[1], p[2]])), () => gw.with(M4.rotZ(Math.PI / 2), () => gw.cyl(0, -rW * 0.35, 0, rW, rW, rW * 0.7, 10, dark)));
      if (ac.retract) {
        const nosewheel = p[2] < -0.001 && Math.abs(p[0]) < 1e-6; // ahead of the CG on the centreline
        const pivot = M4.trans(p[0], legTop, p[2]);
        const axis = nosewheel ? (k) => M4.rotX(-1.45 * k) : (k) => M4.rotZ((p[0] > 0 ? -1.45 : 1.45) * k);
        parts.push({ mesh: GLR.mesh(MR, gw), mat: pivot, anim: (s0) => axis(1 - clamp(s0.gear, 0, 1)) });
      }
    }
    // --- propulsion ---
    if (tailsit) {
      const props = [], blades = LK.blades || 2, D = ac.motor.D;
      ac.motors.forEach((mo, i) => {
        const P = BR([mo[0], mo[1], mo[2]]);
        // the arm, from the body out to the motor
        const dx = P[0], dy = P[1], l = Math.hypot(dx, dy) || 1;
        const nx = (-dy / l) * 0.009, ny = (dx / l) * 0.009;
        slab(g, [nx, ny, P[2] + 0.012], [P[0] + nx, P[1] + ny, P[2] + 0.012], [P[0] - nx, P[1] - ny, P[2] + 0.012], [-nx, -ny, P[2] + 0.012], 0.05, 0.03, dark, dark, dark, [0, 0, 1]);
        g.with(M4.trans(P[0], P[1], P[2]), () => g.with(M4.rotX(Math.PI / 2), () => g.cyl(0, -0.012, 0, D * 0.085, D * 0.07, 0.03, 10, metal)));
        const pm = propMeshes(g, blades, D / 2, dark, mo[2] < 0 ? top : sideC);
        props.push({ blades: pm.blades, disc: pm.disc, mat: M4.trans(P[0], P[1], P[2] - 0.016), spin: (s0) => s0.mot[i], dir: mo[3], ang: i * 0.7, hideFpv: true });
      });
      parts.unshift({ mesh: GLR.mesh(MR, g), mat: M4.ident() });
      return { parts: parts.concat(moving), props, cam: BR(ac.fpvCam) };
    }
    const pz = -ac.prop.r[0];
    g.with(M4.trans(0, 0, pz + (ac.prop.wash ? 0.01 : -0.01)), () => g.with(M4.rotX(ac.prop.wash ? -Math.PI / 2 : Math.PI / 2), () => g.cyl(0, 0, 0, ac.prop.D * 0.09, ac.prop.D * 0.05, ac.prop.D * 0.12, 8, metal)));
    const pm = propMeshes(g, (LK.blades || 2), ac.prop.D / 2, dark);
    parts.unshift({ mesh: GLR.mesh(MR, g), mat: M4.ident() });
    return {
      parts: parts.concat(moving),
      props: [{ blades: pm.blades, disc: pm.disc, mat: M4.trans(0, 0, pz), spin: (s0) => s0.n, dir: 1, ang: 0 }],
      cam: BR(ac.fpvCam),
    };
  }
  /* ---- fuselage extent ----------------------------------------------------------
     Where the drawn fuselage actually is, in body coordinates. Pulled out of the
     model builder so test/camera_test.js can lift it out of this file verbatim and
     check that no aircraft's FPV camera ends up inside its own nose or canopy.
     ac.prop.r, ac.points and ac.fpvCam are already body coordinates (physics.js
     shifts them so the CG is the origin); ac.surfaces are not, hence the xShift.  */
  function fuseExtent(ac) {
    const sh = ac.shape || {};
    const X = (x) => x - ac.xShift;
    // if the file says nothing, read the size back out of the body drag area (0.30·w·h, h ≈ 1.16·w)
    const w = sh.fuseW || Math.sqrt(Math.max(1e-5, ac.body.CdA[0]) / 0.3 / 1.16), h = sh.fuseH || 1.16 * w;
    const wing = ac.surfaces.find((s) => s.role === 'wing') || ac.surfaces[0];
    let nose = ac.prop ? ac.prop.r[0] + (ac.prop.wash ? 0 : 0.5 * wing.c0) : -1e9, tail = 1e9;
    for (const sf of ac.surfaces) {
      nose = Math.max(nose, X(Math.max(sf.xLE0, sf.xLE1)));
      tail = Math.min(tail, X(Math.min(sf.xLE0 - sf.c0, sf.xLE1 - sf.c1)));
    }
    for (const pt of ac.points) { nose = Math.max(nose, pt.p[0]); tail = Math.min(tail, pt.p[0]); }
    return { w, h, nose, tail, wingTE: X(wing.xLE0 - wing.c0), c0: wing.c0, xLE0: X(wing.xLE0) };
  }
  /* How much of the drawn body is in the way of a camera at body point p, for the
     three fuselage shapes the model builder draws. Returns the clearance in metres:
     positive is clear air, negative is inside something. */
  function camClearance(ac, p, kind) {
    const F = fuseExtent(ac), { w, h, nose, tail, wingTE } = F;
    const x = p[0], up = -p[2], side = Math.abs(p[1]);
    const lerp = (x0, h0, x1, h1) => h0 + ((x - x0) / (x1 - x0)) * (h1 - h0);
    const span = (a, b) => x <= Math.max(a, b) && x >= Math.min(a, b);
    let out = Infinity;
    if (kind === 'tailsit') {
      const mid1 = nose - 0.35 * (nose - tail), mid2 = tail + 0.25 * (nose - tail);
      if (span(nose, mid1)) out = Math.min(out, Math.max(up, side) - 0.5 * lerp(nose, h * 0.18, mid1, h));
      else if (span(mid1, mid2)) out = Math.min(out, Math.max(up, side) - 0.5 * h);
      else if (span(mid2, tail)) out = Math.min(out, Math.max(up, side) - 0.5 * lerp(mid2, h, tail, h * 0.55));
    } else if (kind === 'plank') {
      const f0 = F.xLE0 + 0.13 * F.c0, f1 = wingTE - 0.09 * F.c0;
      if (span(f0, f1)) out = Math.min(out, Math.max(up, side) - 0.5 * lerp(f0, h * 0.95, f1, h * 0.62));
      if (span(f0 + 0.02 * F.c0, f0 + 0.08 * F.c0) && side < w * 0.35) out = Math.min(out, up < h * 0.8 && up > h * 0.45 ? -(h * 0.8 - up) : up - h * 0.8);
    } else {
      const mid = Math.min(wingTE, nose - 0.25 * w);
      if (span(nose, mid)) out = Math.min(out, Math.max(up, side) - 0.5 * lerp(nose, h * 0.66, mid, h));
      else if (span(mid, tail)) out = Math.min(out, Math.max(up, side) - 0.5 * lerp(mid, h, tail, h * 0.36));
      // the canopy: a box sitting on top of the nose, which is what a camera placed
      // high and a little way back ends up inside
      const c0 = nose - 0.22 * (nose - mid), c1 = nose - 0.8 * (nose - mid);
      if (span(c0, c1) && side < w * 0.38 && up > 0.5 * h && up < 0.9 * h) out = Math.min(out, -Math.min(up - 0.5 * h, 0.9 * h - up, Math.abs(x - c0)));
    }
    return out;
  }
  /* ---- end fuselage extent ---- */
  const MODELS = {};
  const modelFor = (ac) => (ac.kind === 'quad' ? buildQuad(ac) : ac.id === 'heli' ? buildHeli(ac) : ROTOR(ac) ? buildRotorcraft(ac)
    : ac.id === 'trainer' ? buildTrainer(ac) : ac.id === 'goblin' ? buildGoblin(ac) : buildPlane(ac));
  const VTOL = (ac) => ac.kind === 'vtol';
  for (const [id, ac] of Object.entries(ACS)) MODELS[id] = modelFor(ac);

  /* ---------------------------------------------------------------- sim state */
  const st = FL.makeState();
  const env = { rho: 1.225, wind: [0, 0, 0], battery: S.battery, crashes: S.crashes, hifi: S.aero !== 'std' };
  const gust = [0, 0, 0];
  let armed = false, paused = false, userPaused = false, crashAt = 0, flightTime = 0, timerOn = false, launchHold = 0, acc = 0;
  let farWarned = false, crashAnnounced = false;
  // what the aircraft knows: sensors, estimate, radio link, autopilot (src/nav.js)
  nav = NAV.make();
  let heldInp = { thr: 0, a: 0, e: 0, r: 0 }, obsT = 0, obs = { rc: 0, vid: 0 };
  // air and weather: density from the field conditions; weather at the aircraft and at each camera
  let atmo = null, wxBase = null;
  function updateAtmos() {
    atmo = FL.atmosphere(S.elevFt, S.tempF, S.rh, S.altim); env.rho = atmo.rho;
    wxBase = { tempC: atmo.Tc, rh: S.rh, precip: S.precip, fogVisM: S.fogVis, ceilM: S.ceilFt * 0.3048 };
    env.wx = FL.weatherAt(wxBase, Math.max(0, -st.p[2]));
    return atmo;
  }
  const packStartC = () => (S.packWarm ? Math.max(30, atmo.Tc) : atmo.Tc); // pre-warmed packs come out of a warm bag at ~30 °C
  updateAtmos();

  /* Where a reset puts you. On the built-in field that is one of the
     aircraft's own start names; on a map it is one of the map's `starts`,
     which physics takes as an object and places against the terrain. */
  function currentStart() {
    if (mapInfo && mapInfo.starts.length) {
      const want = S.mapStart;
      const s = mapInfo.starts.find((x) => x.id === want) || mapInfo.starts[0];
      // A start anchored to the map is a place — a runway stays where it is.
      // Everything else was written relative to the pilot spot, so it comes
      // with you when you move; otherwise you would stand on one side of the
      // canyon and have the model appear on the other.
      if (s.anchor === 'map') return s;
      const d = standDelta();
      return (d.n || d.e) ? { ...s, n: s.n + d.n, e: s.e + d.e } : s;
    }
    return startOf(AC.id);
  }
  const startInAir = (w) => (w && typeof w === 'object' ? w.aglM > 0.05 : w === 'air');

  function doReset() {
    const where = currentStart();
    FL.reset(st, AC, where, packStartC(), mapInfo ? terrain : null);
    if (race.r && race.phase !== 'off') { // line up abreast so a room doesn't start in a heap
      const ids = [...race.r.peers.keys()].concat([myId]).sort();
      const shift = ids.indexOf(myId) * 4;
      if (shift) {
        // keep the height above the ground, which moves when the shift is onto a slope
        const agl0 = -st.p[2] - terrain.heightAt(st.p[0], st.p[1]);
        st.p[1] += shift;
        st.p[2] = -terrain.heightAt(st.p[0], st.p[1]) - agl0;
      }
    }
    NAV.reset(nav, st); fsActive = false;
    const inAir = startInAir(where);
    armed = inAir;
    if (inAir) kb.thr = AC.kind === 'quad' ? AC.hoverThr : COLL(AC) ? AC.hoverThrCurve[S.curve] : AC.kind === 'gyro' ? 0.6 : AC.kind === 'wing' ? 0.55 : 0.6;
    else kb.thr = 0;
    flapSet = 0; gearDown = !inAir; st.gear = gearDown ? 1 : 0;
    fwdCmd = isVtol() && inAir ? 1 : 0;
    crashAt = 0; crashAnnounced = false; flightTime = 0; timerOn = inAir; launchHold = 0; acc = 0; farWarned = false;
    for (let i = 0; i < 3; i++) gust[i] = 0;
    courseReset(); obsPrev = null;
    hideBanner();
  }

  /* ---------------------------------------------------------------- controllers (radios, HOTAS, gamepads) */
  // Every connected game controller is a "device", keyed by its id string (#2, #3 … for identical twins).
  // A HOTAS often appears as two devices (stick + throttle); a radio in USB joystick mode as one.
  // Flight axes (throttle, roll, pitch, yaw) each map to one axis on any device.
  // Every button gets a "channel" automatically; hats and switches that report as axes become channels
  // when recorded. Each channel has a user-given name and an optional action.
  const IKEY = 'flightline.inputs.v3';
  const ACTIONS = [
    ['', 'No action'],
    ['reset', 'Reset'],
    ['pause', 'Pause / resume'],
    ['view-cycle', 'View: cycle'], ['view-los', 'View: line of sight'], ['view-fpv', 'View: FPV'], ['view-split', 'View: split'],
    ['mode-cycle', 'Flight mode: cycle'], ['mode-manual', 'Flight mode: manual / acro'], ['mode-horizon', 'Flight mode: horizon'], ['mode-trainer', 'Flight mode: trainer'], ['mode-stab', 'Flight mode: stabilised / angle'],
    ['mode-althold', 'Autopilot: alt hold'], ['mode-loiter', 'Autopilot: loiter / position hold'], ['mode-rtl', 'Autopilot: return to launch (RTL)'],
    ['stab-toggle', 'Stabilised mode: toggle'], ['stab-hold', 'Stabilised mode: while held / switch on'],
    ['cut-toggle', 'Throttle cut / heli hold / gyrodyne autogyro: toggle'], ['cut-hold', 'Throttle cut / heli hold / gyrodyne autogyro: while held'],
    ['curve-toggle', 'Heli pitch curve: Normal / 3D'], ['curve-3d-hold', 'Heli pitch curve: 3D while held / switch on'],
    ['launch', 'Hand launch: throw now'],
    ['trim-e-up', 'Trim: nose up'], ['trim-e-down', 'Trim: nose down'],
    ['trim-a-left', 'Trim: roll left'], ['trim-a-right', 'Trim: roll right'],
    ['trim-r-left', 'Trim: yaw left'], ['trim-r-right', 'Trim: yaw right'],
    ['trim-reset', 'Trim: reset to zero'],
    ['tilt-up', 'FPV camera: tilt up'], ['tilt-down', 'FPV camera: tilt down'],
    ['zoom-cycle', 'LOS zoom: cycle'],
    ['osd-cycle', 'FPV OSD: full / minimal / off'],
    ['stallcue-toggle', 'Stall indicator: on / off'], ['eng-toggle', 'Engineering readout: on / off'],
    ['aircraft-cycle', 'Switch aircraft'], ['start-cycle', 'Start position: cycle'],
    ['flaps-cycle', 'Flaps: up / takeoff / landing'], ['flaps-down', 'Flaps: one step down'], ['flaps-up', 'Flaps: one step up'],
    ['gear-toggle', 'Landing gear: up / down'],
    ['transition', 'Tail-sitter: hover / forward flight'],
    ['store-release', 'Target range: release a store'],
  ];
  /* Actions for an axis bound as a slider rather than a switch: things the sim
     holds as a number between 0 and 1 anyway, which is how they are flown on a
     real radio - flaps on a side slider, a tail-sitter's transition on a lever,
     camera tilt on a pot. They are a separate list because they only make sense
     on an analog channel, and the rest only make sense on a switch. */
  const AN_ACTIONS = [
    ['', 'No action'],
    ['an-flaps', 'Flaps: up ↔ full'],
    ['an-transition', 'Tail-sitter: hover ↔ forward flight'],
    ['an-cam', 'FPV camera tilt: down ↔ up'],
  ];
  const REPEATS = new Set(['trim-e-up', 'trim-e-down', 'trim-a-left', 'trim-a-right', 'trim-r-left', 'trim-r-right', 'tilt-up', 'tilt-down']);
  const AXES = [['thr', 'Throttle'], ['a', 'Roll'], ['e', 'Pitch'], ['r', 'Yaw']];
  let uidN = 0;
  const uid = () => 'c' + Date.now().toString(36) + (uidN++).toString(36);
  const shortName = (id) => (id || '').replace(/\s*\(.*?\)\s*/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Controller';
  const devName = (dev) => { const m = /#(\d+)$/.exec(dev); return shortName(m ? dev.slice(0, m.index) : dev) + (m ? ` #${m[1]}` : ''); };
  function migrateV1(m) { // v1 stored one radio: { id, thr, a, e, r, sw: { reset, view, mode } }
    const out = { axes: {}, channels: [] };
    if (!m || !m.id) return out;
    for (const [k] of AXES) if (m[k]) out.axes[k] = Object.assign({ dev: m.id }, m[k]);
    for (const [k, sw] of Object.entries(m.sw || {})) {
      if (!sw) continue;
      const action = k === 'mode' ? (sw.type === 'axis' ? 'stab-hold' : 'stab-toggle') : k === 'view' ? 'view-cycle' : 'reset';
      out.channels.push(sw.type === 'button'
        ? { id: uid(), dev: m.id, kind: 'button', i: sw.i, name: '', action }
        : { id: uid(), dev: m.id, kind: 'axisDir', i: sw.i, dir: sw.dir, th: sw.th, name: '', action });
    }
    return out;
  }
  // Profiles: one per controller (a HOTAS, a transmitter …). Each holds that controller's axis
  // mapping, named buttons and actions, and its own rates & expo. A device belongs to one profile;
  // plugging a device in makes its profile active.
  function newProfile(name, devs) { return { id: uid(), name, devs: devs || [], axes: {}, channels: [], rates: null, expo: null }; }
  let IN = load(IKEY);
  if (!IN || !Array.isArray(IN.profiles)) {
    IN = { profiles: [], last: null };
    const old = migrateV1(load(RKEY)); // keep a setup made with the first release
    const devs = [...new Set([...old.channels.map((c) => c.dev), ...Object.values(old.axes).map((r) => r.dev)])];
    if (devs.length) { const p = newProfile(shortName(devs[0]), devs); p.axes = old.axes; p.channels = old.channels; IN.profiles.push(p); IN.last = p.id; }
    store(IKEY, IN);
  }
  const saveIN = () => store(IKEY, IN);
  const EMPTY = { id: '', name: 'No controller', devs: [], axes: {}, channels: [], rates: null, expo: null };
  let activePid = IN.last;
  const prof = () => IN.profiles.find((p) => p.id === activePid) || EMPTY;
  const profileOf = (dev) => IN.profiles.find((p) => p.devs.includes(dev));
  function setActive(pid) {
    if (pid === activePid) return;
    activePid = pid; IN.last = pid; saveIN(); chPrev.clear();
    const p = prof();
    if (p !== EMPTY && !wiz.open) flash(`PROFILE ${p.name.toUpperCase()}`);
    refreshCtlStatus(); syncSheet();
    if (ctl.open) renderCtl();
  }

  /* ---- stick modes ---------------------------------------------------------------
     What each stick does, for the keyboard and the touch sticks: its up-down axis,
     then its left-right one. The keyboard is the same two sticks, WASD the left
     and the arrows the right. Mode 3 is Mode 2 the other way round: pitch and roll
     under the left thumb, throttle and yaw under the right. A radio needs none of
     this, because the setup wizard maps its channels whatever mode it is in.
     Pure, so test/input_test.js can lift it out of this file verbatim.   */
  const STICK_MODES = {
    '2': { L: ['thr', 'r'], R: ['e', 'a'] },
    '1': { L: ['e', 'r'], R: ['thr', 'a'] },
    '3': { L: ['e', 'a'], R: ['thr', 'r'] },
  };
  const sticksFor = (mode) => STICK_MODES[mode] || STICK_MODES['2'];
  const throttleStick = (mode) => (sticksFor(mode).L[0] === 'thr' ? 'L' : 'R');
  const STICK_KEYS = { L: { up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD' }, R: { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' } };
  // each axis's keys: the up and down, or the left and right, of the stick it is on
  function axisKeys(mode) {
    const k = {};
    for (const side of ['L', 'R']) for (const ax of sticksFor(mode)[side]) k[ax] = STICK_KEYS[side];
    return k;
  }
  // the four axes from the two touch sticks, each { x, y } in -1..1 with y down: the
  // throttle reads 0 with its stick at the bottom, and a pitch stick pulled back is +e
  function touchAxes(mode, L, R) {
    const sm = sticksFor(mode), v = {};
    for (const [side, t] of [['L', L], ['R', R]]) {
      const [ud, lr] = sm[side];
      v[ud] = ud === 'thr' ? Math.min(1, Math.max(0, (1 - t.y) / 2)) : t.y;
      v[lr] = t.x;
    }
    return v;
  }
  /* ---- end stick modes ---- */

  const K = new Set();
  const kb = { thr: 0, a: 0, e: 0, r: 0 };
  const tch = { L: { x: 0, y: 0, id: null }, R: { x: 0, y: 0, id: null } }; // homeSticks() puts the throttle at idle
  const inp = { thr: 0, a: 0, e: 0, r: 0 };
  let src = 'keys';
  const coarse = matchMedia('(pointer: coarse)').matches;
  let sticksShown = false;
  let pads = new Map(), padBlocked = false, padSig = null;
  const axesPrev = new Map();

  const devKey = (dev, i) => `${dev}|${i}`;
  const btnOn = (b) => !!(b && (b.pressed || b.value > 0.5));
  const isFlightAxis = (dev, i) => AXES.some(([k]) => prof().axes[k] && prof().axes[k].dev === dev && prof().axes[k].i === i);
  const hasAxes = () => AXES.some(([k]) => prof().axes[k] && pads.has(prof().axes[k].dev));
  const profPads = () => [...pads].filter(([dev]) => prof().devs.includes(dev));

  function scanPads() {
    let list = [];
    try { list = navigator.getGamepads ? Array.from(navigator.getGamepads()) : []; } catch (e) { padBlocked = true; }
    const m = new Map(), seen = {};
    for (const p of list) {
      if (!p || !p.connected) continue;
      seen[p.id] = (seen[p.id] || 0) + 1;
      m.set(seen[p.id] > 1 ? `${p.id}#${seen[p.id]}` : p.id, p);
    }
    const before = pads;
    pads = m;
    const sig = [...m.keys()].join('\n');
    if (sig === padSig) return;
    if (padSig !== null) {
      const added = [...m.keys()].filter((k) => !before.has(k)), gone = [...before.keys()].filter((k) => !m.has(k));
      if (added.length && !wiz.open) toast(`Connected: ${added.map(devName).join(', ')}${hasAxes() ? '' : '. Open Controls & buttons to map the sticks.'}`);
      if (gone.length) toast(`Disconnected: ${gone.map(devName).join(', ')}`);
      if (!m.size && src === 'radio') src = 'keys';
    }
    padSig = sig;
    // every connected device belongs to a profile; a newly plugged-in device makes its profile active
    const fresh = [...m.keys()].filter((k) => !before.has(k));
    for (const dev of m.keys()) if (!profileOf(dev)) { const p = newProfile(devName(dev), [dev]); IN.profiles.push(p); saveIN(); }
    const cur = IN.profiles.find((p) => p.id === activePid);
    const curLive = cur && cur.devs.some((d) => m.has(d));
    if (fresh.length) setActive(profileOf(fresh[fresh.length - 1]).id);
    else if (!curLive && m.size) setActive(profileOf([...m.keys()][0]).id);
    ensureChannels();
    refreshCtlStatus();
    if (ctl.open) renderCtl();
  }
  // one channel per physical button on every connected device
  function ensureChannels() {
    let added = false;
    for (const [dev, p] of pads) {
      const P = profileOf(dev);
      if (!P) continue;
      for (let i = 0; i < p.buttons.length; i++)
        if (!P.channels.some((c) => c.dev === dev && c.kind === 'button' && c.i === i)) { P.channels.push({ id: uid(), dev, kind: 'button', i, name: '', action: '' }); added = true; }
      if (added) P.channels.sort((a, b) => (a.dev === b.dev ? (a.kind === b.kind ? a.i - b.i || (a.v || 0) - (b.v || 0) : a.kind === 'button' ? -1 : 1) : 0));
    }
    if (added) saveIN();
  }
  function chActive(ch) {
    const p = pads.get(ch.dev);
    if (!p) return false;
    if (ch.kind === 'button') return btnOn(p.buttons[ch.i]);
    const v = p.axes[ch.i];
    if (v === undefined) return false;
    if (ch.kind === 'axisAn') return chValue(ch) > 0.02;   // the LED only says it is off the stop
    if (ch.kind === 'axisDir') return ch.dir > 0 ? v > ch.th : v < ch.th;
    return Math.abs(v - ch.v) < 0.12; // hat position or other discrete axis value
  }
  /* ---- slider calibration -----------------------------------------------------
     An axis bound as a slider, read 0…1 across the travel it was calibrated over.

     A radio's slider does not necessarily reach the ends of its axis, and one
     wired backwards reads high at the bottom, so the travel is taken as seen
     rather than assumed: the sim watches the axis while the Controls panel is
     open and anCal turns the sweep it saw, plus where the slider is sitting now,
     into the lo and hi anValue works between. Whichever end it is resting at
     becomes lo, so a slider left alone reads 0 and nothing moves on its own.

     AN_MIN is how much of a sweep counts as a calibration: less than a third of
     the axis is more likely a stick being nudged than a slider being swept.

     These three are pure so test/input_test.js can lift them out of this file.  */
  const AN_MIN = 0.3;
  const anValue = (v, lo, hi) => { const x = (v - lo) / (hi - lo || 1); return x < 0 ? 0 : x > 1 ? 1 : x; };
  const anSwept = (seen) => !!seen && seen.hi - seen.lo >= AN_MIN;
  const anCal = (seen, now) => (Math.abs(now - seen.lo) <= Math.abs(now - seen.hi) ? { lo: seen.lo, hi: seen.hi } : { lo: seen.hi, hi: seen.lo });
  /* ---- end slider calibration ---- */
  function chValue(ch) {
    const p = pads.get(ch.dev);
    if (!p) return null;
    const v = p.axes[ch.i];
    if (v === undefined) return null;
    return anValue(v, ch.lo, ch.hi);
  }
  /* What an axis is already doing, in the profile that owns the device: the name
     of the flight axis it flies, 'slider' if it is bound as one, or '' if it is
     free for a switch position to be found on. */
  function axisRole(dev, i) {
    const P = profileOf(dev);
    if (!P) return '';
    for (const [k, lab] of AXES) if (P.axes[k] && P.axes[k].dev === dev && P.axes[k].i === i) return lab;
    return P.channels.some((c) => c.kind === 'axisAn' && c.dev === dev && c.i === i) ? 'slider' : '';
  }
  const POV = { '-7': '↑', '-5': '↗', '-3': '→', '-1': '↘', 1: '↓', 3: '↙', 5: '←', 7: '↖' };
  function chLabel(ch) {
    if (ch.kind === 'button') return `Button ${ch.i + 1}`;
    if (ch.kind === 'axisAn') return `Axis ${ch.i} slider${ch.hi < ch.lo ? ' (reversed)' : ''}`;
    if (ch.kind === 'axisDir') return `Axis ${ch.i} ${ch.dir > 0 ? '+' : '−'}`;
    // Name the position, so three rows from one 3-position switch are told apart.
    // The ends and the middle are checked first: those are where a switch sits, and
    // a hat's diagonals are the only values that belong to a hat alone.
    const pos = Math.abs(ch.v) < 0.12 ? 'middle' : Math.abs(ch.v - 1) < 0.12 ? 'high' : Math.abs(ch.v + 1) < 0.12 ? 'low' : POV[Math.round(ch.v * 7)] ? 'hat ' + POV[Math.round(ch.v * 7)] : '';
    return `Axis ${ch.i} = ${ch.v.toFixed(2)}${pos ? ' (' + pos + ')' : ''}`;
  }
  const chTitle = (ch) => ch.name || chLabel(ch);

  // flight axes, calibrated
  /* Reversing, by hand. Learn and the guided setup take each direction from which
     way you pushed, so pushing the wrong way, or flying unmapped on the guess
     below, leaves an axis backwards. P.rev[k] flips it afterwards. It sits apart
     from the mapping so it works with no mapping at all, and whatever learns an
     axis afresh clears it. A throttle whose device is missing still reads idle:
     reversing must never turn "nothing there" into full power. */
  const isRev = (P, k) => !!(P.rev && P.rev[k]);
  function setRev(P, k, on) { P.rev = Object.assign({}, P.rev, { [k]: !!on }); }
  const revButtons = (P) => AXES.map(([k, lab]) => `<button type="button" class="btn small" data-rev="${k}" aria-pressed="${isRev(P, k)}"${P === EMPTY ? ' disabled' : ''}>${lab}</button>`).join('');
  function syncRev(box, P) { box.querySelectorAll('[data-rev]').forEach((b) => { b.setAttribute('aria-pressed', String(isRev(P, b.dataset.rev))); b.disabled = P === EMPTY; }); }
  function flipRev(k) {
    const P = prof();
    if (P === EMPTY) return;
    setRev(P, k, !isRev(P, k)); saveIN(); refreshCtlStatus();
    toast(`${AXES.find(([x]) => x === k)[1]} ${isRev(P, k) ? 'reversed' : 'back to normal'}`);
  }
  function sticksFrom(axes, P) {
    const val = (ref) => { const p = ref && pads.get(ref.dev); return p ? p.axes[ref.i] : undefined; };
    const stick = (ref) => { const v0 = val(ref); if (v0 === undefined) return 0; let v = ((v0 - ref.c) * ref.s) / ref.k; if (Math.abs(v) < 0.01) v = 0; return clamp(v, -1, 1); };
    const sg = (k) => (isRev(P, k) ? -1 : 1);
    const t = axes.thr, tv = val(t);
    const thr = tv === undefined ? 0 : clamp((tv - t.lo) / (t.hi - t.lo), 0, 1);
    return { thr: tv !== undefined && isRev(P, 'thr') ? 1 - thr : thr, a: sg('a') * stick(axes.a), e: sg('e') * stick(axes.e), r: sg('r') * stick(axes.r) };
  }
  function readSticks() {
    if (hasAxes()) return sticksFrom(prof().axes, prof());
    const first = profPads()[0] || [...pads][0];
    const p = first && first[1];
    if (!p || p.axes.length < 2) return null;
    const ax = p.axes, P = prof();
    const rv = (v) => { for (const k of ['a', 'e', 'r']) if (isRev(P, k)) v[k] = -v[k]; if (isRev(P, 'thr')) v.thr = 1 - v.thr; return v; };
    if (p.mapping === 'standard') return rv({ thr: p.buttons[7] ? p.buttons[7].value : 0, a: ax[2] || 0, e: ax[3] || 0, r: ax[0] || 0 });
    // not mapped yet: guess AETR (typical transmitter channel order)
    return rv({ thr: clamp(((ax[2] || 0) + 1) / 2, 0, 1), a: ax[0] || 0, e: -(ax[1] || 0), r: ax[3] || 0 });
  }

  /* ---------- actions ---------- */
  let cutOn = false, cutHeld = false;
  /* Throttle hold, from wherever it came. A lesson can also fail the rotor drive
     on you: a task with `cut` set holds it for as long as that task is live, and
     the reason the lesson does it rather than asking you to press H is that a
     real failure does not wait until you are ready either. */
  const tutCut = () => !!(tut.run && !tut.run.done && !tut.run.failed && (TUT.taskOf(tut.run) || {}).cut);
  const holdNow = () => cutOn || cutHeld || tutCut();
  let osdFlash = { text: '', t: 0 };
  const flash = (text) => { osdFlash = { text, t: 1.6 }; };
  if (!S.trim || typeof S.trim !== 'object') S.trim = {};
  const userTrim = () => (S.trim[AC.id] = Object.assign({ a: 0, e: 0, r: 0 }, S.trim[AC.id]));
  function trimStep(ax, dir) {
    const t = userTrim();
    t[ax] = clamp(Math.round((t[ax] + dir * 0.01) * 1000) / 1000, -0.25, 0.25);
    saveS();
    flash(`TRIM ${{ a: 'AIL', e: 'ELE', r: 'RUD' }[ax]} ${t[ax] > 0 ? '+' : ''}${Math.round(t[ax] * 100)}`);
  }
  /* The camera-tilt buttons. A tail-sitter has two angles rather than one, so the
     buttons move whichever end of the transition it is currently nearer: hovering,
     they set the hover angle; once it is over, the forward-flight one. */
  function camNudge(d) {
    if (!VTOL(AC)) { S.tilt[AC.id] = clamp(tiltOf() + d, -20, 50); saveS(); flash(`CAM TILT ${S.tilt[AC.id]}°`); return; }
    const end = (st.fwd || 0) > 0.5 ? 'fwd' : 'hover';
    setCamPair(end, camPair(AC)[end] + d);
    saveS(); syncSheet();
    const v = camPair(AC)[end];
    flash(`CAM ${end === 'hover' ? 'HOVER' : 'FWD'} ${v > 0 ? '+' : ''}${v}°`);
  }
  function fire(a) {
    switch (a) {
      case 'reset': doReset(); break;
      case 'pause': togglePause(); break;
      case 'view-cycle': cycleView(); break;
      case 'view-los': setView('los'); break;
      case 'view-fpv': setView('fpv'); break;
      case 'view-split': setView('split'); break;
      case 'stab-toggle': setMode(S.mode === 'stab' ? 'manual' : 'stab'); break;
      case 'mode-cycle': cycleMode(); break;
      case 'mode-manual': setMode('manual'); break;
      case 'mode-horizon': setMode('horizon'); break;
      case 'mode-trainer': setMode('trainer'); break;
      case 'mode-stab': setMode('stab'); break;
      case 'mode-althold': setAp('althold'); break;
      case 'mode-loiter': setAp('loiter'); break;
      case 'mode-rtl': setAp('rtl'); break;
      case 'cut-toggle': cutOn = !cutOn; flash(`${HOLD_LABEL(AC)} ${cutOn ? 'ON' : 'OFF'}`); break;
      case 'curve-toggle': setCurve(S.curve === '3d' ? 'normal' : '3d'); break;
      case 'launch': if (st.held && armed) { FL.launch(st); timerOn = true; } break;
      case 'trim-e-up': trimStep('e', 1); break;
      case 'trim-e-down': trimStep('e', -1); break;
      case 'trim-a-left': trimStep('a', -1); break;
      case 'trim-a-right': trimStep('a', 1); break;
      case 'trim-r-left': trimStep('r', -1); break;
      case 'trim-r-right': trimStep('r', 1); break;
      case 'trim-reset': S.trim[AC.id] = { a: 0, e: 0, r: 0 }; saveS(); flash('TRIMS RESET'); break;
      case 'tilt-up': camNudge(2); break;
      case 'tilt-down': camNudge(-2); break;
      case 'aircraft-cycle': cycleAircraft(); break;
      case 'zoom-cycle': S.losZoom = { off: 'mild', mild: 'strong', strong: 'off' }[S.losZoom] || 'mild'; saveS(); flash(`LOS ZOOM ${S.losZoom.toUpperCase()}`); break;
      case 'osd-cycle': S.osd = { full: 'min', min: 'off', off: 'full' }[S.osd] || 'full'; saveS(); break;
      case 'stallcue-toggle': S.stallCue = !S.stallCue; saveS(); flash(`STALL INDICATOR ${S.stallCue ? 'ON' : 'OFF'}`); break;
      case 'eng-toggle': S.eng = !S.eng; saveS(); break;
      case 'start-cycle': cycleStart(); break;
      case 'flaps-cycle': setFlaps(flapSet >= 1 ? 0 : flapSet + 0.5); break;
      case 'flaps-down': setFlaps(flapSet + 0.5); break;
      case 'flaps-up': setFlaps(flapSet - 0.5); break;
      case 'gear-toggle': toggleGear(); break;
      case 'transition': toggleTransition(); break;
      case 'store-release': releaseStore(); break;
    }
    syncSheet();
  }
  const chPrev = new Map(), repeatT = new Map();
  let anCam = null; // an axis flying the camera tilt, 0…1, or null if nothing is
  function processChannels(dt) {
    let cut = false;
    const an = { flaps: null, fwd: null, cam: null };
    for (const ch of prof().channels) {
      if (!ch.action || !pads.has(ch.dev)) continue;
      /* A slider is read, not edged: whatever it is sitting at is the command.
         It wins over the button that steps the same thing, because a lever at
         half flap and a sim at full flap is the sort of disagreement that ends
         in a tree. */
      if (ch.kind === 'axisAn') {
        const v = chValue(ch);
        if (v !== null) {
          if (ch.action === 'an-flaps') an.flaps = v;
          else if (ch.action === 'an-transition') an.fwd = v;
          else if (ch.action === 'an-cam') an.cam = v;
        }
        continue;
      }
      const on = chActive(ch), was = chPrev.get(ch.id);
      chPrev.set(ch.id, on);
      if (ch.action === 'cut-hold') { cut = cut || on; continue; }
      if (ch.action === 'stab-hold') { if (was === undefined ? on : on !== was) setMode(on ? 'stab' : 'manual'); continue; }
      if (ch.action === 'curve-3d-hold') { if (was === undefined ? on : on !== was) setCurve(on ? '3d' : 'normal'); continue; }
      if (was === undefined) continue; // no edge on first sight
      if (on && !was) { fire(ch.action); repeatT.set(ch.id, 0.45); }
      else if (on && REPEATS.has(ch.action)) {
        let t = (repeatT.get(ch.id) || 0) - dt;
        if (t <= 0) { fire(ch.action); t = 0.12; }
        repeatT.set(ch.id, t);
      }
    }
    cutHeld = cut;
    if (an.flaps !== null && hasFlaps()) flapSet = clamp(an.flaps, 0, 1);
    if (an.fwd !== null && isVtol()) fwdCmd = clamp(an.fwd, 0, 1);
    anCam = an.cam;
  }

  function pollInput(dt) {
    scanPads();
    let moved = false;
    for (const [dev, p] of pads) {
      const prev = axesPrev.get(dev), own = profileOf(dev), mine = own && own.id === activePid;
      const mappedOnly = own && AXES.some(([k]) => own.axes[k] && own.axes[k].dev === dev);
      let mv = false;
      if (prev) for (let i = 0; i < p.axes.length; i++) if ((!mappedOnly || AXES.some(([k]) => own.axes[k] && own.axes[k].dev === dev && own.axes[k].i === i)) && Math.abs(p.axes[i] - prev[i]) > 0.03) mv = true;
      axesPrev.set(dev, Array.from(p.axes));
      if (mv && !mine && own && !wiz.open && !ctl.open) setActive(own.id); // grabbed the other controller
      moved = moved || mv;
    }
    if (moved && !wiz.open && !ctl.open) src = 'radio';
    if (!wiz.open) scanAxisSwitches(dt);
    if (!wiz.open && !ctl.open) processChannels(dt); else chPrev.clear();

    // keyboard: WASD is the left stick and the arrows the right, in whichever stick mode
    const ks = axisKeys(S.stickMode);
    const slew = (x, t) => (t === 0 ? (Math.abs(x) < 6 * dt ? 0 : x - Math.sign(x) * 6 * dt) : clamp(x + Math.sign(t - x) * Math.min(Math.abs(t - x), 3 * dt), -1, 1));
    if (K.has(ks.thr.up)) kb.thr = Math.min(1, kb.thr + 0.9 * dt);
    if (K.has(ks.thr.down)) kb.thr = Math.max(0, kb.thr - 0.9 * dt);
    kb.a = slew(kb.a, (K.has(ks.a.right) ? 1 : 0) - (K.has(ks.a.left) ? 1 : 0));
    kb.e = slew(kb.e, (K.has(ks.e.down) ? 1 : 0) - (K.has(ks.e.up) ? 1 : 0));
    kb.r = slew(kb.r, (K.has(ks.r.right) ? 1 : 0) - (K.has(ks.r.left) ? 1 : 0));

    let v = src === 'radio' ? readSticks() : null;
    if (!v && src === 'touch') v = touchAxes(S.stickMode, tch.L, tch.R);
    if (!v) v = kb;
    inp.thr = v.thr; inp.a = v.a; inp.e = v.e; inp.r = v.r;
  }

  addEventListener('keydown', (e) => {
    if (e.target && e.target.closest && e.target.closest('input, select, textarea')) return;
    const c = e.code;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(c)) e.preventDefault();
    if (!K.has(c)) {
      if (!$('#welcome').hidden) { if (c === 'Enter' || c === 'Space') { fly(); return; } }
      if (c === 'Escape') { if (ctl.open) closeCtl(); else if (sheetOpen()) closeSheet(); else if (wiz.open) closeWizard(); }
      if (!wiz.open && !sheetOpen() && !ctl.open) {
        if (c === 'KeyR') doReset();
        else if (c === 'KeyV') cycleView();
        else if (c === 'KeyM') cycleMode();
        else if (c === 'KeyP' || c === 'Space') togglePause();
        else if (c === 'KeyF') toggleFull();
        else if (c === 'KeyL' && st.held && armed) { FL.launch(st); timerOn = true; }
        else if (c === 'KeyH') fire('cut-toggle');
        else if (c === 'KeyJ') fire('mode-althold');
        else if (c === 'KeyK') fire('mode-loiter');
        else if (c === 'KeyG') fire('mode-rtl');
        else if (c === 'KeyI') fire('curve-toggle');
        else if (c === 'KeyC') fire('flaps-cycle');
        else if (c === 'KeyB') standHere();
        else if (c === 'KeyU') fire('gear-toggle');
        else if (c === 'KeyN') releaseStore();
        else if (c === 'KeyT') fire('transition');
        else if (c === 'Digit1') setView('los'); else if (c === 'Digit2') setView('fpv'); else if (c === 'Digit3') setView('split');
      }
    }
    K.add(c);
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(c)) src = 'keys';
    unlockAudio();
  });
  addEventListener('keyup', (e) => K.delete(e.code));
  addEventListener('blur', () => K.clear());

  // touch sticks
  function setupStick(el, side) {
    const knob = el.querySelector('.knob'), t = tch[side];
    const draw = () => { knob.style.transform = `translate(${t.x * 41}px, ${t.y * 41}px)`; };
    const move = (e) => { const r = el.getBoundingClientRect(); t.x = clamp(((e.clientX - r.left) / r.width) * 2 - 1, -1, 1); t.y = clamp(((e.clientY - r.top) / r.height) * 2 - 1, -1, 1); draw(); };
    el.addEventListener('pointerdown', (e) => { t.id = e.pointerId; try { el.setPointerCapture(e.pointerId); } catch (_) { /* old browser */ } move(e); src = 'touch'; e.preventDefault(); unlockAudio(); });
    el.addEventListener('pointermove', (e) => { if (e.pointerId === t.id) move(e); });
    const end = (e) => {
      if (e.pointerId !== t.id) return;
      t.id = null; t.x = 0;
      if (side !== throttleStick(S.stickMode)) t.y = 0; // the throttle stays where you leave it
      draw();
    };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    t.draw = draw; draw();
  }
  setupStick($('#stickL'), 'L'); setupStick($('#stickR'), 'R');
  // throttle at idle on whichever stick carries it in this mode, everything else centred
  function homeSticks() {
    const thr = throttleStick(S.stickMode);
    for (const side of ['L', 'R']) { const t = tch[side]; t.x = 0; t.y = side === thr ? 1 : 0; t.draw(); }
  }
  homeSticks();
  const AXIS_NAME = Object.fromEntries(AXES);
  function refreshTouch() {
    const show = S.touch === 'on' || (S.touch === 'auto' && coarse && src !== 'radio');
    $('#stickL').hidden = $('#stickR').hidden = !show;
    sticksShown = show;
    const sm = sticksFor(S.stickMode);
    $('#stickL').dataset.label = sm.L.map((k) => AXIS_NAME[k]).join(' · ');
    $('#stickR').dataset.label = sm.R.map((k) => AXIS_NAME[k]).join(' · ');
  }
  // the stick mode in words, for its setting and for the keyboard line on the welcome card
  function stickHelp() {
    const [l, r] = ['L', 'R'].map((side) => sticksFor(S.stickMode)[side].map((k) => AXIS_NAME[k].toLowerCase()).join(' and '));
    return `Left stick ${l}, right stick ${r}, and the keys the same: WASD is the left stick and the arrows the right. With a radio the setup wizard maps channels, so this only affects keys and touch.`;
  }
  function refreshWelcomeKeys() {
    const word = { thr: 'throttle', e: 'pitch', a: 'roll', r: 'rudder' }, [l, r] = ['L', 'R'].map((side) => sticksFor(S.stickMode)[side].map((k) => word[k]));
    $('#wKeys').innerHTML = `<kbd>W</kbd><kbd>S</kbd> ${l[0]} · <kbd>A</kbd><kbd>D</kbd> ${l[1]} · arrows ${r[0]} &amp; ${r[1]} · <kbd>R</kbd> reset · <kbd>V</kbd> view · <kbd>M</kbd> mode`;
  }
  refreshWelcomeKeys();

  /* ---------- detection helpers shared by the guided setup and the controls panel ---------- */
  function snapshot() {
    const s = new Map();
    for (const [dev, p] of pads) s.set(dev, { axes: Array.from(p.axes), btn: p.buttons.map(btnOn) });
    return s;
  }
  // true once every axis on every device has stayed within `tol` for `need` seconds
  function stillness(state, dt, need, tol = 0.03) {
    const now = snapshot();
    let still = !!state.last && now.size === state.last.size;
    if (still) for (const [dev, s] of now) { const l = state.last.get(dev); if (!l || s.axes.some((v, i) => Math.abs(v - l.axes[i]) > tol)) { still = false; break; } }
    state.t = still ? state.t + dt : 0;
    state.last = now;
    return { done: state.t >= need, progress: Math.min(1, state.t / need), snap: now };
  }
  // the axis (on any device) that has moved more than 0.5 from `base` and been held there for `need` s
  function detectAxis(d, dt, need) {
    let best = null, dmax = 0;
    for (const [dev, p] of pads) {
      const b = d.base.get(dev);
      if (!b) continue;
      for (let i = 0; i < p.axes.length; i++) {
        if (d.skip && d.skip(dev, i)) continue;
        const dv = Math.abs(p.axes[i] - b.axes[i]);
        if (dv > dmax) { dmax = dv; best = devKey(dev, i); }
      }
    }
    if (dmax > 0.5 && best === d.cand) d.hold += dt; else { d.hold = 0; d.cand = dmax > 0.5 ? best : null; d.ext = 0; }
    if (!d.cand) return { progress: 0 };
    const j = d.cand.lastIndexOf('|'), dev = d.cand.slice(0, j), i = +d.cand.slice(j + 1);
    const base = d.base.get(dev).axes[i], val = pads.get(dev).axes[i];
    d.ext = Math.max(d.ext, Math.abs(val - base));
    return d.hold >= need ? { done: true, dev, i, base, val, ext: d.ext } : { progress: d.hold / need };
  }
  function detectButton(base) {
    for (const [dev, p] of pads) {
      const b = base.get(dev);
      if (!b) continue;
      for (let i = 0; i < p.buttons.length; i++) if (btnOn(p.buttons[i]) && !b.btn[i]) return { dev, i };
    }
    return null;
  }
  function axisRef(key, hit) {
    if (key === 'thr') return { dev: hit.dev, i: hit.i, lo: hit.base, hi: hit.val };
    return { dev: hit.dev, i: hit.i, c: hit.base, s: Math.sign(hit.val - hit.base), k: Math.max(0.3, hit.ext) };
  }
  function findOrMakeChannel(m) {
    const P = profileOf(m.dev) || prof();
    let ch = P.channels.find((c) => c.dev === m.dev && c.kind === m.kind && c.i === m.i && (m.kind !== 'axisVal' || Math.abs(c.v - m.v) < 0.05) && (m.kind !== 'axisDir' || c.dir === m.dir));
    if (ch && m.kind === 'axisAn') { ch.lo = m.lo; ch.hi = m.hi; saveIN(); return ch; } // re-binding recalibrates it
    if (!ch) { ch = Object.assign({ id: uid(), name: '', action: '' }, m); P.channels.push(ch); saveIN(); }
    return ch;
  }

  /* ---------------------------------------------------------------- guided setup */
  const wiz = { open: false, step: 0, base: null, det: null, phase: 'detect', rel: null, still: {}, draft: null };
  const WSTEPS = [
    { id: 'connect', title: 'Connect your controller', text: 'Plug in by USB. A transmitter needs <b>Joystick (HID)</b> chosen on its USB prompt; a HOTAS or gamepad just works. If the stick and throttle are separate USB devices, plug in both. Then move a stick so Chrome sees it.' },
    { id: 'center', title: 'Centre the sticks', text: 'Let self-centring sticks rest in the middle and pull the <b>throttle all the way back</b> (idle). Keep everything still for a moment.' },
    { id: 'thr', title: 'Throttle', text: 'Push the <b>throttle all the way up / forward</b> and hold it there.', back: 'Now bring the throttle back to idle.' },
    { id: 'a', title: 'Roll', text: 'Push the stick <b>fully right</b> and hold.', back: 'Let it return to centre.' },
    { id: 'e', title: 'Pitch', text: 'Pull the stick <b>fully back</b> toward you (nose up) and hold.', back: 'Let it return to centre.' },
    { id: 'r', title: 'Yaw', text: 'Yaw <b>fully right</b> and hold: twist the stick, push the rudder rocker, or the radio’s rudder stick. On a wing with no rudder it steers nothing but costs nothing.', back: 'Let it return to centre.' },
    { id: 'reset', sw: true, action: 'reset', title: 'Reset button', text: 'Press the button (or flip the switch) you want for <b>reset</b>, or skip.', back: 'Let go.' },
    { id: 'view', sw: true, action: 'view-cycle', title: 'View button', text: 'Press a button for <b>changing view</b> (LOS → split → FPV), or skip.', back: 'Let go.' },
    { id: 'mode', sw: true, action: 'stab', title: 'Stabilised-mode switch', text: 'Press a button to <b>toggle stabilised mode</b>, or flip a switch whose flipped position should mean stabilised. Or skip.', back: 'Let go.' },
    { id: 'done', title: 'Check and save', text: 'Move the sticks. The bars should follow: throttle up = right, roll right = right, pitch back = right, yaw right = right. If one goes the wrong way, reverse it here. Every other button can be named and given a job in <b>Controls &amp; buttons</b>.' },
  ];
  function openWizard() {
    hide($('#welcome')); if (ctl.open) closeCtl(); if (sheetOpen()) closeSheet();
    wiz.open = true; wiz.step = 0; wiz.draft = { axes: {}, assign: [], rev: {} };
    show($('#wizard')); renderWizStep(); syncPause();
  }
  function closeWizard() { wiz.open = false; hide($('#wizard')); syncPause(); }
  function renderWizStep() {
    const s = WSTEPS[wiz.step];
    $('#wzStep').textContent = `Controller setup · ${wiz.step + 1} of ${WSTEPS.length}`;
    $('#wzTitle').textContent = s.title;
    $('#wzText').innerHTML = s.text;
    $('#wzSkip').hidden = !s.sw;
    $('#wzNext').hidden = !(s.id === 'connect' || s.id === 'done');
    $('#wzNext').textContent = s.id === 'done' ? 'Save' : 'Start';
    wiz.phase = 'detect'; wiz.still = {}; wiz.rel = null;
    $('#wzRev').hidden = s.id !== 'done';
    if (s.id === 'done') $('#wzRevBtns').innerHTML = revButtons(wiz.draft);
    if (wiz.base) {
      const used = new Set(Object.values(wiz.draft.axes).map((r) => devKey(r.dev, r.i)));
      wiz.det = { base: wiz.base, skip: (dev, i) => used.has(devKey(dev, i)), cand: null, hold: 0, ext: 0 };
    }
    $('#wzBar').style.width = '0%';
  }
  function nextWiz() { wiz.step++; if (wiz.step >= WSTEPS.length) return saveWizard(); renderWizStep(); }
  function saveWizard() {
    const used = Object.values(wiz.draft.axes).map((r) => r.dev).concat(wiz.draft.assign.map((a) => a.match.dev));
    const owner = used.length ? profileOf(used[0]) : null;
    if (owner) { setActive(owner.id); for (const d of used) if (!owner.devs.includes(d)) { const o = profileOf(d); if (o) o.devs = o.devs.filter((x) => x !== d); owner.devs.push(d); } }
    prof().axes = Object.assign({}, wiz.draft.axes);
    prof().rev = Object.assign({}, wiz.draft.rev);
    for (const a of wiz.draft.assign) findOrMakeChannel(a.match).action = a.action;
    saveIN(); src = 'radio'; chPrev.clear();
    closeWizard(); toast('Controller saved'); refreshCtlStatus();
  }
  function monitorHtml(roleOf) {
    if (!pads.size) return `<div class="row"><span>—</span><span style="grid-column: span 2">${padBlocked ? 'This view blocks game controllers. Open the page in its own Chrome tab.' : 'No controller seen yet. Plug in and move a stick.'}</span></div>`;
    let html = '';
    for (const [dev, p] of pads) {
      html += `<div class="row dev"><span style="grid-column: 1 / -1">${devName(dev)}</span></div>`;
      for (let i = 0; i < p.axes.length; i++) {
        const x = (p.axes[i] + 1) / 2, role = roleOf(dev, i);
        html += `<div class="row ${role ? 'on' : ''}"><span>A${i} <b>${role}</b></span><div class="bar"><span style="left:${Math.min(50, x * 100)}%;width:${Math.abs(x - 0.5) * 100}%"></span></div><span>${p.axes[i].toFixed(2)}</span></div>`;
      }
      const pressed = p.buttons.map((b, i) => (btnOn(b) ? i + 1 : 0)).filter(Boolean);
      html += `<div class="row"><span>Btns</span><span style="grid-column: span 2">${pressed.length ? 'pressed: ' + pressed.join(', ') : 'none pressed'} (${p.buttons.length} total)</span></div>`;
    }
    return html;
  }
  function wizTick(dt) {
    const s = WSTEPS[wiz.step];
    const roleOf = (dev, i) => { for (const [k, lab] of AXES) { const r = wiz.draft.axes[k]; if (r && r.dev === dev && r.i === i) return lab.toUpperCase(); } return ''; };
    if (s.id === 'done') {
      const v = sticksFrom(wiz.draft.axes, wiz.draft);
      $('#wzMon').innerHTML = AXES.map(([k, lab]) => {
        const x = k === 'thr' ? v.thr : (v[k] + 1) / 2;
        return `<div class="row on"><b>${lab.toUpperCase()}</b><div class="bar ${k === 'thr' ? 'thr' : ''}"><span style="left:${k === 'thr' ? 0 : Math.min(50, x * 100)}%;width:${k === 'thr' ? x * 100 : Math.abs(x - 0.5) * 100}%"></span></div><span>${Math.round((k === 'thr' ? v.thr : v[k]) * 100)}%</span></div>`;
      }).join('');
      return;
    }
    $('#wzMon').innerHTML = monitorHtml(roleOf);
    if (s.id === 'connect') { $('#wzNext').disabled = !pads.size; return; }
    if (!pads.size) return;
    if (s.id === 'center') {
      const r = stillness(wiz.still, dt, 1.2);
      $('#wzBar').style.width = `${r.progress * 100}%`;
      if (r.done) { wiz.base = r.snap; nextWiz(); }
      return;
    }
    if (wiz.phase === 'detect') {
      if (s.sw) {
        const b = detectButton(wiz.base);
        if (b) {
          wiz.draft.assign.push({ match: { dev: b.dev, kind: 'button', i: b.i }, action: s.action === 'stab' ? 'stab-toggle' : s.action });
          wiz.phase = 'release'; wiz.rel = { btn: b }; $('#wzText').innerHTML = s.back; return;
        }
      }
      const hit = detectAxis(wiz.det, dt, s.sw ? 0.25 : 0.45);
      $('#wzBar').style.width = `${(hit.progress || (hit.done ? 1 : 0)) * 100}%`;
      if (!hit.done) return;
      if (s.sw) {
        const d = hit.val - hit.base;
        wiz.draft.assign.push({ match: { dev: hit.dev, kind: 'axisDir', i: hit.i, dir: Math.sign(d), th: hit.base + d / 2 }, action: s.action === 'stab' ? 'stab-hold' : s.action });
      } else wiz.draft.axes[s.id] = axisRef(s.id, hit);
      wiz.phase = 'release'; wiz.rel = { dev: hit.dev, i: hit.i, base: hit.base };
      $('#wzText').innerHTML = s.back || 'Let go.';
    } else if (wiz.phase === 'release') {
      const r = wiz.rel;
      const p = pads.get(r.btn ? r.btn.dev : r.dev);
      const done = !p || (r.btn ? !btnOn(p.buttons[r.btn.i]) : Math.abs(p.axes[r.i] - r.base) < 0.2);
      if (done) nextWiz();
    }
  }
  $('#wzNext').addEventListener('click', () => { const s = WSTEPS[wiz.step]; if (s.id === 'done') saveWizard(); else if (s.id === 'connect') nextWiz(); });
  $('#wzSkip').addEventListener('click', () => nextWiz());
  $('#wzCancel').addEventListener('click', closeWizard);
  $('#wzRevBtns').addEventListener('click', (e) => {
    const b = e.target.closest('[data-rev]');
    if (b) { setRev(wiz.draft, b.dataset.rev, !isRev(wiz.draft, b.dataset.rev)); syncRev($('#wzRevBtns'), wiz.draft); }
  });

  /* ---------------------------------------------------------------- controls & buttons panel */
  const ctl = { open: false, rec: false, learn: null, sel: null, rows: new Map(), axisRows: new Map(), prevBtn: new Map(), recent: [],
    mon: [], monBtn: [], axSeen: new Map() }; // the live monitor's rows, and the travel each axis has been seen over
  const LEARN_TEXT = { thr: ['Pull the throttle to idle and hold still…', 'Now push the throttle to full and hold.'], a: ['Let the stick centre…', 'Push the stick fully right and hold.'], e: ['Let the stick centre…', 'Pull the stick fully back and hold.'], r: ['Let the stick centre…', 'Yaw fully right and hold.'] };
  function openCtl() {
    hide($('#welcome')); if (sheetOpen()) closeSheet();
    ctl.open = true; ctl.rec = false; ctl.learn = null; ctl.sel = null; ctl.recent = [];
    show($('#ctl')); renderCtl(); syncPause();
  }
  function closeCtl() { ctl.open = false; ctl.rec = false; ctl.learn = null; hide($('#ctl')); syncPause(); refreshCtlStatus(); }
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /* Hand a chat prompt to the clipboard (src/prompts.js). The modern
     clipboard API wants a secure context and a user gesture, and it has
     neither inside the claude.ai artifact frame, so there is a fallback that
     selects the text in an off-screen box and lets execCommand copy it. If
     even that is refused, the text goes on screen to be copied by hand —
     better than a button that silently does nothing. */
  function copyPrompt(text, what) {
    const done = () => toast(`The ${what} prompt is on the clipboard — paste it into a chat`);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, () => fallback());
      return;
    }
    fallback();
    function fallback() {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;top:-1000px;left:0;opacity:0';
        document.body.appendChild(ta);
        ta.select(); ta.setSelectionRange(0, text.length);
        const okc = document.execCommand && document.execCommand('copy');
        ta.remove();
        if (okc) return done();
      } catch (e) { /* fall through */ }
      promptBox(text, what);
    }
  }
  // last resort: put it on screen, selected, so it can be copied by hand
  function promptBox(text, what) {
    const el = $('#promptBox');
    $('#promptTitle').textContent = `The ${what} prompt`;
    const ta = $('#promptText');
    ta.value = text;
    show(el);
    ta.focus(); ta.select();
  }
  const actionOptions = (cur, kind) => (kind === 'axisAn' ? AN_ACTIONS : ACTIONS).map(([v, l]) => `<option value="${v}"${v === (cur || '') ? ' selected' : ''}>${esc(l)}</option>`).join('');
  const knownDevices = () => prof().devs.slice();
  function moveDevice(dev, to) {
    const from = profileOf(dev);
    if (from === to) return;
    if (from) {
      from.devs = from.devs.filter((d) => d !== dev);
      to.channels.push(...from.channels.filter((c) => c.dev === dev));
      from.channels = from.channels.filter((c) => c.dev !== dev);
      for (const [k] of AXES) if (from.axes[k] && from.axes[k].dev === dev) { to.axes[k] = from.axes[k]; setRev(to, k, isRev(from, k)); delete from.axes[k]; setRev(from, k, false); }
      if (!from.devs.length) IN.profiles = IN.profiles.filter((p) => p !== from);
    }
    to.devs.push(dev);
    saveIN();
  }
  function renderCtl() {
    const P = prof();
    // profile bar
    $('#ctlProfile').innerHTML = IN.profiles.length
      ? `<label for="profSel">Profile</label><select id="profSel">${IN.profiles.map((p) => `<option value="${p.id}"${p.id === activePid ? ' selected' : ''}>${esc(p.name)}${p.devs.some((d) => pads.has(d)) ? '' : ' (not connected)'}</option>`).join('')}</select>` +
        `<input type="text" id="profName" value="${esc(P.name)}" maxlength="32" aria-label="Profile name"><button class="btn small" id="profDel"${P === EMPTY ? ' disabled' : ''}>${ctl.delArm ? 'Confirm delete' : 'Delete profile'}</button>`
      : '';
    if (IN.profiles.length) {
      $('#profSel').addEventListener('change', (e) => { ctl.sel = null; setActive(e.target.value); renderCtl(); });
      $('#profName').addEventListener('input', (e) => { P.name = e.target.value.trim() || devName(P.devs[0] || 'Controller'); saveIN(); refreshCtlStatus(); });
      $('#profDel').addEventListener('click', () => {
        if (!ctl.delArm) { ctl.delArm = true; renderCtl(); setTimeout(() => { if (ctl.delArm) { ctl.delArm = false; if (ctl.open) renderCtl(); } }, 3000); return; }
        ctl.delArm = false;
        IN.profiles = IN.profiles.filter((p) => p !== P);
        const live = IN.profiles.find((p) => p.devs.some((d) => pads.has(d)));
        activePid = live ? live.id : IN.profiles[0] ? IN.profiles[0].id : null; IN.last = activePid;
        saveIN(); ensureChannels(); renderCtl(); toast(`Deleted profile ${P.name}`);
      });
    }
    // devices in this profile, plus other connected devices that could join it
    const devs = knownDevices();
    const others = [...pads.keys()].filter((d) => !devs.includes(d));
    let dh = devs.map((d, n) => { const p = pads.get(d); return `<div class="devchip ${p ? 'on' : ''}"><i></i><span><b>${esc(devName(d))}</b><small>${p ? `${p.axes.length} axes · ${p.buttons.length} buttons` : 'not connected'}</small></span><button class="btn small" data-forget="${n}">Forget</button></div>`; }).join('');
    dh += others.map((d, n) => `<div class="devchip other"><i></i><span><b>${esc(devName(d))}</b><small>connected · in profile ${esc((profileOf(d) || EMPTY).name)}</small></span><button class="btn small" data-adopt="${n}"${P === EMPTY ? ' disabled' : ''}>Add to this profile</button></div>`).join('');
    $('#ctlDevices').innerHTML = dh || `<p class="note">${padBlocked ? 'This view blocks game controllers. Open the page in its own Chrome tab.' : 'No controller detected yet. Plug in by USB and move a stick or press a button.'}</p>`;
    $('#ctlDevices').querySelectorAll('[data-forget]').forEach((b) => b.addEventListener('click', () => {
      const d = devs[+b.dataset.forget];
      P.devs = P.devs.filter((x) => x !== d);
      P.channels = P.channels.filter((c) => c.dev !== d);
      for (const [k] of AXES) if (P.axes[k] && P.axes[k].dev === d) { delete P.axes[k]; setRev(P, k, false); }
      if (!P.devs.length) { IN.profiles = IN.profiles.filter((p) => p !== P); activePid = null; }
      saveIN(); padSig = null; scanPads(); renderCtl(); toast(`Forgot ${devName(d)}`);
    }));
    $('#ctlDevices').querySelectorAll('[data-adopt]').forEach((b) => b.addEventListener('click', () => { moveDevice(others[+b.dataset.adopt], P); ensureChannels(); renderCtl(); }));
    renderMon();
    // flight axes
    ctl.axisRows.clear();
    $('#ctlAxes').innerHTML = AXES.map(([k, lab]) => {
      const r = prof().axes[k];
      const srcTxt = r ? `${esc(devName(r.dev))} · axis ${r.i}` : 'Not set';
      const learning = ctl.learn && ctl.learn.key === k;
      return `<div class="axrow" data-k="${k}"><b>${lab}</b><span class="src">${learning ? `<em>${LEARN_TEXT[k][ctl.learn.phase === 'still' ? 0 : 1]}</em>` : srcTxt}</span><div class="bar ${k === 'thr' ? 'thr' : ''}"><span></span></div><span class="ax-btns"><button class="btn small" data-learn="${k}">${learning ? 'Cancel' : 'Learn'}</button><button class="btn small" data-rev="${k}" aria-pressed="${isRev(P, k)}" aria-label="Reverse ${lab.toLowerCase()}"${P === EMPTY ? ' disabled' : ''}>Reverse</button><button class="btn small" data-clear="${k}"${r ? '' : ' disabled'}>Clear</button></span></div>`;
    }).join('');
    $('#ctlAxes').querySelectorAll('.axrow').forEach((row) => ctl.axisRows.set(row.dataset.k, row.querySelector('.bar span')));
    $('#ctlAxes').querySelectorAll('[data-learn]').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.learn;
      ctl.learn = ctl.learn && ctl.learn.key === k ? null : { key: k, phase: 'still', still: {} };
      ctl.rec = false; renderCtl();
    }));
    $('#ctlAxes').querySelectorAll('[data-clear]').forEach((b) => b.addEventListener('click', () => { delete prof().axes[b.dataset.clear]; setRev(prof(), b.dataset.clear, false); saveIN(); renderCtl(); }));
    $('#ctlAxes').querySelectorAll('[data-rev]').forEach((b) => b.addEventListener('click', () => { flipRev(b.dataset.rev); syncRev($('#ctlAxes'), prof()); }));
    // record toggle
    const rb = $('#ctlRec');
    rb.setAttribute('aria-pressed', String(ctl.rec));
    rb.textContent = ctl.rec ? '■ Stop recording' : '● Record buttons';
    $('#ctlRecHint').textContent = ctl.rec
      ? 'Recording: work one control at a time. Press a button, or flip a switch through every position and pause a moment in each - a 3-position switch makes three channels, including the middle. Each one jumps to its channel so you can name it. Names save as you type.'
      : 'Every button has a channel already, and a switch your radio sends as an axis gets one per position the first time you flip it - so flip each switch through all of its positions and they appear below. Record only jumps to each one as you work it, which makes a crowded list easier to name. A slider is different: sweep it in the monitor above, then press Use as a slider. If a control does nothing in the monitor, the radio is not sending it: see Switches on a transmitter below.';
    // channel list
    ctl.rows.clear();
    let html = '';
    for (const d of devs) {
      const chs = prof().channels.filter((c) => c.dev === d);
      if (!chs.length) continue;
      html += `<div class="chdev">${esc(devName(d))}${pads.has(d) ? '' : ' · not connected'}</div>`;
      for (const ch of chs)
        html += `<div class="ch${ctl.sel === ch.id ? ' hl' : ''}" data-id="${ch.id}"><i class="led"></i><span class="lab">${esc(chLabel(ch))}</span>` +
          `<input type="text" id="nm-${ch.id}" value="${esc(ch.name || '')}" placeholder="Name it" aria-label="Name for ${esc(chLabel(ch))}" maxlength="40">` +
          `<select id="ac-${ch.id}" aria-label="Action for ${esc(chLabel(ch))}">${actionOptions(ch.action, ch.kind)}</select>` +
          `${ch.kind === 'button' ? '<span></span>' : `<button class="btn small del" data-del="${ch.id}" aria-label="Remove">×</button>`}</div>`;
    }
    $('#ctlList').innerHTML = html || '<p class="note">Buttons appear here once a controller is connected.</p>';
    $('#ctlList').querySelectorAll('.ch').forEach((row) => {
      const ch = prof().channels.find((c) => c.id === row.dataset.id);
      ctl.rows.set(ch.id, { row, led: row.querySelector('.led') });
      row.querySelector('input').addEventListener('input', (e) => { ch.name = e.target.value.trim(); saveIN(); syncLast(ch); });
      row.querySelector('select').addEventListener('change', (e) => { ch.action = e.target.value; saveIN(); syncLast(ch); });
      const del = row.querySelector('[data-del]');
      if (del) del.addEventListener('click', () => { { const P = prof(); P.channels = P.channels.filter((c) => c !== ch); } saveIN(); renderCtl(); });
    });
    renderLast();
  }
  /* The live monitor: every axis and button on every connected controller, with
     no mapping in the way. It is the first thing to look at when a control does
     nothing, because it answers the only question that matters first - whether
     the radio is sending it at all. An axis that moves here and does nothing in
     the sim is a mapping problem; an axis that does not move is a radio problem,
     and no amount of mapping will fix it.

     Rows are built once and their values written each frame, so the "use as a
     slider" buttons keep their listeners and the panel does not flicker. */
  function renderMon() {
    const box = $('#ctlMon');
    ctl.mon = []; ctl.monBtn = [];
    if (!pads.size) {
      box.innerHTML = `<div class="row"><span>—</span><span style="grid-column: 2 / -1">${padBlocked ? 'This view blocks game controllers. Open the page in its own Chrome tab.' : 'Nothing connected. Plug in by USB and move a stick.'}</span></div>`;
      return;
    }
    let html = '';
    for (const [dev, p] of pads) {
      html += `<div class="row dev"><span>${esc(devName(dev))}</span></div>`;
      for (let i = 0; i < p.axes.length; i++)
        html += `<div class="row" data-ax="${esc(dev)}|${i}"><span>Axis ${i}</span><div class="bar"><span></span></div><span class="num">0.00</span>` +
          `<button class="btn small" data-slider="${esc(dev)}|${i}">Use as a slider</button></div>`;
      html += `<div class="row"><span>Buttons</span><div class="pips" data-btn="${esc(dev)}">${p.buttons.map((_, i) => `<i title="Button ${i + 1}"></i>`).join('') || '<small>none</small>'}</div></div>`;
    }
    box.innerHTML = html;
    box.querySelectorAll('[data-ax]').forEach((row) => {
      const [dev, i] = splitKey(row.dataset.ax);
      ctl.mon.push({ dev, i, bar: row.querySelector('.bar span'), num: row.querySelector('.num'), btn: row.querySelector('[data-slider]') });
    });
    box.querySelectorAll('[data-btn]').forEach((el) => ctl.monBtn.push({ dev: el.dataset.btn, pips: [...el.querySelectorAll('i')] }));
    box.querySelectorAll('[data-slider]').forEach((b) => b.addEventListener('click', () => bindSlider(...splitKey(b.dataset.slider))));
  }
  const splitKey = (k) => { const j = k.lastIndexOf('|'); return [k.slice(0, j), +k.slice(j + 1)]; };
  // bind one axis as a slider, over however much of it has moved while the panel was open
  function bindSlider(dev, i) {
    const seen = ctl.axSeen.get(devKey(dev, i)), p = pads.get(dev);
    if (!p) return;
    if (!anSwept(seen)) { toast('Sweep that axis end to end first, then press this — the sim needs to see how far it travels.'); return; }
    const cal = anCal(seen, p.axes[i]);
    const ch = findOrMakeChannel({ dev, kind: 'axisAn', i, lo: cal.lo, hi: cal.hi });
    // a switch position already recorded from this axis is not what it is for
    const P = profileOf(dev) || prof();
    P.channels = P.channels.filter((c) => !(c.dev === dev && c.i === i && c.kind === 'axisVal'));
    saveIN(); axSw.delete(devKey(dev, i));
    ctl.sel = ch.id; renderCtl();
    toast(`Axis ${i} is a slider now — give it an action below.`);
  }
  function renderLast() {
    const box = $('#ctlLast');
    const ch = ctl.sel && prof().channels.find((c) => c.id === ctl.sel);
    if (!ch) { box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = `<span class="eyebrow">Just pressed</span><div class="last-row"><i class="led on"></i><b>${esc(devName(ch.dev))} · ${esc(chLabel(ch))}</b>` +
      `<input type="text" id="lastName" value="${esc(ch.name || '')}" placeholder="Name it, e.g. Trigger" maxlength="40">` +
      `<select id="lastAct" aria-label="Action">${actionOptions(ch.action, ch.kind)}</select></div>` +
      (ctl.recent.length > 1 ? `<div class="note">Recorded so far: ${ctl.recent.map(esc).join(' · ')}</div>` : '');
    const nm = $('#lastName'), ac = $('#lastAct');
    nm.addEventListener('input', () => { ch.name = nm.value.trim(); saveIN(); const r = $(`#nm-${ch.id}`); if (r) r.value = nm.value; });
    nm.addEventListener('keydown', (e) => { if (e.key === 'Enter') nm.blur(); });
    ac.addEventListener('change', () => { ch.action = ac.value; saveIN(); const r = $(`#ac-${ch.id}`); if (r) r.value = ac.value; });
    if (ctl.rec) nm.focus({ preventScroll: true });
  }
  function syncLast(ch) {
    if (ctl.sel !== ch.id) return;
    const nm = $('#lastName'), ac = $('#lastAct');
    if (nm && document.activeElement !== nm) nm.value = ch.name || '';
    if (ac) ac.value = ch.action || '';
  }
  function recordHit(m) {
    const before = prof().channels.length;
    const ch = findOrMakeChannel(m);
    ctl.sel = ch.id;
    const lab = `${devName(ch.dev)} ${chLabel(ch)}`;
    ctl.recent = [chTitle(ch) === chLabel(ch) ? chLabel(ch) : `${chLabel(ch)} (${ch.name})`, ...ctl.recent.filter((x) => !x.startsWith(chLabel(ch)))].slice(0, 8);
    if (prof().channels.length !== before) renderCtl();
    else {
      ctl.rows.forEach((r, id) => r.row.classList.toggle('hl', id === ch.id));
      renderLast();
    }
    const r = ctl.rows.get(ch.id);
    if (r) r.row.scrollIntoView({ block: 'nearest' });
    return lab;
  }
  /* ---- switch-on-an-axis detector ---------------------------------------------
     EdgeTX radios hand their switches over as axis values, not buttons: a 3-position
     switch reads -1 / 0 / +1 on one axis. A switch or hat steps to a value and holds
     it; a slider sweeps. So a jump of more than a third of the range that settles
     inside a quarter of a second, then sits still for three frames, is a switch position - including the middle of a
     3-position switch, and including the way back to where it started.
     axisStep is pure so test/input_test.js can lift it out of this file verbatim.   */
  const snapAx = (v) => Math.round(v * 100) / 100;
  function axisStep(a, v, dt) {
    const moving = Math.abs(v - a.val) > 0.03;
    if (moving) { if (a.move === 0) a.from = a.val; a.move += dt; a.held = 0; }
    else a.held += dt;
    a.val = v;
    let hit = null;
    if (!moving && a.move > 0 && a.held >= 0.05) {
      if (a.move <= 0.25 && Math.abs(v - a.from) > 0.33 && (a.at === null || Math.abs(v - a.at) > 0.15)) { a.at = v; hit = snapAx(v); }
      a.move = 0;
    }
    return hit;
  }
  const axisStart = (v) => ({ val: v, from: v, held: 0, move: 0, at: null });
  /* ---- end switch-on-an-axis detector ---- */

  /* Run that detector on every axis, all the time - not only while the Controls
     panel is recording.

     Every button on a controller gets a channel the moment it is plugged in, so
     the list is already full of them before you touch anything. A switch an
     EdgeTX radio hands over as an axis used to be the one thing that did not:
     it only existed if you had first found the Record button, which from the
     outside looks exactly like the radio not sending the switch at all. Now
     flipping it once is enough, and Record is only there to jump to the channel
     and name it.

     Two axes are left alone: one already mapped to a stick, and one already
     bound as a slider. The first would otherwise make a channel out of a
     snapped stick; the second is being read as a number, not a position. And
     none of it runs until the sticks have been mapped, because until then there
     is no telling which axes are sticks. */
  const axSw = new Map(), axSaid = new Set();
  function scanAxisSwitches(dt) {
    if (!hasAxes()) return;
    for (const [dev, p] of pads) {
      const P = profileOf(dev);
      if (!P) continue;
      for (let i = 0; i < p.axes.length; i++) {
        if (axisRole(dev, i)) continue;
        const key = devKey(dev, i), v = p.axes[i];
        const a = axSw.get(key);
        if (!a) { axSw.set(key, axisStart(v)); continue; }
        const hit = axisStep(a, v, dt);
        if (hit === null) continue;
        const before = P.channels.length;
        const ch = findOrMakeChannel({ dev, kind: 'axisVal', i, v: hit });
        const fresh = P.channels.length !== before;
        if (!ctl.open) {
          // say so once per axis, not once per position: a 3-position switch would be three
          if (fresh && !axSaid.has(key)) { axSaid.add(key); toast(`New switch on ${devName(dev)} axis ${i}. Name it and give it an action under Controls & buttons.`); }
          continue;
        }
        if (fresh) renderCtl();  // the row has to exist before recordHit can jump to it
        if (ctl.rec) recordHit({ dev: ch.dev, kind: ch.kind, i: ch.i, v: ch.v });
      }
    }
  }
  function ctlTick(dt) {
    monTick();
    // live values
    for (const [k, el] of ctl.axisRows) {
      const r = prof().axes[k];
      if (!r || !pads.has(r.dev)) { el.style.width = '0'; continue; }
      const v = sticksFrom({ [k]: r, thr: k === 'thr' ? r : null }, prof())[k === 'thr' ? 'thr' : k];
      if (k === 'thr') { el.style.left = '0'; el.style.width = `${v * 100}%`; }
      else { const x = (v + 1) / 2; el.style.left = `${Math.min(50, x * 100)}%`; el.style.width = `${Math.abs(x - 0.5) * 100}%`; }
    }
    for (const ch of prof().channels) { const r = ctl.rows.get(ch.id); if (r) r.led.classList.toggle('on', chActive(ch)); }
    // learning one flight axis
    if (ctl.learn) {
      const L = ctl.learn;
      if (L.phase === 'still') {
        const r = stillness(L.still, dt, 0.8);
        if (r.done) { L.phase = 'move'; L.det = { base: r.snap, cand: null, hold: 0, ext: 0, skip: (dev, i) => AXES.some(([k]) => k !== L.key && prof().axes[k] && prof().axes[k].dev === dev && prof().axes[k].i === i) }; renderCtl(); }
      } else {
        const hit = detectAxis(L.det, dt, 0.45);
        if (hit.done) { prof().axes[L.key] = axisRef(L.key, hit); setRev(prof(), L.key, false); saveIN(); ctl.learn = null; renderCtl(); toast(`${AXES.find(([k]) => k === L.key)[1]} set to ${devName(hit.dev)} axis ${hit.i}`); }
      }
    }
    // recording buttons and hats
    if (!ctl.rec) { ctl.prevBtn.clear(); return; }
    for (const [dev, p] of pads) {
      const prev = ctl.prevBtn.get(dev);
      const now = p.buttons.map(btnOn);
      if (prev) now.forEach((on, i) => { if (on && !prev[i]) recordHit({ dev, kind: 'button', i }); });
      ctl.prevBtn.set(dev, now);
      // axes are scanned in pollInput, panel or no panel; see scanAxisSwitches
    }
  }
  /* Write this frame's values into the monitor, and remember how far each axis
     has travelled while the panel has been open - that is the calibration the
     "use as a slider" button works from. */
  function monTick() {
    if (!ctl.mon.length && !ctl.monBtn.length) return;
    for (const r of ctl.mon) {
      const p = pads.get(r.dev);
      if (!p) continue;
      const v = p.axes[r.i];
      if (v === undefined) continue;
      const x = (v + 1) / 2;
      r.bar.style.left = `${Math.min(50, x * 100)}%`;
      r.bar.style.width = `${Math.abs(x - 0.5) * 100}%`;
      const key = devKey(r.dev, r.i), s = ctl.axSeen.get(key);
      if (!s) ctl.axSeen.set(key, { lo: v, hi: v });
      else { s.lo = Math.min(s.lo, v); s.hi = Math.max(s.hi, v); }
      const sn = ctl.axSeen.get(key);
      r.num.textContent = v.toFixed(2);
      // what the axis is already doing, so a row is not offered as a slider twice
      const role = axisRole(r.dev, r.i);
      const label = role || (anSwept(sn) ? 'Use as a slider' : 'Sweep it first');
      if (r.btn.textContent !== label) r.btn.textContent = label;
      r.btn.disabled = !!role || !anSwept(sn);
    }
    for (const b of ctl.monBtn) {
      const p = pads.get(b.dev);
      if (!p) continue;
      b.pips.forEach((el, i) => el.classList.toggle('on', btnOn(p.buttons[i])));
    }
  }
  $('#ctlRec').addEventListener('click', () => { ctl.rec = !ctl.rec; ctl.learn = null; if (ctl.rec) { ctl.recent = []; ctl.prevBtn.clear(); } renderCtl(); });
  $('#ctlClose').addEventListener('click', closeCtl);
  $('#ctlWizard').addEventListener('click', () => { closeCtl(); openWizard(); });

  function refreshCtlStatus() {
    const n = $('#rbName'), w = $('#wRadio'), dot = $('#wRadioDot');
    const named = prof().channels.filter((c) => c.name).length, acting = prof().channels.filter((c) => c.action).length;
    const txt = padBlocked ? 'This view blocks game controllers. Open the page in its own Chrome tab.'
      : !pads.size ? 'No controller detected. Plug in by USB (a radio needs Joystick (HID) mode), then move a stick.'
      : `${[...pads.keys()].map(devName).join(' + ')} · ${hasAxes() ? 'sticks mapped' : 'sticks not mapped yet'} · ${named} named, ${acting} with actions`;
    if (n) n.textContent = txt;
    const rb = $('#rbRev');
    if (rb) syncRev(rb, prof());
    if (w) w.textContent = pads.size ? txt : 'Plug in by USB, then move a stick. A transmitter needs Joystick (HID) mode; a HOTAS or gamepad just works.';
    if (dot) dot.classList.toggle('ok', pads.size > 0 && hasAxes());
  }

  /* ---------------------------------------------------------------- UI: bar, banner, toast */
  const show = (el) => { el.hidden = false; }, hide = (el) => { el.hidden = true; };
  let toastT = 0;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; show(t); clearTimeout(toastT); toastT = setTimeout(() => hide(t), 2600); }
  function showBanner(title, text, crash) { const b = $('#banner'); $('#banTitle').textContent = title; $('#banText').textContent = text; b.classList.toggle('crash', !!crash); show(b); }
  function hideBanner() { hide($('#banner')); }
  $('#banner').addEventListener('click', () => { if (st.crashed) doReset(); else if (userPaused) togglePause(); });

  const VIEW_LABEL = { los: 'LOS', fpv: 'FPV', split: 'Split' };
  function refreshBar() {
    $('#vAc').textContent = AC.name;
    $('#vView').textContent = VIEW_LABEL[S.view];
    $('#vMode').textContent = modeName(S.mode);
    $('#bMode').classList.toggle('hot', S.mode !== 'manual' || !!apMode());
    // On a map it is the map's start that is used, so showing the
    // aircraft's own would be a label for something that is not happening.
    const mStart = mapInfo && mapInfo.starts.find((x) => x.id === S.mapStart);
    $('#vStart').textContent = mStart ? mStart.name : START_LABEL[startOf(AC.id)];
    $('#vPause').textContent = paused ? 'Paused' : 'Running';
    $('#bPause').classList.toggle('hot', userPaused);
    const chip = $('#chip');
    chip.className = src === 'radio' ? 'radio' : src === 'touch' ? 'touch' : 'keys';
    $('#chipTxt').innerHTML = src === 'radio' ? `${esc(prof().name.slice(0, 22))}${hasAxes() ? '' : ' <b>· not mapped</b>'}` : src === 'touch' ? 'Touch' : 'Keys';
  }
  function setView(v) { S.view = v; saveS(); refreshBar(); syncSheet(); }
  function cycleView() { setView({ los: 'split', split: 'fpv', fpv: 'los' }[S.view]); }
  function setMode(m) {
    if (!MODES.includes(m)) m = 'manual';
    const wasAp = apMode();
    NAV.exit(nav); // any mode switch takes control back from the autopilot
    if (m !== S.mode || wasAp) flash(baseName(m).toUpperCase());
    S.mode = m; saveS(); refreshBar(); syncSheet();
  }
  function setAp(m) {
    if (isVtol()) { flash('NO AUTOPILOT ON A TAIL-SITTER'); return; }
    if (apMode() === m) return;
    NAV.enter(nav, m, st); flash(AP_NAME[m].toUpperCase()); refreshBar();
  }
  function cycleMode() { setMode(MODES[(MODES.indexOf(S.mode) + 1) % MODES.length]); }
  function setCurve(c) { c = c === '3d' ? '3d' : 'normal'; if (c !== S.curve && COLL(AC)) flash(c === '3d' ? '3D CURVE' : 'NORMAL CURVE'); S.curve = c; saveS(); syncSheet(); }
  function setAircraft(id) {
    S.aircraft = id; AC = ACS[id];
    // a different aircraft carries a different store, and a run on the
    // range belongs to the aircraft it was started on
    if (rangeOn()) rangeStop();
    applyPayload(false);
    // a different aircraft may want a different kind of start
    if (mapInfo) S.mapStart = pickMapStart(mapInfo);
    saveS(); doReset(); ghostLoad(); refreshBar(); buildSheet();
    if (race.r) { race.r.me.ac = id; race.r.me.best = S.best[id] || null; race.r.hello(); refreshRace(); }
  }
  function cycleAircraft() { const ids = Object.keys(ACS); setAircraft(ids[(ids.indexOf(S.aircraft) + 1) % ids.length]); }
  /* ---------------------------------------------------------------- aircraft files
     Import, export and browser storage. Every read and write of storage, of a
     file and of the network is wrapped, because any of them can fail: storage
     can be switched off, a file can be anything at all, and at the field there
     is no network. Nothing from a file is ever executed — see src/aircraft.js. */
  let impMsg = null; // the result of the last import, shown in Settings → Aircraft
  const uniqueId = (id) => { let x = id, k = 2; while (ACS[x]) x = `${id}-${k++}`; return x; };
  function addAircraftFile(file, select) {
    let r;
    try { r = ACF.read(file); } catch (e) { return { ok: false, errors: ['could not read that file: ' + e.message], warnings: [] }; }
    if (!r.ok) return r;
    const was = r.def.id, id = uniqueId(was);
    if (id !== was) { r.def.id = id; r.warnings.push(`another aircraft is already called “${was}”, so this one is “${id}”`); }
    try {
      installDef(r.def, r.meta, r.spec);
      MODELS[id] = modelFor(ACS[id]);
    } catch (e) {
      delete ACS[id]; delete SRC[id]; delete MODELS[id];
      return { ok: false, errors: ['that aircraft would not build: ' + e.message], warnings: r.warnings };
    }
    userFiles[id] = ACF.write(r.def, r.meta, r.spec).file;
    saveAircraft();
    if (select) setAircraft(id);
    return { ok: true, id, def: r.def, errors: [], warnings: r.warnings };
  }
  function removeAircraft(id) {
    if (!SRC[id] || SRC[id].builtin) return;
    delete userFiles[id]; saveAircraft();
    delete ACS[id]; delete SRC[id]; delete MODELS[id];
    if (S.aircraft === id) setAircraft('goblin'); else buildSheet();
  }
  function exportAircraft(id) {
    const s = SRC[id];
    if (!s) return;
    try {
      const url = URL.createObjectURL(new Blob([ACF.text(s.def, s.meta, s.spec)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url; a.download = `${id}.json`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      toast(`${id}.json saved to your downloads`);
    } catch (e) { toast('This browser would not save the file'); }
  }
  function importAircraftPick() {
    try {
      const inp = document.createElement('input');
      inp.type = 'file'; inp.accept = '.json,application/json';
      inp.addEventListener('change', () => {
        const f = inp.files && inp.files[0];
        if (!f) return;
        if (f.size > 400000) { impMsg = { from: f.name, ok: false, errors: ['that file is bigger than 400 kB'], warnings: [] }; return syncSheet(); }
        const rd = new FileReader();
        rd.onerror = () => { impMsg = { from: f.name, ok: false, errors: ['could not read that file'], warnings: [] }; syncSheet(); };
        rd.onload = () => { impMsg = Object.assign({ from: f.name }, addAircraftFile(String(rd.result), true)); syncSheet(); };
        rd.readAsText(f);
      });
      inp.click();
    } catch (e) { toast('This browser would not open a file picker'); }
  }
  // the aircraft/ folder next to the page (GitHub Pages or any web server, not file://)
  const canFetch = () => location.protocol === 'http:' || location.protocol === 'https:';
  let folder = null; // { items: [...] } or { error }
  function fetchJson(url) {
    return fetch(url, { cache: 'no-store' }).then((res) => {
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      return res.text();
    });
  }
  function browseFolder() {
    folder = { loading: true }; syncSheet();
    fetchJson('aircraft/index.json')
      .then((txt) => {
        const j = JSON.parse(txt);
        const list = Array.isArray(j) ? j : Array.isArray(j.aircraft) ? j.aircraft : [];
        folder = { items: list.filter((x) => x && typeof x.file === 'string').slice(0, 60) };
      })
      .catch((e) => { folder = { error: e.message }; })
      .then(() => syncSheet());
  }
  function loadAircraftUrl(url, select) {
    impMsg = { from: url, loading: true }; syncSheet();
    fetchJson(url)
      .then((txt) => { impMsg = Object.assign({ from: url }, addAircraftFile(txt, select)); })
      .catch((e) => { impMsg = { from: url, ok: false, errors: ['could not fetch that: ' + e.message], warnings: [] }; })
      .then(() => syncSheet());
  }
  // everything in the folder, one after another, skipping what is already here
  function loadFolderAll() {
    if (!folder || !folder.items) return;
    const todo = folder.items.map((x) => 'aircraft/' + x.file);
    const added = [], failed = [];
    impMsg = { from: `${todo.length} aircraft`, loading: true }; syncSheet();
    const next = (i) => {
      if (i >= todo.length) {
        impMsg = { from: `the folder`, ok: added.length > 0, id: added.join(', '),
          errors: failed, warnings: [], all: `${added.length} loaded${failed.length ? `, ${failed.length} skipped` : ''}` };
        return syncSheet();
      }
      fetchJson(todo[i])
        .then((txt) => { const r = addAircraftFile(txt, false); if (r.ok) added.push(r.id); else failed.push(todo[i] + ': ' + r.errors.join('; ')); })
        .catch((e) => failed.push(todo[i] + ': ' + e.message))
        .then(() => next(i + 1));
    };
    next(0);
  }

  /* ---------------------------------------------------------------- flaps, gear, transition */
  let flapSet = 0, gearDown = true, fwdCmd = 0;
  const isVtol = () => VTOL(AC);
  function toggleTransition() {
    if (!isVtol()) return;
    fwdCmd = fwdCmd > 0.5 ? 0 : 1;
    flash(fwdCmd ? 'TRANSITION → FORWARD' : 'TRANSITION → HOVER');
  }
  const hasFlaps = () => !ROTARY(AC) && !!(AC.defl && AC.defl.f);
  const hasGear = () => !ROTARY(AC) && !!AC.retract;
  const flapDeg = () => Math.round(flapSet * (AC.defl.f || 0) * R2D);
  function setFlaps(v) {
    if (!hasFlaps()) return;
    flapSet = clamp(v, 0, 1);
    flash(flapSet > 0 ? `FLAPS ${flapDeg()}°` : 'FLAPS UP');
  }
  function toggleGear() {
    if (!hasGear()) return;
    gearDown = !gearDown;
    flash(gearDown ? 'GEAR DOWN' : 'GEAR UP');
  }

  /* ---------------------------------------------------------------- the builder
     A build sheet (src/aircraft.js) edited as a form. Fields you have not
     touched follow their default, so changing the span moves the chord, the
     tail and the prop with it; a field you set stays put and is marked. The
     bench numbers come from the same solver the Flight model tab uses, and
     only run while this tab is open. */
  const bld = { kind: 'plane', name: 'My aircraft', id: '', user: {}, spec: null, notes: null, bench: null, pending: 0, from: null };
  function bldNorm() {
    const out = { errors: [], warnings: [] };
    const raw = Object.assign({ kind: bld.kind, name: bld.name }, bld.user);
    bld.spec = ACF.normSpec(raw, out) || ACF.specDefaults(bld.kind);
    bld.notes = out;
    return bld.spec;
  }
  function bldDef() {
    const sp = bld.spec || bldNorm();
    const def = ACF.fromSpec(sp);
    def.id = (bld.id || slug(bld.name) || 'custom');
    def.name = bld.name || def.id;
    def.blurb = bldBlurb();
    return def;
  }
  const slug = (s0) => String(s0).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  function bldBlurb() {
    const sp = bld.spec, b = bld.bench;
    if (!sp) return '';
    if (sp.kind === 'quad') return `${sp.propD}-inch quad, ${Math.round(sp.mass)} g, ${sp.cellsS}S${sp.cellsP > 1 ? sp.cellsP + 'P' : ''} ${sp.cellChem === 'liion' ? 'Li-ion' : 'LiPo'}${b ? `, about ${b.twSag.toFixed(1)}:1 thrust to weight` : ''}. Built in the aircraft builder.`;
    return `${sp.span} mm ${sp.kind === 'wing' ? 'flying wing' : 'plane'}, ${Math.round(sp.mass)} g, ${sp.cellsS}S${sp.cellsP > 1 ? sp.cellsP + 'P' : ''}${b && b.Vs ? `, stalls at ${U.spd(b.Vs)}` : ''}. Built in the aircraft builder.`;
  }
  function bldOpen(fromId) {
    const s = fromId && SRC[fromId];
    if (s && s.spec) {
      bld.kind = s.spec.kind; bld.name = s.def.name; bld.id = s.def.id; bld.from = fromId;
      bld.user = {};
      for (const fd of ACF.SPEC_FIELDS) if (ACF.wants(fd, s.spec.kind) && s.spec[fd.k] !== undefined) bld.user[fd.k] = s.spec[fd.k];
      for (const k of ['gimbal', 'packTop', 'quadGear']) if (s.spec[k] !== undefined) bld.user[k] = s.spec[k];
    } else if (!bld.spec) {
      bld.kind = 'plane'; bld.user = {}; bld.name = 'My aircraft'; bld.id = ''; bld.from = null;
    }
    bld.bench = null;
    bldNorm();
    openSheet('builder');
    bldQueue();
  }
  function bldKind(k) { bld.kind = k; bld.user = {}; bld.bench = null; bldNorm(); bldQueue(); buildSheet(); }
  function bldField(k, v) {
    if (v === null || v === '') delete bld.user[k]; else bld.user[k] = v;
    bldNorm(); bld.bench = null; bldQueue();
    const box = $('#bldBench'); if (box) box.innerHTML = '<div class="help">working…</div>';
    buildSheet();
  }
  // the bench numbers, a moment after you stop typing (they cost 50–150 ms)
  function bldQueue() { bld.pending = 0.28; }
  function bldTick(dt) {
    if (!(S.sheetTab === 'builder' && sheetOpen())) return;
    if (bld.pending <= 0) return;
    bld.pending -= dt;
    if (bld.pending > 0) return;
    try {
      const ac = FL.build(ACF.autoTrim(bldDef()));
      bld.bench = ac.kind === 'quad' ? Object.assign({ kind: 'quad', ac }, ACF.quadBench(ac, env.rho, packStartC())) : Object.assign({ kind: 'plane', ac }, ACF.planeBench(ac, env.rho));
      bld.benchErr = null;
      pvBuild(ac);
      const dims = $('#bldDims');
      if (dims) dims.textContent = pv.dims;
    } catch (e) { bld.bench = null; bld.benchErr = e.message; }
    const box = $('#bldBench');
    if (box) box.innerHTML = bldBenchHtml();
  }
  function bldFly() {
    const def = bldDef();
    const file = ACF.write(ACF.autoTrim(def), { author: S.author || '', version: '1', source: 'Flightline aircraft builder' }, bld.spec).file;
    if (bld.from && SRC[bld.from] && !SRC[bld.from].builtin) removeAircraft(bld.from);
    const r = addAircraftFile(file, true);
    if (!r.ok) { impMsg = Object.assign({ from: 'the builder' }, r); return syncSheet(); }
    bld.from = r.id; bld.id = r.id;
    closeSheet();
    toast(`${def.name} is ready — ${START_LABEL[startOf(r.id)].toLowerCase()}`);
  }

  function syncPause() { paused = userPaused || sheetOpen() || wiz.open || ctl.open; }
  function togglePause() { userPaused = !userPaused; syncPause(); if (userPaused) showBanner('Paused', 'Press P or tap here to resume.'); else hideBanner(); refreshBar(); }
  function toggleFull() {
    try {
      if (document.fullscreenElement) document.exitFullscreen();
      else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => toast('Full screen is not available in this view'));
    } catch (e) { toast('Full screen is not available in this view'); }
  }
  $('#bAc').addEventListener('click', cycleAircraft);
  $('#bView').addEventListener('click', cycleView);
  $('#bMode').addEventListener('click', cycleMode);
  function cycleStart() {
    const opts = AC.starts, cur = startOf(AC.id);
    S.start[AC.id] = opts[(opts.indexOf(cur) + 1) % opts.length];
    // on a map the bar's start has to reach the map's own list, or pressing
    // it changes the label and nothing else
    if (mapInfo) S.mapStart = pickMapStart(mapInfo);
    saveS(); doReset(); refreshBar();
  }
  $('#bStart').addEventListener('click', cycleStart);
  $('#bReset').addEventListener('click', doReset);
  $('#bPause').addEventListener('click', togglePause);
  $('#bSettings').addEventListener('click', () => (sheetOpen() ? closeSheet() : openSheet()));
  $('#bFull').addEventListener('click', toggleFull);
  if (!document.fullscreenEnabled) hide($('#bFull'));

  function fly() {
    hide($('#welcome')); unlockAudio();
    try { navigator.wakeLock && navigator.wakeLock.request('screen').catch(() => {}); } catch (e) { /* not offered */ }
  }
  $('#wFly').addEventListener('click', fly);
  $('#wSetup').addEventListener('click', openWizard);

  $('#rcReady').addEventListener('click', () => { if (race.r) raceReady(!race.r.me.ready); });
  $('#rcLeave').addEventListener('click', () => { S.net.relay = 'off'; saveS(); raceLeave(); syncSheet(); });
  $('#rcSpec').addEventListener('click', () => {
    if (!race.r) return;
    if (!S.net.spec) { S.net.spec = true; saveS(); race.r.me.spec = true; race.r.hello(); raceWatchNext(); }
    else raceWatchNext();
    refreshRace(); syncSheet();
  });

  /* ---------------------------------------------------------------- settings sheet */
  const sheetOpen = () => $('#sheet').classList.contains('open');
  function openSheet(tab) { if (ctl.open) closeCtl(); if (tab) S.sheetTab = tab; buildSheet(); $('#sheet').classList.add('open'); syncPause(); }
  function closeSheet() { $('#sheet').classList.remove('open'); syncPause(); }
  $('#shClose').addEventListener('click', closeSheet);
  $('#promptClose').addEventListener('click', () => hide($('#promptBox')));

  const seg = (key, label, opts, help, get, set) => ({ type: 'seg', key, label, opts, help, get, set });
  const rng = (key, label, min, max, stepv, fmt, help, get, set) => ({ type: 'range', key, label, min, max, step: stepv, fmt, help, get, set });
  function schema() {
    const imp = S.units === 'imp';
    return [
      { tab: 'training', title: 'Training', items: [{ type: 'training' }] },
      { tab: 'range', title: 'Target range', items: [{ type: 'targetrange' }] },
      { tab: 'range', title: 'Payload', items: [{ type: 'payload' }] },
      { tab: 'aircraft', title: 'Aircraft', items: [
        seg('aircraft', 'Model', Object.values(ACS).map((a) => [a.id, a.name]), AC.blurb, () => S.aircraft, (v) => setAircraft(v)),
        seg('start', 'Reset puts you', AC.starts.map((s) => [s, START_LABEL[s]]), AC.kind === 'wing' ? 'Hand launch: arm with throttle down, then push throttle above 70% and the model is thrown once the motor is wound up (or press L to throw at any throttle). Real technique applies: full power, and maybe a touch of up elevator.' : '', () => startOf(AC.id), (v) => { S.start[AC.id] = v; doReset(); refreshBar(); }),
        ...(COLL(AC) ? [seg('curve', 'Pitch curve', [['normal', 'Normal'], ['3d', '3D (idle up)']],
          `Normal: ${AC.rotor.curves.normal.join('° / ')}° at the bottom, middle and top of the stick; hover is at about ${Math.round(AC.hoverThrCurve.normal * 100)}%. 3D: ${AC.rotor.curves['3d'].join('° / ')}°, with zero pitch at mid stick so you can fly inverted; hover is at about ${Math.round(AC.hoverThrCurve['3d'] * 100)}%. The governor holds ${Math.round((AC.rotor.om0 * 60) / (2 * Math.PI))} rpm in both. ${AC.thrusters && AC.thrusters.length ? `Throttle hold (H, or a controller channel) is the helicopter ⇄ autogyro switch. Thrown slow, it starts the transition — the props run up to a strong pull while the stick is still collective and the rotor is still driven (TRANSITION on the OSD) — and at ${AC.rotor.vAuto} m/s the drive lets go, the head rakes back, and the throttle stick becomes propeller power. Let the switch off and it is a helicopter again at once, at any speed.` : 'Throttle hold (H, or a controller channel) stops the motor and leaves the collective live, for autorotations.'}`,
          () => S.curve, (v) => setCurve(v))] : []),
        seg('mode', 'Flight mode', MODES.map((m) => [m, baseName(m)]), ROTARY(AC)
          ? 'Acro: sticks command rotation rates. Horizon: levels near centre stick and becomes acro at full stick, so hard stick means a flip. Acro trainer: acro, but stopped at the trainer limits. Angle: sticks command bank and pitch.'
          : 'Manual: sticks move the surfaces. Horizon: levels near centre stick and becomes manual at full stick, so hard stick means a roll. Trainer: manual, but held at the trainer limits. Stabilised: sticks command bank and pitch. None of them stop a stall.', () => S.mode, (v) => setMode(v)),
        rng('limBank', `${ROTARY(AC) ? 'Angle' : 'Stabilised'} bank limit`, 20, 85, 5, (v) => `${v}°`, null, () => limNow().bank, (v) => { limNow().bank = v; }),
        rng('limPitch', `${ROTARY(AC) ? 'Angle' : 'Stabilised'} pitch limit`, 15, 85, 5, (v) => `${v}°`, 'Also the dive limit.', () => limNow().pitch, (v) => { limNow().pitch = v; }),
        rng('limTBank', 'Trainer bank limit', 20, 85, 5, (v) => `${v}°`, null, () => limNow().tBank, (v) => { limNow().tBank = v; }),
        rng('limTPitch', 'Trainer pitch limit', 15, 85, 5, (v) => `${v}°`, null, () => limNow().tPitch, (v) => { limNow().tPitch = v; }),
      ] },
      { tab: 'aircraft', title: ROTARY(AC) ? `Rates · ${AC.name}` : 'Rates & expo', items: [{ type: 'rates' }] },
      { tab: 'aircraft', title: 'Sim rules', items: [
        seg('battery', 'Battery', [[true, 'Drains'], [false, 'Unlimited']], () => AC.batt.label),
        seg('crashes', 'Crashes', [[true, 'On'], [false, 'Off']]),
        seg('autoReset', 'After a crash', [[true, 'Auto reset (3 s)'], [false, 'Wait for me']]),
        seg('aero', 'Aerodynamics', [['std', 'Lightweight'], ['hifi', 'Accurate'], ['fine', 'Accurate · fine']],
          'Accurate adds what the lightweight model approximates: a lifting line solves the induced flow across the span (true tip stall, tail downwash station by station), Reynolds number moves lift and drag with speed and chord, stall separation lags so a snap pull stalls later and recovers slower, and planes get the propeller’s gyroscopics, P-factor and slipstream swirl — full power at low speed walks the nose left and wants right rudder. Fine rebuilds the aircraft with twice the strips, clustered toward the tips where the line needs them, and resets. Trim moves a touch (a few percent, fine a little more). All of it is a few percent of one CPU core; the performance tables in the model notes stay the lightweight model’s.'),
      ] },
      { tab: 'map', title: 'Map', items: [{ type: 'maps' },
        seg('terrainWind', 'Terrain-shaped wind', [[true, 'On'], [false, 'Off']],
          'On a map, the ground shapes the wind: it blows up a windward slope and sinks down a lee one, a valley turns it to run along itself, and the air behind a ridge is sheltered, sinking and rough. Off leaves the wind the same everywhere, as it is on the built-in field. Only does anything with a map loaded.'),
        ...(mapInfo && standSites(mapInfo).length > 1 ? [seg('mapStand', 'Where you stand', standSites(mapInfo).map((s) => [s.id, s.name]),
          'A map is kilometres across and the document picks one spot on it. Choose another, or fly somewhere you like the look of and press B to stand there — the camera, the windsock and the density altitude all come with you, and the aircraft keeps flying.',
          () => (mapInfo ? mapInfo.standSel : 'map'),
          (v) => { const b = { n: mapInfo.basePilot.n, e: mapInfo.basePilot.e };
            S.mapStand[mapInfo.id] = v === 'custom' ? S.mapStand[mapInfo.id] : { sel: v, base: b };
            saveS(); applyStand(mapInfo); refreshBar(); })] : []),
        ...(mapInfo && mapInfo.starts.length > 1 ? [seg('mapStart', 'Reset puts you', mapInfo.starts.map((s) => [s.id, s.name]), '', () => S.mapStart, (v) => { S.mapStart = v; saveS(); doReset(); refreshBar(); })] : []),
      ] },
      { tab: 'controller', title: 'Controller', items: [{ type: 'radio' },
        seg('stickMode', 'Stick mode (keyboard & touch)', [['2', 'Mode 2'], ['1', 'Mode 1'], ['3', 'Mode 3']], stickHelp),
        seg('touch', 'Touch sticks', [['auto', 'Auto'], ['on', 'On'], ['off', 'Off']]),
      ] },
      { tab: 'link', title: 'Autopilot', items: [
        { type: 'apinfo' },
        rng('rtlAlt', `RTL altitude (${ROTARY(AC) ? 'multirotors & heli' : 'planes'})`, ROTARY(AC) ? 5 : 20, ROTARY(AC) ? 60 : 120, 1, (v) => U.alt(v), ROTARY(AC) ? 'Climbs to this first (or stays higher), flies home, lands and disarms. Set it above the trees between you and the search area.' : 'Climbs to this while turning for home, then circles overhead until you take over.', () => S.rtlAlt[ROTARY(AC) ? 'rotary' : 'plane'], (v) => { S.rtlAlt[ROTARY(AC) ? 'rotary' : 'plane'] = v; }),
      ] },
      { tab: 'link', title: 'Sensors', items: [
        seg('lidar', 'Downward lidar', Object.entries(NAV.LIDARS).map(([k, l]) => [k, l.name]), 'Range to whatever is under the aircraft. Range drops with weaker reflectors: grass about half the rated range, dark asphalt about a third, wet asphalt less; snow reflects well. Beyond 35° of bank or out of range the estimate falls back to the barometer, which drifts and reads low at speed.'),
      ] },
      { tab: 'link', title: 'Radio & video', items: [
        seg('linkLoss', 'Signal & video loss', [[true, 'On'], [false, 'Off']],
          'Off means the aircraft is on the end of a wire: full link quality, a clean picture and no failsafe however far away or low down you fly. Everything below it stops mattering. Turn it off to go and look at terrain kilometres from where you stand.'),
        seg('rcLink', 'RC link', Object.entries(NAV.RCLINKS).map(([k, l]) => [k, l.name]), '900 MHz goes further and through trees better; 2.4 GHz has smaller antennas. A second without packets is a failsafe: RTL.'),
        seg('vtx', 'Video transmitter', Object.entries(NAV.VTXS).map(([k, l]) => [k, l.name]), 'Analog video fades to snow, then tears and drops out. Flying low and far costs signal (ground bounce), and so does flying straight overhead (antenna null).'),
        rng('rfNoise', 'Interference', 0, 100, 5, (v) => `${v}% · +${Math.round(0.3 * v)} dB`, 'Raises the noise floor for both links: a busy staging area, other pilots, a noisy BEC. The power line north of the field adds its own hiss when you fly near it.'),
        { type: 'linkinfo' },
      ] },
      { tab: 'display', title: 'View', items: [
        seg('view', 'View', [['los', 'LOS'], ['split', 'Split'], ['fpv', 'FPV']], 'Split puts LOS on top and FPV below when the screen is upright, side by side when it is wide.', () => S.view, (v) => setView(v)),
        seg('splitSwap', 'Split order', [[false, 'LOS first'], [true, 'FPV first']]),
        seg('losZoom', 'LOS zoom', [['off', 'Off'], ['mild', 'Mild'], ['strong', 'Strong']], 'Narrows your field of view as the model gets farther away, so it stays visible on a small screen.'),
        rng('fpvFov', 'FPV camera field of view', 80, 150, 5, (v) => `${v}°`),
        ...(VTOL(AC) ? [
          rng('camHover', 'FPV camera · hover (this aircraft)', CAM_HOVER[0], CAM_HOVER[1], 1, (v) => `${v > 0 ? '+' : ''}${v}°`,
            'Where the camera looks while it is standing on its tail, measured from the horizon. Negative looks down: 10° down keeps the ground, and you, in the picture instead of the sky.',
            () => camPair(AC).hover, (v) => setCamPair('hover', v)),
          rng('camFwd', 'FPV camera · forward flight (this aircraft)', CAM_FWD[0], CAM_FWD[1], 1, (v) => `${v}°`,
            `Where it looks once it has tipped over, measured from the direction of flight. The mount is bolted to the airframe, so getting from one of these to the other means swinging it about ${Math.round(90 - AC.trans.pitch * R2D)}° up over the ${AC.trans.time} s of the transition — the view pans up through the horizon as the nose comes down.`,
            () => camPair(AC).fwd, (v) => setCamPair('fwd', v)),
        ] : [
          rng('tilt', 'FPV camera tilt (this aircraft)', -20, 50, 1, (v) => `${v > 0 ? '+' : ''}${v}°`, 'Positive tilts the camera up. Quads usually fly 25–40° up.', () => tiltOf(), (v) => { S.tilt[AC.id] = v; }),
        ]),
      ] },
      { tab: 'display', title: 'OSD & readouts', items: [
        seg('osd', 'FPV OSD', [['full', 'Full'], ['min', 'Minimal'], ['off', 'Off']]),
        seg('hud', 'FPV OSD style', [['hud', 'HUD'], ['classic', 'Classic']], 'HUD: pitch ladder that rolls with the horizon, airspeed tape on the left, altitude tape and vario on the right, heading tape on top, bank scale and a flight-path marker showing where the aircraft is actually going. Classic: horizon line and numbers.'),
        seg('losInfo', 'LOS readout', [[true, 'On'], [false, 'Off']]),
        seg('stallCue', 'Stall indicator', [[false, 'Off'], [true, 'On']], 'Flashes STALL when a wing panel is stalled. Off is realistic; turn it on while you learn what a stall looks like.'),
        seg('iceCue', 'Ice indicator', [[true, 'On'], [false, 'Off']], 'Shows lift and thrust lost to ice. Real aircraft don’t tell you: turn it off and watch for the signs (more throttle for the same speed, a mushy climb, a stall at a higher speed, white leading edges).'),
        seg('eng', 'Engineering readout', [[false, 'Off'], [true, 'On']], 'Angle of attack, sideslip, load factor and stalled area per wing, plus air and pack temperature and ice.'),
        seg('units', 'Units', [['imp', 'ft · mph · °F'], ['met', 'm · km/h · °C']]),
      ] },
      { tab: 'racing', title: 'Gate course', items: [
        seg('course', 'Gate course', [[true, 'Timer on'], [false, 'Off']], 'Eight gates on an oval north of the runway. Fly them in order; an orange marker floats over the next one. Laps run from gate 1 back to gate 1.', null, (v) => { S.course = v; saveS(); courseReset(); ghostLoad(); buildSheet(); }),
      ] },
      { tab: 'racing', title: 'Ghost lap', items: [
        seg('ghost', 'Race a ghost', [['off', 'Off'], ['best', 'My best lap'], ['pick', 'The lap I picked']],
          'Every lap of the gate course is recorded at 20 Hz. The ghost flies one of them back beside you, translucent, in both views, with the split at every gate: − means you are up on it. Your quickest lap with each aircraft is kept in this browser.',
          () => S.ghost, (v) => { S.ghost = v; saveS(); ghostLoad(); buildSheet(); }),
        { type: 'pilot' },
        { type: 'laps' },
      ] },
      { tab: 'racing', title: 'Race other people', items: [
        seg('relay', 'Relay', [['off', 'Off']].concat(Object.entries(NET.TRANSPORTS).map(([k, t]) => [k, t.name])),
          () => (NET.TRANSPORTS[S.net.relay] ? NET.TRANSPORTS[S.net.relay].help : 'Everyone in the same room flies their own aircraft and sends where it is about twenty times a second. Gates are timed on your own machine.'),
          () => S.net.relay, (v) => { S.net.relay = v; saveS(); if (v === 'off') raceLeave(); else raceJoin(); buildSheet(); }),
        { type: 'room' },
        ...(S.net.relay === 'supabase' ? [{ type: 'supabase' }] : []),
        ...(S.net.relay === 'ws' ? [{ type: 'wsurl' }] : []),
        seg('col', 'Your colour', COLS.map((c, i) => [i, c[1]]), 'How your aircraft is painted for everyone else.',
          () => S.net.col, (v) => { S.net.col = Number(v); saveS(); if (race.r) { race.r.me.col = Number(v); race.r.hello(); } refreshRace(); }),
        seg('spec', 'Spectate', [[false, 'Fly'], [true, 'Watch only']], 'A spectator sends nothing and rides the view of whichever pilot they pick.',
          () => S.net.spec, (v) => { S.net.spec = v; saveS(); if (race.r) { race.r.me.spec = v; race.r.hello(); } if (!v) race.watch = null; refreshRace(); }),
        seg('coll', 'Aircraft touching', [['off', 'Fly through'], ['bump', 'Bump']], 'Worked out on each machine for itself: a knock off line, not a crash. The pilot who starts the countdown sets it for the race.',
          () => S.net.coll, (v) => { S.net.coll = v; saveS(); if (race.phase === 'off' || race.phase === 'lobby') race.coll = v; }),
        rng('laps', 'Laps in a race', 1, 10, 1, (v) => `${v}`, 'Set by whoever starts the countdown.', () => S.net.laps, (v) => { S.net.laps = v; if (race.phase === 'off' || race.phase === 'lobby') race.target = v; }),
        rng('rate', 'State messages', 5, 30, 5, (v) => `${v} a second`, 'How often your aircraft\u2019s position goes out. Lower it on a weak connection or to use less of a relay\u2019s quota.', () => S.net.rate, (v) => { S.net.rate = v; if (race.r) race.r.set('rate', v); }),
        rng('delay', 'Smoothing buffer', 60, 250, 10, (v) => `${v} ms`, 'Other pilots are drawn this far in the past, so there is always a message either side of them. Raise it if they stutter; lower it to see them closer to live.', () => S.net.delay, (v) => { S.net.delay = v; if (race.r) race.r.set('delay', v); }),
        { type: 'netinfo' },
      ] },
      { tab: 'weather', title: 'Weather', items: [
        { type: 'wxpresets' },
        rng('windSpd', 'Wind speed', 0, 20, 0.5, (v) => U.wind(v)),
        rng('windDir', 'Wind from', 0, 355, 5, (v) => `${v}° (${compass(v)})`, 'You stand facing north. The runway runs east–west, so 90° is a headwind for a runway takeoff.'),
        rng('gust', 'Gusts', 0, 100, 5, (v) => `${v}%`, 'Slow swings in wind speed and direction, as a share of the wind speed.'),
        rng('turb', 'Turbulence', 0, 100, 5, (v) => `${v}% · ${v < 10 ? 'smooth' : v < 35 ? 'light' : v < 70 ? 'moderate' : 'severe'}`, 'Dryden model: quick bumps and wing-rocking, stronger near the ground. Behind trees and the barn the wind also turns gusty and sinks, whatever this is set to.'),
        rng('tempF', 'Temperature', -20, 115, 1, (v) => UW.temp(v)),
        rng('rh', 'Humidity', 0, 100, 1, (v) => `${v}%`),
        rng('elevFt', 'Field elevation', 0, 12000, 250, (v) => (S.units === 'imp' ? `${v.toLocaleString()} ft` : `${Math.round(v * 0.3048).toLocaleString()} m`)),
        rng('altim', 'Altimeter setting', 28.5, 31, 0.01, (v) => UW.press(v)),
        seg('precip', 'Precipitation', Object.entries(FL.PRECIP).map(([k, p]) => [k, p.name]), 'Below freezing, drizzle and rain freeze on contact. Wet snow (around 32°F) sticks too.'),
        rng('fogVis', 'Fog / mist visibility', 100, 10000, 100, (v) => UW.vis(v), 'Fog only holds water when humidity is 95% or more. Precipitation cuts visibility further on its own.'),
        rng('ceilFt', 'Cloud ceiling', 0, 3000, 50, (v) => UW.ceil(v), 'Height of the overcast base above the field. Climb into it and you lose sight of the model from the ground; in FPV it goes white. Cloud below freezing ices you up.'),
        { type: 'da' },
        seg('packWarm', 'Battery temperature', [[false, 'Same as the air'], [true, 'Pre-warmed (86°F)']], 'A cold pack has higher internal resistance and less usable capacity, so it sags hard on a punch. It warms as you fly.', null, (v) => { S.packWarm = v; saveS(); doReset(); }),
      ] },
      { tab: 'graphics', title: 'Graphics', items: [
        seg('quality', 'Render resolution', [[0.6, 'Fast'], [0.8, 'Balanced'], [1, 'Sharp'], ['dev', 'Device']], 'Lower it if the frame rate drops.'),
        seg('scenery', 'Scenery', [['low', 'Light'], ['med', 'Normal'], ['high', 'Dense']]),
        seg('aa', 'Smooth edges', [[false, 'Off'], [true, 'On']], 'Takes effect after a reload.'),
        seg('fps', 'Frame rate', [[false, 'Hide'], [true, 'Show']]),
      ] },
      { tab: 'graphics', title: 'Sound', items: [
        seg('sound', 'Motor sound', [[true, 'On'], [false, 'Off']]),
      ] },
      { tab: 'aircraft', title: 'Aircraft files', items: [{ type: 'files' }] },
      { tab: 'builder', title: 'Build an aircraft', items: [{ type: 'builder' }] },
      { tab: 'model', title: `Flight model · ${AC.name}`, items: [{ type: 'notes' }] },
    ];
  }
  function applySetting(k) {
    if (k === 'scenery') buildWorld(S.scenery);
    if (k === 'quality') resize();
    if (WX_KEYS.includes(k) || k === 'windDir') {
      updateAtmos(); const n = $('#daBox'); if (n) n.innerHTML = daHtml();
      if (WX_KEYS.includes(k) && S.wxPreset !== 'custom') { S.wxPreset = 'custom'; saveS(); document.querySelectorAll('#wxPre button').forEach((b) => b.setAttribute('aria-pressed', 'false')); }
    }
    if (k === 'battery') env.battery = S.battery;
    if (k === 'crashes') env.crashes = S.crashes;
    if (k === 'aero') {
      env.hifi = S.aero !== 'std';
      // a fine build is a different aircraft object (more strips), so rebuild them all
      for (const id of Object.keys(SRC)) installDef(SRC[id].def, SRC[id].meta, SRC[id].spec, SRC[id].builtin);
      perfCache = { key: '', html: '' }; stallVsCache = { k: '', Vs: 10 };
      setAircraft(S.aircraft);
    }
    if (k === 'stickMode') { homeSticks(); refreshWelcomeKeys(); }
    if (k === 'touch' || k === 'stickMode') refreshTouch();
    if (k === 'aa') toast('Smooth edges applies after you reload the page');
    if (k === 'units' || k === 'rcLink' || k === 'vtx' || k === 'rfNoise' || k === 'linkLoss' || k === 'stickMode') buildSheet();
  }
  function daHtml() {
    const a = updateAtmos(), w0 = FL.weatherAt(wxBase, 10), wc = S.ceilFt > 0 ? FL.weatherAt(wxBase, S.ceilFt * 0.3048 + 5) : null;
    const ice = (w) => w && w.lwc > 0 && w.T <= 0;
    const risk = ice(w0) ? `Yes, near the ground (${(w0.lwc * 1000).toFixed(2)} g/m³ supercooled water)` : ice(wc) ? 'In the cloud' : a.Tc <= 2 && (S.precip !== 'none' || S.ceilFt > 0 || S.rh >= 95) ? 'Marginal: near freezing' : 'No';
    const ft = (x) => (S.units === 'imp' ? `${Math.round(x).toLocaleString()} ft` : `${Math.round(x * 0.3048).toLocaleString()} m`);
    return `<div class="kv">
      <span>Air density</span><span>${a.rho.toFixed(3)} kg/m³ (${((a.rho / 1.225) * 100).toFixed(0)}% of sea level)</span>
      <span>Density altitude</span><span>${ft(a.daFt)}</span>
      <span>Pressure altitude</span><span>${ft(a.paFt)}</span>
      <span>Dew point</span><span>${UW.tempC(a.dewC)} (spread ${Math.round(((a.Tc - a.dewC) * 9) / 5)}°F)</span>
      <span>Visibility</span><span>${UW.vis(Math.round(w0.visM)).replace('Unlimited', '10+ km')}</span>
      <span>Icing</span><span>${risk}</span>
      <span>Pack at reset</span><span>${UW.tempC(packStartC())}, ${Math.round(FL.battR(AC.batt, packStartC()) * 1000)} mΩ, ${Math.round(FL.capF(packStartC()) * 100)}% capacity</span></div>`;
  }
  function applyPreset(id) {
    const p = WX_PRESETS.find((x) => x[0] === id);
    if (!p) return;
    Object.assign(S, p[3]); S.wxPreset = id; saveS(); updateAtmos(); doReset(); buildSheet();
    toast(`${p[1]}: ${p[2]}`);
  }
  const TABS = [['aircraft', 'Aircraft'], ['training', 'Training'], ['range', 'Target range'], ['builder', 'Builder'], ['controller', 'Controller'], ['map', 'Map'], ['racing', 'Racing'], ['weather', 'Weather'], ['link', 'Link & sensors'], ['display', 'Display'], ['graphics', 'Graphics & sound'], ['model', 'Flight model']];
  function setTab(t) { if (S.sheetTab !== t) { S.sheetTab = t; saveS(); $('#sheet').scrollTop = 0; } buildSheet(); }
  function buildSheet() {
    const body = $('#shBody');
    const scroll = $('#sheet').scrollTop;
    body.innerHTML = '';
    if (!TABS.some(([t]) => t === S.sheetTab)) S.sheetTab = 'aircraft';
    const tabs = $('#shTabs');
    tabs.innerHTML = TABS.map(([t, l]) => `<button type="button" role="tab" id="tab-${t}" aria-selected="${t === S.sheetTab}">${l}</button>`).join('');
    tabs.querySelectorAll('button').forEach((b0, i) => b0.addEventListener('click', () => setTab(TABS[i][0])));
    for (const sec of schema()) {
      if (sec.tab !== S.sheetTab) continue;
      const el = document.createElement('section');
      el.innerHTML = `<h3>${sec.title}</h3>`;
      for (const it of sec.items) {
        const box = document.createElement('div'); box.className = 'set';
        if (it.type === 'seg') {
          const cur = it.get ? it.get() : S[it.key];
          const help = typeof it.help === 'function' ? it.help() : it.help;
          box.innerHTML = `<div class="lab"><span>${it.label}</span></div><div class="seg" role="group" aria-label="${it.label}">${it.opts.map(([v, l], i) => `<button type="button" id="set-${it.key}-${i}" aria-pressed="${String(cur) === String(v)}">${l}</button>`).join('')}</div>${help ? `<div class="help">${help}</div>` : ''}`;
          box.querySelectorAll('button').forEach((b, i) => b.addEventListener('click', () => {
            const v = it.opts[i][0];
            if (it.set) it.set(v); else { S[it.key] = v; saveS(); applySetting(it.key); }
            box.querySelectorAll('button').forEach((x, j) => x.setAttribute('aria-pressed', String(j === i)));
          }));
        } else if (it.type === 'range') {
          const id = `set-${it.key}`;
          const val0 = it.get ? it.get() : S[it.key];
          box.innerHTML = `<label for="${id}"><span>${it.label}</span><output id="${id}-o">${it.fmt(val0)}</output></label><input type="range" id="${id}" min="${it.min}" max="${it.max}" step="${it.step}" value="${val0}">${it.help ? `<div class="help">${it.help}</div>` : ''}`;
          const inpEl = box.querySelector('input'), out = box.querySelector('output');
          inpEl.addEventListener('input', () => { const v = Number(inpEl.value); if (it.set) it.set(v); else S[it.key] = v; out.textContent = it.fmt(v); saveS(); applySetting(it.key); });
        } else if (it.type === 'apinfo') {
          box.innerHTML = `<div class="help">Autopilot modes, ArduPilot-style. <b>J</b> alt hold (throttle stick climbs and sinks; ${ROTARY(AC) ? 'sticks still tilt' : 'roll stick banks, throttle sets speed'}), <b>K</b> loiter (${ROTARY(AC) ? 'holds a GPS position; sticks fly it around' : 'circles where you are'}), <b>G</b> RTL. Any flight-mode switch, or <b>M</b>, takes back control. Map them to radio switches under Controller. If the RC link drops for a second the aircraft starts an RTL by itself; when the link comes back it keeps going until you switch modes.</div>`;
        } else if (it.type === 'linkinfo' && !S.linkLoss) {
          box.innerHTML = '<div class="help">Signal and video loss are off, so none of these apply: the link is perfect at any range.</div>';
        } else if (it.type === 'linkinfo') {
          const rc = NAV.RCLINKS[S.rcLink], vt = NAV.VTXS[S.vtx], n = 0.3 * S.rfNoise;
          const rangeOf = (L, thr, h) => { let far = 0; for (let d = 20; d < 100000; d *= 1.04) if (NAV.received(L, d, h, Math.atan2(h, d), 0) > thr) far = d; return far; };
          const km = (m) => (S.units === 'imp' ? `${(m / 1609.34).toFixed(1)} mi` : `${(m / 1000).toFixed(1)} km`);
          box.innerHTML = `<div class="kv">
            <span>RC range, 40 m up, clear line</span><span>${km(rangeOf(rc, rc.sens + n, 40))}</span>
            <span>Video clean to</span><span>${km(rangeOf(vt, NAV.VIDEO_FLOOR + NAV.VIDEO_CLEAN + n, 40))} (40 m up) · ${km(rangeOf(vt, NAV.VIDEO_FLOOR + NAV.VIDEO_CLEAN + n, 3))} (3 m up)</span>
            <span>Video gone at</span><span>${km(rangeOf(vt, NAV.VIDEO_FLOOR + n, 40))}</span>
            <span>Each tree / building in the way</span><span>RC −${rc.f < 1000 ? 3 : 6} / −${rc.f < 1000 ? 10 : 18} dB · video −10 / −25 dB</span></div>`;
        } else if (it.type === 'wxpresets') {
          const cur = WX_PRESETS.find((x) => x[0] === S.wxPreset);
          box.innerHTML = `<div class="lab"><span>Presets</span></div><div class="seg wrap" id="wxPre" role="group" aria-label="Weather presets">${WX_PRESETS.map(([id, nm]) => `<button type="button" data-id="${id}" aria-pressed="${S.wxPreset === id}">${nm}</button>`).join('')}</div><div class="help">${cur ? esc(cur[2]) : 'Custom conditions. Pick a preset to start from, then adjust anything below.'}</div>`;
          box.querySelectorAll('button').forEach((b0) => b0.addEventListener('click', () => applyPreset(b0.dataset.id)));
        } else if (it.type === 'da') {
          box.id = 'daBox'; box.innerHTML = daHtml();
        } else if (it.type === 'targetrange') {
          // not 'range': that is already the slider type, and a panel called
          // 'range' was quietly handed to the slider renderer
          box.id = 'rangeBox'; box.innerHTML = rangeHtml();
          wireRangeBox(box);
        } else if (it.type === 'payload') {
          box.id = 'payBox'; box.innerHTML = payHtml();
          wirePayBox(box);
        } else if (it.type === 'maps') {
          box.id = 'mapBox';
          buildMapPanel(box);
        } else if (it.type === 'radio') {
          box.innerHTML = `<div class="radio-box"><div class="name" id="rbName"></div><div class="actions" style="justify-content:flex-start"><button class="btn small" id="rbCtl">Controls &amp; buttons</button><button class="btn small" id="rbSetup">Guided setup</button></div><div class="revrow"><span>Reverse</span><div class="actions" id="rbRev">${revButtons(prof())}</div></div><div class="help">If a stick works backwards, press its button above; press again to put it back. One profile per controller (your HOTAS, your radio…), picked automatically when you plug it in. Each keeps its own stick mapping, button names and actions, rates and expo.</div></div>`;
          box.querySelector('#rbCtl').addEventListener('click', () => { closeSheet(); openCtl(); });
          box.querySelectorAll('[data-rev]').forEach((b) => b.addEventListener('click', () => flipRev(b.dataset.rev)));
          box.querySelector('#rbSetup').addEventListener('click', () => { closeSheet(); openWizard(); });
        } else if (it.type === 'rates' && ROTARY(AC)) {
          const RT = S.fc[AC.id];
          let h = '<div class="rates rates4"><span class="hd">Axis</span><span class="hd">Centre °/s</span><span class="hd">Max °/s</span><span class="hd">Expo</span>';
          for (const [k, l] of [['roll', 'Roll'], ['pitch', 'Pitch'], ['yaw', 'Yaw']]) {
            h += `<span>${l}</span>`;
            for (const [f, mn, mx, st0] of [['c', 10, 300, 5], ['m', 100, 1800, 10], ['e', 0, 1, 0.05]])
              h += `<label for="fc-${k}-${f}"><output id="fc-${k}-${f}-o">${RT[k][f]}</output><input type="range" id="fc-${k}-${f}" min="${mn}" max="${mx}" step="${st0}" value="${RT[k][f]}"></label>`;
          }
          box.innerHTML = h + '</div><div class="help">Betaflight “Actual” rates: centre sensitivity, max rate at full stick, expo. Enter your quad’s numbers from the Betaflight Rates tab to make it feel the same. Set your radio’s expo to 0 for this.</div>';
          for (const [k] of [['roll'], ['pitch'], ['yaw']]) for (const f of ['c', 'm', 'e']) {
            const e = box.querySelector(`#fc-${k}-${f}`), o = box.querySelector(`#fc-${k}-${f}-o`);
            e.addEventListener('input', () => { RT[k][f] = Number(e.value); o.textContent = e.value; saveS(); });
          }
        } else if (it.type === 'rates') {
          const RE = rateSource(true);
          const ax = AC.kind === 'wing' ? [['a', 'Roll'], ['e', 'Pitch']] : [['a', 'Aileron'], ['e', 'Elevator'], ['r', 'Rudder']];
          let h = '<div class="rates"><span class="hd">Axis</span><span class="hd">Rate</span><span class="hd">Expo</span>';
          for (const [k, l] of ax) {
            h += `<span>${l}</span><label for="rt-${k}"><output id="rt-${k}-o">${RE.rates[k]}%</output><input type="range" id="rt-${k}" min="30" max="100" step="5" value="${RE.rates[k]}"></label>`;
            h += `<label for="ex-${k}"><output id="ex-${k}-o">${RE.expo[k]}%</output><input type="range" id="ex-${k}" min="0" max="80" step="5" value="${RE.expo[k]}"></label>`;
          }
          h += '</div>';
          const throws = AC.kind === 'wing' ? `Full stick = ${Math.round(AC.defl.a * R2D)}° elevon for roll, ${Math.round(AC.defl.e * R2D)}° for pitch.` : `Full stick = ${Math.round(AC.defl.a * R2D)}° aileron, ${Math.round(AC.defl.e * R2D)}° elevator, ${Math.round(AC.defl.r * R2D)}° rudder.`;
          box.innerHTML = `<div class="help">Applies to: <b>${esc(RE.label)}</b></div>` + h + `<div class="help">${throws} If your radio already applies rates and expo, set expo here to 0% for its profile.</div>`;
          for (const [k] of ax) for (const [pre, obj, unit] of [['rt', 'rates', '%'], ['ex', 'expo', '%']]) {
            const e = box.querySelector(`#${pre}-${k}`), o = box.querySelector(`#${pre}-${k}-o`);
            e.addEventListener('input', () => { RE[obj][k] = Number(e.value); o.textContent = e.value + unit; RE.save(); });
          }
        } else if (it.type === 'pilot') {
          box.innerHTML = `<label for="setPilot"><span>Your name</span></label><input class="txt" type="text" id="setPilot" maxlength="16" placeholder="Pilot" value="${esc(S.pilot)}"><div class="help">Goes on the laps you export, and on your aircraft when you race other people.</div>`;
          const e = box.querySelector('input');
          e.addEventListener('input', () => { S.pilot = e.value.slice(0, 16); saveS(); });
        } else if (it.type === 'laps') {
          const all = LAPS.list(), pick = S.ghostPick;
          const head = '<div class="lab"><span>Saved laps</span></div>';
          const tail = `<div class="setrow"><label class="btn small" for="lapFile">Load a lap file…<input type="file" id="lapFile" accept=".json,application/json" hidden></label></div>`
            + '<div class="help">Lap files are small JSON files (about 20 KB a minute). Send one to a friend and they can race your lap, and the laps they send you show up here.</div>';
          if (!LAPS.available) box.innerHTML = head + '<div class="help">This browser is not letting the page store anything, so laps cannot be kept between sessions.</div>' + tail;
          else if (!all.length) box.innerHTML = head + '<div class="help">Nothing saved yet. Fly a lap of the gate course and your quickest one with each aircraft is kept here.</div>' + tail;
          else box.innerHTML = head + `<div class="laps">${all.map((l, i) => {
            const chosen = pick && pick.course === l.course && pick.slot === l.slot;
            const who = l.slot.indexOf('@') >= 0 ? l.pilot || l.slot.slice(l.slot.indexOf('@') + 1) : 'you';
            const acn = ACS[l.aircraft] ? ACS[l.aircraft].name : l.aircraft;
            return `<div class="lap${chosen && S.ghost === 'pick' ? ' on' : ''}"><b>${fmtLap(l.time)}</b><span>${esc(acn)} · ${esc(who)} · ${esc(l.course)}</span><span class="acts"><button type="button" class="btn small" data-race="${i}">${chosen && S.ghost === 'pick' ? 'Racing' : 'Race'}</button><button type="button" class="btn small" data-exp="${i}">Save file</button><button type="button" class="btn small" data-del="${i}">Delete</button></span></div>`;
          }).join('')}</div>` + tail;
          box.querySelectorAll('[data-race]').forEach((b0) => b0.addEventListener('click', () => {
            const l = all[Number(b0.dataset.race)];
            S.ghostPick = { course: l.course, slot: l.slot }; S.ghost = 'pick'; saveS(); ghostLoad(); buildSheet();
            toast(l.course === world.courseId ? `Racing the ${fmtLap(l.time)} lap` : `That lap is on ${l.course}; this field flies ${world.courseId}`);
          }));
          box.querySelectorAll('[data-exp]').forEach((b0) => b0.addEventListener('click', () => lapExport(all[Number(b0.dataset.exp)])));
          box.querySelectorAll('[data-del]').forEach((b0) => b0.addEventListener('click', () => {
            if (!b0.dataset.sure) { b0.dataset.sure = '1'; b0.textContent = 'Sure?'; return; }
            const l = all[Number(b0.dataset.del)];
            LAPS.del(l.course, l.slot);
            if (S.ghostPick && S.ghostPick.course === l.course && S.ghostPick.slot === l.slot) { S.ghostPick = null; if (S.ghost === 'pick') S.ghost = 'best'; saveS(); }
            ghostLoad(); buildSheet();
          }));
          const fi = box.querySelector('#lapFile');
          if (fi) fi.addEventListener('change', () => { if (fi.files && fi.files[0]) lapImport(fi.files[0]); fi.value = ''; });
        } else if (it.type === 'files') {
          renderFiles(box);
        } else if (it.type === 'builder') {
          renderBuilder(box);
        } else if (it.type === 'training') {
          renderTraining(box);
        } else if (it.type === 'room') {
          box.innerHTML = `<label for="setRoom"><span>Room code</span></label><div class="setrow"><input class="txt" type="text" id="setRoom" maxlength="12" placeholder="e.g. ${NET.roomCode()}" value="${esc(S.net.room)}" style="flex:1 1 120px"><button type="button" class="btn small" id="roomNew">New code</button><button type="button" class="btn small" id="roomJoin">${race.r ? 'Rejoin' : 'Join'}</button></div><div class="help">Everyone who types the same code is in the same room. Tell your friends the code, not the key.</div>`;
          const e = box.querySelector('#setRoom');
          e.addEventListener('input', () => { S.net.room = NET.cleanCode(e.value); saveS(); });
          box.querySelector('#roomNew').addEventListener('click', () => { S.net.room = NET.roomCode(); e.value = S.net.room; saveS(); });
          box.querySelector('#roomJoin').addEventListener('click', () => { if (S.net.relay === 'off') { toast('Pick a relay first.'); return; } raceJoin(); buildSheet(); });
        } else if (it.type === 'supabase') {
          box.innerHTML = `<label for="setSbUrl"><span>Supabase project URL</span></label><input class="txt" type="text" id="setSbUrl" placeholder="https://xxxx.supabase.co" value="${esc(S.net.url)}">
            <label for="setSbKey"><span>Anon key</span></label><input class="txt" type="text" id="setSbKey" placeholder="eyJ…" value="${esc(S.net.key)}">
            <div class="help">Kept in this browser only, never in the page. Make a free project, then Project Settings → API for both. The anon key is the public one; it is in every Supabase web app. supabase-js is loaded from <code>${esc(NET.SUPABASE_CDN)}</code> the first time you connect.</div>`;
          box.querySelector('#setSbUrl').addEventListener('input', (ev) => { S.net.url = ev.target.value.trim(); saveS(); });
          box.querySelector('#setSbKey').addEventListener('input', (ev) => { S.net.key = ev.target.value.trim(); saveS(); });
        } else if (it.type === 'wsurl') {
          box.innerHTML = `<label for="setWs"><span>Relay address</span></label><input class="txt" type="text" id="setWs" placeholder="wss://your-worker.workers.dev" value="${esc(S.net.ws)}"><div class="help">Any relay that sends a room\u2019s frames back to the rest of the room. The room code goes on as <code>?room=</code>.</div>`;
          box.querySelector('input').addEventListener('input', (ev) => { S.net.ws = ev.target.value.trim(); saveS(); });
        } else if (it.type === 'netinfo') {
          const R = race.r;
          const st2 = R ? (R.status === 'open' ? `in room ${R.room}` : race.note || R.status) : 'not connected';
          const bw = R ? `${(R.stats.upBps / 1024).toFixed(2)} KB/s up \u00b7 ${(R.stats.downBps / 1024).toFixed(2)} KB/s down` : '\u2014';
          box.innerHTML = `<div class="kv"><span>Status</span><span>${esc(st2)}</span><span>Pilots</span><span>${R ? R.peers.size + 1 : 0}</span><span>Bandwidth</span><span>${bw}</span><span>A state message</span><span>${NET.STATE_BYTES} B + framing, ${S.net.rate} a second</span></div>`
            + '<div class="help">Live racing needs the page served over the internet \u2014 <b>realpapanerf.github.io/flightline-sim</b>. The claude.ai artifact build cannot open connections of its own, so only <i>This browser</i> works there. Everything else in the sim works offline exactly as before.</div>';
        } else if (it.type === 'notes') {
          box.innerHTML = notesHtml() + weatherNotesHtml() + navNotesHtml();
        }
        el.appendChild(box);
      }
      body.appendChild(el);
    }
    refreshCtlStatus();
    $('#sheet').scrollTop = scroll;
  }
  /* ---------- Settings → Aircraft: files in and out ---------- */
  const KIND_TAG = { conventional: 'PLANE', wing: 'WING', quad: 'QUAD', heli: 'HELI' };
  function msgHtml(m) {
    if (!m) return '';
    if (m.loading) return `<div class="help">Loading ${esc(m.from)}…</div>`;
    const bad = (m.errors || []).length ? `<div class="help" style="color:var(--bad)"><b>${esc(m.from)} did not load.</b> ${m.errors.map(esc).join(' · ')}</div>` : '';
    const good = m.ok ? `<div class="help" style="color:var(--good)"><b>${m.all ? esc(m.all) : `${esc(m.from)} loaded as “${esc(m.id)}”`}.</b>${m.all ? ` ${esc(m.id)}` : ''}</div>` : '';
    const warn = (m.warnings || []).length ? `<div class="help" style="color:var(--warn)">${m.warnings.length} thing${m.warnings.length > 1 ? 's were' : ' was'} changed to keep the numbers sane: ${m.warnings.map(esc).join(' · ')}</div>` : '';
    return good + bad + warn;
  }
  function renderFiles(box) {
    const s = SRC[AC.id] || {}, mine = Object.keys(SRC).filter((id) => !SRC[id].builtin);
    const meta = [s.meta && s.meta.author ? `by ${esc(s.meta.author)}` : '', s.meta && s.meta.version ? `v${esc(s.meta.version)}` : '', s.builtin ? 'built in' : 'imported'].filter(Boolean).join(' · ');
    let h = `<div class="radio-box"><div class="name"><b>${esc(AC.name)}</b><br><span class="help">${meta}${s.spec ? ' · has a build sheet' : ''}</span></div>
      <div class="setrow"><button class="btn small" id="acExp">Export this aircraft</button>
      <button class="btn small" id="acImp">Import aircraft file</button>
      <button class="btn small" id="acBld">${s.spec ? 'Edit in the builder' : 'Open the builder'}</button>
      <button class="btn small" id="acPrompt">Copy the design prompt</button></div>
      <div class="help">The design prompt turns a build list into an aircraft file: copy it, paste it into a chat with Claude, give it your frame, motor, prop, cells and all-up weight, and import the JSON it writes back.</div>
      ${s.def && s.def.notes ? `<div class="help"><b>Notes in the file:</b> ${esc(s.def.notes)}</div>` : ''}
      <div class="help">An aircraft file is JSON: a few hundred numbers, nothing that can run. Every number is checked and clamped on the way in, and anything that gets changed is listed here. The format is in <b>docs/aircraft-format.md</b>.</div>${msgHtml(impMsg)}</div>`;
    if (mine.length) h += `<div class="laps" style="margin-top:10px">${mine.map((id) => `<div class="lap${id === AC.id ? ' on' : ''}"><b>${KIND_TAG[ACS[id].kind] || 'PLANE'}</b><span>${esc(ACS[id].name)}<br><span class="help">${esc(id)}${SRC[id].meta.author ? ' · by ' + esc(SRC[id].meta.author) : ''}</span></span><div class="acts">
      <button class="btn small" data-fly="${esc(id)}">Fly</button><button class="btn small" data-exp="${esc(id)}">Export</button><button class="btn small" data-del="${esc(id)}">Remove</button></div></div>`).join('')}</div>`;
    else h += '<div class="help" style="margin-top:8px">No imported aircraft yet. Import a file, load one from the aircraft folder, or build one in the builder.</div>';
    // the aircraft/ folder beside the page, and any URL
    if (canFetch()) {
      h += `<div class="setrow" style="margin-top:12px"><button class="btn small" id="acDir">Aircraft from this site’s folder</button></div>`;
      if (folder) {
        if (folder.loading) h += '<div class="help">Loading aircraft/index.json…</div>';
        else if (folder.error) h += `<div class="help" style="color:var(--warn)">aircraft/index.json: ${esc(folder.error)}. There may not be one yet.</div>`;
        else if (!folder.items.length) h += '<div class="help">The folder list is empty.</div>';
        else h += `<div class="setrow" style="margin:6px 0"><button class="btn small primary" id="acDirAll">Load all ${folder.items.length}</button></div>`
          + `<div class="laps">${folder.items.map((x) => `<div class="lap"><b>${KIND_TAG[x.kind] || '·'}</b><span>${esc(x.name || x.file)}<br><span class="help">${esc(x.blurb || x.file)}</span></span><div class="acts"><button class="btn small" data-url="aircraft/${esc(x.file)}">Load</button></div></div>`).join('')}</div>`;
      }
      h += `<div class="setrow" style="margin-top:8px"><input class="txt" id="acUrl" type="text" placeholder="https://… a raw aircraft .json URL" style="flex:1 1 200px"><button class="btn small" id="acUrlGo">Load</button></div>
        <div class="help">A URL only works if the other site allows cross-origin reads; GitHub’s <b>raw.githubusercontent.com</b> does.</div>`;
    } else {
      h += '<div class="help" style="margin-top:10px">Opened from a file, so loading by URL is off. The web version can read the site’s <b>aircraft/</b> folder.</div>';
    }
    box.innerHTML = h;
    box.querySelector('#acExp').addEventListener('click', () => exportAircraft(AC.id));
    box.querySelector('#acImp').addEventListener('click', importAircraftPick);
    box.querySelector('#acBld').addEventListener('click', () => bldOpen(s.spec ? AC.id : null));
    box.querySelector('#acPrompt').addEventListener('click', () => copyPrompt(PROMPTS.aircraft, 'aircraft design'));
    const dir = box.querySelector('#acDir'); if (dir) dir.addEventListener('click', browseFolder);
    const all = box.querySelector('#acDirAll'); if (all) all.addEventListener('click', loadFolderAll);
    const go = box.querySelector('#acUrlGo');
    if (go) go.addEventListener('click', () => { const u = box.querySelector('#acUrl').value.trim(); if (u) loadAircraftUrl(u, true); });
    box.querySelectorAll('[data-fly]').forEach((b0) => b0.addEventListener('click', () => setAircraft(b0.dataset.fly)));
    box.querySelectorAll('[data-exp]').forEach((b0) => b0.addEventListener('click', () => exportAircraft(b0.dataset.exp)));
    box.querySelectorAll('[data-del]').forEach((b0) => b0.addEventListener('click', () => { const id = b0.dataset.del; if (confirm(`Remove ${ACS[id].name}? Export it first if you want to keep it.`)) removeAircraft(id); }));
    box.querySelectorAll('[data-url]').forEach((b0) => b0.addEventListener('click', () => loadAircraftUrl(b0.dataset.url, true)));
  }

  /* ---------- Settings → Builder: the preview ----------
     The build sheet is twenty numbers, and twenty numbers do not tell you
     that you have just drawn a plank with a tail or put the pack under the
     props. So the builder draws the aircraft the sheet describes, from the
     same mesh code the sim flies, turning on a grid you can read the size
     off, with the control surfaces sweeping and the props turning.

     It has a WebGL context of its own, because the flight view owns its
     canvas and its viewport and sharing one would mean rebuilding the
     world's uniforms twice a frame. A buffer belongs to the context that
     made it, which is what `MR` above is for.

     The canvas element is created once and moved into the panel, never
     recreated: the builder rebuilds its whole form on every keystroke, and a
     canvas that came and went with it would leak a WebGL context per
     character typed. */
  const pv = {
    R: null, canvas: null, model: null, grid: null, err: null,
    yaw: 0.7, pitch: 0.3, zoom: 1, auto: true, drag: null, t: 0, rad: 1, mid: 0, dims: '',
  };
  const PV_SUN = (() => { const v = [0.4, 0.82, 0.42], l = Math.hypot(...v); return v.map((x) => x / l); })();
  /* Lengths here are model-shop lengths, not flying ones: a 5-inch quad is
     350 mm across and U.dist would round it to "1 ft". Inches and millimetres
     under a metre, feet and metres over it. */
  const pvLen = (m) => (S.units === 'imp'
    ? (m < 0.3048 ? `${(m / 0.0254).toFixed(1)} in` : `${(m * 3.28084).toFixed(1)} ft`)
    : (m < 1 ? `${Math.round(m * 1000)} mm` : `${m.toFixed(2)} m`));
  function pvInit() {
    if (pv.canvas || pv.err) return;
    const c = document.createElement('canvas');
    c.id = 'bldView';
    c.setAttribute('aria-label', 'The aircraft the build sheet describes');
    let r = null;
    try { r = GLR.create(c, true); } catch (e) { r = null; }
    if (!r) { pv.err = 'This browser would not give the preview a WebGL context of its own.'; return; }
    pv.canvas = c; pv.R = r;
    const gl2 = r.gl, L2 = r.L;
    gl2.useProgram(r.prog);
    gl2.uniform3fv(L2.uSun, PV_SUN);
    gl2.uniform3fv(L2.uSkyAmb, [0.56, 0.6, 0.66]);
    gl2.uniform3fv(L2.uGndAmb, [0.26, 0.27, 0.3]);
    gl2.uniform3fv(L2.uSunCol, [0.85, 0.82, 0.75]);
    gl2.uniform3fv(L2.uFog, [0.09, 0.12, 0.14]);
    gl2.uniform2fv(L2.uFogRange, [40, 200]);
    gl2.uniform1f(L2.uFogK, 0);
    gl2.enable(gl2.DEPTH_TEST);
    gl2.disable(gl2.CULL_FACE);
    gl2.clearColor(0.078, 0.105, 0.125, 1);
    // drag to turn it, wheel or pinch to come closer
    const at = (ev) => (ev.touches && ev.touches[0] ? ev.touches[0] : ev);
    const down = (ev) => { const e0 = at(ev); pv.drag = { x: e0.clientX, y: e0.clientY }; pv.auto = false; };
    const move = (ev) => {
      if (!pv.drag) return;
      const e0 = at(ev);
      pv.yaw -= (e0.clientX - pv.drag.x) * 0.012;
      pv.pitch = clamp(pv.pitch + (e0.clientY - pv.drag.y) * 0.008, -1.3, 1.3);
      pv.drag = { x: e0.clientX, y: e0.clientY };
      ev.preventDefault();
    };
    const up = () => { pv.drag = null; };
    c.addEventListener('pointerdown', down);
    addEventListener('pointermove', move, { passive: false });
    addEventListener('pointerup', up);
    c.addEventListener('wheel', (ev) => { pv.zoom = clamp(pv.zoom * (ev.deltaY > 0 ? 1.12 : 0.89), 0.45, 3); ev.preventDefault(); }, { passive: false });
  }
  function pvFree() {
    if (!pv.R || !pv.model) return;
    for (const p0 of pv.model.parts) GLR.freeMesh(pv.R, p0.mesh);
    for (const pr of pv.model.props) { GLR.freeMesh(pv.R, pr.blades); GLR.freeMesh(pv.R, pr.disc); }
    pv.model = null;
  }
  /* A ground grid under it, in squares you can count. The square is a round
     number chosen so there are eight or so across the aircraft, which is what
     turns "it looks about right" into "that wing is 1.2 m". */
  function pvGrid(rad) {
    if (pv.grid) GLR.freeMesh(pv.R, pv.grid.mesh);
    const raw = (2 * rad) / 8;
    const pow = Math.pow(10, Math.floor(Math.log10(raw)));
    const cell = [1, 2, 5, 10].map((k) => k * pow).find((v) => v >= raw * 0.85) || pow * 10;
    const n = Math.ceil((rad * 1.6) / cell);
    const g = new Geo(), dim = [0.24, 0.3, 0.35], lit = [0.42, 0.52, 0.6];
    const w = cell * 0.012;
    for (let i = -n; i <= n; i++) {
      const col = i === 0 ? lit : dim, x = i * cell, ext = n * cell;
      g.quad([x - w, 0, -ext], [x + w, 0, -ext], [x + w, 0, ext], [x - w, 0, ext], col);
      g.quad([-ext, 0, x - w], [ext, 0, x - w], [ext, 0, x + w], [-ext, 0, x + w], col);
    }
    pv.grid = { mesh: GLR.mesh(pv.R, g), cell };
  }
  // the model the sheet describes, built in the preview's own context
  function pvBuild(ac) {
    if (!pv.R) pvInit();
    if (!pv.R) return;
    pvFree();
    const keep = MR;
    MR = pv.R;
    try { pv.model = modelFor(ac); } catch (e) { pv.model = null; pv.err = e.message; } finally { MR = keep; }
    if (!pv.model) return;
    // how big it is: the span, and anything that sticks out further
    let rad = 0.5 * (ac.b || 1);
    for (const pt of ac.points || []) rad = Math.max(rad, Math.hypot(pt.p[0], pt.p[1], pt.p[2]));
    for (const wh of ac.wheels || []) rad = Math.max(rad, Math.hypot(wh.p[0], wh.p[1], wh.p[2]));
    let lo = 0, hi = 0;
    for (const pt of (ac.points || []).concat(ac.wheels || [])) { lo = Math.min(lo, -pt.p[2]); hi = Math.max(hi, -pt.p[2]); }
    pv.rad = Math.max(rad, 0.05);
    pv.mid = (lo + hi) / 2;
    pv.low = lo;
    pvGrid(pv.rad);
    const len = (ac.points || []).reduce((a, pt) => Math.max(a, Math.abs(pt.p[0])), 0) * 2;
    pv.dims = `span ${pvLen(ac.b)} · length ${pvLen(Math.max(len, 0.05))} · grid squares ${pvLen(pv.grid.cell)}`;
  }
  /* A stand-in state: props turning, control surfaces sweeping, gear down.
     An aileron you can watch move is the quickest way to see that you have
     put it on the wrong half of the wing. */
  function pvState() {
    const t = pv.t, sw = Math.sin(t * 1.1), sw2 = Math.sin(t * 0.7);
    return {
      p: [0, 0, -5], q: [1, 0, 0, 0], thr: 0.35, n: 0.35, mot: [0.35, 0.35, 0.35, 0.35],
      om: 1, tilt: [0, 0], gear: 1,
      sa: sw, se: 0.6 * sw2, sr: 0.5 * Math.sin(t * 0.9), sf: 0.5 + 0.5 * Math.sin(t * 0.35),
      soc: 1, crashed: false, held: false,
    };
  }
  function pvFrame(dt) {
    if (!pv.canvas || !pv.canvas.isConnected || !pv.model) return;
    const c = pv.canvas, gl2 = pv.R.gl, L2 = pv.R.L;
    const w = Math.max(1, Math.round(c.clientWidth * Math.min(2, devicePixelRatio || 1)));
    const h = Math.max(1, Math.round(c.clientHeight * Math.min(2, devicePixelRatio || 1)));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    pv.t += dt;
    if (pv.auto && !pv.drag) pv.yaw += dt * 0.35;
    gl2.useProgram(pv.R.prog);
    gl2.viewport(0, 0, w, h);
    gl2.clear(gl2.COLOR_BUFFER_BIT | gl2.DEPTH_BUFFER_BIT);
    const fov = 36 * D2R;
    const dist = (pv.rad / Math.tan(fov / 2)) * 1.35 * pv.zoom;
    const cy = pv.mid + Math.sin(pv.pitch) * dist;
    const eye = [Math.sin(pv.yaw) * Math.cos(pv.pitch) * dist, cy, Math.cos(pv.yaw) * Math.cos(pv.pitch) * dist];
    const view = M4.lookAt(eye, [0, pv.mid, 0], [0, 1, 0]);
    gl2.uniformMatrix4fv(L2.uVP, false, M4.mul(M4.persp(fov, w / h, Math.max(0.02, pv.rad * 0.05), pv.rad * 60), view));
    gl2.uniform3fv(L2.uCam, eye);
    // the grid sits under the lowest point of the aircraft, which is where it stands
    GLR.draw(pv.R, pv.grid.mesh, M4.trans(0, pv.low - 0.004, 0), { unlit: true, noFog: true });
    const s0 = pvState();
    for (const p0 of pv.model.parts) GLR.draw(pv.R, p0.mesh, p0.anim ? M4.mul(p0.mat, p0.anim(s0)) : p0.mat);
    for (const pr of pv.model.props) {
      pr.ang += pr.spin(s0) * pr.dir * dt * 26;
      GLR.draw(pv.R, pr.blades, pr.tilt ? M4.chain(pr.mat, pr.tilt(s0), pr.post, M4.rotZ(pr.ang)) : M4.mul(pr.mat, M4.rotZ(pr.ang)));
    }
  }
  // the panel's half of it: the canvas, the view buttons and the size line
  function pvHtml() {
    if (pv.err) return `<div class="help" style="color:var(--warn)">${esc(pv.err)}</div>`;
    return `<div class="bldview" id="bldViewBox"></div>
      <div class="setrow" style="margin-top:6px"><div class="seg" role="group" aria-label="View" style="flex:1 1 auto">
        <button type="button" data-pv="orbit" aria-pressed="${pv.auto}">Turn</button>
        <button type="button" data-pv="front">Front</button>
        <button type="button" data-pv="side">Side</button>
        <button type="button" data-pv="top">Top</button></div></div>
      <div class="help" id="bldDims">${esc(pv.dims)}</div>`;
  }
  function pvMount(box) {
    if (pv.err) return;
    pvInit();
    const holder = box.querySelector('#bldViewBox');
    if (holder && pv.canvas) holder.appendChild(pv.canvas);
    box.querySelectorAll('[data-pv]').forEach((b0) => b0.addEventListener('click', () => {
      const v = b0.dataset.pv;
      pv.auto = v === 'orbit';
      if (v === 'front') { pv.yaw = Math.PI; pv.pitch = 0.06; }
      else if (v === 'side') { pv.yaw = Math.PI / 2; pv.pitch = 0.06; }
      else if (v === 'top') { pv.yaw = Math.PI; pv.pitch = 1.25; }
      box.querySelectorAll('[data-pv]').forEach((x) => x.setAttribute('aria-pressed', String(x === b0 && v === 'orbit')));
    }));
  }

  /* ---------- Settings → Builder ---------- */
  const GROUPS = ['Airframe', 'Lifting body', 'Wing', 'Tail', 'Fuselage', 'Controls', 'Power', 'Battery'];
  function bldBenchHtml() {
    const b = bld.bench;
    if (bld.benchErr) return `<div class="help" style="color:var(--bad)">These numbers would not solve: ${esc(bld.benchErr)}</div>`;
    if (!b) return '<div class="help">working…</div>';
    const sp = (v) => U.spd(v);
    if (b.kind === 'quad') {
      const B = b.ac.batt;
      return `<div class="kv">
        <span>Thrust to weight (at the pack's nominal volts)</span><span>${b.twFull.toFixed(1)} : 1</span>
        <span>Thrust to weight (full pack, with its sag)</span><span>${b.twSag.toFixed(1)} : 1</span>
        <span>Hover throttle</span><span>${Math.round(b.hoverThr * 100)}%</span>
        <span>Hover current · power</span><span>${b.hoverI.toFixed(1)} A · ${Math.round(b.hoverW)} W</span>
        <span>Hover flight time (to 80% used)</span><span>${b.hoverMin.toFixed(0)} min</span>
        <span>Punch-out: current · sag</span><span>${b.punchI.toFixed(0)} A · ${b.punchVcell.toFixed(2)} V/cell</span>
        <span>Cruise (nose 19° down)</span><span>${sp(b.cruiseV)} on ${b.cruiseI.toFixed(1)} A</span>
        <span>Cruise time · range</span><span>${b.cruiseMin.toFixed(0)} min · ${(S.units === 'imp' ? (b.cruiseKm / 1.609).toFixed(1) + ' mi' : b.cruiseKm.toFixed(1) + ' km')}</span>
        ${b.ac.lift ? `<span>Lifting body (${Math.round(b.ac.lift.angle)}° to the props)</span><span>${Math.round(b.ac.S * 1550)} in², carries ${Math.round(b.lbLift * 100)}% at cruise</span>` : ''}
        <span>Pack</span><span>${esc(B.label)}, ${Math.round(B.R * 1000)} mΩ</span>
        <span>Full throttle draws</span><span>${B.Imax.toFixed(0)} A (${Math.round(B.Imax * B.Vref)} W)</span></div>
        <div class="help">Hover, punch and pack numbers come straight from the thrust and battery equations the sim steps through; cruise is flown for 18 seconds at the current air density (${env.rho.toFixed(3)} kg/m³) and pack temperature.${b.ac.lift ? ` The lifting body is flying at ${Math.round(b.ac.lift.angle - 19)}° of its own there, because the cruise is flown 19° nose-down and the wing is rigged ${Math.round(b.ac.lift.angle)}° up from the props.` : ''}</div>`;
    }
    const rows = b.rows.filter((r, i) => i % Math.max(1, Math.round(b.rows.length / 5)) === 0 || i === b.rows.length - 1)
      .map((r) => `<tr><td>${sp(r.V)}</td><td>${(r.alpha * R2D).toFixed(1)}°</td><td>${Math.round(r.thr * 100)}%</td><td>${Math.round((r.e - (b.ac.trim.e || 0)) * 100)}%</td></tr>`).join('');
    return `<div class="kv">
      <span>Wing area · span</span><span>${Math.round(b.S * 1550)} in² · ${Math.round(b.b * 1000)} mm</span>
      <span>Aspect ratio · strips</span><span>${b.AR.toFixed(1)} · ${b.strips}</span>
      <span>Wing loading</span><span>${b.wl.toFixed(1)} g/dm²</span>
      <span>Static margin</span><span>${(b.SM * 100).toFixed(1)}% MAC</span>
      <span>1-g stall speed</span><span>${sp(b.Vs)}</span>
      ${b.VsFlap ? `<span>1-g stall, full flap</span><span>${sp(b.VsFlap)} (CLmax ${b.CLmaxFlap.toFixed(2)})</span>` : ''}
      <span>Max lift coefficient</span><span>${b.CLmax.toFixed(2)} at ${(b.alpha * R2D).toFixed(1)}°</span>
      <span>Hands-off speed (trimmed)</span><span>${b.handsOff ? sp(b.handsOff) : '—'}</span>
      <span>Top speed (level)</span><span>${b.Vmax ? sp(b.Vmax) : '—'}</span>
      <span>Static thrust · thrust to weight</span><span>${(b.ac.prop.T0 / FL.G * 1000).toFixed(0)} g · ${(b.ac.prop.T0 / (b.ac.mass * FL.G)).toFixed(2)} : 1</span>
      <span>Pack</span><span>${esc(b.ac.batt.label)}, ${Math.round(b.ac.batt.R * 1000)} mΩ</span></div>
      <div class="tbl"><table><thead><tr><th>Level flight at</th><th>AoA</th><th>Throttle</th><th>Elevator</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="help">Solved from the same model you fly, at the current air density (${env.rho.toFixed(3)} kg/m³). Elevator is the stick needed on top of the trim the builder bakes in.</div>`;
  }
  function renderBuilder(box) {
    const sp = bld.spec || bldNorm();
    if (!bld.bench && bld.pending <= 0) bldQueue(); // opened from the tab bar
    const kinds = [['plane', 'Plane'], ['wing', 'Flying wing'], ['quad', 'Quad']];
    let h = pvHtml() + `<div class="lab" style="margin-top:10px"><span>Type</span></div><div class="seg" role="group" aria-label="Type">${kinds.map(([v, l]) => `<button type="button" data-kind="${v}" aria-pressed="${v === bld.kind}">${l}</button>`).join('')}</div>
      <div class="help">${bld.kind === 'wing' ? 'A plank or flying wing: elevons, no tail, usually a pusher and a hand launch.' : bld.kind === 'quad' ? 'Four motors in an X, Betaflight-style rates.' : 'Wing, stabiliser, fin, and whatever gear you give it.'}</div>
      <div class="setrow" style="margin-top:8px"><input class="txt" id="bName" type="text" value="${esc(bld.name)}" placeholder="Name" style="flex:2 1 160px"><input class="txt" id="bAuthor" type="text" value="${esc(S.author || '')}" placeholder="Your name (author)" style="flex:1 1 120px"></div>`;
    for (const grp of GROUPS) {
      if (grp === 'Lifting body' && !sp.liftBody) continue; // nothing to set until it has one
      const fields = ACF.SPEC_FIELDS.filter((fd) => ACF.wants(fd, bld.kind) && fd.group === grp);
      if (!fields.length) continue;
      h += `<div class="bgrp">${grp}</div>`;
      for (const fd of fields) {
        const set = bld.user[fd.k] !== undefined;
        if (fd.opts) {
          h += `<div class="lab" style="margin-top:6px"><span>${esc(fd.label)}</span></div><div class="seg" role="group" aria-label="${esc(fd.label)}">${fd.opts.map(([v, l]) => `<button type="button" data-opt="${fd.k}" data-val="${esc(v)}" aria-pressed="${sp[fd.k] === v}">${esc(l)}</button>`).join('')}</div>`;
          if (fd.help) h += `<div class="help">${esc(fd.help)}</div>`;
        } else {
          h += `<div class="brow"><label for="b-${fd.k}">${esc(fd.label)}${fd.unit ? `<i>${esc(fd.unit)}</i>` : ''}</label>
            <input type="number" id="b-${fd.k}" data-num="${fd.k}" min="${fd.min}" max="${fd.max}" step="${fd.step}" value="${sp[fd.k]}">
            <button type="button" class="tag${set ? ' set' : ''}" data-auto="${fd.k}" ${set ? 'title="Yours — click to go back to the default"' : 'disabled title="Worked out from the numbers above"'}>${set ? 'set' : 'auto'}</button>
            ${fd.help ? `<div class="help">${esc(fd.help)}</div>` : ''}</div>`;
        }
      }
    }
    if (bld.kind === 'quad') {
      const bools = [['quadGear', 'Landing gear', 'Skids under the frame, for a lifter.'], ['gimbal', 'Gimbal pod', 'A three-camera pod under the nose instead of an FPV camera.'], ['packTop', 'Pack on top', 'Off puts the battery underneath.'],
        ['liftBody', 'Lifting body', 'A wing across the middle of the frame, so some of the weight is carried by air and not by the motors. Long-range builds and speed quads both do this.']];
      h += '<div class="bgrp">Fit</div>';
      for (const [k, l, hp] of bools) {
        const cur = sp[k] !== undefined ? sp[k] : (k === 'quadGear' ? sp.propD >= 10 : k === 'packTop');
        h += `<div class="lab" style="margin-top:6px"><span>${l}</span></div><div class="seg" role="group" aria-label="${l}"><button type="button" data-bool="${k}" data-val="1" aria-pressed="${!!cur}">Yes</button><button type="button" data-bool="${k}" data-val="0" aria-pressed="${!cur}">No</button></div><div class="help">${hp}</div>`;
      }
    }
    if (bld.notes && bld.notes.warnings.length) h += `<div class="help" style="color:var(--warn);margin-top:8px">${bld.notes.warnings.map(esc).join(' · ')}</div>`;
    h += `<div class="bgrp">On the bench</div><div class="bench" id="bldBench">${bldBenchHtml()}</div>
      <div class="setrow" style="margin-top:12px"><button class="btn primary" id="bFly">Fly it</button><button class="btn small" id="bSave">Save as a file</button><button class="btn small" id="bPrompt">Copy the design prompt</button>${bld.from ? `<button class="btn small" id="bReset">Start over</button>` : ''}</div>
      <div class="help">“Fly it” saves the aircraft in this browser and switches to it; it stays in Settings → Aircraft, where you can export it as a file. The build sheet is saved with it, so you can come back and change it.</div>`;
    box.innerHTML = h;
    pvMount(box);
    box.querySelectorAll('[data-kind]').forEach((b0) => b0.addEventListener('click', () => bldKind(b0.dataset.kind)));
    box.querySelectorAll('[data-num]').forEach((el) => {
      el.addEventListener('change', () => {
        const k = el.dataset.num, v = Number(el.value);
        bldField(k, el.value === '' || !Number.isFinite(v) ? null : v);
      });
    });
    box.querySelectorAll('[data-auto]').forEach((b0) => b0.addEventListener('click', () => { if (bld.user[b0.dataset.auto] !== undefined) bldField(b0.dataset.auto, null); }));
    box.querySelectorAll('[data-opt]').forEach((b0) => b0.addEventListener('click', () => bldField(b0.dataset.opt, b0.dataset.val)));
    box.querySelectorAll('[data-bool]').forEach((b0) => b0.addEventListener('click', () => { bld.user[b0.dataset.bool] = b0.dataset.val === '1'; bldNorm(); bld.bench = null; bldQueue(); buildSheet(); }));
    const nm = box.querySelector('#bName');
    nm.addEventListener('change', () => { bld.name = nm.value.slice(0, 48) || 'My aircraft'; });
    const au = box.querySelector('#bAuthor');
    au.addEventListener('change', () => { S.author = au.value.slice(0, 60); saveS(); });
    box.querySelector('#bFly').addEventListener('click', bldFly);
    box.querySelector('#bSave').addEventListener('click', () => {
      const def = ACF.autoTrim(bldDef());
      try {
        const url = URL.createObjectURL(new Blob([ACF.text(def, { author: S.author || '', version: '1', source: 'Flightline aircraft builder' }, bld.spec)], { type: 'application/json' }));
        const a = document.createElement('a');
        a.href = url; a.download = `${def.id}.json`;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        toast(`${def.id}.json saved to your downloads`);
      } catch (e) { toast('This browser would not save the file'); }
    });
    box.querySelector('#bPrompt').addEventListener('click', () => copyPrompt(PROMPTS.aircraft, 'aircraft design'));
    const rs = box.querySelector('#bReset');
    if (rs) rs.addEventListener('click', () => { bld.from = null; bld.id = ''; bld.user = {}; bld.name = 'My aircraft'; bldNorm(); bld.bench = null; bldQueue(); buildSheet(); });
  }
  function syncSheet() { if (sheetOpen()) buildSheet(); }
  function rotaryNotesHtml() {
    const W = AC.mass * FL.G;
    /* Everything held up by four motors rather than by a rotor: the quads, and
       a tail-sitter, which has no `rotor` at all and used to fall through this
       into the rotor notes and throw. */
    if (AC.kind === 'quad' || VTOL(AC)) {
      const M = AC.motor, tw = (4 * M.Tmax) / W, pid = AC.pid;
      const vt = (cda) => Math.sqrt((2 * W) / (1.225 * cda)); // zero-throttle terminal along one body axis
      return `<div class="notes"><div class="kv">
        <span>Flying weight</span><span>${Math.round(AC.mass * 1000)} g</span>
        <span>Max thrust (full pack)</span><span>4 × ${(M.Tmax / FL.G).toFixed(2)} kgf</span>
        <span>Thrust to weight</span><span>${tw.toFixed(1)} : 1</span>
        <span>Hover throttle</span><span>${Math.round(AC.hoverThr * 100)}%</span>
        <span>Props · pack</span><span>${(M.D / 0.0254).toFixed(0)} in · ${AC.batt.label}</span>
        <span>Drag areas front / side / top</span><span>${AC.body.CdA.map((x) => (x * 1e4).toFixed(0)).join(' / ')} cm²</span>
        <span>Terminal dive (nose first)</span><span>${U.spd(vt(AC.body.CdA[0]))}</span>
        <span>Flat fall (level, idle)</span><span>${U.spd(vt(AC.body.CdA[2]))}</span>
        <span>Rate PID roll/pitch</span><span>P ${pid.roll[0]} I ${pid.roll[1]} D ${pid.roll[4]} FF ${pid.roll[2]}</span></div>
        <p><b>Motors.</b> Each motor spools with a ${Math.round(M.tau * 1000)} ms lag. Thrust goes as rpm² and falls off as air flows up through the prop (climbing, or the rotor rising during a roll, which is where roll damping comes from). Pack sag under load lowers thrust as the battery drains.</p>
        <span class="eq">T_i = Tmax·(V/Vref)²·ω_i²·(1 − v_up/(Vpitch·ω_i))·ground effect
rotor drag = −k·ΣT·v_inplane   body drag = −½ρ|v|·CdA·v</span>
        <p><b>Drag, and why you don't slow down off throttle.</b> At zero throttle there is nothing but body drag, quadratic along each axis (the areas above), and it balances gravity at the terminal speeds above — so with the nose held down you are ballistic and you <i>gain</i> speed until the dive reaches terminal. The brake is attitude, not throttle: level off and the airflow hits the big top area instead of the small front, or pitch back past level and the thrust vector opposes the motion too. The in-plane rotor drag scales with thrust, so it also only helps while you are on the throttle.</p>
        <p><b>Flight controller.</b> Betaflight-style: Actual rates turn sticks into rotation-rate targets, a rate PID with feed-forward, D on gyro and I-term relax turns them into wanted moments, and an air-mode mixer shares thrust between the four motors, giving up collective before it gives up attitude.</p>
        <p><b>Prop wash.</b> Dropping fast and straight down puts the props in their own wake: thrust drops and it shakes until you get forward speed.</p>
        <p><b>Simplified.</b> No blade flapping, no motor temperature, no filtering delays beyond the motor lag and D-term filter; the frame is rigid.</p></div>`;
    }
    const Ro = AC.rotor, rpm = (om) => Math.round((om * 60) / (2 * Math.PI)), pid = AC.pid;
    const drv = Ro.drive || 'shaft';
    const driveText = drv === 'tip'
      ? `${Ro.tip.n} propellers at ${Ro.tip.r} m, ${Ro.tip.Tmax} N static each — no reaction torque on the airframe`
      : drv === 'none' ? 'nothing: the air, through a raked disc'
      : `a motor on the mast, ${Ro.Pmax} W${Ro.TtMax ? '' : ' — with no tail rotor to take the reaction'}`;
    const yawBits = [];
    if (Ro.TtMax > 0 && Ro.lt > 0) yawBits.push(`a tail rotor, ${Ro.TtMax} N at ${Ro.lt} m`);
    if (Ro.mast) yawBits.push(`a ${Ro.mast.Q} N·m motor on the mast, reacting against the rotor`);
    if (AC.thrusters && AC.thrusters.some((T) => T.yaw)) yawBits.push(`differential thrust, ±${Math.abs(AC.thrusters[0].p[1])} m apart`);
    if (Ro.vane) yawBits.push(`${Ro.vane.area} m² of vane at ${Ro.vane.arm} m`);
    const yawText = yawBits.join(' · ') || 'nothing';
    return `<div class="notes"><div class="kv">
      <span>Flying weight</span><span>${Math.round(AC.mass * 1000)} g</span>
      <span>Rotor</span><span>${Math.round(Ro.R * 2000)} mm, ${Ro.blades} blades, ${Math.round(Ro.chord * 1000)} mm chord (σ ${Ro.sigma.toFixed(3)})</span>
      <span>Headspeed · tip speed</span><span>${rpm(Ro.om0)} rpm · ${Math.round(Ro.om0 * Ro.R)} m/s${drv === 'none' ? ' (where it settles, not where it is held)' : ''}</span>
      <span>Driven by</span><span>${driveText}</span>
      <span>Yaw</span><span>${yawText}</span>
      ${COLL(AC) ? `<span>Hover collective</span><span>${(AC.hoverPitch / D2R).toFixed(1)}° (stick ${Math.round(AC.hoverThrCurve.normal * 100)}% Normal, ${Math.round(AC.hoverThrCurve['3d'] * 100)}% 3D)</span>
      <span>Pitch curves</span><span>Normal ${Ro.curves.normal.join(' / ')}° · 3D ${Ro.curves['3d'].join(' / ')}°</span>`
      : `<span>Blade pitch</span><span>${Ro.fixed}° fixed, mast raked ${Ro.rake}° back</span>`}
      <span>Blade lift slope · Cd0 · CLmax</span><span>${Ro.a} /rad · ${Ro.Cd0} · ${Ro.CLmax}</span>
      <span>Rotor inertia · energy</span><span>${Ro.J} kg·m² · ${Math.round(0.5 * Ro.J * Ro.om0 ** 2)} J at ${rpm(Ro.om0)} rpm, ${Math.round(0.5 * Ro.J * (Ro.om0 ** 2 - AC.omMin ** 2))} J of it spendable</span>
      <span>Blades stall below</span><span>${rpm(AC.omMin)} rpm — the floor of the autorotation budget</span>
      <span>Rate PID roll/pitch</span><span>P ${pid.roll[0]} I ${pid.roll[1]} FF ${pid.roll[2]}</span>
      <span>Pack</span><span>${AC.batt.label}</span></div>
      <p><b>Rotor thrust.</b> Blade-element theory with momentum inflow, solved every step, so thrust depends on collective, headspeed, climb or descent rate and forward speed. Forward speed lowers the induced velocity (translational lift), which is why 15–45 km/h takes less power than a hover. Mean blade lift is capped at CLmax, so a slow rotor can't make much thrust no matter how much pitch you pull.</p>
      <span class="eq">T = ½σa·ρA(ΩR)²·[θ(1/3 + μ²/2) − λ/2]     λ = (v_climb + v_i)/(ΩR)
v_i = κT / (2ρA·√(V_fwd² + (v_climb + v_i)²))     κ = ${Ro.kInd}
T ≤ (CLmax/6)·σρA(ΩR)²</span>
      <p><b>Headspeed.</b> The rotor is its own state, and the flow through the disc is measured through the <i>disc</i> — tilted by the cyclic, by blowback and by the mast rake — not through the fuselage. ${drv === 'none'
        ? `Nothing drives it, ever: the mast leans ${Ro.rake}° back, so air comes up through a disc that is at a positive angle to the oncoming air, and that is what keeps it turning. It settles wherever the attitude you are holding puts it, every time, with no governor involved. On the ground there is no air going through the disc at all, which is what the prerotator is for.`
        : `A governor holds ${rpm(Ro.om0)} rpm${drv === 'tip' ? `, as far as the tip propellers can still push — they are flying at ${Math.round(Ro.om0 * Ro.tip.r)} m/s at that headspeed against a ${Ro.tip.Vp} m/s pitch speed, and what is left over is the climb you have` : ` up to ${Ro.Pmax} W of motor power`}. On throttle hold the drive stops and only the air drives the rotor: with the collective low and the aircraft descending, air flowing up through the disc keeps it turning (autorotation); leave the collective up and it slows down fast. Bank that headspeed for the flare and the cushion.`}</p>
      <span class="eq">J·dΩ/dt = Q_drive − [T·(v_disc + v_i) + ${drv === 'shaft' && Ro.TtMax ? '1.12·' : ''}P0] / Ω − friction${Ro.mast ? ' − Q_mast' : ''}
P0 = ρA(ΩR)³·σ·Cd0·(1 + 4.65μ²) / 8</span>
      <p><b>The flare margin</b>, in the OSD whenever the drive is off. ½J(Ω² − Ω_min²) is what the head is holding above the ${rpm(AC.omMin)} rpm at which it can no longer make one g; against it goes ½mv² of descent plus mg·${Ro.hFlare} m for the height the cushion is flown over. Under 100% the landing is an arrival. Forward speed is a second tank you can pour into the first, which is why a glide is flown at a speed and not at an attitude.</p>
      <p><b>Vortex ring.</b> Descending straight down at about the hover induced velocity (1–2 m/s here) puts the rotor in its own wake: thrust drops up to 35% and the heli shakes until you add forward speed.</p>
      <p><b>Flybarless controller.</b> Rate PID on cyclic with feed-forward; the wanted moment becomes disc tilt through the hub stiffness and thrust offset — flapping relative to the shaft loads the hub, while the thrust leans wherever the disc leans, rake included. The yaw loop asks for one moment and every actuator the aircraft has supplies its share of it in proportion to what it can make, with a ${Math.round(Ro.tauT * 1000)} ms lag. ${drv === 'shaft' && Ro.TtMax ? "The reaction torque comes out of that demand first, so a collective punch kicks the tail a little." : drv === 'shaft' ? "The reaction torque comes out of that demand first — on this one there is no tail rotor to take it, so the propellers do, and a collective punch spends some of their differential." : drv === 'tip' ? "There is no reaction torque to take, because the drive pushes on the air: the mast motor's whole job is pointing the nose, and its own reaction comes out of the rotor. With the drive dead, every pedal input is paid for in headspeed." : "There is no reaction torque at all, so the rudder is doing nothing but steering."} Horizon, Trainer and Angle work as on the quad.</p>
      <p><b>Simplified.</b> Uniform inflow (no wake skew or blade-by-blade loads), no blade flapping dynamics beyond a short tilt lag and blowback, a stiff hub, and no tail-rotor stall.</p></div>`;
  }
  // sensors, link and autopilot, written so every number can be checked
  function navNotesHtml() {
    return `<div class="notes"><p><b>Sensors.</b> The OSD shows what the flight controller knows, not the truth. GPS: 10 Hz, 150 ms late, error wandering with σ ≈ 1 m × HDOP (45 s correlation). Baro: 0.12 m noise, a 0.4 m bias drifting over minutes, and the static-port error −0.0025·V² m (−1 m at 20 m/s). Downward lidar: ray along the body's down axis to the ground or whatever stands on it (trees, roofs, the water tower).</p>
      <span class="eq">lidar return ∝ (ρ/0.9)·cos θ·(Rmax/r)²·e^(−2βr)   valid when ≥ 1 (probabilistic near the edge)
noise σ = σ0 + 0.004·r (+ more near the edge)   false short returns in rain and snow
height estimate: lidar when ≥ 75% of samples are good, tilt < 35°, r < 0.95·Rmax; else baro</span>
      <p><b>Link budget.</b> Free-space loss, a ground-bounce penalty past the two-ray breakpoint (half the flat-earth slope), a dipole null overhead, ${NAV.LINK_MARGIN} dB for the airframe, polarisation and multipath, slow fading (σ 2.5 dB), obstructions on the line from your antenna to the aircraft, and the interference slider on the noise floor.</p>
      <span class="eq">P_rx = P_tx + 2 + 2 − [20·log10(d_km) + 20·log10(f_MHz) + 32.44] − 10·log10(d/d_b) − 10·sin⁴(elev) − ${NAV.LINK_MARGIN} − obstructions
d_b = 4·1.5 m·h_air/λ     packet success = 1/(1 + e^(−(margin − 1)/1.2))     failsafe after 1 s without packets
video quality = (P_rx − (${NAV.VIDEO_FLOOR} dBm + noise)) / ${NAV.VIDEO_CLEAN} dB, clamped 0…1</span>
      <p><b>Autopilot.</b> Flies on the estimates, so GPS wander, baro drift and the lidar↔baro handover show up as real position and height errors. Multirotors: height loop → vertical acceleration → tilt-compensated thrust; GPS position → velocity → acceleration → lean angle (≤ 35°). Planes: height through pitch (flight-path angle + trim + integrator), speed through throttle, L1-style course steering and a clockwise loiter of radius V²/(g·tan 30°). RTL climbs to the RTL altitude, returns, then lands and disarms (multirotors) or circles overhead (planes).</p></div>`;
  }
  // the weather model, written so every number can be checked
  function weatherNotesHtml() {
    const pc = propChord(AC);
    return `<div class="notes"><p><b>Weather: air density.</b> Station pressure comes from the altimeter setting and field elevation; humid air is a mix of dry air and water vapour, which is lighter. Density altitude is the height in the standard atmosphere with the same density. Wings, props and rotors all scale with ρ, and so does the motor's load: thin air unloads the prop, so it draws less current and makes less thrust.</p>
      <span class="eq">p = QNH·(1 − 0.0065·h/288.15)^5.256      e = RH·611.2·exp(17.67·T/(T + 243.5))
ρ = (p − e)/(287.05·T) + e/(461.5·T)      DA: ρ = 1.225·(1 − 0.0065·DA/288.15)^4.256</span>
      <p><b>Wind and turbulence.</b> Mean wind follows a log profile (10 m reference) and drops by up to 60% in the lee of trees and the barn, where it turns gusty and sinks. Turbulence is the MIL-F-8785C Dryden low-altitude model: σw = 0.1·W20 with 100% = 45 kt at 20 ft, scale length L = h. Planes also get Dryden rotational gusts (σp grows as the span gets smaller), which is why a small wing rocks in bumpy air.</p>
      <p><b>Precipitation and visibility.</b> Visibility = 3.912/β with β from fog (Kunkel 1984: β = 144.7·LWC^0.88 per km), rain or snow, and ~40 m inside cloud. Heavy rain roughens the wing: up to −12% CLmax and +0.01 drag at 100 mm/h (rough).</p>
      <p><b>Icing.</b> Supercooled water — cloud (0.25 g/m³, 15 µm drops), freezing fog (water content from visibility), freezing drizzle or rain, wet snow — freezes on leading edges. Small chords collect drops better, so tails, wing tips and props ice first. Fast blades warm by V²/2365 °C, so prop tips and rotor blades stay clean near 0 °C.</p>
      <span class="eq">dk/dt = E·n·LWC·V/ρice     E = K/(K + 0.6),  K = ρw·d²·V/(18μ·0.04c)
n = min(1, 0.25 − Ts/4)     ρice 700 (rime) … 900 (glaze) kg/m³
ΔCLmax = (0.30 + 0.15·glaze)·(1 − e^(−(k/c)/0.002))     ΔCD0 = (0.025 + 0.03·glaze)·(1 − e^(−(k/c)/0.005))
props: thrust ×(1 − 0.6·g), power ×(1 + 0.8·g), g = 1 − e^(−(k/c)/0.01), blade chord ${(pc * 1000).toFixed(0)} mm</span>
      <p>These follow published trends for iced airfoils and UAV props (Bragg; Hann et al.; Müller et al.) but the numbers are rough and on the pessimistic side: treat the sim as a reason to turn around early, not as a margin to fly to. Ice melts above +0.5 °C (faster in rain) and sheds off fast props in chunks, which shakes the aircraft.</p>
      <p><b>Batteries.</b> Internal resistance ×e^(0.0277·(20 − T)), usable capacity −0.6%/°C below 20 °C. The pack heats by I²R and cools to the air through ${(AC.batt.cool || [0.08, 0.03]).join(' + ')}·√V W/K. A punch-out on a frozen pack sags hard; a gentle hover may never warm it.</p></div>`;
  }
  let perfCache = { key: '', html: '' };
  function notesHtml() {
    if (ROTARY(AC)) return rotaryNotesHtml();
    const key = `${AC.id}|${env.rho.toFixed(4)}|${S.units}`;
    if (perfCache.key !== key) {
      const P = FL.performance(AC, env.rho);
      const sp = (v) => U.spd(v);
      const te = AC.trim.e;
      const rows = P.rows.filter((r, i) => i % 2 === 0 || i === P.rows.length - 1)
        .map((r) => `<tr><td>${sp(r.V)}</td><td>${(r.alpha * R2D).toFixed(1)}°</td><td>${Math.round(r.thr * 100)}%</td><td>${Math.round((r.e - te) * 100)}%</td></tr>`).join('');
      let handsOff = null; // speed where the stick needed on top of trim crosses zero
      for (let i = 1; i < P.rows.length; i++) { const a = P.rows[i - 1].e - te, b = P.rows[i].e - te; if (a * b <= 0 && a !== b) handsOff = lerp(P.rows[i - 1].V, P.rows[i].V, a / (a - b)); }
      const wl = (AC.mass * 1000) / (AC.S * 100);
      perfCache = {
        key,
        html: `<div class="kv">
          <span>Flying weight</span><span>${Math.round(AC.mass * 1000)} g</span>
          <span>Span · wing area</span><span>${Math.round(AC.b * 1000)} mm · ${Math.round(AC.S * 1550)} in²</span>
          <span>Wing loading</span><span>${wl.toFixed(1)} g/dm²</span>
          <span>Static margin</span><span>${(AC.SM * 100).toFixed(1)}% MAC</span>
          <span>1-g stall speed</span><span>${sp(P.stall.Vs)}</span>
          <span>Max lift coefficient</span><span>${P.stall.CLmax.toFixed(2)} at ${(P.stall.alpha * R2D).toFixed(1)}°</span>
          <span>Hands-off speed (trimmed)</span><span>${handsOff ? sp(handsOff) : '—'}</span>
          <span>Top speed (level)</span><span>${P.Vmax ? sp(P.Vmax) : '—'}</span></div>
          <div class="tbl"><table><thead><tr><th>Level flight at</th><th>AoA</th><th>Throttle</th><th>Elevator</th></tr></thead><tbody>${rows}</tbody></table></div>`,
      };
    }
    return `<div class="notes">
      <p>These numbers are solved from the same model you are flying, at the current air density. Elevator is the stick needed on top of the built-in trim; negative means forward stick.</p>
      ${perfCache.html}
      <p><b>How it works.</b> Each wing half, the tail and the fin are cut into strips (${AC.strips.length} on this model). Every strip computes its own airflow from the aircraft’s velocity plus its rotation, so a rolling wing sees more angle of attack on the down-going side, and a yawing wing sees a slower inside tip. Each strip has its own stall.</p>
      <span class="eq">α_strip = atan2(−v·n, v·c) + τ·δ_flap
CL = (1−σ)·k·(CL0 + a·α) + σ·CN90·sin α·cos α
σ  = stall blend: 0 attached → 1 separated</span>
      <p>Strips that carry more load stall first. On a tapered wing that is the outboard panels (tip stall); on a rectangular wing it is the root. Damping, dihedral effect, weathervaning, wing drop and spin entry are not programmed in. They come out of adding up the strips.</p>
      <span class="eq">Thrust  T = T0·(ρ/ρ0)·(n² − n·V/Vpitch)
Battery V = cells·OCV(charge) − I·R
Tail sees prop wash and wing downwash ε = 2·CL/(π·AR)</span>
      <p><b>What is simplified.</b> No spanwise flow interaction between strips beyond the load-distribution factor, no dynamic stall or hysteresis, no gyroscopic prop effects, a single rigid body (except a foam-flex factor on the Goblin’s elevons at high speed), and trees are cylinders. Goblin geometry comes from Strix’s published span, area, weight and power system; CG position, airfoil numbers and inertia are estimates.</p>
      <p><b>Accurate aerodynamics</b> (Sim rules) replaces the first three simplifications: a nonlinear lifting line solves the induced flow strip by strip${S.aero !== 'std' ? ` (on now: ${AC.strips.length} strips, ${AC.ll ? AC.ll.length : 0} surface${AC.ll && AC.ll.length === 1 ? '' : 's'} on the line)` : ''}, Reynolds number moves CLmax and profile drag with speed and chord, stall separation lags over a few chord-lengths of travel, and the propeller adds gyroscopic precession, P-factor, a hub normal force and swirl in its wash. Fine doubles the strips, clustered toward the tips. The table above is always the lightweight model’s.</p>
    </div>`;
  }

  /* ---------------------------------------------------------------- cameras and drawing */
  let cssW = 0, cssH = 0, dpr = 1;
  function resize() {
    cssW = stage.clientWidth || innerWidth; cssH = stage.clientHeight || innerHeight;
    dpr = window.devicePixelRatio || 1;
    const q = S.quality === 'dev' ? dpr : Math.min(dpr, Number(S.quality) || 1);
    canvas.width = Math.max(1, Math.round(cssW * q)); canvas.height = Math.max(1, Math.round(cssH * q));
    osd.width = Math.round(cssW * dpr); osd.height = Math.round(cssH * dpr);
  }
  addEventListener('resize', resize);

  function layout() {
    const W = cssW, H = cssH;
    if (S.view === 'split') {
      const portrait = H >= W * 0.9;
      const a = portrait ? { x: 0, y: 0, w: W, h: Math.floor(H / 2) } : { x: 0, y: 0, w: Math.floor(W / 2), h: H };
      const b = portrait ? { x: 0, y: a.h, w: W, h: H - a.h } : { x: a.w, y: 0, w: W - a.w, h: H };
      const [l, f] = S.splitSwap ? [b, a] : [a, b];
      return [Object.assign({ kind: 'los' }, l), Object.assign({ kind: 'fpv' }, f)];
    }
    return [{ kind: S.view, x: 0, y: 0, w: W, h: H }];
  }
  // fov given for the shorter side of the view → vertical fov
  const vfovFor = (shortFov, aspect) => (aspect >= 1 ? shortFov : 2 * Math.atan(Math.tan(shortFov / 2) / aspect));

  function planeMatrix(s) {
    const Rm = FL.quatToMat(s.q);
    const sg = [1, -1, -1], ix = [1, 2, 0], R3 = new Array(9);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) R3[i * 3 + j] = sg[i] * sg[j] * Rm[ix[i] * 3 + ix[j]];
    return M4.fromRT(R3, [s.p[1], -s.p[2], -s.p[0]]);
  }
  let losFov = 50 * D2R;
  function losCam(v, planeM) {
    const p = [planeM[12], planeM[13], planeM[14]];
    const d = Math.hypot(p[0] - EYE[0], p[1] - EYE[1], p[2] - EYE[2]);
    const aspect = v.w / v.h;
    const vf = vfovFor(losFov, aspect);
    return { view: M4.lookAt(EYE, d < 0.3 ? [0, 1.7, -1] : p, [0, 1, 0]), pos: EYE, fovy: Math.min(vf, 100 * D2R), near: 0.25, dist: d };
  }
  let viewAc = null, viewSt = null; // the aircraft the view rides: yours, or the pilot you are watching
  /* The tilt the FPV view and the OSD both work from. On a tail-sitter it is not a
     setting but wherever the transition has swung the mount to; on everything else
     it is the one number per aircraft you set under Display. */
  function camTiltNow() {
    const ac = ACS[viewAc] || AC;
    const own = !viewSt || viewSt === st; // your own aircraft, not a pilot you are watching
    if (!VTOL(ac)) {
      if (own && anCam !== null) return -20 + anCam * 70; // a slider, over the same range as the setting
      return own ? tiltOf() : ac.camTilt || 0;
    }
    const p = camPair(ac), s = viewSt || st;
    /* A slider bound to camera tilt takes the mount off the transition and flies
       it by hand, over the same arc: hard down is where the hover setting puts
       it, hard up is where the forward-flight one does. */
    const f = own && anCam !== null ? anCam : clamp(s.fwd || 0, 0, 1);
    return camSchedule(p.hover, p.fwd, ac.trans.pitch * R2D, f);
  }
  function fpvCam(v, planeM) {
    const m = MODELS[viewAc] || MODELS[AC.id];
    const ac = ACS[viewAc] || AC, s0 = viewSt || st;
    /* A camera on top of the rotor head is derotated — a motor on the hub turns
       it back the other way, off its own pack, so the picture does not spin with
       the blades. Derotation takes out the spin and nothing else: the mount is
       still bolted to the head, so it rides the disc rather than the airframe.
       The horizon tips when the disc tips, a beat before the fuselage follows
       it, and the whole aircraft hangs underneath you. */
    const hub = ac.fpvOnHub ? M4.mul(M4.rotZ(-s0.tilt[0]), M4.rotX(s0.tilt[1] + (s0.rk || 0))) : null;
    const camW = hub
      ? M4.chain(planeM, M4.trans(m.cam[0], m.cam[1], m.cam[2]), hub, M4.rotX(camTiltNow() * D2R))
      : M4.chain(planeM, M4.trans(m.cam[0], m.cam[1], m.cam[2]), M4.rotX(camTiltNow() * D2R));
    const aspect = v.w / v.h;
    const hf = S.fpvFov * D2R;
    let vf = aspect >= 1 ? 2 * Math.atan(Math.tan(hf / 2) / aspect) : 2 * Math.atan(Math.tan(hf / 2) * 1) ;
    if (aspect < 1) vf = Math.min(2 * Math.atan(Math.tan(hf / 2) / Math.max(aspect, 0.4)) , 125 * D2R);
    return { view: M4.rigidInv(camW), pos: [camW[12], camW[13], camW[14]], fovy: Math.min(vf, 125 * D2R), near: 0.03 };
  }

  const FLAT = M4.mul(M4.trans(0, 0.035, 0), M4.scale(1, 0, 1));
  const SHADOW_TINT = [0, 0, 0];
  function renderView(v, planeM, sockM) {
    const sc = canvas.width / cssW;
    const x = Math.round(v.x * sc), w = Math.round(v.w * sc), h = Math.round(v.h * sc), y = canvas.height - Math.round((v.y + v.h) * sc);
    gl.viewport(x, y, w, h); gl.scissor(x, y, w, h);
    const cam = v.kind === 'fpv' ? fpvCam(v, planeM) : losCam(v, planeM);
    v.cam = cam;
    const lk = lookFrom(cam.pos[1]);
    v.look = lk;
    applyLook(lk);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    v.vp = M4.mul(M4.persp(cam.fovy, v.w / v.h, cam.near, 7000), cam.view);
    gl.uniformMatrix4fv(L.uVP, false, v.vp);
    gl.uniform3fv(L.uCam, cam.pos);
    // sky, then the overcast over it
    gl.disable(gl.DEPTH_TEST); gl.depthMask(false);
    const camT = M4.trans(cam.pos[0], cam.pos[1], cam.pos[2]);
    GLR.draw(R, skyMesh, camT, { unlit: true, noFog: true });
    if (lk.sky > 0.01) {
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      GLR.draw(R, overMesh, camT, { unlit: true, noFog: true, alpha: lk.sky, tint: lk.fog });
      gl.disable(gl.BLEND);
    }
    gl.enable(gl.DEPTH_TEST); gl.depthMask(true);
    const I = M4.ident(), sn = snowCover(), WHITE = [0.93, 0.94, 0.96];
    const snowMix = sn ? [...WHITE, sn] : null;
    if (chunks) {
      /* The terrain, chunk by chunk at whatever level of detail each one is
         currently built at. With a colour image the chunk's own UVs index it
         corner to corner.

         Without one the terrain is NOT textured, which is a deliberate
         difference from the built-in field. The field tiles the grass texture
         in world space every 8 m, and that is fine over a flat plane you are
         standing on. Over a kilometre of hillside seen at a grazing angle one
         pixel covers many tiles, and without anisotropic filtering the mip
         level is chosen from the larger derivative — so the tiling aliases
         into broad moiré bands that follow the contours. It is unmistakable
         once seen and it made the terrain look corrugated. The grain lives in
         the vertex colours instead (terrain.js, `grain`), where it is a
         function of world position and cannot alias at any distance. */
      /* With an orthophoto draped on it, the terrain is already lit: the
         photo was flown on a particular morning and carries that morning's
         shadows. Lighting it a second time multiplies the two together, and
         a north-facing canyon wall — already deep shadow in the photo — goes
         almost black, which is no use at all when you are diving it. So the
         sim adds a fill light over imagery instead: a face in full sun is
         left exactly as it was, and a face the sun never reaches is lifted
         half way toward it, so nothing is darkened and a shaded canyon wall
         is still readable when you are diving it. Without imagery the
         shading is the only thing describing the shape, so there is no fill
         and the full range stays. */
      const o = colorTex ? { tex: colorTex.tex, mix: snowMix, fill: 0.5, desat: 1 } : { mix: snowMix };
      for (const ch of chunks) {
        if (!ch.mesh || !chunkAhead(ch, cam)) continue;
        GLR.draw(R, ch.mesh, I, o);
        drawnTris += ch.mesh.tris; drawnChunks++;
      }
    } else GLR.draw(R, world.ground, I, { tex: grassTex, worldUV: true, texScale: 1 / 8, mix: snowMix });
    gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(-2, -4);
    const decalM = mapInfo ? I : M4.trans(0, 0.02, 0);
    GLR.draw(R, world.runway, decalM, { tex: runwayTex, mix: sn ? [...WHITE, sn * 0.6] : null });
    GLR.draw(R, world.decal, decalM);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    GLR.draw(R, world.scenery, I, { mix: sn ? [...WHITE, sn * 0.35] : null });
    GLR.draw(R, sockMesh, sockM);
    if (S.course && !tutOn() && world.gates.length) { // marker floating over the next gate
      const gt = world.gates[course.next], bob = Math.sin(course.clock * 3) * 0.15;
      GLR.draw(R, markerMesh, M4.chain(M4.trans(gt.x, gt.top + 1.1 + bob, gt.z), M4.rotY(course.clock * 2), M4.scale(0.32, 0.45, 0.32)), { unlit: true });
    }
    /* The lesson's markers. Drawn unlit and translucent so they read as the
       guides they are rather than as scenery you could hit — nothing here is
       solid, and clipping a hoop costs precision, not a crash. The live one
       is opaque and carries the bobbing marker, the ones behind you go green,
       the ones ahead stay a dim steel. */
    if (tut.marks.length && tut.run) {
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      for (const mk of tut.marks) {
        const live = mk.i === tut.run.step, done = mk.i >= 0 && mk.i < tut.run.step;
        const tint = mk.k === 'fence' ? [0.8, 0.5, 0.35] : done ? TUT_COL.done : live ? TUT_COL.live : TUT_COL.next;
        GLR.draw(R, mk.mesh, mk.mat, { unlit: true, tint, alpha: live ? 0.95 : done ? 0.3 : 0.45 });
        if (live) {
          const bob = Math.sin(course.clock * 3) * 0.15;
          GLR.draw(R, markerMesh, M4.chain(M4.trans(mk.mat[12], mk.top + 1.4 + bob, mk.mat[14]), M4.rotY(course.clock * 2), M4.scale(0.32, 0.45, 0.32)), { unlit: true, noFog: true });
        }
      }
      gl.depthMask(true); gl.disable(gl.BLEND);
    }
    /* The target range. The scenery is solid-looking but is not in the
       obstacle list — a range you crash into on the way to the target is a
       range you fly one lap of, and reps are the point. The markers are
       drawn unlit and translucent like the lesson markers, and the one you
       last hit goes green. The trucks are the same mesh twice, wherever the
       range clock says they are. */
    if (rgs.run && rgs.scene) {
      const o = tutOrigin(), run = rgs.run;
      GLR.draw(R, rgs.scene.mesh, M4.trans(0, 0, 0), {});
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      for (const mk of rgs.marks) {
        const tg = run.range.targets.find((x) => x.id === mk.id);
        if (!tg) continue;
        const pos = RNG.posOf(run.range, tg, run.clock);
        const done = run.engaged[tg.id];
        const tint = done ? TUT_COL.done : (RCOL[mk.kind] || [1, 1, 1]);
        const mat = tg.kind === 'vehicle'
          ? M4.mul(R2W(o, pos.n, pos.e, 0.06), M4.rotY(-pos.hdg * D2R))
          : R2W(o, pos.n, pos.e, tg.kind === 'trench' ? -tg.depth + 0.1 : (tg.up || 0) + (tg.kind === 'hatch' ? 0.08 : 0.04));
        GLR.draw(R, mk.mesh, mat, { unlit: true, tint, alpha: done ? 0.4 : 0.9, noFog: true });
        if (tg.kind === 'vehicle' && rgs.truck) GLR.draw(R, rgs.truck, M4.mul(R2W(o, pos.n, pos.e, 0), M4.rotY(-pos.hdg * D2R)), {});
      }
      /* The impact reticle: a ring on the ground where a store released now
         would land. This is the aid the ladder takes away at tier 3 — it is
         the whole content of tiers 1 and 2, and nothing about it is magic,
         it is PAY.predict() run forward through the same ballistics the
         store will actually fly. */
      if (rgs.aim && rgs.aimM) {
        /* predict() works in the same world NED the state does, so this is
           a world position already and must NOT go through R2W — which was
           the first version of this line, and drew the reticle one datum
           too far north and one too high. */
        const a = rgs.aim;
        GLR.draw(R, rgs.aimM, M4.mul(M4.trans(a.e, a.up + 0.05, -a.n), M4.rotY(course.clock * 1.4)), { unlit: true, tint: [1, 0.95, 0.5], noFog: true, alpha: 0.85 });
      }
      gl.depthMask(true); gl.disable(gl.BLEND);
      // the stores in the air, as small dark slugs
      if (rgs.storeM) for (const a of rgs.air) GLR.draw(R, rgs.storeM, M4.trans(a.st.p[1], -a.st.p[2], -a.st.p[0]), {});
    }
    const model = MODELS[AC.id];
    const partM = [];
    const ii = iceInfo(), iceMix = ii.kc > 0 ? [0.86, 0.92, 0.98, clamp(ii.kc * 40, 0, 0.65)] : null;
    const propMix = ii.prop > 0.02 ? [0.86, 0.92, 0.98, clamp(ii.prop * 1.3, 0, 0.75)] : null;
    for (const p of model.parts) { const m = p.anim ? M4.chain(planeM, p.mat, p.anim(st)) : M4.mul(planeM, p.mat); partM.push(m); GLR.draw(R, p.mesh, m, { mix: iceMix }); }
    const propMs = model.props.map((pr) => (pr.tilt ? M4.chain(planeM, pr.mat, pr.tilt(st), pr.post, M4.rotZ(pr.ang)) : M4.chain(planeM, pr.mat, M4.rotZ(pr.ang))));
    /* In FPV you are looking out of your own aircraft and do not want its
       propellers in the way — except from a camera on top of a rotor head,
       where the blades going round underneath you are the view. `showFpv` is
       that one exception, and nothing else sets it. */
    model.props.forEach((pr, i) => { if (v.kind !== 'fpv' || pr.showFpv) GLR.draw(R, pr.blades, propMs[i], { mix: propMix }); });
    // shadow (sun overhead), drawn once per pixel via stencil
    /* The shadow is the model squashed flat onto the ground, so on a map it has
       to be squashed onto the ground *under the model*, not onto the datum —
       otherwise a quad over a ridge casts its shadow into the valley floor.
       One sample under the centre of gravity, which is right to within the
       slope across the model's own length. */
    const shGnd = terrain.heightAt(st.p[0], st.p[1]);
    const flatM = mapInfo ? M4.mul(M4.trans(0, shGnd + 0.035, 0), M4.scale(1, 0, 1)) : FLAT;
    const hgt = planeM[13] - shGnd; // height above the ground under it, not above the datum
    if (hgt < 120) {
      gl.enable(gl.STENCIL_TEST); gl.stencilFunc(gl.EQUAL, 0, 0xff); gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR);
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(-4, -8);
      const a = 0.42 * (1 - smooth(25, 120, hgt));
      for (let i = 0; i < model.parts.length; i++) GLR.draw(R, model.parts[i].mesh, M4.mul(flatM, partM[i]), { unlit: true, alpha: a, tint: SHADOW_TINT, noFog: true });
      gl.disable(gl.POLYGON_OFFSET_FILL); gl.disable(gl.STENCIL_TEST);
      gl.depthMask(true); gl.disable(gl.BLEND);
    }
    {
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      model.props.forEach((pr, i) => { const sp = pr.spin(st); if (sp > 0.12 && (v.kind !== 'fpv' || pr.showFpv)) GLR.draw(R, pr.disc, propMs[i], { alpha: 0.16 + 0.12 * sp, unlit: true, mix: propMix }); });
      gl.depthMask(true); gl.disable(gl.BLEND);
    }
    if (avatars.length) drawAvatars(v);
    // cloud deck: a thin lower layer and an opaque one 12 m up, so a model climbing into it fades out
    if (S.ceilFt > 0) {
      const cy = S.ceilFt * 0.3048, base = S.precip === 'heavy' ? [0.5, 0.52, 0.56] : S.precip !== 'none' ? [0.6, 0.62, 0.66] : [0.7, 0.72, 0.75];
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      for (const [dy, a] of [[0, 0.55], [12, 0.92]]) GLR.draw(R, cloudMesh, M4.trans(cam.pos[0], cy + dy, cam.pos[2]), { unlit: true, alpha: a, tint: cam.pos[1] > cy + dy ? [0.9, 0.91, 0.93] : base });
      gl.depthMask(true); gl.disable(gl.BLEND);
    }
  }

  /* Other aircraft: the ghost lap, and the other pilots in a live room. Each is one of
     the models we already have, drawn from a stand-in state, translucent for a ghost and
     solid in its own colours for a live player. */
  function drawAvatars(v) {
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    for (const av of avatars) {
      if (av.self && v.kind === 'fpv') continue; // you are sitting in this one
      const model = MODELS[av.ac] || MODELS[AC.id], mat = planeMatrix(av.st);
      const o = { alpha: av.alpha, mix: av.mix, tint: av.tint };
      if (av.alpha < 1) gl.depthMask(false);
      for (const pt of model.parts) GLR.draw(R, pt.mesh, pt.anim ? M4.chain(mat, pt.mat, pt.anim(av.st)) : M4.mul(mat, pt.mat), o);
      for (const pr of model.props)
        GLR.draw(R, pr.blades, pr.tilt ? M4.chain(mat, pr.mat, pr.tilt(av.st), pr.post, M4.rotZ(av.ang * pr.dir)) : M4.chain(mat, pr.mat, M4.rotZ(av.ang * pr.dir)), o);
      gl.depthMask(true);
    }
    gl.disable(gl.BLEND);
  }

  /* ---------------------------------------------------------------- OSD */
  function osdText(str, x, y, align, fs, color) {
    ctx.textAlign = align; ctx.lineWidth = Math.max(2, fs / 5); ctx.strokeStyle = 'rgba(0,0,0,0.85)'; ctx.lineJoin = 'round';
    ctx.strokeText(str, x, y); ctx.fillStyle = color || '#ffffff'; ctx.fillText(str, x, y);
  }
  const fmtTime = (t) => `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  let blink = 0;
  // throttle readout; a heli shows collective pitch and headspeed instead
  const thrText = (pct) => (ROTOR(AC)
    ? (st.tele.stickIsEngine ? `THR ${Math.round(inp.thr * 100)}% ` : `${st.coll >= 0 ? '+' : ''}${(st.coll / D2R).toFixed(1)}° `) + `${Math.round((st.om * 60) / (2 * Math.PI))} RPM`
    : `THR ${Math.round(inp.thr * 100)}${pct ? '%' : ''}`);
  // one-line weather summary for the LOS readout (empty on a plain clear day)
  function wxLine() {
    const P = FL.PRECIP[S.precip], wxa = env.wx || {}, parts = [];
    const fz = wxa.lwc > 0 && wxa.T <= 0;
    if (S.precip !== 'none') parts.push(((P.liquid && atmo.Tc <= 0) ? 'FREEZING ' : '') + P.name.toUpperCase());
    else if (S.fogVis < 10000 && S.rh >= 95) parts.push(atmo.Tc <= 0 ? 'FREEZING FOG' : 'FOG');
    if (S.fogVis < 10000 || S.precip !== 'none') parts.push(`VIS ${UW.vis(Math.round(wxa.visM || S.fogVis)).toUpperCase()}`);
    if (S.ceilFt > 0) parts.push(`CEIL ${UW.ceil(S.ceilFt).toUpperCase()}`);
    if (wxa.inCloud) parts.push('IN CLOUD');
    if (fz && S.precip === 'none' && !wxa.inCloud && !(S.fogVis < 10000)) parts.push('ICING');
    const hot = Math.abs(atmo.daFt - S.elevFt) > 1500;
    if (!parts.length && !hot && S.turb < 40) return [];
    return [UW.temp(S.tempF), `DA ${Math.round(atmo.daFt / 100) * 100} FT`, S.turb >= 40 ? `TURB ${S.turb >= 75 ? 'SEVERE' : 'MOD'}` : '', ...parts].filter(Boolean);
  }
  function warnings() {
    const w = [];
    if (st.held && !armed) w.push(['THROTTLE DOWN TO ARM', '#ffd36a']);
    else if (st.held) w.push(['THROTTLE UP TO LAUNCH', '#ffd36a']);
    else if (!armed) w.push(['THROTTLE DOWN TO ARM', '#ffd36a']);
    if (holdNow()) w.push([st.tele.trans ? 'TRANSITION' : HOLD_LABEL(AC), '#ff9d42']);
    if (fsActive && blink % 1 < 0.65) w.push([apMode() === 'rtl' ? 'RC FAILSAFE · RTL' : 'RC FAILSAFE', '#ff6157']);
    else if (!fsActive && nav.link.rcLq < 60) w.push([`RC LINK ${Math.round(nav.link.rcLq)}%`, '#ff9d42']);
    if (apMode() === 'rtl' && !fsActive) w.push([`RTL · ${({ climb: 'CLIMBING', return: 'RETURNING', land: 'LANDING', loiter: 'CIRCLING HOME' })[nav.ap.phase] || ''}`, '#ffd36a']);
    if (ROTOR(AC) && !st.crashed) {
      if (armed && !holdNow() && st.wow && st.om < 0.95 * AC.rotor.om0 && AC.rotor.drive !== 'none') w.push(['SPOOLING UP', '#ffd36a']);
      else if (AC.kind === 'gyro' && st.om < 0.75 * AC.rotor.om0 && st.wow) w.push(['PREROTATING', '#ffd36a']);
      else if (!st.wow && st.om < (AC.kind === 'gyro' ? 0.6 : 0.8) * AC.rotor.om0 && blink % 1 < 0.6) w.push(['LOW HEADSPEED', '#ff6157']);
      /* The autorotation budget, and the only number worth looking at once the
         drive is off: the energy in the head against the energy it takes to stop
         the descent. Under 100% there is no flare left in it. */
      if (st.tele.free && !st.wow) {
        const f = st.tele.flare;
        w.push([`FLARE ${f > 9.95 ? '>999' : Math.round(f * 100)}%`, f < 1 ? '#ff6157' : f < 1.6 ? '#ffd36a' : '#9fd3ff']);
      }
    }
    if (S.battery && st.soc <= 0) w.push(['BATTERY EMPTY', '#ff6157']);
    else if (S.battery && st.vb / AC.batt.cells < (AC.batt.chem === 'liion' ? 3.1 : 3.45) && st.n > 0.05) w.push(['LOW BATTERY', '#ff9d42']);
    if (isVtol() && !st.crashed) {
      const f = st.fwd;
      if (f < 0.02) w.push(['HOVER', '#9fd3ff']);
      else if (f > 0.98) w.push(['FORWARD FLIGHT', '#9fd3ff']);
      else w.push([`TRANSITION ${Math.round(f * 100)}%`, '#ffd36a']);
    }
    if (hasFlaps() && st.sf > 0.01) w.push([`FLAPS ${Math.round((st.sf * R2D))}°`, '#9fd3ff']);
    if (hasGear()) {
      if (st.gear > 0.01 && st.gear < 0.99) w.push(['GEAR IN TRANSIT', '#ffd36a']);
      else if (st.gear <= 0.01) w.push(['GEAR UP', -st.p[2] < 25 && st.v[2] > 0 && blink % 1 < 0.6 ? '#ff6157' : '#ffd36a']);
    }
    const d = Math.hypot(st.p[0], st.p[1]);
    if (d > 400) w.push([`FAR · ${U.dist(d)}`, '#ff9d42']);
    if (-st.p[2] > 121.9) w.push(['ABOVE 400 FT', '#ff9d42']);
    if (S.iceCue && !st.crashed) { // not something a real aircraft tells you; turn it off to practise spotting the signs
      const ii = iceInfo();
      if (ii.lift > 0.08) w.push([`ICE −${Math.round(ii.lift * 100)}% LIFT`, '#9fd3ff']);
      if (ii.prop > 0.08) w.push([`${ROTOR(AC) ? 'BLADE' : 'PROP'} ICE −${Math.round(ii.prop * 100)}% THRUST`, '#9fd3ff']);
    }
    if (S.stallCue && Math.max(st.tele.stallL, st.tele.stallR) > 0.25 && blink % 1 < 0.6) {
      const side = st.tele.stallL - st.tele.stallR > 0.15 ? ' L' : st.tele.stallR - st.tele.stallL > 0.15 ? ' R' : '';
      w.push([`STALL${side}`, '#ff6157']);
    }
    return w;
  }
  /* ---------- HUD: pitch ladder, flight-path marker, speed / altitude / heading tapes, bank scale ---------- */
  const HUDC = '#93ffa6';
  function hudStroke(path, w = 1.6) {
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(0,0,0,0.75)'; ctx.lineWidth = w + 2.4; path(); ctx.stroke();
    ctx.strokeStyle = HUDC; ctx.lineWidth = w; path(); ctx.stroke();
  }
  function hudBox(x, y, w, h, text, align, fs) {
    ctx.fillStyle = 'rgba(0,0,0,0.55)'; ctx.fillRect(x, y - h / 2, w, h);
    hudStroke(() => { ctx.beginPath(); ctx.rect(x, y - h / 2, w, h); }, 1.4);
    osdText(text, align === 'right' ? x + w - 4 : x + 4, y, align, fs, HUDC);
  }
  // vertical tape: value in display units, ticks every `step`, labels every `lab`, `span` units over height h
  function vTape(x, cy, h, value, step, lab, span, side, fs, title, min = -Infinity) {
    const k = h / span, top = cy - h / 2, bot = cy + h / 2, dir = side === 'left' ? -1 : 1;
    ctx.save(); ctx.beginPath(); ctx.rect(x - 80, top, 160, h); ctx.clip();
    const v0 = Math.floor((value - span / 2) / step) * step;
    hudStroke(() => {
      ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bot);
      for (let u = Math.max(v0, Math.floor(min / step) * step); u <= value + span / 2 + step; u += step) {
        const y = cy - (u - value) * k, big = Math.abs(u / lab - Math.round(u / lab)) < 1e-6;
        ctx.moveTo(x, y); ctx.lineTo(x + dir * (big ? fs * 0.6 : fs * 0.3), y);
      }
    }, 1.4);
    for (let u = Math.max(Math.ceil((value - span / 2) / lab) * lab, min); u <= value + span / 2; u += lab) {
      const y = cy - (u - value) * k;
      if (Math.abs(y - cy) > fs * 0.9) osdText(String(Math.round(u)), x + dir * fs * 0.85, y, side === 'left' ? 'right' : 'left', fs * 0.72, HUDC);
    }
    ctx.restore();
    if (title) osdText(title, x, top - fs * 0.7, 'center', fs * 0.62, HUDC);
  }
  function drawHud(v, fs, cx, cy, eu, alt, gs, m, topY) {
    if (!v.cam) return;
    const f = v.h / 2 / Math.tan(v.cam.fovy / 2), tilt = camTiltNow() * D2R, pc = eu.pitch + tilt;
    const imp = S.units === 'imp';
    // pitch ladder, clipped to a central window
    const W = Math.min(v.w, v.h) * 0.42, step = f * Math.tan(5 * D2R) > fs * 1.6 ? 5 : 10; // 5° rungs only when they're far enough apart
    ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, Math.min(v.w * 0.3, v.h * 0.34), 0, Math.PI * 2); ctx.clip();
    ctx.translate(cx, cy); ctx.rotate(-eu.roll);
    const L1 = W * 0.42, gap = fs * 2.2;
    for (let d = -90; d <= 90; d += step) {
      const rel = pc - d * D2R;
      if (Math.abs(rel) > 32 * D2R && d !== 0) continue;
      const y = f * Math.tan(rel);
      if (Math.abs(y) > v.h * 0.6) continue;
      if (d === 0) { hudStroke(() => { ctx.beginPath(); ctx.moveTo(-W * 1.2, y); ctx.lineTo(-gap, y); ctx.moveTo(gap, y); ctx.lineTo(W * 1.2, y); }, 2); continue; }
      const len = d % 10 === 0 ? L1 * 0.55 : L1 * 0.3, tick = (d > 0 ? 1 : -1) * fs * 0.45;
      hudStroke(() => {
        ctx.beginPath();
        if (d < 0) ctx.setLineDash([fs * 0.45, fs * 0.3]);
        ctx.moveTo(-gap - len, y + tick); ctx.lineTo(-gap - len, y); ctx.lineTo(-gap, y);
        ctx.moveTo(gap, y); ctx.lineTo(gap + len, y); ctx.lineTo(gap + len, y + tick);
      }, 1.4);
      ctx.setLineDash([]);
      if (d % 10 === 0) { osdText(String(Math.abs(d)), -gap - len - fs * 0.25, y, 'right', fs * 0.62, HUDC); osdText(String(Math.abs(d)), gap + len + fs * 0.25, y, 'left', fs * 0.62, HUDC); }
    }
    ctx.restore();
    // waterline (where the camera points) and flight-path marker (where the aircraft is going)
    hudStroke(() => { ctx.beginPath(); ctx.moveTo(cx - fs * 1.6, cy); ctx.lineTo(cx - fs * 0.7, cy); ctx.lineTo(cx - fs * 0.35, cy + fs * 0.35); ctx.lineTo(cx, cy); ctx.lineTo(cx + fs * 0.35, cy + fs * 0.35); ctx.lineTo(cx + fs * 0.7, cy); ctx.lineTo(cx + fs * 1.6, cy); }, 1.8);
    const R0 = FL.quatToMat(st.q), vb = FL.mulMtV(R0, st.v), sp = Math.hypot(vb[0], vb[1], vb[2]);
    if (sp > 2) {
      const fw = vb[0] * Math.cos(tilt) - vb[2] * Math.sin(tilt), dn = vb[0] * Math.sin(tilt) + vb[2] * Math.cos(tilt);
      if (fw > 0.2) {
        const px = cx + (f * vb[1]) / fw, py = cy + (f * dn) / fw, r = fs * 0.42;
        if (Math.abs(px - cx) < v.w * 0.42 && Math.abs(py - cy) < v.h * 0.4)
          hudStroke(() => { ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2); ctx.moveTo(px - r, py); ctx.lineTo(px - r * 2.2, py); ctx.moveTo(px + r, py); ctx.lineTo(px + r * 2.2, py); ctx.moveTo(px, py - r); ctx.lineTo(px, py - r * 1.9); }, 1.6);
      }
    }
    // bank scale: arc with ticks at 10/20/30/45/60°, pointer at the current bank
    const BR0 = Math.min(v.w, v.h) * 0.36, by0 = cy;
    hudStroke(() => {
      ctx.beginPath();
      for (const a of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
        const t = (a - 90) * D2R, l = a % 30 === 0 ? fs * 0.6 : fs * 0.35;
        ctx.moveTo(cx + BR0 * Math.cos(t), by0 + BR0 * Math.sin(t)); ctx.lineTo(cx + (BR0 + l) * Math.cos(t), by0 + (BR0 + l) * Math.sin(t));
      }
    }, 1.3);
    const tb = clamp(-eu.roll, -70 * D2R, 70 * D2R) - Math.PI / 2;
    hudStroke(() => {
      const px = cx + (BR0 - 2) * Math.cos(tb), py = by0 + (BR0 - 2) * Math.sin(tb), nx = Math.cos(tb), ny = Math.sin(tb);
      ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px - nx * fs * 0.55 - ny * fs * 0.32, py - ny * fs * 0.55 + nx * fs * 0.32); ctx.lineTo(px - nx * fs * 0.55 + ny * fs * 0.32, py - ny * fs * 0.55 - nx * fs * 0.32); ctx.closePath();
    }, 1.4);
    // speed tape (left) and altitude tape (right)
    const th = v.h * 0.46, sx = v.x + m + fs * 3.6, ax = v.x + v.w - m - fs * 3.6;
    const spd = imp ? st.tele.V * 2.23694 : st.tele.V * 3.6, altU = imp ? alt * 3.2808 : alt;
    vTape(sx, cy, th, spd, 1, 10, imp ? 40 : 60, 'left', fs, imp ? 'MPH' : 'KM/H', 0);
    vTape(ax, cy, th, altU, imp ? 10 : 2, imp ? 50 : 10, imp ? 200 : 60, 'right', fs, imp ? 'FT' : 'M');
    hudBox(sx - fs * 3.2, cy, fs * 3.0, fs * 1.3, String(Math.round(spd)), 'right', fs);
    hudBox(ax + fs * 0.2, cy, fs * 3.4, fs * 1.3, String(Math.round(altU)), 'left', fs);
    // vario: a bar beside the altitude tape (full scale ±5 m/s) and the number under it
    const vs = -st.v[2], vh = clamp(vs / 5, -1, 1) * th * 0.45;
    hudStroke(() => { ctx.beginPath(); ctx.moveTo(ax + fs * 3.9, cy); ctx.lineTo(ax + fs * 3.9, cy - vh); ctx.moveTo(ax + fs * 3.6, cy - vh); ctx.lineTo(ax + fs * 4.2, cy - vh); }, 2.4);
    osdText(`${vs >= 0 ? '↑' : '↓'}${imp ? Math.abs(vs * 3.28).toFixed(0) : Math.abs(vs).toFixed(1)}`, ax + fs * 1.6, cy + th / 2 + fs * 0.8, 'center', fs * 0.8, HUDC);
    osdText(`GS ${Math.round(imp ? gs * 2.23694 : gs * 3.6)}`, sx - fs * 1.4, cy + th / 2 + fs * 0.8, 'center', fs * 0.8, HUDC);
    // heading tape (top)
    const hdg = ((eu.yaw * R2D) % 360 + 360) % 360, tw = Math.min(v.w * 0.5, fs * 16), hy = topY + fs * 0.3, kx = tw / 60;
    ctx.save(); ctx.beginPath(); ctx.rect(cx - tw / 2, hy - fs, tw, fs * 2.4); ctx.clip();
    hudStroke(() => {
      ctx.beginPath(); ctx.moveTo(cx - tw / 2, hy); ctx.lineTo(cx + tw / 2, hy);
      for (let d = Math.floor((hdg - 35) / 5) * 5; d <= hdg + 35; d += 5) { const x = cx + (d - hdg) * kx; ctx.moveTo(x, hy); ctx.lineTo(x, hy + (d % 10 === 0 ? fs * 0.45 : fs * 0.25)); }
    }, 1.3);
    for (let d = Math.ceil((hdg - 30) / 30) * 30; d <= hdg + 30; d += 30) {
      const n = ((d % 360) + 360) % 360, lab = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' }[n] || String(n / 10).padStart(2, '0');
      const x = cx + (d - hdg) * kx;
      if (Math.abs(x - cx) > fs * 1.3) osdText(lab, x, hy + fs * 1.05, 'center', fs * 0.7, HUDC);
    }
    ctx.restore();
    hudBox(cx - fs * 1.4, hy + fs * 1.05, fs * 2.8, fs * 1.15, String(Math.round(hdg) % 360).padStart(3, '0'), 'right', fs * 0.8);
  }

  /* ---------- analog video breakup: snow, sync tearing, dropouts ---------- */
  const NOISE = Array.from({ length: 4 }, () => {
    const c = document.createElement('canvas'); c.width = 192; c.height = 144;
    const g = c.getContext('2d'), im = g.createImageData(192, 144);
    for (let i = 0; i < im.data.length; i += 4) { const v = Math.random() < 0.5 ? Math.random() * 90 : 150 + Math.random() * 105; im.data[i] = im.data[i + 1] = im.data[i + 2] = v; im.data[i + 3] = 255; }
    g.putImageData(im, 0, 0); return c;
  });
  function drawStatic(v, q) {
    if (q >= 0.98) return;
    const bad = 1 - q, nz = NOISE[(Math.random() * NOISE.length) | 0];
    ctx.save(); ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = q <= 0.02 ? 1 : Math.min(0.92, Math.pow(bad, 1.6) * 0.95);
    const ox = Math.random() * 40, oy = Math.random() * 30;
    ctx.drawImage(nz, ox, oy, 192 - ox, 144 - oy, v.x, v.y, v.w * (1 + ox / 192), v.h * (1 + oy / 144));
    if (q < 0.6) { // sync trouble: torn bands and rolling black bars
      const nb = Math.round((0.6 - q) * 12);
      for (let i = 0; i < nb; i++) {
        const y = v.y + Math.random() * v.h, h = 3 + Math.random() * v.h * 0.06, sh = (Math.random() - 0.5) * v.w * 0.15;
        ctx.globalAlpha = 0.5 + 0.5 * bad;
        ctx.drawImage(nz, 0, Math.random() * 100, 192, 8, v.x + sh, y, v.w, h);
        if (Math.random() < 0.3) { ctx.fillStyle = '#000'; ctx.fillRect(v.x, y + h, v.w, h * 0.6); }
      }
    }
    ctx.restore();
  }

  /* ---------- precipitation, lens water and frost (drawn on the OSD canvas, projected per view) ---------- */
  const PRN = 480, prt = Array.from({ length: PRN }, () => [Math.random(), Math.random(), Math.random(), Math.random()]);
  let wxClock = 0, osdDt = 0;
  const lensDrops = [];
  function project(vp, v, p) {
    const cw = vp[3] * p[0] + vp[7] * p[1] + vp[11] * p[2] + vp[15];
    if (cw < 0.3) return null;
    return [v.x + ((vp[0] * p[0] + vp[4] * p[1] + vp[8] * p[2] + vp[12]) / cw + 1) * 0.5 * v.w, v.y + (1 - (vp[1] * p[0] + vp[5] * p[1] + vp[9] * p[2] + vp[13]) / cw) * 0.5 * v.h, cw];
  }
  function drawPrecip(v) {
    const P = FL.PRECIP[S.precip];
    if (!P || !P.R || !v.vp || !v.cam) return;
    const wet = P.liquid || atmo.Tc > 2, inC = v.look && v.look.inCloud;
    if (inC) return; // inside the cloud you see grey, not drops
    const n = Math.round(PRN * Math.min(1, wet ? 0.3 + P.R / 30 : 0.45 + P.R / 6)), B = wet ? 26 : 20;
    const c = v.cam.pos, w = env.wind, t = wxClock;
    const vd = [w[1], -(wet ? P.fall : P.fall) - w[2], -w[0]]; // drop velocity, render axes (x east, y up, z south)
    const vc = v.kind === 'fpv' ? [st.v[1], -st.v[2], -st.v[0]] : [0, 0, 0];
    const rel = [vd[0] - vc[0], vd[1] - vc[1], vd[2] - vc[2]], ex = 0.035; // streak = motion during ~1/30 s
    const wrap = (o, vel, ci) => ((((o * B + vel * t - ci) % B) + B) % B) - B / 2 + ci;
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(205,215,228,0.35)'; ctx.fillStyle = 'rgba(250,251,255,0.85)';
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const o = prt[i];
      const wob = wet ? 0 : Math.sin(t * 1.7 + o[3] * 6.3) * 0.5;
      const p = [wrap(o[0], vd[0], c[0]) + wob, wrap(o[1], vd[1], c[1]), wrap(o[2], vd[2], c[2])];
      const a = project(v.vp, v, p);
      if (!a || a[0] < v.x || a[0] > v.x + v.w || a[1] < v.y || a[1] > v.y + v.h) continue;
      if (wet) {
        const b = project(v.vp, v, [p[0] - rel[0] * ex, p[1] - rel[1] * ex, p[2] - rel[2] * ex]);
        if (!b) continue;
        ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
      } else {
        const r = clamp(55 / a[2], 0.6, 3.2);
        ctx.moveTo(a[0] + r, a[1]); ctx.arc(a[0], a[1], r, 0, Math.PI * 2);
      }
    }
    if (wet) ctx.stroke(); else ctx.fill();
  }
  // water drops on the FPV lens in rain or cloud above freezing; frost when the lens ices
  function drawLens(v, dt) {
    const P = FL.PRECIP[S.precip], wxa = env.wx || {};
    const wetRate = (wxa.T > 0 ? (P.liquid ? P.R : 0) + (wxa.inCloud ? 3 : 0) : 0) * (1 + Math.min(2, (st.tele.V || 0) / 12));
    if (Math.random() < wetRate * 0.04 && lensDrops.length < 40) lensDrops.push({ x: Math.random(), y: Math.random(), r: 0.008 + Math.random() * 0.022, life: 3 + Math.random() * 6 });
    const sp = (st.tele.V || 0) / 30;
    for (let i = lensDrops.length - 1; i >= 0; i--) {
      const d = lensDrops[i];
      d.life -= dt * (1 + sp * 2); d.y += dt * (0.01 + sp * 0.12); d.x += (d.x - 0.5) * dt * sp * 0.3;
      if (d.life <= 0 || d.y > 1.1) { lensDrops.splice(i, 1); continue; }
      const R0 = d.r * Math.min(v.w, v.h), x = v.x + d.x * v.w, y = v.y + d.y * v.h;
      ctx.beginPath(); ctx.arc(x, y, R0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(200,214,230,0.16)'; ctx.fill();
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,0.28)'; ctx.stroke();
    }
    const ice = st.iceLens;
    if (ice > 0.02) {
      const cx = v.x + v.w / 2, cy = v.y + v.h / 2, Rr = Math.hypot(v.w, v.h) / 2;
      const g = ctx.createRadialGradient(cx, cy, Rr * 0.6 * (1 - ice), cx, cy, Rr);
      g.addColorStop(0, 'rgba(235,242,250,0)'); g.addColorStop(1, `rgba(235,242,250,${(0.9 * ice).toFixed(3)})`);
      ctx.fillStyle = g; ctx.fillRect(v.x, v.y, v.w, v.h);
      if (ice > 0.4) { ctx.fillStyle = `rgba(230,238,246,${(0.55 * (ice - 0.4) / 0.6).toFixed(3)})`; ctx.fillRect(v.x, v.y, v.w, v.h); }
    }
  }
  function drawOSD(views) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    const eu = FL.eulerFromMat(FL.quatToMat(st.q));
    // what the flight controller reports: baro height above home, GPS ground speed and position
    const alt = nav.baro.alt, gs = Math.hypot(nav.gps.v[0], nav.gps.v[1]);
    const aglNow = agl();
    const W = warnings();
    for (const v of views) {
      ctx.save(); ctx.beginPath(); ctx.rect(v.x, v.y, v.w, v.h); ctx.clip();
      const fs = clamp(Math.round(Math.min(v.w, v.h) / 24), 12, 24);
      ctx.font = `${fs}px "Share Tech Mono", ui-monospace, Menlo, Consolas, monospace`; ctx.textBaseline = 'middle';
      const cx = v.x + v.w / 2, cy = v.y + v.h / 2, m = fs * 1.1;
      const topY = v.y + (v.y < 4 ? 60 + fs : m + fs * 0.4);
      const lift = sticksShown && v.y + v.h >= cssH - 2 ? 165 : 0; // keep the bottom row clear of touch sticks
      drawPrecip(v);
      if (v.kind === 'fpv') drawLens(v, osdDt);
      if (v.kind === 'fpv' && S.osd !== 'off') {
        const full = S.osd === 'full', hud = full && S.hud === 'hud';
        if (hud) drawHud(v, fs, cx, cy, eu, alt, gs, m, topY);
        // crosshair and artificial horizon
        ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 2;
        if (!hud) { ctx.beginPath(); ctx.moveTo(cx - fs * 1.2, cy); ctx.lineTo(cx - fs * 0.4, cy); ctx.moveTo(cx + fs * 0.4, cy); ctx.lineTo(cx + fs * 1.2, cy); ctx.moveTo(cx, cy - fs * 0.4); ctx.lineTo(cx, cy - fs * 0.15); ctx.stroke(); }
        if (full && !hud && v.cam) {
          const f = v.h / 2 / Math.tan(v.cam.fovy / 2);
          const pc = eu.pitch + camTiltNow() * D2R;
          if (Math.abs(pc) < 1.2) {
            const off = f * Math.tan(pc);
            ctx.save(); ctx.translate(cx, cy); ctx.rotate(-eu.roll); ctx.translate(0, off);
            ctx.strokeStyle = 'rgba(0,0,0,0.7)'; ctx.lineWidth = 4;
            const L1 = Math.min(v.w, v.h) * 0.22, gap = fs * 2.2;
            ctx.beginPath(); ctx.moveTo(-L1, 0); ctx.lineTo(-gap, 0); ctx.moveTo(gap, 0); ctx.lineTo(L1, 0); ctx.stroke();
            ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
            ctx.restore();
          }
        }
        osdText(modeOsd(S.mode), v.x + m, topY, 'left', fs);
        osdText(fmtTime(flightTime), v.x + v.w - m, topY, 'right', fs);
        if (full) { // link quality, signal, GPS, rangefinder
          const lq = Math.round(nav.link.rcLq), col = lq < 60 ? '#ff6157' : lq < 90 ? '#ffd36a' : '#fff', y1 = topY + fs * 1.15;
          osdText(`LQ ${lq} ${Math.round(nav.link.rcRssi)}dBm`, v.x + m, y1, 'left', fs * 0.72, col);
          osdText(`GPS ${nav.gps.sats}`, v.x + v.w - m, y1, 'right', fs * 0.72);
          if (S.lidar !== 'none') osdText(nav.rng.valid && nav.est.src === 'lidar' ? `RNG ${U.alt(nav.rng.d)}` : 'RNG ---', v.x + v.w - m, y1 + fs * 0.95, 'right', fs * 0.72, nav.est.src === 'lidar' ? '#93ffa6' : 'rgba(255,255,255,0.6)');
          /* Height above the ground directly below, straight out of the
             heightfield. The altitude tape reads height above the field, which
             over a mountain is not the number that keeps you out of the trees:
             fly up a valley and the tape climbs while the ground climbs faster.
             Shown only on a map, because on the flat field the two are equal. */
          if (mapInfo) {
            const ag = aglNow;
            osdText(`AGL ${U.alt(Math.max(0, ag))}`, v.x + m, y1 + fs * 0.95, 'left', fs * 0.72, ag < 15 ? '#ffd36a' : ag < 5 ? '#ff6157' : '#93ffa6');
          }
        }
        if (!hud) {
          osdText(`ALT ${U.alt(alt)}`, v.x + m, cy, 'left', fs);
          osdText(`${U.spd(st.tele.V)}`, v.x + v.w - m, cy, 'right', fs);
        }
        if (full && !hud) {
          const vs = -st.v[2];
          osdText(`${vs >= 0 ? '↑' : '↓'}${S.units === 'imp' ? Math.abs(vs * 3.28).toFixed(0) + ' ft/s' : Math.abs(vs).toFixed(1) + ' m/s'}`, v.x + m, cy + fs * 1.3, 'left', fs * 0.85);
          osdText(`GS ${U.spd(gs)}`, v.x + v.w - m, cy + fs * 1.3, 'right', fs * 0.85);
        }
        const by = v.y + v.h - m - fs * 0.2 - lift;
        if (S.battery) osdText(`${st.vb.toFixed(1)}V ${Math.round(st.mAh)}mAh`, v.x + m, by, 'left', fs);
        osdText(thrText(false), cx, by, 'center', fs);
        // home arrow + distance
        const hd = Math.hypot(nav.gps.p[0], nav.gps.p[1]);
        const brg = Math.atan2(-nav.gps.p[1], -nav.gps.p[0]) - eu.yaw;
        const ax = v.x + v.w - m - fs * 4.6, ay = by;
        ctx.save(); ctx.translate(ax, ay); ctx.rotate(brg);
        ctx.beginPath(); ctx.moveTo(0, -fs * 0.6); ctx.lineTo(fs * 0.42, fs * 0.45); ctx.lineTo(0, fs * 0.2); ctx.lineTo(-fs * 0.42, fs * 0.45); ctx.closePath();
        ctx.fillStyle = '#fff'; ctx.strokeStyle = 'rgba(0,0,0,0.85)'; ctx.lineWidth = 2; ctx.stroke(); ctx.fill(); ctx.restore();
        osdText(U.dist(hd), v.x + v.w - m, by, 'right', fs);
      }
      if (v.kind === 'los' && S.losInfo) {
        const s2 = Math.max(11, fs * 0.8);
        ctx.font = `${s2}px "Share Tech Mono", ui-monospace, Menlo, Consolas, monospace`;
        const y2 = v.y + v.h - m - lift;
        osdText(`ALT ${U.alt(alt)}  SPD ${U.spd(st.tele.V)}  ${thrText(true)}${S.battery ? '  ' + st.vb.toFixed(1) + 'V' : ''}`, v.x + m, y2, 'left', s2);
        osdText(`WIND ${U.wind(S.windSpd)} from ${compass(S.windDir)} · ${modeName(S.mode).toUpperCase()} · LQ ${Math.round(nav.link.rcLq)}%`, v.x + m, y2 - s2 * 1.4, 'left', s2, 'rgba(255,255,255,0.85)');
        const wl = wxLine();
        if (wl.length) { // one line if it fits, else two
          const one = wl.join(' · '), fits = ctx.measureText(one).width < v.w - 2 * m;
          const rows = fits ? [one] : [wl.slice(0, Math.ceil(wl.length / 2)).join(' · '), wl.slice(Math.ceil(wl.length / 2)).join(' · ')];
          rows.reverse().forEach((r, i) => osdText(r, v.x + m, y2 - s2 * (2.8 + 1.4 * i), 'left', s2, 'rgba(225,238,255,0.85)'));
        }
        ctx.font = `${fs}px "Share Tech Mono", ui-monospace, Menlo, Consolas, monospace`;
      }
      // warnings
      const wy = topY + fs * (v.kind === 'fpv' && S.osd === 'full' && S.hud === 'hud' ? 2.9 : 1.6); // clear of the HUD heading tape
      W.forEach(([t, c], i) => osdText(t, cx, wy + i * fs * 1.35, 'center', fs, c));
      if (osdFlash.t > 0) osdText(osdFlash.text, cx, cy - fs * 3, 'center', fs, '#cfe9f3');
      if (race.phase === 'count') {
        const left = (race.startAt - NET.nowMs()) / 1000;
        osdText(left > 0.4 ? String(Math.ceil(left)) : 'GO', cx, cy - fs * 4.6, 'center', fs * 2.6, left > 0.4 ? '#ffd36a' : '#6ad49a');
      }
      if (S.net.spec && race.r) {
        const w = race.watch && race.r.peers.get(race.watch);
        osdText(w ? `WATCHING ${(w.name || 'PILOT').toUpperCase()}` : 'SPECTATING · PICK A PILOT', cx, v.y + v.h - m - fs * 4.6 - lift, 'center', Math.max(11, fs * 0.8), '#9fe8ff');
      }
      if (avatars.length) drawTags(v, fs);
      /* The range counter, in every view. The two numbers a rep-counting
         range exists to show — attempts and hits — go where the lesson's
         instruction goes, because on the range they are the instruction. */
      const rt = rangeText();
      if (rt) {
        const rfs = v.kind === 'fpv' ? fs : Math.max(11, fs * 0.82);
        const clear = v.kind === 'fpv' ? fs * 2.8 : Math.max(11, fs * 0.8) * 4.6;
        const y0 = v.y + v.h - m - clear - lift;
        osdText(rt.head, cx, y0, 'center', rfs * 1.35, rgs.result ? '#6ad49a' : '#ffd36a');
        osdText(rt.say, cx, y0 - rfs * 1.7, 'center', rfs * 0.85, 'rgba(255,255,255,0.88)');
        if (rgs.flash.t > 0) osdText(rgs.flash.text, cx, y0 - rfs * 3.1, 'center', rfs, '#ff9d6a');
      }
      const tt = rt ? null : tutText();
      if (tt) {
        // above whatever that view already puts along the bottom: the FPV
        // battery/throttle row, or the line-of-sight info and weather lines
        const tfs = v.kind === 'fpv' ? fs : Math.max(11, fs * 0.82);
        const clear = v.kind === 'fpv' ? fs * 2.8 : Math.max(11, fs * 0.8) * 4.6;
        const y0 = v.y + v.h - m - clear - lift;
        osdText(tt.say, cx, y0, 'center', tfs * 1.1, tut.result ? '#6ad49a' : '#ffd36a');
        osdText(tt.head + (tt.note ? '   ' + tt.note.toUpperCase() : ''), cx, y0 - tfs * 1.5, 'center', tfs * 0.85, 'rgba(255,255,255,0.88)');
        if (tut.flash.t > 0) osdText(tut.flash.text, cx, y0 - tfs * 3, 'center', tfs, '#ff9d6a');
      }
      const ct = tutOn() || rangeOn() ? '' : courseText();
      if (ct) {
        const cfs = v.kind === 'fpv' ? fs : Math.max(11, fs * 0.8);
        const cy2 = v.kind === 'fpv' ? v.y + v.h - m - fs * 1.6 - lift : v.y + v.h - m - fs * 3.2 - lift;
        osdText(ct, cx, cy2, 'center', cfs, '#ffd36a');
        // split against the ghost at each gate: − means you are up on it
        if (ghost.split.t > 0) osdText(ghost.split.text, cx, cy2 - cfs * 1.35, 'center', cfs * 1.15, ghost.split.ahead ? '#6ad49a' : '#ff9d6a');
      }
      if (v.kind === 'fpv') drawStatic(v, nav.link.vidQ); // analog: the OSD is in the video signal, so it breaks up too
      ctx.restore();
    }
    // split divider
    if (views.length > 1) {
      const b = views[1];
      ctx.fillStyle = 'rgba(15,21,25,0.9)';
      if (b.x === 0) ctx.fillRect(0, Math.min(views[0].y + views[0].h, b.y + b.h) - 1, cssW, 3);
      else ctx.fillRect(Math.min(views[0].x + views[0].w, b.x + b.w) - 1, 0, 3, cssH);
      ctx.font = '600 10px "Chakra Petch", system-ui, sans-serif'; ctx.textBaseline = 'top';
      for (const v of views) osdText(v.kind === 'fpv' ? 'FPV' : 'LINE OF SIGHT', v.x + 12, v.y + (v.y < 4 ? 64 : 10), 'left', 11, 'rgba(255,255,255,0.75)');
    }
    if (S.eng) drawEng(views[0]);
    if (S.fps) { ctx.font = '12px "Share Tech Mono", monospace'; ctx.textBaseline = 'bottom'; osdText(`${fpsVal} fps`, cssW - 10, cssH - 8, 'right', 12, '#9fe6b8'); }
  }
  // a tag over every other aircraft in view: who it is, and how far off if it is far away
  function drawTags(v, fs) {
    if (!v.vp) return;
    const s2 = Math.max(10, Math.round(fs * 0.68));
    ctx.font = `${s2}px "Share Tech Mono", ui-monospace, Menlo, Consolas, monospace`;
    for (const av of avatars) {
      if (!av.label) continue;
      const pr = project(v.vp, v, [av.st.p[1], -av.st.p[2], -av.st.p[0]]);
      if (!pr || pr[0] < v.x + 4 || pr[0] > v.x + v.w - 4 || pr[1] < v.y + 4 || pr[1] > v.y + v.h - 4) continue;
      const far = pr[2] > 120 ? `  ${U.dist(pr[2])}` : '';
      osdText(av.label + far, pr[0], pr[1] - s2 * 1.6, 'center', s2, av.col || '#9fe8ff');
    }
    ctx.font = `${fs}px "Share Tech Mono", ui-monospace, Menlo, Consolas, monospace`;
  }
  function wxEng() {
    const ii = iceInfo(), wxa = env.wx || {};
    const out = [`air ${(wxa.T ?? atmo.Tc).toFixed(1)}°C   pack ${st.bT.toFixed(1)}°C ${Math.round(FL.battR(AC.batt, st.bT) * 1000)} mΩ`];
    if (ii.kc > 0 || st.iceProp > 0 || st.iceLens > 0) out.push(`ice k/c ${(ii.kc * 100).toFixed(2)}%  lift −${Math.round(ii.lift * 100)}%  prop −${Math.round(ii.prop * 100)}%  +${Math.round(ii.mass * 1000)} g`);
    if (mapInfo && S.terrainWind) {
      const w = Math.hypot(env.wind[0], env.wind[1]);
      out.push(`agl ${U.alt(Math.max(0, agl()))}  wind ${w.toFixed(1)} m/s  ${tw.lift >= 0 ? 'lift' : 'sink'} ${Math.abs(tw.lift).toFixed(1)} m/s`);
      if (tw.conf > 0.05 || tw.lee > 0.05) out.push(`channelled ${Math.round(tw.conf * 100)}%   lee ${Math.round(tw.lee * 100)}% of a ${Math.round(tw.crestM)} m crest`);
    }
    return out;
  }
  function drawEng(v) {
    const t = st.tele, x = v.x + 12, y0 = v.y + (v.y < 4 ? 92 : 30);
    if (ROTARY(AC)) {
      const L2 = AC.kind === 'vtol'
        ? [`V  ${t.V.toFixed(1)} m/s (${(t.V * 3.6).toFixed(0)} km/h)   n ${t.nz.toFixed(2)} g`,
           `α ${(t.alpha * R2D).toFixed(1)}°   β ${(t.beta * R2D).toFixed(1)}°   CL ${t.CL.toFixed(2)}`,
           `T  ${t.T.toFixed(1)} N   transition ${Math.round(st.fwd * 100)}%`,
           `motors ${st.mot.map((m) => Math.round(m * 100)).join(' ')}%`,
           `pack ${st.vb.toFixed(1)} V  ${st.I.toFixed(0)} A`]
        : AC.kind === 'quad'
        ? [`V  ${t.V.toFixed(1)} m/s   n ${t.nz.toFixed(2)} g`, `T  ${t.T.toFixed(1)} N   T/W max ${(t.tw || 0).toFixed(1)}`,
           `motors ${st.mot.map((m) => Math.round(m * 100)).join(' ')}%`, `pack ${st.vb.toFixed(1)} V  ${st.I.toFixed(0)} A   wash ${(t.wash || 0).toFixed(2)}`]
        : [`V  ${t.V.toFixed(1)} m/s   n ${t.nz.toFixed(2)} g`, `T  ${t.T.toFixed(1)} N   rotor ${Math.round(st.om * 60 / (2 * Math.PI))} rpm`,
           `collective ${((t.coll || 0) * R2D).toFixed(1)}°   inflow ${(t.vi || 0).toFixed(1)} m/s`, `shaft ${(t.Pm || 0).toFixed(0)} W   pack ${st.vb.toFixed(1)} V  ${st.I.toFixed(0)} A`,
           `vortex ring ${Math.round((t.vrs || 0) * 100)}%   blade stall ${Math.round(Math.min(1, t.bladeStall || 0) * 100)}%`];
      L2.push(...wxEng());
      ctx.font = '12px "Share Tech Mono", ui-monospace, monospace'; ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(15,21,25,0.72)'; ctx.fillRect(x - 6, y0 - 12, 300, L2.length * 17 + 8);
      L2.forEach((l, i) => osdText(l, x, y0 + i * 17, 'left', 12, '#cfe9f3'));
      return;
    }
    const lines = [
      `α  ${(t.alpha * R2D).toFixed(1)}°   β ${(t.beta * R2D).toFixed(1)}°`,
      `V  ${t.V.toFixed(1)} m/s   q ${t.qbar.toFixed(0)} Pa`,
      `CL ${t.CL.toFixed(2)}   n ${t.nz.toFixed(2)} g`,
      `T  ${t.T.toFixed(2)} N   ρ ${env.rho.toFixed(3)}`,
      ...wxEng(),
    ];
    ctx.font = '12px "Share Tech Mono", ui-monospace, monospace'; ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(15,21,25,0.72)'; ctx.fillRect(x - 6, y0 - 12, 300, lines.length * 17 + 38);
    lines.forEach((l, i) => osdText(l, x, y0 + i * 17, 'left', 12, '#cfe9f3'));
    const by = y0 + lines.length * 17 + 4;
    osdText('stalled', x, by, 'left', 12, '#cfe9f3');
    for (const [lab, val, ox] of [['L', t.stallL, 60], ['R', t.stallR, 130]]) {
      ctx.fillStyle = 'rgba(255,255,255,0.15)'; ctx.fillRect(x + ox, by - 5, 56, 10);
      ctx.fillStyle = val > 0.25 ? '#ff6157' : '#6ad49a'; ctx.fillRect(x + ox, by - 5, 56 * clamp(val, 0, 1), 10);
      osdText(lab, x + ox - 10, by, 'left', 12, '#cfe9f3');
    }
  }

  /* ---------------------------------------------------------------- audio */
  let actx = null, osc = null, osc2 = null, gainN = null, filt = null;
  function unlockAudio() {
    if (actx || !S.sound) { if (actx && actx.state === 'suspended') actx.resume(); return; }
    try {
      actx = new (window.AudioContext || window.webkitAudioContext)();
      osc = actx.createOscillator(); osc.type = 'sawtooth';
      osc2 = actx.createOscillator(); osc2.type = 'square';
      filt = actx.createBiquadFilter(); filt.type = 'lowpass'; filt.frequency.value = 1400; filt.Q.value = 0.7;
      gainN = actx.createGain(); gainN.gain.value = 0;
      const g2 = actx.createGain(); g2.gain.value = 0.25;
      osc.connect(filt); osc2.connect(g2); g2.connect(filt); filt.connect(gainN); gainN.connect(actx.destination);
      osc.start(); osc2.start();
    } catch (e) { actx = null; }
  }
  function updateAudio(losDist) {
    if (!actx) return;
    const t = actx.currentTime;
    let g = S.sound && !paused && !st.crashed ? 0.012 + 0.05 * st.n : 0;
    const K0 = { wing: [120, 520, 1.5], conventional: [70, 260, 2], quad: [170, 950, 1.5], vtol: [170, 1100, 1.5], heli: [0, 0, 2] }[AC.kind] || [120, 520, 1.5];
    let f = K0[0] + K0[1] * st.n;
    if (AC.motor) f *= 0.127 / AC.motor.D; // bigger props turn slower: lower note
    if (ROTOR(AC)) { f = (st.om / (2 * Math.PI)) * AC.rotor.blades; g = S.sound && !paused && !st.crashed ? 0.015 + 0.04 * (st.om / AC.rotor.om0) : 0; } // blade pass
    if (S.view !== 'fpv') {
      g /= 1 + losDist / 45;
      // Doppler for fly-bys (pilot at the origin)
      const r = Math.hypot(st.p[0], st.p[1], st.p[2]) || 1;
      const vr = (st.v[0] * st.p[0] + st.v[1] * st.p[1] + st.v[2] * st.p[2]) / r;
      f *= 343 / (343 + vr);
    }
    gainN.gain.setTargetAtTime(g, t, 0.05);
    osc.frequency.setTargetAtTime(f, t, 0.04);
    osc2.frequency.setTargetAtTime(f * K0[2], t, 0.04);
  }

  /* ---------------------------------------------------------------- loop */
  function gauss() { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
  /* Wind = mean wind (log profile, slowed in the lee of trees and buildings) + big slow gusts +
     Dryden turbulence (MIL-F-8785C low-altitude model) + mechanical turbulence behind obstacles.
     Planes also get Dryden rotational gusts (p, q, r), which is what makes a small wing rock. */
  const turbV = [0, 0, 0], gwV = [0, 0, 0];
  let lee = 0;
  const ou = (x, tau, sig, dt) => x + (-x / tau) * dt + sig * Math.sqrt((2 * dt) / tau) * gauss();
  function leeAt(pN, pE, h, Wm, dir) {
    if (Wm < 1 || !world.blockers) return 0;
    const dN = -Math.cos(dir), dE = -Math.sin(dir); // the way the wind blows
    let f = 0;
    for (const b of world.blockers) {
      const rN = pN - b.n, rE = pE - b.e, along = rN * dN + rE * dE;
      if (along < -b.r || along > 10 * b.h || h > 1.6 * b.h) continue;
      const lat = Math.abs(-rN * dE + rE * dN), wid = b.r + 0.15 * Math.max(0, along) + 1;
      if (lat > wid) continue;
      f = Math.max(f, (1 - Math.max(0, along) / (10 * b.h)) * (1 - h / (1.6 * b.h)) * (1 - lat / wid));
    }
    return f;
  }
  const tw = TERRAIN.newWind(); // the terrain's doing: channelling, lift, lee
  function updateWind(dt) {
    const Wm = S.windSpd, dir = S.windDir * D2R, sig = (S.gust / 100) * Wm;
    for (let i = 0; i < 3; i++) gust[i] = ou(gust[i], i < 2 ? 2.2 : 1.0, sig * (i < 2 ? 1 : 0.35), dt);
    /* Height above the GROUND, not above the datum. The log wind profile, the
       Dryden scale lengths and the ground's damping of vertical gusts are all
       about how far you are from the surface; on the flat field that was the
       same as -p[2] and over terrain it is not. In a valley 40 m below the
       datum the old number went negative and clamped, so the wind in the
       bottom of a canyon came out at the minimum profile whatever the depth. */
    const h = Math.max(0.3, agl());
    const prof = clamp(Math.log(h / 0.03) / Math.log(10 / 0.03), 0.3, 1.3); // log profile, 10 m reference
    lee = leeAt(st.p[0], st.p[1], h, Wm, dir);
    /* What the ground does to it. The free stream goes in already profiled, so
       what comes back is the real local flow; its `lee` joins the one from
       trees and buildings, so terrain and obstacles shelter on one model and
       feed the same reduced wind, sinking air and mechanical turbulence. */
    let bN = -Wm * Math.cos(dir) * prof, bE = -Wm * Math.sin(dir) * prof;
    if (S.terrainWind && mapInfo) {
      TERRAIN.terrainWind(terrain, st.p[0], st.p[1], h, bN, bE, tw);
      bN = tw.wN; bE = tw.wE;
      lee = Math.max(lee, tw.lee);
    } else { tw.wN = bN; tw.wE = bE; tw.wD = 0; tw.lift = 0; tw.lee = 0; tw.conf = 0; tw.crestM = 0; }
    // Dryden: σw = 0.1·W20 (W20 = wind at 20 ft: 15 kt light, 30 moderate, 45 severe → 100% here = 45 kt),
    // σu = σw / (0.177 + 0.000823·h)^0.4, scale lengths Lw = h, Lu = h / (0.177 + 0.000823·h)^1.2 (feet)
    const hf = Math.max(5, h * 3.2808), kq = 0.177 + 0.000823 * Math.min(hf, 1000);
    const sw = 0.1 * (S.turb / 100) * 23.1, su = sw / Math.pow(kq, 0.4);
    const Lw = hf * 0.3048, Lu = (hf / Math.pow(kq, 1.2)) * 0.3048;
    const V = Math.max(4, st.tele.V || 0);
    const smech = 0.45 * Wm * lee, tmech = 0.4; // eddies shed by the obstacle
    const gnd = Math.min(1, h / 4); // the ground stops vertical gusts
    for (let i = 0; i < 2; i++) turbV[i] = ou(turbV[i], Math.max(dt * 2, Lu / V), Math.hypot(su, smech), dt);
    turbV[2] = ou(turbV[2], Math.max(dt * 2, Math.min(Lw / V, tmech + Lw / V)), Math.hypot(sw, smech) * gnd, dt);
    if (!ROTARY(AC) && sw > 0) {
      const b = AC.b, sp = sw * Math.sqrt((0.8 * Math.cbrt((Math.PI * Lw) / (4 * b)) * Math.PI * Math.PI) / (8 * b * Lw));
      const tp = Math.max(dt * 2, (4 * b) / (Math.PI * V));
      gwV[0] = ou(gwV[0], tp, sp, dt); gwV[1] = ou(gwV[1], tp * 2, sp * 0.5, dt); gwV[2] = ou(gwV[2], tp * 2, sp * 0.4, dt);
    } else gwV[0] = gwV[1] = gwV[2] = 0;
    env.gw = gwV;
    const shelter = 1 - 0.6 * lee;
    env.wind = [
      bN * shelter + gust[0] * prof + turbV[0],
      bE * shelter + gust[1] * prof + turbV[1],
      // the flow following the ground, plus the sink behind whatever is upwind
      tw.wD + gust[2] * Math.min(1, h / 10) + turbV[2] + 0.25 * Wm * lee * gnd,
    ];
  }
  function sockMatrix() {
    const Wm = S.windSpd, dir = S.windDir * D2R;
    const wn = -Wm * Math.cos(dir) + gust[0], we = -Wm * Math.sin(dir) + gust[1];
    const sp = Math.hypot(wn, we);
    const droop = (Math.PI / 2) * 0.92 * (1 - clamp(sp / 7, 0, 1));
    const s0 = sockNE(), sg = terrain.heightAt(s0.n, s0.e); // the pole stands on the terrain
    return M4.chain(M4.trans(s0.e, sg + SOCK_POS[1], -s0.n), M4.rotY(Math.atan2(wn, we)), M4.rotZ(-droop));
  }
  /* ---------- sensors, link and autopilot glue ---------- */
  // what's under a point (NED north, east): top height and how well it reflects the lidar's 905 nm light
  function surfaceAt(n, e) {
    const x = e, z = -n, P = FL.PRECIP[S.precip], wet = P.liquid && P.R > 0 && atmo.Tc > 0;
    const onRunway = !mapInfo && Math.abs(x) <= 60 && z >= -17 && z <= -7;
    // the ground is wherever the map says, and its class sets the reflectivity
    let h = terrain.heightAt(n, e);
    let refl = mapInfo ? terrain.reflAt(n, e) : onRunway ? 0.12 : 0.45;
    if (snowCover() > 0) refl = 0.7;
    for (const o of world.obstacles) {
      if (o.k === 'cyl' && o.r >= 0.3 && o.y1 > h && (x - o.x) ** 2 + (z - o.z) ** 2 < o.r * o.r) { h = o.y1; refl = o.r > 2.5 ? 0.5 : 0.35; }
      else if (o.k === 'box' && o.y1 > h && x >= o.x0 && x <= o.x1 && z >= o.z0 && z <= o.z1) { h = o.y1; refl = 0.25; }
    }
    if (wet && refl < 0.6) refl *= 0.6; // a film of water mirrors the beam away
    return { h, refl };
  }
  // radio obstructions between your antenna (1.5 m up where you stand) and the aircraft: trees and buildings
  /* Loss from a single terrain edge between you and the aircraft, by ITU-R
     P.526's knife-edge approximation. The Fresnel parameter is

       v = -c * sqrt(2 (d1 + d2) / (lambda d1 d2))

     with c the clearance above the terrain at its closest, d1 and d2 the
     distances from each end to that point, and lambda = 300 / f(MHz) metres.
     Loss is then J(v) = 6.9 + 20 log10(sqrt((v - 0.1)^2 + 1) + v - 0.1) dB for
     v > -0.78, and nothing below that. At v = 0 — the beam exactly grazing the
     ridge — that is 6.0 dB, which is the textbook result, and it rises steeply
     once the ridge is actually in the way. This is why a quad down in a canyon
     loses the link while one 50 m higher does not, and it comes out of the
     heightfield for free. */
  function terrainDiffraction(fMHz) {
    if (!mapInfo) return 0;
    const pn = mapInfo.pilot.n, pe = mapInfo.pilot.e;
    const aUp = terrain.heightAt(pn, pe) + 1.5;
    terrain.ray(pn, pe, aUp, st.p[0], st.p[1], -st.p[2], rayOut);
    const total = Math.max(1, rayOut.dist);
    const d1 = Math.max(1, total * rayOut.minGapT), d2 = Math.max(1, total - d1);
    const lambda = 300 / Math.max(1, fMHz);
    const c = rayOut.hit ? Math.min(rayOut.minGap, -0.5) : rayOut.minGap;
    const v = -c * Math.sqrt((2 * (d1 + d2)) / (lambda * d1 * d2));
    if (v <= -0.78) return 0;
    const q = v - 0.1;
    return Math.max(0, 6.9 + 20 * Math.log10(Math.sqrt(q * q + 1) + q));
  }

  function obstruction() {
    const pn = mapInfo ? mapInfo.pilot.n : 0, pe = mapInfo ? mapInfo.pilot.e : 0;
    const a = [pe, terrain.heightAt(pn, pe) + 1.5, -pn], b = [st.p[1], -st.p[2], -st.p[0]], d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    let trees = 0, bldg = 0;
    for (const o of world.obstacles) {
      if (o.k === 'cyl' && o.r >= 0.5) {
        const L2 = d[0] * d[0] + d[2] * d[2] || 1, t = clamp(((o.x - a[0]) * d[0] + (o.z - a[2]) * d[2]) / L2, 0, 1);
        const px = a[0] + d[0] * t - o.x, pz = a[2] + d[2] * t - o.z, y = a[1] + d[1] * t;
        if (px * px + pz * pz < o.r * o.r && y >= o.y0 && y <= o.y1 && t > 0.02 && t < 0.98) { if (o.r > 2.4) bldg++; else trees++; }
      } else if (o.k === 'box' && o.y1 > 2.5) { // slab test along the segment
        let t0 = 0, t1 = 1;
        for (const [ai, di, lo, hi] of [[a[0], d[0], o.x0, o.x1], [a[1], d[1], o.y0, o.y1], [a[2], d[2], o.z0, o.z1]]) {
          if (Math.abs(di) < 1e-9) { if (ai < lo || ai > hi) { t0 = 2; break; } continue; }
          let u = (lo - ai) / di, v = (hi - ai) / di; if (u > v) [u, v] = [v, u];
          t0 = Math.max(t0, u); t1 = Math.min(t1, v);
        }
        if (t0 < t1 && t0 < 0.98) bldg++;
      }
    }
    const loss = (f) => Math.min(80, trees * (f < 1000 ? 3 : f < 3000 ? 6 : 10) + bldg * (f < 1000 ? 10 : f < 3000 ? 18 : 25) + terrainDiffraction(f));
    const rcF = NAV.RCLINKS[S.rcLink].f;
    return { rc: loss(rcF), vid: loss(NAV.VTXS[S.vtx].f), trees, bldg, terr: terrainDiffraction(rcF) };
  }
  // noise floor rise: the interference slider (up to 30 dB) plus the power line's corona hiss nearby
  // (the power line is the built-in field's — a terrain map's n=330 is just ground)
  const noiseRise = () => 0.3 * S.rfNoise + (!mapInfo && Math.abs(st.p[0] - 330) < 30 ? 6 : 0);
  // your antenna, NED: 1.5 m over the ground at the CURRENT stand point. This is
  // what link() measures range from — leaving it at the origin was the bug where
  // the radio faded as if you never moved from the centre of the map.
  const antennaNED = () => (mapInfo ? [mapInfo.pilot.n, mapInfo.pilot.e, -(mapInfo.pilot.up + 1.5)] : [0, 0, -1.5]);
  let stallVsCache = { k: '', Vs: 10 };
  function apCfg() {
    if (!ROTARY(AC)) {
      const k = `${AC.id}|${env.rho.toFixed(3)}`;
      if (stallVsCache.k !== k) stallVsCache = { k, Vs: FL.stallSpeed(AC, env.rho).Vs };
      const Vs = stallVsCache.Vs, Vc = clamp(1.9 * Vs, 12, 22);
      return { kind: 'plane', home: homeNE(), rtlAlt: S.rtlAlt.plane, Vcruise: Vc, Vmin: 1.35 * Vs, Vmax: Math.min(28, 3 * Vs), loiterR: Math.max(30, (Vc * Vc) / (9.81 * Math.tan(30 * D2R))), aTrim: 2 * D2R, thrTrim: AC.kind === 'wing' ? 0.45 : 0.5 };
    }
    const heli = ROTOR(AC);
    return { kind: AC.kind, home: homeNE(), rtlAlt: S.rtlAlt.rotary, hover: COLL(AC) ? AC.hoverThrCurve[S.curve] : AC.hoverThr, curveK: S.curve === '3d' ? 0.18 : 0.3,
      base0: heli ? 0 : AC.motor.idle + AC.hoverThr * (1 - AC.motor.idle), idle: heli ? 0 : AC.motor.idle };
  }
  let lastSrc = 'baro';
  function navTick(dt) {
    const P = FL.PRECIP[S.precip];
    NAV.sensors(nav, st, { lidar: S.lidar, surface: surfaceAt, beta: (env.wx && env.wx.visM < 25000 ? 3.912 / env.wx.visM : 0), precipR: P.R, snowing: !P.liquid && atmo.Tc <= 2, V: st.tele.V }, dt);
    if (nav.est.src !== lastSrc) { if (apMode()) flash(nav.est.src === 'lidar' ? 'RANGEFINDER' : 'BARO ALT'); lastSrc = nav.est.src; }
    // the obstruction ray trace is only ever read by the link budget, so it goes away with it
    if (S.linkLoss) { obsT -= dt; if (obsT <= 0) { obsT = 0.1; obs = obstruction(); } }
    NAV.link(nav, st, { rc: S.rcLink, vtx: S.vtx, obsRc: obs.rc, obsVid: obs.vid, noise: noiseRise(), pilot: antennaNED(), perfect: !S.linkLoss }, dt);
    if (nav.link.fresh) heldInp = { thr: inp.thr, a: inp.a, e: inp.e, r: inp.r };
    // RC failsafe: a second without packets → RTL; when the link returns, you take over with a mode switch
    if (nav.link.rcFs && !fsActive) { fsActive = true; if (armed && !st.held && !st.wow) { NAV.enter(nav, 'rtl', st); } flash('RC FAILSAFE'); refreshBar(); }
    else if (!nav.link.rcFs && fsActive) { fsActive = false; flash('RC LINK BACK'); refreshBar(); }
  }

  // rates & expo: the active controller profile's when flying with a controller, else keyboard/touch
  function rateSource(forEdit) {
    const P = prof();
    if (src === 'radio' && P !== EMPTY) {
      if (forEdit) { P.rates = P.rates || Object.assign({}, S.rates); P.expo = P.expo || Object.assign({}, S.expo); }
      return { rates: P.rates || S.rates, expo: P.expo || S.expo, label: `${P.name} profile`, save: saveIN };
    }
    return { rates: S.rates, expo: S.expo, label: 'keyboard and touch', save: saveS };
  }
  function controls() {
    const inp = heldInp; // the receiver's view of your sticks: frozen while packets are being lost
    if (ROTARY(AC)) {
      const fail = tutCut(), cut = cutOn || cutHeld || fail, heli = ROTOR(AC);
      /* heli: the throttle stick is collective, live even with the motor held; hold stops the motor only.
         The rotor steppers read `hold` themselves and stay armed through the pilot's hold — a gyrodyne
         on hold transitions and then flies on its propellers, not a dead stick (test/rotorcraft_test.js
         pins this). A lesson's cut is not the pilot's switch: it is an engine failure, so it disarms
         and everything the pack feeds goes quiet together — on the gyrodyne too, where the pilot's own
         switch would instead start a powered transition. Quads and tail-sitters have no hold of their
         own, so for them any cut disarms the motors. */
      return { thr: armed || heli ? inp.thr : 0, a: inp.a, e: inp.e, r: inp.r, armed: armed && (heli ? !fail : !cut), hold: cut, curve: S.curve,
        fwd: fwdCmd, mode: { manual: 'acro', horizon: 'horizon', trainer: 'trainer', stab: 'angle' }[S.mode] || 'acro', lim: limNow() };
    }
    const ex = (x, e) => { const k = e / 100; return x * (k * x * x + 1 - k); };
    const T = AC.trim, ut = userTrim(), RE = rateSource(false);
    return {
      thr: armed && !cutOn && !cutHeld ? inp.thr : 0,
      a: FL.sat((ex(inp.a, RE.expo.a) * RE.rates.a) / 100 + T.a + ut.a),
      e: FL.sat((ex(inp.e, RE.expo.e) * RE.rates.e) / 100 + T.e + ut.e),
      r: FL.sat((ex(inp.r, RE.expo.r) * RE.rates.r) / 100 + ut.r),
      sa: inp.a, se: inp.e,
      f: hasFlaps() ? flapSet : 0, gear: gearDown,
    };
  }
  // the aircraft is a sphere of radius AC.colR (about half its size) for obstacle checks
  function hitObstacle(p, R0) {
    for (const o of world.obstacles) {
      const qx = p[0] - o.cx, qz = p[2] - o.cz, lim = o.br + R0;
      if (qx * qx + qz * qz > lim * lim) continue;
      if (o.k === 'cyl') {
        if (p[1] < o.y0 - R0 || p[1] > o.y1 + R0) continue;
        const dx = p[0] - o.x, dz = p[2] - o.z;
        if (dx * dx + dz * dz < (o.r + R0) * (o.r + R0)) return o;
      } else if (o.k === 'box') {
        const cx = clamp(p[0], o.x0, o.x1), cy = clamp(p[1], o.y0, o.y1), cz = clamp(p[2], o.z0, o.z1);
        if ((p[0] - cx) ** 2 + (p[1] - cy) ** 2 + (p[2] - cz) ** 2 < R0 * R0) return o;
      } else {
        const a = o.a, d = [o.b[0] - a[0], o.b[1] - a[1], o.b[2] - a[2]];
        const t = clamp(((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]), 0, 1);
        const ex = p[0] - a[0] - d[0] * t, ey = p[1] - a[1] - d[1] * t, ez = p[2] - a[2] - d[2] * t;
        if (ex * ex + ey * ey + ez * ez < (o.r + R0) * (o.r + R0)) return o;
      }
    }
    return null;
  }
  // swept check along the path flown since the last frame, so thin poles and wires can't be skipped
  let obsPrev = null;
  function checkObstacles() {
    const p = [st.p[1], -st.p[2], -st.p[0]], prev = obsPrev;
    obsPrev = p;
    if (!S.crashes || st.crashed || st.held || !prev) return;
    const R0 = AC.colR || 0.3, d = Math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]);
    if (d > 50) return; // teleported (reset)
    const n = Math.max(1, Math.ceil(d / (R0 * 0.5)));
    for (let i = 1; i <= n; i++) {
      const t = i / n, q = [lerp(prev[0], p[0], t), lerp(prev[1], p[1], t), lerp(prev[2], p[2], t)];
      const o = hitObstacle(q, R0);
      if (o) { st.crashed = true; st.crashMsg = o.k === 'seg' && o.r < 0.06 ? 'Hit the power lines' : 'Hit an obstacle'; return; }
    }
  }

  /* ---------- gate course: fly the gates in order; lap time from gate 1 to gate 1 ---------- */
  const course = { next: 0, lapStart: null, clock: 0, prev: null };
  const fmtLap = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
  const fmtSplit = (d) => `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(2)}`;
  const lapElapsed = () => (course.lapStart === null ? 0 : course.clock - course.lapStart);
  function courseReset() { course.next = 0; course.lapStart = null; course.prev = null; lapAbort(); }
  function courseAbort() { course.lapStart = null; lapAbort(); }
  function courseTick(dt) {
    course.clock += dt;
    if (ghost.split.t > 0) ghost.split.t -= dt;
    const p = [st.p[1], -st.p[2], -st.p[0]], prev = course.prev;
    course.prev = p;
    if (!S.course || tutOn() || !world.gates.length) return;
    if (st.crashed || st.held) { if (course.lapStart !== null) courseAbort(); return; }
    if (!prev) return;
    const gt = world.gates[course.next], c = Math.cos(gt.psi), s = Math.sin(gt.psi);
    const loc = (q) => { const dx = q[0] - gt.x, dz = q[2] - gt.z; return [c * dx - s * dz, q[1], s * dx + c * dz]; };
    const a = loc(prev), b = loc(p);
    if ((a[2] < 0) === (b[2] < 0)) return;
    const t = a[2] / (a[2] - b[2]), x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
    if (Math.abs(x) > gt.W / 2 || y < gt.b || y > gt.b + gt.H) return;
    if (course.next === 0) {
      if (course.lapStart !== null) lapDone(course.clock - course.lapStart);
      else flash('LAP STARTED');
      course.lapStart = course.clock;
      lapBegin();
    } else {
      if (rec) rec.split(course.next, course.clock);
      ghostSplit(course.next, lapElapsed());
    }
    course.next = (course.next + 1) % world.gates.length;
  }
  function courseText() {
    if (!S.course || course.lapStart === null) return '';
    const best = S.best[AC.id];
    return `GATE ${course.next + 1}/${world.gates.length}  ${fmtLap(lapElapsed())}${best ? '  BEST ' + fmtLap(best) : ''}${ghost.play ? '  GHOST ' + fmtLap(ghost.play.lap.time) : ''}`;
  }

  /* ---------------------------------------------------------------- training
     Courses and lessons live in src/tutorial.js, which knows nothing about the
     renderer or the DOM: it takes a snapshot of where the aircraft is and
     hands back events, a line of instruction and a score. This is the glue —
     the snapshot, the markers, the panel and the HUD.

     Lesson geometry is in metres from where the pilot stands and metres above
     the ground under him, so the same lesson works on the home field and on a
     terrain map. On a map with real relief a lesson written for flat ground
     will hang its markers at the pilot's datum rather than follow the hill;
     that is the honest reading of "50 m up" and it is what the altitude tape
     shows, but it is worth knowing before you write a lesson for a mountain. */
  const TKEY = 'flightline.tutorials.v1';
  const tutFiles = (() => { const v = load(TKEY); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; })();
  const COURSES = {};
  const installCourse = (course, builtin) => { COURSES[course.id] = Object.assign({}, course, { builtin: !!builtin }); };
  for (const c of TUT.BUILTIN) installCourse(c, true);
  for (const id of Object.keys(tutFiles)) {
    const r = TUT.read(tutFiles[id]);
    if (r.ok && !COURSES[r.course.id]) installCourse(r.course);
    else importNotes.push(`${id}: ${r.ok ? 'a course with that id is already loaded' : r.errors.join('; ')}`);
  }
  const tut = { run: null, course: null, lesson: null, marks: [], result: null, msg: null, flash: { text: '', t: 0 } };
  const tutOn = () => !!tut.run;
  const bestKey = (c, l) => `${c}/${l}`;
  const bestOf = (c, l) => S.tut.best[bestKey(c, l)] || null;
  const KIND_NEEDS = { quad: 'a quad', heli: 'a helicopter', gyro: 'an autogyro', wing: 'a flying wing', conventional: 'a plane', vtol: 'a tail-sitter' };
  const coursesFor = (kind) => Object.values(COURSES).filter((c) => c.kinds.includes(kind));

  // where the pilot stands and what the ground is under him: the datum every
  // lesson is written against
  function tutOrigin() {
    const n = mapInfo ? mapInfo.pilot.n : 0, e = mapInfo ? mapInfo.pilot.e : 0;
    return { n, e, up: terrain.heightAt(n, e) };
  }
  function tutSnap() {
    const o = tutOrigin(), eu = FL.eulerFromMat(FL.quatToMat(st.q));
    return {
      n: st.p[0] - o.n, e: st.p[1] - o.e, up: -st.p[2] - o.up,
      vn: st.v[0], ve: st.v[1], vup: -st.v[2],
      gs: Math.hypot(st.v[0], st.v[1]), V: st.tele.V,
      yaw: eu.yaw, pitch: eu.pitch, roll: eu.roll,
      thr: inp.thr, armed, wow: st.wow, held: st.held, crashed: st.crashed,
    };
  }

  /* ---- the markers, as meshes ----
     One mesh per marker so the live one can be lit up and the ones already
     behind you can fade, without rebuilding anything. */
  const TUT_COL = { done: [0.35, 0.8, 0.55], live: [1.0, 0.78, 0.2], next: [0.62, 0.7, 0.76] };
  function ringGeo(g, r, tube, n, col, plane) {
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2;
      const P = (a, dz) => (plane === 'xz' ? [r * Math.cos(a), dz, r * Math.sin(a)]
        : plane === 'xy' ? [r * Math.cos(a), r * Math.sin(a), dz]
        : [dz, r * Math.sin(a), r * Math.cos(a)]);
      g.quad(P(a0, -tube), P(a1, -tube), P(a1, tube), P(a0, tube), col);
    }
  }
  function tutMarkerMesh(m) {
    const g = new Geo(), col = [1, 1, 1];
    if (m.k === 'gate') {
      const W = m.w, H = m.h;
      g.with(M4.rotY(m.yaw * D2R), () => {
        for (const sx of [-1, 1]) g.box(sx * W / 2 - 0.09, -H / 2, -0.09, sx * W / 2 + 0.09, H / 2, 0.09, col);
        g.box(-W / 2 - 0.09, H / 2 - 0.09, -0.09, W / 2 + 0.09, H / 2 + 0.09, 0.09, col);
        g.box(-W / 2 - 0.09, -H / 2 - 0.09, -0.09, W / 2 + 0.09, -H / 2 + 0.09, 0.09, col);
      });
    } else if (m.k === 'pad') {
      ringGeo(g, m.r, 0.06, 28, col, 'xz');
      ringGeo(g, m.r * 0.45, 0.05, 20, col, 'xz');
      for (const a of [0, Math.PI / 2]) g.with(M4.rotY(a), () => g.box(-m.r * 0.45, -0.05, -0.05, m.r * 0.45, 0.05, 0.05, col));
    } else if (m.k === 'fence') {
      // a thin ring on the ground: the edge of the lesson's world
      for (let i = 0; i < 72; i += 2) {
        const a0 = (i / 72) * Math.PI * 2, a1 = ((i + 1) / 72) * Math.PI * 2;
        g.quad([m.r * Math.cos(a0), 0, m.r * Math.sin(a0)], [m.r * Math.cos(a1), 0, m.r * Math.sin(a1)],
          [(m.r + 0.8) * Math.cos(a1), 0, (m.r + 0.8) * Math.sin(a1)], [(m.r + 0.8) * Math.cos(a0), 0, (m.r + 0.8) * Math.sin(a0)], col);
      }
    } else { // a zone: a cage you can read the size of from any angle
      const tube = clamp(m.r * 0.016, 0.03, 0.15);
      if (m.hold) { // a hold: two rings a band apart, with uprights between them
        ringGeo(g, m.r, tube, 24, col, 'xz');
        for (const dy of [-m.band, m.band]) g.with(M4.trans(0, dy, 0), () => ringGeo(g, m.r, tube, 24, col, 'xz'));
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2, x = m.r * Math.cos(a), z = m.r * Math.sin(a);
          g.box(x - tube, -m.band, z - tube, x + tube, m.band, z + tube, col);
        }
      } else { // a marker you fly through: three rings at right angles
        ringGeo(g, m.r, tube, 20, col, 'xz');
        ringGeo(g, m.r, tube, 20, col, 'xy');
        ringGeo(g, m.r, tube, 20, col, 'yz');
      }
    }
    return GLR.mesh(R, g);
  }
  function tutFreeMarks() { for (const mk of tut.marks) GLR.freeMesh(R, mk.mesh); tut.marks = []; }
  function tutBuildMarks(lesson) {
    tutFreeMarks();
    const o = tutOrigin();
    for (const m of TUT.markers(lesson)) {
      // render space: x east, y up, z south
      const at = M4.trans(o.e + m.e, o.up + m.up, -(o.n + m.n));
      tut.marks.push({ i: m.i, k: m.k, mesh: tutMarkerMesh(m), mat: at, top: o.up + m.up + (m.k === 'zone' ? (m.band || 0) : m.k === 'gate' ? m.h / 2 : 0) });
    }
  }

  function tutStart(courseId, lessonId) {
    const course = COURSES[courseId];
    const lesson = course && course.lessons.find((l) => l.id === lessonId);
    if (!lesson) return;
    if (!course.kinds.includes(AC.kind)) { toast(`${course.name} needs ${KIND_NEEDS[course.kinds[0]] || 'another aircraft'}`); return; }
    tut.course = course; tut.lesson = lesson; tut.result = null;
    tut.run = TUT.start(lesson);
    S.tut.course = courseId; S.tut.lesson = lessonId; saveS();
    // put the aircraft where the lesson expects it, if it can start that way
    if (lesson.start !== 'any' && AC.starts.includes(lesson.start)) S.start[AC.id] = lesson.start;
    doReset();
    tutBuildMarks(lesson);
    closeSheet();
    show($('#tut'));
    refreshTut();
    tutFlash(lesson.name.toUpperCase());
  }
  function tutStop() {
    tut.run = null; tut.lesson = null; tut.result = null;
    tutFreeMarks();
    hide($('#tut'));
    syncSheet();
  }
  const tutFlash = (text) => { tut.flash = { text, t: 2.4 }; };

  function tutTick(dt) {
    if (!tut.run) return;
    if (tut.flash.t > 0) tut.flash.t -= dt;
    if (tut.run.done || tut.run.failed) return;
    const before = tut.run.step;
    for (const [kind, arg] of TUT.tick(tut.run, tutSnap(), dt)) {
      if (kind === 'step') tutFlash(tutCut() ? 'ENGINE OUT' : 'NEXT');
      else if (kind === 'crash') tutFlash(`CRASH ${arg} · −${TUT.CRASH_COST}`);
      else if (kind === 'lost') tutFlash('LOST IT — START THE HOLD AGAIN');
      else if (kind === 'out') tutFlash(`OUTSIDE THE ${Math.round(arg)} m BOX`);
      else if (kind === 'over') tutFlash(`ABOVE ${Math.round(arg)} m`);
      else if (kind === 'miss') tutFlash('MISSED THE GATE');
      else if (kind === 'done') tutDone();
    }
    if (tut.run && tut.run.step !== before) refreshTut();
  }
  function tutDone() {
    tut.flash.t = 0;
    const sc = TUT.score(tut.run);
    tut.result = sc;
    const key = bestKey(tut.course.id, tut.lesson.id), prev = S.tut.best[key];
    if (!prev || sc.total > prev.total) {
      S.tut.best[key] = { total: sc.total, medal: sc.medal, t: Math.round(tut.run.t * 10) / 10 };
      tut.result.record = !!prev;
      tut.result.first = !prev;
    }
    saveS();
    refreshTut();
    syncSheet();
  }
  const tutNextLesson = () => {
    if (!tut.course || !tut.lesson) return null;
    const i = tut.course.lessons.indexOf(tut.lesson);
    return i >= 0 && i + 1 < tut.course.lessons.length ? tut.course.lessons[i + 1] : null;
  };

  /* The panel over the view: what you are being asked to do, the steps you
     have done, the clock, and the score when it is over. */
  function refreshTut() {
    const box = $('#tut');
    if (!tut.run || !tut.lesson) { hide(box); return; }
    show(box);
    const L = tut.lesson, run = tut.run, sc = tut.result;
    const best = bestOf(tut.course.id, L.id);
    $('#tutName').textContent = L.name;
    $('#tutMeta').textContent = sc ? '' : `${run.t.toFixed(0)}s / ${L.par}s par${best ? ` · best ${best.total}` : ''}`;
    const body = $('#tutBody');
    if (sc) {
      const lines = [
        ['Finished', `${sc.finish} / ${TUT.FINISH}`],
        ['Inside par', `${sc.time} / ${TUT.TIME}`],
        ['Precision', `${sc.precision} / ${TUT.PRECISION}`],
      ];
      if (sc.penalty) lines.push(['Crashes and fences', `−${sc.penalty}`]);
      body.innerHTML = `<div class="tut-score"><b>${sc.total}</b><span>${sc.medal ? sc.medal.toUpperCase() : 'no medal yet'}</span></div>`
        + `<div class="tut-kv">${lines.map(([k, v]) => `<span>${k}</span><span>${v}</span>`).join('')}</div>`
        + `<div class="help">${sc.first ? 'First time round. ' : sc.record ? 'A new best. ' : `Your best is still ${best ? best.total : sc.total}. `}`
        + `You flew it in ${run.t.toFixed(0)} s and held ${Math.round((1 - sc.err) * 100)}% of the way from the edge of each marker to its middle. Precision and the clock are where the points are left.</div>`;
      $('#tutActs').innerHTML = `<button type="button" class="btn small primary" id="tutRetry">Fly it again</button>`
        + (tutNextLesson() ? `<button type="button" class="btn small" id="tutNext">Next lesson</button>` : '')
        + `<button type="button" class="btn small" id="tutQuit">Done</button>`;
    } else {
      const now = TUT.sayNow(run);
      const steps = L.tasks.map((t, i) => {
        const cls = i < run.step ? 'done' : i === run.step ? 'live' : '';
        const label = t.say || (t.kind === 'gate' ? 'Through the gate' : t.kind === 'land' ? 'Land' : 'Fly to the marker');
        return `<div class="tut-step ${cls}"><i></i><span>${esc(label)}</span></div>`;
      }).join('');
      body.innerHTML = `<div class="tut-now">${esc(now.say)}${now.note ? ` <em>${esc(now.note)}</em>` : ''}</div>`
        + (now.tip ? `<div class="help">${esc(now.tip)}</div>` : '')
        + `<div class="tut-steps">${steps}</div>`;
      $('#tutActs').innerHTML = `<button type="button" class="btn small" id="tutRetry">Restart</button><button type="button" class="btn small" id="tutQuit">Quit</button>`;
    }
    const retry = $('#tutRetry'); if (retry) retry.addEventListener('click', () => tutStart(tut.course.id, tut.lesson.id));
    const nx = $('#tutNext'); if (nx) nx.addEventListener('click', () => { const l = tutNextLesson(); if (l) tutStart(tut.course.id, l.id); });
    const q = $('#tutQuit'); if (q) q.addEventListener('click', tutStop);
  }
  // one line of the OSD, in every view, because the instruction is the point
  function tutText() {
    if (!tut.run) return null;
    if (tut.result) return { head: `${tut.result.total} / 1000${tut.result.medal ? ' · ' + tut.result.medal.toUpperCase() : ''}`, say: tut.lesson.name, note: '' };
    const now = TUT.sayNow(tut.run);
    return {
      head: `STEP ${Math.min(tut.run.step + 1, tut.lesson.tasks.length)}/${tut.lesson.tasks.length}  ${fmtLap(tut.run.t)}`,
      say: now.say.toUpperCase(), note: now.note,
    };
  }

  /* ---------- Settings → Training ---------- */
  function tutImportFile(text, from) {
    const r = TUT.read(text);
    if (!r.ok) { tut.msg = { from, errors: r.errors, warnings: r.warnings }; return syncSheet(); }
    if (COURSES[r.course.id] && COURSES[r.course.id].builtin) { tut.msg = { from, errors: [`"${r.course.id}" is the id of a course that ships with the sim — change the id in the file`], warnings: [] }; return syncSheet(); }
    tutFiles[r.course.id] = text;
    store(TKEY, tutFiles);
    installCourse(r.course);
    tut.msg = { from, ok: true, id: r.course.id, name: r.course.name, warnings: r.warnings, errors: [] };
    syncSheet();
  }
  function tutRemove(id) {
    if (!COURSES[id] || COURSES[id].builtin) return;
    if (tut.course && tut.course.id === id) tutStop();
    delete COURSES[id]; delete tutFiles[id];
    store(TKEY, tutFiles);
    syncSheet();
  }
  function renderTraining(box) {
    const mine = Object.values(COURSES).filter((c) => !c.builtin);
    const usable = coursesFor(AC.kind);
    let h = `<div class="help">A course is a ladder of lessons; a lesson is a list of things to fly, in order, scored out of 1,000 — 500 for finishing, 200 for doing it inside par and 300 for how near the middle of every marker you flew. Crashes cost ${TUT.CRASH_COST}. Fly one again and beat it.</div>`;
    if (!usable.length) h += `<div class="help" style="color:var(--warn);margin-top:8px">Nothing here is written for ${KIND_NEEDS[AC.kind] || 'this aircraft'} yet. Switch aircraft, or write a course — the prompt below does it for you.</div>`;
    for (const c of Object.values(COURSES)) {
      const can = c.kinds.includes(AC.kind);
      h += `<div class="bgrp">${esc(c.name)}${c.builtin ? '' : ' · yours'}</div><div class="help">${esc(c.blurb)}</div>`;
      if (!can) { h += `<div class="help" style="color:var(--muted)">Needs ${KIND_NEEDS[c.kinds[0]] || 'another aircraft'}. ${esc(ACS[S.aircraft].name)} is ${KIND_NEEDS[AC.kind] || 'something else'}.</div>`; }
      h += `<div class="laps" style="margin-top:6px">${c.lessons.map((l) => {
        const b = bestOf(c.id, l.id);
        const medal = b && b.medal ? `<b class="medal ${b.medal}">${b.medal[0].toUpperCase()}</b>` : '<b>·</b>';
        return `<div class="lap${tut.lesson === l ? ' on' : ''}">${medal}<span>${esc(l.name)}<br><span class="help">${b ? `best ${b.total} / 1000 in ${b.t} s` : `par ${l.par} s · ${l.tasks.length} steps`}</span></span>`
          + `<div class="acts"><button class="btn small${b ? '' : ' primary'}" data-fly="${esc(c.id)}|${esc(l.id)}"${can ? '' : ' disabled'}>${b ? 'Beat it' : 'Fly'}</button></div></div>`;
      }).join('')}</div>`;
      if (!c.builtin) h += `<div class="setrow" style="margin-top:6px"><button class="btn small" data-del="${esc(c.id)}">Remove this course</button></div>`;
    }
    h += `<div class="bgrp">Write your own</div>
      <div class="help">Copy the prompt, paste it into a chat with Claude, tell it what you want to learn, and drop the JSON it gives you back in here. The same reader that checks an aircraft file checks this one: every number clamped, every change listed, nothing executed.</div>
      <div class="setrow" style="margin-top:8px"><button class="btn small" id="tutPrompt">Copy the prompt</button>
      <label class="btn small" for="tutFile">Load a tutorial file…<input type="file" id="tutFile" accept=".json,application/json" hidden></label></div>
      ${msgHtml(tut.msg)}`;
    box.innerHTML = h;
    box.querySelectorAll('[data-fly]').forEach((b0) => b0.addEventListener('click', () => {
      const [cid, lid] = b0.dataset.fly.split('|');
      tutStart(cid, lid);
    }));
    box.querySelectorAll('[data-del]').forEach((b0) => b0.addEventListener('click', () => {
      const id = b0.dataset.del;
      if (!b0.dataset.sure) { b0.dataset.sure = '1'; b0.textContent = 'Sure? It is only in this browser'; return; }
      tutRemove(id);
    }));
    box.querySelector('#tutPrompt').addEventListener('click', () => copyPrompt(PROMPTS.tutorial, 'tutorial'));
    const fi = box.querySelector('#tutFile');
    fi.addEventListener('change', () => {
      const f = fi.files && fi.files[0];
      fi.value = '';
      if (!f) return;
      tut.msg = { from: f.name, loading: true }; syncSheet();
      const rd = new FileReader();
      rd.onload = () => tutImportFile(String(rd.result), f.name);
      rd.onerror = () => { tut.msg = { from: f.name, errors: ['the browser could not read the file'], warnings: [] }; syncSheet(); };
      rd.readAsText(f);
    });
  }

  /* ---------------------------------------------------------------- ghost laps
     Every lap on the course is recorded at 20 Hz (src/ghost.js) and the quickest
     one for each aircraft is kept in browser storage. The ghost flies that lap
     back beside you, with the split at every gate. */
  const LAPS = GH.laps((() => { try { return window.localStorage; } catch (e) { return null; } })());
  const ghost = { play: null, ac: null, label: '', ang: 0, split: { t: 0, text: '', ahead: false } };
  const GHOST_MIX = [0.35, 0.78, 1.0, 0.62], GHOST_ALPHA = 0.42;
  let rec = null;
  const slugName = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 16);
  // a stand-in state for drawing someone else's aircraft: enough for the meshes and the props
  function avatarState(acId, p, q, thr) {
    const ac = ACS[acId] || AC;
    /* A tail-sitter's transition state is not on the wire, and the camera mount
       rides it. The nose gives it away: world z of the nose axis is -1 standing on
       its tail and 0 flying level, which is the same 0…1 the sim's own s.fwd is. */
    const fwd = VTOL(ac) ? clamp(1 + FL.quatToMat(q)[6], 0, 1) : 0;
    return { p, q, thr, n: thr, mot: [thr, thr, thr, thr], om: ac.rotor ? ac.rotor.om0 * (thr > 0.02 ? 1 : 0) : 0,
      coll: 0, tilt: [0, 0], sa: 0, se: 0, sr: 0, v: [0, 0, 0], fwd };
  }
  // everyone drawn besides you this frame: the ghost, and later the other pilots in the room
  const avatars = [];
  function lapBegin() {
    rec = GH.recorder({ aircraft: AC.id, course: world.courseId, pilot: S.pilot, rate: GH.RATE });
    rec.begin(course.clock, { p: st.p, q: st.q, thr: inp.thr });
    ghost.split.t = 0;
  }
  function lapAbort() { if (rec) rec.abort(); rec = null; }
  function lapDone(lapTime) {
    const best = S.best[AC.id], better = !best || lapTime < best;
    if (better) { S.best[AC.id] = lapTime; saveS(); }
    const lap = rec ? rec.end(course.clock) : null;
    rec = null;
    if (lap) {
      const stored = LAPS.get(world.courseId, AC.id);
      if (!stored || lap.time < stored.time) {
        if (LAPS.put(world.courseId, AC.id, lap)) { if (S.ghost === 'best') ghostLoad(); syncSheet(); }
        else if (LAPS.available) toast('Could not keep that lap: browser storage is full.');
      }
    }
    const gs = ghost.play ? fmtSplit(lapTime - ghost.play.lap.time) : '';
    if (gs) ghost.split = { t: 3, text: gs, ahead: lapTime < ghost.play.lap.time };
    flash(`LAP ${fmtLap(lapTime)}${better ? ' · NEW BEST' : ''}${gs ? ' · ' + gs : ''}`);
    raceLap(lapTime);
  }
  // which lap the ghost flies: your best with this aircraft, or the one picked in Settings → Racing
  function ghostLoad() {
    ghost.play = null; ghost.ac = null; ghost.label = '';
    if (!world || S.ghost === 'off' || !S.course) return;
    let lap = null;
    if (S.ghost === 'pick' && S.ghostPick) lap = LAPS.get(S.ghostPick.course, S.ghostPick.slot);
    if (!lap) lap = LAPS.get(world.courseId, AC.id);
    if (!lap || lap.course !== world.courseId || lap.samples.length < 2) return;
    ghost.play = GH.player(lap);
    ghost.ac = MODELS[lap.aircraft] ? lap.aircraft : AC.id;
    ghost.label = `${lap.pilot ? lap.pilot.toUpperCase() : 'GHOST'} ${fmtLap(lap.time)}`;
  }
  function ghostSplit(gate, elapsed) {
    if (!ghost.play) return;
    const gs = ghost.play.split(gate);
    if (gs === null) return;
    ghost.split = { t: 2.5, text: fmtSplit(elapsed - gs), ahead: elapsed < gs };
  }
  // the ghost's place on the course right now, for this frame's avatar list
  function ghostTick(dt) {
    if (!ghost.play || course.lapStart === null || st.crashed) return;
    const g = ghost.play.at(lapElapsed());
    if (!g || g.done) return;
    ghost.ang += g.thr * dt * 60;
    avatars.push({ ac: ghost.ac, st: avatarState(ghost.ac, g.p, g.q, g.thr), ang: ghost.ang,
      alpha: GHOST_ALPHA, mix: GHOST_MIX, label: ghost.label, col: '#9fe8ff' });
  }
  // export / import: one JSON file per lap, small enough to e-mail
  function lapExport(lap) {
    try {
      const blob = new Blob([GH.toText(lap)], { type: 'application/json' });
      const url = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = url; a.download = GH.fileName(lap); document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      toast(`Saved ${GH.fileName(lap)}`);
    } catch (e) { toast('This browser would not save the file.'); }
  }
  function lapImport(file) {
    const fr = new FileReader();
    fr.onerror = () => toast('Could not read that file.');
    fr.onload = () => {
      const lap = GH.fromText(String(fr.result));
      if (!lap) { toast('That is not a Flightline lap file.'); return; }
      const slot = `${lap.aircraft}@${slugName(lap.pilot) || 'import'}`;
      if (!LAPS.put(lap.course, slot, lap)) { toast('Could not store that lap: browser storage is full.'); return; }
      S.ghostPick = { course: lap.course, slot }; S.ghost = lap.course === world.courseId ? 'pick' : S.ghost; saveS();
      ghostLoad(); buildSheet();
      toast(`Loaded ${lap.pilot || 'a'} lap: ${fmtLap(lap.time)} on ${lap.course} with the ${ACS[lap.aircraft] ? ACS[lap.aircraft].name : lap.aircraft}${lap.course === world.courseId ? '' : ' (another course)'}`);
    };
    try { fr.readAsText(file); } catch (e) { toast('Could not read that file.'); }
  }

  /* ---------------------------------------------------------------- live racing
     Each sim flies its own aircraft locally and broadcasts its state 20 times a
     second through whichever relay is set (src/net.js). The others are drawn from
     those messages, a tenth of a second in the past so there is always a sample
     either side of them. Gates are timed locally and the lap time is broadcast. */
  const COLS = [
    ['#f5c242', 'Yellow', [1.25, 1.05, 0.5]], ['#ff6157', 'Red', [1.35, 0.6, 0.55]],
    ['#6ad49a', 'Green', [0.6, 1.3, 0.85]], ['#7ccbe6', 'Blue', [0.6, 1.05, 1.35]],
    ['#c08cff', 'Violet', [1.05, 0.7, 1.35]], ['#ffffff', 'White', [1.3, 1.3, 1.3]],
  ];
  const colOf = (i) => COLS[((i | 0) % COLS.length + COLS.length) % COLS.length];
  const race = { r: null, phase: 'off', startAt: 0, target: 3, coll: 'off', laps: 0, watch: null, bumpT: 0, note: '' };
  const myId = (() => { const k = 'flightline.id.v1'; let v = null;
    try { v = localStorage.getItem(k); if (!v) { v = Math.random().toString(36).slice(2, 8); localStorage.setItem(k, v); } } catch (e) { v = Math.random().toString(36).slice(2, 8); }
    return v; })();
  const myName = () => (S.pilot || 'Pilot ' + myId.slice(0, 3)).slice(0, 16);
  const flyers = () => [{ id: myId, spec: S.net.spec }].concat([...race.r.peers.values()].map((p) => ({ id: p.id, spec: p.spec })));
  const raceHost = () => flyers().filter((f) => !f.spec).map((f) => f.id).sort()[0];

  function raceJoin() {
    raceLeave();
    const N = S.net;
    if (N.relay === 'off') return;
    const code = NET.cleanCode(N.room) || NET.roomCode();
    N.room = code; saveS();
    const R = NET.room({ transport: N.relay, room: code, id: myId, name: myName(), aircraft: AC.id, col: N.col, course: world.courseId,
      url: N.relay === 'ws' ? N.ws : N.url, key: N.key, cdn: N.cdn || '', spectate: N.spec,
      rate: N.rate, delay: N.delay });
    R.me.name = myName(); R.me.ac = AC.id; R.me.col = N.col; R.me.spec = N.spec; R.me.course = world.courseId; R.me.best = S.best[AC.id] || null;
    R.on.status = (stt, detail) => {
      race.note = stt === 'open' ? '' : detail || stt;
      if (stt === 'open' && race.phase === 'off') race.phase = 'lobby';
      if (stt === 'closed' || stt === 'error') race.phase = 'off';
      refreshRace(); syncSheet();
    };
    R.on.peer = (p, how) => { flash(`${(p.name || 'A pilot').toUpperCase()} ${how === 'in' ? 'JOINED' : 'LEFT'}`); refreshRace(); };
    R.on.go = (g) => raceCountdown(g);
    R.on.lap = (p, v) => { flash(`${(p.name || 'PILOT').toUpperCase()} ${fmtLap(v)}`); refreshRace(); };
    race.r = R; race.phase = 'lobby'; race.note = 'connecting'; race.target = S.net.laps; race.coll = S.net.coll;
    refreshRace();
    R.connect().catch((e) => {
      race.note = (e && e.message) || 'could not connect';
      toast(`Could not join the room: ${race.note}`);
      try { R.leave(); } catch (e2) { /* never opened */ }
      race.r = null; race.phase = 'off'; refreshRace(); syncSheet();
    });
  }
  function raceLeave() {
    if (race.r) { try { race.r.leave(); } catch (e) { /* going anyway */ } }
    race.r = null; race.phase = 'off'; race.laps = 0; race.watch = null; race.note = '';
    refreshRace();
  }
  function raceReady(v) {
    if (!race.r) return;
    if (v && race.phase === 'done') race.phase = 'lobby';
    race.r.me.ready = v; race.r.hello(); refreshRace();
  }
  // the pilot whose id sorts first starts the countdown, once everyone flying is ready
  function raceStartCheck() {
    if (race.phase !== 'lobby' || S.net.spec || !race.r.me.ready || raceHost() !== myId) return;
    const others = [...race.r.peers.values()].filter((p) => !p.spec);
    if (!others.length || !others.every((p) => p.ready)) return;
    const at = race.r.go(5000, S.net.laps, S.net.coll);
    raceCountdown({ at, laps: S.net.laps, coll: S.net.coll, from: myId });
  }
  function raceCountdown(g) {
    race.startAt = g.at; race.target = g.laps || race.target; race.coll = g.coll || 'off';
    race.phase = 'count'; race.laps = 0;
    refreshRace();
  }
  function raceStart() {
    race.phase = 'race'; race.laps = 0;
    if (!S.course) { S.course = true; saveS(); }
    doReset();
    flash('GO');
    refreshRace();
  }
  // a lap of the course, timed locally and told to the room
  function raceLap(lapTime) {
    if (!race.r || race.phase !== 'race') return;
    race.laps++;
    race.r.me.best = S.best[AC.id] || lapTime;
    race.r.lap(lapTime, race.r.me.best, race.laps);
    if (race.laps >= race.target) { race.phase = 'done'; race.r.me.ready = false; race.r.hello(); flash(`FINISHED · ${race.laps} LAPS`); }
    refreshRace();
  }
  // bumps are worked out on each sim for itself: enough to knock you off line, no more
  function raceBump(dt) {
    race.bumpT = Math.max(0, race.bumpT - dt);
    if (race.coll !== 'bump' || st.crashed || st.held || race.phase === 'off') return;
    const r0 = Math.max(0.4, AC.b / 2); // prop tip to prop tip, with room for the network's own error
    for (const av of avatars) {
      if (!av.remote) continue;
      const d = [av.st.p[0] - st.p[0], av.st.p[1] - st.p[1], av.st.p[2] - st.p[2]];
      const L = Math.hypot(d[0], d[1], d[2]);
      const rad = r0 + Math.max(0.4, ((ACS[av.ac] || AC).b || 0.6) / 2);
      if (L > rad || L < 1e-4) continue;
      const n = [d[0] / L, d[1] / L, d[2] / L];
      const closing = st.v[0] * n[0] + st.v[1] * n[1] + st.v[2] * n[2];
      // take most of the closing speed out and shove them apart, capped so a fast
      // pass is a knock off line rather than a bounce off a wall
      const push = Math.min(8, (closing > 0 ? closing : 0) * 0.9 + 1.5);
      for (let i = 0; i < 3; i++) st.v[i] -= n[i] * push;
      st.w[0] += (Math.random() - 0.5) * 4; st.w[1] += (Math.random() - 0.5) * 2;
      if (!race.bumpT) { flash('BUMP'); race.bumpT = 0.6; }
    }
  }
  function raceTick(dt) {
    const R = race.r;
    if (!R) return;
    R.tick(dt, S.net.spec ? null : { p: st.p, q: st.q, v: st.v, thr: inp.thr, flags: (st.crashed ? 1 : 0) | (st.held ? 2 : 0) });
    if (race.phase === 'count' && NET.nowMs() >= race.startAt) raceStart();
    for (const p of R.peers.values()) {
      if (p.spec || !p.view) continue;
      const acId = MODELS[p.ac] ? p.ac : 'quad';
      p.ang = (p.ang || 0) + p.view.thr * dt * 60;
      const col = colOf(p.col);
      avatars.push({ ac: acId, st: avatarState(acId, p.view.p, p.view.q, p.view.thr), ang: p.ang, remote: true, id: p.id,
        alpha: p.stale ? 0.45 : 1, tint: col[2], label: (p.name || 'PILOT').toUpperCase(), col: col[0],
        self: race.watch === p.id });
    }
    raceBump(dt);
    raceStartCheck();
    if (race.watch && !R.peers.has(race.watch)) race.watch = null;
  }
  // spectating: the view rides whoever you are watching
  function raceWatched() { return race.watch ? avatars.find((a) => a.id === race.watch) : null; }
  function raceWatchNext() {
    const ids = avatars.filter((a) => a.remote).map((a) => a.id);
    if (!ids.length) { race.watch = null; return; }
    const i = ids.indexOf(race.watch);
    race.watch = ids[(i + 1) % ids.length];
    flash(`WATCHING ${(race.r.peers.get(race.watch).name || 'PILOT').toUpperCase()}`);
  }
  // the panel over the view: who is in the room before a race, and the order during one
  function refreshRace() {
    const el = $('#race');
    if (!el) return;
    if (!race.r) { hide(el); return; }
    show(el);
    const R = race.r, racing = race.phase === 'race' || race.phase === 'done';
    const rows = [{ id: myId, name: myName(), col: S.net.col, spec: S.net.spec, ready: R.me.ready, me: true,
      course: world.courseId, laps: race.laps, best: S.best[AC.id] || null, rtt: null }]
      .concat([...R.peers.values()].map((p) => ({ id: p.id, name: p.name || 'Pilot', col: p.col, spec: p.spec, ready: p.ready,
        course: p.course, laps: p.laps || 0, best: p.best != null ? p.best : p.lap, rtt: p.rtt, stale: p.stale })));
    // during a race the order is the order of the race: laps done, then best lap
    if (racing) rows.sort((a, b) => (b.spec ? -1 : 0) - (a.spec ? -1 : 0) || b.laps - a.laps || (a.best || 1e9) - (b.best || 1e9));
    const what = (r) => {
      if (r.spec) return 'watching';
      if (r.course && r.course !== world.courseId) return 'another course';
      if (racing) return `${Math.min(r.laps, race.target)}/${race.target}${r.best ? ' · ' + fmtLap(r.best) : ''}`;
      if (r.ready) return 'ready';
      return r.best ? fmtLap(r.best) : 'waiting';
    };
    const html = rows.map((r, i) => `<div class="rc-row${r.me ? ' me' : ''}"><b style="color:${colOf(r.col)[0]}">${racing && !r.spec ? (i + 1) + '. ' : ''}${esc(r.name)}</b><span>${what(r)}</span><span>${r.me ? 'you' : r.stale ? 'quiet' : r.rtt == null ? '—' : r.rtt + ' ms'}</span></div>`);
    const st2 = R.status === 'open' ? `${R.peers.size + 1} in the room` : race.note || R.status;
    $('#rcRoom').textContent = `ROOM ${R.room}`;
    $('#rcNet').textContent = `${st2} · ${(R.stats.upBps / 1024).toFixed(1)}/${(R.stats.downBps / 1024).toFixed(1)} KB/s`;
    $('#rcList').innerHTML = html.join('');
    const rb = $('#rcReady');
    rb.textContent = race.phase === 'race' ? `Lap ${Math.min(race.laps + 1, race.target)}/${race.target}`
      : race.phase === 'count' ? 'Get set' : race.phase === 'done' ? 'Race again' : R.me.ready ? 'Not ready' : 'Ready';
    rb.disabled = S.net.spec || race.phase === 'count' || race.phase === 'race';
    $('#rcSpec').textContent = S.net.spec ? (race.watch ? 'Next pilot' : 'Watch') : 'Spectate';
  }

  let last = performance.now(), fpsN = 0, fpsT = 0, fpsVal = 0, barT = 0;
  /* ================================================================ payload
     A loaded aircraft is a different aircraft, not the clean one with a
     penalty: src/payload.js builds it, and AC is simply set to it. Every
     consumer downstream — the mixer, the battery, the ground contact, the
     renderer, the OSD's thrust-to-weight — reads the fields it always read
     and gets the loaded values, because that is what the aircraft now is.

     ACS[id] stays the clean aircraft. AC is the one being flown. */
  const payOf = (id) => PAY.norm(S.pay[id], ACS[id]);
  const payNow = () => payOf(S.aircraft);
  const canCarry = (id) => ACS[id] && ACS[id].kind === 'quad';
  function freeModel(m) {
    if (!m) return;
    for (const p of m.parts) GLR.freeMesh(R, p.mesh);
    for (const pr of m.props) GLR.freeMesh(R, pr.blades);
  }
  /* Rebuild AC (and the model, because the store is drawn and the CG has
     moved) from the current loadout. Called when the loadout changes and
     when the aircraft changes — never per frame. */
  function applyPayload(reset) {
    const id = S.aircraft, base = ACS[id];
    AC = canCarry(id) ? PAY.attach(base, payOf(id)) : base;
    const old = MODELS[id];
    MODELS[id] = modelFor(AC);
    if (old !== MODELS[id]) freeModel(old);
    if (reset) doReset();
    refreshBar(); refreshRange();
  }
  function setPay(patch) {
    const id = S.aircraft;
    S.pay[id] = PAY.norm(Object.assign({}, payOf(id), patch), ACS[id]);
    saveS();
    applyPayload(false);
    buildSheet();
  }
  const carrying = () => !!(AC.payload && rgs.stores > 0);

  /* ================================================================ the range
     The targets, the counter and the ladder are src/range.js. This is the
     part that cannot be: the scenery, the release, the reticle, the OSD and
     the panel. */
  const RANGES = {};
  for (const r of RNG.BUILTIN) RANGES[r.id] = r;
  const rgs = {
    run: null, range: null, scene: null, marks: [], truck: null,
    air: [],           // stores in flight: { st, from }
    stores: 0,         // what is on the rack right now
    flash: { text: '', t: 0 }, last: null, aim: null, result: null,
    armedUp: false,    // the release is live
  };
  const rangeOn = () => !!rgs.run;
  const rangeOf = (id) => RANGES[id] || RNG.BUILTIN[0];
  const rngBest = (rangeId, tierId, mode) => S.rng.best[RNG.bestKey(rangeId, tierId, mode)] || null;
  const rangeFlash = (text) => { rgs.flash = { text, t: 2.2 }; };

  /* Where the range is pinned: the same datum every course in this sim uses,
     which is where the pilot stands. A range written for the home field
     therefore lands correctly on a terrain map without being rewritten. */
  function rangeSnap() {
    const o = tutOrigin();
    return { n: st.p[0] - o.n, e: st.p[1] - o.e, up: -st.p[2] - o.up, armed };
  }
  const R2W = (o, n, e, up) => M4.trans(o.e + e, o.up + up, -(o.n + n)); // range space -> render space

  /* ---- the scenery ----
     Built once per range (and again when a map moves the datum). The static
     parts are one mesh; the targets are one mesh each so the live one can be
     lit; the truck is one mesh drawn wherever the clock says it is. */
  function rangeFreeGeo() {
    if (rgs.scene) { GLR.freeMesh(R, rgs.scene.mesh); rgs.scene = null; }
    for (const m of rgs.marks) GLR.freeMesh(R, m.mesh);
    rgs.marks = [];
    for (const k of ['truck', 'storeM', 'aimM']) if (rgs[k]) { GLR.freeMesh(R, rgs[k]); rgs[k] = null; }
  }
  const RCOL = {
    pad: [0.92, 0.42, 0.18], hatch: [0.95, 0.72, 0.2], window: [0.4, 0.72, 0.95],
    trench: [0.78, 0.5, 0.9], vehicle: [0.95, 0.35, 0.35],
    wall: [0.62, 0.6, 0.56], roof: [0.3, 0.33, 0.36], dirt: [0.4, 0.34, 0.26],
    road: [0.22, 0.22, 0.24], steel: [0.5, 0.54, 0.58],
  };
  function ringFlat(g, r, tube, n, col) {
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2;
      const P = (a, rr) => [rr * Math.cos(a), 0, rr * Math.sin(a)];
      g.quad(P(a0, r - tube), P(a1, r - tube), P(a1, r + tube), P(a0, r + tube), col);
    }
  }
  /* One target's marker. Drawn in range space with the target at the origin,
     so the same mesh works wherever the target is and a truck's can move. */
  function targetMesh(t, rr) {
    const g = new Geo(), col = RCOL[t.kind] || [1, 1, 1];
    if (t.kind === 'pad' || t.kind === 'vehicle') {
      ringFlat(g, rr, Math.max(0.12, rr * 0.035), 32, col);
      ringFlat(g, rr * 0.6, Math.max(0.1, rr * 0.03), 24, col);
      ringFlat(g, Math.max(0.3, rr * 0.25), Math.max(0.08, rr * 0.025), 16, col);
      for (const a of [0, Math.PI / 2]) g.with(M4.rotY(a), () => g.box(-rr, 0, -0.06, rr, 0.03, 0.06, col));
    } else if (t.kind === 'hatch') {
      ringFlat(g, rr, Math.max(0.08, rr * 0.08), 24, col);
      ringFlat(g, rr * 0.45, 0.07, 16, col);
      // four corner posts so it reads from above, which is the only way you see it
      for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]])
        g.box(sx * rr - 0.05, 0, sz * rr - 0.05, sx * rr + 0.05, 0.5, sz * rr + 0.05, col);
    } else if (t.kind === 'window') {
      const [w, h] = RNG.apertureOf(t, rgs.run ? rgs.run.tier : 0);
      g.with(M4.rotY(-t.yawDeg * D2R), () => {
        const fr = 0.1;
        for (const sx of [-1, 1]) g.box(sx * w / 2 - fr, -h / 2, -fr, sx * w / 2 + fr, h / 2, fr, col);
        for (const sy of [-1, 1]) g.box(-w / 2 - fr, sy * h / 2 - fr, -fr, w / 2 + fr, sy * h / 2 + fr, fr, col);
      });
    } else if (t.kind === 'trench') {
      ringFlat(g, rr, Math.max(0.1, rr * 0.08), 24, col);
      ringFlat(g, rr * 0.5, 0.08, 16, col);
    }
    return GLR.mesh(R, g);
  }
  /* The things the targets are attached to: a shed, a container, two walls,
     two pits and the loop road. Scenery, not markers — it is what makes a
     window a window and a trench a trench to look at. */
  function rangeSceneMesh(range, o) {
    const g = new Geo();
    const at = (n, e) => [o.e + e, 0, -(o.n + n)];
    // the loop road the trucks drive
    for (const path of range.paths) {
      for (let i = 0; i < path.pts.length; i++) {
        const a = path.pts[i], b = path.pts[(i + 1) % path.pts.length];
        const A = at(a[0], a[1]), B = at(b[0], b[1]);
        const dx = B[0] - A[0], dz = B[2] - A[2], l = Math.hypot(dx, dz) || 1;
        const nx = (-dz / l) * 3.2, nz = (dx / l) * 3.2;
        g.quad([A[0] + nx, o.up + 0.02, A[2] + nz], [B[0] + nx, o.up + 0.02, B[2] + nz],
          [B[0] - nx, o.up + 0.02, B[2] - nz], [A[0] - nx, o.up + 0.02, A[2] - nz], RCOL.road);
      }
    }
    for (const t of range.targets) {
      const P = at(t.n, t.e), y = o.up;
      if (t.kind === 'hatch') {
        // a shed under the hatch: the roof is at the hatch's height
        const hw = Math.max(3.5, t.r * 2.2), hz = Math.max(3.5, t.r * 2.6);
        g.box(P[0] - hw, y, P[2] - hz, P[0] + hw, y + t.up, P[2] + hz, { top: RCOL.roof, side: RCOL.wall });
      } else if (t.kind === 'window') {
        /* A wall with a hole in it, built as the four pieces around the
           opening — so the hole is real geometry and you can see daylight
           through the thing you have to put a store through. */
        const [w, h] = RNG.apertureOf(t, rgs.run ? rgs.run.tier : 0);
        const W = 9, H = Math.max(7, t.up + h / 2 + 1.5), th = 0.4;
        const y0 = y, yb = y + t.up - h / 2, yt = y + t.up + h / 2;
        g.with(M4.mul(M4.trans(P[0], 0, P[2]), M4.rotY(-t.yawDeg * D2R)), () => {
          g.box(-W / 2, y0, -th / 2, -w / 2, y + H, th / 2, RCOL.wall);          // left of the hole
          g.box(w / 2, y0, -th / 2, W / 2, y + H, th / 2, RCOL.wall);            // right
          g.box(-w / 2, y0, -th / 2, w / 2, yb, th / 2, RCOL.wall);              // under
          g.box(-w / 2, yt, -th / 2, w / 2, y + H, th / 2, RCOL.wall);           // over
        });
      } else if (t.kind === 'trench') {
        /* A pit: a lip of spoil round a hole, so the slot is visible from
           the air and obviously something you have to come down into. */
        const rr = t.r * 1.8, d = t.depth;
        for (let i = 0; i < 20; i++) {
          const a0 = (i / 20) * Math.PI * 2, a1 = ((i + 1) / 20) * Math.PI * 2;
          const Q = (a, r2, yy) => [P[0] + r2 * Math.cos(a), yy, P[2] + r2 * Math.sin(a)];
          g.quad(Q(a0, rr, y), Q(a1, rr, y), Q(a1, rr + 2.2, y + 0.8), Q(a0, rr + 2.2, y + 0.8), RCOL.dirt);
          g.quad(Q(a0, rr, y), Q(a0, rr, y - d), Q(a1, rr, y - d), Q(a1, rr, y), scl(RCOL.dirt, 0.6));
          g.quad(Q(a0, 0, y - d), Q(a1, 0, y - d), Q(a1, rr, y - d), Q(a0, rr, y - d), scl(RCOL.dirt, 0.45));
        }
      }
    }
    return { mesh: GLR.mesh(R, g) };
  }
  function truckMesh() {
    const g = new Geo();
    g.box(-1.2, 0.5, -3.2, 1.2, 2.4, 1.2, { top: [0.3, 0.42, 0.3], side: [0.26, 0.36, 0.26] }); // box body
    g.box(-1.1, 0.5, 1.2, 1.1, 2.0, 3.0, { top: [0.2, 0.3, 0.2], side: [0.24, 0.32, 0.24] });   // cab
    for (const [sx, sz] of [[-1, -2.3], [1, -2.3], [-1, 2.2], [1, 2.2]])
      g.with(M4.mul(M4.trans(sx * 1.15, 0.5, sz), M4.rotZ(Math.PI / 2)), () => g.cyl(0, 0, 0, 0.5, 0.5, 0.28, 10, [0.09, 0.09, 0.1]));
    return GLR.mesh(R, g);
  }
  /* A released store, drawn where it is. Small, dark and finned, because
     watching it fall away from you is how you learn the release point. */
  function storeMesh() {
    const g = new Geo(), body = [0.17, 0.17, 0.19];
    g.with(M4.rotX(-Math.PI / 2), () => g.cyl(0, -0.11, 0, 0.038, 0.038, 0.22, 8, body));
    g.with(M4.rotX(-Math.PI / 2), () => g.cyl(0, 0.11, 0, 0.038, 0.012, 0.06, 8, body));
    for (const a of [0, Math.PI / 2]) g.with(M4.rotY(a), () => g.box(-0.001, -0.11, -0.045, 0.001, -0.04, 0.045, [0.3, 0.3, 0.33]));
    return GLR.mesh(R, g);
  }
  /* The impact reticle: a flat cross-ring that sits on the ground where the
     store is going to land. */
  function aimMesh() {
    const g = new Geo(), col = [1, 1, 1];
    ringFlat(g, 1.5, 0.12, 24, col);
    for (const a of [0, Math.PI / 2]) g.with(M4.rotY(a), () => {
      g.box(-2.6, 0, -0.1, -1.5, 0.02, 0.1, col);
      g.box(1.5, 0, -0.1, 2.6, 0.02, 0.1, col);
    });
    return GLR.mesh(R, g);
  }
  function rangeBuildGeo() {
    rangeFreeGeo();
    if (!rgs.range) return;
    const o = tutOrigin();
    rgs.scene = rangeSceneMesh(rgs.range, o);
    rgs.truck = truckMesh();
    rgs.storeM = storeMesh();
    rgs.aimM = aimMesh();
    const tier = rgs.run ? rgs.run.tier : RNG.tierAt(S.rng.tier);
    for (const t of RNG.liveTargets(rgs.range, tier)) {
      const rr = RNG.radiusOf(t, tier);
      rgs.marks.push({ id: t.id, kind: t.kind, mesh: targetMesh(t, rr), r: rr });
    }
  }

  /* ---- a run ---- */
  function rangeStart(tierIdx, mode) {
    const range = rangeOf(S.rng.range);
    if (!canCarry(S.aircraft)) { toast('The target range needs a multirotor — the stores hang under a quad.'); return; }
    const tier = RNG.tierAt(tierIdx === undefined ? S.rng.tier : tierIdx);
    const md = mode || S.rng.mode;
    if (RNG.TIERS.indexOf(tier) > RNG.unlocked(S.rng.best, range.id)) { toast('Fly the tier below it to the unlock rate first.'); return; }
    if (tutOn()) tutStop();
    S.rng.tier = RNG.TIERS.indexOf(tier); S.rng.mode = md; S.rng.range = range.id; saveS();
    // the tier picks the loadout, and the loadout is a different aircraft
    const want = RNG.storeFor(tier, ACS[S.aircraft], md);
    S.pay[S.aircraft] = PAY.norm(want, ACS[S.aircraft]);
    saveS();
    applyPayload(false);
    rgs.range = range; rgs.result = null; rgs.air.length = 0;
    rgs.run = RNG.start(range, S.rng.tier, md, { runFor: S.rng.runFor, rack: payNow().n || 1 });
    rgs.stores = rgs.run.stores;
    rgs.armedUp = true;
    // the tier's wind, so the ladder means the same thing every time
    S.windSpd = tier.wind; S.wxPreset = ''; saveS(); updateAtmos();
    // put it at the perch, in the air, pointing at the range
    S.start[S.aircraft] = 'air';
    doReset();
    st.p[0] = tutOrigin().n + range.perch.n;
    st.p[1] = tutOrigin().e + range.perch.e;
    st.p[2] = -(tutOrigin().up + range.perch.up);
    rangeBuildGeo();
    rgs.last = rangeSnap();
    closeSheet();
    show($('#rng'));
    refreshRange();
    rangeFlash(`${tier.name.toUpperCase()} · ${md === 'impact' ? 'IMPACT' : 'DROP'}`);
  }
  function rangeStop() {
    rgs.run = null; rgs.result = null; rgs.air.length = 0;
    rangeFreeGeo();
    hide($('#rng'));
    syncSheet(); buildSheet();
  }
  /* The end of a run: the card, the medal, and whether it opened the next
     tier. Only the best run on each tier and mode is kept, and `passed` is
     a latch — a later bad run cannot take the ladder away again. */
  function rangeFinish() {
    const run = rgs.run, card = RNG.card(run);
    rgs.result = card;
    const key = RNG.bestKey(run.rangeId, run.tier.id, run.mode);
    const prev = S.rng.best[key];
    const rec = {
      score: Math.max(card.score, prev ? prev.score : 0),
      hits: Math.max(card.hits, prev ? prev.hits : 0),
      rate: Math.max(card.rate, prev ? prev.rate : 0),
      medal: card.medal || (prev && prev.medal) || null,
      passed: !!(card.unlocks || (prev && prev.passed)),
    };
    S.rng.best[key] = rec;
    // the ladder is per tier, not per mode: either mode can open the next one
    const other = S.rng.best[RNG.bestKey(run.rangeId, run.tier.id, run.mode === 'drop' ? 'impact' : 'drop')];
    if (other && other.passed) rec.passed = true;
    saveS();
    rangeFlash(card.medal ? `${card.score} · ${card.medal.toUpperCase()}` : `${card.score}`);
    refreshRange();
  }

  /* ---- the release ----
     One store leaves the rack. The aircraft gets lighter in the same frame,
     which is the whole point of the transient: the thrust has not changed
     and the weight has, so it leaps and you have to catch it. */
  function releaseStore() {
    if (!rangeOn() || rgs.run.over) return;
    if (rgs.run.mode !== 'drop') { rangeFlash('IMPACT MODE — FLY IT IN'); return; }
    if (!AC.payload || rgs.stores <= 0) { rangeFlash('EMPTY'); return; }
    if (st.held || st.crashed) return;
    const loaded = AC;                      // the aircraft that still has it
    if (!RNG.released(rgs.run)) return;
    const store = PAY.release(st, loaded);
    rgs.stores = rgs.run.stores;
    const s0 = rangeSnap();
    rgs.air.push({ st: store, from: { n: s0.n, e: s0.e, up: s0.up } });
    // what is left on the rack is a different aircraft again
    S.pay[S.aircraft] = PAY.norm(Object.assign({}, payNow(), { n: Math.max(1, rgs.stores) }), ACS[S.aircraft]);
    if (rgs.stores <= 0) S.pay[S.aircraft] = { store: 'none' };
    applyPayload(false);
    refreshBar();
  }
  /* Rearming puts a store back on, in the air, which means building the
     loaded aircraft again. */
  function rearmStore(n) {
    const want = RNG.storeFor(rgs.run.tier, ACS[S.aircraft], rgs.run.mode);
    S.pay[S.aircraft] = PAY.norm(Object.assign({}, want, { n }), ACS[S.aircraft]);
    applyPayload(false);
    rgs.stores = n;
  }

  /* ---- the frame ---- */
  function rangeTick(dt) {
    if (!rgs.run) return;
    if (rgs.flash.t > 0) rgs.flash.t -= dt;
    const run = rgs.run;
    if (rgs.result) return;
    const snap = rangeSnap();
    const prev = rgs.last || snap;

    // the clock, and the rearm that keeps the attempts coming
    for (const [kind, arg] of RNG.tick(run, snap, dt)) {
      if (kind === 'rearm') { rearmStore(arg); rangeFlash(`REARMED${run.rack > 1 ? ` · ${arg}/${run.rack}` : ''}`); }
      else if (kind === 'over') rangeFinish();
    }
    if (rgs.result) { rgs.last = snap; return; }

    // stores in the air
    for (let i = rgs.air.length - 1; i >= 0; i--) {
      const a = rgs.air[i];
      const before = { n: a.st.p[0] - tutOrigin().n, e: a.st.p[1] - tutOrigin().e, up: -a.st.p[2] - tutOrigin().up };
      const landed = PAY.fly(a.st, env, dt) !== 'air';
      const o = tutOrigin();
      const at = { n: a.st.p[0] - o.n, e: a.st.p[1] - o.e, up: -a.st.p[2] - o.up };
      if (landed) { showHit(RNG.hit(run, at, before)); rgs.air.splice(i, 1); continue; }
      const got = RNG.flying(run, at, before);
      if (got) { showHit(got); rgs.air.splice(i, 1); }
    }

    // impact mode: the aircraft is the munition
    if (run.mode === 'impact' && armed && !st.held) {
      const got = RNG.strike(run, snap, prev);
      if (got) { showHit(got); rangeRespawn(); }
      else if (st.crashed) { showHit(RNG.missed(run)); rangeRespawn(); }
    }

    // the reticle: where a store released now would land
    rgs.aim = reticleOn() && carrying() ? PAY.predict(st, AC, env) : null;
    rgs.last = snap;
  }
  function rangeRespawn() {
    const o = tutOrigin(), p = rgs.range.perch;
    st.crashed = false; st.crashMsg = '';
    FL.reset(st, AC, { n: o.n + p.n, e: o.e + p.e, aglM: p.up, speedMs: 8, yawDeg: 0 }, st.bT, terrain);
    rgs.last = rangeSnap();
  }
  function showHit(res) {
    if (!res) return;
    if (res.ok) rangeFlash(`${res.ring === 'bull' ? 'BULLSEYE' : res.ring === 'inner' ? 'INNER' : 'HIT'} · ${res.name} · +${res.pts}${res.lap ? ` · LAP ${res.lap.toFixed(1)}s` : ''}`);
    else rangeFlash(`MISS${res.why ? ' — ' + res.why.toUpperCase() : res.metres != null ? ` BY ${U.dist(res.metres)}` : ''}`);
    refreshRange();
  }
  /* Whether the impact reticle is drawn. The tier decides by default, which
     is what makes "no reticle" a rung on the ladder rather than a setting
     you forget you changed; 'on' and 'off' override it. */
  const reticleOn = () => (S.rng.reticle === 'on' ? true : S.rng.reticle === 'off' ? false : !!(rgs.run && rgs.run.tier.reticle));

  /* ---- the panel over the view ---- */
  function refreshRange() {
    const box = $('#rng');
    if (!rgs.run) { hide(box); return; }
    show(box);
    const run = rgs.run, c = rgs.result;
    const best = rngBest(run.rangeId, run.tier.id, run.mode);
    $('#rngName').textContent = `${run.tier.name}`;
    $('#rngMeta').textContent = c ? (c.medal ? c.medal.toUpperCase() : 'no medal') : `${Math.max(0, run.runFor - run.t).toFixed(0)}s left${best ? ` · best ${best.score}` : ''}`;
    const body = $('#rngBody');
    if (c) {
      const lines = [
        ['Attempts', `${c.shots}  (${c.perMin.toFixed(1)}/min)`],
        ['Hits', `${c.hits}  (${Math.round(c.rate * 100)}%)`],
        ['Bull / inner / hit', `${c.rings.bull} / ${c.rings.inner} / ${c.rings.hit}`],
        ['Best streak', String(c.bestStreak)],
        ['Score vs par', `${c.score} / ${c.par}`],
      ];
      if (c.bestLap != null) lines.push(['Best lap of the range', `${c.bestLap.toFixed(1)}s`]);
      body.innerHTML = `<div class="tut-score"><b>${c.score}</b><span>${c.medal ? c.medal.toUpperCase() : 'no medal yet'}</span></div>`
        + `<div class="tut-kv">${lines.map(([k, v]) => `<span>${k}</span><span>${v}</span>`).join('')}</div>`
        + `<div class="help">${c.unlocks ? 'That opens the next tier.' : `${Math.round(RNG.UNLOCK_RATE * 100)}% over ${RNG.UNLOCK_SHOTS} attempts opens the next tier.`}</div>`;
      $('#rngActs').innerHTML = '<button type="button" class="btn small primary" id="rngAgain">Fly it again</button>'
        + (c.unlocks && run.tierIdx < RNG.TIERS.length - 1 ? '<button type="button" class="btn small" id="rngNext">Next tier</button>' : '')
        + '<button type="button" class="btn small" id="rngQuit">Done</button>';
    } else {
      const rate = run.shots ? Math.round((run.hits / run.shots) * 100) : 0;
      const lines = [
        ['Score', String(run.score)],
        ['Streak', `${run.streak}${run.streak > 1 ? ` (+${Math.round(RNG.STREAK_STEP * Math.min(run.streak, RNG.STREAK_CAP) * 100)}%)` : ''}`],
        ['Laps of the range', String(run.laps.length)],
      ];
      body.innerHTML = `<div class="rng-count"><b>${run.hits}<span style="font-size:15px;color:var(--muted)">/${run.shots}</span></b><span>hits / attempts<br>${rate}% · ${(run.shots / Math.max(1 / 60, run.t / 60)).toFixed(1)} a minute</span></div>`
        + `<div class="rng-bars">${lines.map(([k, v]) => `<span>${k}</span><span>${v}</span>`).join('')}</div>`
        + (run.mode === 'drop'
          ? `<div class="${rgs.stores > 0 ? 'rng-streak' : 'rng-dry'}">${rgs.stores > 0 ? `${rgs.stores}/${run.rack} on the rack — N releases` : `rearming… ${run.rearmLeft.toFixed(1)}s`}</div>`
          : '<div class="rng-streak">Fly it into the target. It respawns at the perch.</div>')
        + `<div class="help">${esc(run.tier.blurb)}</div>`;
      $('#rngActs').innerHTML = '<button type="button" class="btn small" id="rngAgain">Restart</button><button type="button" class="btn small" id="rngQuit">Quit</button>';
    }
    const ag = $('#rngAgain'); if (ag) ag.addEventListener('click', () => rangeStart(rgs.run.tierIdx, rgs.run.mode));
    const nx = $('#rngNext'); if (nx) nx.addEventListener('click', () => rangeStart(rgs.run.tierIdx + 1, rgs.run.mode));
    const q = $('#rngQuit'); if (q) q.addEventListener('click', rangeStop);
  }
  /* ---- the settings panel ---- */
  function rangeHtml() {
    const range = rangeOf(S.rng.range);
    if (!canCarry(S.aircraft)) {
      return `<div class="help">The target range needs a multirotor: the stores hang under a quad, and the 7-inch, 10-inch and 13-inch frames are the ones with the lift for them. Pick one under <b>Aircraft</b> and come back.</div>`;
    }
    const top = RNG.unlocked(S.rng.best, range.id);
    const rows = RNG.TIERS.map((tier, i) => {
      const open = i <= top;
      const b = rngBest(range.id, tier.id, S.rng.mode);
      const live = RNG.liveTargets(range, tier).length;
      const store = RNG.storeFor(tier, ACS[S.aircraft], S.rng.mode);
      const sh = PAY.shapeOf(PAY.norm(store, ACS[S.aircraft]));
      const load = store.store === 'none' ? 'clean' : `${store.n > 1 ? store.n + ' x ' : ''}${Math.round(sh.mass)} g`;
      return `<div class="tut-step ${open ? (b && b.medal ? 'done' : 'live') : ''}">
        <i></i><span><b>${esc(tier.name)}</b>
        <div class="help" style="margin-top:2px">${esc(tier.blurb)}</div>
        <div class="help" style="margin-top:2px">${live} targets at ${Math.round(tier.rMul * 100)}% size · ${load} · ${tier.reticle ? 'reticle on' : 'no reticle'} · wind ${U.wind(tier.wind)} · par ${tier.par}${b ? ` · <b>best ${b.score}${b.medal ? ' ' + b.medal : ''}</b> (${Math.round(b.rate * 100)}% of ${b.hits ? 'attempts' : 'none'})` : ''}</div>
        ${open ? `<div class="setrow" style="margin-top:4px"><button type="button" class="btn small ${i === S.rng.tier ? 'primary' : ''}" data-fly="${i}">Fly tier ${i + 1}</button></div>`
          : `<div class="help" style="margin-top:3px">Locked. Hit ${Math.round(RNG.UNLOCK_RATE * 100)}% of at least ${RNG.UNLOCK_SHOTS} attempts on tier ${i} to open it.</div>`}
        </span></div>`;
    }).join('');
    return `<div class="help">${esc(range.blurb)}</div>
      <div class="lab"><span>What hits the target</span></div>
      <div class="seg" role="group" aria-label="Mode">
        <button type="button" data-mode="drop" aria-pressed="${S.rng.mode === 'drop'}">Release a store</button>
        <button type="button" data-mode="impact" aria-pressed="${S.rng.mode === 'impact'}">Fly it in</button></div>
      <div class="help">${S.rng.mode === 'drop'
        ? 'You carry stores and release them with <b>N</b> (or a controller button mapped to <i>Release store</i>). The store falls on its own mass and drag, through the wind, and is scored on how far from the middle it lands. The rack refills in the air on a timer — you never fly home to rearm.'
        : 'The aircraft is the munition: fly it into the target and it scores where it arrived, then respawns at the perch about a second later. It carries one warhead the whole way in, so it is heavy, it will not stop and the pullout costs height.'}</div>
      <div class="lab"><span>A run lasts</span></div>
      <div class="seg" role="group" aria-label="Run length">
        ${[60, 120, 180, 300].map((v) => `<button type="button" data-run="${v}" aria-pressed="${S.rng.runFor === v}">${v < 120 ? v + 's' : (v / 60) + ' min'}</button>`).join('')}</div>
      <div class="lab"><span>Impact reticle</span></div>
      <div class="seg" role="group" aria-label="Reticle">
        ${[['auto', 'The tier decides'], ['on', 'Always'], ['off', 'Never']].map(([v, l]) => `<button type="button" data-ret="${v}" aria-pressed="${S.rng.reticle === v}">${l}</button>`).join('')}</div>
      <div class="help">A ring on the ground where a store released now would land — <code>PAY.predict()</code> run forward through the same ballistics the store will fly. Tiers 1 and 2 give it to you and tier 3 takes it away, which is the point of them.</div>
      <div class="tut-steps" style="max-height:none">${rows}</div>`;
  }
  function wireRangeBox(box) {
    box.querySelectorAll('[data-fly]').forEach((b) => b.addEventListener('click', () => rangeStart(+b.dataset.fly, S.rng.mode)));
    box.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => { S.rng.mode = b.dataset.mode; saveS(); buildSheet(); }));
    box.querySelectorAll('[data-run]').forEach((b) => b.addEventListener('click', () => { S.rng.runFor = +b.dataset.run; saveS(); buildSheet(); }));
    box.querySelectorAll('[data-ret]').forEach((b) => b.addEventListener('click', () => { S.rng.reticle = b.dataset.ret; saveS(); buildSheet(); }));
  }

  /* The loadout, with the bench numbers for clean and loaded side by side —
     because the numbers are the reason to care, and seeing hover throttle go
     from a third to over a half is the whole lesson of carrying something. */
  function payHtml() {
    const id = S.aircraft, base = ACS[id];
    if (!canCarry(id)) return '<div class="help">Only a multirotor carries a store in this sim. The stores hang under the frame on a rack, which a plane does not have.</div>';
    const pay = payOf(id), sh = PAY.shapeOf(pay);
    const cmp = PAY.compare(base, pay);
    const lift = PAY.maxLift(base);
    const g = (v) => `${Math.round(v)} g`;
    const opts = [['none', 'Clean']].concat(PAY.STORE_IDS.map((k) => [k, PAY.STORES[k].name]), [['custom', 'Custom']]);
    const num = (a, b2, fmt, better) => {
      const up = b2 > a;
      const good = better === 'up' ? up : !up;
      return `<span>${fmt(a)}</span><span style="color:${Math.abs(b2 - a) < 1e-9 ? 'var(--muted)' : good ? 'var(--good)' : '#ff9d6a'}">${fmt(b2)}</span>`;
    };
    const rows = pay.store === 'none' ? '' : `
      <div class="rng-bars" style="grid-template-columns:1fr auto auto">
        <span></span><span style="color:var(--muted);font-family:var(--f-mono)">clean</span><span style="color:var(--muted);font-family:var(--f-mono)">loaded</span>
        <span>All-up weight</span>${num(cmp.clean.mass * 1000, cmp.loaded.mass * 1000, g, 'down')}
        <span>Hover throttle</span>${num(cmp.clean.hoverThr * 100, cmp.loaded.hoverThr * 100, (v) => `${v.toFixed(0)}%`, 'down')}
        <span>Thrust to weight</span>${num(cmp.clean.tw, cmp.loaded.tw, (v) => `${v.toFixed(2)}:1`, 'up')}
        <span>Pitch authority</span>${num(cmp.clean.pitchAccel, cmp.loaded.pitchAccel, (v) => `${v.toFixed(0)} rad/s²`, 'up')}
        <span>Stop a 15 m/s sink</span>${num(cmp.clean.stopTime, cmp.loaded.stopTime, (v) => (Number.isFinite(v) ? `${v.toFixed(2)} s` : 'never'), 'down')}
        <span>CG moves</span><span style="color:var(--muted)">—</span><span>${cmp.loaded.cg[2] > 0.0005 ? `${(cmp.loaded.cg[2] * 1000).toFixed(0)} mm down` : '—'}${Math.abs(cmp.loaded.cg[0]) > 0.0005 ? `, ${(cmp.loaded.cg[0] * 1000).toFixed(0)} mm ${cmp.loaded.cg[0] > 0 ? 'fwd' : 'aft'}` : ''}</span>
      </div>
      <div class="help">The sticks will feel almost the same: the rate controller commands an angular <i>acceleration</i> and multiplies by the aircraft's own inertia, so a heavier quad gets a bigger moment demanded of it and rolls at the same rate. What changes is everything to do with energy — it sits high in the throttle, it will not stop, and the dive pullout costs real height. That is the trap, and it is why the numbers above are the ones shown.</div>`;
    return `<div class="lab"><span>Store</span></div>
      <div class="seg wrap" role="group" aria-label="Store">${opts.map(([k, l]) => `<button type="button" data-store="${k}" aria-pressed="${pay.store === k}">${esc(l)}</button>`).join('')}</div>
      <div class="help">${pay.store === 'none' ? 'Nothing on the rack.' : esc(sh.blurb || 'A store of your own weight and size.')}${pay.store !== 'none' ? ` Most this frame should lift, leaving 1.7:1 to fly on: <b>${g(lift)}</b>.` : ''}</div>
      ${pay.store === 'none' ? '' : `
      <label for="payMass"><span>Each store weighs</span><output id="payMass-o">${g(pay.mass)}</output></label>
      <input type="range" id="payMass" min="10" max="${Math.max(50, lift)}" step="10" value="${pay.mass}">
      <label for="payN"><span>On the rack</span><output id="payN-o">${pay.n}</output></label>
      <input type="range" id="payN" min="1" max="4" step="1" value="${pay.n}">
      <label for="payX"><span>Mounted</span><output id="payX-o">${pay.x === 0 ? 'on the CG' : `${Math.abs(pay.x)} mm ${pay.x > 0 ? 'forward' : 'aft'}`}</output></label>
      <input type="range" id="payX" min="-150" max="150" step="5" value="${pay.x}">
      <label for="payZ"><span>Hanging</span><output id="payZ-o">${pay.z === 0 ? 'against the belly' : `${pay.z} mm lower`}</output></label>
      <input type="range" id="payZ" min="0" max="250" step="5" value="${pay.z}">
      <div class="help">Where it hangs matters as much as what it weighs. Below the CG its drag pitches the nose down as speed builds; forward or aft it moves the CG and the mixer holds a standing offset to stay level. Both come out of the physics — nothing here is a fudge factor.</div>`}
      ${rows}`;
  }
  function wirePayBox(box) {
    box.querySelectorAll('[data-store]').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.store;
      if (k === 'none') setPay({ store: 'none', n: 0 });
      else if (k === 'custom') setPay({ store: 'custom', mass: payOf(S.aircraft).mass || 500, n: 1 });
      else setPay({ store: k, mass: PAY.STORES[k].mass, n: 1 });
    }));
    for (const [idSel, key] of [['#payMass', 'mass'], ['#payN', 'n'], ['#payX', 'x'], ['#payZ', 'z']]) {
      const el = box.querySelector(idSel);
      if (!el) continue;
      el.addEventListener('input', () => {
        const patch = {};
        patch[key] = Number(el.value);
        // moving the mass slider off a named store makes it a custom one
        if (key === 'mass' && PAY.STORES[payOf(S.aircraft).store]) patch.store = 'custom';
        setPay(patch);
      });
    }
  }

  // one line of the OSD, in every view
  function rangeText() {
    if (!rgs.run) return null;
    const run = rgs.run;
    if (rgs.result) return { head: `${rgs.result.score}${rgs.result.medal ? ' · ' + rgs.result.medal.toUpperCase() : ''}`, say: `${rgs.result.hits}/${rgs.result.shots} · ${rgs.result.perMin.toFixed(1)} a minute` };
    const left = Math.max(0, run.runFor - run.t);
    const rack = run.mode === 'drop' ? (rgs.stores > 0 ? ` · ${rgs.stores}` : ' · ···') : '';
    return {
      head: `${run.hits}/${run.shots}${run.streak > 1 ? ` x${run.streak}` : ''}${rack}`,
      say: `${run.score} · ${left.toFixed(0)}s`,
    };
  }

  function frame(now) {
    requestAnimationFrame(frame);
    const raw = Math.max(0, (now - last) / 1000); last = now;
    const dt = Math.min(0.1, raw); // physics never takes a bigger bite than 0.1 s
    blink += dt;
    fpsN++; fpsT += dt; if (fpsT > 0.5) { fpsVal = Math.round(fpsN / fpsT); fpsN = 0; fpsT = 0; }
    pollInput(dt);
    if (wiz.open) wizTick(Math.min(0.5, raw)); // setup timers use real time
    if (ctl.open) ctlTick(Math.min(0.5, raw));
    bldTick(Math.min(0.5, raw));
    pvFrame(Math.min(0.1, raw));
    if (osdFlash.t > 0) osdFlash.t -= raw;

    if (!paused) {
      if (!armed && inp.thr < 0.05) armed = true;
      if (st.held && armed) {
        // throw once the motor is wound up: throttle above 70% for 0.3 s
        if (inp.thr > 0.7) launchHold += dt; else launchHold = 0;
        if (launchHold > 0.3) { FL.launch(st); timerOn = true; }
      }
      updateWind(dt);
      env.wx = FL.weatherAt(wxBase, Math.max(0, -st.p[2]));
      navTick(dt);
      acc += dt;
      const c = controls();
      // autopilot: flies on the sensor estimate; the pilot's sticks (when the link is up) are its inputs
      const apo = apMode() && armed && !st.held ? NAV.autopilot(nav, st, fsActive ? null : heldInp, apCfg(), dt) : null;
      if (apo && apo.armed === false && armed) { armed = false; flash('LANDED · DISARMED'); }
      const apLim = { bank: 50, pitch: 25, tBank: 60, tPitch: 45 };
      let steps = 0;
      while (acc >= DT && steps < 60) {
        let cc;
        if (apo && ROTARY(AC)) cc = Object.assign({}, c, apo, { thr: apo.thr, armed: c.armed && apo.armed !== false });
        else if (apo) cc = FL.planeAssist('stab', { a: apo.bank / (apLim.bank * D2R), e: apo.pitch / (apLim.pitch * D2R) }, { thr: holdNow() ? 0 : apo.thr, r: 0, a: 0, e: 0 }, st, AC, apLim);
        else cc = ROTARY(AC) || S.mode === 'manual' ? c : FL.planeAssist(S.mode, { a: c.sa, e: c.se }, c, st, AC, limNow());
        if (!ROTARY(AC) && cc !== c) { cc.f = c.f; cc.gear = c.gear; }
        FL.step(st, AC, cc, env, DT);
        acc -= DT; steps++;
      }
      if (steps >= 60) acc = 0;
      checkObstacles();
      courseTick(dt);
      tutTick(dt);
      rangeTick(dt);
      if (rec && rec.active) rec.push(course.clock, { p: st.p, q: st.q, thr: inp.thr });
      if (!timerOn && armed && inp.thr > 0.1) timerOn = true;
      if (timerOn && !st.crashed) flightTime += dt;
      for (const pr of MODELS[AC.id].props) pr.ang += pr.spin(st) * pr.dir * dt * 60;
      if (st.crashed) {
        if (!crashAt) crashAt = now;
        if (!crashAnnounced) { crashAnnounced = true; showBanner('Crashed', `${st.crashMsg}. ${S.autoReset ? 'Resetting…' : 'Press R, flip reset, or tap here.'}`, true); }
        if (S.autoReset && now - crashAt > 3000) doReset();
      }
      // out of range: measured from where you stand, and the map sets how far
      const pn = mapInfo ? mapInfo.pilot.n : 0, pe = mapInfo ? mapInfo.pilot.e : 0;
      if (Math.hypot(st.p[0] - pn, st.p[1] - pe) > mapRange()) { doReset(); toast('Flew out of range. Reset.'); }
    }
    avatars.length = 0;
    ghostTick(paused ? 0 : dt);
    raceTick(raw > 0.5 ? 0.5 : raw); // the room runs on real time, even paused
    // spectating rides the pilot you are watching; otherwise the view is your own aircraft
    const watched = S.net.spec ? raceWatched() : null;
    viewAc = watched ? watched.ac : AC.id;
    viewSt = watched ? watched.st : st;
    const planeM = watched ? planeMatrix(watched.st) : planeMatrix(st);
    const views = layout();
    drawnTris = 0; drawnChunks = 0;
    // size the terrain against the view the pilot is actually looking through
    if (chunks) updateChunkLods(views.length ? (views[0].cam ? views[0].cam.pos : EYE) : EYE);
    const losD = Math.hypot(planeM[12] - EYE[0], planeM[13] - EYE[1], planeM[14] - EYE[2]);
    // LOS zoom: keep the wingspan at a set share of the view height (mild 4%, strong 8%)
    const share = { mild: 0.04, strong: 0.08 }[S.losZoom];
    const target = share ? clamp(AC.b / (Math.max(losD, 0.1) * share), 6 * D2R, 55 * D2R) : 55 * D2R;
    losFov += (target - losFov) * Math.min(1, dt * 3);
    const sockM = sockMatrix();
    for (const v of views) renderView(v, planeM, sockM);
    osdDt = paused ? 0 : dt; wxClock += osdDt;
    drawOSD(views);
    updateAudio(losD);
    barT += dt; if (barT > 0.25) { barT = 0; refreshBar(); refreshTouch(); if (race.r) refreshRace(); }
  }

  /* ---------------------------------------------------------------- boot */
  applyPayload(false); // a loadout kept in the browser is already on the aircraft
  buildWorld(S.scenery);
  resize();
  doReset();
  ghostLoad();
  refreshBar(); refreshTouch(); refreshCtlStatus();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { gl.bindTexture(gl.TEXTURE_2D, runwayTex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, runwayTexture()); gl.generateMipmap(gl.TEXTURE_2D); });
  if (S.net.relay !== 'off' && S.net.room) raceJoin(); // you were in a room when you closed the page
  requestAnimationFrame((t) => { last = t; frame(t); });
  window.__flightline = { st, S, env, nav: () => nav, setAp: (m) => setAp(m), AC: () => AC, doReset, FL, IN: () => IN, prof, ctl, inp, wiz, openWizard, renderWizStep, world: () => world, course, ghost, avatars, laps: LAPS, rec: () => rec, race, raceJoin, raceReady, NET, myId,
    terrain: () => terrain, mapInfo: () => mapInfo, openMap, closeMap, TERRAIN, MAPS,
    terrainStats: () => ({ tris: drawnTris, chunks: drawnChunks, lods: chunks ? chunks.map((c) => c.lod) : [] }),
    agl, setView, setAircraft, acList: () => Object.keys(ACS), addFile: (t) => addAircraftFile(t, true),
    TUT, tut, tutStart, tutStop, courses: () => COURSES, tutSnap,
    // the payload and the target range, so a browser test can fly a run
    PAY, RNG, rgs, payNow, setPay, applyPayload,
    rangeStart, rangeStop, releaseStore, rangeSnap, rangeText, refreshRange,
    openSheet, closeSheet, buildSheet, togglePause,
    // the keyboard's stick positions, so a test can fly the real control path
    sticks: kb, useKeys: () => { src = 'keys'; },
    // the camera mount, and the panels a smoke test needs to open
    camTilt: () => camTiltNow(), camPair: () => camPair(AC), openCtl, closeCtl,
    // the model notes: a page of generated HTML with a field for everything an aircraft might have
    notes: () => notesHtml() }; // debugging and tests
})();
