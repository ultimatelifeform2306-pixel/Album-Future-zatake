// MP3 export, using lamejs (LGPL) shipped beside this file as lame.min.js
importScripts('lame.min.js');
onmessage = ({ data: { L, R, g, sr } }) => {
  const enc = new lamejs.Mp3Encoder(2, sr, 320), parts = [], N = 1152 * 40, last = { p: -1 };
  const pcm = (x, o) => { const s = x.subarray(o, o + N), y = new Int16Array(s.length); for (let i = 0; i < s.length; i++) y[i] = Math.round(s[i] * g * 32767); return y; };
  for (let o = 0; o < L.length; o += N) {
    const b = enc.encodeBuffer(pcm(L, o), pcm(R, o)); if (b.length) parts.push(new Uint8Array(b));
    const p = Math.round(o / L.length * 100); if (p !== last.p) postMessage({ p: last.p = p });
  }
  const e = enc.flush(); if (e.length) parts.push(new Uint8Array(e));
  postMessage({ parts });
};
