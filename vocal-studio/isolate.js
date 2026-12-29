// AI voice isolation: DeepFilterNet3 (MIT/Apache-2.0, H. Schroeter), WebAssembly build from @workadventure/noise-suppression (MIT).
'use strict';
async function loadIsolator(wasmBytes, files) {
  let w, f32, u8; const F = () => f32 && f32.byteLength ? f32 : f32 = new Float32Array(w.memory.buffer), U = () => u8 && u8.byteLength ? u8 : u8 = new Uint8Array(w.memory.buffer);
  const im = {
    __wbg_new_from_slice_b6858b485924da4e: (p, n) => F().slice((p >>> 0) / 4, (p >>> 0) / 4 + n),
    __wbg_getRandomValues_cc7f052a444bb2ce: (p, n) => { const a = new Uint8Array(n); crypto.getRandomValues(a); U().set(a, p >>> 0); },
    __wbg___wbindgen_throw_6b64449b9b9ed33c: (p, n) => { throw new Error(new TextDecoder().decode(U().slice(p >>> 0, (p >>> 0) + n))); },
    __wbindgen_init_externref_table: () => { const t = w.__wbindgen_externrefs, o = t.grow(4); t.set(0, undefined); t.set(o, undefined); t.set(o + 1, null); t.set(o + 2, true); t.set(o + 3, false); }
  };
  w = (await WebAssembly.instantiate(wasmBytes, { './df_bg.js': im })).instance.exports; w.__wbindgen_start();
  // the model reader wants one packed file: tar the four parts, then gzip
  const enc = new TextEncoder(), parts = [];
  for (const [name, data] of files) {
    const h = new Uint8Array(512), put = (s, o) => h.set(enc.encode(s), o), oct = (v, n) => v.toString(8).padStart(n, '0') + '\0';
    put('tmp/export/' + name, 0); put(oct(420, 7), 100); put(oct(0, 7), 108); put(oct(0, 7), 116); put(oct(data.length, 11), 124); put(oct(0, 11), 136); put('        ', 148); put('0', 156); put('ustar\x0000', 257);
    put(oct(h.reduce((a, b) => a + b, 0), 6) + ' ', 148); parts.push(h, data, new Uint8Array((512 - data.length % 512) % 512));
  }
  parts.push(new Uint8Array(1024));
  const gz = new Uint8Array(await new Response(new Blob(parts).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
  const p = w.__wbindgen_malloc_command_export(gz.length, 1) >>> 0; U().set(gz, p);
  const st = w.df_create(p, gz.length, 100) >>> 0; w.df_set_post_filter_beta(st, 0.02);
  return { w, st, n: w.df_get_frame_length(st) >>> 0 };
}
// Returns voice only, same length and timing as x (48 kHz).
function isolate(ai, x, onP = () => {}) {
  const { w, st, n } = ai;
  const out = new Float32Array(x.length), D = ai.delay ?? 1440, b = new Float32Array(n), warm = 50; // half a second of the take first, so the start is clean too
  const K = Math.ceil((x.length + D) / n);
  for (let k = -warm; k < K; k++) {
    for (let i = 0; i < n; i++) { const j = k * n + i; b[i] = j < 0 ? x[Math.min(-j, x.length - 1)] : x[j] || 0; }
    const q = w.__wbindgen_malloc_command_export(n * 4, 4) >>> 0; new Float32Array(w.memory.buffer, q, n).set(b);
    const y = w.df_process_frame(st, q, n), o = k * n - D;
    if (o > -n) for (let i = 0; i < n; i++) { const j = o + i; if (j >= 0 && j < out.length) out[j] = y[i]; }
    if (k > 0 && k % 200 === 0) onP(k / K);
  }
  return out;
}
if (typeof module !== 'undefined') module.exports = { loadIsolator, isolate };
