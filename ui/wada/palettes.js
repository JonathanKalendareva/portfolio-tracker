// The Wada design's palettes. Turns one of Sanzo Wada's colour combinations into the tokens of the
// interface, following one colour rule for dashboards:
// large areas neutral, one colour for action, colour over an area only as a derived tint, the rest
// on small data marks. A plain script, so index.html can colour the page before its first paint;
// Node can load it too, for checking (tools/check-palettes.mjs).
//
// To add a combination: give it an entry in C (its colours, exactly as the dictionary lists them)
// and one in COMBOS (which colour does what in each theme), then run the check.
//
// What each of a combination's colours may do depends on how light it is:
//   dark   light theme: the action colour      ·  dark theme: lends its hue to a soft fill
//   pale   light theme: a small soft fill      ·  dark theme: the action colour
//   mid    a data mark in both themes
// One colour, one job: the action colour is on nothing that cannot be pressed, chosen or focused,
// and a data mark is never the action colour. A colour is used exactly as Wada gives it wherever
// it meets the contrast its job needs; where it does not, the nearest step of the same hue that
// does is used instead, and the page's footer says so.
(function (root) {
  // ---- colour maths: sRGB <-> OKLCH, WCAG 2 contrast ----------------------------------------
  const hexToRgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => v / 255); };
  const rgbToHex = (rgb) => '#' + rgb.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('');
  const toLin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const toGam = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.max(v, 0) ** (1 / 2.4) - 0.055);
  function toOklch(hex) {
    const [r, g, b] = hexToRgb(hex).map(toLin);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    return { l: L, c: Math.hypot(A, B), h: (Math.atan2(B, A) * 180 / Math.PI + 360) % 360 };
  }
  function fromOklch(L, C, H) {
    const lin = (c) => {
      const a = c * Math.cos(H * Math.PI / 180), b = c * Math.sin(H * Math.PI / 180);
      const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
      const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
      const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
      return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
              -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
              -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
    };
    const fits = (v) => v.every((x) => x >= -0.0005 && x <= 1.0005);
    let lo = 0, hi = C;
    if (fits(lin(C))) lo = C;
    else for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (fits(lin(mid))) lo = mid; else hi = mid; }
    return rgbToHex(lin(lo).map(toGam));
  }
  const luminance = (hex) => { const [r, g, b] = hexToRgb(hex).map(toLin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const contrast = (a, b) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const worst = (hex, grounds) => Math.min(...grounds.map((g) => contrast(hex, g)));
  // the same hue, moved lighter or darker a little at a time until it has the contrast asked for
  function ensure(hex, grounds, min, dir) {
    const o = toOklch(hex);
    let L = o.l, out = hex;
    while (worst(out, grounds) < min && L > 0.02 && L < 0.99) { L += dir * 0.01; out = fromOklch(L, o.c, o.h); }
    return out;
  }
  const better = (ground, a, b) => (contrast(a, ground) >= contrast(b, ground) ? a : b);

  // ---- the combinations ----------------------------------------------------------------------
  // solid: the one action colour (main button, links, the chosen row's marker, focus).
  // soft: the small pale fill of a chosen tab or option.  bars / coins: the two data marks; where a
  // combination has only three colours the second mark is a step of the first one's hue
  // ('ocher@0.55' is Yellow Ocher's hue at lightness 0.55).  neutral: whose hue the greys lean toward.
  const C = {
    343: { sienna: ['Burnt Sienna', '#a93400'], ivory: ['Ivory Buff', '#ebd999'], olive: ['Deep Grayish Olive', '#505423'], blue: ["Vandar Poel's Blue", '#003e83'] },
    279: { sienna: ['Raw Sienna', '#b85e00'], cinnamon: ['Vinaceous Cinnamon', '#f59994'], ecru: ['Ecru', '#c0b490'], navy: ['Dark Tyrian Blue', '#0d2b52'] },
    325: { red: ['Eugenia Red | B', '#e62e73'], naples: ['Naples Yellow', '#faed8f'], ocher: ['Yellow Ocher', '#e0b81f'], green: ['Deep Slate Green', '#0f261f'] },
    126: { ivory: ['Ivory Buff', '#ebd999'], ocher: ['Yellow Ocher', '#e0b81f'], blue: ['Deep Lyons Blue', '#0024cc'] },
    329: { cream: ['Cream Yellow', '#ffb852'], lavender: ['Grayish Lavender | B', '#bfabcc'], purple: ['Cotinga Purple', '#340059'], slate: ['Slate Color', '#1b3644'] },
    303: { naples: ['Naples Yellow', '#faed8f'], peach: ['Peach Red', '#ff3319'], olive: ['Deep Slate Olive', '#172713'], gray: ['Neutral Gray', '#b5d1cc'] },
    342: { pink: ['Corinthian Pink', '#ffa6d9'], cream: ['Cream Yellow', '#ffb852'], citrine: ['Orange Citrine', '#8c6510'], olive: ['Deep Slate Olive', '#172713'] },
    234: { buff: ['Cinnamon Buff', '#ffbf6e'], umber: ['Pale Raw Umber', '#5e4017'], aqua: ["Pale King's Blue", '#abf5ed'] },
  };
  const COMBOS = [
    { id: 343, light: { solid: 'blue', soft: 'ivory', bars: 'sienna', coins: 'olive', neutral: 'ivory' },
               dark:  { solid: 'ivory', soft: 'blue', bars: 'sienna', coins: 'olive', neutral: 'blue' } },
    { id: 279, light: { solid: 'navy', soft: 'ecru', bars: 'sienna', coins: 'cinnamon', neutral: 'ecru' },
               dark:  { solid: 'ecru', soft: 'navy', bars: 'sienna', coins: 'cinnamon', neutral: 'navy' } },
    { id: 325, light: { solid: 'green', soft: 'naples', bars: 'ocher', coins: 'red', neutral: 'naples' },
               dark:  { solid: 'naples', soft: 'green', bars: 'ocher', coins: 'red', neutral: 'green' },
               coloured: { light: { coins: 'ocher@0.55' }, dark: { coins: 'ocher@0.58' } } },
    { id: 126, light: { solid: 'blue', soft: 'ivory', bars: 'ocher', coins: 'ocher@0.55', neutral: 'ivory' },
               dark:  { solid: 'ivory', soft: 'blue', bars: 'ocher', coins: 'ocher@0.58', neutral: 'blue' } },
    { id: 329, light: { solid: 'purple', soft: 'lavender', bars: 'slate', coins: 'cream', neutral: 'lavender' },
               dark:  { solid: 'cream', soft: 'purple', bars: 'lavender', coins: 'slate', neutral: 'slate' } },
    { id: 303, light: { solid: 'olive', soft: 'naples', bars: 'peach', coins: 'gray', neutral: 'gray' },
               dark:  { solid: 'naples', soft: 'olive', bars: 'peach', coins: 'gray', neutral: 'olive' },
               coloured: { light: { bars: 'gray', coins: 'gray@0.6' }, dark: { bars: 'gray', coins: 'gray@0.6' } } },
    { id: 342, light: { solid: 'citrine', soft: 'pink', bars: 'olive', coins: 'cream', neutral: 'pink' },
               dark:  { solid: 'cream', soft: 'olive', bars: 'citrine', coins: 'pink', neutral: 'olive' } },
    { id: 234, light: { solid: 'umber', soft: 'aqua', bars: 'buff', coins: 'buff@0.6', neutral: 'aqua' },
               dark:  { solid: 'buff', soft: 'umber', bars: 'aqua', coins: 'aqua@0.62', neutral: 'umber' } },
  ].map((c) => ({ ...c, colors: C[c.id] }));

  // The two data marks (bars and coins, or the first two metals) can be given another pair in
  // Settings: two more of Wada's swatches, none of them any combination's action colour and none a
  // red or a green. 'own' keeps the pair the combination itself gives.
  const EXTRA = {
    xOcher: ['Yellow Ocher', '#e0b81f'], xSlate: ['Slate Color', '#1b3644'],
    xSienna: ['Raw Sienna', '#b85e00'], xLavender: ['Grayish Lavender | B', '#bfabcc'],
    xAqua: ["Pale King's Blue", '#abf5ed'], xCinnamon: ['Vinaceous Cinnamon', '#f59994'],
  };
  const PAIRS = [
    { id: 'own', name: "The combination's own", note: 'Follows the colour combination' },
    { id: 'ocher-slate', name: 'Ocher and slate', bars: 'xOcher', coins: 'xSlate' },
    { id: 'sienna-lavender', name: 'Sienna and lavender', bars: 'xSienna', coins: 'xLavender' },
    { id: 'aqua-cinnamon', name: 'Aqua and cinnamon', bars: 'xAqua', coins: 'xCinnamon' },
  ].map((p) => (p.bars ? { ...p, note: `${EXTRA[p.bars][0]}, ${EXTRA[p.coins][0]}`.replace(/ \| B/g, '') } : p));

  // Gain and loss are green and red unless that is switched off (Settings). They take one pair in
  // every palette: two of Wada's swatches from outside the combinations, stepped to the lightness
  // that reads as text. While they are on, a combination's own red is kept off the data marks
  // (`coloured`, above): one colour, one meaning.
  const GAIN = '#328e13'; // Cossack Green
  const LOSS = '#a10b2b'; // Carmine Red

  function derive(combo, theme, gainLoss = 'colour', marks = 'own') {
    const dark = theme === 'dark';
    const pair = PAIRS.find((p) => p.id === marks && p.bars);
    const role = { ...combo[theme], ...(gainLoss !== 'plain' && combo.coloured ? combo.coloured[theme] : {}), ...(pair ? { bars: pair.bars, coins: pair.coins } : {}) };
    const hex = (k) => (combo.colors[k] || EXTRA[k])[1], name = (k) => (combo.colors[k] || EXTRA[k])[0];
    const n = toOklch(hex(role.neutral)), g = (L, c) => fromOklch(L, c, n.h);
    const dir = dark ? 1 : -1;                       // toward more contrast with this theme's grounds
    const stepped = [];
    const t = {};
    // the greys: a few thousandths of chroma toward one of the combination's hues
    if (!dark) { t.bg = g(0.975, 0.008); t.surface = g(0.995, 0.003); t.sunken = g(0.957, 0.010); t.line = g(0.905, 0.012); t.text = g(0.21, 0.02); }
    else { t.bg = g(0.165, 0.012); t.surface = g(0.205, 0.014); t.sunken = g(0.245, 0.016); t.line = g(0.31, 0.016); t.text = g(0.94, 0.012); }
    t.solid = hex(role.solid);
    const a = toOklch(t.solid);
    t.tint = dark ? fromOklch(0.27, 0.04, a.h) : fromOklch(0.945, 0.035, a.h);      // the chosen row, in the action colour's hue
    const grounds = [t.bg, t.surface, t.sunken, t.tint];
    t.muted = ensure(g(dark ? 0.72 : 0.5, 0.02), grounds, 4.5, dir);
    t.control = ensure(g(dark ? 0.5 : 0.62, 0.02), [t.surface, t.bg], 3, dir);      // the edge of a field
    t.grey = ensure(g(dark ? 0.42 : 0.7, 0.015), [t.surface], 3, dir);              // a chart's own neutral
    t.onSolid = better(t.solid, dark ? g(0.17, 0.02) : t.surface, t.text);
    t.link = ensure(t.solid, grounds, 4.5, dir);                                    // the action colour as text
    t.focus = ensure(t.solid, [t.surface, t.bg], 3, dir);
    if (t.link !== t.solid) stepped.push(`${name(role.solid)} as link text is ${t.link}`);
    // the soft fill: exact when it stands clear of the surface and is calm enough for its theme
    t.soft = hex(role.soft);
    const s = toOklch(t.soft);
    if (dark && (s.l < 0.28 || s.c > 0.16)) { t.soft = fromOklch(Math.max(0.31, Math.min(s.l, 0.34)), Math.min(s.c, 0.14), s.h); stepped.push(`${name(role.soft)} as the soft fill is ${t.soft}`); }
    t.onSoft = ensure(t.text, [t.soft], 4.5, dir);
    // data marks: the colour itself if it shows at 3:1 on the card; in the light theme a pale mark
    // keeps its colour and takes a hairline of its own darker step, in the dark theme a deep one is lifted
    for (const [slot, spec, what] of [['m1', role.bars, 'Bars'], ['m2', role.coins, 'Coins']]) {
      const [key, at] = spec.split('@');
      let fill = hex(key), ring = 'transparent';
      if (at) { const o = toOklch(fill); fill = fromOklch(Number(at), o.c, o.h); stepped.push(`${what} is a step of ${name(key)}, ${fill}`); }
      if (contrast(fill, t.surface) < 3) {
        if (dark) { fill = ensure(fill, [t.surface], 3, 1); stepped.push(`${name(key)} as a mark is ${fill}`); }
        else ring = ensure(fill, [t.surface], 3, -1);
      }
      t[slot] = fill; t[slot + 'Ring'] = ring;
    }
    // a third kind takes another step of the first mark's hue, a fourth the chart's grey
    const b = toOklch(t.m1);
    t.m3 = fromOklch(b.l > 0.6 ? b.l - 0.26 : b.l + 0.26, b.c * 0.75, b.h); t.m3Ring = 'transparent';
    if (contrast(t.m3, t.surface) < 3) { if (dark) t.m3 = ensure(t.m3, [t.surface], 3, 1); else t.m3Ring = ensure(t.m3, [t.surface], 3, -1); }
    t.m4 = t.grey; t.m4Ring = 'transparent';
    const tone = (hex) => { const o = toOklch(hex); return ensure(fromOklch(dark ? 0.74 : 0.5, o.c, o.h), grounds, 4.5, dir); };
    t.gain = tone(GAIN); t.loss = tone(LOSS);

    const floor = (x) => Math.floor(x * 10) / 10; // a ratio is never rounded up
    const shows = (m, ring) => Math.max(contrast(m, t.surface), ring === 'transparent' ? 0 : contrast(ring, t.surface));
    const checks = [
      ['Text', worst(t.text, grounds), 4.5],
      ['Quiet text', worst(t.muted, grounds), 4.5],
      ['Button label', contrast(t.onSolid, t.solid), 4.5],
      ['Link', worst(t.link, grounds), 4.5],
      ['Chosen tab', contrast(t.onSoft, t.soft), 4.5],
      ['Field edge', contrast(t.control, t.surface), 3],
      ['Focus ring', worst(t.focus, [t.surface, t.bg]), 3],
      ['Bars mark', shows(t.m1, t.m1Ring), 3],
      ['Coins mark', shows(t.m2, t.m2Ring), 3],
      ['Third mark', shows(t.m3, t.m3Ring), 3],
      ['Chart grey', contrast(t.grey, t.surface), 3],
      ['Gain', worst(t.gain, grounds), 4.5],
      ['Loss', worst(t.loss, grounds), 4.5],
    ].map(([what, ratio, min]) => ({ what, ratio: floor(ratio), min, ok: ratio >= min }));
    const does = (key) => [role.solid === key && 'Main button, links, focus', role.soft === key && 'Chosen tab and option',
      role.bars.split('@')[0] === key && (role.coins.split('@')[0] === key ? 'Bars and coins' : 'Bars'),
      role.coins.split('@')[0] === key && role.bars.split('@')[0] !== key && 'Coins',
      role.neutral === key && 'Hue of the greys'].filter(Boolean).join(' · ') || 'Emblem only';
    const roles = Object.entries(combo.colors).map(([key, [nm, hx]]) => ({ name: nm, hex: hx, does: does(key) }));
    return { tokens: t, checks, roles, stepped };
  }

  // ---- putting a palette on the page -----------------------------------------------------------
  const THEMES = ['auto', 'light', 'dark'];
  const find = (id) => COMBOS.find((c) => c.id === Number(id)) || COMBOS[0];
  const resolve = (theme) => (theme === 'light' || theme === 'dark' ? theme
    : typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const kebab = (k) => k.replace(/[A-Z0-9]/g, (ch, i) => (/[0-9]/.test(ch) && !/[A-Z]/.test(k[i - 1] || '') ? ch : '-' + ch.toLowerCase()));
  // Sets every token as a custom property on the page (onSolid -> --on-solid, m1Ring -> --m1-ring).
  function apply(id, theme, gainLoss, marks) {
    const combo = find(id), shown = resolve(theme), made = derive(combo, shown, gainLoss === 'plain' ? 'plain' : 'colour', marks);
    const el = document.documentElement;
    for (const [k, v] of Object.entries(made.tokens)) el.style.setProperty('--' + kebab(k), v);
    el.style.colorScheme = shown;
    el.dataset.shown = shown;   // 'light' or 'dark', whichever is on the page now
    el.dataset.gainLoss = gainLoss === 'plain' ? 'plain' : 'colour';
    return { combo, theme: shown, ...made };
  }

  const api = { COMBOS, THEMES, PAIRS, derive, apply, find, resolve, contrast };
  root.WadaPalettes = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
