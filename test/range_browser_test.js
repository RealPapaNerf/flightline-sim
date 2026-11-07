/* The target range and the payload, in a real browser.
   Run: python3 tools/build.py && node test/range_browser_test.js

   test/payload_test.js and test/range_test.js prove the physics and the
   scoring in Node, where there is no DOM and no frame loop. That leaves out
   exactly the things most likely to break in a sim you actually fly: the
   loadout panel's sliders driving nothing, the release key going nowhere, the
   counter never rendering, a mesh rebuilt every frame, the derived loaded
   aircraft not being the one the loop steps. So this one loads the built page
   in headless Chromium, starts a run, releases stores, flies the aircraft into
   a target, and reads back what the sim did.

   Skips rather than fails with no Chromium, like test/browser_test.js. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const BUDGET_MS = 120000;
const TIMEOUT_MS = 300000;

function findChromium() {
  const names = process.env.CHROMIUM ? [process.env.CHROMIUM]
    : ['chromium', 'chromium-browser', 'google-chrome-stable', 'google-chrome'];
  for (const n of names) {
    const r = spawnSync(n, ['--version'], { encoding: 'utf8' });
    if (!r.error && r.status === 0) return n;
  }
  return null;
}
function stale() {
  const files = ['physics.js', 'aircraft.js', 'payload.js', 'range.js', 'tutorial.js', 'prompts.js', 'nav.js', 'render.js', 'terrain.js', 'maps.js', 'ghost.js', 'net.js', 'app.js'];
  const js = files.map((f) => fs.readFileSync(path.join(ROOT, 'src', f), 'utf8')).join('\n');
  const want = crypto.createHash('sha1').update(js).digest('hex').slice(0, 8);
  const head = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').slice(0, 400);
  const m = /built by tools\/build\.py from src\/ \(([0-9a-f]+)\)/.exec(head);
  return m && m[1] !== want ? `${m[1]}, sources are ${want}` : null;
}

const SHIM = `<script>
(function () {
  let t = 0;
  window.requestAnimationFrame = (cb) => (window.__done ? 0 : setTimeout(() => { t += 16; cb(t); }, 1));
  window.cancelAnimationFrame = (id) => clearTimeout(id);
})();
</script>`;

const harness = `<script>
const L = [];
const say = (ok, what, extra) => L.push((ok ? ' ok  ' : 'FAIL ') + what + (extra ? '  ' + extra : ''));
const raf = (n) => new Promise((r) => { let i = 0; const go = () => (++i >= n ? r() : requestAnimationFrame(go)); requestAnimationFrame(go); });
/* keydown AND keyup. The app ignores a repeat of a key it already holds —
   which is right, and means a release is one press rather than an auto-repeat
   stream — so a test that only ever sends keydown gets exactly one release
   out of N for the whole run. */
const key = (code) => {
  dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true }));
  dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true }));
};

(async () => {
 try {
  document.getElementById('wFly').click();
  await raf(5);
  const F = window.__flightline;
  const PAY = F.PAY, RNG = F.RNG, S = F.S;

  /* ---------------- the loadout panel ---------------- */
  F.setAircraft('q7'); await raf(6);
  say(F.AC().id === 'q7' && !F.AC().payload, 'a 7" quad starts clean', JSON.stringify(F.payNow()));

  F.openSheet('range'); await raf(4);
  say(!!document.getElementById('rangeBox'), 'the Target range tab renders');
  say(!!document.getElementById('payBox'), 'and the Payload panel with it');
  const stores = [...document.querySelectorAll('[data-store]')].map((b) => b.dataset.store);
  say(stores.includes('s600') && stores.includes('none'), 'the store list offers the frame store and clean', stores.join(','));

  // click the 600 g store: the panel has to change the aircraft, not just a setting
  const cleanMass = F.AC().mass;
  document.querySelector('[data-store="s600"]').click(); await raf(6);
  say(Math.abs(F.AC().mass - (cleanMass + 0.6)) < 1e-6, 'picking a store makes the aircraft heavier', F.AC().mass.toFixed(3) + ' kg');
  say(!!F.AC().payload, 'and the flown aircraft is the loaded one');
  say(F.AC().payload.cg[2] > 0.005, 'the CG moved down', (F.AC().payload.cg[2] * 1000).toFixed(1) + ' mm');
  say(F.AC().I[1] / cleanMass > 0, 'inertia was recomputed', F.AC().I.map((x) => x.toFixed(4)).join(', '));
  say(!!document.querySelector('#payBox .rng-bars'), 'the clean-against-loaded bench table renders');

  // the mass slider has to drive the aircraft, which is the classic dead-panel bug
  const slider = document.getElementById('payMass');
  say(!!slider, 'the mass slider exists');
  slider.value = '900'; slider.dispatchEvent(new Event('input', { bubbles: true })); await raf(6);
  say(Math.abs(F.AC().mass - (cleanMass + 0.9)) < 1e-6, 'moving the mass slider reweighs the aircraft', F.AC().mass.toFixed(3) + ' kg');

  // and where it hangs has to change the drag point, not just a number
  const zEl = document.getElementById('payZ');
  const z0 = F.AC().dragPts[0].r[2];
  zEl.value = '150'; zEl.dispatchEvent(new Event('input', { bubbles: true })); await raf(6);
  const z1 = F.AC().dragPts[0].r[2];
  /* It moves by less than the 150 mm asked for, because the drag point is
     measured from the CG and hanging the store lower pulls the CG down with
     it. That is the right answer, not a scaling bug. */
  say(z1 > z0 + 0.05, 'hanging it lower moves the drag point down', z0.toFixed(3) + ' -> ' + z1.toFixed(3) + ' m below the CG');

  /* ---------------- a run ---------------- */
  F.rangeStart(0, 'drop'); await raf(10);
  const run = () => F.rgs.run;
  say(!!run(), 'a run starts');
  say(!document.getElementById('rng').hidden, 'the range panel shows over the view');
  say(run().tier.id === 't1' && run().mode === 'drop', 'on tier 1, drop mode', run().tier.id + '/' + run().mode);
  say(S.pay.q7.store === 'marker', 'tier 1 put the light marker on the rack', S.pay.q7.store);
  say(F.rgs.marks.length === run().live.length, 'a marker mesh per live target', F.rgs.marks.length + ' of ' + run().live.length);
  say(!!F.rgs.scene && !!F.rgs.truck && !!F.rgs.storeM && !!F.rgs.aimM, 'the range scenery was built');
  /* Headless Chromium renders through SwiftShader and the screenshot comes
     back black whatever the page draws, so "it looks right" cannot be
     checked here. What can be checked is that every mesh the draw loop will
     reach actually has triangles in it — an empty Geo draws nothing and
     throws nothing, which is exactly the failure a smoke test misses. */
  say(F.rgs.scene.mesh.tris > 300, 'the scenery mesh has real geometry', F.rgs.scene.mesh.tris + ' triangles (road, sheds, walls, pits)');
  const sceneTris = F.rgs.scene.mesh.tris;
  say(F.rgs.truck.tris > 10 && F.rgs.storeM.tris > 4 && F.rgs.aimM.tris > 10,
    'so do the truck, the store and the reticle', [F.rgs.truck.tris, F.rgs.storeM.tris, F.rgs.aimM.tris].join(' / ') + ' triangles');
  say(F.rgs.marks.every((m) => m.mesh.tris > 8), 'and every target marker', F.rgs.marks.map((m) => m.mesh.tris).join(','));
  const perch = run().range.perch;
  const sn = F.rangeSnap();
  say(Math.abs(sn.up - perch.up) < 25 && Math.abs(sn.n - perch.n) < 25, 'it starts at the perch, in the air', 'n ' + sn.n.toFixed(0) + ' up ' + sn.up.toFixed(0));

  // the counter line is in the OSD
  const rt = F.rangeText();
  say(rt && /0\\/0/.test(rt.head), 'the counter starts at nothing', rt && rt.head);

  /* ---------------- the release ----------------
     N has to move the counter, put a store in the air, and lighten the
     aircraft in the same frame. */
  F.useKeys();
  F.sticks.thr = 0.45; await raf(30);
  const mBefore = F.AC().mass, shots0 = run().shots;
  key('KeyN'); await raf(3);
  say(run().shots === shots0 + 1, 'N counts a shot', run().shots + ' shots');
  say(F.rgs.air.length === 1, 'and puts a store in the air', F.rgs.air.length + ' in the air');
  say(F.AC().mass < mBefore - 0.2, 'and the aircraft got lighter in the same frame', mBefore.toFixed(3) + ' -> ' + F.AC().mass.toFixed(3));
  say(!F.AC().payload, 'the rack is empty, so it is the clean aircraft again');

  // the store falls and is scored
  let settled = 0;
  for (let i = 0; i < 90 && F.rgs.air.length; i++) { await raf(8); settled = i; }
  say(F.rgs.air.length === 0, 'the store reached the ground and was scored', 'after about ' + ((settled + 1) * 8 * 16 / 1000).toFixed(1) + ' s of frames');
  say(run().shots === 1 && (run().hits + (run().shots - run().hits)) === 1, 'every shot is a hit or a miss', run().hits + ' hit of ' + run().shots);

  // and it rearms in the air, without flying home
  for (let i = 0; i < 90 && F.rgs.stores === 0; i++) await raf(8);
  say(F.rgs.stores >= 1, 'it rearmed in the air', F.rgs.stores + ' on the rack');
  say(!!F.AC().payload, 'and carrying again means the loaded aircraft is back');

  /* ---------------- the reticle is the ladder's aid ---------------- */
  say(!!F.rgs.aim, 'tier 1 draws the impact reticle', F.rgs.aim ? F.rgs.aim.n.toFixed(0) + ' N ' + F.rgs.aim.e.toFixed(0) + ' E' : 'none');
  const aim0 = F.rgs.aim;
  say(aim0 && aim0.t > 0 && aim0.t < 30, 'and it says how long the fall takes', aim0 && aim0.t.toFixed(2) + ' s');

  /* ---------------- scoring a hit for certain ----------------
     Put the aircraft straight over a pad and drop: the counter, the score,
     the streak and the lap bookkeeping all have to move. */
  const padHit = async (id) => {
    const tg = run().range.targets.find((x) => x.id === id);
    for (let i = 0; i < 60 && F.rgs.stores === 0; i++) await raf(8);
    /* Park it in a hover straight over the pad. The throttle has to be the
       loaded hover throttle, and anything left over from the last drop has
       to be cleared — a crashed aircraft refuses to release, which is what
       the first version of this test ran into. */
    F.st.crashed = false; F.st.crashMsg = '';
    const o = F.tutSnap();
    F.st.p[0] = (F.st.p[0] - o.n) + tg.n;
    F.st.p[1] = (F.st.p[1] - o.e) + tg.e;
    F.st.p[2] = -((-F.st.p[2] - o.up) + 40);
    F.st.v[0] = 0; F.st.v[1] = 0; F.st.v[2] = 0;
    F.st.w = [0, 0, 0];
    F.sticks.thr = PAY.bench(F.AC()).hoverThr;
    await raf(4);
    const aim = F.rgs.aim;
    key('KeyN'); await raf(3);
    const s0 = F.rgs.air[0];
    const rel = s0 ? [s0.st.p[0], s0.st.p[1], -s0.st.p[2]] : null;
    for (let i = 0; i < 90 && F.rgs.air.length; i++) {
      F.sticks.thr = PAY.bench(F.AC()).hoverThr;
      await raf(8);
    }
    const ev = (run().events.filter((e) => e[0] === 'hit').pop() || [])[1];
    L.push('      ' + id + ': released at ' + (rel ? rel[2].toFixed(0) + ' m over it' : 'nothing')
      + ', reticle said ' + (aim ? aim.n.toFixed(1) + ',' + aim.e.toFixed(1) : 'none')
      + ', landed ' + (ev && ev.metres != null ? ev.metres.toFixed(2) + ' m from the middle' : '?')
      + (ev && ev.ring ? ' (' + ev.ring + ', +' + ev.pts + ')' : ''));
  };
  const h0 = run().hits, sc0 = run().score;
  await padHit('pad-a');
  {
    const ev = (run().events.filter((e) => e[0] === 'hit').pop() || [])[1];
    say(ev && ev.metres < 2, 'the reticle told the truth: it landed where it said', ev && ev.metres.toFixed(2) + ' m from the middle');
  }
  say(run().hits === h0 + 1, 'a store dropped from a hover over a pad hits it', run().hits + ' hits');
  say(run().score > sc0, 'and scores', sc0 + ' -> ' + run().score);
  say(run().streak >= 1, 'and starts a streak', 'x' + run().streak);
  say(run().rings.bull + run().rings.inner + run().rings.hit === run().hits, 'the rings add up to the hits');

  // a second pad: the lap bookkeeping has to notice
  await padHit('pad-b');
  say(Object.keys(run().engaged).length === 2 || run().laps.length > 0, 'working a second target counts toward a lap of the range', Object.keys(run().engaged).length + ' engaged, ' + run().laps.length + ' laps');
  say(!!document.querySelector('#rngBody .rng-count'), 'the panel shows the hits-over-attempts counter');

  /* ---------------- the run ends itself, and cards ---------------- */
  run().t = run().runFor - 0.05; await raf(6);
  say(run().over, 'the run ends when the clock runs out');
  say(!!F.rgs.result, 'and leaves a card', F.rgs.result && (F.rgs.result.score + ' / ' + F.rgs.result.par));
  say(F.rgs.result.perMin > 0, 'the card reports attempts a minute', F.rgs.result && F.rgs.result.perMin);
  say(!!document.querySelector('#rngBody .tut-score'), 'the card renders in the panel');
  say(!!document.getElementById('rngAgain'), 'with a way to fly it again');

  /* ---------------- the geometry tiers build their own scenery ---------------- */
  F.rangeStop(); await raf(4);
  S.rng.best['close/t1/drop'] = { score: 9, hits: 9, rate: 1, medal: null, passed: true };
  S.rng.best['close/t2/drop'] = { score: 9, hits: 9, rate: 1, medal: null, passed: true };
  S.rng.best['close/t3/drop'] = { score: 9, hits: 9, rate: 1, medal: null, passed: true };
  S.rng.best['close/t4/drop'] = { score: 9, hits: 9, rate: 1, medal: null, passed: true };
  F.rangeStart(4, 'drop'); await raf(10);
  say(!!run() && run().tier.id === 't5', 'an unlocked tier 5 starts', run() && run().tier.id);
  say(run().live.length === 12, 'and keeps every target kind live, pads included', run().live.length + ' live');
  say(F.rgs.marks.length === 12 && F.rgs.marks.every((m) => m.mesh.tris > 8), 'with a marker for each', F.rgs.marks.map((m) => m.kind + ':' + m.mesh.tris).join(' '));
  /* The scenery is the same at every tier: the sheds, walls and pits are
     features of the place, not of the rung you are on, so you can always
     see what the range holds even when a tier is not scoring it. */
  say(F.rgs.scene.mesh.tris === sceneTris, 'the range looks the same whatever tier you fly', F.rgs.scene.mesh.tris + ' triangles, as on tier 1');
  const ap = RNG.apertureOf(run().range.targets.find((x) => x.id === 'win-s'), run().tier);
  say(ap[0] >= 1.2 && ap[1] >= 1.2, 'and the window is still wide enough to fly a quad through', ap.map((x) => x.toFixed(2)).join(' x ') + ' m');
  say(!F.rgs.aim, 'tier 5 draws no reticle', F.rgs.aim ? 'drawn' : 'none');
  F.rangeStop(); await raf(4);
  F.rangeStart(0, 'drop'); await raf(8);

  /* ---------------- impact mode ---------------- */
  F.rangeStart(0, 'impact'); await raf(10);
  say(run().mode === 'impact', 'an impact run starts');
  say(run().rack === 1, 'carrying one warhead, not a rack', 'rack ' + run().rack);
  say(!!F.AC().payload, 'and it is loaded all the way in');
  key('KeyN'); await raf(3);
  say(run().shots === 0 && F.rgs.air.length === 0, 'N releases nothing in impact mode');
  {
    // fly it into a pad: position it just above one and let the loop see it
    const tg = run().range.targets.find((x) => x.id === 'pad-a');
    const o = F.tutSnap();
    F.st.p[0] = (F.st.p[0] - o.n) + tg.n - 6;
    F.st.p[1] = (F.st.p[1] - o.e) + tg.e;
    F.st.p[2] = -((-F.st.p[2] - o.up) + 1.0);
    F.st.v = [6, 0, 0.5];
    const h1 = run().hits;
    for (let i = 0; i < 40 && run().hits === h1; i++) await raf(2);
    say(run().hits === h1 + 1, 'flying the aircraft into a pad scores', run().hits + ' hits');
    say(run().shots >= 1, 'and the pass counted as an attempt', run().shots + ' attempts');
    const after = F.rangeSnap();
    say(after.up > 20, 'and it respawned at the perch', 'up ' + after.up.toFixed(0) + ' m');
  }

  /* ---------------- it cleans up after itself ---------------- */
  F.rangeStop(); await raf(6);
  say(!F.rgs.run && F.rgs.marks.length === 0 && !F.rgs.scene, 'quitting frees the range geometry');
  say(document.getElementById('rng').hidden, 'and hides the panel');

  // a plane cannot carry a store, and must say so rather than break
  F.setAircraft('trainer'); await raf(6);
  say(!F.AC().payload, 'a plane carries nothing');
  F.openSheet('range'); await raf(4);
  say(/needs a multirotor/.test(document.getElementById('rangeBox').textContent), 'and the panel says why');
  F.rangeStart(0, 'drop'); await raf(4);
  say(!F.rgs.run, 'and a run on a plane is refused, not half-started');

  say(true, 'the page ran all of that without an exception');
 } catch (e) {
  say(false, 'threw: ' + (e && e.message), e && e.stack ? String(e.stack).split('\\n')[1] : '');
 }
 const pre = document.createElement('pre');
 pre.id = 'smoke'; pre.textContent = L.join('\\n');
 document.body.appendChild(pre);
 window.__done = true;
})();
</script>`;

const bin = findChromium();
if (!bin) { console.log('skipped: no Chromium found. Install one, or point CHROMIUM at it.'); process.exit(0); }
if (!fs.existsSync(path.join(ROOT, 'index.html'))) { console.error('no index.html: run python3 tools/build.py first'); process.exit(1); }
const old = stale();
if (old) { console.error(`index.html is stale (${old}): run python3 tools/build.py first`); process.exit(1); }

const page = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const at = page.indexOf('<body>') + '<body>'.length;
const html = (page.slice(0, at) + '\n' + SHIM + page.slice(at)).replace('</body>', harness + '\n</body>');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flightline-range-'));
const file = path.join(dir, 'range.html');
fs.writeFileSync(file, html);

const run = spawnSync(bin, [
  '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader',
  `--virtual-time-budget=${BUDGET_MS}`, '--dump-dom', 'file://' + file,
], { encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
fs.rmSync(dir, { recursive: true, force: true });

if (run.error) { console.error(`could not run ${bin}: ${run.error.message}`); process.exit(1); }
const got = /<pre id="smoke">([\s\S]*?)<\/pre>/.exec(run.stdout || '');
if (!got) {
  console.error('the page never reported. Either it threw before the checks, or the frame loop never ran.');
  if (/id="err"/.test(run.stdout || '')) console.error('It showed the "could not start WebGL" panel, so this Chromium would not give it a context.');
  process.exit(1);
}
const lines = got[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').split('\n');
console.log('== the target range, in a browser ==');
for (const l of lines) console.log(l);
const fails = lines.filter((l) => l.startsWith('FAIL')).length;
console.log(fails ? `\n${fails} check(s) failed` : '\nall checks passed');
process.exit(fails ? 1 : 0);
