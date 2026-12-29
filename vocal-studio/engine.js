// Vocal engine: noise removal, pitch correction, studio tone, space. Runs in a Web Worker.
'use strict';
const dB = v => Math.pow(10, v / 20);
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

// ---------- FFT (complex, in place, power of two) ----------
const plans = {};
function plan(n) {
  if (plans[n]) return plans[n];
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2), rev = new Uint32Array(n);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
  let bits = Math.log2(n) | 0;
  for (let i = 0; i < n; i++) { let r = 0, k = i; for (let b = 0; b < bits; b++) { r = r * 2 + (k & 1); k >>= 1; } rev[i] = r; }
  return plans[n] = { cos, sin, rev };
}
function fft(re, im, inverse) {
  const n = re.length, p = plan(n), sg = inverse ? 1 : -1;
  for (let i = 0; i < n; i++) { const j = p.rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let s = 2; s <= n; s *= 2) {
    const h = s / 2, st = n / s;
    for (let i = 0; i < n; i += s) for (let j = 0, k = 0; j < h; j++, k += st) {
      const c = p.cos[k], d = sg * p.sin[k], a = i + j, b = a + h;
      const x = re[b] * c - im[b] * d, y = re[b] * d + im[b] * c;
      re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

// ---------- Filters ----------
function coef(type, f, sr, q = 0.707, g = 0) {
  const w = 2 * Math.PI * Math.min(f, sr * 0.45) / sr, c = Math.cos(w), s = Math.sin(w), al = s / (2 * q), A = Math.pow(10, g / 40), r = 2 * Math.sqrt(A) * al;
  let b0, b1, b2, a0, a1, a2;
  if (type === 'hp') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
  else if (type === 'lp') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
  else if (type === 'bp') { b0 = al; b1 = 0; b2 = -al; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
  else if (type === 'pk') { b0 = 1 + al * A; b1 = -2 * c; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * c; a2 = 1 - al / A; }
  else if (type === 'ls') { b0 = A * ((A + 1) - (A - 1) * c + r); b1 = 2 * A * ((A - 1) - (A + 1) * c); b2 = A * ((A + 1) - (A - 1) * c - r); a0 = (A + 1) + (A - 1) * c + r; a1 = -2 * ((A - 1) + (A + 1) * c); a2 = (A + 1) + (A - 1) * c - r; }
  else { b0 = A * ((A + 1) + (A - 1) * c + r); b1 = -2 * A * ((A - 1) + (A + 1) * c); b2 = A * ((A + 1) + (A - 1) * c - r); a0 = (A + 1) - (A - 1) * c + r; a1 = 2 * ((A - 1) - (A + 1) * c); a2 = (A + 1) - (A - 1) * c - r; }
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}
function filt(x, k, out = new Float32Array(x.length)) {
  const [b0, b1, b2, a1, a2] = k; let z1 = 0, z2 = 0;
  for (let i = 0; i < x.length; i++) { const v = x[i], y = b0 * v + z1; z1 = b1 * v - a1 * y + z2; z2 = b2 * v - a2 * y; out[i] = y; }
  return out;
}

// ---------- Noise removal ----------
function denoise(x, sr, amt) {
  x = filt(filt(x, coef('hp', 75, sr)), coef('hp', 75, sr));
  if (amt <= 0) return x;
  const N = 2048, H = 512, B = N / 2 + 1, L = x.length, F = Math.ceil((L + N) / H);
  const win = new Float32Array(N); for (let i = 0; i < N; i++) win[i] = Math.sin(Math.PI * (i + 0.5) / N);
  const en = new Float32Array(F);
  for (let f = 0; f < F; f++) { let s = 0; const o = f * H - N / 2; for (let i = 0; i < N; i += 2) { const v = x[o + i] || 0; s += v * v; } en[f] = s / (N / 2); }
  const live = [...en].filter(v => v > 1e-11).sort((a, b) => a - b);
  if (live.length < 12) return x;
  const lo = live[Math.floor(live.length * 0.10)], hi = live[Math.floor(live.length * 0.92)];
  // noise print = average spectrum of the quietest frames
  const re = new Float64Array(N), im = new Float64Array(N), noise = new Float64Array(B);
  const load = f => { const o = f * H - N / 2; for (let i = 0; i < N; i++) { re[i] = (x[o + i] || 0) * win[i]; im[i] = 0; } fft(re, im); };
  const quiet = []; for (let f = 0; f < F; f++) if (en[f] > 1e-11 && en[f] <= lo) quiet.push(f);
  const step = Math.max(1, Math.floor(quiet.length / 300)); let used = 0;
  for (let q = 0; q < quiet.length; q += step) { load(quiet[q]); for (let b = 0; b < B; b++) noise[b] += re[b] * re[b] + im[b] * im[b]; used++; }
  // if there is no real pause in the take, trust the print less so the voice is not eaten
  const gap = 10 * Math.log10(hi / lo), trust = clamp((gap - 6) / 14, 0.08, 1), over = (1.15 + amt * 1.1) * trust / used;
  for (let b = 0; b < B; b++) noise[b] = noise[b] * over + 1e-12;
  const floor = dB(-(6 + 20 * amt)), rest = dB(-(4 + 22 * amt) * trust);
  // phrase gate: opens early, closes slowly
  const open = new Float32Array(F), th = Math.min(lo * 5, hi * 0.02);
  for (let f = 0; f < F; f++) { let o = 0; for (let k = -2; k <= 5; k++) if (en[f + k] > th) o = 1; open[f] = o; }
  let env = 0;
  for (let f = 0; f < F; f++) { env += (open[f] - env) * (open[f] > env ? 0.6 : 0.06); open[f] = env; }
  const out = new Float32Array(L), G = new Float64Array(B), S = new Float64Array(B), prev = new Float64Array(B);
  for (let f = 0; f < F; f++) {
    load(f);
    for (let b = 0; b < B; b++) {
      const post = (re[b] * re[b] + im[b] * im[b]) / noise[b];
      const xi = 0.96 * prev[b] + 0.04 * Math.max(post - 1, 0), pr = Math.max(xi, 0.15 * Math.max(post - 1, 0));
      G[b] = pr / (1 + pr); prev[b] = G[b] * G[b] * post;
    }
    const g0 = rest + (1 - rest) * open[f];
    for (let b = 0; b < B; b++) S[b] = Math.max(floor, (G[b ? b - 1 : 0] + 2 * G[b] + G[b < B - 1 ? b + 1 : b]) / 4) * g0;
    for (let b = 0; b < B; b++) { re[b] *= S[b]; im[b] *= S[b]; if (b && b < N / 2) { re[N - b] = re[b]; im[N - b] = -im[b]; } }
    fft(re, im, true);
    const o = f * H - N / 2; for (let i = 0; i < N; i++) { const p = o + i; if (p >= 0 && p < L) out[p] += re[i] * win[i] * 0.5; }
  }
  return out;
}

// ---------- Silence between lines: anything well below the singer is muted ----------
function hush(x, sr, amt) {
  const h = Math.round(sr * 0.01), F = Math.ceil(x.length / h), e = new Float32Array(F);
  for (let f = 0; f < F; f++) { let s = 0; for (let i = f * h; i < Math.min(x.length, f * h + h); i++) s += x[i] * x[i]; e[f] = Math.sqrt(s / h); }
  const top = [...e].sort((a, b) => b - a)[Math.floor(F * 0.06)] || 0, shut = Math.max(top * dB(-62 + amt * 34), 1e-5), openAt = shut * 1.8;
  const on = new Uint8Array(F); let st = 0, low = 0;
  for (let f = 0; f < F; f++) { if (e[f] > openAt) { if (!st) for (let k = 1; k <= 7; k++) if (f >= k && e[f - k] > shut * 0.25) on[f - k] = 1; else break; st = 1; low = 0; } else if (e[f] < shut && ++low > 9) st = 0; on[f] = Math.max(on[f], st); }
  for (let f = 0; f < F;) { if (!on[f]) { f++; continue; } let z = f; while (z < F && on[z]) z++; if (z - f < 14) on.fill(0, f, z); f = z; } // clicks and bumps
  const out = new Float32Array(x.length); let g = 0; const up = 1 - Math.exp(-1 / (sr * 0.003)), dn = 1 - Math.exp(-1 / (sr * 0.03));
  for (let i = 0; i < x.length; i++) { const t = on[Math.min(F - 1, ((i + h / 2) / h) | 0)]; g += (t - g) * (t ? up : dn); out[i] = g < 1e-4 ? 0 : x[i] * g; }
  return out;
}

// ---------- Pitch tracking (one value every 10 ms, 0 = unvoiced) ----------
function pitch(x, sr) {
  const d = Math.max(1, Math.round(sr / 12000)), r = sr / d, lp = filt(filt(x, coef('lp', 1100, sr)), coef('lp', 1100, sr));
  const n = Math.floor(x.length / d), y = new Float32Array(n); for (let i = 0; i < n; i++) y[i] = lp[i * d];
  const hop = r / 100, W = Math.round(r * 0.036), t0 = Math.floor(r / 850), t1 = Math.ceil(r / 68), F = Math.floor(n / hop);
  const f0 = new Float32Array(F), lev = new Float32Array(F), c = new Float32Array(t1 + 2);
  for (let f = 0; f < F; f++) { let e = 0; const o = Math.round(f * hop) - (W >> 1); for (let i = 0; i < W; i++) { const v = y[o + i] || 0; e += v * v; } lev[f] = e / W; }
  const loud = [...lev].sort((a, b) => a - b)[Math.floor(F * 0.95)] || 0, gate = Math.max(loud * 1e-4, 1e-9);
  for (let f = 0; f < F; f++) {
    if (lev[f] < gate) continue;
    const o = Math.round(f * hop) - ((W + t1) >> 1); if (o < 0 || o + W + t1 + 2 >= n) continue;
    let e0 = 0, e1 = 0, best = 0; for (let i = 0; i < W; i++) { e0 += y[o + i] ** 2; e1 += y[o + i + t0 - 1] ** 2; }
    for (let t = t0 - 1; t <= t1 + 1; t++) {
      let s = 0; for (let i = 0; i < W; i++) s += y[o + i] * y[o + i + t];
      c[t] = 2 * s / (e0 + e1 + 1e-12); if (t >= t0 && t <= t1 && c[t] > best) best = c[t];
      e1 += y[o + W + t] ** 2 - y[o + t] ** 2;
    }
    if (best < 0.62) continue;
    for (let t = t0; t <= t1; t++) if (c[t] >= best * 0.9 && c[t] >= c[t - 1] && c[t] >= c[t + 1]) {
      const q = c[t - 1] - 2 * c[t] + c[t + 1], s = q ? 0.5 * (c[t - 1] - c[t + 1]) / q : 0; f0[f] = r / (t + s); break;
    }
  }
  // repair octave slips, smooth, drop blips
  const g = f0.slice();
  for (let f = 0; f < F; f++) if (g[f]) {
    const near = []; for (let k = -8; k <= 8; k++) if (f0[f + k]) near.push(f0[f + k]); near.sort((a, b) => a - b);
    const m = near[near.length >> 1], q = g[f] / m; if (q > 1.8 && q < 2.2) g[f] /= 2; else if (q > 0.45 && q < 0.55) g[f] *= 2;
  }
  const h = g.slice();
  for (let f = 1; f < F - 1; f++) if (g[f] && g[f - 1] && g[f + 1]) h[f] = [g[f - 1], g[f], g[f + 1]].sort((a, b) => a - b)[1];
  for (let f = 0; f < F;) { if (!h[f]) { f++; continue; } let e = f; while (e < F && h[e] && (e === f || Math.abs(Math.log2(h[e] / h[e - 1])) < 0.35)) e++; if (e - f < 4) h.fill(0, f, e); f = Math.max(e, f + 1); }
  return h;
}
const midi = f => 69 + 12 * Math.log2(f / 440);
const SCALES = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10], pent: [0, 3, 5, 7, 10], chroma: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] };
function keyOf(hist) {
  const M = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88], m = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const cor = (p, k) => { const a = hist.reduce((s, v) => s + v, 0) / 12, b = p.reduce((s, v) => s + v, 0) / 12; let xy = 0, xx = 0, yy = 0; for (let i = 0; i < 12; i++) { const u = hist[(i + k) % 12] - a, v = p[i] - b; xy += u * v; xx += u * u; yy += v * v; } return xy / Math.sqrt(xx * yy + 1e-12); };
  let best = { root: 9, scale: 'minor', s: -2 };
  for (let k = 0; k < 12; k++) { const a = cor(M, k), b = cor(m, k); if (a > best.s) best = { root: k, scale: 'major', s: a }; if (b > best.s) best = { root: k, scale: 'minor', s: b }; }
  return { root: best.root, scale: best.scale };
}
function voiceKey(f0) { const h = new Array(12).fill(0); for (const f of f0) if (f) { const m = midi(f), a = Math.floor(m), w = m - a; h[((a % 12) + 12) % 12] += 1 - w; h[(((a + 1) % 12) + 12) % 12] += w; } return keyOf(h); }
function beatKey(x, sr) {
  const N = 8192, h = new Array(12).fill(0), re = new Float64Array(N), im = new Float64Array(N), st = Math.max(N, Math.floor(x.length / 400));
  for (let o = 0; o + N < x.length; o += st) {
    for (let i = 0; i < N; i++) { re[i] = x[o + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)); im[i] = 0; } fft(re, im);
    const fr = new Array(12).fill(0); let sum = 0;
    for (let b = Math.ceil(100 * N / sr); b < 2000 * N / sr; b++) { const a = Math.hypot(re[b], im[b]); if (a > Math.hypot(re[b - 1], im[b - 1]) && a > Math.hypot(re[b + 1], im[b + 1])) { const p = ((Math.round(midi(b * sr / N)) % 12) + 12) % 12; fr[p] += a; sum += a; } }
    if (sum) for (let i = 0; i < 12; i++) h[i] += fr[i] / sum;
  }
  return keyOf(h);
}

// ---------- Which note should each moment be? ----------
function plotTune(f0, key, strength, speedMs) {
  const F = f0.length, set = SCALES[key.scale].map(v => (v + key.root) % 12), tuned = new Float32Array(F), ratio = new Float32Array(F).fill(1);
  const snap = m => { let b = 0, d = 99; for (let n = Math.floor(m) - 3; n <= m + 4; n++) if (set.includes(((n % 12) + 12) % 12) && Math.abs(n - m) < d) { d = Math.abs(n - m); b = n; } return b; };
  let note = null, c = 0, off = 99; const a = speedMs < 5 ? 1 : 1 - Math.exp(-10 / speedMs);
  for (let f = 0; f < F; f++) {
    if (!f0[f]) { off++; c *= 0.7; continue; }
    if (off > 6) note = null;
    const w = []; for (let k = -3; k <= 3; k++) if (f0[f + k]) w.push(midi(f0[f + k])); w.sort((p, q) => p - q);
    const mid = w[w.length >> 1], m = midi(f0[f]), n = snap(mid);
    if (note === null || Math.abs(mid - note) - Math.abs(mid - n) > 0.3 || Math.abs(mid - note) > 1.6) note = n;
    const want = clamp(note - m, -3, 3); if (off > 6) c = want * a; else c += (want - c) * a; off = 0;
    const s = c * strength; ratio[f] = Math.pow(2, s / 12); tuned[f] = m + s;
  }
  return { ratio, tuned };
}

// ---------- Pitch shifting that keeps the voice's own character (TD-PSOLA) ----------
function shift(x, sr, f0, ratio) {
  const L = x.length, hop = sr / 100, at = (a, p) => a[clamp(Math.round(p / hop), 0, a.length - 1)] || 0, U = sr * 0.006, marks = [];
  let p = 0, voiced = false;
  while (p < L) {
    const f = at(f0, p); marks.push(p);
    if (!f) { voiced = false; p += U; continue; }
    const T = sr / f;
    if (!voiced) { // start on the strongest point of the first cycle
      voiced = true; let b = p, v = 0; for (let i = Math.ceil(p + U * 0.5); i < p + U * 0.5 + T && i < L; i++) if (Math.abs(x[i]) > v) { v = Math.abs(x[i]); b = i; } if (b > p) { p = b; continue; }
    }
    const P = Math.round(p), W = Math.round(T * 0.5), a = Math.floor(T * 0.86), z = Math.ceil(T * 1.14), c = [];
    if (P - W < 0 || P + z + W + 1 >= L) { p += T; continue; }
    let best = -9, bi = 0;
    for (let t = a - 1; t <= z + 1; t++) { let s = 0, e = 1e-9, g = 1e-9; for (let i = -W; i <= W; i += 2) { const u = x[P + i], v = x[P + i + t]; s += u * v; e += u * u; g += v * v; } const q = s / Math.sqrt(e * g) - 0.6 * ((t - T) / T) ** 2; c.push(q); if (t >= a && t <= z && q > best) { best = q; bi = c.length - 1; } }
    const q = c[bi - 1] - 2 * c[bi] + c[bi + 1], s = q < 0 ? clamp(0.5 * (c[bi - 1] - c[bi + 1]) / q, -0.5, 0.5) : 0;
    p += best > 0.3 ? a - 1 + bi + s : T;
  }
  const M = marks.length; if (M < 4) return x;
  const out = new Float32Array(L), nrm = new Float32Array(L);
  let k = 1, ts = marks[1];
  for (let i = 0; i < marks[1]; i++) { const w = 0.5 + 0.5 * Math.cos(Math.PI * i / marks[1]); out[i] = x[i] * w; nrm[i] = w; }
  while (ts < L && k < M - 1) {
    while (k < M - 2 && Math.abs(marks[k + 1] - ts) <= Math.abs(marks[k] - ts)) k++;
    const m = marks[k], l = m - marks[k - 1], r = marks[k + 1] - m;
    const a = Math.max(0, Math.ceil(ts - l)), b = Math.min(L - 1, Math.floor(ts + r)), sh = m - ts;
    for (let i = a; i <= b; i++) {
      const t = i - ts, w = 0.5 + 0.5 * Math.cos(Math.PI * t / (t < 0 ? l : r)), q = i + sh, j = Math.floor(q), fr = q - j;
      const y0 = x[j - 1] || 0, y1 = x[j] || 0, y2 = x[j + 1] || 0, y3 = x[j + 2] || 0;
      const v = y1 + 0.5 * fr * (y2 - y0 + fr * (2 * y0 - 5 * y1 + 4 * y2 - y3 + fr * (3 * (y1 - y2) + y3 - y0)));
      out[i] += v * w; nrm[i] += w;
    }
    ts += r / (at(f0, m) ? at(ratio, m) : 1);
  }
  for (let i = 0; i < L; i++) out[i] /= Math.max(nrm[i], 0.6);
  return out;
}

// ---------- Dynamics ----------
function level(x, sr) { // loudness of the sung parts only
  const n = Math.round(sr * 0.05), e = []; for (let o = 0; o + n <= x.length; o += n) { let s = 0; for (let i = 0; i < n; i++) s += x[o + i] ** 2; e.push(s / n); }
  const top = Math.max(1e-12, ...e.slice().sort((a, b) => b - a).slice(Math.floor(e.length * 0.03), Math.floor(e.length * 0.03) + 1)); const on = e.filter(v => v > top * 0.01);
  return Math.sqrt(on.reduce((a, b) => a + b, 0) / Math.max(1, on.length)) || 1e-6;
}
function comp(x, sr, th, ratio, att, rel) {
  const a = Math.exp(-1 / (sr * att)), r = Math.exp(-1 / (sr * rel)), T = dB(th), k = 1 / ratio - 1, rm = Math.exp(-1 / (sr * 0.004)); let e = 0, g = 0;
  for (let i = 0; i < x.length; i++) { const v = x[i]; e = v * v + (e - v * v) * rm; const l = Math.sqrt(e); const want = l > T * 0.7 ? (l > T * 1.4 ? Math.log(l / T) : 0.5 * Math.log(l / (T * 0.7)) * (l / (T * 1.4))) * k : 0; g = want + (g - want) * (want < g ? a : r); x[i] = v * Math.exp(g); }
  return x;
}
function tame(x, sr, type, f, q, th, max) { // turns a band down only when it gets sharp
  const h = filt(x, coef(type, f, sr, q)), a = Math.exp(-1 / (sr * 0.001)), r = Math.exp(-1 / (sr * 0.05)), s = Math.exp(-1 / (sr * 0.06)); let e = 0, b = 1e-4;
  for (let i = 0; i < x.length; i++) { const v = Math.abs(h[i]), w = Math.abs(x[i]); e = v + (e - v) * (v > e ? a : r); b = w + (b - w) * (w > b ? a : s); const over = e / (b * th + 0.004); const g = over > 1 ? Math.max(max, Math.pow(over, -0.8)) : 1; x[i] -= h[i] * (1 - g); }
  return x;
}
function limit(ch, sr, ceil) {
  const L = ch[0].length, A = Math.round(sr * 0.004), rel = Math.exp(-1 / (sr * 0.08)), need = new Float32Array(L);
  for (let i = 0; i < L; i++) { let m = 0; for (const c of ch) m = Math.max(m, Math.abs(c[i])); need[i] = m > ceil ? ceil / m : 1; }
  const q = new Int32Array(L + 1); let hd = 0, tl = 0; const mn = new Float32Array(L); // sliding minimum = look-ahead
  for (let i = 0, j = 0; i < L; i++) { while (j < L && j <= i + A) { while (tl > hd && need[q[tl - 1]] >= need[j]) tl--; q[tl++] = j++; } while (q[hd] < i) hd++; mn[i] = need[q[hd]]; }
  let g = 1, sum = 0; const buf = new Float32Array(A).fill(1); sum = A;
  for (let i = 0; i < L; i++) { g = Math.min(mn[i], 1 - (1 - g) * rel); const k = i % A; sum += g - buf[k]; buf[k] = g; const v = Math.min(sum / A, need[i]); for (const c of ch) c[i] *= v; }
}

// ---------- Close studio microphone: move the voice's tone toward a professional close-mic recording ----------
const BANDS = [[80, 200], [200, 500], [500, 1000], [1000, 2000], [2000, 4000], [4000, 8000], [8000, 14000]], CLOSE = [-0.9, 0, -5.7, -11.6, -14.5, -13.8, -16.6];
function tone(x, sr) { return BANDS.map(([a, b]) => { const h = coef('hp', a, sr), l = coef('lp', b, sr), y = filt(filt(filt(filt(x, h), h), l), l); let e = 0; for (let i = 0; i < y.length; i++) e += y[i] * y[i]; return 10 * Math.log10(e / y.length + 1e-12); }); }
function closeMic(x, sr, amt) {
  const total = BANDS.map(() => 0);
  for (let pass = 0; pass < 3; pass++) {
    const t = tone(x, sr), d = t.map((v, i) => CLOSE[i] - v), mid = (d[1] + d[2] + d[3]) / 3;
    BANDS.forEach(([a, b], i) => {
      const want = clamp(total[i] + (d[i] - mid) * 0.7 * amt, i > 4 ? -9 : -8, i === 0 ? 8 : i > 4 ? 5 : 6), g = want - total[i]; total[i] = want;
      if (Math.abs(g) > 0.2) filt(x, i === 0 ? coef('ls', 190, sr, .707, g) : i === 6 ? coef('hs', 8000, sr, .707, g) : coef('pk', Math.sqrt(a * b), sr, 1.1, g), x);
    });
  }
  return x;
}

// ---------- Space ----------
let irc = null;
function roomIR(sr) {
  if (irc && irc.sr === sr) return irc; const n = Math.round(sr * 1.7), pre = Math.round(sr * 0.022), L = new Float32Array(n), R = new Float32Array(n); let s = 7;
  const rnd = () => (s = (s * 16807) % 2147483647) / 1073741824 - 1;
  for (const c of [L, R]) { let z = 0; for (let i = pre; i < n; i++) { const t = (i - pre) / sr, k = clamp(0.62 - t * 0.4, 0.12, 0.62); z += (rnd() - z) * k; c[i] = z * Math.exp(-t * 4.6) * Math.min(1, t / 0.012 + 0.1); } }
  const out = [L, R].map(c => filt(filt(c, coef('hp', 260, sr)), coef('lp', 6500, sr)));
  let e = 0; for (const v of out[0]) e += v * v; const g = 1 / Math.sqrt(e); for (const c of out) for (let i = 0; i < n; i++) c[i] *= g;
  return irc = { sr, L: out[0], R: out[1] };
}
function reverb(x, sr) {
  const ir = roomIR(sr), n = ir.L.length, N = 2 ** 18, S = N - n, hr = new Float64Array(N), hi = new Float64Array(N); hr.set(ir.L); hi.set(ir.R); fft(hr, hi);
  const L = new Float32Array(x.length), R = new Float32Array(x.length), re = new Float64Array(N), im = new Float64Array(N);
  for (let o = 0; o < x.length; o += S) {
    re.fill(0); im.fill(0); re.set(x.subarray(o, Math.min(o + S, x.length))); fft(re, im);
    for (let i = 0; i < N; i++) { const a = re[i], b = im[i]; re[i] = a * hr[i] - b * hi[i]; im[i] = a * hi[i] + b * hr[i]; }
    fft(re, im, true); for (let i = 0; i < N && o + i < x.length; i++) { L[o + i] += re[i]; R[o + i] += im[i]; }
  }
  return [L, R];
}
function finish(x, sr, p) {
  const tail = Math.round(sr * (p.reverb > 0 || p.echo > 0 ? 1.6 : 0.1)), v = new Float32Array(x.length + tail); v.set(x);
  let g = dB(-18) / level(v, sr); g = Math.min(g, 60); for (let i = 0; i < v.length; i++) v[i] *= g;
  if (p.match > 0) { filt(v, coef('hp', 70, sr), v); closeMic(v, sr, p.match); g = dB(-18) / level(v, sr); for (let i = 0; i < v.length; i++) v[i] *= g; }
  // microphone tone: body, no mud, soft presence, silky top
  const chain = [['hp', 80, .707, 0], ['ls', 190, .707, p.warmth * 5], ['pk', 360, 1, -2.5], ['pk', 900, 1.2, -1], ['pk', 3200, .8, -1 + p.bright * 3], ['hs', 9500, .707, -2.5 + p.bright * 6]];
  for (const [t, f, q, a] of chain) filt(v, coef(t, f, sr, q, t === 'pk' && f < 1000 ? a * (1 - (p.match || 0)) : a), v);
  if (p.smooth > 0) { tame(v, sr, 'bp', 3400, 1.1, 0.75 - p.smooth * 0.3, 1 - p.smooth * 0.55); tame(v, sr, 'hp', 5600, .707, 0.55 - p.smooth * 0.33, 1 - p.smooth * 0.8); }
  comp(v, sr, -16 - p.comp * 8, 1.5 + p.comp * 2.5, 0.012, 0.14); comp(v, sr, -13 - p.comp * 5, 2 + p.comp * 3, 0.002, 0.06);
  const dr = 0.35 + p.warmth * 1.35, bias = 0.08 * p.warmth, tb = Math.tanh(bias); // gentle tube colour
  for (let i = 0; i < v.length; i++) v[i] = (Math.tanh(v[i] * dr + bias) - tb) / (dr * (1 - tb * tb));
  filt(v, coef('hp', 30, sr), v);
  g = dB(-16) / level(v, sr); for (let i = 0; i < v.length; i++) v[i] *= g;
  const L = v.slice(), R = v.slice();
  if (p.wide > 0) { // two soft doubles, slightly late and slightly detuned
    const soft = filt(filt(v, coef('hp', 220, sr)), coef('lp', 7000, sr)), k = p.wide * 0.5;
    [[L, R, .019, .55, 0], [R, L, .027, .43, 2]].forEach(([A, B, d, rate, ph]) => { for (let i = 0; i < v.length; i++) { const q = i - sr * (d + 0.0022 * Math.sin(2 * Math.PI * rate * i / sr + ph)), j = Math.floor(q); if (j < 0) continue; const s = (soft[j] + (soft[j + 1] - soft[j]) * (q - j)) * k; A[i] += s; B[i] += s * 0.2; } });
  }
  if (p.echo > 0) {
    const d = Math.round(sr * (p.echoMs || 340) / 1000), e = filt(filt(v, coef('hp', 300, sr)), coef('lp', 3800, sr)), a = new Float32Array(v.length), b = new Float32Array(v.length);
    for (let i = d; i < v.length; i++) { a[i] = e[i - d] + 0.38 * b[i - d]; b[i] = 0.62 * a[i - d]; L[i] += (a[i] * .75 + b[i] * .3) * p.echo * 0.5; R[i] += (a[i] * .3 + b[i]) * p.echo * 0.5; }
  }
  if (p.reverb > 0) { const [a, b] = reverb(v, sr), k = p.reverb * 0.55; for (let i = 0; i < v.length; i++) { L[i] += a[i] * k; R[i] += b[i] * k; } }
  limit([L, R], sr, dB(-1));
  return [L, R];
}

// ---------- Whole chain, remembering finished steps ----------
const C = {};
function render(id, x, sr, p, say = () => {}, voice = null) {
  if (C.id !== id) { for (const k in C) delete C[k]; C.id = id; }
  if (x) { C.x = x; C.sr = sr; } sr = C.sr;
  if (voice) C.voice = voice;
  const dn = p.denoise + '/' + p.hush;
  if (C.dn !== dn) {
    say('Silencing the background');
    let v; if (C.voice) { const k = (1 - p.denoise) ** 2 * 0.6; v = C.voice.slice(); if (k > 1e-4) for (let i = 0; i < v.length; i++) v[i] += (C.x[i] - v[i]) * k; v = filt(filt(v, coef('hp', 75, sr)), coef('hp', 75, sr)); } else v = denoise(C.x, sr, p.denoise);
    C.clean = p.hush > 0 ? hush(v, sr, p.hush) : v; C.dn = dn; C.tk = null;
    say('Finding your notes'); C.f0 = pitch(C.clean, sr); C.auto = voiceKey(C.f0);
  }
  const key = { root: p.root < 0 ? (p.beatKey || C.auto).root : p.root, scale: p.scale === 'auto' ? (p.beatKey || C.auto).scale : p.scale };
  if (p.root < 0 && p.scale !== 'auto') { const a = p.beatKey || C.auto; if (p.scale === 'minor' && a.scale === 'major') key.root = (a.root + 9) % 12; if (p.scale === 'major' && a.scale === 'minor') key.root = (a.root + 3) % 12; }
  const tk = JSON.stringify([key, p.tune, p.speed]);
  if (C.tk !== tk) { say('Tuning'); C.plan = plotTune(C.f0, key, p.tune, p.speed); C.tuned = p.tune > 0 ? shift(C.clean, sr, C.f0, C.plan.ratio) : C.clean; C.tk = tk; }
  say('Studio microphone and mix'); const [L, R] = finish(C.tuned, sr, p);
  return { L, R, key, notes: C.plan.tuned, raw: C.f0.map(f => f ? midi(f) : 0) };
}
if (typeof module !== 'undefined') module.exports = { tone, denoise, hush, pitch, plotTune, shift, finish, render, midi, voiceKey, beatKey, level };
else {
  importScripts('isolate.js');
  let ai = null;
  const SIZE = 23232900, say = t => postMessage({ type: 'step', t });
  const getAI = () => ai ??= (async () => {
    let got = 0, last = -1;
    const grab = async u => {
      const r = await fetch(u); if (!r.ok) throw new Error(u + ' ' + r.status); if (!r.body) return new Uint8Array(await r.arrayBuffer());
      const rd = r.body.getReader(), bits = []; let n = 0;
      for (;;) { const { done, value } = await rd.read(); if (done) break; bits.push(value); n += value.length; got += value.length; const p = Math.min(99, Math.round(got / SIZE * 100)); if (p !== last) say('Loading the AI voice isolator ' + (last = p) + '%'); }
      const a = new Uint8Array(n); let o = 0; for (const b of bits) { a.set(b, o); o += b.length; } return a;
    };
    const [wasm, ...f] = await Promise.all(['voice.wasm', 'enc.onnx', 'erb_dec.onnx', 'df_dec.onnx', 'config.txt'].map(n => grab('ai/' + n)));
    return loadIsolator(wasm, ['enc.onnx', 'erb_dec.onnx', 'df_dec.onnx', 'config.ini'].map((n, i) => [n, f[i]]));
  })();
  onmessage = async e => {
    const m = e.data;
    try {
      if (m.type === 'key') return postMessage({ type: 'key', key: beatKey(m.x, m.sr) });
      let v = m.voice || null, note = '';
      if (m.x && !v) try { const a = await getAI(); say('Isolating your voice'); v = isolate(a, m.x, p => say('Isolating your voice ' + Math.round(p * 100) + '%')); postMessage({ type: 'voice', id: m.id, v }); }
      catch (err) { ai = null; note = String(err && err.message || err); }
      const r = render(m.id, m.x, m.sr, m.p, t => say(t), v);
      postMessage({ type: 'done', job: m.job, basic: !C.voice, note, ...r }, [r.L.buffer, r.R.buffer]);
    } catch (err) { postMessage({ type: 'fail', job: m.job, t: String(err && err.message || err) }); }
  };
}
