/* City3D of DROPs: buildings with windows, streets, trees, cars, people and daylight for a game with three.js. Use it as it is; do not edit. */
// Everything still is written into a few large meshes, one for each material and each field of 96 m, so a whole town stays cheap to draw.
const BAY = 3.2, FLOOR = 3.4, SHOP = 4.4, FIELD = 96;
const WALLS = { brick: ['#b06e58', '#c08468', '#96604f', '#cfa88a', '#a37c68'], stone: ['#c9bfa8', '#b8ad98', '#d6cdbb', '#a39a88'], glass: ['#ffffff', '#e6eef2', '#dfe6e0'], plaster: ['#e2d2b4', '#d9a98a', '#b9c7c0', '#efe7d8', '#c98f76'], metal: ['#8d9499', '#7f8c86', '#a08f7c', '#76828c'] };
const SIGNS = ['CAFE', 'BOOKS', 'PIZZA', 'FLOWERS', 'MARKET', 'BARBER', 'RECORDS', 'BAKERY', 'PHARMACY', 'NOODLES', 'HARDWARE', 'LAUNDRY', 'TAILOR', 'DINER', 'GALLERY', 'TOYS'];

function random(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** createCity(THREE, { scene, renderer, seed }) */
export function createCity(THREE, { scene, renderer = null, seed = 7, shadows = true } = {}) {
  if (!THREE?.Mesh || !scene?.add) throw new Error('createCity(THREE, { scene, renderer }): give three.js itself and your scene');
  const rnd = random(seed), pick = (list) => list[Math.floor(rnd() * list.length)], between = (a, b) => a + rnd() * (b - a);
  const root = new THREE.Group(); root.name = 'city3d'; scene.add(root);
  const colliders = [], lamps = [], seen = { buildings: 0, people: 0, cars: 0, trees: 0 }, props = {}, roads = [];

  // ---------- pictures drawn here, so nothing has to be downloaded
  const canvas = (w, h = w) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  const sharp = renderer ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 4;
  const texture = (c, colour = true) => { const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = sharp; if (colour) t.colorSpace = THREE.SRGBColorSpace; return t; };
  const speckle = (c, amount, fine = 1) => { const g = c.getContext('2d', { willReadFrequently: true }), im = g.getImageData(0, 0, c.width, c.height), d = im.data, r = random(91 + c.width); for (let i = 0; i < d.length; i += 4) { const n = (r() - 0.5) * amount * (r() < 0.06 ? 2.4 : 1) * fine; d[i] += n; d[i + 1] += n; d[i + 2] += n; } g.putImageData(im, 0, 0); return c; };
  const blotches = (g, w, h, n, colour, size) => { const r = random(n * 7 + w); for (let i = 0; i < n; i++) { const x = r() * w, y = r() * h, s = size * (0.4 + r()); for (const [dx, dy] of [[0, 0], [w, 0], [-w, 0], [0, h], [0, -h]]) { const f = g.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, s); f.addColorStop(0, colour); f.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = f; g.fillRect(x + dx - s, y + dy - s, s * 2, s * 2); } } };
  /** The bumps of a wall out of a picture of its heights. */
  const bumps = (c, strength) => {
    const w = c.width / 2, h = c.height / 2, small = canvas(w, h), sg = small.getContext('2d', { willReadFrequently: true }); sg.drawImage(c, 0, 0, w, h); const src = sg.getImageData(0, 0, w, h).data, out = canvas(w, h), g = out.getContext('2d'), im = g.createImageData(w, h), at = (x, y) => src[(((y + h) % h) * w + ((x + w) % w)) * 4] / 255;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const dx = (at(x - 1, y) - at(x + 1, y)) * strength, dy = (at(x, y + 1) - at(x, y - 1)) * strength, l = Math.hypot(dx, dy, 1), i = (y * w + x) * 4; im.data[i] = (dx / l * 0.5 + 0.5) * 255; im.data[i + 1] = (dy / l * 0.5 + 0.5) * 255; im.data[i + 2] = (1 / l * 0.5 + 0.5) * 255; im.data[i + 3] = 255; }
    g.putImageData(im, 0, 0); return texture(out, false);
  };

  // A tile is 4 windows wide and 4 floors high. Colour, light at night, height, and how smooth and metallic each point is.
  function facade(style) {
    const S = 1024, q = S / 4, col = canvas(S), lit = canvas(S), hgt = canvas(S), orm = canvas(S), C = col.getContext('2d'), L = lit.getContext('2d'), H = hgt.getContext('2d'), O = orm.getContext('2d'), r = random(style.length * 131 + 5);
    const smooth = (x, y, w, h, rough, metal) => { O.fillStyle = `rgb(255,${Math.round(rough * 255)},${Math.round(metal * 255)})`; O.fillRect(x, y, w, h); };
    C.fillStyle = '#f2f2f2'; C.fillRect(0, 0, S, S); L.fillStyle = '#000'; L.fillRect(0, 0, S, S); H.fillStyle = '#909090'; H.fillRect(0, 0, S, S); smooth(0, 0, S, S, style === 'metal' ? 0.5 : 0.92, style === 'metal' ? 0.35 : 0);
    if (style === 'brick') for (let y = 0, row = 0; y < S; y += 16, row++) for (let x = -32; x < S; x += 32) { const px = x + (row % 2) * 16, v = 205 + r() * 50; C.fillStyle = `rgb(${v},${v - 4},${v - 8})`; C.fillRect(px + 1, y + 1, 30, 14); H.fillStyle = '#b8b8b8'; H.fillRect(px + 2, y + 2, 28, 12); }
    if (style === 'stone') for (let y = 0, row = 0; y < S; y += 64, row++) for (let x = -128; x < S; x += 128) { const v = 222 + r() * 30; C.fillStyle = `rgb(${v},${v},${v - 4})`; C.fillRect(x + (row % 2) * 64 + 2, y + 2, 124, 60); H.fillStyle = '#b0b0b0'; H.fillRect(x + (row % 2) * 64 + 3, y + 3, 122, 58); }
    if (style === 'metal') for (let x = 0; x < S; x += 16) { C.fillStyle = x % 32 ? '#f6f6f6' : '#cfcfcf'; C.fillRect(x, 0, 16, S); H.fillStyle = x % 32 ? '#c0c0c0' : '#606060'; H.fillRect(x, 0, 16, S); }
    blotches(C, S, S, 26, 'rgba(70,60,50,.10)', 200);
    const lights = ['#ffd9a0', '#ffe7c4', '#ffc98a', '#dfeaff'];
    for (let fy = 0; fy < 4; fy++) for (let fx = 0; fx < 4; fx++) {
      const x0 = fx * q, y0 = fy * q, curtain = style === 'glass';
      const [x, y, w, h] = curtain ? [x0 + 5, y0 + 5, q - 10, q - 46] : style === 'metal' ? [x0 + 40, y0 + 46, q - 80, 74] : style === 'plaster' ? [x0 + 70, y0 + 44, q - 140, 158] : [x0 + 58, y0 + 40, q - 116, 164];
      if (style === 'metal' && fy % 2) continue;
      if (curtain) { C.fillStyle = '#3f474d'; C.fillRect(x0, y0, q, q); C.fillStyle = '#566067'; C.fillRect(x0 + 5, y0 + q - 38, q - 10, 34); smooth(x0, y0, q, q, 0.35, 0.6); H.fillStyle = '#d0d0d0'; H.fillRect(x0, y0, q, q); } else {
        C.fillStyle = 'rgba(0,0,0,.28)'; C.fillRect(x - 12, y - 8, w + 24, h + 20); // the shade of the niche
        C.fillStyle = style === 'brick' ? '#e9e2d4' : '#fbf8f0'; C.fillRect(x - 11, y - 20, w + 22, 15); C.fillRect(x - 15, y + h + 5, w + 30, 12); // lintel and sill
        H.fillStyle = '#e6e6e6'; H.fillRect(x - 11, y - 20, w + 22, 15); H.fillRect(x - 15, y + h + 5, w + 30, 12);
        C.fillStyle = style === 'plaster' ? '#4d5b52' : '#33373b'; C.fillRect(x - 5, y - 5, w + 10, h + 10);
        if (style === 'plaster') { C.fillStyle = '#5f7a6c'; for (const sx of [x - 46, x + w + 10]) { C.fillRect(sx, y - 4, 36, h + 8); C.fillStyle = 'rgba(0,0,0,.22)'; for (let k = 0; k < 15; k++) C.fillRect(sx + 3, y + 2 + k * 11, 30, 3); C.fillStyle = '#5f7a6c'; } }
        H.fillStyle = '#303030'; H.fillRect(x - 4, y - 4, w + 8, h + 8);
      }
      const glass = C.createLinearGradient(x, y, x + w * 0.4, y + h), deep = 22 + r() * 22; // what stands behind the glass: dark below, sky above
      glass.addColorStop(0, `rgb(${deep + 74},${deep + 96},${deep + 112})`); glass.addColorStop(0.45, `rgb(${deep + 26},${deep + 38},${deep + 48})`); glass.addColorStop(1, `rgb(${deep},${deep + 8},${deep + 14})`);
      C.fillStyle = glass; C.fillRect(x, y, w, h); smooth(x, y, w, h, curtain ? 0.08 : 0.14, curtain ? 0.75 : 0.35);
      if (!curtain && r() < 0.6) { C.fillStyle = `rgba(226,216,196,${0.35 + r() * 0.4})`; if (r() < 0.5) C.fillRect(x, y, w, h * (0.2 + r() * 0.5)); else { C.fillRect(x, y, w * 0.24, h); C.fillRect(x + w * 0.76, y, w * 0.24, h); } }
      if (r() < 0.42) { const lamp = L.createRadialGradient(x + w / 2, y + h * 0.2, 8, x + w / 2, y + h * 0.4, h); lamp.addColorStop(0, lights[Math.floor(r() * 4)]); lamp.addColorStop(1, '#4a3014'); L.fillStyle = lamp; L.fillRect(x, y, w, h); if (r() < 0.5) { L.fillStyle = 'rgba(0,0,0,.55)'; L.fillRect(x + w * r() * 0.6, y + h * 0.45, w * 0.3, h * 0.55); } }
      const frame = curtain ? '#39414a' : style === 'plaster' ? '#ece6d8' : '#dcd8cf', bar = (bx, by, bw, bh) => { C.fillStyle = frame; C.fillRect(bx, by, bw, bh); L.fillStyle = '#000'; L.fillRect(bx, by, bw, bh); smooth(bx, by, bw, bh, 0.55, 0); H.fillStyle = '#7c7c7c'; H.fillRect(bx, by, bw, bh); };
      if (curtain) bar(x + w / 2 - 3, y, 6, h); else { bar(x + w / 2 - 3, y, 6, h); bar(x, y + h * 0.42, w, 6); bar(x, y, 4, h); bar(x + w - 4, y, 4, h); bar(x, y, w, 4); bar(x, y + h - 4, w, 4); }
    }
    speckle(col, 13); const surface = texture(orm, false);
    return new THREE.MeshStandardMaterial({ map: texture(col), emissiveMap: texture(lit), emissive: '#ffffff', emissiveIntensity: 0, normalMap: bumps(hgt, 2.2), roughnessMap: surface, metalnessMap: surface, roughness: 1, metalness: 1, vertexColors: true });
  }

  /** Shop fronts: 8 in a row, each one bay of 4 m wide and the whole ground floor high. */
  function shops() {
    const W = 2048, H = 280, q = W / 8, col = canvas(W, H), lit = canvas(W, H), orm = canvas(W, H), C = col.getContext('2d'), L = lit.getContext('2d'), O = orm.getContext('2d'), r = random(seed + 77);
    L.fillStyle = '#000'; L.fillRect(0, 0, W, H); O.fillStyle = 'rgb(255,200,0)'; O.fillRect(0, 0, W, H);
    const names = [...SIGNS].sort(() => r() - 0.5);
    for (let i = 0; i < 8; i++) {
      const x = i * q, tone = ['#20362f', '#5a2320', '#22324a', '#3a3a38', '#604a22', '#2c2a38', '#254247', '#4b3427'][i];
      C.fillStyle = tone; C.fillRect(x, 0, q, H); C.fillStyle = 'rgba(255,255,255,.08)'; C.fillRect(x + 4, 66, q - 8, 3); C.fillStyle = '#c9c2b2'; C.fillRect(x, 0, 7, H); C.fillRect(x + q - 7, 0, 7, H);
      C.fillStyle = '#f4ead0'; C.textAlign = 'center'; C.textBaseline = 'middle'; C.font = `700 ${names[i].length > 7 ? 34 : 42}px Georgia, serif`; C.fillText(names[i], x + q / 2, 38, q - 30); L.fillStyle = '#ffdf9c'; L.textAlign = 'center'; L.textBaseline = 'middle'; L.font = C.font; L.fillText(names[i], x + q / 2, 38, q - 30);
      const door = i % 2 ? x + 18 : x + q - 90, show = i % 2 ? x + 100 : x + 18;
      for (const [gx, gw, gy, gh] of [[show, q - 120, 78, 158], [door, 72, 78, 196]]) {
        const inside = C.createLinearGradient(0, gy, 0, gy + gh); inside.addColorStop(0, '#6b5a3e'); inside.addColorStop(0.5, '#3a3128'); inside.addColorStop(1, '#1b1a19'); C.fillStyle = inside; C.fillRect(gx, gy, gw, gh);
        const warm = L.createLinearGradient(0, gy, 0, gy + gh); warm.addColorStop(0, '#ffd795'); warm.addColorStop(1, '#6e4517'); L.fillStyle = warm; L.fillRect(gx, gy, gw, gh);
        O.fillStyle = 'rgb(255,30,90)'; O.fillRect(gx, gy, gw, gh);
      }
      for (let shelf = 0; shelf < 3; shelf++) { // shelves with small goods in quiet colours
        const sy = 150 + shelf * 40, hue = r() * 360; C.fillStyle = 'rgba(200,170,120,.55)'; C.fillRect(show + 4, sy, q - 128, 3);
        for (let gx = show + 8; gx < show + q - 134;) { const gw = 5 + r() * 9, gh = 9 + r() * 20; if (r() < 0.8) { C.fillStyle = `hsl(${hue + r() * 70},${14 + r() * 24}%,${30 + r() * 38}%)`; C.fillRect(gx, sy - gh, gw, gh); L.fillStyle = `rgba(40,20,8,${0.25 + r() * 0.5})`; L.fillRect(gx, sy - gh, gw, gh); } gx += gw + 2 + r() * 5; }
      }
      for (let k = 0; k < 3; k++) { const lx = show + 24 + k * 46; C.fillStyle = '#ffe9bd'; L.fillStyle = '#ffffff'; for (const g of [C, L]) { g.beginPath(); g.arc(lx, 98, 6, 0, 7); g.fill(); } }
      C.strokeStyle = '#d9d2c2'; C.lineWidth = 5; C.strokeRect(show, 78, q - 120, 158); C.strokeRect(door, 78, 72, 196); C.fillStyle = '#e8c870'; C.fillRect(i % 2 ? door + 58 : door + 8, 172, 6, 26);
      C.fillStyle = 'rgba(255,255,255,.10)'; C.beginPath(); C.moveTo(show + 30, 78); C.lineTo(show + 72, 78); C.lineTo(show + 20, 236); C.lineTo(show, 236); C.lineTo(show, 190); C.fill();
    }
    const surface = texture(orm, false); speckle(col, 8);
    return new THREE.MeshStandardMaterial({ map: texture(col), emissiveMap: texture(lit), emissive: '#ffffff', emissiveIntensity: 0.12, roughnessMap: surface, metalnessMap: surface, roughness: 1, metalness: 1, vertexColors: true });
  }

  function ground(kind) {
    const S = 1024, c = canvas(S), g = c.getContext('2d'), h = canvas(S), k = h.getContext('2d'); k.fillStyle = '#909090'; k.fillRect(0, 0, S, S);
    if (kind === 'asphalt') { g.fillStyle = '#6b6a68'; g.fillRect(0, 0, S, S); blotches(g, S, S, 30, 'rgba(40,40,42,.10)', 190); blotches(g, S, S, 18, 'rgba(150,145,135,.08)', 170); g.strokeStyle = 'rgba(22,22,24,.55)'; const r = random(5); for (let i = 0; i < 9; i++) { g.lineWidth = 1 + r() * 2; g.beginPath(); let x = r() * S, y = r() * S; g.moveTo(x, y); for (let n = 0; n < 9; n++) { x += (r() - 0.5) * 120; y += (r() - 0.3) * 80; g.lineTo(x, y); } g.stroke(); } speckle(c, 26); speckle(h, 90); }
    if (kind === 'paving') { const r = random(9), n = 8, q = S / n; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const v = 150 + r() * 16; g.fillStyle = `rgb(${v},${v - 3},${v - 9})`; g.fillRect(x * q, y * q, q, q); k.fillStyle = '#b4b4b4'; k.fillRect(x * q + 2, y * q + 2, q - 4, q - 4); k.fillStyle = '#505050'; k.fillRect(x * q, y * q, q, 2); k.fillRect(x * q, y * q, 2, q); g.fillStyle = 'rgba(60,55,50,.55)'; g.fillRect(x * q, y * q, q, 2); g.fillRect(x * q, y * q, 2, q); } blotches(g, S, S, 34, 'rgba(70,64,58,.07)', 120); speckle(c, 16); }
    if (kind === 'grass') { g.fillStyle = '#4f6b31'; g.fillRect(0, 0, S, S); blotches(g, S, S, 40, 'rgba(120,130,50,.22)', 150); blotches(g, S, S, 30, 'rgba(25,45,15,.3)', 130); const r = random(3); for (let i = 0; i < 26000; i++) { g.strokeStyle = `hsla(${78 + r() * 30},${30 + r() * 25}%,${22 + r() * 26}%,.7)`; const x = r() * S, y = r() * S; g.beginPath(); g.moveTo(x, y); g.lineTo(x + (r() - 0.5) * 6, y - 4 - r() * 8); g.stroke(); } speckle(h, 120); }
    if (kind === 'roof') { g.fillStyle = '#85817a'; g.fillRect(0, 0, S, S); blotches(g, S, S, 40, 'rgba(50,50,50,.10)', 170); speckle(c, 46); g.fillStyle = 'rgba(30,30,30,.4)'; for (let y = 0; y < S; y += 256) g.fillRect(0, y, S, 4); }
    return new THREE.MeshStandardMaterial({ map: texture(c), normalMap: bumps(h, kind === 'paving' ? 1.6 : 0.7), roughness: kind === 'asphalt' ? 0.86 : 0.95, metalness: 0, vertexColors: true });
  }

  const spot = (rgb) => { const c = canvas(128), g = c.getContext('2d'), f = g.createRadialGradient(64, 64, 0, 64, 64, 64); f.addColorStop(0, `rgba(${rgb},.75)`); f.addColorStop(0.45, `rgba(${rgb},.38)`); f.addColorStop(1, `rgba(${rgb},0)`); g.fillStyle = f; g.fillRect(0, 0, 128, 128); return texture(c); };
  const made = {}, MAKE = {
    brick: () => facade('brick'), stone: () => facade('stone'), glass: () => facade('glass'), plaster: () => facade('plaster'), metal: () => facade('metal'), shop: shops,
    asphalt: () => ground('asphalt'), paving: () => ground('paving'), grass: () => ground('grass'), roof: () => ground('roof'),
    plain: () => new THREE.MeshStandardMaterial({ roughness: 0.78, metalness: 0.05, vertexColors: true }), paint: () => new THREE.MeshStandardMaterial({ roughness: 0.7, vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    pool: () => new THREE.MeshBasicMaterial({ map: spot('255,196,120'), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }),
    shade: () => new THREE.MeshBasicMaterial({ map: spot('0,0,0'), transparent: true, opacity: 0.8, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }),
    glow: () => new THREE.MeshStandardMaterial({ color: '#fff4dc', emissive: '#ffd596', emissiveIntensity: 0, roughness: 0.4 }),
  };
  const material = (name) => (made[name] ||= Object.assign(MAKE[name](), { name: `city3d-${name}` }));

  // ---------- writing shapes into the large meshes
  const fields = new Map(), colour = new THREE.Color();
  function bucket(mat, x, z) { const key = `${mat}|${Math.floor(x / FIELD)}|${Math.floor(z / FIELD)}`; let b = fields.get(key); if (!b) fields.set(key, b = { mat, pos: [], nor: [], uv: [], col: [] }); return b; }
  /** One flat face: a corner, its two edges, the picture size in metres, and a colour. `low` darkens the foot of a wall, as dirt and shade do. */
  function face(mat, o, a, b, { uv = null, tint = '#ffffff', low = 1, at = o } = {}) {
    const B = bucket(mat, at[0], at[2]), n = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], l = Math.hypot(...n) || 1, [u0, v0, u1, v1] = uv || [0, 0, 1, 1]; colour.set(tint);
    for (const [s, t] of [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]]) { B.pos.push(o[0] + a[0] * s + b[0] * t, o[1] + a[1] * s + b[1] * t, o[2] + a[2] * s + b[2] * t); B.nor.push(n[0] / l, n[1] / l, n[2] / l); B.uv.push(u0 + (u1 - u0) * s, v0 + (v1 - v0) * t); const k = t ? 1 : low; B.col.push(colour.r * k, colour.g * k, colour.b * k); }
  }
  /** A box standing on y, without its lower face. */
  function box(mat, x, y, z, w, h, d, tint = '#ffffff', { scale = 0, top = true, low = 1, topMat = mat } = {}) {
    const X = x - w / 2, Z = z - d / 2, at = [x, 0, z], uv = (p, q) => (scale ? [0, 0, p / scale, q / scale] : null);
    face(mat, [X, y, Z + d], [w, 0, 0], [0, h, 0], { tint, low, at, uv: uv(w, h) }); face(mat, [X + w, y, Z], [-w, 0, 0], [0, h, 0], { tint, low, at, uv: uv(w, h) });
    face(mat, [X + w, y, Z + d], [0, 0, -d], [0, h, 0], { tint, low, at, uv: uv(d, h) }); face(mat, [X, y, Z], [0, 0, d], [0, h, 0], { tint, low, at, uv: uv(d, h) });
    if (top) face(topMat, [X, y + h, Z + d], [w, 0, 0], [0, 0, -d], { tint, at, uv: uv(w, d) || [0, 0, w / 6, d / 6] });
  }
  const shade = (tint, k) => `#${new THREE.Color(tint).multiplyScalar(k).getHexString()}`;

  /** The four walls of a storey block, with whole windows only. */
  function walls(mat, x, y, z, w, h, d, tint, low = 1) {
    const du = Math.floor(rnd() * 4) / 4, dv = Math.floor(rnd() * 4) / 4, X = x - w / 2, Z = z - d / 2, at = [x, 0, z], uv = (side, k) => { const u = du + k / 4, n = Math.max(1, Math.round(side / BAY)) / 4; return [u, dv, u + n, dv + Math.round(h / FLOOR) / 4]; };
    face(mat, [X, y, Z + d], [w, 0, 0], [0, h, 0], { tint, low, at, uv: uv(w, 0) }); face(mat, [X + w, y, Z], [-w, 0, 0], [0, h, 0], { tint, low, at, uv: uv(w, 1) });
    face(mat, [X + w, y, Z + d], [0, 0, -d], [0, h, 0], { tint, low, at, uv: uv(d, 2) }); face(mat, [X, y, Z], [0, 0, d], [0, h, 0], { tint, low, at, uv: uv(d, 3) });
  }
  const around = (x, z, w, d, fn) => { fn(x, z + d / 2, w, 0, 1); fn(x, z - d / 2, w, 0, -1); fn(x + w / 2, z, d, 1, 0); fn(x - w / 2, z, d, -1, 0); };
  function rim(x, y, z, w, d, high, out, tint) { around(x, z, w, d, (cx, cz, len, nx, nz) => box('plain', cx + nx * (out / 2 - 0.15), y, cz + nz * (out / 2 - 0.15), nx ? out + 0.3 : len + out * 2, high, nz ? out + 0.3 : len + out * 2, tint)); }

  function roofThings(x, y, z, w, d, tall) {
    const n = Math.min(7, 1 + Math.floor(w * d / 70));
    for (let i = 0; i < n; i++) { const s = between(1.2, 2.6), px = x + between(-0.36, 0.36) * w, pz = z + between(-0.36, 0.36) * d; box('plain', px, y, pz, s, between(0.8, 1.5), s * between(0.7, 1.3), pick(['#a9adae', '#8f9496', '#c2c0b8'])); box('plain', px, y + 0.5, pz + s * 0.5, s * 0.7, 0.5, 0.1, '#3c4042'); }
    box('plain', x + w * 0.22, y, z - d * 0.2, 3.2, 2.7, 3.6, '#9b9588'); // the head of the stairs
    if (!tall && w * d > 150 && rnd() < 0.5) { const tx = x - w * 0.24, tz = z + d * 0.2; for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) box('plain', tx + a, y, tz + b, 0.18, 2.4, 0.18, '#3a332d'); drum(tx, y + 2.4, tz, 1.6, 2.6, '#7a5a40'); drum(tx, y + 5, tz, 1.75, 1.2, '#4b4039', 0.05); }
    if (tall) { box('plain', x, y, z, 0.25, between(8, 16), 0.25, '#b5b9bc'); box('plain', x, y, z, w * 0.45, 4, d * 0.45, '#8c9194'); }
  }
  function drum(x, y, z, r, h, tint, end = r, sides = 14) {
    for (let i = 0; i < sides; i++) { const a = i / sides * Math.PI * 2, b = (i + 1) / sides * Math.PI * 2, B = bucket('plain', x, z), p = [[Math.cos(a) * r, 0, Math.sin(a) * r], [Math.cos(a) * end, h, Math.sin(a) * end], [Math.cos(b) * end, h, Math.sin(b) * end], [Math.cos(b) * r, 0, Math.sin(b) * r]]; colour.set(tint);
      for (const k of [0, 1, 2, 0, 2, 3]) { const q = p[k], m = k < 2 ? a : b; B.pos.push(x + q[0], y + q[1], z + q[2]); B.nor.push(Math.cos(m), 0, Math.sin(m)); B.uv.push(0, 0); B.col.push(colour.r, colour.g, colour.b); } }
  }

  /**
   * building({ x, z, width, depth, floors, style, shops, color }): style brick stone glass plaster metal. Its middle stands at x, z.
   * Returns { x, z, width, depth, height }; the same place is added to city.colliders.
   */
  function building({ x = 0, z = 0, width = 16, depth = 14, floors = 5, style = 'brick', shops: front = floors > 1 && style !== 'metal', color = null, y = 0 } = {}) {
    if (!WALLS[style]) throw new Error(`city.building: style is one of ${Object.keys(WALLS).join(', ')}, not "${style}"`);
    const w = Math.max(2, Math.round(width / BAY)) * BAY, d = Math.max(2, Math.round(depth / BAY)) * BAY, tint = color || pick(WALLS[style]), trim = style === 'brick' ? '#d8cdb8' : style === 'glass' ? '#59636b' : shade(tint, 0.82), n = Math.max(1, Math.round(floors));
    let base = y, left = n;
    box('plain', x, y, z, w + 0.3, 0.35, d + 0.3, '#77726a');
    if (front) {
      base = y + SHOP; left = Math.max(0, n - 1); const at = [x, 0, z];
      around(x, z, w, d, (cx, cz, len, nx, nz) => {
        const count = Math.max(1, Math.round(len / 4)), step = len / count, ax = nz, az = -nx, sx = cx - ax * len / 2, sz = cz - az * len / 2;
        const from = Math.floor(rnd() * 8); for (let i = 0; i < count; i++) {
          const k = (from + i * 3) % 8; face('shop', [sx + ax * step * i, y, sz + az * step * i], [ax * step, 0, az * step], [0, SHOP, 0], { at, uv: [k / 8, 0, (k + 1) / 8, 1] });
          if (rnd() < 0.55) { const t = pick(['#8c2f2a', '#2f5d4a', '#2b4a72', '#c9a23c', '#d8d2c4']), mx = sx + ax * step * (i + 0.5), mz = sz + az * step * (i + 0.5), half = step * 0.44, o = [mx - ax * half + nx * 1.3, y + 2.75, mz - az * half + nz * 1.3], e = [ax * half * 2, 0, az * half * 2]; face('plain', o, e, [-nx * 1.3, 0.62, -nz * 1.3], { tint: t, at }); face('plain', [o[0], o[1] - 0.26, o[2]], e, [0, 0.26, 0], { tint: shade(t, 0.85), at }); face('plain', [o[0] + e[0], o[1], o[2] + e[2]], [-e[0], 0, -e[2]], [-nx * 1.3, 0.6, -nz * 1.3], { tint: shade(t, 0.45), at }); }
        }
      });
      rim(x, base - 0.1, z, w, d, 0.42, 0.35, trim);
    }
    // A tower gets narrower on its way up, as the towers of old cities do.
    const parts = left > 11 && style !== 'metal' ? [[Math.round(left * 0.45), 1], [left - Math.round(left * 0.45), 0.72]] : [[left, 1]];
    let top = base, pw = w, pd = d;
    for (const [k, [count, size]] of parts.entries()) {
      if (!count) continue;
      const nw = Math.max(2, Math.round(w * size / BAY)) * BAY, nd = Math.max(2, Math.round(d * size / BAY)) * BAY, h = count * FLOOR;
      if (k) face('roof', [x - pw / 2, top, z + pd / 2], [pw, 0, 0], [0, 0, -pd], { uv: [0, 0, pw / 6, pd / 6], at: [x, 0, z] });
      walls(style, x, top, z, nw, h, nd, tint, front || k ? 1 : 0.72);
      if (style === 'stone' || style === 'brick') for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) box('plain', x + a * nw / 2, top, z + b * nd / 2, 0.7, h, 0.7, trim);
      if (style === 'stone') around(x, z, nw, nd, (cx, cz, len, nx, nz) => { for (let i = 2; i < len / BAY - 1; i += 2) { const o = i * BAY - len / 2; box('plain', cx + nz * o + nx * 0.08, top, cz + nx * o + nz * 0.08, nx ? 0.3 : 0.5, h, nz ? 0.3 : 0.5, trim); } });
      if (style !== 'glass') for (let f = 4; f < count; f += 4) rim(x, top + f * FLOOR - 0.12, z, nw, nd, 0.24, 0.18, trim);
      if (style === 'brick' && count > 2 && nw > 12 && rnd() < 0.6) stairs(x + nw * 0.2, top, z + nd / 2, count);
      if (style === 'plaster') around(x, z, nw, nd, (cx, cz, len, nx, nz) => { if (rnd() < 0.5) return; for (let f = 0; f < count; f++) { const o = (Math.floor(rnd() * (len / BAY - 1)) + 0.5 - Math.floor(len / BAY / 2)) * BAY; balcony(cx + nz * o, top + f * FLOOR + 0.1, cz + nx * o, nx, nz); } });
      top += h; pw = nw; pd = nd;
    }
    if (style === 'plaster' && n < 4) { gable(x, top, z, pw + 0.8, pd + 0.8, pick(['#8a4b35', '#6d4a3c', '#59534e'])); } else {
      rim(x, top, z, pw, pd, 0.9, 0.22, trim); face('roof', [x - pw / 2, top + 0.15, z + pd / 2], [pw, 0, 0], [0, 0, -pd], { uv: [0, 0, pw / 6, pd / 6], at: [x, 0, z] }); roofThings(x, top + 0.15, z, pw, pd, n > 14);
    }
    const out = { x, z, width: w, depth: d, height: top - y }; colliders.push({ minX: x - w / 2, maxX: x + w / 2, minZ: z - d / 2, maxZ: z + d / 2, height: top }); seen.buildings++; return out;
  }
  function gable(x, y, z, w, d, tint) {
    const h = Math.min(w, d) * 0.34, at = [x, 0, z], long = w >= d, a = long ? w : d, b = long ? d : w, P = (u, v, t) => (long ? [x + u, y + t, z + v] : [x + v, y + t, z - u]), sub = (p, q) => p.map((n, i) => n - q[i]);
    for (const s of [1, -1]) { const o = P(-a / 2 * s, b / 2 * s, 0), e = P(a / 2 * s, b / 2 * s, 0), r = P(-a / 2 * s, 0, h); face('plain', o, sub(e, o), sub(r, o), { tint, at, low: 0.85 }); const B = bucket('plain', x, z), t = [P(a / 2 * s, b / 2 * s, 0), P(a / 2 * s, -b / 2 * s, 0), P(a / 2 * s, 0, h)], nn = sub(P(s, 0, 0), P(0, 0, 0)); colour.set('#d9ceb8'); for (const p of t) { B.pos.push(...p); B.nor.push(...nn); B.uv.push(0, 0); B.col.push(colour.r, colour.g, colour.b); } }
    box('plain', x + w * 0.2, y + h * 0.3, z, 0.9, h * 0.95, 0.9, '#7c4a3a');
  }
  function stairs(x, y, z, count) { // an iron fire escape before a brick wall
    const iron = '#26282a'; for (let f = 1; f < count; f++) { const h = y + f * FLOOR; box('plain', x, h, z + 0.65, 4.6, 0.08, 1.3, iron); box('plain', x, h + 0.95, z + 1.28, 4.6, 0.05, 0.05, iron); for (let i = 0; i < 8; i++) box('plain', x - 2.3 + i * 0.657, h, z + 1.28, 0.035, 0.95, 0.035, iron, { top: false }); if (f < count - 1) for (let i = 0; i < 9; i++) box('plain', x - 1.6 + i * 0.36, h + (i + 1) * FLOOR / 10, z + 0.7, 0.32, 0.05, 0.6, iron); }
  }
  function balcony(x, y, z, nx, nz) { const w = 2.6, dpt = 1.1, cx = x + nx * dpt / 2, cz = z + nz * dpt / 2; box('plain', cx, y, cz, nx ? dpt : w, 0.16, nz ? dpt : w, '#d5cbb8'); const fx = x + nx * dpt, fz = z + nz * dpt; box('plain', fx, y + 1, fz, nx ? 0.06 : w, 0.06, nz ? 0.06 : w, '#2b2d2f'); for (let i = 0; i < 9; i++) { const o = -w / 2 + i * w / 8; box('plain', fx + nz * o, y + 0.16, fz + nx * o, 0.04, 0.86, 0.04, '#2b2d2f', { top: false }); } }

  // ---------- streets
  /** A street along x or along z, with kerb lines; pavements come with block(). */
  function road({ x1, z1, x2, z2, width = 12, y = 0.02 }) {
    const along = Math.abs(x2 - x1) >= Math.abs(z2 - z1), len = Math.hypot(x2 - x1, z2 - z1), x = (x1 + x2) / 2, z = (z1 + z2) / 2, lay = (mat, u, v, lu, lv, h, tint) => { const px = along ? x + u : x + v, pz = along ? z + v : z + u, w = along ? lu : lv, d = along ? lv : lu; face(mat, [px - w / 2, h, pz + d / 2], [w, 0, 0], [0, 0, -d], { tint, at: [px, 0, pz], uv: mat === 'paint' ? null : [(px - w / 2) / 9, (pz - d / 2) / 9, (px + w / 2) / 9, (pz + d / 2) / 9] }); };
    for (let u = -len / 2; u < len / 2 - 0.01; u += 48) { const l = Math.min(48, len / 2 - u); lay('asphalt', u + l / 2, 0, l, width, y); }
    roads.push({ x1, z1, x2, z2, width });
    return { lay, len, width, y };
  }
  function lines(r, gaps = []) { // the middle line, the edges, and the stripes to cross before every gap
    const free = (u, m) => gaps.every(([a, b]) => u + m < a || u - m > b), { lay, len, width, y } = r;
    for (let u = -len / 2 + 3; u < len / 2; u += 6) { if (free(u, 5.5)) lay('paint', u, 0, 3, 0.16, y + 0.012, '#d9b43c'); if (width >= 15 && free(u, 5.5)) for (const s of [-1, 1]) lay('paint', u, s * width / 4, 2.4, 0.13, y + 0.012, '#d5d5d0'); }
    for (const [a, b] of gaps) for (const u of [a - 2.4, b + 2.4]) if (Math.abs(u) < len / 2) for (let v = -width / 2 + 0.9; v < width / 2 - 0.5; v += 1.15) lay('paint', u, v + 0.3, 2.6, 0.6, y + 0.012, '#dcdcd6');
  }
  /** A raised pavement with a kerb. */
  function pavement({ x, z, width, depth, y = 0, height = 0.15, mat = 'paving' }) {
    const X = x - width / 2, Z = z - depth / 2; for (let a = 0; a < width - 0.01; a += 48) for (let b = 0; b < depth - 0.01; b += 48) { const w = Math.min(48, width - a), d = Math.min(48, depth - b); face(mat, [X + a, y + height, Z + b + d], [w, 0, 0], [0, 0, -d], { at: [X + a + w / 2, 0, Z + b + d / 2], uv: [(X + a) / 6, (Z + b) / 6, (X + a + w) / 6, (Z + b + d) / 6] }); }
    around(x, z, width, depth, (cx, cz, len, nx, nz) => box('plain', cx - nx * 0.13, y, cz - nz * 0.13, nx ? 0.28 : len, height + 0.012, nz ? 0.28 : len, '#b9b5ac'));
  }

  /**
   * block({ x, z, width, depth, kind, floors: [3, 7] }): one whole block between streets: pavement, buildings in closed rows, trees, lamps, benches.
   * kind: shops downtown homes industry park plaza
   */
  function block({ x = 0, z = 0, width = 70, depth = 70, kind = 'shops', floors = null, walk = 4.2 } = {}) {
    const KINDS = { shops: [['brick', 'brick', 'plaster', 'stone'], [3, 6], 15], downtown: [['glass', 'stone', 'glass', 'brick'], [9, 26], 24], homes: [['plaster', 'brick', 'plaster'], [2, 3], 13], industry: [['metal', 'brick', 'metal'], [2, 3], 26] };
    pavement({ x, z, width, depth });
    const W = width - walk * 2, D = depth - walk * 2;
    if (kind === 'park' || kind === 'plaza') {
      if (kind === 'park') pavement({ x, z, width: W, depth: D, y: 0.15, height: 0.06, mat: 'grass' });
      const n = Math.round(W * D / (kind === 'park' ? 75 : 260)); for (let i = 0; i < n; i++) { const a = between(-0.46, 0.46) * W, b = between(-0.46, 0.46) * D; if (Math.abs(a) > 3 && Math.abs(b) > 3) prop('tree', x + a, z + b, rnd() * 6, between(0.85, 1.35)); }
      if (kind === 'park') { pavement({ x, z, width: 3.2, depth: D, y: 0.2, height: 0.03 }); pavement({ x, z, width: W, depth: 3.2, y: 0.2, height: 0.031 }); }
      drum(x, 0.2, z, 3.6, 0.7, '#a8a297', 3.5, 28); drum(x, 0.2, z, 0.6, 2.2, '#b7b1a5', 0.4); for (const s of [-1, 1]) for (const t of [-1, 1]) { prop('bench', x + s * 6, z + t * 2.6, t > 0 ? Math.PI : 0); prop('lamp', x + s * 9, z + t * 3); }
    } else {
      const k = KINDS[kind]; if (!k) throw new Error(`city.block: kind is one of ${Object.keys(KINDS).join(', ')}, park, plaza, not "${kind}"`);
      const [styles, usual, front] = k, [lo, hi] = floors || usual, deep = Math.min(D * 0.36, kind === 'downtown' ? 24 : 15), apart = kind === 'homes' ? 4 : kind === 'industry' ? 6 : 0.05;
      const row = (from, to, put) => { let at = from; while (to - at > BAY * 2) { let w = Math.round(between(front * 0.75, front * 1.3) / BAY) * BAY; if (to - at - w < BAY * 2.6) w = Math.floor((to - at) / BAY) * BAY; put(at + w / 2, w - 0.02, pick(styles), Math.round(between(lo, hi))); at += w + apart; } };
      const dp = Math.round(deep / BAY) * BAY; for (const s of [-1, 1]) { row(x - W / 2, x + W / 2, (c, w, style, n) => building({ x: c, z: z + s * (D / 2 - dp / 2), width: w, depth: dp, floors: n, style, shops: kind !== 'homes' && kind !== 'industry' })); }
      if (D - dp * 2 > BAY * 4) for (const s of [-1, 1]) row(z - D / 2 + dp + apart, z + D / 2 - dp - apart, (c, d, style, n) => building({ x: x + s * (W / 2 - dp / 2), z: c, width: dp, depth: d, floors: n, style, shops: kind !== 'homes' && kind !== 'industry' }));
    }
    const edge = (len, put) => { for (let u = -len / 2 + 7, i = 0; u < len / 2 - 5; u += 9.5, i++) put(u, i); };
    for (const s of [-1, 1]) { edge(width, (u, i) => street(x + u, z + s * (depth / 2 - 1.1), s > 0 ? 0 : Math.PI, i)); edge(depth, (u, i) => street(x + s * (width / 2 - 1.1), z + u, s > 0 ? Math.PI / 2 : -Math.PI / 2, i)); }
  }
  function street(x, z, turn, i) { if (i % 3 === 0) prop('lamp', x, z, turn); else if (i % 3 === 1) prop('tree', x, z, rnd() * 6, between(0.7, 1)); else prop(pick(['bin', 'hydrant', 'bench', 'post']), x, z, turn + (rnd() < 0.5 ? 0 : Math.PI)); }

  /** town({ columns, rows, block, road, kinds }): streets in a grid with a block in every field. kinds(column, row) may choose the kind. */
  function town({ columns = 5, rows = 5, block: size = 66, road: width = 14, kinds = null } = {}) {
    const step = size + width, W = columns * step + width, D = rows * step + width, mid = (columns - 1) / 2, midR = (rows - 1) / 2;
    const gaps = (n) => Array.from({ length: n + 1 }, (_, i) => { const u = (i - n / 2) * step; return [u - width / 2, u + width / 2]; });
    for (let r = 0; r <= rows; r++) { const z = (r - rows / 2) * step; lines(road({ x1: -W / 2, z1: z, x2: W / 2, z2: z, width }), gaps(columns)); }
    for (let c = 0; c <= columns; c++) { const x = (c - columns / 2) * step; lines(road({ x1: x, z1: -D / 2, x2: x, z2: D / 2, width, y: 0.012 }), gaps(rows)); }
    for (let c = 0; c < columns; c++) for (let r = 0; r < rows; r++) {
      const away = Math.hypot(c - mid, r - midR), kind = kinds?.(c, r) || (away < 1 ? 'downtown' : (c * 7 + r * 5) % 11 === 4 ? 'park' : away < 2.3 ? 'shops' : r === rows - 1 && c > mid ? 'industry' : 'homes');
      block({ x: (c - mid) * step, z: (r - midR) * step, width: size, depth: size, kind });
    }
    for (let c = 0; c <= columns; c++) for (let r = 0; r <= rows; r++) { const x = (c - columns / 2) * step, z = (r - rows / 2) * step, o = width / 2 + 0.9; prop('signal', x + o, z + o, 0); prop('signal', x - o, z - o, Math.PI); }
    pavement({ x: 0, z: 0, width: W + 500, depth: D + 500, y: -0.16, height: 0.1, mat: 'grass' });
    return { width: W, depth: D, step, road: width };
  }

  // ---------- things that stand many times: drawn as instances
  const merged = (parts) => { const pos = [], nor = [], col = [], uv = [], v = new THREE.Vector3(), n3 = new THREE.Matrix3(); for (const [geo, tint, m = new THREE.Matrix4()] of parts) { const g = geo.index ? geo.toNonIndexed() : geo, P = g.attributes.position, N = g.attributes.normal, U = g.attributes.uv; n3.getNormalMatrix(m); colour.set(tint); for (let i = 0; i < P.count; i++) { v.fromBufferAttribute(P, i).applyMatrix4(m); pos.push(v.x, v.y, v.z); v.fromBufferAttribute(N, i).applyMatrix3(n3).normalize(); nor.push(v.x, v.y, v.z); col.push(colour.r, colour.g, colour.b); uv.push(U ? U.getX(i) : 0, U ? U.getY(i) : 0); } } const g = new THREE.BufferGeometry(); for (const [k, a, s] of [['position', pos, 3], ['normal', nor, 3], ['color', col, 3], ['uv', uv, 2]]) g.setAttribute(k, new THREE.Float32BufferAttribute(a, s)); return g; };
  const at = (x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(sx, sy, sz));
  const B3 = (w, h, d) => new THREE.BoxGeometry(w, h, d), CY = (a, b, h, n = 10) => new THREE.CylinderGeometry(a, b, h, n), SP = (r, a = 12, b = 9) => new THREE.SphereGeometry(r, a, b);
  let leafMat = null;
  function leaves() {
    if (leafMat) return leafMat; const S = 256, c = canvas(S), g = c.getContext('2d'), r = random(21);
    for (let i = 0; i < 260; i++) { const a = r() * 6.3, d = Math.sqrt(r()) * 104, x = S / 2 + Math.cos(a) * d, y = S / 2 + Math.sin(a) * d; g.save(); g.translate(x, y); g.rotate(r() * 6.3); g.fillStyle = `hsl(${82 + r() * 34},${34 + r() * 22}%,${20 + r() * 24}%)`; g.beginPath(); g.ellipse(0, 0, 11, 5.5, 0, 0, 7); g.fill(); g.restore(); }
    leafMat = new THREE.MeshStandardMaterial({ map: texture(c), alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.85, vertexColors: true }); return leafMat;
  }
  const PROPS = {
    lamp: () => [[merged([[CY(0.07, 0.11, 6.2, 8), '#2b3033', at(0, 3.1, 0)], [CY(0.2, 0.24, 0.5, 10), '#22272a', at(0, 0.25, 0)], [B3(0.08, 0.08, 1.7), '#2b3033', at(0, 6.15, 0.8)], [B3(0.34, 0.14, 0.75), '#22272a', at(0, 6.12, 1.6)]]), material('plain')], [new THREE.BoxGeometry(0.26, 0.05, 0.62).translate(0, 6.03, 1.6), material('glow')], [new THREE.PlaneGeometry(15, 15).rotateX(-Math.PI / 2).translate(0, 0.03, 1.6), material('pool')]],
    tree: () => { const r = random(33), cards = [], trunk = merged([[CY(0.1, 0.19, 3, 8), '#5b4a3a', at(0, 1.5, 0)], ...[0, 1, 2, 3].map((i) => [CY(0.04, 0.08, 2, 6), '#57473a', at(Math.cos(i * 1.6) * 0.55, 3.4, Math.sin(i * 1.6) * 0.55, Math.sin(i * 1.6) * 0.6, 0, -Math.cos(i * 1.6) * 0.6)]), [B3(1.3, 0.04, 1.3), '#2f2c29', at(0, 0.02, 0)]]);
      for (let i = 0; i < 92; i++) { const a = r() * 6.3, h = r() * 2 - 1, k = Math.sqrt(1 - h * h), d = 0.55 + r() * 0.45, v = 0.55 + (h + 1) * 0.28 + r() * 0.15; cards.push([new THREE.PlaneGeometry(1.5, 1.5), new THREE.Color(v, v, v * 0.9), at(Math.cos(a) * k * 1.9 * d, 4.7 + h * 1.65 * d, Math.sin(a) * k * 1.9 * d, r() * 6, r() * 6, r() * 6)]); }
      const g = merged(cards), P = g.attributes.position, N = g.attributes.normal; for (let i = 0; i < P.count; i++) { const v = new THREE.Vector3(P.getX(i), P.getY(i) - 4.2, P.getZ(i)).normalize(); N.setXYZ(i, v.x, v.y, v.z); } return [[trunk, material('plain')], [g, leaves()]]; },
    bench: () => [[merged([...[0, 1, 2].map((i) => [B3(1.8, 0.05, 0.13), '#8a5f3c', at(0, 0.46, -0.16 + i * 0.16)]), ...[0, 1].map((i) => [B3(1.8, 0.13, 0.05), '#8a5f3c', at(0, 0.68 + i * 0.2, -0.28 - i * 0.05)]), ...[-0.75, 0.75].map((x) => [B3(0.07, 0.9, 0.5), '#2a2c2e', at(x, 0.45, -0.06, -0.08)])]), material('plain')]],
    bin: () => [[merged([[CY(0.27, 0.23, 0.85, 12), '#33463d', at(0, 0.43, 0)], [CY(0.3, 0.3, 0.07, 12), '#1f2a25', at(0, 0.88, 0)]]), material('plain')]],
    hydrant: () => [[merged([[CY(0.12, 0.15, 0.6, 10), '#b3261e', at(0, 0.3, 0)], [SP(0.13), '#b3261e', at(0, 0.62, 0)], [CY(0.06, 0.06, 0.42, 8), '#d8c9a0', at(0, 0.42, 0, 0, 0, Math.PI / 2)]]), material('plain')]],
    post: () => [[merged([[CY(0.06, 0.07, 0.95, 8), '#2c2f31', at(0, 0.47, 0)], [SP(0.08), '#c9a75a', at(0, 0.98, 0)]]), material('plain')]],
    signal: () => [[merged([[CY(0.08, 0.11, 5.4, 8), '#2e3235', at(0, 2.7, 0)], [B3(3.6, 0.1, 0.1), '#2e3235', at(-1.8, 5.3, 0)], ...[-3.3, 0].map((x) => [B3(0.36, 1.05, 0.28), '#1b1d1e', at(x, x ? 5.1 : 3, 0.1)]), ...[-3.3, 0].flatMap((x) => [['#ff4a3a', 0.32], ['#5a4a20', 0], ['#1e4a30', -0.32]].map(([t, y]) => [SP(0.11, 8, 6), t, at(x, (x ? 5.1 : 3) + y, 0.24)]))]), material('plain')]],
  };
  /** prop('lamp' | 'tree' | 'bench' | 'bin' | 'hydrant' | 'post' | 'signal', x, z, turn, size) */
  function prop(kind, x, z, turn = 0, size = 1) { if (!PROPS[kind]) throw new Error(`city.prop: one of ${Object.keys(PROPS).join(', ')}, not "${kind}"`); (props[kind] ||= []).push([x, 0.15, z, turn, size]); if (kind === 'tree') seen.trees++; if (kind === 'lamp') lamps.push(new THREE.Vector3(x + Math.sin(turn) * 1.6, 6, z + Math.cos(turn) * 1.6)); }

  /** finish(): call it once after the last building, road and prop. Only then are they drawn. */
  let done = false;
  function finish() {
    if (done) return root; done = true;
    for (const b of fields.values()) { const g = new THREE.BufferGeometry(); for (const [k, a, s] of [['position', b.pos, 3], ['normal', b.nor, 3], ['uv', b.uv, 2], ['color', b.col, 3]]) g.setAttribute(k, new THREE.Float32BufferAttribute(a, s)); g.computeBoundingSphere(); const m = new THREE.Mesh(g, material(b.mat)), flat = ['asphalt', 'paint', 'grass', 'paving'].includes(b.mat); m.name = `city3d ${b.mat}`; m.castShadow = shadows && !flat; m.receiveShadow = shadows; m.matrixAutoUpdate = false; root.add(m); }
    fields.clear();
    const M = new THREE.Matrix4(), cells = new Map(); // by fields too, so that what stands behind the player is not drawn
    for (const [kind, list] of Object.entries(props)) for (const p of list) { const key = `${kind}|${Math.floor(p[0] / FIELD / 1.5)}|${Math.floor(p[2] / FIELD / 1.5)}`; if (!cells.has(key)) cells.set(key, [kind, []]); cells.get(key)[1].push(p); }
    const shapes = {};
    for (const [kind, list] of cells.values()) for (const [g, m] of (shapes[kind] ||= PROPS[kind]())) { const I = new THREE.InstancedMesh(g, m, list.length); list.forEach(([x, y, z, t, s], i) => I.setMatrixAt(i, M.copy(at(x, y, z, 0, t, 0, s)))); I.castShadow = shadows && kind !== 'bin' && kind !== 'post' && m !== made.pool; I.receiveShadow = shadows; I.computeBoundingSphere(); I.name = `city3d ${kind}`; root.add(I); }
    return root;
  }

  // ---------- cars: the front looks along +z
  const CARS = { sedan: [4.6, 1.84, 1.42, [[-1.25, 0.9], [-0.75, 1.4], [0.45, 1.42], [1.15, 0.96]]], hatch: [4, 1.76, 1.5, [[-1.75, 0.98], [-1.4, 1.46], [0.4, 1.48], [1.05, 0.98]]], suv: [4.8, 1.95, 1.78, [[-2.1, 1.1], [-1.9, 1.74], [0.4, 1.78], [1.15, 1.12]]], sport: [4.5, 1.94, 1.2, [[-1.5, 0.84], [-0.6, 1.18], [0.15, 1.2], [1.05, 0.82]]], van: [5.3, 2, 2.2, [[-2.55, 1.1], [-2.5, 2.16], [1.35, 2.2], [2.15, 1.15]]], taxi: null, police: null };
  const carGeo = {}, shared = {};
  function carMaterial(kind) { return (shared[kind] ||= kind === 'glass' ? new THREE.MeshStandardMaterial({ color: '#10161b', roughness: 0.06, metalness: 0.7 }) : kind === 'front' ? new THREE.MeshStandardMaterial({ color: '#f4f4ee', emissive: '#fff3d6', emissiveIntensity: 0.2, roughness: 0.2 }) : kind === 'back' ? new THREE.MeshStandardMaterial({ color: '#7d1210', emissive: '#ff2a1a', emissiveIntensity: 0.25, roughness: 0.3 }) : new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.2 })); }
  /** car({ kind: 'sedan' | 'hatch' | 'suv' | 'sport' | 'van' | 'taxi' | 'police', color }): add car.object to the scene; car.update(metres driven, steering -1..1). */
  function car({ kind = 'sedan', color = null } = {}) {
    if (!(kind in CARS)) throw new Error(`city.car: kind is one of ${Object.keys(CARS).join(', ')}, not "${kind}"`);
    const shape = CARS[kind] ? kind : 'sedan', [len, wide, , roof] = CARS[shape], tint = color || (kind === 'taxi' ? '#e9b10a' : kind === 'police' ? '#f2f3f4' : pick(['#a3221c', '#1f3d63', '#c8ccd0', '#26292c', '#f0efea', '#4f6b5a', '#8a8f94', '#b5682a'])), o = new THREE.Group(), R = shape === 'suv' || shape === 'van' ? 0.38 : 0.34, belt = roof[0][1], ax = len * 0.3;
    carGeo[shape] ||= (() => {
      const s = new THREE.Shape(), h = len / 2, arch = R + 0.07; s.moveTo(-h + 0.06, 0.34); s.lineTo(-ax - arch, 0.24); s.absarc(-ax, 0.34, arch, Math.PI + 0.25, -0.25, true); s.lineTo(ax - arch, 0.24); s.absarc(ax, 0.34, arch, Math.PI + 0.25, -0.25, true); s.lineTo(h - 0.1, 0.3); s.quadraticCurveTo(h + 0.02, 0.45, h - 0.04, belt - 0.27); s.quadraticCurveTo(h - 0.2, belt - 0.12, roof[3][0] + 0.1, belt + 0.02); s.lineTo(roof[0][0], belt + 0.03); s.quadraticCurveTo(-h + 0.1, belt + 0.01, -h + 0.02, belt - 0.22); s.quadraticCurveTo(-h - 0.04, 0.5, -h + 0.06, 0.34);
      const lie = (g, w) => g.translate(0, 0, -w / 2).rotateY(-Math.PI / 2), body = lie(new THREE.ExtrudeGeometry(s, { depth: wide - 0.16, bevelEnabled: true, bevelSize: 0.05, bevelThickness: 0.08, bevelSegments: 3, curveSegments: 10 }), wide - 0.16);
      const cab = (inset, w, up) => { const c = new THREE.Shape(); roof.forEach(([a, b], i) => { const p = [a + (i < 2 ? inset : -inset), b + (i === 1 || i === 2 ? up : 0)]; if (i) c.lineTo(...p); else c.moveTo(...p); }); return lie(new THREE.ExtrudeGeometry(c, { depth: w - 0.12, bevelEnabled: true, bevelSize: 0.04, bevelThickness: 0.06, bevelSegments: 2 }), w - 0.12); };
      const slope = (g, w) => { const P = g.attributes.position, hi = Math.max(roof[1][1], roof[2][1]); for (let i = 0; i < P.count; i++) P.setX(i, P.getX(i) * (1 - Math.max(0, (P.getY(i) - belt) / (hi - belt)) * (w > 1.9 ? 0.07 : 0.13))); g.computeVertexNormals(); return g; };
      const glass = slope(cab(0, wide - 0.14, -0.03), wide), top = slope(lie(new THREE.ExtrudeGeometry((() => { const c = new THREE.Shape(); c.moveTo(roof[1][0] - 0.02, roof[1][1] - 0.03); c.lineTo(roof[2][0] + 0.02, roof[2][1] - 0.03); c.lineTo(roof[2][0] - 0.06, roof[2][1] + 0.05); c.lineTo(roof[1][0] + 0.06, roof[1][1] + 0.05); return c; })(), { depth: wide - 0.26, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.06, bevelSegments: 2 }), wide - 0.26), wide);
      const pillar = (i, j, t) => { const [a, b] = roof[i], [c, d] = roof[j], l = Math.hypot(c - a, d - b), k = 1 - 0.13 * 0.5; return [-1, 1].map((sd) => [B3(0.07, l, t), '#ffffff', at(sd * (wide / 2 - 0.07) * k, (b + d) / 2, (a + c) / 2, Math.atan2(c - a, d - b), 0, sd * 0.13)]); }, mid = (roof[1][0] + roof[2][0]) / 2;
      return { paint: merged([[body, '#ffffff'], [top, '#ffffff'], ...pillar(0, 1, 0.11), ...pillar(3, 2, 0.08), ...[-1, 1].flatMap((sd) => [[B3(0.06, roof[1][1] - belt, 0.09), '#ffffff', at(sd * (wide / 2 - 0.07) * 0.935, (roof[1][1] + belt) / 2, mid, 0, 0, sd * 0.13)], [B3(0.2, 0.13, 0.12), '#ffffff', at(sd * (wide / 2 + 0.06), belt + 0.08, roof[3][0] - 0.28)]])]), glass,
        dark: merged([[B3(wide - 0.3, 0.16, len - 0.5), '#17181a', at(0, 0.28, 0)], [B3(wide * 0.62, 0.17, 0.06), '#141516', at(0, 0.47, h - 0.02)], [B3(wide * 0.62, 0.13, 0.06), '#141516', at(0, 0.42, -h + 0.01)], [B3(0.5, 0.11, 0.03), '#e9e6da', at(0, 0.42, h + 0.02)], [B3(0.5, 0.11, 0.03), '#e9e6da', at(0, 0.62, -h - 0.03)], ...[-1, 1].flatMap((sd) => [[B3(0.02, 0.5, 0.015), '#1c1d1f', at(sd * (wide / 2 + 0.002), belt - 0.3, mid)], [B3(0.03, 0.03, 0.17), '#c9ccce', at(sd * (wide / 2 + 0.01), belt - 0.14, mid - 0.16)], [B3(0.02, 0.06, len * 0.42), '#1c1d1f', at(sd * (wide / 2 + 0.002), 0.3, 0)]])]),
        front: merged([-1, 1].map((sd) => [B3(0.42, 0.14, 0.1), '#ffffff', at(sd * (wide / 2 - 0.3), belt - 0.3, h - 0.04, -0.12, sd * 0.18)])), back: merged([-1, 1].map((sd) => [B3(0.4, 0.15, 0.08), '#ffffff', at(sd * (wide / 2 - 0.28), belt - 0.2, -h + 0.0, 0, sd * -0.14)])) };
    })();
    shared.wheel ||= merged([[CY(1, 1, 0.66, 24), '#161718', at(0, 0, 0, 0, 0, Math.PI / 2)], [CY(0.66, 0.66, 0.68, 20), '#b9bdc1', at(0, 0, 0, 0, 0, Math.PI / 2)], [CY(0.56, 0.56, 0.7, 20), '#3a3d40', at(0, 0, 0, 0, 0, Math.PI / 2)], ...[0, 1, 2, 3, 4].map((i) => [B3(0.72, 0.6, 0.16), '#c8ccd0', at(0, Math.cos(i * 1.2566) * 0.3, Math.sin(i * 1.2566) * 0.3, i * 1.2566)]), [CY(0.13, 0.13, 0.74, 10), '#d8dbde', at(0, 0, 0, 0, 0, Math.PI / 2)]]);
    const G = carGeo[shape], add = (g, m) => { const x = new THREE.Mesh(g, m); x.castShadow = shadows; x.receiveShadow = shadows; o.add(x); return x; };
    add(G.paint, new THREE.MeshPhysicalMaterial({ color: tint, roughness: 0.34, metalness: 0.35, clearcoat: 0.9, clearcoatRoughness: 0.08 })); add(G.glass, carMaterial('glass')); add(G.dark, carMaterial('dark')); const front = add(G.front, carMaterial('front')), back = add(G.back, carMaterial('back').clone());
    const wheels = [[1, 1], [-1, 1], [1, -1], [-1, -1]].map(([sx, sz]) => { const p = new THREE.Group(), w = new THREE.Mesh(shared.wheel, carMaterial('dark')); w.scale.set(R, R, R); w.castShadow = shadows; p.position.set(sx * (wide / 2 - 0.13), R, sz * ax); p.add(w); o.add(p); return { p, w, steer: sz > 0 }; });
    const high = Math.max(...roof.map((q) => q[1])) + 0.06; let blue = null, red = null;
    if (kind === 'taxi') add(merged([[B3(0.62, 0.2, 0.24), '#fff3c4', at(0, high + 0.1, 0)]]), material('glow'));
    if (kind === 'police') { add(merged([[B3(0.05, 0.3, 2.1), '#1d3f8f', at(wide / 2 + 0.03, 0.62, 0)], [B3(0.05, 0.3, 2.1), '#1d3f8f', at(-wide / 2 - 0.03, 0.62, 0)], [B3(1.2, 0.05, 0.3), '#202224', at(0, high, 0)]]), carMaterial('dark')); const bulb = (c, x) => { const m = add(new THREE.BoxGeometry(0.5, 0.12, 0.26).translate(x, high + 0.08, 0), new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.3 })); return m.material; }; blue = bulb('#2450ff', 0.3); red = bulb('#ff2418', -0.3); }
    const under = new THREE.Mesh((shared.under ||= new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)), material('shade')); under.scale.set(wide * 1.5, 1, len * 1.22); under.position.y = 0.03; o.add(under);
    seen.cars++; let clock = 0;
    return { object: o, wheels, length: len, width: wide, front, /** metres since the last call, steering -1..1, { brake, siren, dt } */ update(metres = 0, steering = 0, { brake = false, siren = false, dt = 1 / 60 } = {}) { for (const k of wheels) { k.w.rotation.x += metres / R; if (k.steer) k.p.rotation.y = steering * 0.5; } back.material.emissiveIntensity = brake ? 2.4 : 0.25 + night * 0.8; clock += dt; if (blue) { const on = siren && clock % 0.5 < 0.25; blue.emissiveIntensity = on ? 5 : 0.3; red.emissiveIntensity = siren && !on ? 5 : 0.3; } } };
  }

  // ---------- people: one skinned mesh each, so each costs one drawing call
  const J = { hips: [null, 0, 0.94, 0], chest: ['hips', 0, 0.24, 0], head: ['chest', 0, 0.35, 0], armL: ['chest', 0.205, 0.25, 0], foreL: ['armL', 0, -0.28, 0], armR: ['chest', -0.205, 0.25, 0], foreR: ['armR', 0, -0.28, 0], legL: ['hips', 0.095, -0.04, 0], shinL: ['legL', 0, -0.43, 0], legR: ['hips', -0.095, -0.04, 0], shinR: ['legR', 0, -0.43, 0] }, NAMES = Object.keys(J);
  /** person({ top, trousers, skin, hair, woman, size }): add person.object to the scene; the face looks along +z. person.update(dt, speed in m/s) walks, runs or stands. */
  function person({ top = pick(['#7a2f2b', '#2e4a63', '#d8d3c8', '#4c5a44', '#1f2225', '#c08a3e', '#6a4a6e', '#8fa3ad']), trousers = pick(['#2a3442', '#3a3a3c', '#5a4c3c', '#1d1f22', '#6d6a60']), skin = pick(['#f0c8a8', '#d9a47c', '#b57a52', '#8a5636', '#5c3a26']), hair = pick(['#8a5636', '#5c3a26', '#b57a52'].includes(skin) ? ['#1b1512', '#241a15', '#4b4744'] : ['#1b1512', '#3a271b', '#6b4a2c', '#a88650', '#75716c']), woman = rnd() < 0.5, size = between(0.94, 1.05), shoes = pick(['#1c1a19', '#4a3626', '#d9d7d2']) } = {}) {
    const C = (r, l) => new THREE.CapsuleGeometry(r, l, 5, 10), sh = woman ? 0.9 : 1, hip = woman ? 1.06 : 1, dark = shade(top, 0.72), coat = rnd() < 0.35 ? 0.76 : 0.89, sleeve = rnd() < 0.65 ? top : skin;
    // A tube through rings [y, x, z, half width, half depth, { bone: weight }]: the skin bends at a joint and never opens there.
    const loft = (rings, sides = 14) => {
      const pos = [], nor = [], own = [], dot = (k, i) => { const [y, x, z, a, b] = rings[k], t = i / sides * Math.PI * 2, c = Math.cos(t), q = Math.sin(t), l = Math.hypot(c * b, q * a) || 1, up = k && k < rings.length - 1 ? (rings[k + 1][3] - rings[k - 1][3]) / (rings[k + 1][0] - rings[k - 1][0] || 1) : 0; pos.push(x + c * a, y, z + q * b); nor.push(c * b / l, -up * 0.8, q * a / l); own.push(rings[k][5]); };
      for (let k = 0; k < rings.length - 1; k++) for (let i = 0; i < sides; i++) for (const [dk, di] of [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]]) dot(k + dk, i + di);
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); return [own, g];
    };
    const H = { hips: 1 }, K = { chest: 1 }, parts = [
      [...loft([[0.82, 0, 0, 0.02, 0.02, H], [0.84, 0, 0, 0.12 * hip, 0.085, H], [0.9, 0, 0, 0.158 * hip, 0.108, H], [0.96, 0, 0, 0.14, 0.095, H]]), trousers],
      [...loft([[coat, 0, 0, 0.176 * hip, 0.13, H], [0.94, 0, 0, 0.168 * hip, 0.12, H], [1.02, 0, 0, 0.152 * sh, 0.11, H], [1.1, 0, 0, 0.148 * sh, 0.106, { hips: 0.5, chest: 0.5 }], [1.2, 0, 0.004, 0.162 * sh, 0.116, K], [1.31, 0, 0.006, 0.182 * sh, 0.122, K], [1.4, 0, 0, 0.19 * sh, 0.108, K], [1.445, 0, -0.004, 0.158 * sh, 0.088, K], [1.475, 0, -0.006, 0.095, 0.072, K], [1.492, 0, -0.004, 0.062, 0.06, K]], 20), top],
      [...loft([[1.44, 0, 0, 0.056, 0.056, K], [1.52, 0, 0.004, 0.05, 0.052, { chest: 0.5, head: 0.5 }], [1.6, 0, 0.012, 0.048, 0.052, { head: 1 }]]), skin], ['chest', new THREE.TorusGeometry(0.061, 0.013, 6, 16), dark, at(0, 0.31, -0.003, Math.PI / 2 + 0.12)],
      ['head', SP(0.105, 18, 14), skin, at(0, 0.13, 0.008, 0, 0, 0, 0.82, 1.14, 0.94)], ['head', SP(0.07, 12, 9), skin, at(0, 0.064, 0.028, 0, 0, 0, 0.82, 0.8, 0.9)], ['head', SP(0.019, 8, 6), skin, at(0, 0.112, 0.106, 0, 0, 0, 0.7, 1.25, 0.9)], ['head', SP(0.112, 18, 12), hair, at(0, 0.162, -0.02, 0, 0, 0, 0.87, 1.06, 0.96)],
      ...[-1, 1].flatMap((d) => [['head', SP(0.013, 8, 6), '#e9e4dc', at(d * 0.034, 0.135, 0.093, 0, 0, 0, 1, 0.55, 0.6)], ['head', SP(0.0075, 8, 6), '#2a1d16', at(d * 0.034, 0.135, 0.0985, 0, 0, 0, 1, 0.85, 0.6)], ['head', B3(0.034, 0.007, 0.01), hair, at(d * 0.035, 0.157, 0.097, 0, 0, d * -0.08)], ['head', SP(0.022, 8, 6), skin, at(d * 0.088, 0.125, 0, 0, 0, 0, 0.5, 1.2, 0.8)]]), ['head', B3(0.036, 0.007, 0.01), shade(skin, 0.62), at(0, 0.078, 0.091)],
      ...(woman ? [['head', C(0.085, 0.14), hair, at(0, 0.06, -0.055, 0, 0, 0, 0.95, 1, 0.6)]] : []),
      ...[['L', 1], ['R', -1]].flatMap(([n, d]) => { const A = `arm${n}`, F = `fore${n}`, G = `leg${n}`, S = `shin${n}`, x = d * 0.205 * sh, l = d * 0.095, one = (b) => ({ [b]: 1 }), two = (b, c, k) => ({ [b]: 1 - k, [c]: k });
        return [
          [...loft([[1.475, x * 0.72, -0.004, 0.02, 0.03, two('chest', A, 0.3)], [1.462, x * 0.86, 0, 0.05, 0.056, two('chest', A, 0.5)], [1.42, x * 0.96, 0, 0.058, 0.062, one(A)], [1.34, x, 0, 0.053, 0.058, one(A)], [1.22, x, 0, 0.046, 0.05, one(A)], [1.15, x, 0, 0.043, 0.047, two(A, F, 0.5)], [1.08, x, 0, 0.042, 0.045, one(F)], [sleeve === top ? 0.9 : 1.1, x, 0, sleeve === top ? 0.037 : 0.046, sleeve === top ? 0.039 : 0.05, one(F)]], 12), top],
          [...loft([[1.16, x, 0, 0.034, 0.036, one(F)], [0.98, x, 0, 0.032, 0.034, one(F)], [0.88, x, 0, 0.022, 0.028, one(F)]], 10), skin], [F, SP(0.042, 10, 8), skin, at(0, -0.295, 0.008, 0, 0, 0, 0.58, 1.35, 0.95)], [F, C(0.011, 0.045), skin, at(-d * 0.006, -0.285, 0.042, 0.5)],
          [...loft([[0.97, l * 0.85, 0, 0.078, 0.095, H], [0.89, l * 0.95, 0, 0.088, 0.1, two('hips', G, 0.5)], [0.78, l, 0, 0.084, 0.094, one(G)], [0.62, l, 0, 0.07, 0.077, one(G)], [0.52, l, 0.002, 0.061, 0.066, two(G, S, 0.25)], [0.47, l, 0.003, 0.059, 0.064, two(G, S, 0.5)], [0.42, l, 0, 0.059, 0.063, two(G, S, 0.75)], [0.32, l, -0.008, 0.059, 0.064, one(S)], [0.18, l, -0.004, 0.053, 0.058, one(S)], [0.07, l, 0, 0.055, 0.063, one(S)]]), trousers],
          [S, C(0.046, 0.14), shoes, at(0, -0.425, 0.05, Math.PI / 2, 0, 0, 0.95, 1, 0.85)], [S, B3(0.085, 0.02, 0.24), '#161514', at(0, -0.46, 0.05)],
        ]; }),
    ];
    const bones = {}, world = {}; for (const n of NAMES) { const [up, x, y, z] = J[n], b = new THREE.Bone(); b.position.set(x * (n.startsWith('arm') ? sh : 1), y, z); bones[n] = b; world[n] = new THREE.Vector3(...b.position).add(up ? world[up] : new THREE.Vector3()); if (up) bones[up].add(b); }
    const weights = [], geo = merged(parts.map(([n, g, t, m]) => {
      if (Array.isArray(n)) { weights.push(...n); return [g, t]; }
      const c = g.index ? g.index.count : g.attributes.position.count; for (let k = 0; k < c; k++) weights.push({ [n]: 1 }); return [g, t, new THREE.Matrix4().makeTranslation(world[n].x, world[n].y, world[n].z).multiply(m)];
    })), total = geo.attributes.position.count, si = new Uint16Array(total * 4), sw = new Float32Array(total * 4); weights.forEach((w, i) => Object.entries(w).forEach(([n, k], j) => { si[i * 4 + j] = NAMES.indexOf(n); sw[i * 4 + j] = k; }));
    geo.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4)); geo.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
    const mesh = new THREE.SkinnedMesh(geo, (shared.cloth ||= new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82 }))), o = new THREE.Group(); mesh.add(bones.hips); mesh.bind(new THREE.Skeleton(NAMES.map((n) => bones[n]))); mesh.castShadow = shadows; mesh.receiveShadow = shadows; mesh.frustumCulled = true; geo.computeBoundingSphere(); geo.boundingSphere.radius *= 1.3; o.add(mesh); o.scale.setScalar(size); seen.people++;
    let phase = rnd() * 6, pace = 0;
    return { object: o, bones, mesh, update(dt = 1 / 60, speed = 0) {
      dt = Math.min(0.1, Math.max(0, dt || 0));
      pace += (speed - pace) * Math.min(1, dt * 8); const run = Math.min(1, Math.max(0, (pace - 2.2) / 2.5)), a = Math.min(1, pace / 1.3); phase += dt * (pace > 0.05 ? 4.2 + pace * 1.9 : 1.2); const s = Math.sin(phase), c = Math.cos(phase), leg = a * (0.5 + run * 0.42);
      bones.legL.rotation.x = -s * leg; bones.legR.rotation.x = s * leg; bones.shinL.rotation.x = a * (0.12 + run * 0.35 + Math.max(0, c) * (0.75 + run * 0.8)); bones.shinR.rotation.x = a * (0.12 + run * 0.35 + Math.max(0, -c) * (0.75 + run * 0.8));
      bones.armL.rotation.x = s * a * (0.45 + run * 0.5); bones.armR.rotation.x = -s * a * (0.45 + run * 0.5); bones.armL.rotation.z = 0.08; bones.armR.rotation.z = -0.08; bones.foreL.rotation.x = bones.foreR.rotation.x = -0.15 - a * 0.2 - run * 1.1;
      bones.hips.position.y = 0.94 - a * 0.025 + Math.abs(c) * a * (0.03 + run * 0.03); bones.hips.rotation.y = s * a * 0.09; bones.chest.rotation.set(run * 0.18 + a * 0.02 + (1 - a) * Math.sin(phase) * 0.012, -s * a * 0.16, 0); bones.head.rotation.y = s * a * 0.07 + (1 - a) * Math.sin(phase * 0.31) * 0.35;
    } };
  }

  // ---------- day and night
  let sun = null, hemi = null, sky = null, pmrem = null, env = null, envHour = -99, hour = 15, night = 0, pools = [], far = 420;
  const SKY = [[0, '#060a16', '#111a2c', '#1a2438', 0.02], [5, '#16203c', '#4a4560', '#2c3348', 0.1], [6.5, '#4a6f9f', '#f0b184', '#8f8a90', 0.9], [9, '#3f78b8', '#c4d6e2', '#9aa39c', 2.6], [15, '#3a74b6', '#cbd9e0', '#a09f92', 2.9], [18, '#3f5f94', '#f2b27a', '#8f8079', 1.9], [19.6, '#1d2747', '#b5604e', '#40404f', 0.35], [21, '#080d1c', '#1b2338', '#1c2638', 0.03], [24, '#060a16', '#111a2c', '#1a2438', 0.02]];
  const mix = (h) => { const i = Math.max(1, SKY.findIndex((s) => s[0] >= h)), a = SKY[i - 1], b = SKY[i], t = (h - a[0]) / (b[0] - a[0]), m = (k) => new THREE.Color(a[k]).lerp(new THREE.Color(b[k]), t); return { high: m(1), low: m(2), fill: m(3), power: a[4] + (b[4] - a[4]) * t }; };
  /** light({ hour: 15, distance: 420 }): sun, sky, soft light, fog, reflections and lamps. Use no lights and no sky of your own beside it. */
  function light({ hour: h = 15, distance = 420, shadow = 90 } = {}) {
    far = distance; if (!sun) {
      sun = new THREE.DirectionalLight('#ffffff', 3); sun.castShadow = shadows; sun.shadow.mapSize.set(2048, 2048); Object.assign(sun.shadow.camera, { left: -shadow, right: shadow, top: shadow, bottom: -shadow, near: 1, far: 420 }); sun.shadow.camera.updateProjectionMatrix(); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.06; hemi = new THREE.HemisphereLight('#ffffff', '#777777', 0.5); scene.add(sun, sun.target, hemi);
      sky = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20), new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false, uniforms: { high: { value: new THREE.Color() }, low: { value: new THREE.Color() }, sun: { value: new THREE.Vector3() }, glow: { value: new THREE.Color() }, night: { value: 0 }, drift: { value: 0 } },
        vertexShader: 'varying vec3 d; void main(){ d = position; vec4 p = projectionMatrix * vec4(mat3(modelViewMatrix) * position, 1.); gl_Position = p.xyww; }',
        fragmentShader: `varying vec3 d; uniform vec3 high, low, sun, glow; uniform float night, drift;
          float h2(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); } float n2(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); return mix(mix(h2(i), h2(i+vec2(1,0)), f.x), mix(h2(i+vec2(0,1)), h2(i+vec2(1,1)), f.x), f.y); }
          float cloud(vec2 p){ float a = .5, s = 0.; for(int i=0;i<5;i++){ s += a*n2(p); p = p*2.03 + 7.1; a *= .5; } return s; }
          void main(){ vec3 v = normalize(d); float up = max(v.y, 0.); vec3 c = mix(low, high, pow(smoothstep(0., .75, up), .6)); float s = max(dot(v, sun), 0.); c += glow * (pow(s, 8.) * .22 + pow(s, 90.) * .5 + smoothstep(.9993, .9997, s) * 9.);
            if(v.y > .02){ vec2 p = v.xz / (v.y + .16) * 1.5 + drift; float k = smoothstep(.5, .78, cloud(p)) * smoothstep(.04, .34, v.y); vec3 w = mix(low * 1.05 + .06, vec3(1.) * (.35 + .65 * (1.-night)), .55) + glow * pow(s, 6.) * .25; c = mix(c, w * (1. - night * .8), k * .8); vec2 q = v.xz / (v.y + .6) * 120., g = floor(q); float st = smoothstep(.13, .0, length(fract(q) - .25 - .5 * vec2(h2(g + 1.), h2(g + 2.)))); c += night * st * step(.93, h2(g)) * (1.-k) * (.3 + h2(g + 3.)); }
            gl_FragColor = vec4(c, 1.); #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`.replace('vec4(c, 1.); #include', 'vec4(c, 1.);\n#include') })); sky.frustumCulled = false; sky.renderOrder = -1000; sky.name = 'city3d sky'; scene.add(sky);
      for (let i = 0; i < 4; i++) { const p = new THREE.SpotLight('#ffcf8f', 0, 24, 1.15, 0.9, 1.3); scene.add(p, p.target); pools.push(p); }
      if (renderer) { renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1; if (shadows) { renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap; } pmrem = new THREE.PMREMGenerator(renderer); }
    }
    setHour(h); update(0);
  }
  function setHour(h) {
    hour = ((h % 24) + 24) % 24; if (!sun) return; const m = mix(hour), a = (hour - 6) / 12 * Math.PI, day = hour > 5.6 && hour < 18.9, dir = day ? new THREE.Vector3(Math.cos(a) * 0.8, Math.max(0.14, Math.sin(a) * 1.25), 0.5) : new THREE.Vector3(-0.4, 0.8, 0.5); dir.normalize(); night = Math.min(1, Math.max(0, 1 - m.power / 1.3));
    sun.userData.dir = dir; sun.color.copy(day ? new THREE.Color('#ffffff').lerp(m.low, 0.55 - Math.min(0.4, m.power * 0.14)) : new THREE.Color('#9db4e8')); sun.intensity = day ? m.power * 1.1 : 0.9; hemi.color.copy(m.high).lerp(m.low, 0.75).lerp(new THREE.Color(night > 0.5 ? '#7d8fc0' : '#ffffff'), 0.35); hemi.groundColor.copy(m.fill).lerp(new THREE.Color('#6d6252'), 0.4); hemi.intensity = 0.7 + night * 0.9;
    const u = sky.material.uniforms; u.high.value.copy(m.high); u.low.value.copy(m.low); u.sun.value.copy(dir); u.glow.value.copy(day ? sun.color : new THREE.Color('#2a3350')); u.night.value = night;
    scene.fog ||= new THREE.Fog('#ffffff', 60, far); scene.fog.color.copy(m.low); scene.fog.near = far * 0.22; scene.fog.far = far; if (!scene.background) scene.background = scene.fog.color;
    for (const n of ['brick', 'stone', 'glass', 'plaster', 'metal']) material(n).emissiveIntensity = night * 1.15; material('shop').emissiveIntensity = 0.12 + night * 1.5; material('glow').emissiveIntensity = night * 7; material('pool').opacity = night * 0.34; material('pool').visible = night > 0.05; carMaterial('front').emissiveIntensity = 0.2 + night * 4;
    if (pmrem && Math.abs(hour - envHour) > 0.4) { envHour = hour; const s = new THREE.Scene(), b = sky.clone(), old = env, tone = renderer.toneMapping; renderer.toneMapping = THREE.NoToneMapping; b.material = sky.material.clone(); for (const k of ['high', 'low']) { const c = b.material.uniforms[k].value, grey = (c.r + c.g + c.b) / 3; c.lerp(new THREE.Color(grey, grey, grey), 0.6); } b.scale.setScalar(50); b.material.depthTest = true; b.material.vertexShader = 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }'; s.add(b); const floor = new THREE.Mesh(new THREE.CircleGeometry(50, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: m.fill.clone().multiplyScalar(0.55) })); floor.position.y = -1; s.add(floor); env = pmrem.fromScene(s, 0.02, 0.1, 100); scene.environment = env.texture; scene.environmentIntensity = 0.75; renderer.toneMapping = tone; old?.dispose(); b.material.dispose(); floor.geometry.dispose(); floor.material.dispose(); }
  }
  /** update(dt, place): each frame, with the player or the camera: the shadows and the lamps that shine stay around it. */
  const near = new THREE.Vector3(); let wait = 0;
  function update(dt = 1 / 60, place = null) {
    dt = Math.min(0.1, Math.max(0, dt || 0)); if (!sun) return; const p = place?.position || place || near; near.set(p.x || 0, p.y || 0, p.z || 0); const grid = sun.shadow.camera.right * 2 / 2048 * 8, x = Math.round(near.x / grid) * grid, z = Math.round(near.z / grid) * grid; sun.target.position.set(x, 0, z); sun.position.set(x, 0, z).addScaledVector(sun.userData.dir, 190); sky.material.uniforms.drift.value += dt * 0.004;
    if ((wait -= dt) > 0) return; wait = 0.25; const on = night > 0.25 ? [...lamps].sort((a, b) => a.distanceToSquared(near) - b.distanceToSquared(near)).slice(0, pools.length) : []; pools.forEach((s, i) => { s.intensity = on[i] ? night * 95 : 0; s.visible = true; if (on[i]) { s.position.copy(on[i]); s.target.position.set(on[i].x, 0, on[i].z); } });
  }

  const city = { root, colliders, lamps, roads, seen, building, road, lines, pavement, block, town, prop, finish, car, person, light, setHour, update, material, get hour() { return hour; }, get night() { return night; },
    /** Whether a circle stands in a building. */ blocked(x, z, r = 0.4) { return colliders.some((c) => x > c.minX - r && x < c.maxX + r && z > c.minZ - r && z < c.maxZ + r); } };
  (globalThis.__city3d ||= []).push(city); return city;
}
export default createCity;
