/* DROPs renderer — the living water of Bit's window: one large drop is the project, every problem is a small drop beside it. */
'use strict';

window.BitWater = (() => {
  // Where a small drop may float around the large one, as angles. What does not fit here stands in the list.
  const PLACES = [-.62, 3.76, -.05, 3.19, .36, 2.78], SLOTS = PLACES.length + 1;
  const VERT = 'attribute vec2 a; void main() { gl_Position = vec4(a, 0., 1.); }';
  // Every drop is a real solid of water: distances in pixels, melted together where they touch.
  const FRAG = `precision highp float; uniform vec2 size; uniform float time, glow, stir, ice, scan; uniform vec3 paper; uniform vec4 b[${SLOTS}]; uniform float tone[${SLOTS}];
vec3 rnd(vec3 c) { return fract(sin(vec3(dot(c, vec3(12.7, 31.1, 7.4)), dot(c, vec3(26.9, 18.3, 24.6)), dot(c, vec3(11.3, 27.1, 12.4)))) * 4375.85); }
float smin(float a, float c, float k) { float h = max(k - abs(a - c), 0.) / k; return min(a, c) - h * h * k * .25; }
float drop(vec2 p, float r) { p.x = abs(p.x); float r2 = r * .07, h = r * 1.62, q = (r - r2) / max(h, .001), a = sqrt(1. - q * q), k = dot(p, vec2(-q, a)); if (k < 0.) return length(p) - r; if (k > a * h) return length(p - vec2(0., h)) - r2; return dot(p, vec2(a, q)) - r; }
float wob(vec3 q, float r, float s) { q /= r; return r * .016 * (sin(q.x * 3.1 + time * 1.1 + s) * sin(q.y * 2.7 - time * .9) + .7 * sin(q.z * 3.3 + q.y * 2.1 + time * 1.4 + s)) * (1. + stir * 4.); }
float map(vec3 p) { vec3 q = vec3(p.xy - b[0].xy, p.z); float d = drop(vec2(length(q.xz), -q.y), b[0].z) + wob(q, b[0].z, 0.);
  for (int i = 1; i < ${SLOTS}; i++) { if (b[i].z > .5) { vec3 e = vec3(p.xy - b[i].xy, p.z); d = smin(d, length(e) - b[i].z + wob(e, b[i].z, float(i) * 2.), b[0].z * .42 + .1); } } return d; }
vec3 water(float t) { vec3 deep = vec3(.17, .39, .82), c = t < .5 ? deep : t < 2. ? mix(vec3(.46, .69, .98), deep, t - 1.) : mix(deep, vec3(.86, .27, .23), t - 2.); return mix(c, vec3(dot(c, vec3(.3, .5, .2))) * vec3(.82, .95, 1.08) + .1, ice * .88); }
void main() { vec2 p = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y); float R = b[0].z, w = 0., rr = 0., heat = 0., night = step(paper.r, .5); vec3 tint = vec3(0.);
  float far = length(p - b[0].xy + vec2(0., R * .3)); vec3 col = mix(paper, vec3(.2, .46, 1.), exp(-far * far / (R * R * 5.2)) * (.21 + glow * .35) * (1. - ice * .75) * mix(.6, 1., night));
  for (int i = 0; i < ${SLOTS}; i++) { if (b[i].z > .5) { float e = i == 0 ? drop(vec2(p.x - b[0].x, b[0].y - p.y), R) : length(p - b[i].xy) - b[i].z, k = exp(-max(e + b[i].z * .4, 0.) / (R * .11)) + .0001; tint += water(tone[i]) * k; rr += b[i].z * k; heat += b[i].w * k; w += k; } }
  tint /= w; rr /= w; heat /= w; float d = map(vec3(p, 0.)); col = mix(col, tint, exp(-max(d, 0.) / (rr * .5)) * (.10 + .24 * heat));
  if (d < R * .06) { float z = R * 1.25, m = 0., near = 1e5; for (int i = 0; i < 56; i++) { m = map(vec3(p, z)); near = min(near, m); if (m < .12 || z < -R * .3) break; z -= m * .86; }
    float edge = 1. - smoothstep(0., 1.3, near); if (edge > 0.) { vec3 P = vec3(p, z); vec2 e = vec2(max(1., R * .012), 0.); vec3 n = normalize(vec3(map(P + e.xyy) - map(P - e.xyy), map(P + e.yxy) - map(P - e.yxy), map(P + e.yyx) - map(P - e.yyx)) + 1e-5); n.z = clamp(n.z, 0., 1.);
      float crack = 0., frost = 0.; if (ice > .01) { vec3 v = vec3(p - b[0].xy, z) / R * .95 + 7.3, id; v += .16 * sin(v.yzx * 5.) + .06 * sin(v.zxy * 13.); float d1 = 9., d2 = 9.; for (int i = -1; i < 2; i++) for (int j = -1; j < 2; j++) for (int l = -1; l < 2; l++) { vec3 c0 = floor(v) + vec3(float(i), float(j), float(l)), h = rnd(c0); float dd = length(c0 + h - v); if (dd < d1) { d2 = d1; d1 = dd; id = h; } else d2 = min(d2, dd); }
        n = normalize(n + (id - .5) * .3 * ice); crack = exp(-(d2 - d1) * 95.) * ice * smoothstep(.35, .95, .5 + .5 * sin(v.x * 4. + v.y * 6. + v.z * 3.)); frost = ice * (.5 + .5 * sin(v.x * 9. + sin(v.y * 13.) * 2.) * sin(v.y * 11. + sin(v.z * 8.) * 2.)); }
      vec2 s = (p - b[0].xy) / R; float cur = sin(s.x * 4. + sin(s.y * 3. + time * .7) * 1.6 + time * .4) * sin(s.y * 5. - time * .5 + s.x * 2.), lit = dot(n, normalize(vec3(-.5, -.62, .62)));
      vec3 c = mix(tint * vec3(.09, .1, .2), tint, smoothstep(-.15, 1.02, lit)); c = mix(c, vec3(.74, .87, 1.) * (.55 + tint * .6), pow(max(lit, 0.), 7.) * .8); c += tint * vec3(.7, .95, 1.1) * pow(max(dot(n, normalize(vec3(.42, .72, .38))), 0.), 5.) * .62; c += tint * cur * .06 * n.z; c += tint * heat * .4;
      c += vec3(.72, .85, 1.) * pow(1. - n.z, 2.6) * (.2 + .42 * smoothstep(.2, -1., n.y)); c += vec3(1.) * pow(max(dot(n, normalize(vec3(-.42, -.58, .95))), 0.), 220.) * .9; c += tint * .35 * smoothstep(.15, .9, s.y) * (1. - n.z);
      c += vec3(.62, .8, .95) * crack * .42 + vec3(.5, .66, .8) * frost * (.09 + .22 * smoothstep(.3, 1.1, s.y) + .2 * pow(1. - n.z, 2.));
      float band = s.y - scan + .05 * sin(s.x * 5. + time * 3.); c += vec3(.55, .8, 1.) * (exp(-band * band * 90.) * .95 + exp(-max(-band, 0.) * 3.) * step(band, 0.) * .16) * step(-1.9, scan) * step(scan, 1.6); col = mix(col, c, edge); } }
  col += (fract(sin(dot(p, vec2(12.99, 78.23))) * 43758.5) - .5) / 255.; gl_FragColor = vec4(col, 1.); }`;

  /** Draws with the graphics card. Null when there is none, or when it cannot run the program. */
  function card(canvas) {
    const gl = canvas.getContext('webgl', { alpha: false, antialias: false });
    if (!gl) return null;
    const prog = gl.createProgram();
    for (const [type, text] of /** @type {[number, string][]} */ ([[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]])) { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(prog, s); }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(prog, 'a');
    gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    const at = Object.fromEntries(['size', 'time', 'glow', 'stir', 'ice', 'scan', 'paper', 'b', 'tone'].map((n) => [n, gl.getUniformLocation(prog, n)]));
    const buf = new Float32Array(SLOTS * 4), tones = new Float32Array(SLOTS);
    return {
      draw(all, k, sea) {
        gl.viewport(0, 0, canvas.width, canvas.height);
        buf.fill(0); all.forEach((d, i) => { if (d) { buf.set([d.x * k, d.y * k, d.r * k, d.heat], i * 4); tones[i] = d.tv; } });
        gl.uniform2f(at.size, canvas.width, canvas.height); gl.uniform3fv(at.paper, sea.light ? [.961, .961, .969] : [0, 0, 0]);
        for (const n of ['time', 'glow', 'stir', 'ice', 'scan']) gl.uniform1f(at[n], sea[n]);
        gl.uniform4fv(at.b, buf); gl.uniform1fv(at.tone, tones); gl.drawArrays(gl.TRIANGLES, 0, 3);
      },
      end() { gl.getExtension('WEBGL_lose_context')?.loseContext(); },
    };
  }
  /** The same drops without a graphics card: flat pictures, no melting. */
  function brush(canvas) {
    const c = canvas.getContext('2d');
    if (!c) return null;
    const colours = ['#2b63d1', '#75b0fa', '#2b63d1', '#db453b'];
    return {
      draw(all, k, sea) {
        c.setTransform(k, 0, 0, k, 0, 0);
        c.fillStyle = sea.light ? '#f5f5f7' : '#000'; c.fillRect(0, 0, canvas.width / k, canvas.height / k);
        const m = all[0], g = c.createRadialGradient(m.x, m.y, 0, m.x, m.y, m.r * 3);
        g.addColorStop(0, 'rgba(51,117,255,.22)'); g.addColorStop(1, 'rgba(51,117,255,0)'); c.fillStyle = g; c.fillRect(0, 0, canvas.width / k, canvas.height / k);
        all.forEach((d, i) => {
          if (!d || d.r < .5) return;
          const base = sea.ice > .5 ? '#8ea6bf' : colours[Math.round(d.tv)], f = c.createRadialGradient(d.x - d.r * .4, d.y - d.r * .5, d.r * .05, d.x, d.y, d.r * 1.5);
          f.addColorStop(0, '#dcebff'); f.addColorStop(.3, base); f.addColorStop(1, i ? '#0b1a3d' : '#1d4298'); c.fillStyle = f; c.beginPath();
          if (i) c.arc(d.x, d.y, d.r, 0, 7);
          else { const s = Math.asin(1 / 1.62); c.arc(d.x, d.y, d.r, -s, Math.PI + s); c.lineTo(d.x, d.y - d.r * 1.62); c.closePath(); }
          c.fill();
        });
      },
      end() {},
    };
  }

  /**
   * items: { id, tone (1 ready, 2 at work, 3 needs you), want (is it there?), held (its fix is going in), el (its name, a button) }.
   * on.pick(item), on.pull(item) after it was pulled into the large drop, on.main() after a click on the large drop.
   */
  function open(canvas, on) {
    const calm = () => reducedChatMotion.matches;
    const sea = { time: 0, glow: 0, stir: 0, ice: 0, scan: 9, light: false }, main = { x: 0, y: 0, vx: 0, vy: 0, r: 0, tv: 0, heat: 0 };
    let items = [], slots = Array(PLACES.length).fill(null), W = 0, H = 0, R = 0, k = 1, most = 1.5, small = false, aside = false, picked = null, asleep = false, looking = false;
    let hand = null, over = null, last = 0, clock = 0, frame = 0, until = 0, slow = 0, seen = 0, stopped = false;
    let view = card(canvas);
    if (view) listen(); else view = fresh();
    function fresh() { const next = /** @type {HTMLCanvasElement} */ (canvas.cloneNode(false)); if (canvas.parentNode) canvas.replaceWith(next); canvas = next; listen(); return brush(canvas); }

    function size() {
      k = Math.min(most, window.devicePixelRatio || 1); W = canvas.clientWidth; H = canvas.clientHeight; small = W <= 860;
      canvas.width = Math.max(1, Math.round(W * k)); canvas.height = Math.max(1, Math.round(H * k));
      R = Math.min(H * .125, W * (small ? .12 : .1));
      for (const d of slots.slice(seats())) if (d) leave(d);
      seat(); on.sized?.();
      touch();
    }
    const goal = () => !aside ? { x: W / 2, y: H * .43, r: R } : small ? { x: W * .5, y: H * .2, r: R * .62 } : { x: W * .27, y: H * .52, r: R * 1.12 };
    function spot(d, t) {
      const m = goal(), a = picked && picked !== d ? 2.04 + d.slot * .44 : PLACES[d.slot], sway = calm() ? 0 : 1;
      if (d.held) return { x: main.x + Math.cos(a) * main.r * 1.22, y: main.y + Math.sin(a) * main.r * .7, r: R * .26 };
      if (picked === d) return small ? { x: m.x + m.r * 2.1, y: m.y - m.r * .2, r: R * .34 } : { x: m.x + m.r * 1.72, y: m.y - m.r * .62, r: R * .42 };
      const r = m.r * (aside ? 1.62 : small ? 2.5 : 2.45);
      const nx = m.x + Math.cos(a) * r * (small && !aside ? 1.02 : 1.12), ny = m.y - m.r * .15 + Math.sin(a) * r * .95;
      return { nx, ny, x: nx + Math.sin(t / 1900 + a * 3) * 7 * sway, y: ny + Math.cos(t / 1500 + a * 5) * 8 * sway, r: R * (aside ? .14 : .26) };
    }
    function pull(o, x, y, s, f, dt) {
      if (calm()) { o.x = x; o.y = y; o.vx = o.vy = 0; return; }
      o.vx = (o.vx + (x - o.x) * s * dt) * Math.pow(f, dt); o.vy = (o.vy + (y - o.y) * s * dt) * Math.pow(f, dt); o.x += o.vx * dt; o.y += o.vy * dt;
    }
    const ease = (from, to, by, dt) => calm() ? to : from + (to - from) * Math.min(1, by * dt);
    const seats = () => small ? 4 : PLACES.length; // names under the drops need more room
    /** Gives every wanted drop a place, the first ones first. */
    function seat() {
      for (const d of items) {
        if (!d.want || d.slot !== undefined) continue;
        const free = slots.indexOf(null);
        if (free < 0 || free >= seats()) break;
        slots[free] = d; Object.assign(d, { slot: free, x: main.x, y: main.y, vx: 0, vy: 0, r: 0, heat: 0, tv: d.tone, falls: false });
      }
    }
    function leave(d) { slots[d.slot] = null; delete d.slot; d.el.className = ''; d.el.tabIndex = -1; seat(); }
    function move(d, t, dt) {
      d.tv = ease(d.tv, d.tone, .06, dt);
      if (!d.want) {
        d.el.className = ''; d.el.tabIndex = -1;
        if (calm()) { leave(d); return; }
        if (d.falls) { d.vy += .5 * dt; d.y += d.vy * dt; d.r *= Math.pow(.985, dt); if (d.y > H + 90) leave(d); return; }
        pull(d, main.x, main.y, .02, .82, dt);
        if (Math.hypot(d.x - main.x, d.y - main.y) < main.r * .45) d.r *= Math.pow(.86, dt);
        if (d.r < 1) { if (d.used) { d.used = false; sea.glow = sea.stir = 1; } leave(d); }
        return;
      }
      const s = spot(d, t), grab = hand?.d === d && hand.moved, beat = d.tone === 2 && !calm() ? Math.sin(t / 330) : 0;
      if (grab) pull(d, hand.x, hand.y, .11, .6, dt); else pull(d, s.x, s.y, .0085, .9, dt);
      d.r = ease(d.r, s.r * (1 + .05 * beat) * (over === d ? 1.09 : 1), .1, dt);
      d.heat = ease(d.heat, over === d || picked === d || d.held ? 1 : d.tone === 2 ? .35 + .35 * beat : 0, .12, dt);
      // Only the drop floats. Its name stands still, so it can be read and clicked, and shows once the drop has come to it.
      const left = Math.cos(PLACES[d.slot]) < 0, shown = !aside && !d.held && !grab && Math.hypot(d.x - s.nx, d.y - s.ny) < 40;
      d.el.className = `${shown ? 'on' : ''}${left ? ' l' : ''}${d.tone === 3 ? ' bad' : ''}`; d.el.tabIndex = shown ? 0 : -1;
      if (shown) d.el.style.transform = small ? `translate(${s.nx.toFixed(1)}px, ${(s.ny + R * .26 + 16).toFixed(1)}px) translateX(-50%)` : `translate(${(s.nx + (left ? -1 : 1) * (R * .26 + 22)).toFixed(1)}px, ${s.ny.toFixed(1)}px) translate(${left ? '-100%' : '0'}, -50%)`;
    }
    function run(t) {
      frame = 0;
      if (stopped) return;
      const gap = t - last, dt = Math.min(2.4, gap / 16.7 || 1);
      last = t; clock += dt * 16.7 * (1 - sea.ice);
      if (W !== canvas.clientWidth || H !== canvas.clientHeight) size();
      const g = goal();
      sea.time = calm() ? 0 : clock / 1000; sea.light = document.documentElement.dataset.theme === 'light';
      sea.ice = ease(sea.ice, asleep ? 1 : 0, .035, dt); sea.glow *= Math.pow(.975, dt); sea.stir *= Math.pow(.965, dt);
      if (sea.scan < 2) { sea.scan += .024 * dt; if (sea.scan >= 1.7) sea.scan = looking ? -1.8 : 9; }
      if (!main.r) Object.assign(main, g);
      pull(main, g.x, g.y + (calm() ? 0 : Math.sin(clock / 1700) * 5), .012, .84, dt); main.r = ease(main.r, g.r + sea.glow * R * .05, .09, dt); main.heat = sea.glow * .8;
      for (const d of slots) if (d) move(d, clock, dt);
      view.draw([main, ...slots], k, sea);
      // A slow graphics card gets fewer dots to paint, and at last the flat picture.
      if (gap < 400) { slow += gap; if (++seen === 24) { const mean = slow / seen; slow = seen = 0; if (mean > 30 && most > .5) { most = Math.max(.5, Math.min(most, k) * .7); size(); } else if (mean > 70) { view.end(); view = fresh(); most = 1; size(); } } }
      if (document.hasFocus() && !calm()) until = t + 1500;
      if (t < until) frame = requestAnimationFrame(run);
    }
    /** Something changed: draw for a while, also when another window stands in front. */
    function touch() { until = performance.now() + 2500; if (!frame && !stopped) { frame = requestAnimationFrame(run); } }

    const find = (e) => { const box = canvas.getBoundingClientRect(), x = e.clientX - box.x, y = e.clientY - box.y; return { x, y, d: slots.find((d) => d?.want && !d.held && d.r > 5 && Math.hypot(d.x - x, d.y - y) < d.r + 14) || null }; };
    function listen() {
      canvas.addEventListener('pointerdown', (e) => {
        const at = find(e); touch();
        if (at.d) { hand = { ...at, from: at, moved: false }; canvas.setPointerCapture(e.pointerId); }
        else if (Math.hypot(main.x - at.x, main.y - at.y) < main.r) { sea.stir = .5; on.main(); }
        else on.away();
      });
      canvas.addEventListener('pointermove', (e) => {
        const at = find(e); over = hand?.d || at.d;
        if (hand) { hand.x = at.x; hand.y = at.y; if (Math.hypot(at.x - hand.from.x, at.y - hand.from.y) > 6) hand.moved = true; }
        canvas.style.cursor = hand?.moved ? 'grabbing' : over ? 'grab' : ''; touch();
      });
      canvas.addEventListener('pointerup', () => { const was = hand; hand = null; if (!was) return; touch(); if (!was.moved) on.pick(was.d); else if (Math.hypot(was.d.x - main.x, was.d.y - main.y) < main.r * 1.5) on.pull(was.d); });
      canvas.addEventListener('pointercancel', () => { hand = null; });
      canvas.addEventListener('webglcontextlost', () => { if (!stopped) { view = fresh(); size(); } });
    }
    const sized = new ResizeObserver(size); sized.observe(canvas.parentElement);
    const themed = new MutationObserver(touch); themed.observe(document.documentElement, { attributeFilter: ['data-theme'] });
    window.addEventListener('focus', touch);
    size();
    return {
      set(list) { for (const d of slots) if (d && !list.includes(d)) { d.want = false; } items = list; seat(); touch(); },
      aside(yes, item = null) { aside = yes; picked = item; touch(); },
      sleep(yes) { if (asleep && !yes) { sea.glow = 1; sea.stir = .6; } asleep = yes; touch(); },
      look(yes) { looking = yes; if (yes && !calm()) sea.scan = -1.8; touch(); },
      touch, seats,
      stop() { stopped = true; cancelAnimationFrame(frame); sized.disconnect(); themed.disconnect(); window.removeEventListener('focus', touch); view.end(); },
    };
  }
  return { open };
})();
