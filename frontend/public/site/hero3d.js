/* Hero washer in real 3D (WebGL). Drag it with mouse or finger to spin and flip it any way;
   it keeps a little momentum, then glides back to its resting pose. Follows the seven
   finishing steps and the finish colour picked on the page. Without WebGL the flat
   drawing stays, so nothing breaks. */
(function () {
  var art = document.getElementById('hero-art'), part = document.getElementById('hero-part');
  if (!art || !part) return;
  var canvas = document.createElement('canvas');
  canvas.className = 'hero-gl';
  canvas.setAttribute('aria-hidden', 'true');
  var gl = canvas.getContext('webgl', { antialias: true, alpha: true, premultipliedAlpha: true }) ||
           canvas.getContext('experimental-webgl', { antialias: true, alpha: true });
  if (!gl) return;
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)');

  /* ---------- geometry: the washer's cross-section turned around its axis ---------- */
  var R = 1, r = 0.44, h = 0.155, c = 0.035, N = 160;
  var S = Math.SQRT1_2;
  var prof = [ // [radius, y] -> [radius, y], outward normal [nr, ny]
    [R, -h + c, R, h - c, 1, 0], [R, h - c, R - c, h, S, S], [R - c, h, r + c, h, 0, 1], [r + c, h, r, h - c, -S, S],
    [r, h - c, r, -h + c, -1, 0], [r, -h + c, r + c, -h, -S, -S], [r + c, -h, R - c, -h, 0, -1], [R - c, -h, R, -h + c, S, -S]
  ];
  var pos = [], nor = [], idx = [];
  prof.forEach(function (s) {
    var base = pos.length / 3;
    for (var i = 0; i <= N; i++) {
      var a = i / N * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      pos.push(s[0] * ca, s[1], s[0] * sa, s[2] * ca, s[3], s[2] * sa);
      nor.push(s[4] * ca, s[5], s[4] * sa, s[4] * ca, s[5], s[4] * sa);
      if (i < N) { var k = base + i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
  });

  /* ---------- shaders: brushed-metal look from a soft studio light ---------- */
  var VS = [
    'attribute vec3 aPos; attribute vec3 aNor;',
    'uniform mat3 uRot; uniform vec2 uScale; uniform vec2 uOff; uniform float uDist;',
    'varying vec3 vN; varying vec3 vObj; varying float vY; varying vec2 vW;',
    'void main(){ vec3 w = uRot * aPos; vN = uRot * aNor; vObj = aPos; vW = w.xy;',
    ' float k = uDist / (uDist - w.z); vec2 p = w.xy * k * uScale + uOff; vY = p.y;',
    ' gl_Position = vec4(p, -w.z * 0.3, 1.0); }'
  ].join('\n');
  var FS = [
    'precision mediump float;',
    'varying vec3 vN; varying vec3 vObj; varying float vY; varying vec2 vW;',
    'uniform vec3 rawL, rawM, rawD, znL, znM, znD, fnL, fnM, fnD;',
    'uniform float uOil, uRust, uDark, uPlate, uFin, uSeal, uDry, uScan, uGloss;',
    'float hash(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }',
    'float noise(vec3 x){ vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);',
    ' return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),',
    '  mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z); }',
    'vec3 metal(vec3 L, vec3 M, vec3 D, float t){ return t < 0.5 ? mix(D, M, t * 2.0) : mix(M, L, (t - 0.5) * 2.0); }',
    'void main(){',
    ' vec3 n = normalize(vN); if (!gl_FrontFacing) n = -n;',
    ' vec3 rf = reflect(vec3(0.0, 0.0, -1.0), n);',
    ' vec2 e = rf.xy + vW * 0.45;',
    ' float band = exp(-pow((e.x * 0.8 + e.y * 0.6 - 0.15) * 2.6, 2.0));',
    ' float band2 = exp(-pow((e.x * 0.8 + e.y * 0.6 + 0.85) * 3.5, 2.0)) * 0.45;',
    ' float t = clamp(0.22 + 0.22 * e.y + 0.62 * band + band2, 0.08, 0.97);',
    ' float plate = smoothstep(vObj.x - 0.12, vObj.x + 0.12, uPlate * 2.6 - 1.3);',
    ' float fin = smoothstep(0.08, -0.08, length(vObj.xz) - uFin * 1.25);',
    ' vec3 col = metal(rawL, rawM, rawD, t) * (1.0 - 0.18 * uDark);',
    ' float rs = smoothstep(0.66, 0.8, noise(vObj * 4.0 + 7.0) * 0.75 + noise(vObj * 13.0) * 0.25) * uRust;',
    ' col = mix(col, mix(vec3(0.36, 0.19, 0.1), vec3(0.55, 0.29, 0.14), noise(vObj * 17.0)) * (0.75 + 0.35 * t), rs * 0.85);',
    ' float oil = smoothstep(0.45, 0.7, noise(vObj * 1.8 + 3.0)) * uOil;',
    ' col = mix(col, col * vec3(0.55, 0.55, 0.42), oil * 0.7);',
    ' col = mix(col, metal(znL, znM, znD, t), plate);',
    ' col = mix(col, metal(fnL, fnM, fnD, t), fin);',
    ' vec3 Ld = normalize(vec3(-0.45, 0.75, 0.6));',
    ' float spec = pow(max(dot(rf, Ld), 0.0), 48.0) * (0.18 + 0.3 * uGloss) * (1.0 - rs);',
    ' col = col * (0.78 + 0.2 * max(dot(n, Ld), 0.0) + 0.12 * max(-n.y, 0.0)) + spec;',
    ' col += vec3(1.0) * 0.55 * exp(-pow((vObj.x - (uSeal * 3.0 - 1.5)) * 5.0, 2.0)) * step(0.001, uSeal) * step(uSeal, 0.999);',
    ' col = mix(col, col * vec3(1.06, 1.0, 0.92), uDry);',
    ' col = mix(col, vec3(0.25, 0.68, 0.48), 0.55 * exp(-pow((vY - uScan) * 9.0, 2.0)) * step(-1.5, uScan));',
    ' gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0); }'
  ].join('\n');
  function sh(type, src) { var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
  var prog;
  try {
    prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog); if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  } catch (e) { return; } // keep the flat drawing
  gl.useProgram(prog);
  function buf(data, target, Type) { var b = gl.createBuffer(); gl.bindBuffer(target, b); gl.bufferData(target, new Type(data), gl.STATIC_DRAW); return b; }
  var bp = buf(pos, gl.ARRAY_BUFFER, Float32Array), bn = buf(nor, gl.ARRAY_BUFFER, Float32Array);
  buf(idx, gl.ELEMENT_ARRAY_BUFFER, Uint16Array);
  var aPos = gl.getAttribLocation(prog, 'aPos'), aNor = gl.getAttribLocation(prog, 'aNor');
  gl.bindBuffer(gl.ARRAY_BUFFER, bp); gl.enableVertexAttribArray(aPos); gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, bn); gl.enableVertexAttribArray(aNor); gl.vertexAttribPointer(aNor, 3, gl.FLOAT, false, 0, 0);
  var U = {}; ['uRot', 'uScale', 'uOff', 'uDist', 'rawL', 'rawM', 'rawD', 'znL', 'znM', 'znD', 'fnL', 'fnM', 'fnD',
    'uOil', 'uRust', 'uDark', 'uPlate', 'uFin', 'uSeal', 'uDry', 'uScan', 'uGloss'].forEach(function (n) { U[n] = gl.getUniformLocation(prog, n); });
  gl.enable(gl.DEPTH_TEST); gl.clearColor(0, 0, 0, 0);

  /* ---------- colours: same palettes as the drawing ---------- */
  function hex(s) { return [parseInt(s.substr(1, 2), 16) / 255, parseInt(s.substr(3, 2), 16) / 255, parseInt(s.substr(5, 2), 16) / 255]; }
  var PAL = { raw: ['#a2aaa5', '#686e6b', '#2d3732'], zinc: ['#fafdf8', '#b6c0b7', '#5e7066'],
    silver: ['#f3f7ff', '#a6b6cc', '#4f607a'], yellow: ['#fff3bb', '#ccb16a', '#796533'], black: ['#9ca49c', '#46544a', '#101c17'] };
  function setPal(pre, p) { gl.uniform3fv(U[pre + 'L'], hex(p[0])); gl.uniform3fv(U[pre + 'M'], hex(p[1])); gl.uniform3fv(U[pre + 'D'], hex(p[2])); }
  setPal('raw', PAL.raw); setPal('zn', PAL.zinc);
  var finishEl = document.getElementById('hero-finish-layer');
  function finish() { var k = ['yellow', 'black'].filter(function (c) { return finishEl && finishEl.classList.contains(c); })[0] || 'silver'; setPal('fn', PAL[k]); need(); }
  finish();
  if (finishEl) new MutationObserver(finish).observe(finishEl, { attributes: true, attributeFilter: ['class'] });

  /* ---------- the finishing steps, eased toward each step's look ---------- */
  var st = { oil: 1, rust: 1, dark: 1, plate: 0, fin: 0, seal: 0, dry: 0, scan: -2, gloss: 0 }, prevStep = -1, sealT = 0, scanT = 0;
  function targets(step) {
    return { oil: step === 0 ? 0.35 : step > 0 ? 0 : 1, rust: step >= 1 ? 0 : 1, dark: step >= 1 ? 0 : 1,
      plate: step >= 2 ? 1 : 0, fin: step >= 3 ? 1 : 0, dry: step === 5 ? 1 : 0, gloss: step >= 4 ? 1 : 0 };
  }
  function stepNow() { return art.classList.contains('is-static') ? 6 : (+art.dataset.step || 0); }
  function syncStep(snap) {
    var s = stepNow();
    if (s < prevStep || snap) { var t = targets(s); for (var k in t) st[k] = t[k]; }
    if (s === 4 && prevStep !== 4) sealT = 0.0001;
    if (s === 6 && prevStep !== 6 && !snap) scanT = 0.0001;
    prevStep = s; need();
  }
  new MutationObserver(function () { syncStep(false); }).observe(art, { attributes: true, attributeFilter: ['data-step', 'class'] });

  /* ---------- rotation: quaternions so it can turn any way without flipping wrongly ---------- */
  function qmul(a, b) { return [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]]; }
  function qaxis(x, y, z, ang) { var s = Math.sin(ang / 2); return [x * s, y * s, z * s, Math.cos(ang / 2)]; }
  function qnorm(q) { var l = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]; }
  function qslerpId(q, t) { // move q toward "no rotation" by fraction t, the short way round
    var w = q[3] < 0 ? -1 : 1; return qnorm([q[0] * (1 - t), q[1] * (1 - t), q[2] * (1 - t), q[3] * (1 - t) + w * t]); }
  function qmat(q) { var x = q[0], y = q[1], z = q[2], w = q[3];
    return [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w),
      2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)]; }
  var REST = qmul(qaxis(0, 0, 1, 23 * Math.PI / 180), qaxis(1, 0, 0, 36.9 * Math.PI / 180));
  var q = [0, 0, 0, 1], w = [0, 0, 0], drag = null, idleT = 0, pend = [0, 0], samples = [];

  /* ---------- sizing: match the drawing it replaces ---------- */
  var W = 0, H = 0, dpr = 1;
  function resize() {
    var b = part.getBoundingClientRect(); dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = b.width; H = b.height; canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    gl.viewport(0, 0, canvas.width, canvas.height); need();
  }

  /* ---------- drawing loop: runs only while something moves and the washer is on screen ---------- */
  var raf = 0, last = 0, visible = true, t0 = performance.now();
  function need() { if (!raf && visible && !document.hidden) raf = requestAnimationFrame(frame); }
  function approach(k, to, rate, dt) { st[k] += (to - st[k]) * (1 - Math.exp(-rate * dt)); }
  function frame(now) {
    raf = 0; var dt = Math.min(0.05, last ? (now - last) / 1000 : 0.016); last = now;
    var moving = false, still = reduce.matches;
    // pointer input gathered since the last frame
    if (pend[0] || pend[1]) {
      var ax = pend[1], ay = pend[0], ang = Math.hypot(ax, ay) * 0.0105;
      if (ang) q = qnorm(qmul(qaxis(ax / Math.hypot(ax, ay), ay / Math.hypot(ax, ay), 0, ang), q));
      pend = [0, 0]; moving = true;
    }
    if (!drag) {
      var sp = Math.hypot(w[0], w[1], w[2]);
      if (sp > 0.02 && !still) {
        q = qnorm(qmul(qaxis(w[0] / sp, w[1] / sp, w[2] / sp, sp * dt), q));
        var f = Math.exp(-dt * 1.6); w = [w[0] * f, w[1] * f, w[2] * f]; idleT = 0; moving = true;
      } else {
        w = [0, 0, 0]; idleT += dt;
        if (idleT > 0.6 && 1 - Math.abs(q[3]) > 1e-5) { q = qslerpId(q, 1 - Math.exp(-dt * 3.2)); moving = true; }
      }
    }
    // the finishing steps
    var t = targets(prevStep < 0 ? 0 : prevStep);
    for (var k in t) { var from = st[k]; approach(k, t[k], k === 'plate' || k === 'fin' ? 3.2 : 2.4, dt); if (Math.abs(st[k] - from) > 1e-4) moving = true; }
    if (sealT) { sealT += dt / 1.4; if (sealT >= 1) sealT = 0; moving = true; }
    if (scanT) { scanT += dt / 1.3; if (scanT >= 1) scanT = 0; moving = true; }
    // a gentle float while on screen
    var tt = (now - t0) / 1000, fl = still ? [0, 0, 0, 1] : qmul(qaxis(1, 0, 0, Math.cos(tt * 0.9) * 0.035), qaxis(0, 1, 0, Math.sin(tt * 0.7) * 0.05));
    var bob = still ? 0 : Math.sin(tt * 1.1) * 6;
    var m = qmat(qmul(qmul(fl, q), REST));
    var s = Math.min(W / 640, H / 460) * 255;
    gl.uniformMatrix3fv(U.uRot, false, m);
    gl.uniform2f(U.uScale, s / (W / 2) * 0.86, s / (H / 2) * 0.86);
    gl.uniform2f(U.uOff, 0, (-14 - bob) / (H / 2));
    gl.uniform1f(U.uDist, 6.0);
    gl.uniform1f(U.uOil, st.oil); gl.uniform1f(U.uRust, st.rust); gl.uniform1f(U.uDark, st.dark);
    gl.uniform1f(U.uPlate, st.plate); gl.uniform1f(U.uFin, st.fin); gl.uniform1f(U.uDry, st.dry); gl.uniform1f(U.uGloss, st.gloss);
    gl.uniform1f(U.uSeal, sealT); gl.uniform1f(U.uScan, scanT ? 1.1 - scanT * 2.2 : -2.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_SHORT, 0);
    if ((moving || !still) && visible && !document.hidden) raf = requestAnimationFrame(frame); else last = 0;
  }

  /* ---------- input: mouse, finger, keyboard ---------- */
  part.addEventListener('pointerdown', function (e) {
    if (e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY }; samples = [{ x: e.clientX, y: e.clientY, t: performance.now() }]; w = [0, 0, 0]; idleT = 0;
    part.setPointerCapture(e.pointerId); part.classList.add('grabbing'); need();
  });
  part.addEventListener('pointermove', function (e) {
    if (!drag) return;
    var evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e]; if (!evs.length) evs = [e];
    evs.forEach(function (ev) { pend[0] += ev.clientX - drag.x; pend[1] += ev.clientY - drag.y; drag.x = ev.clientX; drag.y = ev.clientY; });
    var now = performance.now(); samples.push({ x: e.clientX, y: e.clientY, t: now });
    while (samples.length > 2 && now - samples[0].t > 80) samples.shift();
    need();
  });
  function release(e) {
    if (!drag) return; drag = null; part.classList.remove('grabbing'); idleT = 0;
    var a = samples[0], b = samples[samples.length - 1], dt = (b.t - a.t) / 1000;
    if (dt > 0.008 && performance.now() - b.t < 80 && !reduce.matches) {
      var vx = (b.x - a.x) / dt, vy = (b.y - a.y) / dt, sp = Math.min(Math.hypot(vx, vy) * 0.0105, 14);
      var l = Math.hypot(vx, vy) || 1; w = [vy / l * sp, vx / l * sp, 0];
    }
    try { part.releasePointerCapture(e.pointerId); } catch (_) {}
    need();
  }
  part.addEventListener('pointerup', release); part.addEventListener('pointercancel', release);
  part.addEventListener('keydown', function (e) {
    var k = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[e.key];
    if (!k) return; e.preventDefault(); e.stopImmediatePropagation();
    w = [w[0] + k[0] * 4, w[1] + k[1] * 4, 0]; idleT = 0; need();
  });

  /* ---------- switch over from the flat drawing ---------- */
  part.insertBefore(canvas, part.firstChild);
  art.classList.add('gl-on');
  canvas.addEventListener('webglcontextlost', function (e) { e.preventDefault(); art.classList.remove('gl-on'); canvas.remove(); cancelAnimationFrame(raf); });
  if ('ResizeObserver' in window) new ResizeObserver(resize).observe(part); else window.addEventListener('resize', resize);
  if ('IntersectionObserver' in window) new IntersectionObserver(function (es) { visible = es[0].isIntersecting; need(); }).observe(part);
  document.addEventListener('visibilitychange', need);
  reduce.addEventListener && reduce.addEventListener('change', need);
  resize(); syncStep(true);
})();
