'use strict';
// Video → colored ASCII, fully client-side. Rendering is a WebGL2 shader
// (glyph atlas lookup per cell), export is canvas.captureStream + MediaRecorder.

const $ = (id) => document.getElementById(id);
const canvas = $('out');
const video = $('src');

const TOUCH = matchMedia('(pointer: coarse)').matches;
const DEFAULTS = {
  cols: 150, aspect: 1.7, ramp: ' .-:=+*LCQ0#@', bold: true, invert: false,
  contrast: 1.35, bright: 0.04, gamma: 1.1, sat: 1.3,
  mode: 0, colA: '#f2f2f2', colB: '#1b2bff', bg: 0.08,
  glow: 0.45, scan: 0.25, chroma: 0.75, glitch: 0, vig: 0.35, res: TOUCH ? '720' : '1080', audio: true, // phones: lighter default
};
const cfg = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('ascii-cfg') || '{}') };
const save = () => localStorage.setItem('ascii-cfg', JSON.stringify(cfg));

// ---------- WebGL setup ----------
const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, antialias: false });
if (!gl) {
  document.querySelector('.drop p').textContent = 'Your browser does not support WebGL2. Try a recent Chrome, Firefox or Safari.';
  throw new Error('no webgl2');
}

const VERT = `#version 300 es
in vec2 p; void main(){ gl_Position = vec4(p,0.,1.); }`;

const ASCII_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uSrc, uAtlas;
uniform vec2 uRes, uCell;
uniform float uN, uContrast, uBright, uGamma, uSat, uBg, uTime, uGlitch;
uniform bool uInvert;
uniform int uMode;
uniform vec3 uColA, uColB;
out vec4 o;

float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
vec3 tone(vec3 c){ return clamp((c - 0.5) * uContrast + 0.5 + uBright, 0., 1.); }

void main(){
  vec2 frag = gl_FragCoord.xy;
  vec2 cell = floor(frag / uCell);
  vec2 local = fract(frag / uCell);

  if (uGlitch > 0.) {
    float t = floor(uTime * 14.);
    float band = floor(cell.y / 3.);
    if (hash(vec2(band, t)) < uGlitch * 0.18)
      cell.x += floor((hash(vec2(t, band + 7.)) - 0.5) * uGlitch * 24.);
  }

  // average 4 taps inside the cell
  vec2 c0 = (cell + 0.5) * uCell / uRes;
  vec2 q = uCell / uRes * 0.25;
  vec3 col = (texture(uSrc, c0 + vec2(-q.x,-q.y)).rgb + texture(uSrc, c0 + vec2(q.x,-q.y)).rgb
            + texture(uSrc, c0 + vec2(-q.x, q.y)).rgb + texture(uSrc, c0 + vec2(q.x, q.y)).rgb) * 0.25;

  float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
  float l = clamp((lum - 0.5) * uContrast + 0.5 + uBright, 0., 1.);
  l = pow(l, 1. / uGamma);
  float li = uInvert ? 1. - l : l;
  float idx = min(floor(li * uN), uN - 1.);

  float mask = texture(uAtlas, vec2((idx + local.x) / uN, local.y)).r;

  vec3 fg;
  float k = 0.35 + 0.65 * l;
  if (uMode == 0) {
    vec3 t = tone(col);
    float g = dot(t, vec3(0.2126, 0.7152, 0.0722));
    fg = clamp(mix(vec3(g), t, uSat) * 1.15, 0., 1.);
  }
  else if (uMode == 1) fg = mix(vec3(0.25, 0.0, 0.03), vec3(1.0, 0.16, 0.2), l) + vec3(0.6, 0.4, 0.4) * pow(l, 4.);
  else if (uMode == 2) fg = mix(uColB, uColA, l);
  else if (uMode == 3) fg = vec3(0.15, 1.0, 0.35) * k + vec3(0.6, 0.9, 0.6) * pow(l, 5.);
  else if (uMode == 4) fg = vec3(1.0, 0.64, 0.12) * k + vec3(0.3, 0.3, 0.2) * pow(l, 5.);
  else fg = uColA * k;

  vec3 bgc = vec3(0.035, 0.037, 0.047) + tone(col) * uBg;
  o = vec4(mix(bgc, fg, mask), 1.);
}`;

const POST_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec2 uRes;
uniform float uGlow, uScan, uChroma, uVig, uScale;
out vec4 o;
void main(){
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 px = 1. / uRes;
  vec3 c;
  if (uChroma > 0.) {
    vec2 d = (uv - 0.5) * uChroma * uScale * px * 2.;
    c = vec3(texture(uTex, uv + d).r, texture(uTex, uv).g, texture(uTex, uv - d).b);
  } else c = texture(uTex, uv).rgb;

  if (uGlow > 0.) {
    vec3 g = vec3(0.);
    float r = 3. * uScale;
    for (int i = 0; i < 12; i++) {
      float a = float(i) * 0.5236;
      vec2 dir = vec2(cos(a), sin(a)) * px;
      g += texture(uTex, uv + dir * r).rgb + texture(uTex, uv + dir * r * 2.6).rgb * 0.6;
    }
    g /= 19.2;
    c += g * g * uGlow * 1.6;
  }

  if (uScan > 0.) {
    float s = 0.5 + 0.5 * sin(gl_FragCoord.y * 3.14159 / max(1.5, uScale * 1.5));
    c *= 1. - uScan * 0.45 * s;
  }
  vec2 v = uv - 0.5;
  c *= 1. - uVig * smoothstep(0.2, 0.85, dot(v, v) * 2.2);
  o = vec4(c, 1.);
}`;

function compile(type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}
function program(frag) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl.VERTEX_SHADER, VERT));
  gl.attachShader(p, compile(gl.FRAGMENT_SHADER, frag));
  gl.bindAttribLocation(p, 0, 'p');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i).name; u[name] = gl.getUniformLocation(p, name); }
  return { p, u };
}
const asciiP = program(ASCII_FRAG);
const postP = program(POST_FRAG);

const vbo = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
gl.enableVertexAttribArray(0);
gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

function makeTex(filter) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}
const srcTex = makeTex(gl.LINEAR);
const atlasTex = makeTex(gl.LINEAR_MIPMAP_LINEAR);
const fboTex = makeTex(gl.LINEAR);
const fbo = gl.createFramebuffer();

// ---------- glyph atlas ----------
let nChars = 1;
function buildAtlas() {
  const chars = [...(cfg.ramp || ' ')];
  nChars = chars.length;
  const gw = 48, gh = Math.round(gw * cfg.aspect);
  const cv = document.createElement('canvas');
  cv.width = gw * nChars; cv.height = gh;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const size = Math.min(gh * 0.82, gw * 1.45);
  ctx.font = `${cfg.bold ? 700 : 400} ${size}px ui-monospace, "JetBrains Mono", "Cascadia Code", Menlo, Consolas, monospace`;
  chars.forEach((ch, i) => ctx.fillText(ch, gw * i + gw / 2, gh / 2 + size * 0.04));
  gl.bindTexture(gl.TEXTURE_2D, atlasTex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv);
  gl.generateMipmap(gl.TEXTURE_2D);
}

// ---------- source handling ----------
let source = null; // HTMLVideoElement | HTMLImageElement
let srcW = 0, srcH = 0;
let camStream = null;

function sizeCanvas() {
  if (!srcW) return;
  const target = +cfg.res;
  let w = srcW, h = srcH;
  if (target) {
    const s = target / Math.min(srcW, srcH);
    w = srcW * s; h = srcH * s;
  }
  // H.264 wants even dims
  canvas.width = Math.round(w / 2) * 2;
  canvas.height = Math.round(h / 2) * 2;
  gl.bindTexture(gl.TEXTURE_2D, fboTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, canvas.width, canvas.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, fboTex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}

function stopCam() {
  if (camStream) { camStream.getTracks().forEach((t) => t.stop()); camStream = null; }
}

function onSourceReady(el, w, h, isVideo) {
  source = el; srcW = w; srcH = h;
  sizeCanvas();
  canvas.classList.add('ready');
  $('drop').classList.add('hidden');
  $('transport').hidden = !isVideo || !!camStream;
  $('rec').disabled = !isVideo;
  $('snap').disabled = false;
  $('rec').textContent = camStream ? 'Record' : 'Export video';
}

// ---------- file preflight: find decode problems before playback, not mid-clip ----------
let loadToken = 0;
let srcHasAudio = true;
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

function videoErrorMsg() {
  const code = video.error?.code;
  return code === 3 || code === 4
    ? 'This browser can\'t read this video: the file is damaged or uses an unsupported codec. Try converting it to a regular H.264 MP4.'
    : 'Could not load this video: ' + (video.error?.message || 'unknown error');
}

// Decode the whole audio track up front (at 8 kHz to keep memory low).
// → { state: 'ok' | 'none' | 'repaired' | 'broken' | 'unknown', fixed?: ArrayBuffer }
const decodeAudio = (buf) => withTimeout(new OfflineAudioContext(1, 1, 8000).decodeAudioData(buf.slice(0)), 30000);
async function checkAudio(file) {
  if (file.size > 400e6) return { state: 'unknown' };
  let buf;
  try { buf = await file.arrayBuffer(); } catch { return { state: 'unknown' }; }
  let info = null;
  try { info = Mp4.parse(buf); } catch {}
  if (info && !info.tracks.some((t) => t.kind === 'soun')) return { state: 'none' };
  try {
    await decodeAudio(buf);
    return { state: 'ok' };
  } catch (e) {
    if (e.message === 'timeout' || !info) return { state: 'unknown' }; // e.g. WebM: can't tell "no audio" from "broken"
    try {
      const fixed = Mp4.repairAac(buf, info);
      if (fixed) { await decodeAudio(fixed); return { state: 'repaired', fixed }; }
    } catch {} // repair didn't help: drop the sound instead
    let fixed = null;
    try { fixed = Mp4.stripAudio(buf, info); } catch {}
    return { state: 'broken', fixed };
  }
}

// Load into the <video> and seek to the middle and the end: decode errors show up now, not mid-playback.
function checkVideo(url) {
  return new Promise((resolve) => {
    let done = false;
    const fin = (r) => {
      if (done) return;
      done = true; clearTimeout(timer); video.removeEventListener('error', onErr); resolve(r);
    };
    const onErr = () => fin({ ok: false, msg: videoErrorMsg() });
    const timer = setTimeout(() => fin({ ok: false, msg: 'The video did not load. The file may be damaged or in a format this browser cannot play.' }), 20000);
    const seek = (t) => new Promise((r) => {
      video.addEventListener('seeked', r, { once: true });
      setTimeout(r, 3000); // some mobile browsers don't seek before playback: don't block on it
      video.currentTime = t;
    });
    video.addEventListener('error', onErr);
    video.srcObject = null;
    video.muted = true;
    video.src = url;
    video.addEventListener('loadedmetadata', async () => {
      if (!video.videoWidth) return fin({ ok: false, msg: 'This file has no video track this browser can read.' });
      const d = video.duration;
      for (const t of isFinite(d) && d > 1 ? [d / 2, Math.max(0, d - 0.3), 0] : [0]) {
        if (done) return;
        await seek(t);
      }
      fin({ ok: true });
    }, { once: true });
  });
}

async function loadFile(file) {
  if (!file || recorder) return;
  const token = ++loadToken;
  stopCam();
  if (file.type.startsWith('image/')) {
    hideToast();
    video.pause();
    const img = new Image();
    img.onload = () => token === loadToken && onSourceReady(img, img.naturalWidth, img.naturalHeight, false);
    img.onerror = () => showToast('Could not open this image.');
    img.src = URL.createObjectURL(file);
    return;
  }

  video.pause();
  $('rec').disabled = true;
  showToast('Checking the file…', 'info');

  const audio = await checkAudio(file);
  if (token !== loadToken) return;
  let blob = file, note = null;
  srcHasAudio = audio.state !== 'none';
  if (audio.fixed) blob = new Blob([audio.fixed], { type: 'video/mp4' });
  if (audio.state === 'broken') {
    if (audio.fixed) {
      srcHasAudio = false;
      note = 'This browser can\'t decode the audio in this file, so it will play and export without sound. Open it in Chrome to keep the audio.';
    } else {
      note = 'This browser can\'t decode the audio in this file. If playback fails, try Chrome or convert it to an H.264/AAC MP4.';
    }
  }

  const res = await checkVideo(URL.createObjectURL(blob));
  if (token !== loadToken) return;
  if (!res.ok) { showToast(res.msg, 'error'); return; }
  if (note) showToast(note, 'warn'); else hideToast();

  video.muted = false; autoMuted = false; updateMute();
  video.loop = true;
  video.currentTime = 0;
  onSourceReady(video, video.videoWidth, video.videoHeight, true);
  play();
}

// The browser can't decode the file (e.g. HEVC on Android/Firefox, or an audio codec it lacks)
// Errors after the preflight (e.g. a damaged chunk mid-file)
video.addEventListener('error', () => {
  if (camStream || !video.getAttribute('src')) return;
  showToast(videoErrorMsg());
});

async function startCam() {
  if (recorder) return;
  try {
    stopCam();
    camStream = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 }, audio: true });
    video.removeAttribute('src');
    video.srcObject = camStream;
    video.muted = true; // don't echo mic into speakers
    await video.play();
    onSourceReady(video, video.videoWidth, video.videoHeight, true);
  } catch (e) {
    showToast('Could not open the webcam: ' + e.message);
  }
}

// ---------- audio routing (for recording with sound) ----------
let audioCtx = null, audioDest = null;
function ensureAudio() {
  if (audioCtx) return;
  try {
    audioCtx = new AudioContext();
    const node = audioCtx.createMediaElementSource(video);
    audioDest = audioCtx.createMediaStreamDestination();
    node.connect(audioCtx.destination);
    node.connect(audioDest);
  } catch (e) { console.warn('audio routing failed', e); audioCtx = null; }
}

// Phones block autoplay with sound outside a tap: fall back to muted playback
// so the preview still runs, and unmute on the user's next tap.
let autoMuted = false;
function play() {
  if (camStream) { video.muted = true; return video.play().catch(() => {}); }
  audioCtx?.resume();
  return video.play().catch((e) => {
    if (e.name !== 'NotAllowedError' || video.muted) return;
    video.muted = true; autoMuted = true; updateMute();
    return video.play().catch(() => {});
  });
}
function updateMute() { $('mute').textContent = video.muted ? '🔇' : '🔊'; }
$('mute').onclick = () => { video.muted = !video.muted; autoMuted = false; audioCtx?.resume(); updateMute(); };

// ---------- visible errors ----------
function showToast(msg, kind = 'error') { const t = $('toast'); t.textContent = msg; t.className = 'toast ' + kind; t.hidden = false; }
function hideToast() { $('toast').hidden = true; }
$('toast').onclick = hideToast;
window.addEventListener('error', (e) => showToast('Error: ' + (e.message || e.error)));
window.addEventListener('unhandledrejection', (e) => showToast('Error: ' + (e.reason?.message || e.reason)));
canvas.addEventListener('webglcontextlost', () => showToast('The GPU context was lost (the phone may have freed memory). Reload the page.'));

// ---------- render loop ----------
function hex(c) { return [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255); }

function render(t) {
  requestAnimationFrame(render);
  if (!source) return;
  if (source === video && video.readyState < 2) return;

  gl.bindTexture(gl.TEXTURE_2D, srcTex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);

  const W = canvas.width, H = canvas.height;
  const cellW = W / cfg.cols, cellH = cellW * cfg.aspect;

  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.viewport(0, 0, W, H);
  gl.useProgram(asciiP.p);
  const u = asciiP.u;
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, srcTex); gl.uniform1i(u.uSrc, 0);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, atlasTex); gl.uniform1i(u.uAtlas, 1);
  gl.uniform2f(u.uRes, W, H);
  gl.uniform2f(u.uCell, cellW, cellH);
  gl.uniform1f(u.uN, nChars);
  gl.uniform1f(u.uContrast, cfg.contrast);
  gl.uniform1f(u.uBright, cfg.bright);
  gl.uniform1f(u.uGamma, cfg.gamma);
  gl.uniform1f(u.uSat, cfg.sat);
  gl.uniform1f(u.uBg, cfg.bg);
  gl.uniform1f(u.uTime, t / 1000);
  gl.uniform1f(u.uGlitch, cfg.glitch);
  gl.uniform1i(u.uInvert, cfg.invert ? 1 : 0);
  gl.uniform1i(u.uMode, cfg.mode);
  gl.uniform3fv(u.uColA, hex(cfg.colA));
  gl.uniform3fv(u.uColB, hex(cfg.colB));
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.useProgram(postP.p);
  const v = postP.u;
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, fboTex); gl.uniform1i(v.uTex, 0);
  gl.uniform2f(v.uRes, W, H);
  gl.uniform1f(v.uGlow, cfg.glow);
  gl.uniform1f(v.uScan, cfg.scan);
  gl.uniform1f(v.uChroma, cfg.chroma);
  gl.uniform1f(v.uVig, cfg.vig);
  gl.uniform1f(v.uScale, Math.min(W, H) / 1080 * 2);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  updateTransport();
}
requestAnimationFrame(render);

// ---------- transport ----------
const fmtT = (s) => (isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '0:00');
let seeking = false;
function updateTransport() {
  if (source !== video || camStream) return;
  $('play').textContent = video.paused ? '▶' : '❚❚';
  $('time').textContent = `${fmtT(video.currentTime)} / ${fmtT(video.duration)}`;
  if (!seeking && video.duration) $('seek').value = (video.currentTime / video.duration) * 1000;
  if (recorder && video.duration) {
    const p = video.currentTime / video.duration;
    $('bar').style.width = `${p * 100}%`;
    $('progText').textContent = `recording… ${Math.round(p * 100)}%`;
  }
}
$('play').onclick = () => {
  if (autoMuted) { // first tap after a muted autoplay: just turn the sound on, keep playing
    video.muted = false; autoMuted = false; updateMute();
    if (!video.paused) return;
  }
  video.paused ? play() : video.pause();
};
$('seek').addEventListener('input', () => { seeking = true; if (video.duration) video.currentTime = ($('seek').value / 1000) * video.duration; });
$('seek').addEventListener('change', () => { seeking = false; });
document.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && source === video && !camStream && !['INPUT', 'SELECT'].includes(e.target.tagName)) {
    e.preventDefault(); $('play').click();
  }
});

// ---------- export ----------
const MIME_CANDIDATES = [
  ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'mp4'],
  ['video/mp4;codecs=avc1,mp4a.40.2', 'mp4'],
  ['video/mp4', 'mp4'],
  ['video/webm;codecs=vp9,opus', 'webm'],
  ['video/webm;codecs=vp8,opus', 'webm'],
  ['video/webm', 'webm'],
];
const picked = window.MediaRecorder ? MIME_CANDIDATES.find(([m]) => MediaRecorder.isTypeSupported(m)) : null;
$('fmt').textContent = picked
  ? `Export format: ${picked[1].toUpperCase()}. Recording runs in real time, so export takes as long as the clip.`
  : 'This browser cannot record video (no MediaRecorder). PNG export only.';

let recorder = null;
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

async function startRecording() {
  if (!picked) return;
  const fromFile = !camStream;
  if (fromFile && cfg.audio && srcHasAudio) {
    ensureAudio(); audioCtx?.resume();
    video.muted = false; autoMuted = false; updateMute();
  }
  const stream = canvas.captureStream(30);
  if (cfg.audio) {
    if (fromFile && audioDest && srcHasAudio) audioDest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
    if (!fromFile) camStream.getAudioTracks().forEach((t) => stream.addTrack(t));
  }
  const bps = Math.round(canvas.width * canvas.height * 30 * 0.25); // generous: ASCII has lots of edges
  recorder = new MediaRecorder(stream, { mimeType: picked[0], videoBitsPerSecond: Math.min(bps, 40e6), audioBitsPerSecond: 192e3 });
  const chunks = [];
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.onstop = () => {
    stream.getVideoTracks().forEach((t) => t.stop());
    const blob = new Blob(chunks, { type: picked[0].split(';')[0] });
    showResult(blob, `ascii-${Date.now()}.${picked[1]}`);
    if (!TOUCH) download(blob, lastResult.name); // phones block downloads outside a tap: use the buttons
    recorder = null;
    video.loop = true;
    setRecUI(false);
  };

  if (fromFile) {
    video.pause();
    video.loop = false;
    video.currentTime = 0;
    await new Promise((r) => video.addEventListener('seeked', r, { once: true }));
    video.onended = () => recorder?.state === 'recording' && recorder.stop();
    recorder.start(1000);
    play();
  } else {
    recorder.start(1000);
  }
  setRecUI(true);
}
function setRecUI(on) {
  const b = $('rec');
  b.classList.toggle('recording', on);
  b.textContent = on ? 'Stop' : camStream ? 'Record' : 'Export video';
  $('progress').hidden = !on;
  if (on) $('result').hidden = true;
  $('bar').style.width = '0';
  $('progText').textContent = camStream ? 'recording webcam…' : '';
  $('file').disabled = on; $('cam').disabled = on;
}
$('rec').onclick = () => (recorder ? recorder.stop() : startRecording());

// ---------- saving results (desktop: download, phones: share sheet → Photos) ----------
let lastResult = null;
function showResult(blob, name) {
  lastResult = { blob, name };
  const file = new File([blob], name, { type: blob.type });
  $('share').hidden = !(navigator.canShare && navigator.canShare({ files: [file] }));
  $('result').hidden = false;
}
$('save').onclick = () => lastResult && download(lastResult.blob, lastResult.name);
$('share').onclick = () => {
  if (!lastResult) return;
  const file = new File([lastResult.blob], lastResult.name, { type: lastResult.blob.type });
  navigator.share({ files: [file] }).catch(() => {});
};

// PNG is built synchronously so the tap still counts as a user gesture for share/download
function canvasBlob() {
  const [head, b64] = canvas.toDataURL('image/png').split(',');
  const bin = atob(b64), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: head.slice(5, head.indexOf(';')) });
}
$('snap').onclick = () => {
  const blob = canvasBlob(), name = `ascii-${Date.now()}.png`;
  const file = new File([blob], name, { type: 'image/png' });
  if (TOUCH && navigator.canShare?.({ files: [file] })) navigator.share({ files: [file] }).catch(() => {});
  else download(blob, name);
};

// ---------- controls ----------
const RANGES = { cols: 0, aspect: 2, contrast: 2, bright: 2, gamma: 2, sat: 2, bg: 2, glow: 2, scan: 2, chroma: 2, glitch: 2, vig: 2 };
const OUT_ID = { bright: 'brightV', bg: 'bgV', scan: 'scanV', chroma: 'chromaV', glitch: 'glitchV', vig: 'vigV' };

function syncUI() {
  for (const [k, d] of Object.entries(RANGES)) {
    $(k).value = cfg[k];
    $(OUT_ID[k] || k + 'V').textContent = (+cfg[k]).toFixed(d);
  }
  $('ramp').value = cfg.ramp;
  const opt = [...$('rampPreset').options].find((o) => o.value === cfg.ramp);
  $('rampPreset').value = opt ? opt.value : 'custom';
  $('bold').checked = cfg.bold; $('invert').checked = cfg.invert; $('audio').checked = cfg.audio;
  $('colA').value = cfg.colA; $('colB').value = cfg.colB; $('res').value = cfg.res;
  document.querySelectorAll('#modes button').forEach((b) => b.classList.toggle('on', +b.dataset.mode === cfg.mode));
  $('duoRow').style.display = cfg.mode === 2 || cfg.mode === 5 ? '' : 'none';
}

for (const [k, d] of Object.entries(RANGES)) {
  $(k).addEventListener('input', () => {
    cfg[k] = +$(k).value;
    $(OUT_ID[k] || k + 'V').textContent = cfg[k].toFixed(d);
    if (k === 'aspect') buildAtlas();
    save();
  });
}
$('rampPreset').onchange = () => {
  if ($('rampPreset').value === 'custom') { $('ramp').focus(); return; }
  cfg.ramp = $('rampPreset').value; $('ramp').value = cfg.ramp; buildAtlas(); save();
};
$('ramp').oninput = () => {
  cfg.ramp = $('ramp').value || ' '; buildAtlas(); save();
  const opt = [...$('rampPreset').options].find((o) => o.value === cfg.ramp);
  $('rampPreset').value = opt ? opt.value : 'custom';
};
$('bold').onchange = () => { cfg.bold = $('bold').checked; buildAtlas(); save(); };
$('invert').onchange = () => { cfg.invert = $('invert').checked; save(); };
$('audio').onchange = () => { cfg.audio = $('audio').checked; save(); };
$('colA').oninput = () => { cfg.colA = $('colA').value; save(); };
$('colB').oninput = () => { cfg.colB = $('colB').value; save(); };
$('res').onchange = () => { cfg.res = $('res').value; sizeCanvas(); save(); };
$('modes').onclick = (e) => {
  const m = e.target.dataset?.mode; if (m == null) return;
  cfg.mode = +m; syncUI(); save();
};
$('reset').onclick = () => { Object.assign(cfg, DEFAULTS); syncUI(); buildAtlas(); sizeCanvas(); save(); };

// ---------- file input / drag & drop ----------
$('file').onchange = (e) => { loadFile(e.target.files[0]); e.target.value = ''; };
$('cam').onclick = startCam;
const stage = $('stage');
stage.addEventListener('dragover', (e) => { e.preventDefault(); stage.classList.add('dragging'); });
stage.addEventListener('dragleave', (e) => { if (!stage.contains(e.relatedTarget)) stage.classList.remove('dragging'); });
stage.addEventListener('drop', (e) => { e.preventDefault(); stage.classList.remove('dragging'); loadFile(e.dataTransfer.files[0]); });
$('drop').onclick = () => $('file').click();
if (TOUCH) {
  document.querySelector('.drop-art').textContent = [
    '  ┌──────────────────────────────┐',
    '  │     tap to choose a video    │',
    '  │   or photo · mp4 mov · jpg   │',
    '  └──────────────────────────────┘',
  ].join('\n');
}
// sticky preview sits right under the (variable-height) header on phones
const setBarH = () => document.documentElement.style.setProperty('--bar-h', `${document.querySelector('.bar').offsetHeight}px`);
new ResizeObserver(setBarH).observe(document.querySelector('.bar'));
setBarH();
$('drop').style.cursor = 'pointer';

// ---------- PWA ----------
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW failed', e));
}
let installEvt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); installEvt = e; $('install').hidden = false;
});
window.addEventListener('appinstalled', () => { installEvt = null; $('install').hidden = true; });
$('install').onclick = async () => {
  if (!installEvt) return;
  installEvt.prompt();
  await installEvt.userChoice;
  installEvt = null; $('install').hidden = true;
};
// "Open with ascii.cam" from the OS file manager (installed app, Chromium)
if ('launchQueue' in window) {
  window.launchQueue.setConsumer(async (params) => {
    if (params.files?.length) loadFile(await params.files[0].getFile());
  });
}

syncUI();
document.fonts?.ready.then(buildAtlas);
buildAtlas();
