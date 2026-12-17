'use strict';
// Minimal MP4/MOV box reader + "drop the audio track" remuxer.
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

  root.Mp4 = { parse, stripAudio };
})(typeof window !== 'undefined' ? window : globalThis);
