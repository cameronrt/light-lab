/* Light Lab engine v4 (app v3, 2026-12-05: real-reference motion primitives, transition sweep). Was: Light Lab engine v3 — color science + motion library for one-color-at-a-time LED strips.
   Pipeline: hex (sRGB) -> linear light -> OKLab for blending -> perceived-brightness envelopes
   (gamma 2.2) -> white-balance gains -> 8-bit PWM. Motions follow the vocabulary used by
   permanent-lighting systems (Trimlight, Oelo, JellyFish, Govee, EverLights), translated from
   "space" (many LEDs) to "time" (one color at a time).
   v3 (review): accent / timeline / shimmer motions, clause-aware parser, smooth LED normalization,
   8-bit-safe envelope floors, irregular strobe, ramp-then, flicker overlay, theme recipe overrides. */
/* Round 4 (2026-12-06, METHOD round after blind-judge round 3): unrelated hues never blend round the hue wheel (xfade:
   neighbours <= 60 deg blend, others cut or fade THROUGH DIM like JellyFish "Sequence with Fade"; rainbows keep the arc);
   deep named colors are the brightest version that still reads as the color; fire / shimmer / caustic have a lower base
   with fast irregular flicker, gutter dips and glints. Police (strobe) is untouched. */
/* Round 3 (2026-12-06, generator rules from blind-judge round 2): named-color table with deep colors rendered as the
   right hue at lower brightness (NAMED); attack-time classes for scored beats (timeline steps carry a texture); a "life"
   layer under every hold longer than ~1 s (functional whites exempt); fire = small irregular jumps (stepped jitter);
   gameday = pure flag holds (glide capped) + snapped moments. Police (strobe) is untouched. */
/* Round 6 (2026-12-06, RESEARCH + METHOD round after vision-judge round 5): opt-in family rules (see
   Research_Lab/light-lab-2026-12/RESEARCH-round6.md): textures hand / rainshimmer / fluoro / surge / slowripple;
   seqfade crossfade floor (cf); flashlight dwell + hand sway (dwell); charge pulse train (pulses); touchdown pulse
   (tdPulse); fireworks finale barrage (barrage); dim named brown / maroon / gray (dc). Police (strobe) is untouched. */
"use strict";
const LL = (() => {
  // ---------- color science ----------
  const s2l = c => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const l2s = c => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
  const hexLin = h => { const n = parseInt(h.replace("#", ""), 16); return [s2l((n >> 16) / 255), s2l(((n >> 8) & 255) / 255), s2l((n & 255) / 255)]; };
  const toLab = ([r, g, b]) => {
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
  };
  const fromLab = ([L, a, b]) => {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map(v => Math.max(0, Math.min(1, v)));
  };
  // Pair blending (v3 research pass). Straight OKLab lines between saturated, far-apart hues sag toward grey ("dead" midpoints);
  // pure OKLCH keeps chroma but can swing through unrelated hues. Chroma-gated blend (arXiv 2606.15352 "COFb"):
  // w = C/(C+0.19) -> saturated paths follow OKLCH (shortest hue arc), near-neutral paths follow OKLab. Lightness stays linear.
  const SIGMA = 0.19;
  // Round 4 (judge round-3 pattern 3): hue-arc blending only between NEIGHBOURING hues (<= 60 deg apart in OKLCH).
  // Unrelated hues blend in a straight OKLab line, and a crossfade between them of >= XF_DIP (0.7) s goes THROUGH DIM
  // (JellyFish "Sequence with Fade": the zone softly dims and brightens between hues) instead of through the colors
  // in between. mixArc keeps the old wheel-walk for rainbow themes (arc:1), the hue runner and the rainbow motion.
  const NEIGHBOR = 60 * Math.PI / 180, XF_DIP = 0.7, XF_DEPTH = 0.62; let arcAll = false;
  const mixLab = (A, B, k) => A.map((v, i) => v + (B[i] - v) * k);
  const mixPair = (A, B, k) => {
    const pl = mixLab(A, B, k), ca = Math.hypot(A[1], A[2]), cb = Math.hypot(B[1], B[2]);
    if (ca < 0.02 || cb < 0.02) return pl; // a white/grey end has no hue: OKLab is right
    let ha = Math.atan2(A[2], A[1]), hb = Math.atan2(B[2], B[1]), dh = hb - ha; if (dh > Math.PI) dh -= 2 * Math.PI; if (dh < -Math.PI) dh += 2 * Math.PI;
    if (!arcAll && Math.abs(dh) > NEIGHBOR) return pl; // round 4: unrelated hues never rotate round the wheel (purple->green via cyan)
    const C = ca + (cb - ca) * k, h = ha + dh * k, pc = [pl[0], C * Math.cos(h), C * Math.sin(h)], w = C / (C + SIGMA);
    return mixLab(pl, pc, w);
  };
  const mix = (a, b, k) => { if (k <= 0) return a; if (k >= 1) return b; return fromLab(mixPair(toLab(a), toLab(b), k)); };
  const mixArc = (a, b, k) => { arcAll = true; try { return mix(a, b, k); } finally { arcAll = false; } };
  const hueGap = (a, b) => { const A = toLab(a), B = toLab(b), ca = Math.hypot(A[1], A[2]), cb = Math.hypot(B[1], B[2]); if (ca < 0.06 || cb < 0.06) return 0; let dh = Math.atan2(B[2], B[1]) - Math.atan2(A[2], A[1]); if (dh > Math.PI) dh -= 2 * Math.PI; if (dh < -Math.PI) dh += 2 * Math.PI; return Math.abs(dh); };
  // xfade: a TRANSITION from a to b (k 0..1) that lasts dur seconds. Neighbour hues: the normal blend. Unrelated hues:
  // dur < XF_DIP -> straight OKLab (reads as a direct cut); dur >= XF_DIP -> a dims to (1-XF_DEPTH), the hue changes
  // in the dim trough (straight OKLab over the middle 24%), b brightens. P.arc = keep the wheel walk (rainbows).
  const xfade = (a, b, k, dur, P) => { if (k <= 0) return a; if (k >= 1) return b; if (P && P.arc) return mixArc(a, b, k);
    if (hueGap(a, b) <= NEIGHBOR || (dur ?? 9) < XF_DIP) return mix(a, b, k);
    // The dip is laid out by PATH LENGTH: the k-range of each leg (a dims, hue changes in the trough, b brightens) is
    // proportional to its OKLab distance, so the light moves at an even speed and no 50 ms step is a jolt.
    const XD = P && P.xfDepth != null ? P.xfDepth : XF_DEPTH, f = Math.pow(1 - XD, 2.2), ad = a.map(v => v * f), bd = b.map(v => v * f), dd = (x, y) => { const X = toLab(x), Y = toLab(y); return Math.hypot(X[0] - Y[0], X[1] - Y[1], X[2] - Y[2]); };
    const d1 = dd(a, ad), d2 = dd(ad, bd), d3 = dd(bd, b), tot = d1 + d2 + d3 || 1, lo = d1 / tot, hi = 1 - d3 / tot;
    if (k < lo) return a.map(v => v * Math.pow(1 - XD * k / lo, 2.2)); if (k > hi) return b.map(v => v * Math.pow(1 - XD * (1 - k) / (1 - hi), 2.2));
    return mixOK(ad, bd, (k - lo) / (hi - lo)); };
  // round 5: always the through-dim path (no switch on hue gap, so a drifting base never jumps): the aurora fringe
  const dipMix = (a, b, k, XD) => { if (k <= 0) return a; if (k >= 1) return b; const f = Math.pow(1 - XD, 2.2), ad = a.map(v => v * f), bd = b.map(v => v * f), dd = (x, y) => { const X = toLab(x), Y = toLab(y); return Math.hypot(X[0] - Y[0], X[1] - Y[1], X[2] - Y[2]); };
    const d1 = dd(a, ad), d2 = dd(ad, bd), d3 = dd(bd, b), tot = d1 + d2 + d3 || 1, lo = d1 / tot, hi = 1 - d3 / tot;
    if (k < lo) return a.map(v => v * Math.pow(1 - XD * k / lo, 2.2)); if (k > hi) return b.map(v => v * Math.pow(1 - XD * (1 - k) / (1 - hi), 2.2)); return mixOK(ad, bd, (k - lo) / (hi - lo)); };
  const mixOK = (a, b, k) => { if (k <= 0) return a; if (k >= 1) return b; const A = toLab(a), B = toLab(b); return fromLab(mixLab(A, B, k)); };
  const lum = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const chroma = c => { const L = toLab(c); return Math.hypot(L[1], L[2]); };
  const scale = (c, perceived) => { const f = Math.pow(Math.max(0, Math.min(1, perceived)), 2.2); return c.map(v => v * f); };
  const add = (a, b) => a.map((v, i) => Math.min(1, v + b[i]));
  const ease = k => 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, k)));
  const BLACK = [0, 0, 0], WHITE = hexLin("#FFFFFF"), COOLW = hexLin("#DCE6FF");
  // 8-bit PWM floor for envelopes: below ~4% perceived the strip steps visibly (1->2->3 PWM = 100%/50% jumps)
  const FLOOR = 0.18;
  // smooth value noise (1/f-ish) for organic motion
  const P = Array.from({ length: 1024 }, () => Math.random());
  const n1 = x => { const i = Math.floor(x), f = x - i; return P[i & 1023] + (P[(i + 1) & 1023] - P[i & 1023]) * ease(f); };
  const noise = x => 0.6 * n1(x) + 0.3 * n1(x * 2.13 + 17) + 0.1 * n1(x * 4.7 + 41);
  const hue = (h, s = 1, v = 1) => { h = ((h % 1) + 1) % 1; const i = Math.floor(h * 6), f = h * 6 - i, p = v * (1 - s), q = v * (1 - f * s), u = v * (1 - (1 - f) * s); return [[v, u, p], [q, v, p], [p, v, u], [p, q, v], [u, p, v], [v, p, q]][i % 6].map(s2l); };
  const rnd = (a, b) => a + Math.random() * (b - a);
  // "random but pleasing": +-~8% drift in where each hold/breath lands, continuous and always moving forward (|d/dt| stays ~1)
  const organic = (t, per, amt = 0.08) => Math.max(0, t + amt * per * (noise(t * 0.6 / per + 31) - noise(31)) * 2);
  // natural breath: e^sin curve (peaky top, long trough; ThingPulse / Apple sleep light) on a 1:2 inhale:exhale phase warp
  const breathCurve = f => { const a = 0.36, th = f < a ? 0.5 * f / a : 0.5 + 0.5 * (f - a) / (1 - a); return (Math.exp(Math.sin(2 * Math.PI * th - Math.PI / 2)) - 1 / Math.E) / (Math.E - 1 / Math.E); };
  const pick = a => a[Math.floor(Math.random() * a.length)];
  // photosensitive guard: random sparkle events (Poisson) cluster; keep >= 0.4 s between events so any 1 s window
  // holds <= 3 flashes (WCAG 2.3.1 general flash limit) unless the user has opted into fast strobe.
  const gapNext = (t, P, raw) => t + (P.fast ? raw : Math.max(0.4, raw));
  // Round 2 (judge pattern 7): on a single-zone strip any full mix to white is the WHOLE room flashing, which reads
  // as lightning. Stars, sparkles, glitter and snow are small lights, so a glint is a partial (40%) mix toward a
  // tinted color, never a full white frame. Themes that really are a flash (lightning, camera, fireworks break) opt out.
  const GLINT = 0.4;
  // stepped jitter (round 3): hold a level 60-150 ms, then jump (tr s) by up to +-amp, staying inside [lo, hi].
  const jit = (s, t, lo, hi, hmin, hmax, tr, amp) => { if (s.jn == null || t < s.jl) { s.jn = t; s.ja = hi * 0.9; s.jb = hi * 0.9; s.j0 = t; } s.jl = t;
    if (t >= s.jn) { s.ja = s.jb; s.j0 = t; let v = s.ja + rnd(-amp, amp); if (Math.random() < 0.5 && Math.abs(v - s.ja) < amp * 0.4) v = s.ja + Math.sign(v - s.ja || 1) * amp * 0.6; s.jb = Math.max(lo, Math.min(hi, v)); s.jn = t + rnd(hmin, hmax); }
    return s.ja + (s.jb - s.ja) * Math.min(1, (t - s.j0) / tr); };
  // timeline step textures (round 3 beat sheets): what the light DOES while a beat holds.
  // lim(): a texture may dim a color by at most a swing of ~0.08 relative luminance, so a fast texture never counts
  // as a flash (WCAG 2.3.1 / tests_v3 flash rule) however bright the color is; dim colors keep the full depth.
  const lim = (c, m) => scale(c, 1 - Math.min(1 - m, 0.08 / (2.2 * Math.max(lum(c), 0.02))));
  const TEX = {
    flicker: (c, t) => lim(c, 0.84 + 0.11 * noise(t * 6.3 + 3) + 0.05 * noise(t * 17 + 1)),
    // round 4 (judge round-3 pattern 2): shimmer = fast small IRREGULAR flicker + brief cool glints (>= 0.6 s apart),
    // not a slow 2.4 Hz swell. The beat that carries it sits at a lower base (apply4 rule), so the flicker has room.
    shimmer: (c, t, s) => { if (s.gn == null || t < s.gl) { s.gn = t + rnd(0.3, 1.2); s.g0 = -9; } s.gl = t; if (t > s.gn) { s.g0 = t; s.gn = t + rnd(0.6, 1.8); }
      const d = t - s.g0, k = d < 0 ? 0 : d < 0.03 ? d / 0.03 : Math.exp(-(d - 0.03) / 0.09), b = lim(c, 0.78 + 0.14 * noise(t * 7.3 + 7) + 0.08 * noise(t * 19 + 3));
      return k > 0.004 ? mix(b, COOLW.map(v => v * Math.max(...c)), 0.32 * k) : b; },
    jitter: (c, t) => lim(c, 0.82 + 0.18 * noise(t * 7 + 5)),
    fire: (c, t, s) => { const b = lim(c, jit(s, t, 0.55, 1, 0.06, 0.14, 0.035, 0.14)); // round 4: deeper jumps + tongue flares
      if (s.fn == null || t < s.fl) { s.fn = t + rnd(0.8, 2.5); s.f0 = -9; } s.fl = t; if (t > s.fn) { s.f0 = t; s.fn = t + rnd(1.5, 4); }
      const d = t - s.f0, k = d < 0 ? 0 : d < 0.04 ? d / 0.04 : Math.exp(-(d - 0.04) / 0.15); return k > 0.004 ? mix(b, hexLin("#FFE08A").map(v => v * Math.max(...c)), 0.35 * k) : b; },
    buzz: (c, t, s) => { if (s.bn == null || t < s.bl) { s.bn = t + rnd(1, 3); s.b0 = -9; } s.bl = t; if (t > s.bn) { s.b0 = t; s.bn = t + rnd(2.2, 5); } const d = t - s.b0; return d >= 0 && d < 0.06 ? scale(c, 0.5) : lim(c, 0.97 + 0.03 * Math.sin(2 * Math.PI * 1.9 * t)); }, // one tube stutter every 2-5 s + a faint hum
    caustic: (c, t) => { const r = 0.55 * noise(t * 2.1) + 0.45 * noise(t * 4.3 + 5), hi = Math.max(0, (r - 0.5) / 0.5) ** 1.6; return lim(mix(c, COOLW, 0.45 * hi), 0.72 + 0.28 * r); }, // round 4: faster, sharper glints
    sparks: (c, t, s) => { if (s.sn == null || t < s.sl) { s.sn = t + rnd(0.2, 0.8); s.s0 = -9; } s.sl = t; if (t > s.sn) { s.s0 = t; s.sn = t + rnd(0.5, 1.3); } const d = t - s.s0, k = d < 0 ? 0 : d < 0.04 ? d / 0.04 : Math.exp(-(d - 0.04) / 0.12); return k > 0.004 ? mix(c, hexLin("#FFE6A0"), 0.6 * k) : c; },
    drift: (c, t) => scale(c, 0.9 + 0.1 * Math.sin(2 * Math.PI * t / 3.3)),
    // ---- round 5 textures (judge round 4 'texture and tempo'): each one is lim()-limited or a brief glint >= 0.35 s apart
    glint: (c, t, s) => { const r = 0.55 * noise(t * 2.1) + 0.45 * noise(t * 4.3 + 5), b = lim(c, 0.74 + 0.26 * r); if (s.gn == null || t < s.gl) { s.gn = t + rnd(0.2, 0.8); s.g0 = -9; } s.gl = t; if (t > s.gn) { s.g0 = t; s.gn = t + rnd(0.45, 1.3); }
      const d = t - s.g0, k = d < 0 ? 0 : d < 0.03 ? d / 0.03 : Math.exp(-(d - 0.03) / 0.08); return k > 0.004 ? mix(b, WHITE.map(v => v * Math.max(...c)), 0.55 * k) : b; }, // white sun glints flickering over water
    shake: (c, t) => lim(c, 0.78 + 0.12 * noise(t * 9 + 2) + 0.1 * noise(t * 23 + 7)), // a handheld beam: continuous fast wobble
    candlegold: (c, t, s) => { const b = lim(c, 0.88 + 0.12 * noise(t * 5.3 + 1)); if (s.cn == null || t < s.cl) { s.cn = t + rnd(0.3, 0.9); s.c0 = -9; } s.cl = t; if (t > s.cn) { s.c0 = t; s.cd = rnd(0.25, 0.6); s.cn = t + s.cd + rnd(0.4, 1.2); }
      const d = t - s.c0, k = d < 0 || d > (s.cd || 0.4) ? 0 : Math.sin(Math.PI * d / (s.cd || 0.4)); return k > 0.004 ? mix(b, hexLin("#FFC060").map(v => v * Math.max(...c)), 0.38 * k) : b; }, // warm gold candle flickers inside a held color
    foundry: (c, t, s) => { const b = lim(c, jit(s, t, 0.6, 1, 0.06, 0.14, 0.035, 0.14)); if (s.sn == null || t < s.sl) { s.sn = t + rnd(0.1, 0.4); s.s0 = -9; } s.sl = t; if (t > s.sn) { s.s0 = t; s.sn = t + rnd(0.36, 0.75); }
      const d = t - s.s0, k = d < 0 ? 0 : d < 0.03 ? d / 0.03 : Math.exp(-(d - 0.03) / 0.07); return k > 0.004 ? mix(b, hexLin("#FFF0C0"), 0.6 * k) : b; }, // furnace flicker + a dense irregular rain of white-gold sparks (>= 0.36 s apart)
    crt: (c, t, s) => { const roll = (t % 2.7) / 2.7, bar = Math.exp(-((roll - 0.5) ** 2) / 0.004); return lim(c, 0.95 + 0.05 * Math.sin(2 * Math.PI * 11 * t) - 0.1 * bar); }, // CRT: fine scan-line flicker + a rolling scan bar
    rain: (c, t, s) => { if (s.rn == null || t < s.rl) { s.rn = t + rnd(0.05, 0.3); s.r0 = -9; } s.rl = t; if (t > s.rn) { s.r0 = t; s.rn = t + rnd(0.12, 0.45); } const d = t - s.r0, k = d < 0 || d > 0.12 ? 0 : 1 - d / 0.12; return lim(c, 0.9 + 0.1 * noise(t * 3) - 0.12 * k); }, // rain streaks: quick small irregular dips over a slow drift
    ripple: (c, t) => lim(c, 0.84 + 0.1 * Math.sin(2 * Math.PI * t / 2.4 + 1.3 * noise(t * 0.3)) + 0.06 * noise(t * 1.1 + 4)), // slow underwater ripple
    crackle: (c, t, s) => { const b = lim(c, 0.9 + 0.1 * noise(t * 8 + 2)); if (s.kn == null || t < s.kl) { s.kn = t + rnd(0.2, 0.6); s.k0 = -9; } s.kl = t; if (t > s.kn) { s.k0 = t; s.kn = t + rnd(0.4, 1.0); }
      const d = t - s.k0, k = d < 0 ? 0 : d < 0.02 ? d / 0.02 : Math.exp(-(d - 0.02) / 0.05); return k > 0.004 ? mix(b, WHITE.map(v => v * Math.max(...c)), 0.5 * k) : b; }, // electric crackle: tiny sharp white ticks
    ember: (c, t) => lim(c, 0.88 + 0.07 * noise(t * 9.3 + 2) + 0.05 * noise(t * 21 + 9)), // a glowing coal's slow crawl: no flame flicker
    glitter: (c, t, s) => { if (s.gn == null || t < s.gl) { s.gn = t + rnd(0.2, 0.7); s.g0 = -9; } s.gl = t; if (t > s.gn) { s.g0 = t; s.gn = t + rnd(0.4, 1.1); } const d = t - s.g0, k = d < 0 ? 0 : d < 0.03 ? d / 0.03 : Math.exp(-(d - 0.03) / 0.09); return k > 0.004 ? mix(c, WHITE.map(v => v * Math.max(...c)), 0.35 * k) : c; },
    // ---- round 6 textures (RESEARCH-round6.md). Each one keeps every fast swing under the flash threshold: fast parts
    // are lim()-limited; the visible parts (hand sway, fluorescent stutter, rain glints) are slow (rise > 0.25 s) or
    // spaced >= 0.35 s apart.
    // HAND (family 2: a held flashlight). Physiological tremor is 8-12 Hz and tiny (lim); the visible part is the
    // ~1 Hz voluntary sway of the aim, so a held beam swells and sags by up to ~20% while it dwells.
    hand: (c, t, s, P) => { const sw = 1 - (P && P.swayD != null ? P.swayD : 0.28) * (0.55 * n1(t * 1.1 + 11) + 0.45 * (0.5 + 0.5 * Math.sin(2 * Math.PI * 0.9 * t))); return lim(scale(c, sw), 0.96 + 0.04 * noise(t * 10.3 + 3)); },
    // RAINSHIMMER (family 1: Blade Runner rain): backlit rain = a fine irregular shimmer over a slow haze drift, with
    // cool streak glints >= 0.35 s apart.
    rainshimmer: (c, t, s) => { const b = lim(scale(c, 0.93 + 0.07 * Math.sin(2 * Math.PI * t / 4.1)), 0.8 + 0.12 * noise(t * 11 + 1) + 0.08 * noise(t * 23 + 5));
      if (s.rn == null || t < s.rl) { s.rn = t + rnd(0.1, 0.5); s.r0 = -9; } s.rl = t; if (t > s.rn) { s.r0 = t; s.rn = t + rnd(0.35, 0.9); }
      const d = t - s.r0, k = d < 0 ? 0 : d < 0.02 ? d / 0.02 : Math.exp(-(d - 0.02) / 0.05); return k > 0.004 ? mix(b, COOLW.map(v => v * Math.max(...c)), 0.35 * k) : b; },
    // FLUORO (family 1: a locker-room / office fluorescent tube): a hum plus a two-stutter burst every 1.6-4 s.
    fluoro: (c, t, s) => { if (s.fn == null || t < s.fl) { s.fn = t + rnd(0.6, 1.6); s.f0 = -9; } s.fl = t; if (t > s.fn) { s.f0 = t; s.fn = t + rnd(1.6, 4); }
      const d = t - s.f0; if ((d >= 0 && d < 0.05) || (d >= 0.22 && d < 0.27)) return scale(c, 0.55); return lim(c, 0.97 + 0.03 * Math.sin(2 * Math.PI * 1.9 * t)); },
    // SURGE (family 1: Loki's green magic): crackling bursts = pale-hot ticks 0.45-0.8 s apart over a jittery glow.
    surge: (c, t, s) => { const b = lim(c, 0.86 + 0.14 * noise(t * 8 + 2)); if (s.kn == null || t < s.kl) { s.kn = t + rnd(0.1, 0.35); s.k0 = -9; } s.kl = t; if (t > s.kn) { s.k0 = t; s.kn = t + rnd(0.45, 0.8); }
      const d = t - s.k0, k = d < 0 ? 0 : d < 0.02 ? d / 0.02 : Math.exp(-(d - 0.02) / 0.07); return k > 0.004 ? mix(b, mix(c.map(v => v / Math.max(1e-6, Math.max(...c))), WHITE, 0.5).map(v => v * Math.max(...c)), 0.6 * k) : b; },
    // SLOWRIPPLE (family 5: underwater light): a 4.6 s ripple, deeper than 'ripple', with a little irregularity.
    slowripple: (c, t) => scale(c, 0.8 + 0.2 * (0.5 + 0.5 * Math.sin(2 * Math.PI * t / 4.6 + 1.1 * noise(t * 0.2)))),
    twinkle: (c, t, s) => { const b = lim(c, 0.9 + 0.1 * noise(t * 4.4 + 6)); if (s.tn == null || t < s.tl) { s.tn = t + rnd(0.2, 0.5); s.t0 = -9; } s.tl = t; if (t > s.tn) { s.t0 = t; s.tn = t + rnd(0.5, 1.0); } const d = t - s.t0, k = d < 0 ? 0 : d < 0.05 ? d / 0.05 : Math.exp(-(d - 0.05) / 0.1); return k > 0.004 ? mix(b, WHITE.map(v => v * Math.max(...c)), 0.4 * k) : b; }, // a star's twinkle
  };

  // ---------- motions: (t seconds, state, P params) -> linear RGB ----------
  // P: cols (linear), hold, fade, step (s), per (s), rate (/s), level (0..1 perceived), gap
  const M = {
    static: (t, s, P) => scale(P.cols[0], P.level),
    sequence: (t, s, P) => scale(P.cols[Math.floor(t / P.hold) % P.cols.length], P.level),
    jump: (t, s, P) => scale(P.cols[Math.floor(t / P.hold) % P.cols.length], P.level),
    chase: (t, s, P) => { // hard-cut steps with optional micro-fade and dark gap
      const n = P.cols.length, x = t / P.step, i = Math.floor(x) % n, f = x - Math.floor(x);
      if (P.gap && f > 1 - P.gap) return BLACK;
      const mf = P.micro ?? 0.12; return scale(mf > 0 && f < mf ? mix(P.cols[(i + n - 1) % n], P.cols[i], f / mf) : P.cols[i], P.level);
    },
    march: (t, s, P) => { // long-short-short footsteps
      const pat = [0.6, 0.2, 0.2], u = P.step / 0.3, cyc = pat.reduce((a, b) => a + b) * u, n = P.cols.length;
      const k = Math.floor(t / cyc), x = (t % cyc) / u; let acc = 0, j = 0; for (; j < 3; j++) { acc += pat[j]; if (x < acc) break; }
      const on = j !== 2 || (acc - x) * u > 0.06; return on ? scale(P.cols[(k * 3 + j) % n], P.level) : BLACK; // one dark beat per footstep group (flash-safe)
    },
    fade: (t, s, P) => { if (!P.exact) t = organic(t, P.hold + P.fade); const per = P.hold + P.fade, n = P.cols.length, x = t % (per * n), i = Math.min(n - 1, Math.floor(x / per)), f = x - i * per; const kf = f < P.hold ? 0 : ease((f - P.hold) / P.fade); return scale(kf === 0 ? P.cols[i] : xfade(P.cols[i], P.cols[(i + 1) % n], kf, P.fade, P), P.level * (1 - (P.dip || 0) * Math.sin(Math.PI * kf))); },
    progression: (t, s, P) => { const n = P.cols.length;
      if (P.even) { if (!s.cum) { const d = P.cols.map((c, i) => { const a = toLab(c), b = toLab(P.cols[(i + 1) % n]); return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) + 0.02; }), tot = d.reduce((a, b) => a + b, 0); s.cum = [0]; d.forEach(v => s.cum.push(s.cum[s.cum.length - 1] + v / tot)); }
        const u = (t / P.per) % 1; let i = 0; while (i < n - 1 && u >= s.cum[i + 1]) i++; return scale(xfade(P.cols[i], P.cols[(i + 1) % n], (u - s.cum[i]) / (s.cum[i + 1] - s.cum[i]), P.per * (s.cum[i + 1] - s.cum[i]), P), P.level); }
      const x = (t / P.per) * n, i = Math.floor(x) % n; return scale(xfade(P.cols[i], P.cols[(i + 1) % n], x - Math.floor(x), P.per / n, P), P.level); },
    river: (t, s, P) => { const n = P.cols.length, x = (t / P.per) * n, i = Math.floor(x) % n; const c = xfade(P.cols[i], P.cols[(i + 1) % n], ease(x - Math.floor(x)), P.per / n, P); return scale(c, P.level * (0.82 + 0.18 * noise(t * 0.7))); },
    wave: (t, s, P) => { const n = P.cols.length, x = t / P.per, i = Math.floor(x) % n, f = x - Math.floor(x); let c = xfade(P.cols[i], P.cols[(i + 1) % n], ease(f), P.per, P);
      if (P.asym) { const pk = P.asym, sh = f < pk ? Math.sin(Math.PI / 2 * f / pk) : Math.cos(Math.PI / 2 * (f - pk) / (1 - pk)); if (P.crest) c = mix(c, hexLin(P.crest), (P.crestAmp ?? 0.35) * Math.max(0, (sh - 0.8) / 0.2)); return scale(c, P.level * ((P.trough ?? 0.62) + (1 - (P.trough ?? 0.62)) * sh)); }
      return scale(c, P.level * (0.72 + 0.28 * Math.sin(Math.PI * f))); },
    seqfade: (t, s, P) => { if (P.cf != null) { /* round 6 family 3: crossfade color to color at a floor (P.cf), never a dip to black */ if (!P.exact) t = organic(t, P.per); const n = P.cols.length, x = t / P.per, i = Math.floor(x) % n, f = x - Math.floor(x), xs = P.cfx ?? 0.35;
        const c = f > 1 - xs ? mixOK(P.cols[i], P.cols[(i + 1) % n], ease((f - (1 - xs)) / xs)) : P.cols[i]; return scale(c, P.level * (P.cf + (1 - P.cf) * Math.sin(Math.PI * f) ** 2)); }
      if (!P.exact) t = organic(t, P.per); const n = P.cols.length, x = t / P.per, i = Math.floor(x) % n, f = x - Math.floor(x); const c = f > 0.82 ? xfade(P.cols[i], P.cols[(i + 1) % n], ease((f - 0.82) / 0.18), 0.18 * P.per, P) : P.cols[i]; return scale(c, P.level * (FLOOR + (1 - FLOOR) * Math.sin(Math.PI * f))); }, // hue hand-off happens inside the dim trough, not as a snap
    breathe: (t, s, P) => { // depth 0.9 = classic deep breath (to the 8-bit-safe floor); 0.3 = gentle "keep it alive"
      if (!P.exact) t = organic(t, P.per, 0.06); const n = P.cols.length, x = t / P.per, i = Math.floor(x) % n, f = x - Math.floor(x), d = Math.min(P.depth ?? 0.82, 1 - FLOOR), k = breathCurve(f);
      const ci = n > 1 && f > 0.8 ? xfade(P.cols[i], P.cols[(i + 1) % n], ease((f - 0.8) / 0.2), 0.2 * P.per, P) : P.cols[i]; // hand off to the next color in the trough
      if (P.trough) return scale(mix(P.trough, ci, k), P.level); // breathe toward a palette "dim partner" instead of black
      return scale(ci, P.level * (1 - d + d * k));
    },
    fadeinout: (t, s, P) => { const per = 1 + P.hold + 1, n = P.cols.length, x = t % (per * n), i = Math.min(n - 1, Math.floor(x / per)), f = x - i * per; const v = f < 1 ? ease(f) : f < 1 + P.hold ? 1 : ease(1 - (f - 1 - P.hold)); return scale(P.cols[i], P.level * v); },
    paint: (t, s, P) => { const per = P.fade + P.hold, n = P.cols.length, x = t % (per * n), i = Math.min(n - 1, Math.floor(x / per)), f = x - i * per; return scale(f < P.fade ? xfade(P.cols[(i + n - 1) % n], P.cols[i], f / P.fade, P.fade, P) : P.cols[i], P.level); },
    streak: (t, s, P) => { const per = P.step * 2, n = P.cols.length, i = Math.floor(t / per) % n, f = t % per; const v = f < 0.04 ? f / 0.04 : Math.exp(-(f - 0.04) / (P.step * 0.6)); return scale(P.cols[i], P.level * v); },
    comet: (t, s, P) => { const per = P.step, n = P.cols.length, i = Math.floor(t / per) % n, f = t % per; const v = f < 0.04 ? f / 0.04 : 0.08 + 0.92 * Math.exp(-(f - 0.04) / (per * 0.35)); return scale(P.cols[i], P.level * v); },
    bolt: (t, s, P) => { // Oelo "Bolt": LEDs light one at a time, then the bolt resets. Single zone: a 55% fill ramp, hold, then a 150 ms eased drop to 25% (v2 dropped to black in one frame)
      const per = Math.max(0.8, 0.5 * (P.step / 0.3)), n = P.cols.length, i = Math.floor(t / per) % n, f = (t % per) / per, dr = 0.15 / per;
      const v = f < 0.55 ? 0.25 + 0.75 * ease(f / 0.55) : f < 1 - dr ? 1 : 1 - 0.75 * ease((f - (1 - dr)) / dr); return scale(P.cols[i], P.level * v); },
    pulse: (t, s, P) => { const per = P.per, n = P.cols.length, i = Math.floor(t / per) % n, f = t % per; const beat = x => (x < 0 ? 0 : x < 0.08 ? x / 0.08 : Math.exp(-(x - 0.08) / 0.22)); const v = Math.min(1, beat(f) + (P.double ? 0.75 * beat(f - 0.22) : 0)); return scale(P.cols[i], P.level * (0.05 + 0.95 * v)); },
    strobe: (t, s, P) => { // photosensitive-safe: <= 3 flashes/s unless the user allows fast strobe
      const on = P.on || 0.08;
      if (P.irregular) { // irregular flashes (rattling bones, fright): on-time then random gap, still <= cap
        const minGap = Math.max(P.gapMin ?? 0.2, 1 / (P.fast ? 12 : 3) - on);
        if (s.t0 == null || t < s.t0) { s.t0 = t; s.i = 0; s.gap = rnd(minGap, Math.max(minGap, P.gapMax ?? 0.8)); }
        if (t - s.t0 > on + s.gap) { s.t0 = t; s.i++; s.gap = rnd(minGap, Math.max(minGap, P.gapMax ?? 0.8)); }
        return t - s.t0 < on ? P.cols[s.i % P.cols.length] : BLACK;
      }
      if (P.burst && P.fast) { // light-bar bursts (Cam 2026-12-10 "the police one still did not work"): each color flashes `burst`
        // times fast, then the next color: red-red-red, blue-blue-blue. Whole frames: on/off >= 2 frames (100 ms) so the strip's
        // ~16-20 writes/s show every flash. Needs "Allow fast strobe" (5 flashes/s); without it the capped alternation below runs.
        const q = GRID.q > 0 ? GRID.q : 0.05, fi = Math.floor(t / q + 1e-6), onF = Math.max(2, Math.round((P.on || 0.1) / q)), offF = Math.max(2, Math.round((P.off || 0.1) / q)),
          gapF = Math.max(offF, Math.round((P.gap ?? 0.15) / q)), lit = P.burst * (onF + offF) - offF, side = lit + gapF, k = fi % (side * P.cols.length), ci = Math.floor(k / side), w = k % side;
        return w < lit && w % (onF + offF) < onF ? P.cols[ci] : BLACK; }
      const r = Math.min(P.rate, P.fast ? 12 : 3), per = 1 / r;
      if (GRID.q > 0) { // Cam 2026-12-10 "police strobe used to work": banks play at 20 frames/s, and a 0.08 s flash landed on 1 OR 2
        // frames (MEASURED), so flashes stuttered. Snap to whole frames: each flash >= 2 frames (100 ms), the period a whole number
        // of frames, never faster than the cap (3/s -> 7 frames = 2.86/s).
        const q = GRID.q, fi = Math.round(t / q), pf = Math.max(Math.ceil(per / q - 1e-9), 3), of = Math.min(Math.max(2, Math.round(on / q)), Math.floor(pf / 2));
        const i = Math.floor(fi / pf); return fi - i * pf < of ? P.cols[i % P.cols.length] : BLACK; }
      const i = Math.floor(t / per), f = t % per; return f < Math.min(on, per * 0.5) ? P.cols[i % P.cols.length] : BLACK;
    },
    random: (t, s, P) => { const per = P.hold + P.fade, k = Math.floor(t / per); if (s.k !== k) { s.k = k; s.a = s.b || P.cols[0]; if (P.bo && Math.random() < P.bo) { s.b = BLACK; } else { let j; do { j = Math.floor(Math.random() * P.cols.length); } while (P.cols.length > 1 && P.cols[j] === s.a); s.b = P.cols[j]; } } const f = t - k * per; return scale(P.fade ? (f < P.fade ? mix(s.a, s.b, ease(f / P.fade)) : s.b) : s.b, P.level); },
    rainbow: (t, s, P) => (P.cols.length > 2 ? M.progression(t, s, P) : scale(hue(t / P.per, 1, 1), P.level)),
    // FIRE (round 3, judge pattern 6): real flames are small IRREGULAR JUMPS, not a smooth glide. Brightness holds
    // 60-150 ms then jumps (35 ms) by at most +-0.12 (perceived) inside [lo, 1]; hue follows brightness (brighter =
    // yellower); every 4-9 s an ember dip sinks toward deep red for ~0.8 s; optional flare = a bigger flame bloom.
    fire: (t, s, P) => { const a = P.cols[0] || hexLin("#FF3000"), b = P.cols[1] || hexLin("#FFA000");
      let v = jit(s, t, P.wide ? 0.5 : 0.62, P.hi ?? 0.92, P.jMin ?? 0.06, P.jMax ?? 0.15, 0.035, Math.min(P.jAmp ?? 0.12, 0.08 / (2.2 * Math.max(s.Lp ?? 0.3, 0.02))));
      // round 4 (judge round-3 pattern 2): a lower base (ceiling 0.92) + a short irregular "gutter" dip every 1.2-3 s, as in the best-rated Fireplace/Bonfire
      if (P.gutter !== false) { if (s.gn == null || t < s.gl) { s.gn = t + rnd(0.6, 2); s.g0 = -9; } s.gl = t; if (t > s.gn) { s.g0 = t; s.gd = rnd(0.12, 0.22); s.gn = t + rnd(1.2, 3); } const dg = t - s.g0; if (dg >= 0 && dg < s.gd + 0.12) v *= 1 - 0.22 * (dg < 0.04 ? ease(dg / 0.04) : dg < s.gd ? 1 : 1 - ease((dg - s.gd) / 0.12)); }
      let c = mix(a, b, Math.max(0, Math.min(1, 0.15 + 0.85 * (v - 0.5) / ((P.hi ?? 0.92) - 0.5) * (0.7 + 0.3 * noise(t * 1.3))))); // round 4: hue follows brightness within the new (lower) range
      if (P.embers !== false) { if (s.en == null || t < s.el) { s.en = t + rnd(3, 7); s.e0 = -9; } s.el = t; if (t > s.en) { s.e0 = t; s.en = t + rnd(P.emberMin ?? 4, P.emberMax ?? 9); }
        const d = t - s.e0; if (d >= 0 && d < 1.1) { const k = d < 0.25 ? ease(d / 0.25) : d < 0.7 ? 1 : 1 - ease((d - 0.7) / 0.4); c = mix(c, typeof P.emberCol === "string" ? hexLin(P.emberCol) : P.emberCol || hexLin("#A01400"), 0.6 * k); v = v * (1 - 0.35 * k); } }
      if (P.flare) { if (s.fn == null || t < s.lt) { s.fn = t + rnd(2, 5); s.f0 = -9; } s.lt = t; if (t > s.fn) { s.f0 = t; s.fn = t + rnd(P.flareMin ?? 4, P.flareMax ?? 9); }
        const d = t - s.f0; if (d >= 0 && d < 1.6) { const k = d < 0.15 ? ease(d / 0.15) : Math.exp(-(d - 0.15) / (P.flareTau ?? 0.3)); c = mix(c, P.cols[2] || hexLin("#FFD27A"), (P.flareAmp ?? 0.55) * k); v = Math.min(1, v + 0.4 * k); } }
      const out = scale(c, P.level * v); s.Lp = lum(out); return out; },
    candle: (t, s, P) => { // depth/speed let the same model do a narrow candle (0.22) or leaf shadows (0.5, slow)
      const d = P.depth ?? 0.22, sp = P.speed ?? 1; const v = 1 - d + d * (0.73 * noise(t * 2.2 * sp) + 0.27 * noise(t * 13 * sp)); return scale(P.cols[0], P.level * v);
    },
    sprinkle: (t, s, P) => { const n = P.cols.length, i = Math.floor(t / Math.max(P.hold, 2)) % n; return scale(P.cols[i], P.level * 0.9 * (0.88 + 0.12 * noise(t * 4))); },
    shimmer: (t, s, P) => { // heat-shimmer: slow noise-driven blend between palette colors + fast fine brightness noise
      const n = P.cols.length; if (n < 2) return scale(P.cols[0], P.level * (0.86 + 0.14 * noise(t * 5)));
      const x = Math.min(0.9999, Math.max(0, (noise(t * 0.18) - 0.15) / 0.7)) * (n - 1), i = Math.floor(x);
      return scale(mix(P.cols[i], P.cols[i + 1], ease(x - i)), P.level * (0.86 + 0.14 * noise(t * 5 + 7)));
    },
    stars: (t, s, P) => { const base = scale(P.cols[0], 0.22 * P.level); if (!s.next || t < s.lt) s.next = t + rnd(0.3, 1.5); s.lt = t; if (t > s.next) { s.pop = t; s.pc = P.cols.length > 1 ? P.cols[1 + Math.floor(Math.random() * (P.cols.length - 1))] : WHITE; s.next = gapNext(t, P, rnd(0.4, 2) / (P.rate || 1)); } const d = t - (s.pop ?? -9); return d < 0.5 ? add(base, scale(s.pc, P.level * (d < 0.08 ? 1 : Math.exp(-(d - 0.08) / 0.15)))) : base; },
    twinkle: (t, s, P) => { const base = scale(P.cols[0], P.level || 0.62); if (!s.next || t < s.lt) s.next = t; s.lt = t; if (t > s.next) { s.pp = s.pop; s.ppc = s.pc; s.pop = t; s.pc = P.cols.length > 1 ? P.cols[1 + Math.floor(Math.random() * (P.cols.length - 1))] : WHITE; s.next = gapNext(t, P, -Math.log(1 - Math.random()) / (P.rate || 2)); } const env = d => d < 0 || d > 0.8 ? 0 : d < 0.06 ? d / 0.06 : Math.exp(-(d - 0.06) / 0.18); let k = env(t - (s.pop ?? -9)), c = s.pc; const kp = env(t - (s.pp ?? -9)); if (kp > k) { k = kp; c = s.ppc; } return k > 0 ? mix(base, c, k) : base; },
    // accent: one base color with accent events (twinkle sparks, comet hits, bubble pulses, slow swells)
    // P.shape twinkle|comet|pulse|swell, P.rate events/s, P.periodic = metronome instead of random (Poisson), P.sw swell seconds
    accent: (t, s, P) => {
      const base = scale(P.cols[0], P.level), acc = P.cols.length > 1 ? P.cols.slice(1) : [WHITE];
      const shp = P.shape || "twinkle", sw = P.sw || (shp === "swell" ? 2 : 0.5), rate = P.rate || 1.5;
      if (s.next == null || t < s.lt) { s.next = t + (P.periodic ? 1 / rate : rnd(0.2, 1) / rate); s.pop = -99; }
      s.lt = t;
      if (t > s.next) { s.pp = s.pop; s.ppc = s.pc; s.pop = t; s.pc = pick(acc); s.next = gapNext(t, P, (P.periodic ? 1 / rate : -Math.log(1 - Math.random()) / rate) + (shp === "swell" ? sw : 0)); }
      const env = d => d < 0 ? 0 : shp === "twinkle" ? (d < 0.06 ? d / 0.06 : Math.exp(-(d - 0.06) / 0.18)) : shp === "comet" ? (d < 0.04 ? d / 0.04 : Math.exp(-(d - 0.04) / 0.4 * 2.3)) : shp === "pulse" ? (d < 0.1 ? d / 0.1 : Math.exp(-(d - 0.1) / 0.3)) : (d < sw ? Math.sin(Math.PI * d / sw) ** 2 : 0);
      let k = env(t - s.pop), c = s.pc; const kp = s.pp != null ? env(t - s.pp) : 0; if (kp > k) { k = kp; c = s.ppc; } // a new spark never cuts the previous one's tail
      if (k < 0.004) return base;
      return mix(base, c, Math.min(1, k) * (P.amp ?? (shp === "twinkle" ? GLINT + 0.15 : 1)));
    },
    // timeline: exact designer score. P.seq = [[colorIndex(-1 = off), seconds, crossfadeIn, levelStart, levelEnd], ...]
    timeline: (t, s, P) => {
      const seq = P.seq, all = P.all; if (!s.tot) s.tot = seq.reduce((a, g) => a + g[1], 0);
      let x = t % s.tot, i = 0; while (x >= seq[i][1] && i < seq.length - 1) { x -= seq[i][1]; i++; }
      const col = g => (g[0] < 0 ? BLACK : all[g[0]] || WHITE), [ci, d, f = 0, a = 1, b = a, tx] = seq[i];
      const lv = (a + (b - a) * Math.min(1, x / d)) * P.level; let cur = scale(col(seq[i]), lv);
      if (tx && TEX[tx]) cur = TEX[tx](cur, t, (s.tx ||= {}), P); // beat texture (round 3)
      if (f > 0 && x < f) { const p = seq[(i + seq.length - 1) % seq.length]; const prev = scale(col(p), (p[4] ?? p[3] ?? 1) * P.level); return xfade(prev, cur, ease(x / f), f, P); }
      return cur;
    },
    // call-and-response: color A "calls" with two hits of B, then B answers with two hits of A (stadium chant, single zone)
    call: (t, s, P) => {
      const n = P.cols.length, half = (P.per || 4) / 2, k = Math.floor(t / half), f = t - k * half, a = P.cols[k % n], b = P.cols[(k + 1) % n];
      const hit = d => (d < 0 ? 0 : d < 0.08 ? d / 0.08 : Math.exp(-(d - 0.08) / 0.22)), v = Math.max(hit(f - 0.25 * half), hit(f - 0.55 * half));
      const base = f < 0.25 ? mix(P.cols[(k + n - 1) % n], a, ease(f / 0.25)) : a; return scale(mix(base, b, Math.min(1, v)), P.level);
    },
    // sparkle bursts: 3 quick sparks (0.4 s apart, flash-safe) then a calm rest
    burst: (t, s, P) => {
      const base = scale(P.cols[0], P.level), acc = P.cols.length > 1 ? P.cols.slice(1) : [WHITE];
      if (s.b0 == null || t < s.lt) { s.b0 = t + rnd(0.5, 1.5); s.pc = pick(acc); } s.lt = t;
      let d = t - s.b0; if (d > 1.2 + 2.5) { s.b0 = t + rnd(0.5, 2.5); s.pc = pick(acc); d = t - s.b0; }
      let k = 0; for (let j = 0; j < 3; j++) { const e = d - j * 0.4; if (e >= 0) k = Math.max(k, e < 0.05 ? e / 0.05 : Math.exp(-(e - 0.05) / 0.16)); }
      return k > 0.004 ? mix(base, s.pc, k * (P.amp ?? GLINT + 0.15)) : base;
    },
    // stepped hue chase: hard steps that walk the OKLCH arc between palette colors, so the eye reads travel, not blinking
    huechase: (t, s, P) => {
      const n = P.cols.length, sub = P.sub || 3, x = Math.floor(t / Math.max(0.25, P.step)), i = Math.floor(x / sub) % n, j = x % sub;
      return scale(mixArc(P.cols[i], P.cols[(i + 1) % n], j / sub), P.level);
    },
    fireworks: (t, s, P) => { const cyc = 0.6 + 1.1 + (P.gap ?? 0.7); const k = Math.floor(t / cyc), f = t % cyc; if (s.k !== k || !s.c) { s.k = k; s.c = P.cols[Math.floor(Math.random() * P.cols.length)] || WHITE; } if (f < 0.6) return scale(WHITE, 0.05 + 0.3 * f / 0.6); if (f < 1.7) return add(scale(s.c, P.level * Math.exp(-(f - 0.6) / 0.35)), f < 0.66 ? scale(WHITE, 0.6) : BLACK); return BLACK; },
    takeover: (t, s, P) => { const n = P.cols.length, chaseT = n * 2.5 * P.step, cyc = chaseT + 1.2 + 6; const f = t % cyc; if (f < chaseT) return M.chase(f, s, P); if (f < chaseT + 1.2) return mix(P.cols[Math.floor(chaseT / P.step) % n], P.cols[n - 1], ease((f - chaseT) / 1.2)); return P.cols[n - 1]; },
    arcade: (t, s, P) => { if (s.t0 == null || t < s.t0) { s.t0 = t; s.iv = 0.06; s.i = 0; s.at = t; s.hold = 0; } if (s.hold) { if (t - s.hold > 2.5) { s.t0 = null; } return P.cols[s.i % P.cols.length]; } if (t - s.at > s.iv) { s.at = t; s.i++; s.iv *= 1.15; if (s.iv > 0.8) s.hold = t; } return P.cols[s.i % P.cols.length]; },
    ripple: (t, s, P) => { const per = P.hold + 1.2, n = P.cols.length, i = Math.floor(t / per) % n, f = t % per; const r = f < 1.2 ? 0.75 + 0.25 * Math.cos(f * 2 * Math.PI / 0.4) * Math.exp(-f * 2) : 1; return scale(P.cols[i], P.level * r); },
    swing: (t, s, P) => { const n = P.cols.length; if (n < 2) return P.cols[0]; const x = (t / P.per) % (2 * (n - 1)), y = x < n - 1 ? x : 2 * (n - 1) - x, i = Math.floor(y); return scale(xfade(P.cols[i], P.cols[Math.min(n - 1, i + 1)], ease(y - i), P.per, P), P.level); },
    stacker: (t, s, P) => { const n = P.cols.length, cyc = 4.2, k = Math.floor(t / cyc), f = t % cyc, cur = P.cols[k % n], nxt = P.cols[(k + 1) % n]; const pulses = [[0.2, 0.1], [0.6, 0.2], [1.2, 0.3], [2.0, 0.45]]; if (f > 3) return nxt; for (const [a, d] of pulses) if (f > a && f < a + d) return nxt; return cur; },
    ramp: (t, s, P) => { // one-shot (sunrise/sunset/sleep). Optional P.then = {m, ci:[indexes]} runs after the ramp ends.
      if (P.then && t > P.per) { if (!s.sub) s.sub = build(Object.assign({ level: P.level, rate: 1, ov: [] }, P.then, { ci: null }), P.then.ci.map(i => P.hexes[i])); /* round 5 bug fix: ci was applied twice (here and inside build), so every hand-off fell back to WHITE: the judge's 'ramps to white' / 'end strobe' / 'snap at 30 s' */ return s.sub(t - P.per); }
      let k = Math.min(1, t / P.per); if (P.curve === "sig") k = (1 / (1 + Math.exp(-9 * (k - 0.5))) - 1 / (1 + Math.exp(4.5))) / (1 / (1 + Math.exp(-4.5)) - 1 / (1 + Math.exp(4.5))); const RC = P.rampN ? P.cols.slice(0, P.rampN) : P.cols, n = RC.length, x = k * (n - 1), i = Math.floor(Math.min(x, n - 1.0001)); return scale(mix(RC[i], RC[i + 1] || RC[i], x - i), P.level); // round 5: rampN
    },
    blackout: (t, s, P) => { // base color with paired short blackouts (bats' wings)
      if (s.next == null || t < s.lt) s.next = t + rnd(0.8, 1.5); s.lt = t; if (t > s.next) { s.b = t; s.next = t + rnd(0.8, 1.5); }
      const d = t - (s.b ?? -9); return (d > 0 && d < 0.15) || (d > 0.3 && d < 0.45) ? BLACK : scale(P.cols[0], P.level);
    },
    spooky: (t, s, P) => { // mostly dark with double-blinking "eyes"
      if (s.next == null || t < s.lt) s.next = t + rnd(0.8, 2); s.lt = t; if (t > s.next) { s.blink = t; s.c = P.cols[1 + Math.floor(Math.random() * (P.cols.length - 1))] || P.cols[0]; s.next = t + 0.6 + rnd(0.8, 2); }
      const d = t - (s.blink ?? -9); return (d < 0.25 || (d > 0.35 && d < 0.6)) ? s.c : BLACK;
    },
  };
  // ---------- overlays ----------
  const O = {
    twinkle: (c, t, s, P) => {
      if (P.sync && !P.fast) { // over a stepping motion: sparkle mid-step on every 3rd step at most (deterministic flash budget)
        const st = P.sync, k = Math.floor(t / st); if (s.k !== k) { s.k = k; if (k % 3 === 1 && Math.random() < 0.75) { s.p = k * st + 0.35 * st; s.pc = P.accent; } }
        const d = t - (s.p ?? -9); return d >= 0 && d < 0.7 ? mix(c, s.pc, (P.tamp ?? GLINT + 0.1) * (d < 0.06 ? d / 0.06 : Math.exp(-(d - 0.06) / 0.17))) : c; }
      if (!s.on || t < s.lt) s.on = t; s.lt = t; if (t > s.on) { s.pp = s.p; s.p = t; s.pc = P.accent; s.on = gapNext(t, P, -Math.log(1 - Math.random()) / (P.orate || 2)); } const env = d => d < 0 || d > 0.7 ? 0 : d < 0.06 ? d / 0.06 : Math.exp(-(d - 0.06) / 0.17); const k = Math.max(env(t - (s.p ?? -9)), env(t - (s.pp ?? -9))); return k > 0 ? mix(c, s.pc, (P.tamp ?? GLINT + 0.1) * k) : c; },
    snow: (c, t, s, P) => { if (!s.on || t < s.lt) s.on = t; s.lt = t; if (t > s.on) { s.pp = s.p; s.p = t; s.on = gapNext(t, P, -Math.log(1 - Math.random()) / (P.orate || 1.2)); } const env = d => d < 0 || d > 1 ? 0 : d < 0.1 ? d / 0.1 : Math.exp(-(d - 0.1) / 0.25); const k = Math.max(env(t - (s.p ?? -9)), env(t - (s.pp ?? -9))); return k > 0 ? mix(c, COOLW, (P.samp ?? GLINT) * k) : c; },
    lightning: (c, t, s, P) => { if (!s.nx || t < s.lt) s.nx = t + rnd(3, 10); s.lt = t; if (t > s.nx) { s.st = t; s.fl = P.fast ? 2 + Math.floor(Math.random() * 2) : 2; s.nx = t + rnd(4, 15); } const d = t - (s.st ?? -9); for (let i = 0; i < (s.fl || 0); i++) { const a = i * 0.17; if (d > a && d < a + 0.05) return WHITE; } const e = (s.fl || 0) * 0.17; return d < e ? scale(c, 0.25) : d < e + 0.8 ? scale(c, 0.25 + 0.75 * ease((d - e) / 0.8)) : c; },
    sprinkle: (c, t) => scale(c, 0.86 + 0.14 * noise(t * 4.5)),
    flicker: (c, t) => scale(c, 0.8 + 0.14 * noise(t * 2.4 + 5) + 0.06 * noise(t * 13 + 2)),
  };

  // ======================================================================================================
  // v3 motion primitives (Light Lab v3, 2026-12-05). Each one is modeled on a REAL reference; the timing
  // numbers and their sources are in REVIEW-v3.md "Motion primitive spec". All stay <= 3 flashes/s
  // (WCAG 2.3.1) unless the user turns on "Allow fast strobe".
  // Envelope helpers: ar = attack/release (eased attack, exponential release); lin2 = linear-light gain
  // (used for shallow flicker so a <10% luminance ripple never counts as a "flash").
  // ======================================================================================================
  const ar = (d, a, tau) => (d < 0 ? 0 : d < a ? ease(d / a) : Math.exp(-(d - a) / tau));
  const gain = (c, g) => c.map(v => Math.min(1, v * g));
  const COOL = hexLin("#DCE6FF");
  const minLevelFor = (c, pwm) => { const m = Math.max(...c); return m <= 0 ? 1 : Math.min(1, Math.pow(pwm / 255 / m, 1 / 2.2)); }; // perceived level that keeps a dim base above the near-black guard
  Object.assign(M, {
    // PASS-BY (single-zone chase). On a pixel strip a chase is spatial; one bulb in that chase only ever sees
    // "color arrives, holds, leaves". We render exactly that: ~120 ms snap in, hold, a soft tail to ~72% as it
    // "passes", next color snaps in. Steps under 0.6 s read as blinking on a whole room, so the floor is 0.6 s.
    passby: (t, s, P) => {
      const n = P.cols.length, st = Math.max(P.step || 0.9, P.fast ? 0.15 : 0.6), k = Math.floor(t / st), f = t - k * st;
      const cur = P.cols[k % n], prev = P.cols[(k + n - 1) % n], tl = P.tailLv ?? 0.72, tf = P.tail ?? 0.3, sn = P.snap ?? 0.12;
      const t0 = st * (1 - tf); let lv = f > t0 ? 1 - (1 - tl) * ease((f - t0) / (st - t0)) : 1;
      if (f < sn) return scale(mix(scale(prev, tl), cur, ease(f / sn)), P.level);
      return scale(cur, P.level * lv);
    },
    // MARCH (Oelo "March": a repeating long-short-short beat). Color changes on the long beat; the two short beats
    // are brightness "stomps" (dip to 60%, 60 ms down / 120 ms back). Cycle >= 1.5 s keeps it <= 3 flashes/s.
    march: (t, s, P) => {
      const cyc = Math.max(1.5, (P.step || 0.3) * 4), n = P.cols.length, k = Math.floor(t / cyc), f = t - k * cyc;
      const cur = P.cols[k % n], prev = P.cols[(k + n - 1) % n]; let c = f < 0.1 ? mix(prev, cur, ease(f / 0.1)) : cur, v = 1;
      for (const b of [0.5, 0.75]) { const d = f - b * cyc; if (d >= 0 && d < 0.3) v = Math.min(v, 1 - 0.4 * (d < 0.06 ? ease(d / 0.06) : 1 - ease((d - 0.06) / 0.18))); }
      return cur === BLACK ? BLACK : scale(c, P.level * v);
    },
    // COMET pass: a comet head going by one point = fast rise (60 ms) and a long tail (tau = 35% of the step) that
    // never drops below 30%, so the next head arrives from a glow instead of a black "sawtooth" re-attack (v2 bug).
    comet: (t, s, P) => {
      const st = Math.max(P.step || 1.2, 0.8), n = P.cols.length, k = Math.floor(t / st), f = t - k * st, fl = P.floor ?? 0.3;
      const cur = P.cols[k % n], prev = P.cols[(k + n - 1) % n], prevEnd = fl + (1 - fl) * Math.exp(-(st - 0.06) / (st * 0.35));
      if (f < 0.06) return scale(mix(prev, P.head ? hexLin(P.head) : cur, ease(f / 0.06)), P.level * (prevEnd + (1 - prevEnd) * ease(f / 0.06)));
      if (P.head && f < 0.32) return scale(mix(hexLin(P.head), cur, ease((f - 0.06) / 0.26)), P.level * (fl + (1 - fl) * (0.55 * Math.exp(-(f - 0.06) / (st * 0.12)) + 0.45 * Math.exp(-(f - 0.06) / (st * 0.4)))));
      return scale(cur, P.level * (fl + (1 - fl) * (0.55 * Math.exp(-(f - 0.06) / (st * 0.12)) + 0.45 * Math.exp(-(f - 0.06) / (st * 0.4)))));
    },
    streak: (t, s, P) => M.comet(t, s, Object.assign({}, P, { step: Math.max(0.7, (P.step || 0.4) * 2), floor: P.floor ?? 0.22 })),
    // HEARTBEAT: cardiac cycle = S1 ("lub") at 0, S2 ("dub") at 34% of the cycle (systole share, UTMB); dub is softer.
    // 60 bpm default. Glow never leaves 28% (v2 dropped to 5% -> the strip's near-black guard turned it OFF twice a beat).
    pulse: (t, s, P) => {
      const per = P.per || 1, n = P.cols.length, k = Math.floor(t / per), f = t - k * per;
      const b = d => ar(d, 0.06, 0.16), b2 = d => ar(d, P.dubAtk ?? 0.06, P.dubTau ?? 0.16), v = Math.min(1, b(f) + (P.double ? (P.dub ?? 0.62) * b2(f - 0.34 * per) : 0)), fl = P.floor ?? 0.28;
      const c = n > 1 && f < 0.06 ? mix(P.cols[(k + n - 1) % n], P.cols[k % n], ease(f / 0.06)) : P.cols[k % n];
      return scale(c, P.level * (fl + (1 - fl) * v));
    },
    // STARS: a dim sky that never falls under the strip's near-black guard + star "glints" shaped like Twinklefox
    // (150 ms fade in, ~350 ms tail). v2 blinked the whole strip off 70x/min on navy skies.
    stars: (t, s, P) => {
      const lv0 = Math.max((P.baseLv ?? 0.22) * P.level, minLevelFor(P.cols[0], 9)), base = scale(P.cols[0], lv0);
      if (s.next == null || t < s.lt) { s.next = t + rnd(0.3, 1.5); s.pop = -9; } s.lt = t;
      if (t > s.next) { s.pp = s.pop; s.ppc = s.pc; s.pop = t; s.pc = P.cols.length > 1 ? P.cols[1 + Math.floor(Math.random() * (P.cols.length - 1))] : WHITE; s.next = gapNext(t, P, rnd(0.5, 2.2) / (P.rate || 1)); }
      const e = d => ar(d, P.gatk ?? 0.09, P.gtau ?? 0.22); let k = e(t - s.pop), c = s.pc; const kp = s.pp != null ? e(t - s.pp) : 0; if (kp > k) { k = kp; c = s.ppc; }
      return k > 0.004 ? mix(base, scale(c, P.level * (P.glv ?? 0.7)), Math.min(1, k) * (P.amp ?? GLINT)) : base;
    },
    // ARCADE (Oelo "a hue fills the strand and gradually slows"): prize-wheel deceleration. Starts at 0.34 s per
    // color (v2 started at 0.06 s = 16 color hits/s), +17% per step, 80 ms snaps, lands and glows 3 s, then restarts.
    arcade: (t, s, P) => {
      const n = P.cols.length; if (s.t0 == null || t < s.t0) { s.t0 = t; s.iv = P.iv0 ?? 0.34; s.i = P.vary ? (s.i0 ?? 0) : 0; s.at = t; s.hold = 0; s.prev = P.cols[s.i % n]; }
      if (s.hold) { const d = t - s.hold; if (d > 3.6) { if (P.vary) s.i0 = s.i + 1 + Math.floor(Math.random() * Math.max(1, n - 1)); s.t0 = null; return scale(P.cols[s.i % n], P.level); } const v = d > 3 ? 1 - 0.3 * ease((d - 3) / 0.6) : 0.85 + 0.15 * Math.sin(Math.PI * Math.min(1, d / 1.5)); return scale(P.cols[s.i % n], P.level * v); }
      if (t - s.at > s.iv) { s.prev = P.cols[s.i % n]; s.at = t; s.i++; s.iv *= P.grow ?? 1.17; if (s.iv > 1.1) s.hold = t; }
      const f = t - s.at, tick = P.tick && f < 0.1 ? 1 - P.tick * Math.sin(Math.PI * f / 0.1) : 1; return scale(f < 0.08 ? mix(s.prev, P.cols[s.i % n], ease(f / 0.08)) : P.cols[s.i % n], P.level * tick);
    },
    // STACKER (JellyFish: a color travels and stacks until the zone is one color). Single zone: the next color
    // pushes in with 4 growing soft-edged pulses, then takes over with a 400 ms fade. Cycle 5 s.
    stacker: (t, s, P) => {
      // round 4 (judge: "alternation should slow as the stack fills, then hold solid"): P.hold = seconds the full stack holds; P.slow = pulse gaps widen 0.35 -> 0.6 -> 1.0 s
      const n = P.cols.length, hold = P.hold || 0, cyc = (P.cyc || 5) + hold, sc = (cyc - hold) / 5, k = Math.floor(t / cyc), f = Math.min((t - k * cyc) / sc, 5), cur = P.cols[k % n], nxt = P.cols[(k + 1) % n];
      if (f > 3.6) return scale(f < 4 ? mix(cur, nxt, ease((f - 3.6) / 0.4)) : nxt, P.level);
      let w = 0; for (const [a, d] of (P.slow ? [[0.2, 0.18], [0.55, 0.28], [1.15, 0.42], [2.15, 0.75]] : [[0.4, 0.25], [1.1, 0.35], [1.9, 0.5], [2.8, 0.7]])) { const x = f - a; if (x > 0 && x < d) w = Math.max(w, Math.min(ease(x / 0.08), ease((d - x) / 0.08))); }
      return scale(mix(cur, nxt, w), P.level);
    },
    // RANDOM / confetti: random next color, but never a 1-frame cut (min 120 ms snap) and never shorter than 0.5 s.
    random: (t, s, P) => {
      if (P.holdMax) { const fd = Math.max(P.fade || 0, 0.12); if (s.t1 == null || t < s.tl) { s.t1 = t; s.a = P.cols[0]; s.b = P.cols[0]; s.du = rnd(P.holdMin ?? 0.5, P.holdMax); } s.tl = t;
        if (t - s.t1 > s.du) { s.t1 = t; s.a = s.b; let j; do { j = Math.floor(Math.random() * P.cols.length); } while (P.cols.length > 1 && P.cols[j] === s.a); s.b = P.cols[j]; s.du = rnd(P.holdMin ?? 0.5, P.holdMax); }
        const f = t - s.t1; return scale(f < fd ? xfade(s.a, s.b, ease(f / fd), fd, P) : s.b, P.level); }
      const fd = Math.max(P.fade || 0, 0.12), per = Math.max(0.5, (P.hold || 2)) + fd, k = Math.floor(t / per);
      if (s.k !== k) { s.k = k; s.a = s.b || P.cols[0]; if (P.bo && Math.random() < P.bo) s.b = scale(P.cols[0], 0.25); else { let j; do { j = Math.floor(Math.random() * P.cols.length); } while (P.cols.length > 1 && P.cols[j] === s.a); s.b = P.cols[j]; } }
      const f = t - k * per; return scale(f < fd ? xfade(s.a, s.b, ease(f / fd), fd, P) : s.b, P.level);
    },
    // SEQUENCE / JUMP (JellyFish "Sequence": the whole zone switches color each step). 80 ms snap instead of a
    // single-frame cut; still reads as a jump.
    sequence: (t, s, P) => { const n = P.cols.length, h = P.hold || 1.5, k = Math.floor(t / h), f = t - k * h, cur = P.cols[k % n], prev = P.cols[(k + n - 1) % n]; return scale(f < 0.08 ? mix(prev, cur, ease(f / 0.08)) : cur, P.level); },
    jump: (t, s, P) => M.sequence(t, s, P),
    // HALLOWEEN EYES (WLED "Halloween Eyes": a pair of eyes fades in, blinks, fades out at random intervals).
    spooky: (t, s, P) => {
      const eyes = P.cols.filter(c => c !== BLACK), glow = eyes[eyes.length - 1] || P.cols[0], dark = scale(glow, minLevelFor(glow, P.darkPwm ?? 8)), /* round 4: darkPwm = a faint night glow the eyes rise out of */ pool = eyes.length > 1 ? eyes.slice(0, -1) : eyes;
      if (s.e0 == null || t < s.lt) { s.e0 = t + rnd(0.8, 2); s.len = rnd(0.8, 1.3); s.c = pick(pool); } s.lt = t;
      let d = t - s.e0; if (d > s.len + 0.6) { s.e0 = t + rnd(P.gapMin ?? 3, P.gapMax ?? 6); s.len = rnd(0.8, 1.3); s.c = pick(pool); d = t - s.e0; }
      if (d < 0) return dark;
      let v = d < 0.6 ? ease(d / 0.6) : d > s.len ? 1 - ease((d - s.len) / 0.6) : 1; const bm = s.len * 0.45, db = d - bm;
      if (P.dbl) { for (const o of [0, 0.42]) { const e = db - o; if (e > 0 && e < 0.32) v *= 1 - 0.4 * Math.sin(Math.PI * e / 0.32); } } else if (db > 0 && db < 0.36) v *= 1 - 0.7 * Math.sin(Math.PI * db / 0.36);
      return mix(dark, scale(s.c, P.level), v);
    },
    // BATS: wings crossing a porch light = paired dips to 15% (40 ms down, 80 ms up), not full blackouts.
    blackout: (t, s, P) => {
      if (s.next == null || t < s.lt) s.next = t + rnd(0.8, 1.6); s.lt = t; if (t > s.next) { s.b = t; s.gp = rnd(0.35, 0.8); s.next = t + rnd(P.batMin ?? 2.2, P.batMax ?? 4); }
      const da = P.dipA ?? 0.25, dr = P.dipR ?? 0.35, dip = d => (d < 0 || d > da + dr ? 0 : d < da ? ease(d / da) : 1 - ease((d - da) / dr)), d = t - (s.b ?? -9), k = Math.max(dip(d), dip(d - (P.dipA ? s.gp || 0.5 : 0.7)));
      return scale(P.cols[0], P.level * (1 - (P.batDepth ?? 0.6) * k));
    },
    // FIREWORKS (JellyFish: a white "charge" travels, then bursts into the colors). Night-sky base instead of black,
    // faint warm launch trail (0.7 s), white break (70 ms), color bloom decaying (tau 0.5 s) with crackle glitter.
    fireworks: (t, s, P) => {
      const sky = P.skyHex ? hexLin(P.skyHex) : P.sky || hexLin("#0A1440"), base = scale(sky, Math.max(0.25, minLevelFor(sky, 9))), gap = P.gap ?? 1.0;
      const nextC = () => { const cs = P.cols.filter(c => c !== BLACK); if (!cs.length) return WHITE; if (P.inOrder) { s.ci = ((s.ci ?? -1) + 1) % cs.length; return cs[s.ci]; } return pick(cs); };
      if (s.c0 == null || t < s.lt) { s.c0 = t; s.g = rnd(0.4, 1.4) * gap; s.c = nextC(); } s.lt = t;
      if (P.barrage) { /* round 6 family 5: the last P.barrage s of each 30 s show is a dense barrage: shells every 0.4-0.55 s (<= 2.5 breaks/s) whose blooms overlap, a final white-gold salute, then smoke */
        const cy = t % 30, b0 = 30 - P.barrage - 2.5; if (cy >= b0) { const bt = cy - b0; if (bt > P.barrage) { const d = bt - P.barrage; return mix(base, scale(hexLin("#FFE6A0"), P.level), d < 0.6 ? 1 : Math.max(0, Math.exp(-(d - 0.6) / 0.35))); }
          if (!s.bar || s.bc !== Math.floor(t / 30)) { s.bc = Math.floor(t / 30); s.bar = []; let x = 0; while (x < P.barrage - 0.2) { s.bar.push([x, nextC()]); x += rnd(0.4, 0.55); } }
          let out = scale(base, 1.6); for (const [a, col] of s.bar) { const d = bt - a; if (d < 0) break; if (d < 0.05) { out = mix(scale(col, P.level), WHITE, 0.55); continue; } const v = d < 0.3 ? 1 : Math.exp(-(d - 0.3) / 0.35), wk = d < 0.4 ? 0.55 * (1 - ease((d - 0.05) / 0.35)) : 0; if (v > 0.02) out = add(scale(out, 1 - 0.5 * v), mix(scale(col, P.level * v), WHITE, wk)); } /* the white break eases into its color bloom (one snap per shell) */
          return out; } }
      const pr = P.finale ? (t % 30) / 30 : 0; let f = t - s.c0; const L = 0.7 * (1 - 0.45 * pr), B = 2.2 * (1 - 0.55 * pr); if (f > L + B + s.g * (1 - 0.8 * pr)) { s.c0 = t; s.g = rnd(0.4, 1.4) * gap; s.c = nextC(); f = 0; }
      if (f < L) return mix(base, hexLin("#FFC98A"), 0.25 * ease(f / L));
      const d = f - L; if (d < 0.07) return mix(scale(s.c, P.level), WHITE, 0.6);
      const v = Math.exp(-(d - 0.07) / (P.bloomTau ?? 0.5)), cr = d > 0.4 ? 1 - (P.crackle ?? 0.15) + (P.crackle ?? 0.15) * noise(t * 14) : 1;
      return mix(base, gain(scale(s.c, P.level), cr), Math.min(1, v * 1.1));
    },
    takeover: (t, s, P) => { const n = P.cols.length, st = Math.max(0.6, P.step || 0.6), chaseT = n * 2 * st, tk = P.tk ?? 1.2, cyc = chaseT + tk + 6, f = t % cyc; if (f < chaseT) return M.passby(f, s, Object.assign({}, P, { step: st })); if (f < chaseT + tk) { const k = (f - chaseT) / tk; return scale(xfade(P.cols[Math.floor((chaseT - 0.001) / st) % n], P.cols[n - 1], ease(k), tk, P), P.level * (P.tk ? 0.7 + 0.3 * Math.sin(Math.PI * k / 2) ** 2 : 1)); } return scale(P.cols[n - 1], P.level); },
    chase: (t, s, P) => M.passby(t, s, P),
    // CANDLE (statistical). A single candle in still air hardly flickers (Chen et al., Sci. Rep. 2019); the motion
    // comes in gusts. Calm 3-10 s: hover 82-90% with +-3% ripple. Gust 0.6-2 s: new targets every 50-120 ms,
    // ~15% chance of a draft dip to 50-62%, ~10% a flare to 100%; dips/flares spaced >= 0.6 s (flash cap). Dimmer = redder.
    candle: (t, s, P) => {
      if (s.tn == null || t < s.lt) { s.tn = t; s.a = 0.86; s.b = 0.86; s.ta = t; s.tb = t + 0.1; s.gust = t + rnd(2, 6); s.ge = 0; s.lastBig = -9; } s.lt = t;
      if (t > s.gust && !s.ge) s.ge = t + rnd(0.6, 2) * (P.gusty ?? 1); if (s.ge && t > s.ge) { s.ge = 0; s.gust = t + rnd(3, 10) / (P.gusty ?? 1); }
      if (t >= s.tb) { s.a = s.b; s.ta = t; const g = !!s.ge; s.tb = t + (g ? rnd(0.1, 0.18) : rnd(0.12, 0.3)); const r = Math.random();
        if (g && r < 0.15 && t - s.lastBig > 0.6) { s.b = rnd(0.58, 0.68); s.lastBig = t; } else if (g && r < 0.25 && t - s.lastBig > 0.6) { s.b = 1; s.lastBig = t; } else s.b = g ? rnd(0.84, 0.92) : rnd(0.85, 0.9); }
      const d = P.depth != null ? P.depth / 0.22 : 1, v0 = s.a + (s.b - s.a) * ease((t - s.ta) / (s.tb - s.ta)), v = Math.max(0.15, 1 - (1 - v0) * Math.min(1.6, d) * (P.depthScale ?? 1));
      const warm = P.cols[1] || hexLin("#FF5A10"); const c = mix(warm, P.cols[0], Math.max(0, Math.min(1, (v - 0.45) / 0.45)));
      return scale(c, P.level * (v + 0.03 * (noise(t * 9) - 0.5)));
    },
    // AURORA: green 557.7 nm oxygen line dominates; slow curtain drift (8-12 s color shifts); "pulsating aurora"
    // brightness with quasi-periods of ~2-20 s (UAF Geophysical Institute); every 15-40 s a red/violet upper fringe swells for ~5 s.
    aurora: (t, s, P) => {
      const g = P.cols[0], g2 = P.cols[1] || g, fr = P.cols.slice(2); const x = noise(t * (P.drift ?? 0.16) + 3);
      let c = mix(g, g2, ease(Math.max(0, Math.min(1, (x - 0.25) / 0.5))));
      if (fr.length) { if (s.fn == null || t < s.lt) { s.fn = t + rnd(8, 20); s.f0 = -99; } s.lt = t; if (t > s.fn) { s.f0 = t; s.fi = ((s.fi ?? -1) + 1) % fr.length; s.fc = fr[s.fi]; s.fn = t + rnd(P.fringeMin ?? 9, P.fringeMax ?? 22); } // fringe colors take turns
        const d = t - s.f0; if (d >= 0 && d < 5) c = P.fringeDip ? dipMix(c, s.fc, 0.85 * Math.sin(Math.PI * d / 5) ** 2, 0.45) : mixArc(c, s.fc, 0.7 * Math.sin(Math.PI * d / 5) ** 2); } // round 5: fringeDip
      // curtain swells: a slow brightening as a curtain folds overhead (UAF: pulsating aurora, 2-20 s quasi-periods)
      const sw = Math.sin(Math.PI * ((t / (P.swellPer ?? 11)) % 1)) ** 2; let v = 0.4 + 0.6 * (0.45 * sw + 0.35 * noise(t * 0.2 + 7) + 0.2 * noise(t * 0.5 + 11));
      if (P.patch) v *= 1 - P.patch * Math.max(0, Math.sin(2 * Math.PI * t / (2.6 + 1.4 * noise(t * 0.05 + 3)))) ** 2; // round 5: pulsating patches (UAF: 2-20 s quasi-periods)
      return scale(c, P.level * v);
    },
    // THEATER MARQUEE: from across a room a 3-phase marquee chase is almost steady (a third of bulbs always lit;
    // Wikipedia "Chase (lighting)"). So: steady bulb glow + a 2.5 Hz ripple kept under a 7% luminance swing
    // (not a flash) + every 6-10 s an "all bulbs" bump (one dip to 55%, 0.5 s). Palette colors trade every 8 s.
    marquee: (t, s, P) => {
      const n = P.cols.length, per = 8, k = Math.floor(t / per), f = t - k * per, c = n > 1 && f < 1 ? xfade(P.cols[(k + n - 1) % n], P.cols[k % n], ease(f), 1, P) : P.cols[k % n];
      if (s.nb == null || t < s.lt) { s.nb = t + rnd(3, 6); s.b0 = -9; } s.lt = t; if (t > s.nb) { s.b0 = t; s.nb = t + rnd(6, 10); }
      const d = t - s.b0, bump = d >= 0 && d < 0.5 ? Math.sin(Math.PI * d / 0.5) : 0;
      if (P.steps) { const st3 = P.steps[Math.floor(t * (P.stepHz ?? 4.8)) % P.steps.length]; return scale(c, P.level * (1 - 0.45 * bump) * st3); }
      return gain(scale(c, P.level * (1 - 0.45 * bump)), 0.88 + 0.12 * Math.cos(2 * Math.PI * (P.ripHz ?? 1.6) * t));
    },
    // NEON / FLUORESCENT: tube strike on start (two stutters within ~1 s), then a steady hum with a micro-flicker
    // (6% linear dip, 40 ms) every 2-8 s and a 2-stutter "buzz-out" every 25-60 s. Stutters <= 2 per second.
    neon: (t, s, P) => {
      const c = scale(P.cols[0], P.level); if (t < 1.3) { const on = (t > 0.18 && t < 0.28) || (t > 0.55 && t < 0.68) || t > 1.0; return on ? (t > 1.0 ? mix(scale(P.cols[0], 0.3 * P.level), c, ease((t - 1) / 0.3)) : scale(P.cols[0], 0.7 * P.level)) : scale(P.cols[0], 0.06 * P.level); }
      if (s.mf == null || t < s.lt) { s.mf = t + rnd(2, 8); s.bo = t + rnd(P.calm ? 60 : 25, P.calm ? 120 : 60); s.m0 = -9; s.b0 = -9; } s.lt = t;
      if (t > s.mf) { s.m0 = t; s.mf = t + rnd(2, 8); } if (t > s.bo) { s.b0 = t; s.bo = t + rnd(P.calm ? 60 : 25, P.calm ? 120 : 60); }
      const db = t - s.b0; if (db >= 0 && db < 0.75) { const off = (db < 0.08) || (db > 0.45 && db < 0.53); if (off) return scale(P.cols[0], 0.25 * P.level); }
      const dm = t - s.m0; return dm >= 0 && dm < (P.drop ? 0.07 : 0.04) ? gain(c, P.drop ?? 0.94) : c;
    },
    // FLASHLIGHT SWEEP: a dark scene (base at 18-30%) with a cool beam crossing the viewer: 180 ms rise, 120 ms
    // hold, 400 ms fall, every 1.2-4 s; 25% chance of a quick second pass. <= 1 flash per second.
    flashlight: (t, s, P) => {
      if (P.dwell) { /* round 6 family 2: a held handheld beam: rise 0.3-0.45 s, DWELL (P.dwell s, the beam rests on the subject), fall 0.45-0.6 s; starts >= P.gapMin apart, never a quick second blip; ~1 Hz hand sway + tremor while it dwells */
        const base = scale(P.cols[0], Math.max(P.base ?? 0.25, minLevelFor(P.cols[0], 9)) * P.level), beam = P.cols[1] || COOL;
        if (s.nx == null || t < s.lt) { s.nx = t + rnd(0.4, 1.2); s.p0 = -99; } s.lt = t;
        if (t > s.nx) { s.p0 = t; s.ru = rnd(0.3, 0.45); s.dw = P.dwell * rnd(0.75, 1.3); s.fa = rnd(0.45, 0.6); s.a0 = rnd(0.82, 1); s.nx = t + s.ru + s.dw + s.fa + rnd(P.gapMin ?? 1.2, P.gapMax ?? 2.8); }
        const d = t - s.p0; let k = d < 0 ? 0 : d < s.ru ? ease(d / s.ru) : d < s.ru + s.dw ? 1 : d < s.ru + s.dw + s.fa ? 1 - ease((d - s.ru - s.dw) / s.fa) : 0;
        k *= s.a0 || 1; if (k > 0.2) k *= 1 - (P.swayD ?? 0.2) * (0.55 * n1(t * 1.1 + 11) + 0.45 * (0.5 + 0.5 * Math.sin(2 * Math.PI * 0.9 * t))) - 0.03 * noise(t * 10.3 + 3);
        return k > 0.003 ? mix(base, scale(beam, P.level), Math.max(0, k) * (P.amp ?? 0.85)) : base; }
      const base = scale(P.cols[0], Math.max(P.base ?? 0.25, minLevelFor(P.cols[0], 9)) * P.level), beam = P.cols[1] || COOL;
      if (s.nx == null || t < s.lt) { s.nx = t + rnd(0.6, 2); s.p0 = -9; s.p1 = -9; } s.lt = t;
      if (t > s.nx) { s.p0 = t; s.du = rnd(0.75, 1.5); s.a0 = rnd(0.6, 1); s.p1 = Math.random() < 0.25 ? t + s.du + rnd(0.3, 0.5) : -9; s.nx = t + s.du + rnd(1.0, 3.2) * (P.slow ?? 1); }
      const du = s.du || 1, e = d => { d /= du; return d < 0 || d > 0.7 ? 0 : d < 0.18 ? ease(d / 0.18) : d < 0.3 ? 1 : 1 - ease((d - 0.3) / 0.4); };
      let k = Math.max(e(t - s.p0) * (s.a0 || 1), 0.7 * e(t - s.p1)); if (k > 0.25) k *= 1 - (P.shake ?? 0.07) * noise(t * 9 + 4); // hand shake inside the beam
      return k > 0.003 ? mix(base, scale(beam, P.level), k * (P.amp ?? 0.85)) : base;
    },
    // CHARGE -> RELEASE (energy build-up moments: Super Saiyan, Thunderbolt, Avatar State, heat vision):
    // exponential build over `per` s with growing shimmer, ONE white/peak flash (90 ms), glow in the power color,
    // 2.5 s decay back to the resting color, short rest. One flash per cycle.
    charge: (t, s, P) => {
      const B = P.per || 4, PK = P.peakHold ?? 0.09, cyc = B + PK + (P.sustain ?? 0) + 2.5 + (P.rest ?? 1.5), f = t % cyc, rest = P.cols[0], pow = P.cols[1] || rest, peak = P.cols[2] || WHITE;
      const hold = P.sustain ?? 0;
      if (f < B && P.pulses) { /* round 6 family 6: the build is a train of visible pulses whose spacing shrinks from P.pulses[0] to P.pulses[1] s (>= 0.34 s: under the 3/s cap) while the glow grows */
        const k = (Math.exp(2.2 * f / B) - 1) / (Math.exp(2.2) - 1); if (!s.pt || s.pB !== B) { s.pB = B; s.pt = []; let x = 0.3, iv = P.pulses[0]; while (x < B - 0.25) { s.pt.push(x); x += iv; iv = Math.max(P.pulses[1], iv * (P.pulseK ?? 0.8)); } }
        let pv = 0; for (const a of s.pt) pv = Math.max(pv, ar(f - a, 0.04, 0.09)); const cc = scale(mix(rest, pow, k), P.level * (0.4 + 0.4 * k)); return mix(cc, scale(mix(pow, peak, 0.35), P.level), Math.min(1, pv * (0.55 + 0.45 * k))); }
      if (f < B) { const k = (Math.exp(2.2 * f / B) - 1) / (Math.exp(2.2) - 1), ph = 2 * Math.PI * (0.8 * f + 0.5 * f * f / B), sh = 1 - (P.throb ?? 0.12) * k * (0.5 + 0.5 * Math.sin(ph)); const cc = gain(scale(mix(rest, pow, k), P.level * (0.45 + 0.5 * k)), sh);
        if (P.accel) { const fq = 2 + 9 * (f / B) ** 2; return lim(cc, 1 - 0.5 * (f / B) * (0.5 + 0.5 * Math.sin(2 * Math.PI * (2 * f + 3 * f * f * f / (B * B))))); } return cc; } // round 5: accel = flicker speeding up toward the release
      if (f < B + PK) return scale(peak, P.level);
      if (hold && f < B + PK + hold) return gain(scale(pow, P.level), 0.93 + 0.07 * noise(t * 6));
      const d = f - B - PK - hold; if (d < 2.5) return scale(mix(pow, rest, ease(d / 2.5)), P.level * (0.95 - 0.5 * ease(d / 2.5)));
      return scale(rest, P.level * 0.45);
    },
    // ROTATING BEACON (rotating warning lamps, lighthouses, Star Trek red alert): one sweep per revolution; the
    // lobe is cos^k of the beam angle (k = 6), optional asymmetric "rise smooth, drop fast". 60 rpm default.
    beacon: (t, s, P) => {
      const per = P.per || 1, n = P.cols.length, k = Math.floor(t / per), ph = (t - k * per) / per, fl = P.floor ?? 0.18;
      let lobe; if (P.asym) lobe = ph < 0.6 ? ease(ph / 0.6) ** 1.5 : Math.exp(-(ph - 0.6) / 0.08); else lobe = Math.max(0, Math.cos(Math.PI * (ph - 0.5))) ** (P.k || 6);
      const c = P.cols[k % n]; return scale(c, P.level * (fl + (1 - fl) * lobe));
    },
    // WIG-WAG (railroad crossing / headlight wig-wag): two lamps alternate at 35-65 flashes/min each (US crossing
    // signals); incandescent lamps take ~100-150 ms to warm up and cool down, so the edges are soft, not cuts.
    wigwag: (t, s, P) => {
      const fpm = P.fpm || 50, half = 60 / fpm / 2, k = Math.floor(t / half), f = t - k * half, n = P.cols.length, edge = P.edge ?? 0.13;
      const c = P.cols[k % n], prev = P.cols[(k + n - 1) % n], offLv = P.off ?? 0.0;
      if (n === 1) { const on = k % 2 === 0; const v = on ? ease(Math.min(1, f / edge)) : 1 - ease(Math.min(1, f / edge)); return scale(c, P.level * (offLv + (1 - offLv) * v)); }
      return scale(f < edge ? mix(prev, c, ease(f / edge)) : c, P.level);
    },
    // CAUSTICS (sunlight through moving water): base water color with drifting bright ripples (0.4-1.5 Hz noise),
    // ripple highlights pull toward the light color. Kept as a slow-noise glide, never a flash.
    caustic: (t, s, P) => {
      const w = P.cols[0], l = P.cols[1] || COOL, sp = (P.speed ?? 1) * 1.8, r = 0.6 * noise(t * 0.9 * sp) + 0.4 * noise(t * 2.1 * sp + 5), hi = Math.max(0, (r - 0.4) / 0.6) ** 1.4;
      const c = P.cols[2] ? mix(w, P.cols[2], ease(noise(t * 0.05 + 2))) : w; return scale(mix(c, l, (P.glintAmp ?? 0.7) * hi), P.level * (0.58 + 0.42 * r)); // round 4: lower base, deeper troughs
    },
    // PORTAL / ENERGY SWIRL: two close hues swirl (0.7 Hz) with churn and occasional bright crackle sparks.
    portal: (t, s, P) => {
      const a = P.cols[0], b = P.cols[1] || a, cr = P.cols[2] || WHITE; let c = mix(a, b, 0.5 + 0.5 * Math.sin(2 * Math.PI * 0.7 * t + 2 * noise(t * 0.5)));
      c = scale(c, P.level * (0.8 + 0.2 * noise(t * 1.7)));
      if (s.nx == null || t < s.lt) { s.nx = t + rnd(0.5, 1.5); s.p = -9; } s.lt = t; if (t > s.nx) { s.p = t; s.nx = gapNext(t, P, rnd(0.6, 1.8)); }
      const k = ar(t - s.p, 0.04, 0.12); return k > 0.004 ? mix(c, scale(cr, P.level), 0.45 * k) : c;
    },
    // STRANGER THINGS ALPHABET WALL: one C7 bulb lights per letter with a halting rhythm (0.55-0.85 s on, 0.25-0.5 s
    // dark), words separated by 1.2 s, then "RUN": every bulb flickers (3 flickers over 1.2 s, under the cap),
    // all bulbs glow 3 s, fade. Bulb colors cycle like a real multicolor C7 string.
    alphabet: (t, s, P) => {
      if (!s.seq) { const words = P.words || ["RIGHT", "HERE", "RUN"], bulbs = P.cols.slice(0, Math.max(1, P.cols.length - 1)), wall = P.cols[P.cols.length - 1], seq = []; let bi = 0, x = 0;
        const all = bulbs.reduce((acc, c) => acc.map((v, i) => v + c[i] / bulbs.length), [0, 0, 0]), allC = all.map(v => v / Math.max(...all) * 0.9);
        for (const w of words) { if (w === "RUN") { seq.push([allC, 0.3, 0.3]); seq.push([null, 0.25, 0]); seq.push([allC, 0.25, 0.05]); seq.push([null, 0.2, 0]); seq.push([allC, 0.35, 0.05]); seq.push([null, 0.2, 0]); seq.push([allC, 3, 0.08]); seq.push([null, 2.5, 1.2]); continue; }
          for (const ch of w) { const b = bulbs[bi++ % bulbs.length]; if (P.stutter) { seq.push([scale(b, 0.55), 0.07, 0.03]); seq.push([null, 0.1, 0.03]); } seq.push([b, 0.55 + ((ch.charCodeAt(0) * 37) % 30) / 100, 0.1]); seq.push([null, 0.25 + ((ch.charCodeAt(0) * 53) % 25) / 100, 0.12]); } seq.push([null, P.wordGap ?? 1.0, 0.12]); }
        s.seq = seq; s.tot = seq.reduce((a, g) => a + g[1], 0); s.wall = scale(wall, minLevelFor(wall, 12)); }
      let x = t % s.tot, i = 0; while (x >= s.seq[i][1] && i < s.seq.length - 1) { x -= s.seq[i][1]; i++; }
      const col = g => (g[0] ? scale(g[0], P.level) : s.wall), cur = col(s.seq[i]), f = s.seq[i][2];
      if (f > 0 && x < f) return mix(col(s.seq[(i + s.seq.length - 1) % s.seq.length]), cur, ease(x / f)); return cur;
    },
  });
  // GLITTER overlay: small, sparse glints (30% mix toward white, >= 0.4 s apart) that never read as flashes.
  O.glitter = (c, t, s, P) => { if (s.nx == null || t < s.lt) { s.nx = t + rnd(0.2, 1); s.p = -9; } s.lt = t; if (t > s.nx) { s.pp = s.p; s.p = t; s.nx = gapNext(t, P, -Math.log(1 - Math.random()) / (P.grate || 1.5)); }
    const k = Math.max(ar(t - s.p, 0.05, 0.14), ar(t - (s.pp ?? -9), 0.05, 0.14)); return k > 0.004 ? mix(c, P.gcol || WHITE, (P.gamp ?? 0.32) * k) : c; };
  // HEART overlay (round 3): a subtle lub-dub brightness accent every heartPer s (Valentine's).
  O.heart = (c, t, s, P) => { const x = t % (P.heartPer || 5), b = d => ar(d, 0.06, 0.14), k = Math.min(1, b(x) + 0.6 * b(x - 0.34)); return scale(c, 0.82 + 0.18 * k); };
  // STUTTER overlay (round 2): a failing sign / rattle / glitch = two quick dips to stDepth, 0.3 s apart, every 5-12 s.
  O.stutter = (c, t, s, P) => { if (s.nx == null || t < s.lt) s.nx = t + rnd(2, 5); s.lt = t; if (t > s.nx) { s.b = t; s.nx = t + rnd(P.stMin ?? 5, P.stMax ?? 12); }
    const d = t - (s.b ?? -99), dip = x => x >= 0 && x < 0.07; return dip(d) || dip(d - 0.3) ? scale(c, P.stDepth ?? 0.35) : c; };
  // SWELL overlay: every swPer s, a slow sin^2 swell (swDur s) toward one palette color (P.swAcc index), amplitude swAmp.
  O.swell = (c, t, s, P) => { const x = (t + (P.swOff ?? 0)) % (P.swPer || 12), d = P.swDur || 3; if (x >= d) return c; const amp = P.swAmp ?? 0.6, k = amp * Math.sin(Math.PI * x / d) ** 2, acc = P.all[P.swAcc ?? (P.all.length - 1)] || WHITE; return amp >= 0.95 ? xfade(c, acc, k, d, P) : mix(c, acc, k); }; // round 4: a FULL swell to an unrelated hue goes through dim; a partial tint stays a tint (no wheel walk: mix keeps unrelated hues on a straight line)
  // BURST3 overlay: every 14-25 s, three 60 ms white flashes 0.33 s apart (exactly at the 3-per-second cap).
  O.burst3 = (c, t, s, P) => { if (s.nx == null || t < s.lt) s.nx = t + rnd(P.b3first ?? 6, (P.b3first ?? 6) * 2); s.lt = t; if (t > s.nx) { s.b = t; s.nx = t + rnd(P.b3min ?? 14, P.b3max ?? 25); } const d = t - (s.b ?? -99), len = 0.34 * (P.b3n ?? 3); if (d < 0 || d > len) return c; const ph = d % 0.34; return d < len && ph < 0.06 ? (P.burstColor || WHITE) : c; }; // round 4: P.b3n = flashes per burst (default 3)
  // LIGHTNING overlay (rewritten). A cloud-to-ground flash is usually 3-4 return strokes 40-60 ms apart (Luther
  // College lightning sequence; NWS: 20-50 ms pauses). At <= 3 flashes/s we render ONE bright stroke whose
  // restrikes are shallow 7% linear ripples at 50 ms (too small to count as flashes), a 350 ms exponential decay,
  // and in 35% of storms a 75% restrike ~0.5 s later. Faint "leader" glow 30 ms before. Cooldown 4-15 s.
  O.lightning = (c, t, s, P) => {
    // Round 2: a real flash is 3-4 return strokes (Luther College; NWS). At <= 3 flashes/s we show 2-3 VISIBLE strokes
    // 0.3-0.42 s apart, each dropping to ~30% before the next, then a 0.35 s afterglow decay. Faint leader before.
    if (s.nx == null || t < s.lt) s.nx = t + rnd(1.5, 5); s.lt = t;
    if (t > s.nx) { s.st = t + (P.leader ? 0.25 : 0); const n = P.strokes ?? (Math.random() < 0.6 ? 3 : 2); s.str = [0]; /* round 5: strokes = fixed restrike count */ for (let i = 1; i < n; i++) s.str.push(s.str[i - 1] + rnd(0.32, 0.42)); s.am = s.str.map((_, i) => i ? rnd(0.7, 0.95) : 1); s.nx = t + rnd(4, 12) * (P.stormGap ?? 1); }
    const d = t - (s.st ?? -99); if (d < 0 || d > 3) return c;
    const bolt = P.boltColor || COOL; let k = d < 0.04 ? 0.1 : 0; if (P.leader && d < 0.04) k = 0; if (P.leader) { const e = d + 0.25; if (e < 0.06 || (e > 0.12 && e < 0.17)) k = P.leaderLv ?? 0.14; } // faint stepped-leader flicker before the stroke
    s.str.forEach((a, j) => { const e = d - 0.04 - a; if (e < 0) return; const last = j === s.str.length - 1;
      const v = e < 0.05 ? 1 : last ? Math.exp(-(e - 0.05) / 0.35) : 0.28 + 0.72 * Math.exp(-(e - 0.05) / 0.06); if (!last && e > s.str[j + 1] - a) return; k = Math.max(k, s.am[j] * v); });
    return k > 0.003 ? mix(c, bolt, Math.min(1, k)) : c;
  };
  // GAMEDAY (team template, round 2): a flag-wave between the team's colors (primary ~65% of the time) plus ONE
  // signature moment every ~20 s that is real for that team/sport: td = touchdown/score 3 pulses then a glow;
  // goal = hockey goal lamp (rotating red beacon); hr = home-run firework; tower = UT Tower lit up (swell to full
  // primary + white); horn = soccer goal horn (long swell); chant = two-color call-and-response claps.
  M.gameday = (t, s, P) => {
    // Round 3 (judge patterns 3+5): the flag HOLDS each team color (primary = share of the time, the others split the
    // rest) with short 0.45 s glides (glide <= ~20% of the time), and the moment SNAPS (attack <= 0.1 s).
    const fl = P.flag ? P.flag.map(i => P.cols[i]).filter(Boolean) : P.cols.slice(0, Math.max(1, P.cols.length - (P.mc != null ? 0 : 0)));
    const n = fl.length, per = P.per || 8, sh = n > 1 ? (P.share ?? 0.55) : 1, gl = P.gl ?? Math.min(0.45, per * 0.08), x = t % per;
    const segs = n > 1 ? [sh * per, ...Array(n - 1).fill((1 - sh) * per / (n - 1))] : [per]; let acc = 0, i = 0; while (i < n - 1 && x >= acc + segs[i]) { acc += segs[i]; i++; }
    const fx = x - acc, cur = fl[i], nxt = fl[(i + 1) % n]; let c = n > 1 && fx > segs[i] - gl ? mix(cur, nxt, ease((fx - (segs[i] - gl)) / gl)) : cur, lv = 1;
    const MC = P.mc != null ? P.cols[P.mc] : (P.cols[2] || WHITE), A = fl[0], B = fl[1] || A;
    const ev = P.every || 20, f = (t + (P.off ?? 8)) % ev, mo = P.moment || "td";
    if (f < 3.6) {
      if (mo === "td" && P.tdPulse) { /* round 6 family 6: the touchdown burst ALTERNATES moment color / team color / moment color (same 3 hits, same timing, same glow as round 5), so it reads as a pulse, never a flat hold of one color */
        const LM = toLab(MC), AL = [A, ...fl.slice(1)].find(x => x !== BLACK && Math.max(...x) > 0.05 && Math.hypot(...toLab(x).map((v, i) => v - LM[i])) > 0.12) || A; /* a team whose lead color IS the moment color pulses its next color */
        let k = 0, cc = MC; [0, 0.36, 0.72].forEach((a, j) => { const v = ar(f - a, 0.05, 0.12); if (v > k) { k = v; cc = j === 1 ? AL : MC; } });
        const dimA = scale(A, 0.6), base = f < 0.3 ? mix(c, dimA, ease(f / 0.3)) : f < 1.0 ? dimA : f < 1.3 ? mix(dimA, A, ease((f - 1.0) / 0.3)) : f < 3.1 ? A : mix(A, c, ease((f - 3.1) / 0.5)); c = mix(base, cc, (cc === MC ? 0.85 : 1) * k); }
      else if (mo === "td") { let k = 0; for (const a of [0, 0.36, 0.72]) k = Math.max(k, ar(f - a, 0.05, 0.12)); const base = f < 0.3 ? mix(c, A, ease(f / 0.3)) : f < 3.1 ? A : mix(A, c, ease((f - 3.1) / 0.5)); c = mix(base, MC, 0.85 * k); } // touchdown: three snapped hits (~3/s) over the team color, then the team color glows and hands back to the flag
      else if (mo === "goal") { const red = P.goalCol || hexLin("#FF1000"), ph = (f % 0.8) / 0.8, lobe = Math.max(0, Math.cos(Math.PI * (ph - 0.5))) ** 4, env = f < 0.05 ? f / 0.05 : f < 3 ? 1 : 1 - ease((f - 3) / 0.5); c = xfade(c, red, env * (0.35 + 0.65 * lobe), 2, P); } // round 4: a green/blue team color and the red lamp swap through dim, never through yellow
      else if (mo === "hr") { if (f < 0.6) c = mix(c, hexLin("#FFC98A"), 0.3 * ease(f / 0.6)); else { const d = f - 0.6, k = d < 0.06 ? ease(d / 0.06) : Math.exp(-(d - 0.06) / 0.7); c = mix(c, d < 0.1 ? mix(B, WHITE, 0.5) : B, 0.9 * k); } }
      else if (mo === "tower") { const k = f < 0.08 ? ease(f / 0.08) : f < 2.8 ? 1 : 1 - ease((f - 2.8) / 0.8); c = mix(c, A, k); lv = 0.8 + 0.2 * k; }
      else if (mo === "horn") { const k = f < 0.1 ? ease(f / 0.1) : f < 2.6 ? 1 - 0.15 * Math.sin(Math.PI * (f - 0.1) / 2.5) : 1 - ease((f - 2.6) / 1); c = mix(c, MC, 0.8 * k); }
      else if (mo === "hrfw") { // HOME-RUN FIREWORKS (Minute Maid / Globe Life): a launch glow, then 3 shells: white break -> team-color bloom, decaying
        const FW = (P.fw || [2, 1, 2]).map(i => P.cols[i] || WHITE); if (f < 0.5) c = mix(c, scale(hexLin("#FFC98A"), 0.6), 0.35 * ease(f / 0.5)); else { const d0 = f - 0.5; let k = 0, cc = FW[0], br = 0; [0, 0.95, 1.9].forEach((a, j) => { const d = d0 - a; if (d < 0) return; const v = d < 0.07 ? 1 : Math.exp(-(d - 0.07) / 0.4); if (v > k) { k = v; cc = FW[j % FW.length]; br = d < 0.07 ? 1 : 0; } }); c = mix(c, br ? WHITE : cc, 0.92 * Math.min(1, k)); } }
      else if (mo === "launch") { // ROCKET LAUNCH: a rising rumble (flicker grows, lim-limited) into one bright white burst, then the team color returns
        if (f < 1.8) { const k = ease(f / 1.8); c = lim(mix(scale(c, 0.55 + 0.35 * k), scale(fl[1] || WHITE, 0.55 + 0.35 * k), 0.4 * k), 1 - 0.35 * k * (0.5 + 0.5 * noise(t * 13))); } else { const d = f - 1.8; c = d < 0.3 ? MC : mix(MC, c, ease((d - 0.3) / 1.4)); } }
      else if (mo === "callresp") { // CALL-AND-RESPONSE: the team color 'calls' (a pulse), the crowd answers with a white burst 0.5 s later; 3 rounds
        const CA = P.cols[P.ca ?? 0], RESP = MC; let k = 0, cc = CA; for (let j = 0; j < 3; j++) { const a = j * 1.15, vc = ar(f - a, 0.12, 0.2), vr = ar(f - a - 0.5, 0.04, 0.16); if (vc > k) { k = vc; cc = CA; } if (vr > k) { k = vr; cc = RESP; } } c = mix(scale(c, 0.6), cc, Math.min(1, k)); lv = 0.75 + 0.25 * Math.min(1, k); }
      else if (mo === "over") { // FLASH BURSTS OVER A DARK BASE (verde over black): the base drops to the dark team color, 3 snapped hits of the moment color
        const OB = P.cols[P.ob ?? 1] || BLACK; let k = 0; for (const a of [0.3, 0.8, 1.3]) k = Math.max(k, ar(f - a, 0.08, 0.22)); const base = f < 0.25 ? mix(c, OB, ease(f / 0.25)) : f < 1.8 ? OB : mix(OB, c, ease(Math.min(1, (f - 1.8) / 0.5))); c = mix(base, MC, Math.min(1, k)); }
      else if (mo === "chant") { const hits = [0, 0.5, 1.4, 1.9]; let k = 0, cc = MC; hits.forEach((a, j) => { const v = ar(f - a, 0.05, 0.14); if (v > k) { k = v; cc = j < 2 ? B : A; } }); c = mix(c, cc, 0.85 * k); }
    }
    return scale(c, P.level * lv);
  };

  // ---------- parse a research "translation" sentence into a motion recipe ----------
  // v3: the earliest motion word in the main clause wins (not a fixed priority list); secondary clauses
  // that describe events ("win celebration =", "at midnight", "alt palette", "optional ...") are set aside.
  const KW = [
    ["ramp", /one-shot|\bramp\b|fade to off/], ["spooky", /mostly dark/], ["blackout", /blackout flicker/],
    ["river", /\briver\b|\bdrift\b/], ["fire", /\bfire\b(?![- ]?style)|flame|\bember|bonfire/], ["candle", /candle|irregular dimming/],
    ["fireworks", /firework/], ["stars", /\bstars\b|starry/], ["comet", /meteor|comet/], ["pulse", /heartbeat|\bpulse/],
    ["breathe", /breath/], ["takeover", /takeover/], ["arcade", /arcade|prize wheel/], ["strobe", /strobe|\bblink/],
    ["random", /\brandom|shuffle|confetti/], ["march", /\bmarch/], ["streak", /streak/], ["bolt", /\bbolt/],
    ["chase", /chase|hard-cut|hard cut/], ["jump", /\bjump/], ["ripple", /ripple/], ["swing", /swing|ping-pong/],
    ["wave", /\bwave/], ["paint", /\bpaint|\bwipe\b/], ["stacker", /\bstack/], ["seqfade", /sequence with fade|fade in\b/],
    ["sequence", /sequence/], ["rainbow", /hue wheel|gradual|rainbow/], ["shimmer", /heat-shimmer|shimmer noise|noise between/],
    ["twinkle", /twinkle|sparkle/], ["sprinkle", /\bshimmer|\bnoise\b/], ["static", /\bstatic\b|\bsolid\b/], ["fade", /\bfade|crossfade|rotate|alternation/],
  ];
  const ACCENT = /twinkle|sparkle|\bsparks?\b|\bpops?\b|ornament|droplet|comet|\bpulses?\b|swell/;
  function parse(txt, colors) {
    colors = colors || [];
    const all = (txt || "").toLowerCase().replace(/\s+/g, " ");
    const clauses = all.split(/;|\.(?:\s|$)/).map(x => x.trim()).filter(Boolean);
    const SET_ASIDE = /celebration|made basket|at midnight|power pellet|alt palette|variant|^optional|^or /;
    let gentle = false;
    const kept = clauses.filter((c, i) => { if (i > 0 && SET_ASIDE.test(c)) { if (/^optional.*breath/.test(c)) gentle = true; return false; } return true; });
    const s = kept.join("; ");
    const has = w => s.includes(w);
    const nums = re => { const m = s.match(re); return m ? (m[2] ? (parseFloat(m[1]) + parseFloat(m[2])) / 2 : parseFloat(m[1])) : null; };
    // every time value with its context: "1.5 s hold", "300 ms crossfade", "/ 1.2 s", "10-30 min"
    const times = []; s.replace(/(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?\s*(ms|s)\b/g, (m0, a, b, u, idx) => { const v = (b ? (+a + +b) / 2 : +a) * (u === "ms" ? 0.001 : 1); times.push({ v, ms: u === "ms", before: s.slice(Math.max(0, idx - 10), idx), after: s.slice(idx + m0.length, idx + m0.length + 28) }); return m0; });
    const isFade = x => /^\s*(?:oklab |cosine |linear |sinusoidal )?(?:cross)?fades?\b|^\s*(?:linear )?fill-crossfade/.test(x.after) || /fade\s*$/.test(x.before) || /\/\s*$/.test(x.before);
    const isHold = x => /^\s*(?:hold|per color|per stop|each|\/)/.test(x.after) || /hold\s*$/.test(x.before);
    const tHold = () => (times.find(isHold) || times.find(x => !isFade(x)) || {}).v;
    const tFade = () => (times.find(x => isFade(x) && !isHold(x)) || {}).v;
    const first = () => (times[0] || {}).v;
    // motion = earliest keyword in the kept text
    let m = "fade", at = 1e9;
    for (const [k, re] of KW) { const mm = s.match(re); if (mm && mm.index < at) { at = mm.index; m = k; } }
    if (/breathing chase/.test(s)) m = "chase";
    if (at === 1e9 && /\bbase\b/.test(s)) m = "static"; // "Base ice blue 70% with Snowflake overlay"
    if (m === "static") { // "Static X with slow Breath / heat-shimmer / candle": the later motion animates the one color
      let m2 = null, a2 = 1e9; for (const [k, re] of KW) { if (["static", "fade"].includes(k)) continue; const mm = s.match(re); if (mm && mm.index > at && mm.index < a2) { a2 = mm.index; m2 = k; } }
      if (m2 && ["shimmer", "breathe", "candle", "fire", "sprinkle", "twinkle"].includes(m2)) m = m2;
      if (gentle) m = "breathe";
    }
    const whiteBreath = /\+\s*(?:slow |gentle )?(?:white|gold|warm) breath/.test(s);
    if (m === "sequence" && /crossfade|fade/.test(s)) m = "fade"; // "Sequence 1.5 s per color with 300 ms crossfade"
    // one base color + accent events => accent motion
    const baseLike = /\bbase\b/.test(s) || /^(?:static|solid)\b/.test(s);
    if (baseLike && (ACCENT.test(s) || whiteBreath) && !/snow/.test(s) && ["static", "twinkle", "comet", "pulse", "breathe", "random", "spooky", "sprinkle", "fade"].includes(m)) m = "accent";
    // comets over a dark first color = meteors on a night-sky base
    if (m === "comet" && colors.length > 1 && Math.max(...hexLin(colors[0])) < 0.1 && colors.slice(1).some(c => Math.max(...hexLin(c)) > 0.5)) m = "accent";
    // brightness: "at 70%", "max brightness 75%", "60% max", "base ... 70%", "amber 10%"; ranges -> mean; skip noise/swell/fade ranges
    let lvl = nums(/(?:\bat|max(?:imum)?(?: brightness)?)\s*(\d+)(?:\s*-\s*(\d+))?\s*%(?!\s*(?:noise|swell))/) ?? nums(/(\d+)\s*%\s*max/);
    if (lvl == null) { const mm = s.match(/(?:base|white|amber|violet|blue|green|purple|red|warm)[^(%;,]{0,14}?\b(\d+)\s*%(?!\s*(?:micro|cross|fade|swell|noise|saturation))/); if (mm) lvl = +mm[1]; }
    const P = { m, hold: 2, fade: 1.5, step: 0.35, per: 5, rate: 2, level: lvl ? Math.min(1, lvl / 100) : 1 };
    const micro = nums(/(\d+)\s*%\s*(?:micro-?fade|crossfade|fades?)/); if (micro != null) P.micro = Math.min(0.5, micro / 100);
    const desat = nums(/reduce saturation (\d+)\s*%/); if (desat) P.desat = desat / 100;
    const hasBlack = colors.some(c => c.toUpperCase() === "#000000");
    if (m === "fade" || m === "paint") {
      const seqPer = /sequence/.test(s) && times.find(x => /^\s*per color/.test(x.after) && !isFade(x));
      let h = tHold(), f = tFade();
      if (/slow fade (\d+(?:\.\d+)?) s/.test(s) && f == null && !/hold/.test(s)) { h = +s.match(/slow fade (\d+(?:\.\d+)?) s/)[1]; f = Math.min(2.5, h * 0.5); }
      const fm = s.match(/fade (\d+(?:\.\d+)?) s/); if (f == null && fm && /hold/.test(s)) f = +fm[1];
      if (seqPer && f != null) h = Math.max(0.2, seqPer.v - f);
      if (/slow/.test(s) && !h && f == null) { P.hold = 3; P.fade = 2.5; }
      if (times.length === 1 && /fade\s*$/.test(times[0].before) && h == null) { h = times[0].v * 0.55; f = times[0].v * 0.45; } // "Slow fade 4 s" = a 4 s color period
      if (f != null && h == null) h = Math.min(1.5, f * 0.3); // "Slow 5 s fade navy<->maroon": the 5 s is the fade itself
      if (h) P.hold = h; if (f) P.fade = f;
    }
    if (["chase", "march", "streak", "comet", "bolt", "takeover"].includes(m)) {
      const ms = times.find(x => x.ms); const sec = times.find(x => !x.ms && x.v < 3);
      P.step = ms ? ms.v : sec ? sec.v : m === "comet" ? 1.2 : 0.35;
      if ((has("off slot") || has("gap") || has("fill black")) && !hasBlack) P.gap = 0.35;
      if (/hard-cut|hard cut/.test(s) && P.micro == null) P.micro = 0.03;
    }
    if (["sequence", "jump"].includes(m)) P.hold = (times.find(x => !isFade(x)) || {}).v || 1.5;
    if (["river", "wave", "seqfade", "breathe", "progression", "rainbow", "swing", "ramp"].includes(m)) {
      const x = times.find(y => !y.ms) || null; P.per = x ? x.v : { river: 25, wave: 3, seqfade: 2.5, breathe: 5, rainbow: 20, swing: 3, ramp: 600 }[m];
      if (x && /^\s*per (?:stop|color)/.test(x.after) && ["rainbow", "river", "progression"].includes(m)) P.per *= Math.max(2, colors.length);
    }
    if (m === "breathe" && (gentle || /^(?:static|solid)\b/.test(s))) { P.single = true; P.depth = 0.35; }
    if (m === "ramp" && has("fade to off")) P.toOff = true;
    if (m === "ramp") { const mn = nums(/(\d+)(?:\s*-\s*(\d+))?\s*min/); if (mn) P.per = (has("fade to off") ? mn : Math.min(...(s.match(/(\d+)(?:\s*-\s*\d+)?\s*min/) || [0, mn]).slice(1).map(Number))) * 60; if (/then stars/.test(s)) P.then = { m: "stars", ci: [Math.max(0, colors.length - 2), colors.length - 1] }; }
    if (m === "pulse") { const pr = nums(/(\d+(?:\.\d+)?)\s*\/\s*s/); const x = times.find(y => !y.ms && y.v < 4); P.per = pr ? 1 / pr : x ? x.v : P.double || has("heartbeat") ? 1.0 : 1.2; P.double = has("heartbeat") || has("lub"); }
    if (m === "strobe") { P.rate = nums(/(\d+(?:\.\d+)?)\s*\/\s*s/) || 3; if (has("irregular")) { P.irregular = true; const on = times.find(x => /^\s*on\b/.test(x.after)); P.on = on ? on.v : 0.12; const g = s.match(/gaps? (\d+)\s*-\s*(\d+)\s*ms/); if (g) { P.gapMin = g[1] / 1000; P.gapMax = g[2] / 1000; } else { P.gapMin = 0.25; P.gapMax = 1.6; } } }
    if (m === "random") { const h = times.find(x => !isFade(x)); const f = times.find(isFade); P.hold = h ? h.v : 2; P.fade = has("hard") ? 0 : f ? f.v : 0.6; if (/occasional[^;]*blackout/.test(s)) P.bo = 0.12; }
    if (m === "candle" && has("irregular dimming")) { P.depth = 0.5; P.speed = 0.35; }
    if (m === "accent") {
      P.shape = /comet/.test(s) ? "comet" : /swell|breath/.test(s) ? "swell" : /\bpulses?\b/.test(s) ? "pulse" : "twinkle";
      const r = nums(/(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?\s*\/\s*s/), ev = nums(/(?:every|random) (\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?\s*s\b/);
      P.rate = r || (ev ? 1 / ev : has("rare") ? 0.2 : has("very slow") ? 0.35 : /slow (?:\w+ )?twinkle/.test(s) ? 0.6 : has("rapid") ? 6 : P.shape === "swell" ? 1 / 6 : 1.5);
      P.periodic = (P.shape === "pulse" || P.shape === "swell") && !has("rare") && !has("random");
      if (/dim[- ]white/.test(s)) P.amp = 0.3; // "dim-white droplets": subtle, not full-white sparks
      const sw = times.find(x => /^\s*swells?/.test(x.after)); if (sw) P.sw = sw.v; else if (P.shape === "swell") P.sw = ev ? Math.min(2.5, ev * 0.5) : 3;
    }
    if (m === "twinkle" || m === "stars") P.rate = nums(/(\d+(?:\.\d+)?)\s*\/\s*s/) || 2;
    const ov = [];
    if (!["twinkle", "stars", "accent"].includes(m) && /twinkle|sparkle|spikes|\bpops\b|sparks/.test(s) && !/snowflake/.test(s)) ov.push("twinkle");
    if (/snowflake|snow overlay|\bsnow\b(?! white)/.test(s)) ov.push("snow");
    if (has("lightning") || (/storm overlay/.test(s) && m !== "strobe")) ov.push("lightning");
    if ((has("sprinkle") || /\bshimmer\b/.test(s)) && !["sprinkle", "shimmer"].includes(m) && !/heat-shimmer/.test(s)) ov.push("sprinkle");
    if (has("candle") && m !== "candle") ov.push("flicker");

    if (ov.includes("twinkle") || ov.includes("snow")) P.orate = nums(/(\d+(?:\.\d+)?)\s*\/\s*s/) || (ov.includes("snow") ? 1.2 : 2);
    if (ov.includes("twinkle") && ["chase", "march", "jump", "sequence"].includes(m)) P.sync = m === "chase" || m === "march" ? P.step : P.hold; // steps + sparks together stay <= 3 flashes/s
    P.ov = ov;
    return P;
  }
  // theme -> recipe: parsed translation + explicit designer overrides (rx) where prose can't carry the score
  const recipe0 = t => (t.r0 ? JSON.parse(JSON.stringify(Object.assign({ ov: [], level: 1 }, t.r0))) : Object.assign(parse(t.tr, t.x), t.rx || {})); // v3: themes carry an explicit recipe (r0)
  // R5 tempo tiers (2026-12-11, tests/RESEARCH-sequencing-tempo-2026-12-10.md): t.tier calm|ambient|lively|party|ref, t.bf = beat in frames (lively)
  const recipe = t => { const R = recipe0(t); if (t.tier && t.tier !== "ref" && !R.tp) R.tp = t.bf ? { tier: t.tier, bf: t.bf } : { tier: t.tier }; return R; };
  const TEMPO_F = 0.05, tfr = x => Math.round(x / TEMPO_F) * TEMPO_F, TEMPO_KS = [0.5, 1, 1.5, 2, 3, 4, 6, 8, 12, 16];
  const tierBeat = tp => (tp.tier === "party" ? 0.5 : tp.tier === "lively" ? (tp.bf || 16) * TEMPO_F : 0);
  // a change period c (s) -> the tier's grid: lively/party = whole beats (or half), ambient = 3-5 s on 0.25 s, calm = 2.5 s multiples >= 5 s
  const tempoSnap = (c, tp, min = 0) => { if (!(c > 0)) return c; const bt = tierBeat(tp);
    if (bt) { let best = 0; for (const k of TEMPO_KS) { if (k * bt < Math.max(min, 0.1) - 1e-9) continue; if (!best || Math.abs(Math.log(c / (k * bt))) < Math.abs(Math.log(c / (best * bt)))) best = k; } return tfr((best || TEMPO_KS[TEMPO_KS.length - 1]) * bt); }
    if (tp.tier === "ambient") return Math.min(5, Math.max(3, Math.round(c / 0.25) * 0.25));
    return Math.max(5, Math.round(c / 2.5) * 2.5); };
  // timeline: step START times snap to a sub-beat grid (no drift), every step >= 2 frames, the loop = whole beats
  const tempoSeq = (seq, tp) => { const bt = tierBeat(tp), u = bt ? bt / 4 : tp.tier === "ambient" ? 0.25 : 0.5, unit = bt || (tp.tier === "ambient" ? 1 : 2.5);
    const st = []; let acc = 0; for (const g of seq) { st.push(acc); acc += g[1]; }
    const ns = st.map(x => tfr(Math.round(x / u) * u)); for (let i = 1; i < ns.length; i++) ns[i] = Math.max(ns[i], tfr(ns[i - 1] + 2 * TEMPO_F));
    let tot = tfr(Math.max(unit, Math.round(acc / unit) * unit)); while (tot < ns[ns.length - 1] + 2 * TEMPO_F - 1e-9) tot = tfr(tot + unit);
    return seq.map((g, i) => { const o = g.slice(), d = tfr((i + 1 < ns.length ? ns[i + 1] : tot) - ns[i]); o[1] = d; if (o[2] != null) o[2] = Math.min(tfr(o[2]), d); return o; }); };
  function tempo(R) { const tp = R.tp; if (!tp || !tp.tier || tp.tier === "ref" || R.m === "static") return; const m = R.m, n = Math.max(1, R.cols.length);
    if (m === "fade" || m === "paint") { const h = R.hold ?? 2, f = R.fade ?? 1.5, c = h + f, c2 = tempoSnap(c, tp); R.fade = Math.max(TEMPO_F, Math.min(tfr(f * c2 / c), c2 - TEMPO_F)); R.hold = tfr(c2 - R.fade); }
    else if (m === "jump" || m === "sequence") R.hold = tempoSnap(R.hold ?? 1.5, tp);
    else if (m === "breathe") R.per = tp.tier === "calm" ? 10 : tempoSnap(R.per ?? 5, tp);
    else if (["seqfade", "wave", "swing", "pulse"].includes(m)) R.per = tempoSnap(R.per ?? { seqfade: 2.5, wave: 3, swing: 3, pulse: 1 }[m], tp);
    else if (["river", "progression", "rainbow"].includes(m)) R.per = tfr(tempoSnap((R.per ?? 20) / n, tp) * n);
    else if (m === "passby") R.step = tempoSnap(R.step ?? 0.9, tp, 0.6);
    else if (["chase", "comet", "huechase"].includes(m)) R.step = tempoSnap(R.step ?? 0.35, tp);
    else if (m === "marquee") R.stepHz = 1 / tempoSnap(1 / (R.stepHz ?? 4.8), tp); // chase lamp steps on the beat
    else if (m === "march") R.step = tempoSnap(Math.max(1.5, (R.step || 0.3) * 4), tp, 1.5) / 4; // the footstep cycle (>= 1.5 s) = whole beats
    else if (m === "strobe") R.rate = 1 / tempoSnap(1 / (R.rate || 3), tp, 1 / 3);
    else if (m === "timeline" && Array.isArray(R.seq)) R.seq = tempoSeq(R.seq, tp);
    if (tierBeat(tp)) R.exact = true; // lively/party: a steady pulse (no organic drift); calm/ambient keep the gentle drift around the snapped period
  }

  // ---------- player ----------
  // LEDs look best at full intensity: lift bright designer colors to full drive, keep intentionally dim
  // colors (dark bases, "movie night") dim. v3: continuous lift (no 3x jump at 0x99).
  const ledColor = h => {
    if (h.toUpperCase() === "#000000") return BLACK;
    const n = parseInt(h.replace("#", ""), 16), mx = Math.max(n >> 16, (n >> 8) & 255, n & 255) / 255, c = hexLin(h), m = Math.max(...c);
    if (m <= 0) return c;
    const lo = 0.5, hi = 0.6, p = mx <= lo ? mx : mx >= hi ? 1 : lo + (mx - lo) * (1 - lo) / (hi - lo); // target perceived peak
    return c.map(v => (v / m) * s2l(p));
  };
  const readable = (c, p) => { const m = Math.max(...c); if (m <= 0) return c; const tgt = Math.pow(p, 2.2); return m >= tgt ? c : c.map(v => v * tgt / m); };
  const trueColor = h => readable(hexLin(h), 0.55); // brand shade as-is (no lift to full drive), e.g. UT burnt orange
  // ---------- named colors (round 3, judge pattern 2) ----------
  // On an LED a DEEP color is the right hue at LOWER brightness, never the nearest bright saturated color. Each entry:
  // hex = what the strip is sent (sRGB), mode deep = sent as-is (floor 30% so the near-black guard never trips),
  // true = sent as-is with the 55% readability floor (brand shades), led = normal LED lift. re = words that name it.
  const NAMED = {
    // Round 4 (judge round-3 pattern 4): round 3 sent these at 25-50% and the judge read navy/maroon/dim green as near-black;
    // round 2 sent them at full drive and they read as royal blue / red. Each is now the BRIGHTEST version that still reads
    // as that color on an emissive strip (perceived peak ~0.62-0.7, hue kept, a little less saturation for navy).
    navy: { hex: "#0A2A9E", mode: "deep", re: /\bnavy\b|midnight blue/ }, maroon: { hex: "#A0102A", mode: "deep", re: /maroon|burgundy|oxblood/ },
    claret: { hex: "#B8103A", mode: "deep", re: /claret|\bwine\b/ }, tardis: { hex: "#0A4AA8", mode: "deep", re: /tardis|police-box blue|pantone 2955/ },
    "forest green": { hex: "#10903A", mode: "deep", re: /forest green|hunter green|bottle green/ }, brown: { hex: "#9A5220", mode: "deep", re: /\bbrown\b|chocolate|bronze/ },
    "burnt orange": { hex: "#BF5700", mode: "true", re: /burnt orange/ }, emerald: { hex: "#008A50", mode: "true", re: /emerald/ },
    red: { hex: "#FF0000", mode: "led", re: /\bred\b|scarlet|crimson|cardinal|ruby|cherry/ }, orange: { hex: "#FF6A00", mode: "led", re: /(?<!burnt )\borange\b|pumpkin|marigold|tangerine|amber/ },
    yellow: { hex: "#FFD200", mode: "led", re: /yellow|lemon/ }, gold: { hex: "#FFB000", mode: "led", re: /\bgold(?:en)?\b/ },
    green: { hex: "#00C040", mode: "led", re: /\bgreen\b|verde|lime|chartreuse|\bmint\b|jade|shamrock|\bsage\b/ }, teal: { hex: "#00C8B4", mode: "led", re: /\bteal\b|turquoise|\baqua\b|\bcyan\b|tiffany/ },
    blue: { hex: "#0040FF", mode: "led", re: /(?<!navy |midnight |tardis )\bblue\b|azure|cobalt|sapphire/ }, purple: { hex: "#8000FF", mode: "led", re: /purple|violet|lavender|indigo|\bplum\b|amethyst/ },
    pink: { hex: "#FF4FA3", mode: "led", re: /\bpink\b|\brose\b|magenta|fuchsia|blush|hot pink/ }, white: { hex: "#FFFFFF", mode: "led", re: /(?<!warm |soft |cool )\bwhite\b|silver|ivory|pearl/ },
    "warm white": { hex: "#FFB46B", mode: "led", re: /warm white|soft white|candlelight/ }, "cool white": { hex: "#DCE6FF", mode: "led", re: /cool white/ },
    black: { hex: "#000000", mode: "led", re: /\bblack\b(?!-light)/ },
  };
  const NAMED_HEX = {}; for (const [k, v] of Object.entries(NAMED)) if (v.mode !== "led") NAMED_HEX[v.hex] = v.mode;
  const deepColor = h => readable(hexLin(h), 0.5); // round 4: floor 0.3 -> 0.5 (a deep color is dim, never near-black)
  const namedMode = (h, i, R) => (R && Array.isArray(R.dp) && R.dp.includes(i)) ? "deep" : NAMED_HEX[h.toUpperCase()];
  const FLOOR_M = new Set(["static", "fade", "river", "wave", "seqfade", "progression", "swing", "paint", "passby", "chase", "sequence", "jump", "march", "random", "shimmer", "sprinkle", "huechase", "call", "gameday", "pulse", "breathe"]);
  const whitest = cols => { let best = null, bs = -1; for (const c of cols) { const sc = lum(c) - 2 * chroma(c); if (lum(c) > 0.3 && sc > bs) { bs = sc; best = c; } } return best || hexLin("#FFE2B8"); };
  function build(recipe, hexes) {
    const R = Object.assign({ level: 1 }, recipe);
    const fullHex = hexes; if (R.ci) hexes = R.ci.map(i => hexes[i]).filter(Boolean);
    R.hexes = hexes;
    if (R.boltHex) R.boltColor = ledColor(R.boltHex);
    if (R.m === "rainbow") R.arc = true; // a rainbow IS the wheel walk
    const keep = new Set(); // deep / true named colors: exempt from the LED lift and the 55% floor (round 3)
    let lin = hexes.map((h, i) => { if (R.dc && R.dc[i] != null) { /* round 6 family 4: brown / maroon / gray named by the theme = the same hue, dim (an LED cannot emit brown: brown is orange darker than what is around it) */ const c0 = hexLin(h), m = Math.max(...c0); const c = m > 0 ? c0.map(v => v / m * Math.pow(Math.min(R.dc[i], Math.pow(m, 1 / 2.2)), 2.2)) : c0; keep.add(c); return c; }
      const nm = namedMode(h, i, R); if (nm === "deep") { const c = deepColor(h); keep.add(c); return c; } if (nm === "true") { const c = trueColor(h); keep.add(c); return c; }
      return (R.tc === true || (Array.isArray(R.tc) && R.tc.includes(i))) ? trueColor(h) : ledColor(h); });
    if (R.desat) lin = lin.map(c => (c === BLACK ? c : mix(c, WHITE, R.desat)));
    R.all = lin.slice();
    if (R.bi) lin = [lin[R.bi], ...lin.filter((_, i) => i !== R.bi)]; // base index for accent/twinkle themes
    R.accent = R.acc != null ? (R.all[R.acc] || (fullHex[R.acc] ? ledColor(fullHex[R.acc]) : WHITE)) : whitest(lin.slice(1).length ? lin.slice(1) : lin);
    if (R.m === "static" && R.ov && R.ov.length) lin = [lin[0]];
    if (R.single) lin = [lin[0]];
    // black slots: keep as dark beats for chase-type motions, drop for blends
    if (!["chase", "passby", "march", "sequence", "jump", "spooky", "ramp", "timeline", "wigwag", "strobe", "gameday"].includes(R.m)) { const nb = lin.filter(c => c !== BLACK); if (nb.length) lin = nb; }
    if (R.m === "breathe" && !R.single && lin.length > 1) { // a dim palette color is the breath's trough, not a color to breathe through
      const pk = lin.map(c => Math.max(...c)), top = Math.max(...pk), dim = lin.filter((c, i) => pk[i] < 0.12 * top), bright = lin.filter((c, i) => pk[i] >= 0.12 * top);
      if (dim.length && bright.length) { R.trough = dim[0]; lin = bright; }
    }
    R.cols = lin.length ? lin : [WHITE];
    tempo(R); // R5 beat grid (needs the final color count)
    // Round 2 method fix (judge pattern 4): navy, maroon, forest green and brown are DIM on an LED, and a dim
    // whole-room color reads as "off". In blend/step motions every palette color keeps >= 55% perceived level
    // (hue preserved). Themes that are dark on purpose (Movie night, storm skies) set dim:1.
    if (FLOOR_M.has(R.m) && !R.dim) R.cols = R.cols.map(c => (c === BLACK || keep.has(c) ? c : readable(c, R.minP ?? 0.55)));
    if (R.toOff) R.cols = [...R.cols, BLACK];
    const st = { o: {} };
    // LIFE layer (round 3, judge pattern 4): a real light never freezes. When the output has held (within 0.03 OKLab)
    // for more than 0.5 s, a slow drift fades in (dims up to ~21% on a 2.6 s + 1.3 s swing, more on dark colors, a hint of the next palette hue, and for
    // life:"flicker" a 3% micro-flicker); it fades out again as soon as the look moves. Functional whites (fx) and the
    // strobe / one-shot ramps are exempt, so Police and the sleep/sunrise fades are byte-for-byte what they were.
    const lifeOn = !R.fx && R.life !== false && !["strobe", "ramp"].includes(R.m); const L0 = { w: 0 }, nb = R.cols.length > 1 ? R.cols : null;
    const seed = (R.cols.reduce((a, c) => a + c[0] * 3.1 + c[1] * 5.7 + c[2] * 7.3, 0) * 9.7) % 6; // deterministic per palette (same look every play)
    return (t) => {
      let c = (M[R.m] || M.fade)(t, st, R);
      for (const o of R.ov || []) if (O[o]) c = O[o](c, t, (st.o[o] ||= {}), R);
      if (R.mod) { const x = t % R.mod.per; if (x < R.mod.dur) c = scale(c, 1 - R.mod.depth * Math.sin(Math.PI * x / R.mod.dur) ** 2); } // slow whole-look dips (e.g. TARDIS phasing)
      if (lifeOn) {
        if (L0.tp == null || t < L0.tp) { L0.ref = toLab(c); L0.t0 = t; L0.w = 0; } const dt = Math.min(0.25, t - (L0.tp ?? t)); L0.tp = t;
        const Lc = toLab(c); if (Math.hypot(Lc[0] - L0.ref[0], Lc[1] - L0.ref[1], Lc[2] - L0.ref[2]) > 0.025) { L0.ref = Lc; L0.t0 = t; }
        L0.w += ((t - L0.t0 > 0.5 ? 1 : 0) - L0.w) * Math.min(1, dt / 0.3);
        if (L0.w > 0.002 && Math.max(...c) > 0) { const pv = Math.pow(Math.max(...c), 1 / 2.2), w = L0.w * (pv < 0.7 ? 1 + (0.7 - pv) * 1.2 : 1); // dark holds need a bigger relative drift to show (round 4: boost 2.5 -> 1.2 so deep brand colors are not dimmed toward black)
          if (nb && R.lifeHue !== false) { const j = nb[Math.floor(t / 7.4 + seed) % nb.length]; if (j !== BLACK && Math.max(...j) > 0) c = mix(c, j.map(v => v * Math.max(...c) / Math.max(...j)), w * 0.07 * (0.5 + 0.5 * Math.sin(2 * Math.PI * t / 7.4 + seed))); }
          c = scale(c, 1 - w * (0.1 + 0.07 * Math.sin(2 * Math.PI * t / 2.6 + seed) + 0.04 * Math.sin(2 * Math.PI * t / 1.3 + 2 * seed) + (R.life === "flicker" ? 0.03 * noise(t * 7 + seed) : 0)));
        }
      }
      return c;
    };
  }
  const GRID = { q: 0 }; // set by the app while it renders frame banks (seconds of engine time per frame); 0 = real-time
  const toSRGBHex = c => "#" + c.map(v => Math.round(255 * l2s(Math.min(1, v))).toString(16).padStart(2, "0")).join("");
  // ---------- strip color profile ("Match my strip", round 2) ----------
  // Why: the phone screen is an sRGB display; the strip is three raw LED dies whose wiring order, relative
  // strength (green is far brighter per PWM step on cheap 5050 strips: FastLED "TypicalLEDStrip" 0xFFB0F0) and
  // low-end response vary per batch. A profile = channel order + per-channel gain + per-channel gamma tweak.
  //   PWM_slot[i] = round(255 * clamp(gain[c] * lin[c] ^ gamma[c])) with c = order[i]   (lin = linear light 0..1)
  // Default = FastLED TypicalLEDStrip (100/70/94), order RGB, gamma 1 -> byte-identical to v2/v3 output.
  const DEFAULT_PROFILE = { v: 1, order: "RGB", gain: [1, 0.7, 0.94], gamma: [1, 1, 1], src: "default" };
  const CH = { R: 0, G: 1, B: 2 };
  const validOrder = o => typeof o === "string" && o.length === 3 && [...o].sort().join("") === "BGR";
  // Match my strip, round 3 (Cam 2026-12-10: "neither of them really look like the color on my phone screen"): one gain +
  // one gamma per channel can't hold white, orange, violet AND a dim brown at once (changing gamma to fix the brown moved
  // the matched orange and white: MEASURED orange green 29 -> 23). So each channel also gets a tone curve through the
  // points he matched by eye: pts[c] = [[x, m], ...], x = that channel's linear level in a matched color (0 < x < 1),
  // m = multiplier on gain*x there; between points m is interpolated in log-log, it is 1 at full (x = 1, so white stays),
  // and constant below the lowest point. Each match pins its own levels only. No pts = byte-identical to before.
  const MAXSLOPE = 1.0; // the curve must never fall: brighter input never gives a darker LED (was 0.8: an extra cap of mine that
  // stopped "More pink" at red 203 of 255 on Cam's violet, MEASURED 2026-12-10 16:46)
  // Hue fixes (round 4, Cam: "it maxes out on how much pink I can add and it's not the right color still"): per-channel curves
  // can never LOWER blue in violet without lowering it in white (both are full blue), so a matched hue also gets a local
  // correction loc = [{at: its chromaticity (max channel = 1), m: per-channel multiplier}], applied with a weight that falls
  // off with chromaticity distance (gaussian, sigma 0.2): white, orange, red etc. are far from violet and get ~0 of it.
  const SIG2 = 0.08;
  const locMult = (p, lin) => { if (!p.loc) return null; const mx = Math.max(lin[0], lin[1], lin[2]); if (!(mx > 0)) return null;
    const n = lin.map(v => Math.max(0, v) / mx), lg = [0, 0, 0];
    for (const L of p.loc) { const dd = (n[0] - L.at[0]) ** 2 + (n[1] - L.at[1]) ** 2 + (n[2] - L.at[2]) ** 2;
      // a fix matched on a DIM color (lv < 1, e.g. the brown) holds at its level and below, and fades out above it
      // (sigma 0.3 in log level), so the bright orange of the same hue keeps its own match. MEASURED need: the brown shares orange's hue.
      const lr = L.lv && mx > L.lv ? Math.log(mx / L.lv) : 0, w = Math.exp(-dd / SIG2 - lr * lr / 0.18); if (w < 1e-4) continue;
      for (let c = 0; c < 3; c++) lg[c] += w * Math.log(L.m[c]); }
    return lg.map(Math.exp); };
  const normPts = pts => [0, 1, 2].map(c => {
    let a = (Array.isArray(pts) && Array.isArray(pts[c]) ? pts[c] : []).map(k => [+k[0], +k[1]]).filter(k => isFinite(k[0]) && isFinite(k[1]) && k[0] > 1e-4 && k[0] < 0.999 && k[1] > 0);
    a.sort((x, y) => x[0] - y[0]); a = a.map(k => [k[0], Math.min(10, Math.max(0.1, k[1]))]);
    for (let i = a.length - 1; i >= 0; i--) { const nx = i === a.length - 1 ? [1, 1] : a[i + 1], lim = Math.exp(Math.log(nx[1]) + MAXSLOPE * (Math.log(nx[0]) - Math.log(a[i][0]))); if (a[i][1] > lim) a[i][1] = lim; }
    return a; });
  const curveM = (k, x) => { if (!k || !k.length || !(x > 0)) return 1; if (x <= k[0][0]) return k[0][1]; if (x >= 1) return 1;
    for (let i = 0; i < k.length; i++) { const a = k[i], b = i + 1 < k.length ? k[i + 1] : [1, 1];
      if (x <= b[0]) { const t = (Math.log(x) - Math.log(a[0])) / (Math.log(b[0]) - Math.log(a[0])); return Math.exp(Math.log(a[1]) * (1 - t) + Math.log(b[1]) * t); } } return 1; };
  const normProfile = p => {
    const d = DEFAULT_PROFILE, q = Object.assign({}, d, p || {});
    if (!validOrder(q.order)) q.order = d.order;
    q.gain = [0, 1, 2].map(i => { const v = +(q.gain || [])[i]; return isFinite(v) && v > 0 ? Math.min(1, Math.max(0.1, v)) : d.gain[i]; });
    q.gamma = [0, 1, 2].map(i => { const v = +(q.gamma || [])[i]; return isFinite(v) && v > 0 ? Math.min(1.6, Math.max(0.4, v)) : 1; });
    if (q.wb !== 2) delete q.wb;
    if (q.pts) { q.pts = normPts(q.pts); if (!q.pts.some(a => a.length)) delete q.pts; }
    if (q.loc) { q.loc = (Array.isArray(q.loc) ? q.loc : []).filter(L => L && Array.isArray(L.at) && Array.isArray(L.m) && L.at.length === 3 && L.m.length === 3)
      .map(L => { const o = { at: L.at.map(v => Math.min(1, Math.max(0, +v || 0))), m: L.m.map(v => { v = +v; return isFinite(v) ? Math.min(50, Math.max(1e-4, v)) : 1; }) }; if (+L.lv > 0 && +L.lv < 1) o.lv = +L.lv; return o; }); if (!q.loc.length) delete q.loc; }
    return q;
  };
  const chanOut = (p, c, x) => { x = Math.max(0, x); const g = p.gamma[c] === 1 ? x : Math.pow(x, p.gamma[c]); return g * (p.pts ? curveM(p.pts[c], x) : 1) * p.gain[c]; };
  // White balance by whiteness (wb: 2). Cam 2026-12-10 "all of the sequencing is now off ... the police strobe used to work": his
  // white 241,118,60 as plain gains made every pure blue 60/255 (MEASURED: Police blue flash 240 -> 60) and pure green 118.
  // A strip's white balance only matters where channels mix into white: weight w = sqrt(min/max) of the color (1 = white,
  // 0 = a pure primary), effective gain = 1 - w*(1 - gain). Pure red/green/blue keep full strength; white gets the full balance.
  const wbP = (p, lin) => { if (p.wb !== 2) return p; const mx = Math.max(lin[0], lin[1], lin[2]); if (!(mx > 0)) return p;
    const w = Math.sqrt(Math.max(0, Math.min(lin[0], lin[1], lin[2])) / mx); if (w >= 0.9999) return p;
    return Object.assign({}, p, { gain: p.gain.map(g => 1 - w * (1 - g)) }); };
  const toPWM = (lin, prof) => { // logical linear RGB -> the 3 bytes in the strip's slot order
    const p = wbP(prof || DEFAULT_PROFILE, lin), lm = locMult(p, lin), v = [0, 1, 2].map(c => Math.max(0, Math.min(255, Math.round(chanOut(p, c, lin[c]) * (lm ? lm[c] : 1) * 255))));
    return [0, 1, 2].map(i => v[CH[p.order[i]]]);
  };
  const rawPWM = (lin, prof) => { const p = wbP(prof || DEFAULT_PROFILE, lin), lm = locMult(p, lin); return [0, 1, 2].map(c => chanOut(p, c, lin[c]) * (lm ? lm[c] : 1) * 255); }; // logical R,G,B before rounding/clamp
  const fromPWM = (bytes, prof) => { // inverse: what linear light the profile says the strip emits for these bytes
    const p = prof || DEFAULT_PROFILE;
    if (p.wb === 2) { const q = Object.assign({}, p); delete q.wb; let est = fromPWM(bytes, q); // undo the whiteness-weighted gains: fixed point
      for (let k = 0; k < 4; k++) est = fromPWM(bytes, Object.assign({}, q, { gain: wbP(p, est).gain })); return est; } if (p.loc) { const q = Object.assign({}, p); delete q.loc; let est = fromPWM(bytes, q); // undo the hue fix: 2 fixed-point passes
      for (let k = 0; k < 2; k++) { const lm = locMult(p, est), ord = [0, 0, 0]; [0, 1, 2].forEach(i => { ord[i] = Math.min(255, bytes[i] / (lm ? lm[CH[p.order[i]]] : 1)); }); est = fromPWM(ord, q); } return est; }
    const v = [0, 0, 0]; [0, 1, 2].forEach(i => { v[CH[p.order[i]]] = bytes[i]; });
    return v.map((b, c) => { const y = b / 255; if (y <= 0) return 0; if (y >= chanOut(p, c, 1)) return 1;
      if (!p.pts) { const x = Math.min(1, y / p.gain[c]); return p.gamma[c] === 1 ? x : Math.pow(x, 1 / p.gamma[c]); }
      let lo = 0, hi = 1; for (let i = 0; i < 28; i++) { const m = (lo + hi) / 2; if (chanOut(p, c, m) < y) lo = m; else hi = m; } return (lo + hi) / 2; });
  };
  const stripHex = h => toSRGBHex(ledColor(h)); // palette swatch = the color the engine actually sends (LED lift applied)
  // the palette exactly as the engine will send it for this recipe (true-color slots, readable floor), as sRGB hex for the screen
  const themeHexes = (r, x) => x.map((h, i) => { if (h.toUpperCase() === "#000000") return "#000000"; if (r && r.dc && r.dc[i] != null) { const c0 = hexLin(h), m = Math.max(...c0); return toSRGBHex(m > 0 ? c0.map(v => v / m * Math.pow(Math.min(r.dc[i], Math.pow(m, 1 / 2.2)), 2.2)) : c0); } const nm = namedMode(h, i, r); if (nm === "deep") return toSRGBHex(deepColor(h)); if (nm === "true") return toSRGBHex(trueColor(h));
    let c = (r && (r.tc === true || (Array.isArray(r.tc) && r.tc.includes(i)))) ? trueColor(h) : ledColor(h);
    if (r && FLOOR_M.has(r.m) && !r.dim) c = readable(c, r.minP ?? 0.55); return toSRGBHex(c); });
  return { GRID, tempo, tempoSnap, tempoSeq, tierBeat, recipe0, curveM, rawPWM, xfade, mixArc, hueGap, NEIGHBOR, XF_DIP, NAMED, TEX: Object.keys(TEX), DEFAULT_PROFILE, normProfile, toPWM, fromPWM, stripHex, themeHexes, build, parse, recipe, ledColor, mix, mixOK, hexLin, breathCurve, toSRGBHex, scale, lum, chroma, toLab, motions: Object.keys(M), overlays: Object.keys(O) };
})();
if (typeof module !== "undefined") module.exports = LL;
