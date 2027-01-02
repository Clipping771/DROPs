/* Play3D of DROPs: walking, driving, camera, traffic, followers, missions, saving, sound and controls for a 3D game with three.js. Use it as it is; do not edit. */
// Metres and seconds; y is up; heading 0 looks along +z. Nothing here draws: it moves plain { x, y, z, heading } bodies, so it runs without a browser too.
const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), turnTo = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a)), ease = (rate, dt) => 1 - Math.exp(-rate * dt);

/** createPlay({ colliders, ground }): colliders = [{ minX, maxX, minZ, maxZ, height }], ground = (x, z) => y. */
export function createPlay({ colliders = [], ground = () => 0, gravity = 18 } = {}) {
  const CELL = 24, cells = new Map(), key = (i, j) => i * 73856093 ^ j * 19349663, known = new Set();
  function addCollider(c) { if (known.has(c)) return c; known.add(c); for (let i = Math.floor(c.minX / CELL); i <= Math.floor(c.maxX / CELL); i++) for (let j = Math.floor(c.minZ / CELL); j <= Math.floor(c.maxZ / CELL); j++) { const k = key(i, j); if (!cells.has(k)) cells.set(k, []); cells.get(k).push(c); } return c; }
  function removeCollider(c) { known.delete(c); for (const l of cells.values()) { const i = l.indexOf(c); if (i >= 0) l.splice(i, 1); } }
  colliders.forEach(addCollider);
  const near = (x, z, r) => { const out = new Set(); for (let i = Math.floor((x - r) / CELL); i <= Math.floor((x + r) / CELL); i++) for (let j = Math.floor((z - r) / CELL); j <= Math.floor((z + r) / CELL); j++) for (const c of cells.get(key(i, j)) || []) out.add(c); return out; };
  /** Pushes a circle out of every wall it stands in. Returns the direction of the push and its depth, or null. */
  function pushOut(b, r, y = b.y || 0) {
    let hit = null;
    for (let turn = 0; turn < 3; turn++) { let again = false; for (const c of near(b.x, b.z, r)) {
      if (c.height != null && y >= c.height - 0.3) continue; const qx = clamp(b.x, c.minX, c.maxX), qz = clamp(b.z, c.minZ, c.maxZ); let dx = b.x - qx, dz = b.z - qz, d = Math.hypot(dx, dz);
      if (d >= r) continue;
      if (d > 1e-6) { const k = r - d; dx /= d; dz /= d; b.x += dx * k; b.z += dz * k; hit = { x: dx, z: dz, depth: Math.max(hit?.depth || 0, k) }; } else { const w = [[b.x - c.minX, -1, 0], [c.maxX - b.x, 1, 0], [b.z - c.minZ, 0, -1], [c.maxZ - b.z, 0, 1]].sort((p, q) => p[0] - q[0])[0]; d = w[0] + r; b.x += w[1] * d; b.z += w[2] * d; hit = { x: w[1], z: w[2], depth: d }; }
      again = true;
    } if (!again) break; }
    return hit;
  }
  /** How far a ray goes before a wall, at most `far`. */
  function ray(x, y, z, dx, dy, dz, far) { let best = far; const mid = far / 2; for (const c of near(x + dx * mid, z + dz * mid, mid + 1)) { let a = 0, b = best; for (const [o, d, lo, hi] of [[x, dx, c.minX, c.maxX], [z, dz, c.minZ, c.maxZ], [y, dy, -1, c.height ?? 1e6]]) { if (Math.abs(d) < 1e-9) { if (o < lo || o > hi) { a = 1; b = 0; } continue; } const p = (lo - o) / d, q = (hi - o) / d; a = Math.max(a, Math.min(p, q)); b = Math.min(b, Math.max(p, q)); } if (a <= b && a > 0) best = Math.min(best, a); } return best; }
  const sees = (a, b) => { const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz) || 1e-6; return ray(a.x, (a.y || 0) + 1.5, a.z, dx / d, 0, dz / d, d) >= d - 0.01; };

  // ---------- on foot
  function walker({ x = 0, z = 0, heading = 0, radius = 0.35, walk = 1.7, run = 5.6, jump = 6 } = {}) {
    const b = { x, y: ground(x, z), z, heading, radius, speed: 0, vx: 0, vz: 0, vy: 0, grounded: true, health: 100 };
    /** input: { x: -1..1 to the right, y: -1..1 ahead, run, jump }; `view` = heading of the camera, so "ahead" is where the camera looks. */
    b.update = (dt, { x: ix = 0, y: iy = 0, run: fast = false, jump: up = false } = {}, view = 0) => {
      dt = clamp(dt || 0, 0, 0.1); const l = Math.min(1, Math.hypot(ix, iy)), goal = l * (fast ? run : walk), to = Math.atan2(-ix, iy) + view, k = ease(b.grounded ? 11 : 2, dt);
      b.vx += ((l ? Math.sin(to) * goal : 0) - b.vx) * k; b.vz += ((l ? Math.cos(to) * goal : 0) - b.vz) * k; if (l > 0.05) b.heading += turnTo(b.heading, to) * ease(12, dt);
      if (up && b.grounded) { b.vy = jump; b.grounded = false; }
      const ox = b.x, oz = b.z, steps = Math.max(1, Math.ceil(Math.hypot(b.vx, b.vz) * dt / (radius * 0.8))); for (let i = 0; i < steps; i++) { b.x += b.vx * dt / steps; b.z += b.vz * dt / steps; pushOut(b, radius); }
      const g = ground(b.x, b.z); b.vy -= gravity * dt; b.y += b.vy * dt; if (b.y <= g || (b.grounded && b.y - g < 0.35)) { b.y = g; b.vy = 0; b.grounded = true; } else b.grounded = false;
      b.speed = Math.hypot(b.x - ox, b.z - oz) / Math.max(dt, 1e-4); return b;
    };
    return b;
  }

  // ---------- cars: two axles with grip that gives way, so a car slides when it is asked for too much
  function vehicle({ x = 0, z = 0, heading = 0, length = 4.6, width = 1.85, power = 7.5, top = 42, grip = 9.5, brakes = 13 } = {}) {
    const b = { x, y: ground(x, z), z, heading, length, width, speed: 0, side: 0, spin: 0, steer: 0, slide: 0, lean: 0, dip: 0, metres: 0, braking: false, hit: 0, health: 100 }, base = length * 0.6;
    /** input: { throttle: -1..1, steer: -1 left .. 1 right, brake: bool (hand brake) } */
    b.update = (dt, { throttle = 0, steer = 0, brake = false } = {}) => {
      dt = clamp(dt || 0, 0, 0.1); b.hit = 0; const v = b.speed, back = throttle < 0 && v > 0.5 || throttle > 0 && v < -0.5; b.braking = back || brake;
      const limit = clamp(0.62 / (1 + (v / 11) ** 2) + 0.035, 0.03, 0.62); b.steer += (clamp(steer, -1, 1) * limit - b.steer) * ease(7, dt);
      let push = back ? -Math.sign(v) * brakes * Math.abs(throttle) : throttle >= 0 ? throttle * power * (1 - Math.max(0, v) / top) : throttle * power * 0.55 * (1 - Math.min(1, -v / 9)); push -= v * 0.06 + Math.sign(v) * Math.min(Math.abs(v) * 4, 0.35); if (brake) push -= Math.sign(v) * Math.min(Math.abs(v) * 6, 6.5);
      b.speed += push * dt; if (back && Math.sign(b.speed) !== Math.sign(v)) b.speed = 0;
      const hold = grip * (brake ? 0.42 : 1), want = b.speed / base * Math.tan(b.steer), most = hold / Math.max(3, Math.abs(b.speed)), spin = clamp(want, -most * (brake ? 2.1 : 1), most * (brake ? 2.1 : 1)); b.spin += (spin - b.spin) * ease(9, dt); const slip = b.spin * b.speed * dt; b.side += slip * (brake ? 0.75 : 0.16); b.side -= clamp(b.side, -hold * dt, hold * dt); b.side = clamp(b.side, -12, 12);
      b.heading -= b.spin * dt; b.slide = Math.abs(b.side); const s = Math.sin(b.heading), c = Math.cos(b.heading), ox = b.x, oz = b.z, steps = Math.max(1, Math.ceil(Math.abs(b.speed) * dt / 0.7)); // the right side of a body looking along +z is -x
      for (let i = 0; i < steps; i++) {
        b.x += (s * b.speed + c * b.side) * dt / steps; b.z += (c * b.speed - s * b.side) * dt / steps;
        for (const f of [1, 0, -1]) { const o = { x: b.x + s * f * (length / 2 - width / 2), y: b.y, z: b.z + c * f * (length / 2 - width / 2) }, h = pushOut(o, width / 2); if (!h) continue; b.x = o.x - s * f * (length / 2 - width / 2); b.z = o.z - c * f * (length / 2 - width / 2); const into = -(s * h.x + c * h.z) * b.speed; if (into > 0) { b.hit = Math.max(b.hit, into); const face = Math.abs(s * h.x + c * h.z); b.speed *= 1 - face * 1.18; b.side *= 0.4; b.heading += (c * h.x - s * h.z) * f * Math.min(0.06, into * 0.01); } }
      }
      const moved = (b.x - ox) * s + (b.z - oz) * c; b.metres += moved; b.moved = moved; b.y += (ground(b.x, b.z) - b.y) * ease(14, dt); if (b.hit > 4) b.health = Math.max(0, b.health - (b.hit - 4) * 1.6);
      b.lean += (clamp(b.spin * b.speed * 0.008, -0.07, 0.07) - b.lean) * ease(6, dt); b.dip += (clamp(-push * 0.0045, -0.045, 0.06) - b.dip) * ease(6, dt); return b;
    };
    return b;
  }
  /** Two bodies that touch push one another away; returns how hard (0 = they do not touch). Cars count as circles along their length. */
  function bump(a, b) {
    const dots = (o) => (o.length ? [-1, 0, 1].map((f) => [o.x + Math.sin(o.heading) * f * (o.length - o.width) / 2, o.z + Math.cos(o.heading) * f * (o.length - o.width) / 2, o.width / 2]) : [[o.x, o.z, o.radius || 0.35]]); let hard = 0;
    for (const [ax, az, ar] of dots(a)) for (const [bx, bz, br] of dots(b)) { const dx = bx - ax, dz = bz - az, d = Math.hypot(dx, dz) || 1e-6, k = ar + br - d; if (k <= 0) continue; const nx = dx / d, nz = dz / d, ma = a.length ? 1 : 0.06, mb = b.length ? 1 : 0.06, all = ma + mb, vel = (o) => (o.length ? [Math.sin(o.heading) * o.speed, Math.cos(o.heading) * o.speed] : [o.vx || 0, o.vz || 0]), va = vel(a), vb = vel(b), into = (va[0] - vb[0]) * nx + (va[1] - vb[1]) * nz; a.x -= nx * k * mb / all; a.z -= nz * k * mb / all; b.x += nx * k * ma / all; b.z += nz * k * ma / all; if (into > hard) hard = into; }
    if (hard > 0) { const slow = clamp(1 - hard * 0.04, 0.3, 1); if (a.length && b.length) { a.speed *= slow * 0.7; b.speed += Math.cos(a.heading - b.heading) * hard * 0.4; } else if (a.length) a.speed *= 0.97; } return hard;
  }

  // ---------- camera behind the player that never looks through a wall
  function follow(camera, { distance = 5, height = 1.7, pitch = 0.22, soft = 10 } = {}) {
    const c = { yaw: 0, pitch, distance, height, aim: null, free: 0, shake: 0, now: distance };
    /** look: { x, y } in radians since the last frame (mouse, stick). With `behind` the camera swings behind a car by itself when the mouse rests. */
    c.update = (dt, body, look = { x: 0, y: 0 }, { behind = false } = {}) => {
      dt = clamp(dt || 0, 0, 0.1);
      if (Math.abs(look.x) + Math.abs(look.y) > 1e-4) c.free = 1.6; else c.free -= dt; c.yaw -= look.x; c.pitch = clamp(c.pitch + look.y, -0.35, 1.25); if (behind && c.free < 0 && Math.abs(body.speed || 0) > 1.5) { c.yaw += turnTo(c.yaw, body.heading + (body.speed < -2 ? Math.PI : 0)) * ease(2.6, dt); c.pitch += (pitch - c.pitch) * ease(1.5, dt); }
      c.aim ||= { x: body.x, y: (body.y || 0) + c.height, z: body.z }; const k = ease(soft * 2, dt); c.aim.x += (body.x - c.aim.x) * Math.max(k, 0.3); c.aim.y += ((body.y || 0) + c.height - c.aim.y) * k; c.aim.z += (body.z - c.aim.z) * Math.max(k, 0.3);
      const cp = Math.cos(c.pitch), dx = -Math.sin(c.yaw) * cp, dy = Math.sin(c.pitch), dz = -Math.cos(c.yaw) * cp, room = Math.max(0.6, ray(c.aim.x, c.aim.y, c.aim.z, dx, dy, dz, c.distance + 0.4) - 0.4); c.now = room < c.now ? room : c.now + (room - c.now) * ease(4, dt); c.shake *= 1 - ease(7, dt); const j = () => (Math.random() - 0.5) * c.shake;
      camera.position.set(c.aim.x + dx * c.now + j(), Math.max(ground(c.aim.x, c.aim.z) + 0.25, c.aim.y + dy * c.now + j()), c.aim.z + dz * c.now + j()); camera.lookAt(c.aim.x, c.aim.y, c.aim.z); return c;
    };
    return c;
  }

  // ---------- ways: a grid of free places for those who follow, and lanes for traffic
  function grid({ minX, maxX, minZ, maxZ, cell = 2, radius = 0.5 }) {
    const w = Math.ceil((maxX - minX) / cell), h = Math.ceil((maxZ - minZ) / cell), shut = new Uint8Array(w * h); for (const c of known) { const r = radius; for (let i = Math.max(0, Math.floor((c.minX - r - minX) / cell)); i <= Math.min(w - 1, Math.floor((c.maxX + r - minX) / cell)); i++) for (let j = Math.max(0, Math.floor((c.minZ - r - minZ) / cell)); j <= Math.min(h - 1, Math.floor((c.maxZ + r - minZ) / cell)); j++) { const px = minX + (i + 0.5) * cell, pz = minZ + (j + 0.5) * cell; if (px > c.minX - r && px < c.maxX + r && pz > c.minZ - r && pz < c.maxZ + r) shut[j * w + i] = 1; } }
    const at = (x, z) => [clamp(Math.floor((x - minX) / cell), 0, w - 1), clamp(Math.floor((z - minZ) / cell), 0, h - 1)], open = (i, j) => i >= 0 && j >= 0 && i < w && j < h && !shut[j * w + i];
    const freeNear = ([i, j]) => { for (let r = 0; r < 12; r++) for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) if (Math.max(Math.abs(a), Math.abs(b)) === r && open(i + a, j + b)) return [i + a, j + b]; return null; };
    /** The way from a to b round the walls as [{ x, z }], or null when there is none. */
    function path(a, b, most = 20000) {
      const s = freeNear(at(a.x, a.z)), g = freeNear(at(b.x, b.z)); if (!s || !g) return null; const S = s[1] * w + s[0], G = g[1] * w + g[0], cost = new Map([[S, 0]]), from = new Map(), heap = [[0, S]], guess = (n) => { const dx = Math.abs(n % w - g[0]), dz = Math.abs(Math.floor(n / w) - g[1]); return Math.max(dx, dz) + 0.414 * Math.min(dx, dz); };
      const push = (e) => { let i = heap.push(e) - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } }, pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; for (let i = 0; ;) { let m = i; for (const q of [2 * i + 1, 2 * i + 2]) if (q < heap.length && heap[q][0] < heap[m][0]) m = q; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; }, done = new Set();
      while (heap.length && most-- > 0) { const [, n] = pop(); if (n === G) { const out = []; for (let k = G; k != null; k = from.get(k)) out.push({ x: minX + (k % w + 0.5) * cell, z: minZ + (Math.floor(k / w) + 0.5) * cell }); return out.reverse(); } if (done.has(n)) continue; done.add(n); const i = n % w, j = Math.floor(n / w); for (const [a1, b1] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) { if (!open(i + a1, j + b1) || (a1 && b1 && (!open(i + a1, j) || !open(i, j + b1)))) continue; const m = (j + b1) * w + i + a1, c = cost.get(n) + (a1 && b1 ? 1.414 : 1); if (c < (cost.get(m) ?? Infinity)) { cost.set(m, c); from.set(m, n); push([c + guess(m), m]); } } } return null;
    }
    return { path, open: (x, z) => open(...at(x, z)), cell };
  }
  /** Somebody who looks after himself: wanders, hunts what he sees, searches where he saw it last, or flees. `body` is a walker. */
  function mind(body, { ways = null, kind = 'hunt', sight = 28, reach = 1.6, hearing = 7, home = { x: body.x, z: body.z }, range = 18 } = {}) {
    const m = { state: 'wander', goal: null, way: [], wait: 0, lost: 0, think: 0, attack: false, body };
    m.update = (dt, target = null) => {
      dt = clamp(dt || 0, 0, 0.1);      m.attack = false; m.think -= dt; const far = target ? Math.hypot(target.x - body.x, target.z - body.z) : Infinity, ahead = target && Math.cos(turnTo(body.heading, Math.atan2(target.x - body.x, target.z - body.z))) > 0.2, aware = target && (far < hearing || (far < sight && ahead)) && sees(body, target);
      if (aware) { m.state = kind === 'flee' ? 'flee' : 'hunt'; m.lost = 0; m.goal = kind === 'flee' ? { x: body.x + (body.x - target.x) / (far || 1) * 16, z: body.z + (body.z - target.z) / (far || 1) * 16 } : { x: target.x, z: target.z }; } else if (m.state !== 'wander') { m.lost += dt; if (m.lost > 6) { m.state = 'wander'; m.goal = null; } else if (m.state === 'hunt' && m.goal && Math.hypot(m.goal.x - body.x, m.goal.z - body.z) < 1.5) m.state = 'search'; }
      if (m.state === 'hunt' && far < reach) { m.attack = true; body.heading += turnTo(body.heading, Math.atan2(target.x - body.x, target.z - body.z)) * ease(10, dt); return body.update(dt); }
      if (m.state === 'wander' && !m.goal) { m.wait -= dt; if (m.wait > 0) return body.update(dt); const a = Math.random() * 6.28, r = Math.random() * range; m.goal = { x: home.x + Math.cos(a) * r, z: home.z + Math.sin(a) * r }; m.way = []; m.think = 0; }
      if (m.think <= 0 && m.goal) { m.think = m.state === 'wander' ? 4 : 0.5; m.way = ways && !sees(body, m.goal) ? (ways.path(body, m.goal) || [m.goal]).slice(1) : [m.goal]; } while (m.way.length > 1 && Math.hypot(m.way[0].x - body.x, m.way[0].z - body.z) < 1.1) m.way.shift(); const p = m.way[0] || m.goal;
      if (!p || Math.hypot(p.x - body.x, p.z - body.z) < 0.7) { if (m.way.length > 1) m.way.shift(); else if (m.state === 'wander') { m.goal = null; m.wait = 1 + Math.random() * 3; } return body.update(dt); }
      return body.update(dt, { y: 1, run: m.state === 'hunt' || m.state === 'flee' }, Math.atan2(p.x - body.x, p.z - body.z));
    };
    return m;
  }
  /** Cars on a grid of streets: traffic({ lines: [x or z of each street], lane }). Each keeps to the right, stops behind others and before people, turns at crossings. */
  function traffic({ xs, zs, lane = 3.3, count = 12, speed = 10, make = () => vehicle() }) {
    const list = [], R = Math.random, dirs = [[0, 1], [1, 0], [0, -1], [-1, 0]];
    const place = (t, i, j, d) => { const [dx, dz] = dirs[d]; Object.assign(t, { i, j, d }); t.to = { x: xs[i] - dz * lane, z: zs[j] + dx * lane }; }; // right of the middle, seen along the way
    const ok = (i, j) => i >= 0 && j >= 0 && i < xs.length && j < zs.length;
    for (let n = 0; n < count; n++) { for (let tries = 0; tries < 40; tries++) { const i = Math.floor(R() * xs.length), j = Math.floor(R() * zs.length), d = Math.floor(R() * 4), [dx, dz] = dirs[d]; if (!ok(i + dx, j + dz)) continue; const k = 0.15 + R() * 0.7, x = xs[i] + (xs[i + dx] - xs[i]) * k - dz * lane, z = zs[j] + (zs[j + dz] - zs[j]) * k + dx * lane; if (list.some((t) => Math.hypot(t.car.x - x, t.car.z - z) < 9)) continue; const car = make(n); Object.assign(car, { x, z, heading: Math.atan2(dx, dz) }); const t = { car, speed: speed * (0.8 + R() * 0.4), stuck: 0 }; place(t, i + dx, j + dz, d); list.push(t); break; } }
    const held = new Map(), R0 = lane + 6; // a crossing belongs to one car at a time
    /** others = bodies to stop for: the player, his car, people. */
    list.update = (dt, others = []) => { dt = clamp(dt || 0, 0, 0.1); for (const t of list) {
      const c = t.car, [dx, dz] = dirs[t.d], left = (t.to.x - c.x) * dx + (t.to.z - c.z) * dz, next = t.i * 1000 + t.j; for (const [k, o] of held) if (o === t && k !== next && Math.hypot(c.x - xs[Math.floor(k / 1000)], c.z - zs[k % 1000]) > R0 + 3) held.delete(k);
      let gate = Infinity; if (left < 26) { if (!held.has(next)) held.set(next, t); if (held.get(next) !== t) gate = left - R0 - c.length / 2; } if (left < 5.5) { const ways = [t.d, (t.d + 1) % 4, (t.d + 3) % 4].filter((d) => ok(t.i + dirs[d][0], t.j + dirs[d][1])), d = ways.length ? ways[Math.floor(R() * ways.length)] : (t.d + 2) % 4; place(t, t.i + dirs[d][0], t.j + dirs[d][1], d); }
      const [ax, az] = dirs[t.d], side = (c.x - t.to.x) * -az + (c.z - t.to.z) * ax, look = Math.max(5, Math.abs(c.speed) * 0.8), want = Math.atan2(ax, az) + Math.atan2(side, look), s = Math.sin(c.heading), k = Math.cos(c.heading); let room = gate + 1.6;
      for (const o of [...list.map((q) => q.car), ...others]) { if (o === c) continue; const px = o.x - c.x, pz = o.z - c.z, f = px * s + pz * k, q = Math.abs(px * k - pz * s); if (f > 0 && f < 24 && q < (o.length ? 2 : 1.5)) room = Math.min(room, f - c.length / 2 - (o.length ? o.length / 2 : 0.5)); }
      const err = turnTo(c.heading, want), goal = Math.min(t.speed * (1 - Math.min(0.65, Math.abs(err) * 1.1)), room < 1.6 ? 0 : Math.sqrt(Math.max(0, room - 1.6) * 7)); t.stuck = Math.abs(c.speed) < 0.3 ? t.stuck + dt : 0; if (t.stuck > 2 && left > R0 && held.get(next) === t) held.delete(next); if (t.stuck > 9) { t.stuck = 0; const o = list.find((q) => q.car !== c && Math.hypot(q.car.x - c.x, q.car.z - c.z) < 7); if (o) { c.x -= s * 2; c.z -= k * 2; } }
      c.update(dt, { throttle: clamp((goal - c.speed) * 0.6, -1, 1), steer: clamp(-err * 2.2, -1, 1) });
    } return list; };
    return list;
  }

  // ---------- missions and saving
  /** missions([{ id, title, steps: [{ say, at: { x, z, r }, in: 'car'|'foot', time, when: (world) => bool, give }], reward }]) */
  function missions(list, { on = () => {} } = {}) {
    const m = { done: [], active: null, step: 0, left: null, money: 0, list, get now() { return m.active?.steps[m.step] || null; } };
    const enter = () => { m.left = m.now?.time ?? null; on('step', m.active, m.now); };
    m.start = (id) => { const q = list.find((x) => x.id === id); if (!q || m.active || (q.after && !m.done.includes(q.after))) return false; m.active = q; m.step = 0; on('start', q); enter(); return true; };
    m.fail = (why) => { const q = m.active; if (!q) return; m.active = null; m.left = null; on('fail', q, why); };
    m.update = (dt, world) => { dt = clamp(dt || 0, 0, 0.1); const s = m.now; if (!s) return m; if (m.left != null && (m.left -= dt) <= 0) { m.fail('time'); return m; } const p = world.player, here = !s.at || Math.hypot(p.x - s.at.x, p.z - s.at.z) <= (s.at.r || 4); if (here && (!s.in || s.in === (world.driving ? 'car' : 'foot')) && (!s.when || s.when(world))) { s.give?.(world); m.step++; if (m.step >= m.active.steps.length) { const q = m.active; m.active = null; m.left = null; if (!m.done.includes(q.id)) m.done.push(q.id); m.money += q.reward || 0; on('done', q); } else enter(); } return m; };
    m.next = () => list.find((q) => !m.done.includes(q.id) && (!q.after || m.done.includes(q.after))) || null; m.save = () => ({ done: [...m.done], money: m.money }); m.load = (d) => { m.done = Array.isArray(d?.done) ? d.done.filter((id) => list.some((q) => q.id === id)) : []; m.money = Number(d?.money) || 0; m.active = null; }; return m;
  }
  /** saves('my-game', 1): save(data), load() or null. A broken or foreign entry counts as none and is never thrown. */
  function saves(name, version = 1, store = globalThis.localStorage) { const k = `${name}:save`; return { save(data) { try { store.setItem(k, JSON.stringify({ version, at: Date.now(), data })); return true; } catch { return false; } }, load() { try { const d = JSON.parse(store.getItem(k)); return d?.version === version ? d.data : null; } catch { return null; } }, clear() { try { store.removeItem(k); } catch { /* none there */ } } }; }

  return { walker, vehicle, bump, follow, grid, mind, traffic, missions, saves, pushOut, ray, sees, addCollider, removeCollider };
}

/** controls(canvas): keyboard, mouse, gamepad and touch as one. Call read() once in each frame. */
export function controls(el = document.body, { lock = true, speed = 0.0024, keys = {} } = {}) {
  const K = { ahead: ['KeyW', 'ArrowUp'], back: ['KeyS', 'ArrowDown'], left: ['KeyA', 'ArrowLeft'], right: ['KeyD', 'ArrowRight'], run: ['ShiftLeft', 'ShiftRight'], jump: ['Space'], use: ['KeyE'], enter: ['KeyF'], map: ['KeyM'], pause: ['Escape', 'KeyP'], ...keys }, down = new Set(), once = new Set(), look = { x: 0, y: 0 }, was = {}, touch = { move: null, look: null, x: 0, y: 0 }; let pad = null, device = 'keyboard';
  const on = (t, n, f, o) => { t.addEventListener(n, f, o); off.push(() => t.removeEventListener(n, f, o)); }, off = [], typing = (e) => /^(?:INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '');
  on(window, 'keydown', (e) => { if (typing(e)) return; if (!e.repeat) once.add(e.code); down.add(e.code); device = 'keyboard'; if (/^(?:Space|Arrow)/.test(e.code)) e.preventDefault(); }); on(window, 'keyup', (e) => down.delete(e.code)); on(window, 'blur', () => down.clear());
  on(el, 'click', () => { if (lock && !touch.used && document.pointerLockElement !== el) el.requestPointerLock?.()?.catch?.(() => {}); }); on(window, 'mousemove', (e) => { if (document.pointerLockElement === el || (e.buttons & 1 && e.target === el)) { look.x += e.movementX * speed; look.y += e.movementY * speed; } }); on(window, 'mousedown', (e) => { if (e.target === el) { down.add(`Mouse${e.button}`); once.add(`Mouse${e.button}`); } }); on(window, 'mouseup', (e) => down.delete(`Mouse${e.button}`));
  on(el, 'touchstart', (e) => { touch.used = true; device = 'touch'; for (const t of e.changedTouches) { const k = t.clientX < innerWidth / 2 ? 'move' : 'look'; touch[k] ||= { id: t.identifier, x: t.clientX, y: t.clientY }; } e.preventDefault(); }, { passive: false }); on(el, 'touchmove', (e) => { for (const t of e.changedTouches) { if (t.identifier === touch.move?.id) { touch.x = clamp((t.clientX - touch.move.x) / 55, -1, 1); touch.y = clamp((touch.move.y - t.clientY) / 55, -1, 1); } if (t.identifier === touch.look?.id) { look.x += (t.clientX - touch.look.x) * 0.006; look.y += (t.clientY - touch.look.y) * 0.006; touch.look.x = t.clientX; touch.look.y = t.clientY; } } e.preventDefault(); }, { passive: false }); for (const n of ['touchend', 'touchcancel']) on(el, n, (e) => { for (const t of e.changedTouches) { if (t.identifier === touch.move?.id) Object.assign(touch, { move: null, x: 0, y: 0 }); if (t.identifier === touch.look?.id) touch.look = null; } });
  const has = (n) => K[n].some((k) => down.has(k)), fresh = (n) => K[n].some((k) => once.has(k)), dead = (v) => (Math.abs(v) < 0.14 ? 0 : (v - Math.sign(v) * 0.14) / 0.86);
  /** { move: { x, y }, look: { x, y }, throttle, steer, run, jump, brake, fire, pressed: { use, enter, jump, map, pause, fire }, device } */
  function read(dt = 1 / 60) {
    pad = [...(navigator.getGamepads?.() || [])].find((p) => p?.connected) || null; const ax = pad ? pad.axes.map(dead) : [0, 0, 0, 0], bt = (i) => pad?.buttons[i]?.value || 0, p = {}; if (pad && (ax.some(Boolean) || pad.buttons.some((b) => b.pressed))) device = 'gamepad';
    const out = { move: { x: clamp(Number(has('right')) - Number(has('left')) + ax[0] + touch.x, -1, 1), y: clamp(Number(has('ahead')) - Number(has('back')) - ax[1] + touch.y, -1, 1) }, look: { x: look.x + ax[2] * 2.6 * dt, y: look.y + ax[3] * 1.8 * dt }, run: has('run') || bt(10) > 0.5 || Math.hypot(touch.x, touch.y) > 0.95, jump: has('jump') || bt(0) > 0.5, fire: down.has('Mouse0') || bt(7) > 0.5, device, pressed: p };
    out.throttle = clamp(Number(has('ahead')) - Number(has('back')) + bt(7) - bt(6) + touch.y, -1, 1); out.steer = out.move.x; out.brake = has('jump') || bt(0) > 0.5; const buttons = { jump: 0, use: 2, enter: 3, map: 8, pause: 9 }; for (const [n, i] of Object.entries(buttons)) { const d = bt(i) > 0.5; p[n] = fresh(n) || (d && !was[n]); was[n] = d; } const f = bt(7) > 0.5; p.fire = once.has('Mouse0') || (f && !was.fire); was.fire = f;
    once.clear(); look.x = look.y = 0; return out;
  }
  return { read, keys: K, get device() { return device; }, rumble(ms = 120, s = 0.6) { pad?.vibrationActuator?.playEffect?.('dual-rumble', { duration: ms, strongMagnitude: s, weakMagnitude: s * 0.6 })?.catch?.(() => {}); }, dispose() { off.forEach((f) => f()); } };
}

/** sounds(): everything is made here, no files. Call start() in a click or key press, browsers allow no sound before. */
export function sounds({ volume = 0.7, context = null } = {}) {
  let ac = context, master, sfx, songs, room, noise; const loops = {}, vol = { master: volume, effects: 1, music: 0.5 };
  function start() {
    if (master) { ac.resume?.(); return true; } const AC = globalThis.AudioContext || globalThis.webkitAudioContext; if (!ac && !AC) return false; ac ||= new AC(); const squeeze = ac.createDynamicsCompressor(); master = ac.createGain(); sfx = ac.createGain(); songs = ac.createGain(); sfx.connect(master); songs.connect(master); master.connect(squeeze); squeeze.connect(ac.destination);
    noise = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate); const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; const wet = ac.createBuffer(2, ac.sampleRate * 1.4, ac.sampleRate); for (let c = 0; c < 2; c++) { const w = wet.getChannelData(c); for (let i = 0; i < w.length; i++) w[i] = (Math.random() * 2 - 1) * (1 - i / w.length) ** 3; } room = ac.createConvolver(); room.buffer = wet; const g = ac.createGain(); g.gain.value = 0.16; room.connect(g); g.connect(sfx); set(vol); ac.resume?.(); return true;
  }
  function set(v) { Object.assign(vol, v); if (master) { master.gain.value = vol.master; sfx.gain.value = vol.effects; songs.gain.value = vol.music; } }
  const gain = (t, peak, a, d, to) => { const g = ac.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + a + d); g.connect(to); return g; };
  function tone(t, from, to, len, peak, type = 'sine', out = sfx) { const o = ac.createOscillator(); o.type = type; o.frequency.setValueAtTime(from, t); o.frequency.exponentialRampToValueAtTime(Math.max(1, to), t + len); o.connect(gain(t, peak, 0.005, len, out)); o.start(t); o.stop(t + len + 0.05); }
  function hiss(t, type, freq, q, len, peak, out = sfx) { const s = ac.createBufferSource(), f = ac.createBiquadFilter(); s.buffer = noise; f.type = type; f.frequency.value = freq; f.Q.value = q; s.connect(f); f.connect(gain(t, peak, 0.003, len, out)); s.start(t, Math.random()); s.stop(t + len + 0.05); }
  const EFFECTS = {
    step: (t, o) => { hiss(t, 'bandpass', 300 + Math.random() * 250, 0.9, 0.07, 0.34, o); tone(t, 95, 50, 0.06, 0.25, 'sine', o); }, jump: (t, o) => tone(t, 180, 330, 0.14, 0.18, 'triangle', o), land: (t, o) => { hiss(t, 'lowpass', 420, 0.5, 0.12, 0.6, o); tone(t, 90, 40, 0.12, 0.5, 'sine', o); },
    hit: (t, o) => { hiss(t, 'bandpass', 900, 0.7, 0.08, 0.7, o); tone(t, 150, 55, 0.13, 0.7, 'triangle', o); }, crash: (t, o) => { hiss(t, 'lowpass', 1400, 0.4, 0.5, 1, o); hiss(t + 0.03, 'highpass', 3200, 0.6, 0.35, 0.35, o); tone(t, 110, 32, 0.4, 0.9, 'sawtooth', o); for (const f of [523, 1180, 1790]) tone(t + 0.02, f, f * 0.97, 0.3, 0.06, 'square', o); }, explosion: (t, o) => { hiss(t, 'lowpass', 700, 0.4, 1.5, 1.4, o); tone(t, 80, 22, 0.9, 1.3, 'sine', o); hiss(t, 'bandpass', 2200, 0.5, 0.2, 0.5, o); },
    shot: (t, o) => { hiss(t, 'lowpass', 2600, 0.5, 0.18, 1, o); hiss(t, 'highpass', 2500, 0.4, 0.05, 0.6, o); tone(t, 190, 45, 0.12, 0.8, 'triangle', o); }, skid: (t, o) => { hiss(t, 'bandpass', 1100, 6, 0.3, 0.4, o); }, door: (t, o) => { tone(t, 120, 60, 0.09, 0.6, 'square', o); hiss(t, 'lowpass', 900, 0.6, 0.1, 0.5, o); }, horn: (t, o) => { for (const f of [392, 494]) tone(t, f, f, 0.45, 0.16, 'sawtooth', o); },
    coin: (t, o) => { tone(t, 988, 988, 0.08, 0.16, 'square', o); tone(t + 0.08, 1319, 1319, 0.28, 0.16, 'square', o); }, click: (t, o) => tone(t, 620, 480, 0.04, 0.2, 'triangle', o), good: (t, o) => [523, 659, 784, 1047].forEach((f, i) => tone(t + i * 0.1, f, f, 0.3, 0.17, 'triangle', o)), bad: (t, o) => [330, 277, 208].forEach((f, i) => tone(t + i * 0.16, f, f * 0.97, 0.34, 0.2, 'sawtooth', o)), };
  /** play('crash', { at: { x, z }, ears: { x, z, heading }, loud }): farther sounds are softer, and come from their side. */
  function play(name, { at = null, ears = null, loud = 1 } = {}) { if (!master) return false; if (!EFFECTS[name]) throw new Error(`sounds.play: one of ${Object.keys(EFFECTS).join(', ')}, not "${name}"`); const t = ac.currentTime, g = ac.createGain(), p = ac.createStereoPanner(); let k = loud; if (at && ears) { const dx = at.x - ears.x, dz = at.z - ears.z, d = Math.hypot(dx, dz); k *= 1 / (1 + (d / 9) ** 2); p.pan.value = clamp((-dx * Math.cos(ears.heading || 0) + dz * Math.sin(ears.heading || 0)) / (d + 4), -0.8, 0.8); } if (k < 0.01) return false; g.gain.value = k; g.connect(p); p.connect(sfx); p.connect(room); EFFECTS[name](t, g); setTimeout(() => { g.disconnect(); p.disconnect(); }, 3000); return true; }
  /** engine(speed in m/s, throttle 0..1, on): call it in each frame while driving, engine(0, 0, false) after getting out. */
  function engine(speed = 0, throttle = 0, on = true) { if (!master) return; if (!loops.engine) { const a = ac.createOscillator(), b = ac.createOscillator(), f = ac.createBiquadFilter(), g = ac.createGain(), n = ac.createBufferSource(), ng = ac.createGain(); a.type = 'sawtooth'; b.type = 'square'; f.type = 'lowpass'; n.buffer = noise; n.loop = true; g.gain.value = ng.gain.value = 0; a.connect(f); b.connect(f); f.connect(g); n.connect(ng); ng.connect(f); g.connect(sfx); a.start(); b.start(); n.start(); loops.engine = { a, b, f, g, ng }; } const e = loops.engine, t = ac.currentTime, v = Math.abs(speed), gear = Math.min(4, Math.floor(v / 9)), turns = 0.25 + (v - gear * 9) / 9 * 0.65 + throttle * 0.12, hz = 32 + turns * 75; e.a.frequency.setTargetAtTime(hz, t, 0.05); e.b.frequency.setTargetAtTime(hz / 2, t, 0.05); e.f.frequency.setTargetAtTime(260 + turns * 900 + throttle * 700, t, 0.06); e.g.gain.setTargetAtTime(on ? 0.09 + throttle * 0.1 : 0, t, 0.08); e.ng.gain.setTargetAtTime(on ? 0.05 + v * 0.006 : 0, t, 0.1); }
  function siren(on, distance = 0) { if (!master) return; if (!loops.siren) { const o = ac.createOscillator(), l = ac.createOscillator(), lg = ac.createGain(), f = ac.createBiquadFilter(), g = ac.createGain(); o.type = 'square'; o.frequency.value = 900; l.frequency.value = 0.35; lg.gain.value = 330; l.connect(lg); lg.connect(o.frequency); f.type = 'lowpass'; f.frequency.value = 1900; g.gain.value = 0; o.connect(f); f.connect(g); g.connect(sfx); o.start(); l.start(); loops.siren = g; } loops.siren.gain.setTargetAtTime(on ? 0.07 / (1 + (distance / 25) ** 2) : 0, ac.currentTime, 0.2); }
  /** ambience('city' | 'nature' | 'rain' | 'wind' | null) */
  function ambience(kind) { if (!master) return; loops.air?.forEach((n) => { try { n.stop?.(); } catch { /* ended */ } n.disconnect(); }); loops.air = null; const A = { city: ['lowpass', 260, 0.2, 0.1], nature: ['bandpass', 3400, 0.6, 0.02], rain: ['highpass', 1500, 0.2, 0.12], wind: ['bandpass', 380, 0.9, 0.17] }[kind]; if (!A) return; const s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(), l = ac.createOscillator(), lg = ac.createGain(); s.buffer = noise; s.loop = true; f.type = A[0]; f.frequency.value = A[1]; f.Q.value = A[2]; g.gain.value = A[3]; l.frequency.value = 0.09; lg.gain.value = A[3] * 0.45; l.connect(lg); lg.connect(g.gain); s.connect(f); f.connect(g); g.connect(sfx); s.start(); l.start(); loops.air = [s, l, lg, f, g]; }
  const SONGS = { calm: [72, [[57, 60, 64], [53, 57, 60], [48, 55, 64], [55, 59, 62]], 'triangle', false], action: [128, [[45, 52, 57], [45, 52, 60], [41, 48, 57], [43, 50, 59]], 'sawtooth', true], night: [88, [[50, 57, 65], [46, 53, 62], [53, 57, 60], [48, 55, 64]], 'triangle', true], win: [112, [[60, 64, 67], [65, 69, 72], [67, 71, 74], [60, 64, 67]], 'square', true] };
  /** music('calm' | 'action' | 'night' | 'win' | null) plays on and on, written here. */
  function music(name) { clearInterval(loops.song); loops.song = null; if (!master || !name) return; const S = SONGS[name]; if (!S) throw new Error(`sounds.music: one of ${Object.keys(SONGS).join(', ')}, not "${name}"`); const [bpm, chords, wave, drums] = S, eighth = 30 / bpm, hz = (m) => 440 * 2 ** ((m - 69) / 12); let n = 0, next = ac.currentTime + 0.1, last = 0; const beat = () => { while (next < ac.currentTime + 0.25) { const c = chords[Math.floor(n / 16) % 4], i = n % 16, t = next; if (!i) for (const m of c) { const o = ac.createOscillator(), f = ac.createBiquadFilter(), g = gain(t, 0.05, 0.4, eighth * 16, songs); o.type = wave; o.frequency.value = hz(m); f.type = 'lowpass'; f.frequency.value = 900; o.connect(f); f.connect(g); o.start(t); o.stop(t + eighth * 17); } if (i % 4 === 0 || i === 6 || i === 11) tone(t, hz(c[0] - 12), hz(c[0] - 12), eighth * 1.6, 0.2, 'triangle', songs); if (Math.random() < 0.5) { last = clamp(last + Math.floor(Math.random() * 3) - 1, 0, 5); tone(t, hz(c[last % 3] + 12 + (last > 2 ? 12 : 0)), hz(c[last % 3] + 12 + (last > 2 ? 12 : 0)), eighth * 1.3, 0.06, wave === 'sawtooth' ? 'square' : 'sine', songs); } if (drums) { if (i % 4 === 0) tone(t, 130, 42, 0.14, 0.5, 'sine', songs); if (i % 8 === 4) hiss(t, 'highpass', 1700, 0.5, 0.11, 0.2, songs); if (i % 2) hiss(t, 'highpass', 7500, 0.5, 0.03, 0.08, songs); } n++; next += eighth; } }; beat(); loops.song = setInterval(beat, 90); }
  return { start, play, engine, siren, ambience, music, set, names: Object.keys(EFFECTS), get context() { return ac; }, get running() { return !!master && ac.state === 'running'; } };
}
export default createPlay;
