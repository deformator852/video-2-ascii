'use strict';
// Minimal MP4/MOV box reader with two fixes for audio the browser can't decode:
// repairAac (keeps the sound) and, as a last resort, stripAudio.
// Used when the browser can decode the video but not the audio of a file:
// without this, Firefox fails the whole <video> element on an audio decode error.
(function (root) {
  const str = (dv, p) => String.fromCharCode(dv.getUint8(p), dv.getUint8(p + 1), dv.getUint8(p + 2), dv.getUint8(p + 3));

  function boxes(dv, start, end) {
    const out = [];
    let p = start;
    while (p + 8 <= end) {
      let size = dv.getUint32(p), hdr = 8;
      if (size === 1) { size = Number(dv.getBigUint64(p + 8)); hdr = 16; }
      else if (size === 0) size = end - p;
      if (size < hdr || p + size > end) break;
      out.push({ type: str(dv, p + 4), start: p, body: p + hdr, end: p + size });
      p += size;
    }
    return out;
  }
  const child = (dv, box, type) => boxes(dv, box.body, box.end).find((b) => b.type === type);
  const path = (dv, box, types) => types.reduce((b, t) => b && child(dv, b, t), box);

  // → { moov, fragmented, tracks: [{ kind: 'vide' | 'soun' | ..., start, end }] } or null if not MP4/MOV
  function parse(buf) {
    const dv = new DataView(buf);
    const top = boxes(dv, 0, buf.byteLength);
    const moov = top.find((b) => b.type === 'moov');
    if (!moov) return null;
    const tracks = boxes(dv, moov.body, moov.end)
      .filter((b) => b.type === 'trak')
      .map((t) => {
        const hdlr = path(dv, t, ['mdia', 'hdlr']);
        return { kind: hdlr ? str(dv, hdlr.body + 8) : null, start: t.start, end: t.end };
      });
    const fragmented = top.some((b) => b.type === 'moof') || !!child(dv, moov, 'mvex');
    return { moov, fragmented, tracks };
  }

  // Returns a new ArrayBuffer without the audio tracks, or null if this file can't be rewritten safely.
  function stripAudio(buf, info = parse(buf)) {
    if (!info || info.fragmented) return null;
    const { moov } = info;
    if (moov.body - moov.start !== 8) return null; // 64-bit moov header: not worth handling
    const drop = new Set(info.tracks.filter((t) => t.kind === 'soun').map((t) => t.start));
    if (!drop.size || drop.size === info.tracks.length) return null;

    const dv = new DataView(buf);
    const kept = boxes(dv, moov.body, moov.end).filter((b) => !drop.has(b.start));
    const removed = info.tracks.filter((t) => drop.has(t.start)).reduce((s, t) => s + (t.end - t.start), 0);

    const src = new Uint8Array(buf);
    const out = new Uint8Array(buf.byteLength - removed);
    let o = 0;
    const copy = (a, b) => { out.set(src.subarray(a, b), o); o += b - a; };
    copy(0, moov.start);
    const m0 = o;
    copy(moov.start, moov.body);
    kept.forEach((b) => copy(b.start, b.end));
    copy(moov.end, buf.byteLength);

    const odv = new DataView(out.buffer);
    const newMoov = { start: m0, body: m0 + 8, end: m0 + (moov.end - moov.start - removed) };
    odv.setUint32(m0, newMoov.end - newMoov.start);

    // chunk offsets are absolute: everything after the old moov moved back by `removed`
    const shift = (off) => (off >= moov.end ? off - removed : off);
    for (const trak of boxes(odv, newMoov.body, newMoov.end).filter((b) => b.type === 'trak')) {
      const stbl = path(odv, trak, ['mdia', 'minf', 'stbl']);
      if (!stbl) continue;
      for (const b of boxes(odv, stbl.body, stbl.end)) {
        const n = b.type === 'stco' || b.type === 'co64' ? odv.getUint32(b.body + 4) : 0;
        for (let i = 0; i < n; i++) {
          if (b.type === 'stco') { const p = b.body + 8 + i * 4; odv.setUint32(p, shift(odv.getUint32(p))); }
          else { const p = b.body + 8 + i * 8; odv.setBigUint64(p, BigInt(shift(Number(odv.getBigUint64(p))))); }
        }
      }
    }
    return out.buffer;
  }

  // [{ pos, size, chunk, sizeAt }] for every sample of a track (sizeAt: where its size is stored, 0 if the
  // track uses one fixed size), or null if its tables are missing/odd
  function samples(dv, trak) {
    const stbl = path(dv, trak, ['mdia', 'minf', 'stbl']);
    if (!stbl) return null;
    const t = {};
    for (const b of boxes(dv, stbl.body, stbl.end)) t[b.type] = b.body;
    const co = t.stco ?? t.co64;
    if (t.stsz === undefined || t.stsc === undefined || co === undefined) return null;
    const fixed = dv.getUint32(t.stsz + 4), count = dv.getUint32(t.stsz + 8);
    const runs = dv.getUint32(t.stsc + 4), chunks = dv.getUint32(co + 4);
    const out = [];
    for (let c = 0, r = 0; c < chunks && out.length < count; c++) {
      while (r + 1 < runs && dv.getUint32(t.stsc + 8 + (r + 1) * 12) <= c + 1) r++;
      let pos = t.stco !== undefined ? dv.getUint32(co + 8 + c * 4) : Number(dv.getBigUint64(co + 8 + c * 8));
      for (let k = dv.getUint32(t.stsc + 12 + r * 12); k > 0 && out.length < count; k--) {
        const size = fixed || dv.getUint32(t.stsz + 12 + out.length * 4);
        if (pos + size > dv.byteLength) return null;
        out.push({ pos, size, chunk: c, sizeAt: fixed ? 0 : t.stsz + 12 + out.length * 4 });
        pos += size;
      }
    }
    return out;
  }

  const PCE = 5; // AAC program_config_element: redefines the channel layout
  const SILENCE = { // complete silent AAC-LC frames
    1: [0x00, 0xc8, 0x00, 0x80, 0x23, 0x80],
    2: [0x21, 0x00, 0x49, 0x90, 0x02, 0x19, 0x00, 0x23, 0x80],
  };

  // Some encoders (seen with recent Lavc builds) end the track with a few empty AAC frames that declare a
  // different channel layout (a PCE with two LFE channels). Chrome tolerates them, Firefox aborts the whole
  // video there. Swap just those frames for valid silent ones; the rest of the sound is untouched.
  // Returns a fixed copy, or null if there is nothing to fix.
  function repairAac(buf, info = parse(buf)) {
    if (!info || info.fragmented) return null;
    const dv = new DataView(buf);
    const src = new Uint8Array(buf);
    const out = new Uint8Array(buf.slice(0));
    const odv = new DataView(out.buffer);
    let fixed = 0;
    for (const t of info.tracks.filter((x) => x.kind === 'soun')) {
      const trak = { body: t.start + 8, end: t.end };
      const stsd = path(dv, trak, ['mdia', 'minf', 'stbl', 'stsd']);
      const entry = stsd && boxes(dv, stsd.body + 8, stsd.end)[0];
      if (!entry || entry.type !== 'mp4a') continue;
      const silence = SILENCE[dv.getUint16(entry.body + 16)];
      const list = samples(dv, trak);
      if (!silence || !list) continue;
      const isBad = (s) => s.sizeAt && s.size >= silence.length && src[s.pos] >> 5 === PCE;
      const bad = list.filter(isBad);
      if (!bad.length || bad.length > list.length * 0.05) continue; // PCE all over = the file's real layout
      // Firefox also rejects padding after a frame, so store the new, shorter size. Samples in a chunk
      // are contiguous: everything after a replaced frame in the same chunk moves up.
      const touched = new Set(bad.map((s) => s.chunk));
      let chunk = -1, w = 0;
      for (const s of list) {
        if (!touched.has(s.chunk)) continue;
        if (s.chunk !== chunk) { chunk = s.chunk; w = s.pos; }
        const data = isBad(s) ? silence : src.subarray(s.pos, s.pos + s.size);
        out.set(data, w);
        odv.setUint32(s.sizeAt, data.length);
        w += data.length;
      }
      fixed += bad.length;
    }
    return fixed ? out.buffer : null;
  }

  root.Mp4 = { parse, repairAac, stripAudio };
})(typeof window !== 'undefined' ? window : globalThis);
