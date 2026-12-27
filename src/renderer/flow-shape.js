/* DROPs renderer — which graph an answer is: every word is one point, and the kind of answer decides how they stand. */
(function (scope) {
  'use strict';
  const TAU = Math.PI * 2;
  /** @typedef {{ text: string, block: number, list?: 'ol' | 'ul' | '', code?: boolean, indent?: number }} Word */

  /** Steps, a list, code, two things side by side, or plain sentences; and which words belong together. */
  function read(/** @type {Word[]} */ words) {
    /** @type {{ ids: number[], first: Word }[]} */
    const blocks = [];
    words.forEach((w, i) => { if (i && words[i - 1].block === w.block) blocks[blocks.length - 1].ids.push(i); else blocks.push({ ids: [i], first: w }); });
    const count = (/** @type {(w: Word) => any} */ is) => blocks.filter((b) => is(b.first)).length;
    if (count((w) => w.code) >= 2 && words.filter((w) => w.code).length * 2 > words.length) return { kind: 'code', groups: blocks };
    if (count((w) => w.list === 'ol') >= 2) return { kind: 'steps', groups: blocks };
    if (count((w) => w.list === 'ul') >= 2) return { kind: 'list', groups: blocks };
    if (blocks.length === 2 && blocks.every((b) => b.ids.length > 2 && b.ids.slice(0, 2).some((i) => words[i].text.endsWith(':')))) return { kind: 'two', groups: blocks };
    const groups = blocks.flatMap((b) => {
      /** @type {typeof blocks} */
      const out = [{ ids: [], first: b.first }];
      b.ids.forEach((i, n) => {
        out[out.length - 1].ids.push(i);
        if (n < b.ids.length - 1 && out[out.length - 1].ids.length > 1 && /[.!?।]["'”’)]?$/.test(words[i].text)) out.push({ ids: [], first: b.first });
      });
      return out;
    });
    return { kind: groups.length > 1 ? 'talk' : 'line', groups };
  }

  /** Places from -1 to 1 for every word, the word each one grows from (-1: none), and the links. `wide` is width to height. */
  function shape(/** @type {Word[]} */ words, wide = 2.6) {
    const { kind, groups } = read(words), G = groups.length;
    const points = words.map(() => ({ x: 0, y: 0, from: -1 })), links = /** @type {number[][]} */ ([]);
    const set = (i, x, y, from) => { points[i] = { x, y, from }; if (from >= 0) links.push([from, i]); };
    const wheel = (ids, x, y, from, R = 1) => {
      const [hub, ...rest] = ids;
      set(hub, x, y, from);
      rest.forEach((i, n) => { const a = -Math.PI / 2 + n / rest.length * TAU; set(i, x + Math.cos(a) / wide * R, y + Math.sin(a) * R, hub); if (n) links.push([rest[n - 1], i]); });
      if (rest.length > 2) links.push([rest[rest.length - 1], rest[0]]);
    };
    if (kind === 'line') { if (G) wheel(groups[0].ids, 0, 0, -1); }
    else if (kind === 'two') groups.forEach((g, n) => wheel(g.ids, n ? .54 : -.54, 0, n ? groups[0].ids[0] : -1, Math.min(1, .44 * wide)));
    else if (kind === 'steps') {
      // A path from step to step; the words of a step fan out from it.
      const R = Math.min(.62, 1.55 * wide / G / 2);
      groups.forEach(({ ids: [hub, ...rest] }, n) => {
        const x = -.88 + n / (G - 1) * 1.76, y = n % 2 ? .34 : -.34;
        set(hub, x, y, n ? groups[n - 1].ids[0] : -1);
        rest.forEach((i, m) => { const a = (n % 2 ? 1 : -1) * Math.PI / 2 + (rest.length > 1 ? (m / (rest.length - 1) - .5) * Math.min(4.3, rest.length * .72) : 0); set(i, x + Math.cos(a) * R / wide, y + Math.sin(a) * R, hub); });
      });
    } else if (kind === 'list') {
      // One root, a branch for every item.
      const head = groups[0].first.list ? null : groups[0], items = head ? groups.slice(1) : groups, long = Math.max(2, ...items.map((g) => g.ids.length));
      head?.ids.forEach((i, n) => set(i, -1 + n / head.ids.length * .46, Math.sin(n * 1.9) * .1, n ? head.ids[n - 1] : -1));
      items.forEach((g, n) => {
        const y = items.length < 2 ? 0 : (n / (items.length - 1) * 2 - 1) * .86, root = head ? head.ids[head.ids.length - 1] : n ? items[n - 1].ids[0] : -1;
        g.ids.forEach((i, m) => set(i, -.3 + m * Math.min(.19, 1.3 / (long - 1)), y + (m ? Math.sin(m * 1.7 + n) * .085 : 0), m ? g.ids[m - 1] : root));
      });
    } else if (kind === 'code') {
      // Lines as they are indented, each hanging from the line it is inside.
      const deep = (g) => Math.min(12, g.first.indent || 0) * .09, z = Math.min(1, 2 / Math.max(...groups.map((g) => deep(g) + g.ids.length * .26)));
      groups.forEach((g, n) => {
        let up = n ? groups[0].ids[0] : -1;
        for (let q = n - 1; q >= 0; q--) if (deep(groups[q]) < deep(g)) { up = groups[q].ids[0]; break; }
        g.ids.forEach((i, m) => set(i, -.95 + (deep(g) + m * .26) * z, (n / (G - 1) * 2 - 1) * .98, m ? g.ids[m - 1] : up));
      });
    } else {
      // Every sentence is a ring of its words, as large as it is long; the rings hold hands in reading order.
      const size = groups.map((g) => Math.sqrt(g.ids.length + 1.5)), gap = Math.min(.2, 1 / G), all = size.reduce((a, b) => a + b, 0), z = Math.min((2 - gap * (G - 1)) / 2 / all, .9 / wide / Math.max(...size));
      let x = -(all * z * 2 + gap * (G - 1)) / 2, last = -1;
      groups.forEach(({ ids }, n) => {
        const R = size[n] * z, m = ids.length, y = G < 3 ? 0 : n % 2 ? .1 : -.1;
        x += R;
        ids.forEach((i, q) => { const a = Math.PI + q / m * TAU; set(i, x + Math.cos(a) * R, y + Math.sin(a) * R * wide, q ? ids[q - 1] : last); });
        if (m > 2) links.push([ids[m - 1], ids[0]]);
        if (m > 6) for (let q = 0; q < m; q += 2) links.push([ids[q], ids[(q + 2) % m - (q + 2) % m % 2]]);
        last = ids[Math.floor(m / 2)]; x += R + gap;
      });
    }
    return { kind, points, links };
  }
  const api = { read, shape };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else scope.FlowShape = api;
})(typeof window !== 'undefined' ? window : globalThis);
