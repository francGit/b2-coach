import { WEEKS, DAILY, PLACEMENT_LISTEN, PLACEMENT_SPEAK, EXTRA } from "./plan.js";
import { weekSummary, summaryText, summaryDelta } from "./summary.js";

// ---------- estado ----------
const KEY = "b2coach.v1";
const today = () => new Date().toISOString().slice(0, 10);
function load() {
  try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; }
}
const DEFAULTS = () => ({ start: today(), days: {}, deck: [], sessions: [], listenLog: [], pronLog: [], voice: "", rate: 1 });
// el progreso vive en SQLite (servidor local); localStorage queda solo como copia rápida
async function post(url, body) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `Error ${r.status}`);
  return d;
}

// ---------- inicio de sesión: cada persona tiene su perfil (PIN opcional) y su propio plan ----------
// pantalla completa sobre la app hasta que se elige o se crea un perfil
function profileGate() {
  const h = (x) => String(x).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const shell = document.querySelector(".shell");
  return new Promise((resolve) => {
    const box = document.createElement("div");
    box.className = "login"; box.setAttribute("role", "dialog"); box.setAttribute("aria-modal", "true"); box.setAttribute("aria-labelledby", "login-h");
    document.body.append(box); shell.inert = true;
    const done = (P) => { box.remove(); shell.inert = false; resolve(P); };
    const newForm = (first) => `
      <form id="new" class="login-new">
        <h3>${first ? "Crea tu perfil para empezar" : "Nuevo perfil"}</h3>
        <label>Nombre <input type="text" id="n-name" maxlength="30" autocomplete="off" required></label>
        <label>PIN (opcional, 4 a 8 números) <input type="password" id="n-pin" inputmode="numeric" pattern="\\d{4,8}" maxlength="8" autocomplete="new-password"></label>
        <p class="muted">Con PIN, nadie más puede abrir tu plan desde este ${window.B2_MOBILE ? "teléfono" : "Mac"}.</p>
        <button class="primary" type="submit">Crear y entrar</button>
      </form>`;
    const render = (P, msg = "") => {
      const first = !P.profiles.length;
      box.innerHTML = `<div class="login-card">
        <div class="brand"><div class="logo" aria-hidden="true">B2</div><h1>B2 Coach<small>Inglés americano · 12 semanas</small></h1></div>
        <h2 id="login-h">${first ? "Bienvenido" : "¿Quién va a practicar?"}</h2>
        ${first ? "" : `<div class="who-list">${P.profiles.map((p) => `<button type="button" class="who-btn" data-id="${p.id}" data-pin="${p.hasPin}" data-name="${h(p.name)}">
          <span class="avatar" aria-hidden="true">${h(p.name[0].toUpperCase())}</span><span>${h(p.name)}</span>${p.hasPin ? '<span class="muted">· con PIN</span>' : ""}</button>`).join("")}</div>
          <form id="pin-form" hidden><label><span id="pin-l">PIN</span> <input type="password" id="pin" inputmode="numeric" maxlength="8" autocomplete="current-password"></label>
          <button class="primary" type="submit">Entrar</button></form>
          <details id="add"><summary>Añadir otra persona</summary>${newForm(false)}</details>`}
        ${first ? newForm(true) : ""}
        <p class="status error" id="login-st" role="alert">${h(msg)}</p></div>`;
      const st = box.querySelector("#login-st"), err = (e) => { st.textContent = e.message; };
      let chosen;
      box.querySelectorAll(".who-btn").forEach((b) => b.onclick = () => {
        chosen = +b.dataset.id; st.textContent = "";
        box.querySelectorAll(".who-btn").forEach((x) => x.setAttribute("aria-pressed", x === b));
        if (b.dataset.pin !== "true") return post("/api/login", { id: chosen }).then(done, err);
        const f = box.querySelector("#pin-form"); f.hidden = false;
        box.querySelector("#pin-l").textContent = `PIN de ${b.dataset.name}`;
        box.querySelector("#pin").value = ""; box.querySelector("#pin").focus();
      });
      box.querySelector("#pin-form")?.addEventListener("submit", (e) => {
        e.preventDefault();
        post("/api/login", { id: chosen, pin: box.querySelector("#pin").value }).then(done, (e2) => { err(e2); box.querySelector("#pin").select(); });
      });
      box.querySelector("#new").addEventListener("submit", (e) => {
        e.preventDefault();
        post("/api/profiles/create", { name: box.querySelector("#n-name").value, pin: box.querySelector("#n-pin").value }).then((P) => done({ ...P, created: true }), err);
      });
      (box.querySelector(".who-btn") || box.querySelector("#n-name")).focus();
    };
    post("/api/profiles", {}).then((P) => P.active ? done(P) : render(P), (e) => render({ profiles: [] }, e.message));
  });
}
const PROFILES = await profileGate();
const ME = PROFILES.profiles.find((p) => p.id === PROFILES.active);
const LOCAL = `${KEY}.${ME.id}`; // copia rápida por perfil
const stored = await post("/api/state/get", {}).catch(() => ({}));
// primera vez con SQLite: se migra lo que hubiera en localStorage (solo el perfil que heredó los datos antiguos)
const S = Object.assign(DEFAULTS(), stored.state || (ME.id === 1 ? load() : {}));
let saveTimer;
// guarda ya lo pendiente, cierra la sesión y vuelve a la pantalla de perfiles
async function logout() {
  clearTimeout(saveTimer);
  await post("/api/state/save", { state: S }).catch(() => {});
  await post("/api/logout", {});
  location.reload();
}
const save = () => {
  try { localStorage.setItem(LOCAL, JSON.stringify(S)); } catch {}
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => post("/api/state/save", { state: S }).catch((e) => console.warn("No se guardó el progreso:", e.message)), 300);
};
let replacing = false; // al reemplazar el progreso, la página vieja no debe volver a guardar el suyo al recargar
// al volver a la ventana: si en la nube hay un progreso más nuevo (del móvil), se recarga con él
addEventListener("visibilitychange", async () => {
  if (document.hidden || !S.cloud?.dir && !window.B2_MOBILE) return;
  const { changed } = await post("/api/cloud/pull", {}).catch(() => ({}));
  if (changed) { replacing = true; location.reload(); }
});
addEventListener("beforeunload", () => !replacing && navigator.sendBeacon?.("/api/state/save", new Blob([JSON.stringify({ state: S })], { type: "application/json" })));
save();
// reemplaza todo el progreso (importar o restaurar una copia) y recarga la app
async function replaceState(next) {
  replacing = true; clearTimeout(saveTimer);
  await post("/api/state/save", { state: Object.assign(DEFAULTS(), next), keepPrevious: true });
  try { localStorage.setItem(LOCAL, JSON.stringify(Object.assign(DEFAULTS(), next))); } catch {}
  location.reload();
}

const dayIndex = () => Math.max(0, Math.floor((Date.parse(today()) - Date.parse(S.start)) / 864e5));
const off = () => S.weekOffset || 0; // semanas saltadas por el test de nivel
const currentWeek = () => Math.min(11, Math.floor(dayIndex() / 7) + off());
let selWeek = currentWeek();
const dayKey = () => `d${dayIndex()}`;
let onTaskDone = null; // «Hoy» repinta sus pasos cuando una práctica se completa
function markDone(task) {
  S.days[dayKey()] = { ...(S.days[dayKey()] || {}), [task]: true };
  save(); onTaskDone?.();
}

// ---------- iconos (trazo, estilo Lucide) y anillo de puntuación ----------
const svg = (d) => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const ICON = {
  mic: svg('<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M19 10v1a7 7 0 0 1-14 0v-1M12 18v4M8 22h8"/>'),
  headphones: svg('<path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"/>'),
  flame: svg('<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.4-.5-2-1-3-1-2.1-.2-4 2-6 .5 2.5 2 4.9 4 6.5s3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.2.4-2.3 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>'),
  target: svg('<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>'),
};
// puntuación 0-100 como anillo (naranja → rosa), con el número en el centro
function ring(score, label) {
  const v = Math.max(0, Math.min(100, Math.round(score))), c = 2 * Math.PI * 44;
  return `<div class="ring" role="img" aria-label="${esc(label)}: ${v} de 100"><svg viewBox="0 0 100 100"><circle class="track" cx="50" cy="50" r="44" fill="none" stroke-width="10"/>
    <circle class="val" cx="50" cy="50" r="44" fill="none" stroke-width="10" stroke-dasharray="${(c * v) / 100} ${c}"/></svg><div><b>${v}</b><span>${esc(label)}</span></div></div>`;
}
// resumen fijo en la barra lateral: nivel actual y racha
function sideStats() {
  const box = document.getElementById("side-stats"); if (!box) return;
  box.innerHTML = `<div class="who"><span class="avatar" aria-hidden="true">${esc(ME.name[0].toUpperCase())}</span><div><b>${esc(ME.name)}</b>
      <button class="link" id="switch">Cambiar de perfil</button></div></div>`;
  box.querySelector("#switch").onclick = logout;
}

// ---------- utilidades ----------
const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const announce = (t) => { $("#live").textContent = t; };

// ---------- sin internet o sin cuota: aviso con lo que sí funciona ----------
const NET = {
  offline: "Sin conexión a internet.",
  quota: "Se agotó por ahora la cuota gratuita de Gemini; se recupera sola (normalmente en minutos u horas).",
};
function showNet(code) {
  const box = document.getElementById("net"); if (!box) return;
  if (!code) { box.hidden = true; return; }
  box.innerHTML = `<p><strong>${NET[code]}</strong> Siguen funcionando: Pronunciar (comparando tus palabras), Repaso, Tiempo libre y los ejercicios guardados de Escuchar${S.rw ? " y Leer" : ""}.
    Hablar, las evaluaciones y los tests necesitan la IA.</p><button class="secondary" type="button" aria-label="Cerrar aviso">✕</button>`;
  box.querySelector("button").onclick = () => (box.hidden = true);
  box.hidden = false;
}
addEventListener("offline", () => showNet("offline"));
addEventListener("online", () => showNet(null));
async function api(path, body, { silent = false } = {}) {
  if (!navigator.onLine && !["/api/tts", "/api/transcribe", "/api/ipa"].includes(path)) {
    if (!silent) showNet("offline");
    throw Object.assign(new Error(NET.offline), { code: "offline" });
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 200000);
  try {
    const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: ctrl.signal });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.error || `Error ${r.status}`), { code: data.code });
    return data;
  } catch (e) {
    if (e.code && !silent) showNet(e.code);
    throw Object.assign(new Error(e.name === "AbortError" ? "La IA tardó más de 3 minutos. Inténtalo otra vez." : e.message), { code: e.code });
  } finally { clearTimeout(timer); }
}

// voz (Text-to-Speech del navegador)
function voices() { return speechSynthesis.getVoices().filter((v) => v.lang.startsWith("en")); }
const VOICE_INFO = { af_heart: "Heart · mujer, cálida", am_michael: "Michael · hombre, natural", af_bella: "Bella · mujer, expresiva", am_puck: "Puck · hombre, animado" };
let player = new Audio();
const audioCache = new Map();
function stopAudio() { player.pause(); speechSynthesis.cancel(); window.B2_MOBILE?.stop(); }

// móvil: la voz natural (Kokoro, ~90 MB) se descarga la primera vez; se muestra el avance
if (window.B2_MOBILE) {
  let box, last = -1;
  window.B2_MOBILE.onVoiceProgress = ({ file, loaded, total }) => {
    if (!/onnx/.test(file) || !total) return;
    const p = Math.floor((100 * loaded) / total);
    if (p === last) return; last = p;
    box ??= Object.assign(document.body.appendChild(document.createElement("div")), { className: "toast", role: "status" });
    box.textContent = `Descargando la voz natural (solo la primera vez): ${p} %`;
    if (p >= 100) { const done = box; box = null; last = -1; setTimeout(() => done.remove(), 2000); }
  };
}
// botón de escucha con un número de veces (test y simulacro): dice cuándo se prepara el audio, cuándo empieza a sonar y cuándo termina
const PLAYS = 3;
function limitedPlay(b, play) {
  let plays = 0;
  const st = Object.assign(document.createElement("p"), { className: "status muted" });
  st.setAttribute("role", "status");
  b.after(st);
  const label = () => (b.textContent = plays < PLAYS ? `▶ Escuchar (quedan ${PLAYS - plays})` : "Ya no quedan escuchas");
  label();
  b.onclick = async () => {
    b.disabled = true; plays++;
    b.innerHTML = `<span class="spinner" aria-hidden="true"></span>Preparando el audio…`;
    st.className = "status muted"; st.textContent = "Preparando el audio, espera unos segundos…";
    await play((s) => { if (s === "playing") { b.textContent = "Sonando…"; st.className = "status good"; st.textContent = "▶ Empezó el audio: escucha."; } });
    label(); b.disabled = plays >= PLAYS;
    st.className = "status muted";
    st.textContent = plays < PLAYS ? `Terminó el audio. Puedes escucharlo otra vez (quedan ${PLAYS - plays}) o responder.` : "Terminó el audio. Ya puedes responder.";
  };
}
// pide (una sola vez) el audio de un texto; sirve también para precargar
function audioUrl(text, voices) {
  const [voice, voice2] = voices || [CFG.voices.includes(S.voice) ? S.voice : CFG.voices[0]];
  const key = `${voice}|${voice2}|${text}`;
  if (!audioCache.has(key)) {
    const p = fetch("/api/tts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, voice, voice2 }) })
      .then(async (r) => { if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.status); return URL.createObjectURL(await r.blob()); });
    p.catch(() => audioCache.delete(key));
    audioCache.set(key, p);
  }
  return audioCache.get(key);
}
const prefetch = (voices, ...texts) => cfgReady.then(() => CFG.tts && texts.forEach((t) => audioUrl(t, voices).catch(() => {})));

// voz natural (Gemini TTS, inglés americano) con respaldo en la voz del sistema
// la voz del sistema menos robótica: Premium/Mejorada > Siri > Samantha/Ava > cualquier en-US
function bestSystemVoice() {
  const us = voices().filter((v) => v.lang === "en-US" && !/Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Wobble|Jester|Organ|Trinoids|Whisper|Zarvox|Superstar|Good News|Albert|Fred|Grandma|Grandpa|Eddy|Flo|Reed|Rocko|Sandy|Shelley|Junior|Ralph|Kathy/.test(v.name));
  return us.find((v) => /Premium|Mejorada|Enhanced/i.test(v.name)) || us.find((v) => /Siri/i.test(v.name))
    || us.find((v) => /^(Ava|Samantha|Allison|Susan|Tom|Nathan|Zoe|Evan)/.test(v.name)) || us[0] || voices()[0];
}
function toast(msg) {
  const t = document.createElement("div");
  t.className = "toast"; t.setAttribute("role", "status"); t.textContent = msg;
  document.body.append(t); setTimeout(() => t.remove(), 9000);
}

// onState("playing") cuando el audio empieza a sonar de verdad (quien lo pasa muestra su propio aviso)
async function speak(text, rate = S.rate, pair, onState) {
  stopAudio();
  await cfgReady;
  if (CFG.tts) {
    try {
      const slow = onState ? 0 : setTimeout(() => toast("Preparando el audio… (la primera vez de un texto largo tarda un poco)"), 1500);
      const url = await audioUrl(text, pair).finally(() => clearTimeout(slow));
      player = new Audio(url);
      player.playbackRate = rate; // conserva el tono
      player.onplaying = () => onState?.("playing");
      await new Promise((resolve) => { player.onended = player.onpause = player.onerror = resolve; player.play().catch(resolve); });
      return;
    } catch (e) {
      console.warn("Voz natural no disponible, uso la del sistema:", e.message);
      if (!speak.warned) {
        speak.warned = true;
        toast(window.B2_MOBILE ? "La voz natural falló; uso la de Android." : "La voz natural falló; uso la voz del Mac.");
      }
      if (window.B2_MOBILE) { onState?.("playing"); return window.B2_MOBILE.speak(text, rate); }
    }
  }
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(text.replace(/^[AB]:\s*/gm, ""));
    u.lang = "en-US"; u.rate = rate;
    const v = voices().find((v) => v.name === S.voice) || bestSystemVoice();
    if (v) { u.voice = v; u.lang = v.lang; }
    u.onstart = () => onState?.("playing");
    u.onend = u.onerror = resolve;
    speechSynthesis.speak(u);
  });
}

// voz → texto. En Electron el reconocimiento del navegador no funciona, así que se graba y transcribe Gemini.
const SR = navigator.userAgent.includes("Electron") ? null : window.SpeechRecognition || window.webkitSpeechRecognition;
let CFG = {};
const cfgReady = fetch("/api/config").then((r) => r.json()).then((c) => { CFG = c; if (location.hash === "#today" || !location.hash) go("today"); }).catch(() => {});

// graba hasta listenOnce.stop() (o 2 min), convierte a WAV 16 kHz mono y lo transcribe en el servidor
// autoStop: corta solo cuando hablas y luego callas `pause` ms; si nadie habla en 12 s, para sin transcribir
async function recordWav(onPhase, { autoStop, pause = 2000, onLevel } = {}) {
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch { throw new Error("Permite el micrófono (Ajustes del sistema → Privacidad → Micrófono)."); }
  const rec = new MediaRecorder(stream), chunks = [];
  rec.ondataavailable = (e) => chunks.push(e.data);
  const stopped = new Promise((r) => (rec.onstop = r));
  const stop = () => rec.state === "recording" && rec.stop();
  let cancelled = false, spoke = !autoStop, vad, actx;
  rec.start();
  const timer = setTimeout(stop, 120000);
  listenOnce.stop = stop;
  listenOnce.cancel = () => { cancelled = true; stop(); };
  if (autoStop || onLevel) {
    actx = new AudioContext();
    const an = actx.createAnalyser(); an.fftSize = 2048;
    actx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize), t0 = Date.now();
    let noise = 0.008, quietSince = t0;
    vad = setInterval(() => {
      an.getFloatTimeDomainData(buf);
      let sum = 0; for (const v of buf) sum += v * v;
      const rms = Math.sqrt(sum / buf.length);
      onLevel?.(Math.min(1, rms * 12));
      if (!autoStop) return;
      if (Date.now() - t0 < 400) { noise = Math.max(noise, rms); return; } // ruido de fondo
      if (rms > Math.max(0.02, noise * 2.5)) { spoke = true; quietSince = Date.now(); }
      else if (spoke && Date.now() - quietSince > pause) stop();
      else if (!spoke && Date.now() - t0 > 12000) stop();
    }, 100);
  }
  await stopped;
  clearInterval(vad); actx?.close();
  if (cancelled || !spoke) {
    clearTimeout(timer); stream.getTracks().forEach((t) => t.stop());
    throw Object.assign(new Error(cancelled ? "Cancelado." : "No te oí."), { cancelled, silent: !cancelled });
  }
  onPhase?.("processing");
  clearTimeout(timer); stream.getTracks().forEach((t) => t.stop());
  const ctx = new AudioContext();
  const decoded = await ctx.decodeAudioData(await new Blob(chunks).arrayBuffer())
    .catch(() => { throw new Error("La grabación quedó vacía. Pulsa el micrófono, habla y luego pulsa ■."); })
    .finally(() => ctx.close());
  const off = new OfflineAudioContext(1, Math.ceil(decoded.duration * 16000), 16000);
  const src = off.createBufferSource(); src.buffer = decoded; src.connect(off.destination); src.start();
  const pcm = (await off.startRendering()).getChannelData(0);
  const buf = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const str = (o, t) => [...t].forEach((c, i) => buf.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); buf.setUint32(4, 36 + pcm.length * 2, true); str(8, "WAVEfmt "); buf.setUint32(16, 16, true);
  buf.setUint16(20, 1, true); buf.setUint16(22, 1, true); buf.setUint32(24, 16000, true); buf.setUint32(28, 32000, true);
  buf.setUint16(32, 2, true); buf.setUint16(34, 16, true); str(36, "data"); buf.setUint32(40, pcm.length * 2, true);
  pcm.forEach((v, i) => buf.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 0x7fff, true));
  let bin = ""; const bytes = new Uint8Array(buf.buffer);
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function recordAndTranscribe(onPhase, opts) {
  const { text } = await api("/api/transcribe", { audio: await recordWav(onPhase, opts) });
  if (!text) throw new Error("No se oyó nada. Prueba otra vez.");
  return text;
}

// auto: termina sola cuando dejas de hablar (conversación manos libres); si no, escucha hasta que pulsas parar
function listenOnce(onInterim, onPhase, { auto = false } = {}) {
  if (!SR && CFG.transcribe) return recordAndTranscribe(onPhase);
  return new Promise((resolve, reject) => {
    if (!SR) return reject(new Error("El dictado necesita GEMINI_API_KEY en .env. Mientras, escribe tu respuesta."));
    const rec = new SR();
    rec.lang = "en-US"; rec.interimResults = true; rec.maxAlternatives = 1; rec.continuous = !auto;
    let finalText = "";
    rec.onresult = (e) => {
      let interim = "";
      for (const r of e.results) (r.isFinal ? (finalText = r[0].transcript) : (interim += r[0].transcript));
      onInterim?.(finalText || interim);
    };
    rec.onerror = (e) => reject(new Error(e.error === "not-allowed" ? "Permite el micrófono para esta página." : e.error === "no-speech" ? "No se oyó nada. Prueba otra vez." : `Micrófono: ${e.error}`));
    rec.onend = () => resolve(finalText);
    rec.start();
    listenOnce.stop = () => { onPhase?.("processing"); rec.stop(); };
  });
}

// Un solo flujo de micrófono para todas las vistas: grabando (con reloj) → transcribiendo → listo.
// Mientras transcribe, el botón y los controles de `lock` quedan bloqueados para no perder la respuesta.
async function micFlow(btn, status, { onInterim, stopHTML = "■", lock = [], capture = listenOnce, busyText = "Transcribiendo tu voz… suele tardar unos segundos" } = {}) {
  if (btn.dataset.phase === "rec") return listenOnce.stop?.();
  if (btn.dataset.phase === "busy") return null;
  const idleHTML = btn.innerHTML, idleLabel = btn.getAttribute("aria-label");
  const say = (html, cls = "status muted") => { status.className = cls; status.innerHTML = html; };
  stopAudio();
  btn.dataset.phase = "rec"; btn.setAttribute("aria-pressed", "true"); btn.innerHTML = stopHTML;
  if (idleLabel) btn.setAttribute("aria-label", "Terminar grabación");
  const t0 = Date.now();
  const clock = () => { const sec = Math.floor((Date.now() - t0) / 1000); say(`<span class="rec-dot" aria-hidden="true"></span>Grabando ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")} · pulsa ■ cuando termines`); };
  clock(); const tick = setInterval(clock, 1000);
  const busy = () => {
    clearInterval(tick);
    btn.dataset.phase = "busy"; btn.disabled = true; btn.setAttribute("aria-busy", "true"); btn.setAttribute("aria-pressed", "false");
    btn.innerHTML = `<span class="spinner" aria-hidden="true"></span>`;
    if (idleLabel) btn.setAttribute("aria-label", "Procesando");
    lock.forEach((el) => el && (el.disabled = true));
    say(`<span class="spinner" aria-hidden="true"></span>${busyText}`);
  };
  try {
    const text = await capture(onInterim, (phase) => phase === "processing" && busy());
    say("");
    return text;
  } catch (e) {
    say(esc(e.message), "status error");
    return null;
  } finally {
    clearInterval(tick);
    btn.dataset.phase = ""; btn.disabled = false; btn.removeAttribute("aria-busy"); btn.setAttribute("aria-pressed", "false");
    btn.innerHTML = idleHTML;
    if (idleLabel) btn.setAttribute("aria-label", idleLabel);
    lock.forEach((el) => el && (el.disabled = false));
  }
}

const REDUCED = { gonna: "going to", wanna: "want to", gotta: "got to", kinda: "kind of", sorta: "sort of", dunno: "do not know", lemme: "let me", gimme: "give me", "y'know": "you know", "'cause": "because", cuz: "because", ya: "you", outta: "out of", lotta: "lot of", whaddaya: "what do you",
  "i'm": "i am", "you're": "you are", "we're": "we are", "they're": "they are", "it's": "it is", "that's": "that is", "don't": "do not", "can't": "can not", "won't": "will not", "i've": "i have", "i'll": "i will", "dont": "do not", "im": "i am" };
const words = (s) => s.toLowerCase().replace(/[’]/g, "'").replace(/[^a-z0-9'\s]/g, " ").split(/\s+/).filter(Boolean).map((w) => w.replace(/in'$/, "ing")).flatMap((w) => (REDUCED[w] || w).split(" ")); // workin' = working
// qué palabras del objetivo aparecen, en orden, en lo dicho (LCS)
function compare(target, said) {
  // cada palabra comparable recuerda de qué palabra visible del objetivo viene
  const shown = target.split(/\s+/).filter(Boolean), owner = [], a = [];
  shown.forEach((w, k) => words(w).forEach((x) => { a.push(x); owner.push(k); }));
  const b = words(said);
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
    dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const hit = new Array(a.length).fill(false);
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) { hit[i] = true; i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++;
  }
  const ok = shown.map((_, k) => owner.every((o, i) => o !== k || hit[i]));
  const html = shown.map((w, k) => `<span class="${ok[k] ? "w-ok" : "w-miss"}">${esc(w)}</span>`).join(" ");
  return { pct: a.length ? Math.round((100 * hit.filter(Boolean).length) / a.length) : 0, html };
}

// repetición espaciada (Leitner)
const BOX_DAYS = [0, 1, 3, 7, 14, 30];
function addCard(front, back, note = "") {
  if (S.deck.some((c) => c.front === front)) return;
  S.deck.push({ front, back, note, box: 0, due: today() });
}
const dueCards = () => S.deck.filter((c) => c.due <= today());

// ---------- ejercicios guardados: se preparan con conexión y se usan cuando no hay IA ----------
// el ejercicio nuevo se pinta en #ex, que puede quedar fuera de la vista: se lleva ahí y se enfoca su título
function showEx() {
  const h = $("#ex h2");
  if (!h) return;
  h.tabIndex = -1; h.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" }); h.focus({ preventScroll: true });
}
// S.stock = { listen: [{ week, x }], read: [{ week, x }] }, como mucho 4 de cada tipo
function fromStock(kind, e, week) {
  if (!["offline", "quota"].includes(e.code)) return null;
  const list = S.stock?.[kind] || [], i = Math.max(list.findIndex((it) => it.week === week), list.length ? 0 : -1);
  if (i < 0) return null;
  const [it] = list.splice(i, 1); save();
  return it.x;
}
// ---------- Dev Coach: la semana activa decide la situación de inglés del día ----------
let DC = null; // devcoach-link.json (solo en el Mac); null = temas tech por defecto
const dcReady = post("/api/devcoach", {}).then((d) => { DC = d?.link || null; }).catch(() => {});
const daysTo = (d) => (d ? Math.round((Date.parse(d) - Date.parse(new Date().toLocaleDateString("sv"))) / 864e5) : null);
const DEFAULT_SIT = [
  { scenario: "A remote daily standup: explain what you did yesterday, what you will do today and what is blocking you", listen: "a remote dev team's daily standup", label: "Standup" },
  { scenario: "A code review call: explain your pull request and answer a colleague's questions about it", listen: "two developers discussing a pull request", label: "Code review" },
  { scenario: "A technical interview for a junior web developer job: talk about yourself and a project you built", listen: "a hiring manager interviewing a junior developer", label: "Entrevista técnica" },
];
function situation() {
  const left = daysTo(DC?.offer?.interviewDate);
  if (DC && left != null && left >= 0 && left <= 7)
    return { scenario: `A technical job interview in English for "${DC.offer.title}". Ask me these questions one by one: ${DC.interview.join(" | ")}`,
      listen: `a technical interview for a ${DC.offer.title} role about ${DC.theme}`, label: `Simulacro de entrevista · ${DC.offer.title}` };
  if (DC) return { scenario: `A remote standup: explain your progress this week on ${DC.theme} (${DC.topics})`,
    listen: `a remote dev team discussing ${DC.theme}`, label: `Standup sobre ${DC.theme}` };
  return DEFAULT_SIT[dayIndex() % DEFAULT_SIT.length];
}
// una petición por tipo al abrir la app, solo si faltan ejercicios de la semana actual
async function refillStock() {
  if (!navigator.onLine) return;
  S.stock = { listen: [], read: [], ...(S.stock || {}) };
  const add = async (kind, week, body) => {
    if (S.stock[kind].filter((it) => it.week === week).length >= 2) return;
    const x = await api(kind === "listen" ? "/api/listening" : "/api/reading", body, { silent: true });
    S.stock[kind] = [...S.stock[kind], { week, x }].slice(-4); save();
  };
  try {
    const w = WEEKS[currentWeek()];
    await dcReady;
    await add("listen", currentWeek(), { topic: situation().listen, grammar: w.grammar, level: w.level });
    if (S.rw) { const r = WEEKS[rwWeek()]; await add("read", rwWeek(), { topic: r.listen, grammar: r.grammar, level: rwLevel() }); }
  } catch {} // sin IA ahora: se intenta la próxima vez
}
setTimeout(refillStock, 20000);

// ---------- vistas ----------
const views = { today: hoy, practice: practiceView, examen: examenView, plan, talk, listen, shadow, review, test, free, settings, exam, read, rwtest };
// vistas que cuelgan de una sección de la barra
const PARENT = { plan: "practice", talk: "practice", listen: "practice", shadow: "practice", review: "practice", free: "practice", exam: "examen", read: "examen", rwtest: "examen", test: "examen" };
function go(name) {
  document.querySelectorAll("nav button").forEach((b) => b.toggleAttribute("aria-current", false));
  document.querySelector(`nav button[data-view="${PARENT[name] || name}"]`).setAttribute("aria-current", "page");
  stopAudio(); listenOnce.cancel?.(); // no dejar el micrófono abierto al cambiar de sección
  onTaskDone = null;
  $("#view").classList.toggle("wide", name === "today");
  views[name]($("#view"));
  sideStats();
  $("#view").focus();
  location.hash = name;
}
document.querySelectorAll("nav button").forEach((b) => b.addEventListener("click", () => go(b.dataset.view)));

function weekProgress(w) {
  let done = 0;
  for (let d = (w - off()) * 7; d < (w - off()) * 7 + 7; d++) done += Object.keys(S.days[`d${d}`] || {}).length;
  return Math.round((100 * done) / (7 * DAILY.length));
}

// ---------- sesión de hoy ----------
// minutos por tarea según el tiempo diario elegido; el orden es el óptimo: calentar la boca,
// entrenar el oído, aplicar en conversación y fijar con repaso espaciado
const PLANS = {
  30: { shadow: 5, listen: 10, talk: 10, review: 5 },
  45: { shadow: 10, listen: 15, talk: 15, review: 5 },
  60: { shadow: 10, listen: 20, talk: 25, review: 5 },
};
const WHY = {
  shadow: "Calienta la boca y el oído imitando frases de la semana",
  listen: "Un audio nuevo: preguntas + dictado (con 60 min, haz también uno con audio real)",
  talk: "Conversación por voz con el escenario de la semana, y evalúala",
  review: "Repasa las tarjetas que tocan hoy",
};
const VIEW = { shadow: "shadow", listen: "listen", talk: "talk", review: "review" };
// recomendado según el test de nivel: cuanto más lejos de B2, más tiempo
const recommended = () => ({ A1: 60, A2: 60, B1: 45 }[S.placement?.overall_cefr?.replace("+", "")] || 45);
const dailyMin = () => (PLANS[S.minutes] ? S.minutes : recommended());
// plan que se ajusta solo: con 14 días de resultados, 5 min pasan de tu habilidad más fuerte a la más floja
const recentAvg = (log, val) => {
  const from = Date.parse(today()) - 14 * 864e5, v = log.filter((e) => Date.parse(e.date) >= from).map(val);
  return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
};
const SKILLS = [
  { id: "talk", label: "Conversación", avg: () => recentAvg(S.sessions, (e) => e.score) },
  { id: "listen", label: "Escucha", avg: () => recentAvg(S.listenLog, (e) => e.pct) },
  { id: "shadow", label: "Pronunciación", avg: () => recentAvg(S.pronLog, (e) => e.score) },
];
// ---------- plan aparte de lectura y escritura ----------
// el plan principal (habla y escucha) no cambia; este tiene su propio test, semana y nivel: S.rw = { start, weekOffset, placement }
const RW_PER_WEEK = 3; // sesiones de lectura + escritura por semana
const rwDays = () => Math.max(0, Math.floor((Date.parse(today()) - Date.parse(S.rw.start)) / 864e5));
const rwWeek = () => Math.min(11, Math.floor(rwDays() / 7) + (S.rw.weekOffset || 0));
const rwLevel = () => (S.writeLog || []).filter((e) => e.rw).at(-1)?.cefr || S.rw?.placement?.level || WEEKS[rwWeek()].level;
// escritos entregados en la semana actual del plan de lectura y escritura
function rwWeekSessions() {
  const from = Date.parse(S.rw.start) + Math.floor(rwDays() / 7) * 7 * 864e5;
  return (S.writeLog || []).filter((e) => e.rw && Date.parse(e.date) >= from).length;
}
// el módulo (con su propio test y plan) siempre está en el menú, salvo que lo desactives en Ajustes
const rwVisible = () => (S.readingMode || "auto") !== "off";
// recomendación de hacer el test de lectura y escritura (solo si aún no tienes ese plan)
function readingNeed() {
  const mode = S.readingMode || "auto";
  if (mode === "off" || S.rw) return null;
  if (mode === "on") return "Lo tienes activado en Ajustes.";
  const ex = S.exams?.at(-1), from = Date.parse(today()) - 14 * 864e5;
  if (ex?.vocabulary != null && ex.vocabulary < 3) return `En tu último simulacro sacaste ${ex.vocabulary}/5 en vocabulario: leer es la forma más rápida de ampliarlo.`;
  if (ex?.grammar != null && ex.grammar < 3) return `En tu último simulacro sacaste ${ex.grammar}/5 en gramática: ver las estructuras escritas ayuda a fijarlas.`;
  const L = S.listenLog.filter((e) => Date.parse(e.date) >= from);
  const avg = L.length ? Math.round(L.reduce((a, e) => a + e.pct, 0) / L.length) : null;
  if (L.length >= 3 && avg < 60) return `Tu escucha media es ${avg}%: leer textos del mismo nivel te da el vocabulario que luego reconoces al oído.`;
  if (/A1|A2/.test(S.placement?.overall_cefr || "")) return `Tu test de nivel dio ${S.placement.overall_cefr}: leer te ayuda a construir la base de vocabulario y gramática.`;
  return null;
}
function adapt() {
  if (S.adapt === false) return null;
  const have = SKILLS.map((k) => ({ ...k, avg: k.avg() })).filter((k) => k.avg != null).sort((a, b) => a.avg - b.avg);
  const weak = have[0], strong = have.at(-1);
  // hace falta comparar al menos dos habilidades y una diferencia clara (10 puntos)
  if (have.length < 2 || strong.avg - weak.avg < 10 || PLANS[dailyMin()][strong.id] - 5 < 5) return null;
  return { weak, strong };
}
const daily = () => {
  const a = adapt();
  return DAILY.map((t) => ({ ...t, min: PLANS[dailyMin()][t.id] + (a ? (t.id === a.weak.id ? 5 : t.id === a.strong.id ? -5 : 0) : 0) }));
};
const dayDone = (k) => DAILY.every((t) => S.days[k]?.[t.id]);
function streak() {
  let n = 0, d = dayIndex();
  if (!dayDone(`d${d}`)) d--; // hoy aún cuenta si no has terminado
  while (d >= 0 && dayDone(`d${d}`)) { n++; d--; }
  return n;
}
// fila de «Hoy» para lectura y escritura: tu sesión del plan aparte, o la recomendación de hacer su test
function rwTodayHTML(done) {
  if ((S.readingMode || "auto") === "off") return "";
  if (S.rw) {
    const n = rwWeekSessions(), done2 = !!done.write;
    if (n >= RW_PER_WEEK && !done2) return ""; // semana ya cumplida
    return `<div class="extra-task${done2 ? " t-done" : ""}"><span class="t-body"><strong>Lectura y escritura</strong> · 20 min · plan aparte<br>
      <span class="muted">Semana ${rwWeek() + 1} de 12 · ${n} de ${RW_PER_WEEK} sesiones esta semana · nivel ${esc(rwLevel())}</span></span>
      ${done2 ? `<span class="muted">Hecho</span>` : `<button class="secondary" data-go="read">${done.read ? "Escribir" : "Empezar"}</button>`}</div>`;
  }
  const why = readingNeed();
  return why ? `<div class="extra-task"><span class="t-body"><strong>Test de lectura y escritura</strong> · 15 min · recomendado<br><span class="muted">${esc(why)}</span></span>
    <button class="secondary" data-go="rwtest">Hacer el test</button></div>` : "";
}
function todayHTML() {
  const done = S.days[dayKey()] || {}, tasks = daily(), next = tasks.find((t) => !done[t.id]);
  const left = tasks.filter((t) => !done[t.id]).reduce((a, t) => a + t.min, 0);
  const wkStart = Math.floor(dayIndex() / 7) * 7, missed = [];
  for (let d = wkStart; d < dayIndex(); d++) if (!dayDone(`d${d}`)) missed.push(d - wkStart + 1);
  const n = streak();
  return `<section class="card" id="today">
    <h2>Hoy · día ${dayIndex() + 1} de 84</h2>
    <p class="muted">${next ? `Te quedan unos <strong>${left} min</strong>. Hazlo en este orden:` : "¡Sesión de hoy completa! Mañana sigue."}
      ${n > 1 ? ` · ${ICON.flame} ${n} días seguidos` : ""}</p>
    <ol class="today">${tasks.map((t) => `<li class="${done[t.id] ? "t-done" : t === next ? "t-next" : ""}">
      <span class="t-check" aria-hidden="true">${done[t.id] ? "✓" : ""}</span>
      <span class="t-body"><strong>${t.label}</strong> · ${t.min} min<br><span class="muted">${WHY[t.id]}</span></span>
      ${done[t.id] ? `<span class="muted">Hecho</span>` : `<button class="${t === next ? "primary" : "secondary"}" data-go="${VIEW[t.id]}">${t === next ? "Empezar" : "Ir"}</button>`}
    </li>`).join("")}</ol>
    ${rwTodayHTML(done)}
    ${(() => { const sum = weekSummary(S); return [0, 1].includes(new Date().getDay()) && sum.practiced
      ? `<p class="muted">Tu semana: ${esc(summaryText(sum))} <a href="#plan" data-go-sum>Ver resumen →</a></p>` : ""; })()}
    ${(() => { const a = adapt(); return a ? `<p class="adapt">${ICON.target} <span>Ajustado a tus resultados de los últimos 14 días: <strong>+5 min de ${a.weak.label}</strong> (media ${a.weak.avg}) y 5 min menos de ${a.strong.label} (${a.strong.avg}). Se puede desactivar en Ajustes.</span></p>` : ""; })()}
    ${currentWeek() >= 9 ? `<p class="muted">Recta final: haz el <a href="#exam" data-go-exam>Simulacro B2</a> una vez por semana para ver si ya llegas.</p>` : ""}
    ${missed.length ? `<p class="status error">Esta semana te faltó completar el día ${missed.join(", ")}. Para no retrasarte, haz hoy una tarea extra (la conversación es la que más cuenta) o recupera el fin de semana.</p>` : ""}
    <p class="muted">¿Te sobra tiempo? <a href="#free" data-go-free>Ideas de series y podcasts para tu nivel →</a></p>
    <p class="muted" style="margin-top:8px">Cada tarea se marca sola al terminarla. Tiempo diario:
      ${[30, 45, 60].map((m) => `<button class="secondary${m === dailyMin() ? " t-sel" : ""}" data-min="${m}" aria-pressed="${m === dailyMin()}">${m} min${m === recommended() ? " (recomendado)" : ""}</button>`).join(" ")}</p>
  </section>`;
}

// ---------- tiempo libre con inglés real ----------
const SEARCH = {
  podcast: (q) => `https://podcasts.apple.com/search?term=${encodeURIComponent(q)}`,
  youtube: (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
  watch: (q) => `https://www.google.com/search?q=${encodeURIComponent(q + " dónde ver")}`,
};
const weekFree = () => { const s0 = Math.floor(dayIndex() / 7) * 7; let m = 0; for (let d = s0; d < s0 + 7; d++) m += S.free?.[`d${d}`] || 0; return m; };
// nivel actual: la última evaluación oral, si no el test de nivel, si no el de la semana
const myLevel = () => S.sessions.at(-1)?.cefr || S.placement?.overall_cefr || WEEKS[currentWeek()].level;
const rank = (l) => (/C|B2/.test(l) && !/B1/.test(l) ? 2 : /B1-B2|B1\+/.test(l) ? 1.5 : 1);
const group = (k) => (/Podcast/.test(k) ? "podcast" : /YouTube/.test(k) ? "youtube" : "watch");
// ---------- Hoy: la sesión del día con el paso actual ya montado ----------
const STEP_SUB = { listen: "Audio del día y dictado", shadow: "Frases de la semana", talk: "Conversación por voz", review: "Tarjetas pendientes" };
function hoyStrip() {
  const n = streak(), o = DC?.offer, left = daysTo(o?.interviewDate);
  return `<header class="hoy-strip"><span>${DC ? `Desde Dev Coach: semana de ${esc(DC.theme)}` : "Sin Dev Coach: temas de trabajo tech"}</span>
    ${o ? `<span class="dim">${esc(o.title)}</span>` : ""}<span class="dim end">Racha ${n} ${n === 1 ? "día" : "días"}</span>
    ${left != null && left >= 0 ? `<span class="hoy-pill">${left === 0 ? "Entrevista hoy" : `Entrevista en ${left} ${left === 1 ? "día" : "días"}`}</span>` : ""}</header>`;
}
function hoySide(cur) {
  const done = S.days[dayKey()] || {}, tasks = daily(), min = tasks.reduce((a, t) => a + t.min, 0), doneMin = tasks.filter((t) => done[t.id]).reduce((a, t) => a + t.min, 0);
  const lvl = myLevel(), pct = Math.round(((rank(lvl) - 1) / 1) * 100);
  // sin test ni evaluaciones no se da ningún nivel por hecho
  const level = !S.placement && !S.sessions.length
    ? `<div class="hoy-level"><span class="dim">Tu nivel</span><span class="lv">¿?</span>
      <span class="dim">Aún no lo has medido. El test dura 10 minutos y te pone en la semana que te corresponde.</span>
      <button class="primary" data-go-test>Hacer el test de nivel</button></div>`
    : `<div class="hoy-level"><span class="dim">Tu nivel</span><span class="lv">${esc(lvl)}</span>
      <span class="hoy-bar" role="img" aria-label="Camino a B2: ${pct} de 100"><i style="width:${Math.max(4, pct)}%"></i></span><span class="dim">${pct >= 100 ? "Ya estás en B2: a consolidarlo" : "Meta: B2"} · semana ${currentWeek() + 1} de 12</span>
      <button class="link" data-go-test style="color:inherit;text-align:left">${S.placement ? `Test: ${esc(S.placement.overall_cefr)} · repetirlo` : "Hacer el test de nivel"}</button></div>`;
  return `${level}
    <div class="hoy-side-h"><strong>Hoy</strong><span class="muted small">${doneMin} de ${min}′</span></div>
    <ol class="hoy-steps">${tasks.map((t, i) => `<li class="${done[t.id] ? "done" : t.id === cur ? "now" : ""}"><button data-step="${t.id}" ${t.id === cur ? 'aria-current="step"' : ""}>
      <span class="n" aria-hidden="true">${done[t.id] ? "✓" : i + 1}</span><span class="b"><strong>${t.label}</strong><span>${STEP_SUB[t.id] || ""}</span></span><span class="m">${t.min}′</span></button></li>`).join("")}</ol>`;
}
async function hoy(el, pick) {
  await dcReady;
  const done = S.days[dayKey()] || {}, tasks = daily(), cur = pick || tasks.find((t) => !done[t.id])?.id, sit = situation();
  selWeek = currentWeek();
  el.innerHTML = `<div class="hoy">${hoyStrip()}<div class="hoy-grid"><section class="hoy-side" aria-label="Sesión de hoy" id="hoy-side">${hoySide(cur)}</section>
    <div class="hoy-main"><section class="hoy-sit"><span class="muted small">Situación de hoy</span><h2>${esc(sit.label)}</h2>
      <p class="muted">La escucha y la conversación de hoy van de esto. La gramática es la de tu semana B2: <span lang="en">${esc(WEEKS[currentWeek()].grammar)}</span>.</p></section>
      <div id="today-step"></div></div></div></div>`;
  const wire = () => {
    el.querySelectorAll("[data-step]").forEach((b) => b.onclick = () => hoy(el, b.dataset.step));
    el.querySelectorAll("[data-go-test]").forEach((b) => b.onclick = () => go("test"));
  };
  wire();
  onTaskDone = () => { $("#hoy-side").innerHTML = hoySide(cur); wire(); };
  const box = $("#today-step");
  if (cur) views[cur](box, { auto: true });
  else box.innerHTML = `<section class="card"><h2>Sesión de hoy completa</h2><p>Racha de ${streak()} ${streak() === 1 ? "día" : "días"}. Mañana, más inglés de la semana ${currentWeek() + 1}.</p>
    <div class="row"><button class="secondary" id="hoy-more">Ir a Practicar</button></div></section>`;
  $("#hoy-more")?.addEventListener("click", () => go("practice"));
}
const hub = (el, title, intro, items) => {
  el.innerHTML = `<section class="card"><h2>${title}</h2><p class="muted">${intro}</p>
    <div class="hub">${items.filter(Boolean).map(([id, t, d]) => `<button data-hub="${id}"><strong>${t}</strong><span>${d}</span></button>`).join("")}</div></section>`;
  el.querySelectorAll("[data-hub]").forEach((b) => b.onclick = () => go(b.dataset.hub));
};
function practiceView(el) { hub(el, "Practicar", "Todo lo de la sesión, por separado y cuando quieras. Lo que hagas aquí también cuenta para «Hoy».", [
  ["talk", "Conversación", "Role-play por voz con corrección"], ["listen", "Escucha", "Audio nuevo, preguntas y dictado"], ["shadow", "Shadowing", "Repite frases y mide tu pronunciación"],
  ["review", "Repaso", "Tus tarjetas, espaciadas"], ["free", "Tiempo libre", "Series, podcasts y lecturas para tu nivel"], ["plan", "Plan y progreso", "Las 12 semanas y tu evolución"]]); }
function examenView(el) { hub(el, "Examen", "Simulacros y tests para medir dónde estás.", [
  ["exam", "Examen B2", "Simulacro completo con nota"], rwVisible() && ["read", "Lectura y escritura", "Tu plan aparte de lectura y escritura"],
  ["rwtest", "Test de lectura y escritura", "15 minutos para saber si lo necesitas"], ["test", "Test de nivel", "Speaking y listening, para ajustar el plan"]]); }

function freeHTML() {
  const lvl = myLevel(), r = rank(lvl), fit = (x) => Math.abs(rank(x.level) - r);
  const sorted = [...EXTRA].sort((a, b) => fit(a) - fit(b));
  // lo más adecuado a tu nivel: un podcast, un canal y una serie
  const picks = ["podcast", "youtube", "watch"].map((g) => sorted.find((x) => group(x.kind) === g));
  const item = (x) => `<li><a href="${SEARCH[x.search](x.name)}" target="_blank" rel="noopener"><strong lang="en">${esc(x.name)}</strong></a>
    <span class="muted">· ${esc(x.kind)} · ${esc(x.level)}</span><br>${esc(x.why)}</li>`;
  return `<section class="card" id="free">
    <h2>En tu tiempo libre</h2>
    <p class="muted">Suma inglés americano real: en el coche, cocinando o antes de dormir. Con subtítulos <strong>en inglés</strong>, nunca en español. Meta: 15-30 min al día. Todo está elegido por tener lenguaje limpio y sin contenido sexual; en podcasts, sáltate los episodios marcados «E» (explícito).</p>
    <h3>Recomendado para tu nivel ahora (${esc(lvl)})</h3>
    <ul class="clean extra">${picks.map(item).join("")}</ul>
    <p class="muted">Cambia según tus evaluaciones: cuando subas de nivel, aquí aparecerá algo más exigente.</p>
    <p>Esta semana: <strong>${weekFree()} min</strong> ·
      <button class="secondary" data-free="15">+15 min hoy</button> <button class="secondary" data-free="30">+30 min hoy</button></p>
    <details><summary>Ver todas las opciones</summary><ul class="clean extra">${sorted.map(item).join("")}</ul></details>
  </section>`;
}
function reminderHTML() {
  const r = S.reminder || {};
  return `<section class="card">
    <h2>Recordatorio diario</h2>
    <p class="muted">Un aviso del Mac a tu hora si aún no has hecho la sesión del día. Con el recordatorio activo, cerrar la ventana deja B2 Coach en segundo plano; ⌘Q la cierra del todo.</p>
    <div class="row">
      <label class="row"><input type="checkbox" id="rem-on" ${r.on ? "checked" : ""}> Avisarme a las</label>
      <input type="time" id="rem-time" value="${esc(r.time || "19:00")}" style="width:auto">
    </div>
    <label class="row" style="margin-top:8px"><input type="checkbox" id="rem-login" ${r.atLogin ? "checked" : ""} ${r.on ? "" : "disabled"}> Abrir B2 Coach en segundo plano al encender el Mac (para que el aviso llegue aunque no la abras)</label>
    <p class="status" id="rem-st" role="status"></p>
  </section>`;
}

let planTab = "weeks"; // pestaña abierta en Plan: weeks | progress | week
function plan(el) {
  const w = WEEKS[selWeek];
  const avg = S.sessions.slice(-3);
  const TABS = [["weeks", "Plan de 12 semanas"], ["progress", "Progreso"], ["week", `Semana ${selWeek + 1}`]];
  const panel = (id) => `role="tabpanel" id="tp-${id}" aria-labelledby="tab-${id}" tabindex="0" ${planTab === id ? "" : "hidden"}`;
  el.innerHTML = `
    <div class="tabs" role="tablist" aria-label="Plan">${TABS.map(([id, label]) =>
      `<button role="tab" id="tab-${id}" aria-controls="tp-${id}" aria-selected="${planTab === id}" tabindex="${planTab === id ? 0 : -1}" data-tab="${id}">${esc(label)}</button>`).join("")}</div>
    <section class="card" ${panel("weeks")}>
      <h2>Tu plan de 12 semanas</h2>
      <p class="muted">Semana ${currentWeek() + 1} de 12 · ${dailyMin()} minutos al día: ${daily().map((t) => `${t.label} ${t.min}′`).join(" · ")}.</p>
      ${S.placement ? `<p>Test de nivel (${esc(S.placement.date)}): <strong>${esc(S.placement.overall_cefr)}</strong> → empezaste en la semana ${off() + 1}.</p>`
        : `<p><button class="primary" id="gotest">Haz el test de nivel (10 min)</button> <span class="muted">para empezar en la semana que te corresponde.</span></p>`}
      ${avg.length ? `<p>Últimas evaluaciones orales: ${avg.map((s) => `<strong>${esc(s.cefr)}</strong> (${s.score})`).join(", ")}</p>` : ""}
      <div class="weeks">${WEEKS.map((wk, i) => `
        <button class="week" data-w="${i}" aria-pressed="${i === selWeek}">
          <strong>Semana ${i + 1}</strong><br><span class="muted">${esc(wk.theme)}</span>
          <div class="bar" aria-hidden="true"><span style="width:${weekProgress(i)}%"></span></div>
          <span class="visually-hidden" style="position:absolute;left:-9999px">${weekProgress(i)}% hecho</span>
        </button>`).join("")}</div>
      <p class="muted" style="margin-top:12px">Pulsa una semana para ver su contenido y su registro diario.</p>
    </section>
    <div ${panel("progress")}>${summaryHTML()}${progressHTML()}</div>
    <section class="card" ${panel("week")}>
      <h2>Semana ${selWeek + 1}: ${esc(w.theme)}</h2>
      <p><strong>Gramática:</strong> <span lang="en">${esc(w.grammar)}</span> · <strong>Nivel objetivo:</strong> ${w.level}</p>
      <p><strong>Role-plays:</strong></p><ul class="clean">${w.scenarios.map((s) => `<li lang="en">${esc(s)}</li>`).join("")}</ul>
      <p><strong>Escucha:</strong> <span lang="en">${esc(w.listen)}</span></p>
      <h3>Registro diario</h3>
      <div class="table-wrap"><table><thead><tr><th scope="col">Tarea</th>${[1,2,3,4,5,6,7].map((d) => `<th scope="col">D${d}</th>`).join("")}</tr></thead><tbody>
      ${DAILY.map((t) => `<tr><th scope="row">${t.label}</th>${[0,1,2,3,4,5,6].map((d) => {
        const k = `d${(selWeek - off()) * 7 + d}`;
        return `<td><input type="checkbox" data-k="${k}" data-t="${t.id}" ${S.days[k]?.[t.id] ? "checked" : ""} aria-label="${t.label}, día ${d + 1}"></td>`;
      }).join("")}</tr>`).join("")}
      </tbody></table></div>
    </section>`;
  $("#gotest")?.addEventListener("click", () => go("test"));
  const wireToday = () => {
    el.querySelectorAll("#today [data-go]").forEach((b) => b.onclick = () => go(b.dataset.go));
    el.querySelector("#today [data-go-free]")?.addEventListener("click", (e) => { e.preventDefault(); go("free"); });
    el.querySelector("#today [data-go-exam]")?.addEventListener("click", (e) => { e.preventDefault(); go("exam"); });
    el.querySelector("#today [data-go-sum]")?.addEventListener("click", (e) => { e.preventDefault(); planTab = "progress"; plan(el); $("#tab-progress").focus(); });
    el.querySelectorAll("#today [data-min]").forEach((b) => b.onclick = () => { S.minutes = +b.dataset.min; save(); plan(el); $("#today [data-min='" + S.minutes + "']")?.focus(); });
  };
  wireToday();
  wireProgress(el);
  el.querySelectorAll(".week").forEach((b) => b.onclick = () => { selWeek = +b.dataset.w; planTab = "week"; plan(el); $("#tab-week").focus(); });
  // pestañas accesibles: clic o flechas ← →
  const tabs = [...el.querySelectorAll("[role=tab]")];
  const pick = (t) => {
    planTab = t.dataset.tab;
    tabs.forEach((x) => { const on = x === t; x.setAttribute("aria-selected", on); x.tabIndex = on ? 0 : -1; $("#tp-" + x.dataset.tab).hidden = !on; });
    t.focus();
  };
  tabs.forEach((t, i) => {
    t.onclick = () => pick(t);
    t.onkeydown = (e) => {
      const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (d) { e.preventDefault(); pick(tabs[(i + d + tabs.length) % tabs.length]); }
      else if (e.key === "Home") { e.preventDefault(); pick(tabs[0]); } else if (e.key === "End") { e.preventDefault(); pick(tabs.at(-1)); }
    };
  });
  el.querySelectorAll("input[type=checkbox]").forEach((c) => c.onchange = () => {
    S.days[c.dataset.k] = { ...(S.days[c.dataset.k] || {}) };
    if (c.checked) S.days[c.dataset.k][c.dataset.t] = true; else delete S.days[c.dataset.k][c.dataset.t];
    save();
  });
}


// ---------- Tiempo libre (pestaña propia) ----------
function free(el) {
  el.innerHTML = freeHTML();
  el.querySelectorAll("[data-free]").forEach((b) => b.onclick = () => {
    S.free = { ...(S.free || {}), [dayKey()]: (S.free?.[dayKey()] || 0) + +b.dataset.free }; save();
    free(el); $(`#free [data-free="${b.dataset.free}"]`)?.focus();
  });
}

// ---------- Ajustes: inicio, voz, recordatorio y copia de seguridad ----------
// ---------- Ajustes → conexión con tu cuenta (solo Mac): Claude o Gemini, como lpm, sin claves de API ----------
async function accCard(box) {
  let r;
  try { r = await post("/api/accounts", {}); } catch (e) { box.innerHTML = `<h2>Conexión con tu cuenta</h2><p class="status error">${esc(e.message)}</p>`; return; }
  box.innerHTML = `<h2>Conexión con tu cuenta</h2>
    <p class="muted">Como lpm: B2 Coach usa los programas oficiales con la sesión que inicias una vez. Claude gasta el cupo de tu plan Pro o Max; Gemini, el de tu cuenta de Google. No cobran por API.
      Si la elegida falla o se queda sin cupo, contesta la otra y después tu clave de Gemini${r.geminiKey ? " (guardada)" : ""}. La corrección de pronunciación escucha tu audio, así que esa sigue usando la clave de Gemini.</p>
    <fieldset class="acc"><legend>Conexión principal</legend>
    ${r.accounts.map((a) => { const v = a.id === "claude" ? "claude" : "gemini"; return `<div class="prov">
      <label class="radio"><input type="radio" name="ai-first" value="${v}" ${r.first === v ? "checked" : ""} ${a.found ? "" : "disabled"}> <strong>${esc(a.label)}</strong></label>
      <span class="muted">${a.found ? (a.on ? "instalado" : "desactivado en el .env") : "no instalado"}</span>
      <div class="row"><button class="secondary" data-login="${a.id}">${a.found ? "Iniciar sesión…" : "Instalar e iniciar sesión…"}</button>${a.on ? `<button class="secondary" data-test="${a.id}">Probar</button>` : ""}</div>
      <p class="status" id="acc-${a.id}" role="status"></p></div>`; }).join("")}
    </fieldset>
    <p class="muted">«Iniciar sesión» abre Terminal: en Claude se abre el inicio de sesión; en Gemini se abre Antigravity: inicia sesión con tu cuenta de Google. Luego vuelve y pulsa «Probar».</p>`;
  const st = (id, cls, html) => { const e = $(`#acc-${id}`, box); e.className = `status ${cls}`; e.innerHTML = html; };
  box.querySelectorAll('input[name="ai-first"]').forEach((i) => (i.onchange = async () => {
    await post("/api/accounts", { first: i.value }); toast(`Conexión principal: ${i.value === "claude" ? "Claude" : "Gemini"}.`);
  }));
  box.querySelectorAll("[data-login]").forEach((b) => (b.onclick = async () => {
    const id = b.dataset.login;
    try { await post("/api/accounts", { login: id }); st(id, "muted", "Terminal abierto: inicia sesión ahí y luego pulsa «Probar» (o vuelve a abrir Ajustes si lo acabas de instalar)."); }
    catch (e) { st(id, "error", esc(e.message)); }
  }));
  box.querySelectorAll("[data-test]").forEach((b) => (b.onclick = async () => {
    const id = b.dataset.test; st(id, "muted", `<span class="spinner" aria-hidden="true"></span>Probando…`);
    try { await post("/api/accounts", { test: id }); st(id, "good", "Funciona."); } catch (e) { st(id, "error", esc(e.message)); }
  }));
}
// ---------- Ajustes en pestañas: General · IA · Consumo de IA · Datos ----------
let setTab = "general";
const SET_TABS = [["general", "General"], ["ai", "IA"], ["usage", "Consumo de IA"], ["data", "Datos"]];
// reparte las tarjetas ya pintadas por su título (así cada tarjeta sigue siendo la misma, con sus eventos)
function settingsTabs(el) {
  const tabOf = (h) => (/Proveedores|Conexión|Clave de Gemini/.test(h) ? "ai" : /Copia|Reiniciar/.test(h) ? "data" : "general");
  const cards = [...el.children];
  el.innerHTML = `<div class="tabs" role="tablist" aria-label="Ajustes">${SET_TABS.map(([id, label]) =>
    `<button role="tab" id="tab-s-${id}" aria-controls="tp-s-${id}" aria-selected="${setTab === id}" tabindex="${setTab === id ? 0 : -1}" data-tab="${id}">${label}</button>`).join("")}</div>
    ${SET_TABS.map(([id]) => `<div role="tabpanel" id="tp-s-${id}" aria-labelledby="tab-s-${id}" tabindex="0" ${setTab === id ? "" : "hidden"}></div>`).join("")}`;
  cards.forEach((c) => $(`#tp-s-${tabOf(c.querySelector("h2")?.textContent || "")}`, el).append(c));
  $("#tp-s-usage", el).innerHTML = `<section class="card" id="usage-card"><h2>Consumo de IA</h2><p class="muted">Cargando…</p></section>`;
  const tabs = [...el.querySelectorAll("[role=tab]")];
  const pick = (t) => {
    setTab = t.dataset.tab;
    tabs.forEach((x) => { const on = x === t; x.setAttribute("aria-selected", on); x.tabIndex = on ? 0 : -1; $(`#tp-s-${x.dataset.tab}`, el).hidden = !on; });
    if (setTab === "usage") usageCard($("#usage-card", el));
    t.focus();
  };
  tabs.forEach((t, i) => {
    t.onclick = () => pick(t);
    t.onkeydown = (e) => {
      const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (d) { e.preventDefault(); pick(tabs[(i + d + tabs.length) % tabs.length]); }
      else if (e.key === "Home") { e.preventDefault(); pick(tabs[0]); } else if (e.key === "End") { e.preventDefault(); pick(tabs.at(-1)); }
    };
  });
  if (setTab === "usage") usageCard($("#usage-card", el));
}

// ---------- Consumo de IA: qué proveedor y modelo contestó, tokens, tiempo y fallos (para decidir mejoras) ----------
const USE_FN = {
  "/api/quiz": "Preguntas de teoría", "/api/theory/grade": "Corrección de teoría", "/api/exercise": "Ejercicio de código", "/api/code/review": "Code review",
  "/api/interview/grade": "Nota de la entrevista", "/api/diagnose": "Diagnóstico", "/api/job": "Análisis de oferta", "/api/project/review": "Revisión del proyecto",
  "/api/plan": "Plan a medida", "/api/transcribe": "Dictado", "/api/chat": "Conversación / entrevista", "/api/feedback": "Corrección de la conversación",
  "/api/listening": "Escuchar", "/api/placement": "Test de nivel", "/api/reading": "Lectura", "/api/writing": "Escritura", "/api/exam": "Simulacro",
  "/api/exam/grade": "Nota del simulacro", "/api/pronounce": "Pronunciación", app: "Otras",
};
let useDays = 7;
const num = (x) => Math.round(x || 0).toLocaleString("es");
const secs = (ms) => (ms >= 10000 ? `${Math.round(ms / 1000)} s` : `${(ms / 1000).toFixed(1).replace(".", ",")} s`);
async function usageCard(box) {
  let r;
  try { r = await post("/api/usage", { days: useDays }); }
  catch (e) { box.innerHTML = `<h2>Consumo de IA</h2><p class="status error">${esc(e.message)}</p>`; return; }
  const T = r.total, ok = T.calls ? Math.round((T.ok / T.calls) * 100) : 0;
  const table = (head, rows) => `<div class="table-wrap"><table><thead><tr>${head.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
  box.innerHTML = `<h2>Consumo de IA</h2>
    <p class="muted">Cada llamada a la IA ${window.MOBILE || window.B2_MOBILE ? "de este teléfono" : "de este Mac (todos los perfiles)"}: quién contestó, con qué modelo, cuántos tokens, cuánto tardó y si falló.
      Sirve para ver qué proveedor rinde mejor y qué partes de la app gastan más.${r.first ? ` Registro desde el ${esc(new Date(r.first).toLocaleDateString("es"))}.` : ""}</p>
    <div class="row" role="group" aria-label="Periodo">${[[1, "Hoy"], [7, "7 días"], [30, "30 días"], [0, "Todo"]].map(([d, l]) =>
      `<button class="secondary${d === useDays ? " t-sel" : ""}" data-days="${d}" aria-pressed="${d === useDays}">${l}</button>`).join("")}</div>
    ${T.calls ? `<div class="sum-grid">
      <div class="sum-tile"><b>${num(T.calls)}</b><span>llamadas · ${ok}% bien</span></div>
      <div class="sum-tile"><b>${num(T.input)}</b><span>tokens de entrada</span></div>
      <div class="sum-tile"><b>${num(T.output)}</b><span>tokens de salida</span></div>
      <div class="sum-tile"><b>${secs(T.avgMs)}</b><span>tiempo medio</span></div>
      ${T.cost_usd > 0 ? `<div class="sum-tile"><b>$${T.cost_usd.toFixed(2)}</b><span>coste equivalente en la API de Claude (con la suscripción no se cobra)</span></div>` : ""}
    </div>
    <h3>Por proveedor y modelo</h3>
    ${table(["Proveedor", "Modelo", "Llamadas", "Fallos", "Entrada", "Salida", "Tiempo medio"], r.byModel.map((g) =>
      `<tr><th scope="row">${esc(g.label)}</th><td>${esc(g.model)}</td><td>${num(g.calls)}</td><td>${g.fail ? `<span class="error">${num(g.fail)}</span>` : "0"}</td><td>${num(g.input)}</td><td>${num(g.output)}</td><td>${secs(g.avgMs)}</td></tr>`))}
    <h3>Por función</h3>
    ${table(["Función", "Llamadas", "Tokens", "Tiempo medio"], r.byRoute.map((g) =>
      `<tr><th scope="row">${esc(USE_FN[g.key] || g.key)}</th><td>${num(g.calls)}</td><td>${num(g.input + g.output)}</td><td>${secs(g.avgMs)}</td></tr>`))}
    <h3>Últimas llamadas</h3>
    ${table(["Cuándo", "Función", "Proveedor · modelo", "Tokens", "Tiempo", "Resultado"], r.recent.map((x) =>
      `<tr><td>${esc(new Date(x.t).toLocaleString("es", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))}</td><td>${esc(USE_FN[x.route] || x.route || "—")}</td>
        <td>${esc(x.label)}${x.model ? ` · ${esc(x.model)}` : ""}</td><td>${num((x.input || 0) + (x.output || 0))}</td><td>${secs(x.ms || 0)}</td>
        <td>${x.ok ? `<span class="good">Bien</span>` : `<span class="error">Falló</span><br><small class="muted">${esc((x.error || "").slice(0, 90))}</small>`}</td></tr>`))}`
    : `<p class="muted" style="margin-top:12px">Aún no hay llamadas en este periodo.</p>`}
    <div class="row" style="margin-top:16px"><button class="secondary" id="use-clear">Borrar el registro</button></div>`;
  box.querySelectorAll("[data-days]").forEach((b) => (b.onclick = () => { useDays = +b.dataset.days; usageCard(box); }));
  $("#use-clear", box).onclick = async () => {
    if (!confirm("¿Borrar todo el registro de consumo de IA? No afecta a tu progreso.")) return;
    await post("/api/usage", { clear: true }); usageCard(box);
  };
}
function settings(el) {
  el.innerHTML = `
    <section class="card">
      <h2>Perfil</h2>
      <p class="muted">Cada persona que use este Mac tiene su propio plan, progreso y copias. Se cambia desde la barra lateral.</p>
      <form id="prof" class="stack">
        <label>Nombre <input type="text" id="p-name" maxlength="30" value="${esc(ME.name)}" required></label>
        <label>${ME.hasPin ? "Nuevo PIN (déjalo vacío para no cambiarlo)" : "PIN (opcional, 4 a 8 números)"}
          <input type="password" id="p-pin" inputmode="numeric" pattern="\\d{4,8}" maxlength="8" autocomplete="new-password"></label>
        ${ME.hasPin ? `<label class="row"><input type="checkbox" id="p-nopin"> Quitar el PIN</label>` : ""}
        <div class="row"><button class="primary" type="submit">Guardar perfil</button><button class="secondary" type="button" id="p-out">Cerrar sesión</button></div>
        <p class="status" id="p-st" role="status"></p>
      </form>
    </section>
    <section class="card">
      <h2>Ajustes</h2>
      <p class="muted">Fecha de inicio del plan y voz que leerá el inglés.</p>
      <label>Fecha de inicio <input type="date" id="start" value="${S.start}"></label>
      <p><label>Voz inglesa <select id="voice">${CFG.tts
        ? CFG.voices.map((v) => `<option value="${v}" ${v === S.voice ? "selected" : ""}>${VOICE_INFO[v] || v} (americana)</option>`).join("")
        : `<option value="">Automática</option>${voices().map((v) => `<option ${v.name === S.voice ? "selected" : ""}>${esc(v.name)}</option>`).join("")}`}</select></label></p>
      <button class="secondary" id="test">Probar voz</button>
      <p style="margin-top:16px"><label class="row"><input type="checkbox" id="adapt" ${S.adapt === false ? "" : "checked"}>
        Ajustar los minutos del día a mis resultados (más tiempo a la habilidad más floja)</label></p>
      <p><label for="rmode">Lectura y escritura (plan aparte)</label>
        <select id="rmode">${[["auto", "Visible; «Hoy» me lo recomienda si mis resultados lo piden"], ["on", "Visible y siempre recomendado en «Hoy»"], ["off", "Desactivado"]].map(([v, t]) =>
          `<option value="${v}" ${(S.readingMode || "auto") === v ? "selected" : ""}>${t}</option>`).join("")}</select></p>
    </section>
    ${reminderHTML()}
    <section class="card">
      <h2>Copia de seguridad</h2>
      <p class="muted">Tu progreso se guarda solo en una base de datos de tu Mac, con una copia automática por día (90 días). Exporta un archivo de vez en cuando para guardarlo fuera, por ejemplo en iCloud Drive.</p>
      <div class="row">
        <button class="secondary" id="export">Exportar progreso</button>
        <button class="secondary" id="import">Importar progreso…</button>
        <input type="file" id="import-file" accept="application/json,.json" hidden>
      </div>
      <p style="margin-top:12px"><label for="bk">Volver a una copia automática</label></p>
      <div class="row"><select id="bk" style="flex:1;min-width:200px"><option value="">Cargando…</option></select>
        <button class="secondary" id="restore">Restaurar</button></div>
      <p class="status" id="bk-st" role="status"></p>
    </section>
    <section class="card danger">
      <h2>Reiniciar mi plan</h2>
      <p class="muted">Empieza de cero: se borran tu progreso, tarjetas, evaluaciones y nivel, y vuelves a hacer el test de nivel. Se mantienen tu perfil, voz, recordatorio, copia en la nube y tu plan de lectura y escritura.
        Tu progreso actual queda guardado en las copias como «antes de reemplazar», por si te arrepientes.</p>
      <button class="secondary" id="reset">Reiniciar mi plan…</button>
    </section>
    ${window.B2_MOBILE ? "" : `<section class="card" id="acc-card"><h2>Conexión con tu cuenta</h2><p class="muted">Comprobando…</p></section>`}
    ${window.B2_MOBILE ? `<section class="card">
      <h2>Clave de Gemini</h2>
      <p class="muted">La app del móvil habla directamente con Gemini con tu clave (la misma que usas en el Mac, en aistudio.google.com). Se guarda solo en este teléfono.</p>
      <p>Estado: <strong>${window.B2_MOBILE.hasKey() ? "clave guardada" : "sin clave: Hablar, Escuchar, tests y correcciones no funcionarán"}</strong></p>
      <label for="gkey">Nueva clave</label><input type="password" id="gkey" autocomplete="off" spellcheck="false">
      <div class="row"><button class="primary" id="gkey-save">Probar y guardar</button></div>
      <p class="status" id="gkey-st" role="status"></p>
    </section>` : ""}
    <section class="card">
      <h2>Copia en la nube</h2>
      ${window.B2_MOBILE ? "" : `<p class="muted">Elige una carpeta que se sincronice: la de <strong>Google Drive para escritorio</strong> (en Finder aparece como «Google Drive»), iCloud Drive o Dropbox.
        B2 Coach solo escribe dentro de <strong>«B2 Coach/${esc(ME.name)}»</strong> en esa carpeta: tu progreso actual (progreso.json) y una copia por día de los últimos 30.
        Quién más puede verla lo decides tú al compartir esa carpeta en Drive; si no la compartes, solo la ves tú.</p>`}
      ${window.b2 ? `<p>Carpeta: <strong id="cl-dir">${S.cloud?.dir ? esc(S.cloud.dir) : "ninguna"}</strong></p>
      <div class="row"><button class="secondary" id="cl-pick">${S.cloud?.dir ? "Cambiar carpeta…" : "Elegir carpeta…"}</button>
        ${S.cloud?.dir ? `<button class="secondary" id="cl-now">Copiar ahora</button><button class="secondary" id="cl-off">Dejar de copiar</button>` : ""}</div>
      <p class="status" id="cl-st" role="status"></p>
      <p class="muted">Para recuperar el progreso en otro Mac: instala B2 Coach, crea tu perfil y usa «Importar progreso…» con el archivo progreso.json de esa carpeta.</p>`
      : window.B2_MOBILE ? `<p>Comparte tu progreso con el Mac: en el Mac elige la carpeta de Google Drive aquí mismo; luego, en el móvil, pulsa «Vincular» y elige el archivo <strong>B2 Coach/${esc(ME.name)}/progreso.json</strong> en Drive. La app solo tendrá permiso sobre ese archivo.</p>
      <p class="muted">Gana el progreso guardado más tarde; el otro queda en Copias de seguridad.</p>
      <div class="row"><button class="secondary" id="dr-link">Vincular progreso.json de Drive…</button><button class="secondary" id="dr-now" hidden>Sincronizar ahora</button><button class="secondary" id="dr-off" hidden>Desvincular</button></div>
      <p class="status" id="cl-st" role="status"></p>`
      : `<p class="muted">Disponible en la app de escritorio.</p>`}
    </section>`;
  settingsTabs(el);
  $("#p-out").onclick = logout;
  $("#reset").onclick = async () => {
    if (!confirm(`¿Reiniciar el plan de ${ME.name}? Empezarás hoy desde el test de nivel. Tu progreso actual queda en «Volver a una copia automática» como «antes de reemplazar».`)) return;
    const keep = Object.fromEntries(["voice", "rate", "minutes", "reminder", "cloud", "adapt", "readingMode", "rw", "readLog", "writeLog"].filter((k) => k in S).map((k) => [k, S[k]]));
    history.replaceState(null, "", "#test"); // tras recargar, directo al test
    await replaceState({ ...DEFAULTS(), ...keep });
  };
  $("#prof").onsubmit = async (e) => {
    e.preventDefault();
    const st = $("#p-st"), pin = $("#p-pin").value, body = { name: $("#p-name").value };
    if ($("#p-nopin")?.checked) body.pin = ""; else if (pin) body.pin = pin;
    try {
      const P = await post("/api/profiles/update", body);
      Object.assign(ME, P.profiles.find((p) => p.id === ME.id)); sideStats();
      st.className = "status good"; st.textContent = "Perfil guardado.";
      $("#p-pin").value = "";
    } catch (err) { st.className = "status error"; st.textContent = err.message; }
  };
  $("#start").onchange = (e) => { S.start = e.target.value || today(); save(); selWeek = currentWeek(); };
  $("#voice").onchange = (e) => { S.voice = e.target.value; save(); };
  $("#adapt").onchange = (e) => { S.adapt = e.target.checked; save(); };
  $("#rmode").onchange = (e) => { S.readingMode = e.target.value; save(); sideStats(); };
  $("#test").onclick = () => speak("Hi! Let's get you to B2 in twelve weeks.");
  const remSave = (msg) => {
    S.reminder = { on: $("#rem-on").checked, time: $("#rem-time").value || "19:00", atLogin: $("#rem-on").checked && $("#rem-login").checked };
    $("#rem-login").disabled = !S.reminder.on; save();
    const st = $("#rem-st"); st.className = "status good";
    st.textContent = S.reminder.on ? `Listo: te aviso cada día a las ${S.reminder.time} si no has terminado.${msg || ""}` : "Recordatorio desactivado.";
  };
  $("#rem-on").onchange = () => {
    // la primera vez macOS pide permiso para notificaciones
    if ($("#rem-on").checked && "Notification" in window && Notification.permission === "default") Notification.requestPermission();
    remSave(" Si no llega, actívalo en Ajustes del Sistema → Notificaciones → B2 Coach.");
  };
  $("#rem-time").onchange = () => remSave();
  $("#rem-login").onchange = () => remSave();
  const bkSt = $("#bk-st"), sel = $("#bk");
  const clSt = $("#cl-st"), clShow = (c) => {
    if (!clSt || !c) return;
    clSt.className = c.error ? "status error" : "status good";
    clSt.textContent = c.error || `Última copia: ${new Date(c.at).toLocaleString("es", { dateStyle: "short", timeStyle: "short" })} en ${c.folder}`;
  };
  const clNow = async () => { clSt.className = "status"; clSt.textContent = "Copiando…"; clShow((await post("/api/cloud/now", {})).cloud); };
  $("#cl-pick")?.addEventListener("click", async () => {
    const dir = await window.b2.pickFolder(); if (!dir) return;
    S.cloud = { dir }; clearTimeout(saveTimer);
    await post("/api/state/save", { state: S }); await clNow();
    settings(el);
    clShow((await post("/api/backups", {})).cloud);
  });
  $("#cl-now")?.addEventListener("click", clNow);
  if ($("#acc-card")) accCard($("#acc-card"));
  if (window.B2_MOBILE) {
    const M = window.B2_MOBILE, kSt = $("#gkey-st");
    $("#gkey-save").onclick = async () => {
      kSt.className = "status muted"; kSt.innerHTML = `<span class="spinner" aria-hidden="true"></span>Probando la clave…`;
      try { await M.setKey($("#gkey").value); CFG = await (await fetch("/api/config")).json(); settings(el); toast("Clave guardada."); }
      catch (e) { kSt.className = "status error"; kSt.textContent = `La clave no funciona: ${e.message}`; }
    };
    M.linked().then((on) => { $("#dr-now").hidden = $("#dr-off").hidden = !on; if (on) $("#dr-link").textContent = "Cambiar archivo…"; });
    $("#dr-link").onclick = async () => {
      try {
        clearTimeout(saveTimer); await post("/api/state/save", { state: S });
        const r = await M.linkDrive();
        if (r.changed) { replacing = true; return location.reload(); } // había un progreso más nuevo en Drive
        settings(el); toast(`Vinculado: ${r.name}`);
      } catch (e) { clSt.className = "status error"; clSt.textContent = /cancel/i.test(e.message) ? "" : e.message; }
    };
    $("#dr-now").onclick = async () => {
      const { changed } = await post("/api/cloud/pull", {});
      if (changed) { replacing = true; return location.reload(); }
      clNow();
    };
    $("#dr-off").onclick = async () => { await M.unlinkDrive(); settings(el); };
  }
  $("#cl-off")?.addEventListener("click", () => { delete S.cloud; save(); settings(el); });
  post("/api/backups", {}).then(({ backups, cloud }) => {
    clShow(cloud);
    sel.innerHTML = backups.length ? backups.map((b) => `<option value="${esc(b.day)}">${esc(b.day)} · ${new Date(b.updated_at).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" })}</option>`).join("") : `<option value="">Aún no hay copias</option>`;
  }).catch(() => { sel.innerHTML = `<option value="">No disponible</option>`; });
  $("#export").onclick = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify({ app: "b2coach", version: 1, exported_at: new Date().toISOString(), state: S }, null, 2)], { type: "application/json" }));
    a.download = `b2coach-progreso-${today()}.json`; a.click(); URL.revokeObjectURL(a.href);
    bkSt.className = "status good"; bkSt.textContent = "Archivo exportado.";
  };
  $("#import").onclick = () => $("#import-file").click();
  $("#import-file").onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const d = JSON.parse(await f.text()), next = d.state || d;
      if (!next.days || !Array.isArray(next.deck) || typeof next.start !== "string") throw new Error("Ese archivo no es un progreso de B2 Coach.");
      if (!confirm(`Esto reemplaza tu progreso actual por el del archivo (${Object.keys(next.days).length} días, ${next.deck.length} tarjetas). Tu progreso actual queda guardado en las copias como «antes de reemplazar». ¿Continuar?`)) return;
      await replaceState(next);
    } catch (err) { bkSt.className = "status error"; bkSt.textContent = err.message; }
    e.target.value = "";
  };
  $("#restore").onclick = async () => {
    if (!sel.value) return;
    if (!confirm(`¿Volver al progreso de ${sel.value}? Tu progreso actual queda guardado en las copias como «antes de reemplazar».`)) return;
    try { await replaceState((await post("/api/backups/restore", { day: sel.value })).state); }
    catch (err) { bkSt.className = "status error"; bkSt.textContent = err.message; }
  };
}

// ---------- progreso: media semanal de cada habilidad (0-100) ----------
const SERIES = [
  { label: "Habla", log: () => S.sessions, val: (e) => e.score, color: "var(--s1)" },
  { label: "Escucha", log: () => S.listenLog, val: (e) => e.pct, color: "var(--s2)" },
  { label: "Pronunciación", log: () => S.pronLog, val: (e) => e.score, color: "var(--s3)" },
];
function weekly() {
  return SERIES.map((sr) => {
    const by = Array.from({ length: 12 }, () => []);
    sr.log().forEach((e) => e.week >= 1 && e.week <= 12 && by[e.week - 1].push(sr.val(e)));
    return { ...sr, pts: by.map((v) => (v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null)), n: by.map((v) => v.length) };
  });
}
const cefrByWeek = () => Array.from({ length: 12 }, (_, i) => S.sessions.filter((e) => e.week === i + 1).at(-1)?.cefr || "");
const CH = { w: 640, h: 250, l: 34, r: 112, t: 12, b: 46 };
const cx = (i) => CH.l + (i * (CH.w - CH.l - CH.r)) / 11;
const cy = (v) => CH.t + ((100 - v) * (CH.h - CH.t - CH.b)) / 100;

// ---------- resumen semanal: últimos 7 días frente a los 7 anteriores ----------
function summaryHTML() {
  const sum = weekSummary(S);
  const change = (k) => (k.cur == null || k.prev == null ? `<span class="muted">—</span>`
    : k.cur === k.prev ? `<span class="muted">= igual</span>`
    : `<span class="${k.cur > k.prev ? "good" : "error"}">${k.cur > k.prev ? "▲" : "▼"}${summaryDelta(k).replace(/[()]/g, "")}</span>`);
  const last = sum.exams.at(-1);
  return `<section class="card" id="week-sum"><h2>Tu semana</h2>
    <p class="muted">Últimos 7 días comparados con los 7 anteriores.</p>
    <div class="sum-grid">
      <div class="sum-tile"><b>${sum.full} de ${sum.days || 7}</b><span>días con la sesión completa</span></div>
      <div class="sum-tile"><b>${sum.practiced}</b><span>días con algo de práctica</span></div>
      ${last ? `<div class="sum-tile"><b>${last.total}</b><span>simulacro: ${esc(last.verdict)}</span></div>` : ""}
    </div>
    <div class="table-wrap"><table><thead><tr><th scope="col">Habilidad</th><th scope="col">Esta semana</th><th scope="col">Anterior</th><th scope="col">Cambio</th></tr></thead><tbody>
      ${sum.skills.map((k) => `<tr><th scope="row">${k.label}</th><td>${k.cur ?? "—"}${k.n ? ` <span class="muted">(${k.n})</span>` : ""}</td><td>${k.prev ?? "—"}</td><td>${change(k)}</td></tr>`).join("")}
    </tbody></table></div>
    ${sum.focus ? `<p class="adapt">${ICON.target} <span>Enfoque para los próximos días: <strong>${sum.focus.label}</strong>, porque ${esc(sum.focus.why)}.</span></p>` : ""}
  </section>`;
}
function progressHTML() {
  const data = weekly(), cefr = cefrByWeek();
  if (!data.some((d) => d.pts.some((v) => v != null))) return `<section class="card"><h2>Tu progreso</h2>
    <p class="muted">Aún no hay datos. Cada conversación evaluada, cada escucha respondida y cada intento de pronunciación suman un punto aquí, semana a semana.</p></section>`;
  const lines = data.map((d) => {
    let path = "", prev = false;
    d.pts.forEach((v, i) => { if (v == null) { prev = false; return; } path += `${prev ? "L" : "M"}${cx(i).toFixed(1)},${cy(v).toFixed(1)}`; prev = true; });
    const dots = d.pts.map((v, i) => (v == null ? "" : `<circle cx="${cx(i)}" cy="${cy(v)}" r="4" fill="${d.color}" stroke="var(--card)" stroke-width="2"/>`)).join("");
    return `<path d="${path}" fill="none" stroke="${d.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>${dots}`;
  }).join("");
  // etiqueta directa al final de cada serie, separadas al menos 14px
  const ends = data.map((d) => { const i = d.pts.findLastIndex((v) => v != null); return i < 0 ? null : { d, i, v: d.pts[i], y: cy(d.pts[i]) }; }).filter(Boolean).sort((a, b) => a.y - b.y);
  ends.forEach((e, k) => { if (k && e.y - ends[k - 1].y < 14) e.y = ends[k - 1].y + 14; });
  const labels = ends.map((e) => `<line x1="${cx(e.i) + 8}" y1="${e.y}" x2="${cx(e.i) + 18}" y2="${e.y}" stroke="${e.d.color}" stroke-width="2"/><text x="${cx(e.i) + 22}" y="${e.y + 4}" class="ch-lab">${e.d.label} ${e.v}</text>`).join("");
  const grid = [0, 25, 50, 75, 100].map((v) => `<line x1="${CH.l}" x2="${CH.w - CH.r}" y1="${cy(v)}" y2="${cy(v)}" class="ch-grid"/><text x="${CH.l - 6}" y="${cy(v) + 4}" text-anchor="end" class="ch-ax">${v}</text>`).join("");
  const xs = Array.from({ length: 12 }, (_, i) => `<text x="${cx(i)}" y="${CH.h - CH.b + 16}" text-anchor="middle" class="ch-ax${i === currentWeek() ? " ch-now" : ""}">S${i + 1}</text>
    <text x="${cx(i)}" y="${CH.h - CH.b + 32}" text-anchor="middle" class="ch-cefr">${esc(cefr[i])}</text>`).join("");
  const hits = Array.from({ length: 12 }, (_, i) => `<rect class="ch-hit" data-w="${i}" x="${cx(i) - 20}" y="${CH.t}" width="40" height="${CH.h - CH.t - CH.b}"/>`).join("");
  return `<section class="card" id="progress">
    <h2>Tu progreso</h2>
    <p class="muted">Media semanal de 0 a 100. Bajo cada semana, el nivel oral estimado en tu última conversación.</p>
    <div class="ch-legend">${data.map((d) => `<span><i style="background:${d.color}"></i>${d.label}</span>`).join("")}</div>
    <div class="ch-wrap">
      <svg viewBox="0 0 ${CH.w} ${CH.h}" role="img" aria-label="Progreso semanal en habla, escucha y pronunciación. Los datos están en la tabla de abajo.">
        ${grid}<line id="ch-cross" class="ch-cross" y1="${CH.t}" y2="${CH.h - CH.b}" visibility="hidden"/>${lines}${labels}${xs}${hits}
      </svg>
      <div class="ch-tip" id="ch-tip" hidden></div>
    </div>
    <details><summary>Ver como tabla</summary>
      <table><thead><tr><th scope="col">Semana</th>${data.map((d) => `<th scope="col">${d.label}</th>`).join("")}<th scope="col">Nivel oral</th></tr></thead><tbody>
      ${Array.from({ length: 12 }, (_, i) => `<tr><th scope="row">${i + 1}</th>${data.map((d) => `<td>${d.pts[i] ?? "—"}</td>`).join("")}<td>${esc(cefr[i]) || "—"}</td></tr>`).join("")}
      </tbody></table></details>
  </section>`;
}
function wireProgress(el) {
  const box = el.querySelector("#progress .ch-wrap"); if (!box) return;
  const tip = box.querySelector("#ch-tip"), cross = box.querySelector("#ch-cross"), svg = box.querySelector("svg");
  const data = weekly(), cefr = cefrByWeek();
  const show = (i) => {
    cross.setAttribute("x1", cx(i)); cross.setAttribute("x2", cx(i)); cross.setAttribute("visibility", "visible");
    tip.innerHTML = `<strong>Semana ${i + 1}${cefr[i] ? ` · ${esc(cefr[i])}` : ""}</strong>${data.map((d) => `<div><i style="background:${d.color}"></i>${d.label}<b>${d.pts[i] ?? "—"}</b>${d.n[i] > 1 ? `<small> (${d.n[i]} prácticas)</small>` : ""}</div>`).join("")}`;
    tip.hidden = false;
    const scale = svg.getBoundingClientRect().width / CH.w, x = cx(i) * scale;
    // al lado de la línea guía, nunca encima de los puntos de esa semana
    tip.style.left = `${x + 14 + tip.offsetWidth <= box.clientWidth ? x + 14 : Math.max(0, x - 14 - tip.offsetWidth)}px`;
  };
  const hide = () => { tip.hidden = true; cross.setAttribute("visibility", "hidden"); };
  box.querySelectorAll(".ch-hit").forEach((r) => { r.onmouseenter = () => show(+r.dataset.w); r.ontouchstart = () => show(+r.dataset.w); });
  svg.onmouseleave = hide;
}

function talk(el) {
  const w = WEEKS[selWeek], sit = situation().scenario;
  let history = [], scenario = "";
  el.innerHTML = `
    <section class="card">
      <h2>Conversación · semana ${selWeek + 1}</h2>
      <label for="scn">Escenario</label>
      <select id="scn">${[sit, ...w.scenarios].map((s) => `<option>${esc(s)}</option>`).join("")}<option value="__custom">Otro (escríbelo)…</option></select>
      <input type="text" id="custom" placeholder="Describe la situación en inglés o español" hidden>
      <div class="row" style="margin-top:8px"><button class="primary" id="begin">Empezar</button>
      <label class="row"><input type="checkbox" id="autoplay" checked> Leer en voz alta las respuestas</label></div>
      <p class="muted">Consejo: dentro de la conversación pulsa <strong>Conversación por voz</strong> para hablar sin tocar nada, como en una llamada.</p>
    </section>
    <section class="card" id="room" hidden>
      <div class="chat" id="chat" role="log" aria-label="Conversación" lang="en"></div>
      <div class="row" style="margin:8px 0">
        <button class="primary" id="hands" aria-pressed="false">${ICON.headphones} Conversación por voz</button>
        <button class="secondary" id="done" hidden>Ya terminé de hablar</button>
        <div class="meter" id="meter" hidden aria-hidden="true"><span></span></div>
      </div>
      <p class="status muted" id="st" role="status"></p>
      <div class="row" id="manual">
        <button class="mic" id="mic" aria-pressed="false" aria-label="Grabar respuesta">${ICON.mic}</button>
        <div style="flex:1;min-width:200px"><label for="say" class="muted">Tu respuesta (dicta o escribe)</label><textarea id="say" rows="2" lang="en"></textarea></div>
      </div>
      <div class="row" style="margin-top:8px">
        <button class="primary" id="send">Enviar</button>
        <button class="secondary" id="end">Evaluar conversación</button>
      </div>
    </section>
    <section class="card" id="fb" hidden></section>`;
  const st = $("#st"), chat = $("#chat"), say = $("#say");
  $("#scn").onchange = (e) => { $("#custom").hidden = e.target.value !== "__custom"; };
  const render = () => {
    chat.innerHTML = history.map((m, i) => `<div class="msg ${m.role}">${esc(m.content)}${m.role === "assistant" ? ` <button class="secondary" data-i="${i}" aria-label="Escuchar este mensaje" style="min-height:32px;padding:2px 8px">▶</button>` : ""}</div>`).join("");
    chat.querySelectorAll("button[data-i]").forEach((b) => b.onclick = () => speak(history[b.dataset.i].content));
    chat.scrollTop = chat.scrollHeight;
  };
  let thinking = false, handsFree = false;
  async function turn(forceVoice) {
    thinking = true;
    st.className = "status muted"; st.innerHTML = `<span class="spinner" aria-hidden="true"></span>Pensando…`;
    $("#send").disabled = true;
    let ok = true;
    try {
      const { reply } = await api("/api/chat", { scenario, level: w.level, history });
      history.push({ role: "assistant", content: reply }); render();
      st.textContent = forceVoice ? "Hablando…" : "";
      if (forceVoice || $("#autoplay").checked) await speak(reply);
    } catch (e) { ok = false; st.className = "status error"; st.textContent = e.message; }
    $("#send").disabled = false;
    thinking = false;
    return ok;
  }

  // manos libres: escucha → detecta la pausa → transcribe → responde en voz alta → vuelve a escuchar
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const meter = $("#meter"), hands = $("#hands"), done = $("#done");
  function setHands(on) {
    handsFree = on;
    hands.setAttribute("aria-pressed", String(on));
    hands.innerHTML = on ? "■ Salir de la conversación por voz" : `${ICON.headphones} Conversación por voz`;
    hands.className = on ? "secondary" : "primary";
    $("#manual").hidden = on; $("#send").hidden = on;
    if (!on) { done.hidden = true; meter.hidden = true; listenOnce.cancel?.(); stopAudio(); }
  }
  async function handsLoop() {
    if (!SR && !CFG.transcribe) { st.className = "status error"; st.textContent = "La conversación por voz necesita GEMINI_API_KEY en .env."; return setHands(false); }
    let misses = 0;
    while (handsFree) {
      while (thinking && handsFree) await sleep(200);
      if (!handsFree) break;
      st.className = "status muted";
      st.innerHTML = `<span class="rec-dot" aria-hidden="true"></span>Te escucho… habla y haz una pausa de 2 segundos al terminar`;
      done.hidden = false; meter.hidden = false;
      const processing = (ph) => {
        if (ph !== "processing") return;
        done.hidden = true; meter.hidden = true;
        st.innerHTML = `<span class="spinner" aria-hidden="true"></span>Transcribiendo…`;
      };
      let text;
      try {
        text = SR ? await listenOnce((x) => (say.value = x), processing, { auto: true })
          : await recordAndTranscribe(processing, { autoStop: true, onLevel: (v) => (meter.firstElementChild.style.width = `${Math.round(v * 100)}%`) });
      } catch (e) {
        done.hidden = true; meter.hidden = true;
        if (!handsFree || e.cancelled) break;
        if ((e.silent || /No se oyó/.test(e.message)) && ++misses < 2) { st.textContent = "No te oí. Te escucho otra vez…"; await sleep(800); continue; }
        st.className = "status error"; st.textContent = e.silent ? "No te oí. Pulsa «Conversación por voz» cuando quieras seguir." : e.message;
        setHands(false); break;
      }
      done.hidden = true; meter.hidden = true;
      if (!handsFree) break;
      misses = 0;
      if (!text?.trim()) continue;
      history.push({ role: "user", content: text.trim() }); say.value = ""; render();
      if (!(await turn(true))) { setHands(false); break; }
    }
  }
  hands.onclick = () => { if (handsFree) return setHands(false); setHands(true); handsLoop(); };
  done.onclick = () => listenOnce.stop?.();
  $("#begin").onclick = () => {
    scenario = $("#scn").value === "__custom" ? $("#custom").value.trim() : $("#scn").value;
    if (!scenario) return $("#custom").focus();
    history = []; render(); $("#room").hidden = false; $("#fb").hidden = true; turn();
  };
  $("#send").onclick = () => {
    const t = say.value.trim(); if (!t) return say.focus();
    history.push({ role: "user", content: t }); say.value = ""; render(); turn();
  };
  $("#mic").onclick = async (e) => {
    const t = await micFlow(e.currentTarget, st, { onInterim: (x) => (say.value = x), lock: [$("#send"), $("#end")] });
    if (t) { say.value = t; st.className = "status good"; st.textContent = "Listo. Revisa el texto y pulsa Enviar."; say.focus(); }
  };
  $("#end").onclick = async () => {
    if (handsFree) setHands(false);
    if (history.filter((m) => m.role === "user").length < 2) { st.className = "status error"; st.textContent = "Di al menos dos frases antes de evaluar."; return; }
    const fb = $("#fb"); fb.hidden = false; fb.innerHTML = `<p role="status"><span class="spinner" aria-hidden="true"></span>Evaluando tu conversación…</p>`;
    $("#end").disabled = true; fb.scrollIntoView({ behavior: "smooth", block: "start" });
    try {
      const r = await api("/api/feedback", { scenario, history });
      r.corrections.forEach((c) => addCard(c.original, c.corrected, c.explanation_es));
      r.upgrades.forEach((u) => addCard(u.basic, u.b2, "Versión más natural (B2)"));
      S.sessions.push({ date: today(), week: selWeek + 1, score: r.score, cefr: r.cefr_estimate });
      markDone("talk"); save();
      fb.innerHTML = `
        <h2>Evaluación</h2>
        <div class="ring-row">${ring(r.score, "Habla")}<div><p><span class="score">${esc(r.cefr_estimate)}</span> <span class="muted">nivel estimado</span></p>
        <p>${esc(r.summary_es)}</p></div></div>
        ${r.corrections.length ? `<h3>Correcciones</h3><ul class="clean">${r.corrections.map((c) => `<li><s lang="en">${esc(c.original)}</s> → <strong lang="en">${esc(c.corrected)}</strong><br><span class="muted">${esc(c.explanation_es)}</span></li>`).join("")}</ul>` : ""}
        ${r.upgrades.length ? `<h3>Suena más B2</h3><ul class="clean">${r.upgrades.map((u) => `<li lang="en">${esc(u.basic)} → <strong>${esc(u.b2)}</strong></li>`).join("")}</ul>` : ""}
        <h3>Próximo foco</h3><p>${esc(r.next_focus_es)}</p>
        <p class="muted">Se añadieron ${r.corrections.length + r.upgrades.length} tarjetas a Repaso.</p>
        <h3>¿Y ahora?</h3>
        <p class="muted">La conversación no se cierra: puedes seguirla aplicando estas correcciones y volver a evaluarla, o empezar otra.</p>
        <div class="row">
          <button class="primary" id="again">Seguir esta conversación</button>
          <button class="secondary" id="fresh">Empezar otra conversación</button>
        </div>`;
      $("#again").onclick = () => { $("#room").scrollIntoView({ behavior: "smooth", block: "end" }); say.focus(); };
      $("#fresh").onclick = () => { $("#fb").hidden = true; $("#room").hidden = true; history = []; el.scrollIntoView({ behavior: "smooth" }); $("#scn").focus(); };
      announce("Evaluación lista");
      fb.querySelector("h2").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (e) { fb.innerHTML = `<p class="error">${esc(e.message)}</p><p class="muted">Tu conversación sigue aquí; pulsa «Evaluar conversación» para reintentar.</p>`; }
    $("#end").disabled = false;
  };
}

function listen(el, { auto } = {}) {
  const w = WEEKS[selWeek], topic = selWeek === currentWeek() ? situation().listen : w.listen;
  el.innerHTML = `
    <section class="card">
      <h2>Escucha · semana ${selWeek + 1}</h2>
      <p class="muted">Escucha sin leer, responde y luego haz el dictado. Tema: <span lang="en">${esc(topic)}</span>.</p>
      <button class="primary" id="gen">Generar audio nuevo</button>
      <p class="status" id="st" role="status"></p>
    </section>
    <section class="card">
      <h2>Con audio real</h2>
      <p class="muted">Elige un vídeo o podcast americano que te guste, copia su transcripción (en YouTube: «…» → «Mostrar transcripción») y pégala aquí. La app hace preguntas, dictado y reducciones sobre ese fragmento, y tú lo escuchas en el original.</p>
      <label for="src-link">Enlace (opcional)</label>
      <input type="text" id="src-link" placeholder="https://www.youtube.com/watch?v=…">
      <label for="src-text" style="display:block;margin-top:8px">Transcripción</label>
      <textarea id="src-text" rows="5" lang="en" placeholder="Pega aquí la transcripción en inglés"></textarea>
      <button class="primary" id="gen-real" style="margin-top:8px">Crear ejercicio con este audio</button>
      <p class="status" id="st-real" role="status"></p>
    </section>
    <div id="ex"></div>`;
  $("#gen").onclick = async () => {
    const st = $("#st"); st.className = "status muted"; st.innerHTML = `<span class="spinner" aria-hidden="true"></span>Preparando el ejercicio… (la IA tarda unos 15-40 s)`; $("#gen").disabled = true;
    try { renderEx(await api("/api/listening", { topic, grammar: w.grammar, level: w.level })); st.textContent = ""; showEx(); }
    catch (e) {
      const x = fromStock("listen", e, selWeek);
      if (x) { renderEx(x); showEx(); st.className = "status good"; st.textContent = "Sin IA ahora mismo: usas un ejercicio que ya estaba preparado. El audio y el dictado funcionan igual."; }
      else { st.className = "status error"; st.textContent = e.code ? `${e.message} No hay ejercicios guardados todavía: se preparan solos cuando hay conexión.` : e.message; }
    }
    $("#gen").disabled = false;
  };
  $("#gen-real").onclick = async () => {
    const st = $("#st-real"), source = $("#src-text").value.trim(), link = $("#src-link").value.trim();
    if (source.split(/\s+/).length < 40) { st.className = "status error"; st.textContent = "Pega una transcripción más larga (al menos unas 40 palabras)."; return $("#src-text").focus(); }
    if (link && !/^https?:\/\//.test(link)) { st.className = "status error"; st.textContent = "El enlace debe empezar por https://"; return $("#src-link").focus(); }
    st.className = "status muted"; st.innerHTML = `<span class="spinner" aria-hidden="true"></span>Preparando el ejercicio… (la IA tarda unos 15-40 s)`; $("#gen-real").disabled = true;
    try { renderEx(await api("/api/listening", { source, level: w.level }), link || true); st.textContent = ""; showEx(); }
    catch (e) { st.className = "status error"; st.textContent = e.message; }
    $("#gen-real").disabled = false;
  };
  // real: true (o el enlace) si el texto viene de audio auténtico
  function renderEx(x, real) {
    let correct = 0, answered = 0;
    $("#ex").innerHTML = `
      <section class="card">
        <h2 lang="en">${esc(x.title)}</h2>
        ${real ? `<p>Escucha este fragmento en el audio original${typeof real === "string" ? ` — <a href="${esc(real)}" target="_blank" rel="noopener">abrir ▶</a>` : ""}. Si no lo encuentras, puedes oírlo con la voz de la app:</p>` : ""}
        <div class="row">
          <button class="secondary" data-rate="0.8">▶ Lento</button>
          <button class="primary" data-rate="1">▶ Velocidad nativa</button>
          <button class="secondary" data-rate="1.2">▶ Más rápido (reto)</button>
          <button class="secondary" id="stop">■ Parar</button>
        </div>
        <h3>Preguntas</h3>
        ${x.questions.map((q, i) => `<fieldset class="card" style="margin:8px 0"><legend lang="en">${i + 1}. ${esc(q.question)}</legend>
          ${q.options.map((o, j) => `<button class="secondary opt" data-q="${i}" data-o="${j}" lang="en">${esc(o)}</button>`).join("")}</fieldset>`).join("")}
        <p id="qscore" role="status"></p>
        <h3>Dictado</h3>
        ${x.dictation.map((d, i) => `<div style="margin:8px 0"><div class="row"><button class="secondary" data-d="${i}" aria-label="Escuchar frase ${i + 1}">▶ Frase ${i + 1}</button></div>
          <input type="text" data-di="${i}" lang="en" aria-label="Escribe la frase ${i + 1}"><p data-dr="${i}"></p></div>`).join("")}
        <button class="secondary" id="check">Corregir dictado</button>
        ${x.reductions?.length ? `<details style="margin-top:12px"><summary>Cómo suena de verdad (después de escuchar)</summary>
          <p class="muted">Los americanos unen y acortan palabras. Escucha cada trozo y compáralo con la forma escrita.</p>
          <ul class="clean">${x.reductions.map((r, i) => `<li><button class="secondary" data-red="${i}" aria-label="Escuchar ${esc(r.heard)}">▶</button>
            <strong lang="en">${esc(r.heard)}</strong> = <span lang="en">${esc(r.full)}</span><br><span class="muted">${esc(r.tip_es)}</span></li>`).join("")}</ul></details>` : ""}
        <details style="margin-top:12px"><summary>Ver transcripción y vocabulario</summary>
          <p lang="en" style="white-space:pre-line">${esc(x.passage)}</p>
          <ul class="clean">${x.vocab.map((v) => `<li><strong lang="en">${esc(v.term)}</strong> — ${esc(v.meaning_es)}</li>`).join("")}</ul>
        </details>
      </section>`;
    const ex = $("#ex");
    // dos hablantes distintos (hombre/mujer al azar) en cada ejercicio: el oído se acostumbra a muchas voces
    const pool = CFG.listenVoices || CFG.voices || [];
    const pick = (pre) => { const c = pool.filter((v) => v.startsWith(pre)); return c[Math.floor(Math.random() * c.length)]; };
    const pair = Math.random() < 0.5 ? [pick("af_"), pick("am_")] : [pick("am_"), pick("af_")];
    prefetch(pair, x.passage); // la voz local es gratis: se prepara el audio mientras lees las preguntas
    ex.querySelectorAll("[data-rate]").forEach((b) => b.onclick = () => speak(x.passage, +b.dataset.rate, pair));
    $("#stop").onclick = stopAudio;
    ex.querySelectorAll("[data-red]").forEach((b) => b.onclick = () => speak(x.reductions[b.dataset.red].heard, 1, pair));
    ex.querySelectorAll(".opt").forEach((b) => b.onclick = () => {
      const q = x.questions[b.dataset.q];
      const group = ex.querySelectorAll(`.opt[data-q="${b.dataset.q}"]`);
      if ([...group].some((g) => g.disabled)) return;
      group.forEach((g) => { g.disabled = true; if (+g.dataset.o === q.answer_index) g.classList.add("correct"); });
      answered++;
      if (+b.dataset.o === q.answer_index) correct++; else b.classList.add("wrong");
      $("#qscore").textContent = `${correct} de ${answered} correctas`;
      if (answered === x.questions.length) { S.listenLog.push({ date: today(), week: selWeek + 1, pct: Math.round((100 * correct) / answered) }); save(); }
    });
    ex.querySelectorAll("[data-d]").forEach((b) => b.onclick = () => speak(x.dictation[b.dataset.d], 0.9));
    $("#check").onclick = () => {
      x.dictation.forEach((d, i) => {
        const r = compare(d, ex.querySelector(`[data-di="${i}"]`).value);
        ex.querySelector(`[data-dr="${i}"]`).innerHTML = `${r.pct}% · ${r.html}`;
        if (r.pct < 80) addCard(`🎧 ${d}`, d, "Frase de dictado que costó");
      });
      x.vocab.forEach((v) => addCard(v.term, v.meaning_es, "Vocabulario de escucha"));
      markDone("listen"); save(); announce("Dictado corregido");
    };
  }
  if (auto) { // ejercicio ya preparado si lo hay; si no, se genera
    const i = (S.stock?.listen || []).findIndex((it) => it.week === currentWeek());
    if (i >= 0) { const [it] = S.stock.listen.splice(i, 1); save(); renderEx(it.x); showEx(); } else $("#gen").click();
  }
}

function shadow(el) {
  const w = WEEKS[selWeek];
  const pool = [...w.shadow, ...S.deck.filter((c) => !["Vocabulario de escucha", "Vocabulario de lectura", "Pronunciación"].includes(c.note)).slice(-5).map((c) => c.back.replace(/^🎧 /, ""))];
  let attempts = 0;
  el.innerHTML = `
    <section class="card">
      <h2>Pronunciación (shadowing) · semana ${selWeek + 1}</h2>
      <p class="muted">Escucha la frase, repítela imitando ritmo y entonación, y pulsa ■ al terminar. ${CFG.pronounce
        ? "La IA escucha tu audio y te dice qué palabras y sonidos corregir, comparando con un hablante americano."
        : "Sin GEMINI_API_KEY solo se comprueba qué palabras se reconocieron."}</p>
      <details class="say-key"><summary>Cómo leer la pronunciación</summary>
        <p class="muted">Debajo de cada frase está cómo suena en inglés americano, escrito para leerlo en español. La tilde marca la sílaba fuerte. Lo que no existe en español:</p>
        <ul class="clean muted">
          <li><strong>th</strong> = lengua entre los dientes, sin voz (<em lang="en">think</em>) · <strong>dh</strong> = igual pero con voz (<em lang="en">this</em>)</li>
          <li><strong>sh</strong> = «shh» de silencio · <strong>zh</strong> = como la «y» argentina (<em lang="en">usually</em>)</li>
          <li><strong>j</strong> = aire suave, como una «j» muy floja · <strong>z</strong> = «s» que zumba · <strong>v</strong> = labio de abajo con los dientes</li>
          <li><strong>r</strong> = la lengua no toca nada; entre vocales (<em lang="en">water</em> → uórer) es la «t» rápida americana</li>
          <li><strong>e</strong> sin tilde en sílaba débil suele ser una vocal relajada, casi muda</li>
        </ul>
        <p class="muted">La línea pequeña es el alfabeto fonético (IPA), por si lo conoces.</p>
      </details>
      ${pool.map((s, i) => `<div class="card"><p lang="en" data-t="${i}">${esc(s)}</p>
        <p class="say" data-ipa="${i}" aria-label="Pronunciación aproximada"></p>
        <div class="row"><button class="secondary" data-p="${i}" aria-label="Escuchar frase ${i + 1}">▶ Escuchar</button>
        <button class="secondary" data-s="${i}" aria-label="Escuchar frase ${i + 1} despacio">▶ Despacio</button>
        <button class="primary" data-r="${i}" aria-pressed="false">${ICON.mic} Repetir</button></div><div data-o="${i}" role="status" aria-live="polite"></div></div>`).join("")}
    </section>`;
  pool.forEach((t, i) => post("/api/ipa", { text: t }).then((r) => {
    const p = el.querySelector(`[data-ipa="${i}"]`);
    if (p) p.innerHTML = `<span class="say-es">${esc(r.es)}</span><span class="say-ipa" lang="en-fonipa">/${esc(r.ipa)}/</span>`;
  }).catch(() => {}));
  el.querySelectorAll("[data-p]").forEach((b) => b.onclick = () => speak(pool[b.dataset.p]));
  el.querySelectorAll("[data-s]").forEach((b) => b.onclick = () => speak(pool[b.dataset.s], 0.7));
  el.querySelectorAll("[data-r]").forEach((b) => b.onclick = async () => {
    const i = b.dataset.r, out = el.querySelector(`[data-o="${i}"]`), target = pool[i];
    // con Gemini: se evalúa el audio real; sin él, solo el texto reconocido
    const capture = CFG.pronounce
      ? async (_onInterim, onPhase) => {
        const r = await api("/api/pronounce", { audio: await recordWav(onPhase), target });
        if (!r.fallback) return r;
        showNet(r.fallback);
        return r.heard; // sin IA: se comparan las palabras que entendió Whisper en este Mac
      }
      : listenOnce;
    const r = await micFlow(b, out, { stopHTML: "■ Terminar", capture, busyText: "Analizando tu pronunciación… puede tardar hasta un minuto" });
    if (r == null) return;
    if (typeof r === "string") {
      const c = compare(target, r);
      out.className = ""; out.innerHTML = `<strong class="${c.pct >= 85 ? "good" : "error"}">${c.pct}%</strong> · ${c.html}<br><span class="muted">Oí: “${esc(r)}”</span>`;
    } else {
      out.className = ""; out.innerHTML = pronunciationHTML(r);
      S.pronLog.push({ date: today(), week: selWeek + 1, score: Math.round(r.score) });
      out.querySelectorAll("[data-say]").forEach((x) => x.onclick = () => speak(x.dataset.say, 0.8));
      r.words.filter((w) => !w.ok && w.issue_es).forEach((w) => addCard(`🗣 ${w.word}`, w.issue_es, "Pronunciación"));
      save();
    }
    if (++attempts >= 3) markDone("shadow");
  });
}

function pronunciationHTML(r) {
  const bad = r.words.filter((w) => !w.ok);
  return `
    <div class="ring-row">${ring(r.score, "Pronunciación")}<p>${esc(r.summary_es)}</p></div>
    <p lang="en" class="pron">${r.words.map((w) => w.ok ? `<span class="w-ok">${esc(w.word)}</span>`
      : `<button class="w-bad" data-say="${esc(w.word)}" aria-label="${esc(w.word)}: escuchar cómo se dice">${esc(w.word)}</button>`).join(" ")}</p>
    ${bad.length ? `<h3>Palabras a corregir</h3><ul class="clean">${bad.map((w) => `<li><button class="secondary" data-say="${esc(w.word)}" aria-label="Escuchar ${esc(w.word)}">▶</button> <strong lang="en">${esc(w.word)}</strong> — ${esc(w.issue_es)}</li>`).join("")}</ul>` : ""}
    ${r.sounds.length ? `<h3>Sonidos a practicar</h3><ul class="clean">${r.sounds.map((x) => `<li><strong>${esc(x.sound)}</strong> como en <button class="secondary" data-say="${esc(x.example)}" lang="en">▶ ${esc(x.example)}</button><br><span class="muted">${esc(x.tip_es)}</span></li>`).join("")}</ul>` : ""}
    <p><strong>Ritmo y entonación:</strong> ${esc(r.rhythm_es)}</p>
    <p class="muted">Oí: “<span lang="en">${esc(r.transcript)}</span>”</p>`;
}

function review(el) {
  const due = dueCards();
  if (!due.length) {
    el.innerHTML = `<section class="card"><h2>Repaso</h2><p>No hay tarjetas pendientes hoy. ${S.deck.length ? `Tienes ${S.deck.length} en total.` : "Se crean solas con tus errores de Conversación y Escucha."}</p></section>`;
    if (S.deck.length) markDone("review");
    return;
  }
  const c = due[0];
  el.innerHTML = `
    <section class="card">
      <h2>Repaso · ${due.length} pendientes</h2>
      <p class="muted">${esc(c.note)}</p>
      <p style="font-size:20px" lang="en">${esc(c.front)}</p>
      <p class="muted">Dilo en voz alta de forma correcta antes de mirar.</p>
      <button class="primary" id="show">Mostrar respuesta</button>
      <div id="back" hidden>
        <p style="font-size:20px"><strong lang="${/[áéíóúñ¿¡]/i.test(c.back) ? "es" : "en"}">${esc(c.back)}</strong></p>
        <div class="row"><button class="secondary" id="play" aria-label="Escuchar la respuesta">▶</button>
        <button class="secondary" id="no">No la sabía</button><button class="primary" id="yes">La sabía</button></div>
      </div>
    </section>`;
  $("#show").onclick = () => { $("#back").hidden = false; $("#show").hidden = true; $("#yes").focus(); };
  $("#play").onclick = () => speak(c.back);
  const grade = (ok) => {
    c.box = ok ? Math.min(c.box + 1, BOX_DAYS.length - 1) : 0;
    const d = new Date(); d.setDate(d.getDate() + (ok ? BOX_DAYS[c.box] : 0));
    c.due = ok ? d.toISOString().slice(0, 10) : today();
    if (!ok) S.deck.push(S.deck.splice(S.deck.indexOf(c), 1)[0]); // al final de la cola de hoy
    save(); review(el);
  };
  $("#yes").onclick = () => grade(true);
  $("#no").onclick = () => grade(false);
}

function test(el) {
  const listenRes = [], speakRes = PLACEMENT_SPEAK.map((t) => ({ ...t, text: "" }));
  let step = 0; // 0 intro, 1..8 escucha, luego habla, luego resultado
  const L = PLACEMENT_LISTEN.length;
  function render() {
    if (step === 0) {
      const welcome = !S.placement;
      el.innerHTML = `<section class="card"><h2>${welcome ? `Hola, ${esc(ME.name)}: primero, tu nivel` : "Test de nivel · habla y escucha"}</h2>
        ${welcome ? `<p>Antes de empezar el plan, 10 minutos para saber desde dónde partes. Así empiezas en la semana que te corresponde y no pierdes tiempo con lo que ya sabes.</p>` : ""}
        <p>Dos partes, unos 10 minutos: <strong>escucha</strong> (${L} audios, cada uno se puede oír ${PLAYS} veces) y <strong>habla</strong> (${PLACEMENT_SPEAK.length} preguntas; intenta hablar 30–60 segundos en cada una).</p>
        <p class="muted">Necesitas altavoces y micrófono. Si no puedes hablar ahora, también puedes escribir.</p>
        <div class="row"><button class="primary" id="go">Empezar el test</button>${welcome ? `<button class="secondary" id="skip">Ahora no, ir al plan</button>` : ""}</div></section>
        ${welcome ? "" : `<section class="card"><h2>Simulacro B2</h2>
        <p>Un examen de práctica de unos 25 minutos, con el formato de un examen oficial: dos audios a velocidad real y cuatro tareas de habla con tiempo. Te dice si ya llegas a B2.</p>
        <button class="secondary" id="toexam">Ir al simulacro</button></section>
        ${(S.readingMode || "auto") === "off" ? "" : `<section class="card"><h2>Test de lectura y escritura</h2>
        <p>Opcional y aparte: no cambia tu plan principal. Decide tu nivel y tu semana en el plan de lectura y escritura.${S.rw?.placement ? ` Último resultado: <strong>${esc(S.rw.placement.level)}</strong> (${esc(S.rw.placement.date)}).` : ""}</p>
        <button class="secondary" id="torw">${S.rw?.placement ? "Repetir el test" : "Hacer el test"}</button></section>`}`}`;
      $("#go").onclick = () => { step = 1; render(); };
      $("#skip")?.addEventListener("click", () => go("today"));
      $("#toexam")?.addEventListener("click", () => go("exam"));
      $("#torw")?.addEventListener("click", () => go("rwtest"));
    } else if (step <= L) {
      const it = PLACEMENT_LISTEN[step - 1];
      el.innerHTML = `<section class="card"><h2>Escucha ${step} de ${L}</h2>
        <button class="primary" id="play"></button>
        <fieldset class="card" style="margin-top:12px"><legend lang="en">${esc(it.q)}</legend>
        ${it.options.map((o, j) => `<button class="secondary opt" data-o="${j}" lang="en">${esc(o)}</button>`).join("")}
        <button class="secondary opt" data-o="-1">No lo entendí</button></fieldset></section>`;
      limitedPlay($("#play"), (onState) => speak(it.text, it.rate, undefined, onState));
      prefetch(undefined, it.text); // el audio se prepara mientras lees la pregunta
      if (step < L) prefetch(undefined, PLACEMENT_LISTEN[step].text);
      el.querySelectorAll(".opt").forEach((b) => b.onclick = () => {
        stopAudio();
        listenRes.push({ level: it.level, ok: +b.dataset.o === it.answer });
        step++; render();
      });
    } else if (step <= L + PLACEMENT_SPEAK.length) {
      const i = step - L - 1, t = speakRes[i];
      el.innerHTML = `<section class="card"><h2>Habla ${i + 1} de ${PLACEMENT_SPEAK.length}</h2>
        <p style="font-size:20px" lang="en">${esc(t.prompt)}</p>
        <div class="row"><button class="secondary" id="hear" aria-label="Escuchar la pregunta">▶</button>
        <button class="mic" id="mic" aria-pressed="false" aria-label="Grabar respuesta">${ICON.mic}</button></div>
        <p class="status muted" id="st" role="status"></p>
        <label for="ans" class="muted">Tu respuesta (dicta o escribe)</label><textarea id="ans" rows="5" lang="en">${esc(t.text)}</textarea>
        <div class="row" style="margin-top:8px"><button class="primary" id="next">${i + 1 < PLACEMENT_SPEAK.length ? "Siguiente" : "Ver mi nivel"}</button></div></section>`;
      $("#hear").onclick = () => speak(t.prompt);
      // el reconocimiento se corta en pausas: cada grabación se añade a lo ya dicho
      $("#mic").onclick = async (e) => {
        const ans = $("#ans"), before = ans.value.trim();
        const x = await micFlow(e.currentTarget, $("#st"), { onInterim: (y) => (ans.value = `${before} ${y}`.trim()), lock: [$("#next")] });
        if (x) { ans.value = `${before} ${x}`.trim(); $("#st").className = "status good"; $("#st").textContent = "Listo. Puedes grabar más o pulsar Siguiente."; }
      };
      $("#next").onclick = () => { t.text = $("#ans").value.trim(); step++; render(); };
    } else {
      el.innerHTML = `<section class="card"><h2>Calculando tu nivel…</h2><p class="status" id="st" role="status">Evaluando tus respuestas.</p></section>`;
      const byLevel = {};
      listenRes.forEach((r) => { byLevel[r.level] = byLevel[r.level] || { ok: 0, of: 0 }; byLevel[r.level].of++; if (r.ok) byLevel[r.level].ok++; });
      const listening = { correct: listenRes.filter((r) => r.ok).length, total: listenRes.length, byLevel };
      api("/api/placement", { listening, answers: speakRes }).then((r) => {
        S.placement = { ...r, date: today(), listening };
        S.start = today(); S.weekOffset = r.start_week - 1; selWeek = currentWeek(); save();
        el.innerHTML = `<section class="card"><h2>Tu nivel: ${esc(r.overall_cefr)}</h2>
          <p>Habla: <strong>${esc(r.speaking_cefr)}</strong> · Escucha: <strong>${listening.correct}/${listening.total}</strong></p>
          <p>${esc(r.summary_es)}</p>
          <h3>Puntos fuertes</h3><ul class="clean">${r.strengths_es.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
          <h3>A trabajar</h3><ul class="clean">${r.weaknesses_es.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
          <p>Empiezas hoy en la <strong>semana ${r.start_week}: ${esc(WEEKS[r.start_week - 1].theme)}</strong>.</p>
          <button class="primary" id="toplan">Ir al plan</button></section>`;
        $("#toplan").onclick = () => go("today");
        announce(`Nivel ${r.overall_cefr}`);
      }).catch((e) => {
        $("#st").className = "status error"; $("#st").textContent = e.message;
        $("#st").insertAdjacentHTML("afterend", `<button class="primary" id="retry">Reintentar</button>`);
        $("#retry").onclick = () => render();
      });
    }
    $("#view").focus();
  }
  render();
}

// ---------- lectura (extra): texto del nivel, preguntas, vocabulario a repaso ----------
function read(el) {
  const why = readingNeed(), log = S.readLog || [];
  if (!S.rw) {
    el.innerHTML = `<section class="card"><h2>Lectura y escritura</h2>
      <p>Un plan aparte del principal: tu plan de 12 semanas sigue centrado en hablar y escuchar, y este suma ${RW_PER_WEEK} sesiones por semana de lectura y escritura, con su propio nivel.</p>
      ${why ? `<p class="adapt">${ICON.target} <span>${esc(why)}</span></p>` : ""}
      <p>Empieza con un test corto (unos 15 minutos) para saber tu nivel de lectura y escritura y empezar en la semana que te toca.</p>
      <div class="row"><button class="primary" id="rwgo">Hacer el test de lectura y escritura</button><button class="secondary" id="rwskip">Empezar sin test (semana 1)</button></div></section>`;
    $("#rwgo").onclick = () => go("rwtest");
    $("#rwskip").onclick = () => { S.rw = { start: today(), weekOffset: 0 }; save(); read(el); sideStats(); };
    return;
  }
  const w = WEEKS[rwWeek()], n = rwWeekSessions(), p = S.rw.placement;
  const wlog = S.writeLog || [], mean = (l, k) => Math.round(l.reduce((a, e) => a + e[k], 0) / l.length);
  el.innerHTML = `<section class="card"><h2>Lectura y escritura · semana ${rwWeek() + 1} de 12</h2>
    <p class="muted">Plan aparte del principal · nivel ${esc(rwLevel())}${p ? ` · test del ${esc(p.date)}: ${esc(p.level)}` : ""} · esta semana <strong>${n} de ${RW_PER_WEEK}</strong> sesiones.
      Tema: <span lang="en">${esc(w.listen)}</span> · gramática: <span lang="en">${esc(w.grammar)}</span>.</p>
    <ol class="clean exam-parts"><li><strong>Lee</strong> el texto entero sin diccionario y responde las preguntas.</li>
      <li><strong>Escribe</strong> una respuesta corta al texto usando el vocabulario nuevo; la IA la corrige como en un examen B2.</li></ol>
    <button class="primary" id="gen">Generar ejercicio</button><p class="status" id="st" role="status"></p>
    ${log.length || wlog.length ? `<p class="muted">${log.length ? `Lecturas: ${log.length} · media ${mean(log, "pct")}%` : ""}${log.length && wlog.length ? " · " : ""}${wlog.length ? `Escritos: ${wlog.length} · media ${mean(wlog, "score")}/100` : ""}</p>` : ""}</section>
    <div id="ex"></div>
    <p><button class="link" id="rwreset">Repetir el test y reiniciar este plan</button></p>`;
  $("#rwreset").onclick = () => {
    if (!confirm("¿Reiniciar el plan de lectura y escritura? Se repite su test. El plan principal no cambia.")) return;
    delete S.rw; save(); go("rwtest");
  };
  $("#gen").onclick = async () => {
    const st = $("#st"), b = $("#gen"); b.disabled = true;
    st.className = "status muted"; st.innerHTML = `<span class="spinner" aria-hidden="true"></span>Preparando el ejercicio…`;
    try { render(await api("/api/reading", { topic: w.listen, grammar: w.grammar, level: rwLevel() })); st.textContent = ""; showEx(); }
    catch (e) {
      const x = fromStock("read", e, rwWeek());
      if (x) { render(x); showEx(); st.className = "status good"; st.textContent = "Sin IA ahora mismo: usas una lectura ya preparada. La corrección de la escritura necesitará conexión."; }
      else { st.className = "status error"; st.textContent = e.code ? `${e.message} No hay lecturas guardadas todavía: se preparan solas cuando hay conexión.` : e.message; }
    }
    b.disabled = false;
  };
  function render(x) {
    let correct = 0, answered = 0;
    $("#ex").innerHTML = `<section class="card">
      <h2 lang="en">${esc(x.title)}</h2><p class="muted">${esc(x.genre)}</p>
      <div class="reading" lang="en">${x.text.split(/\n\s*\n/).map((p) => `<p>${esc(p.trim())}</p>`).join("")}</div>
      <h3>Preguntas</h3>
      ${x.questions.map((q, k) => `<fieldset class="card"><legend lang="en">${k + 1}. ${esc(q.question)}</legend>
        ${q.options.map((o, j) => `<button class="secondary opt" data-q="${k}" data-o="${j}" lang="en">${esc(o)}</button>`).join("")}</fieldset>`).join("")}
      <p class="status" id="qscore" role="status"></p>
      <h3>Vocabulario para usar al hablar</h3>
      <ul class="clean">${x.vocab.map((v, i) => `<li><strong lang="en">${esc(v.term)}</strong> — ${esc(v.meaning_es)}<br>
        <span class="muted" lang="en">${esc(v.example)}</span> <button class="secondary" data-say="${i}" aria-label="Escuchar el ejemplo">▶</button></li>`).join("")}</ul>
      <div class="row"><button class="secondary" id="addv">Añadir el vocabulario a Repaso</button><button class="secondary" id="hear">▶ Escuchar el texto</button></div>
      <p class="status" id="vst" role="status"></p></section>
      <section class="card" id="write">
        <h2>Escritura</h2>
        <p>${esc(x.writing_task.prompt_es)}</p>
        <p class="muted" lang="en">${esc(x.writing_task.prompt_en)}</p>
        <p class="muted">Entre ${esc(x.writing_task.words)} palabras. Intenta usar al menos 2 expresiones de la lista. Sin traductor: aquí cuenta lo que tú sabes escribir.</p>
        <label for="wtext" class="muted">Tu texto</label>
        <textarea id="wtext" rows="9" lang="en" spellcheck="false"></textarea>
        <p class="muted" id="wcount" aria-live="polite">0 palabras</p>
        <button class="primary" id="wsend">Corregir mi texto</button>
        <p class="status" id="wst" role="status"></p><div id="wfb"></div>
      </section>`;
    $("#ex").querySelectorAll(".opt").forEach((b) => b.onclick = () => {
      const q = x.questions[b.dataset.q], group = $("#ex").querySelectorAll(`.opt[data-q="${b.dataset.q}"]`);
      if ([...group].some((g) => g.disabled)) return;
      group.forEach((g) => { g.disabled = true; if (+g.dataset.o === q.answer_index) g.classList.add("correct"); });
      answered++;
      if (+b.dataset.o === q.answer_index) correct++; else b.classList.add("wrong");
      $("#qscore").textContent = `${correct} de ${answered} correctas`;
      if (answered === x.questions.length) {
        S.readLog = [...(S.readLog || []), { date: today(), week: rwWeek() + 1, rw: true, pct: Math.round((100 * correct) / answered) }];
        S.days[dayKey()] = { ...(S.days[dayKey()] || {}), read: true }; save(); sideStats();
      }
    });
    $("#ex").querySelectorAll("[data-say]").forEach((b) => b.onclick = () => speak(x.vocab[b.dataset.say].example));
    $("#hear").onclick = () => speak(x.text);
    $("#addv").onclick = () => {
      // la tarjeta pide decirlo en inglés a partir del significado: vocabulario activo, para hablar
      x.vocab.forEach((v) => addCard(v.meaning_es, v.term, "Vocabulario de lectura"));
      save(); $("#addv").disabled = true;
      $("#vst").className = "status good"; $("#vst").textContent = `${x.vocab.length} tarjetas añadidas a Repaso.`;
    };
    const words = () => ($("#wtext").value.trim().match(/\S+/g) || []).length;
    $("#wtext").oninput = () => { $("#wcount").textContent = `${words()} palabras`; };
    $("#wsend").onclick = async () => {
      const st = $("#wst"), b = $("#wsend");
      if (words() < 40) { st.className = "status error"; st.textContent = "Escribe un poco más (al menos 40 palabras) para poder corregirlo."; return $("#wtext").focus(); }
      b.disabled = true; st.className = "status muted"; st.innerHTML = `<span class="spinner" aria-hidden="true"></span>Corrigiendo tu texto…`;
      try {
        const r = await api("/api/writing", { task: x.writing_task.prompt_en, words: x.writing_task.words, vocab: x.vocab.map((v) => v.term), text: $("#wtext").value });
        r.corrections.forEach((c) => addCard(c.original, c.corrected, c.explanation_es));
        S.writeLog = [...(S.writeLog || []), { date: today(), week: rwWeek() + 1, rw: true, score: Math.round(r.score), cefr: r.cefr }];
        S.days[dayKey()] = { ...(S.days[dayKey()] || {}), write: true }; save();
        st.textContent = "";
        $("#wfb").innerHTML = `<div class="ring-row">${ring(r.score, "Escritura")}<div><p><span class="score">${esc(r.cefr)}</span> <span class="muted">nivel estimado</span></p>
          <p>${esc(r.summary_es)}</p>${r.task_done ? "" : `<p class="status error">No cumple del todo la tarea (extensión, contenido o registro): revísalo.</p>`}</div></div>
          ${r.corrections.length ? `<h3>Correcciones</h3><ul class="clean">${r.corrections.map((c) => `<li><s lang="en">${esc(c.original)}</s> → <strong lang="en">${esc(c.corrected)}</strong><br><span class="muted">${esc(c.explanation_es)}</span></li>`).join("")}</ul>
          <p class="muted">Se añadieron ${r.corrections.length} tarjetas a Repaso.</p>` : ""}
          <details><summary>Ver tu texto mejorado (B2)</summary><p lang="en" style="white-space:pre-line">${esc(r.improved)}</p>
          <button class="secondary" id="whear">▶ Escucharlo</button></details>`;
        $("#whear").onclick = () => speak(r.improved);
        announce(`Escritura ${r.cefr}`);
      } catch (e) { st.className = "status error"; st.textContent = e.message; }
      b.disabled = false;
    };
    $("#ex").querySelector("h2").focus?.();
  }
}

// ---------- test de lectura y escritura (aparte del test principal) → nivel y semana de su plan ----------
const rwCefr = (t) => (t >= 75 ? "B2+" : t >= 62 ? "B2" : t >= 50 ? "B1+" : t >= 35 ? "B1" : "A2");
const RW_START = { A2: 1, B1: 3, "B1+": 5, B2: 8, "B2+": 11 };
function rwtest(el) {
  let X = null, step = 0; const picks = [];
  function render() {
    stopAudio();
    if (step === 0) {
      el.innerHTML = `<section class="card"><h2>Test de lectura y escritura</h2>
        <p>Es aparte del test principal (habla y escucha) y solo decide tu plan de lectura y escritura. Unos 15 minutos:</p>
        <ol class="clean exam-parts"><li><strong>Lee</strong> un texto entre B1 y B2 y responde 4 preguntas, sin diccionario.</li>
          <li><strong>Escribe</strong> una respuesta corta al texto (80-120 palabras), sin traductor.</li></ol>
        <button class="primary" id="go">Empezar</button><p class="status" id="st" role="status"></p></section>`;
      $("#go").onclick = async () => {
        const st = $("#st"); $("#go").disabled = true;
        st.className = "status muted"; st.innerHTML = `<span class="spinner" aria-hidden="true"></span>Preparando el test…`;
        try { X = await api("/api/reading", { topic: "everyday life and work in the United States", level: "B1+ (placement test: mix B1 and B2 difficulty)" }); step = 1; render(); }
        catch (e) { st.className = "status error"; st.textContent = e.message; $("#go").disabled = false; }
      };
    } else if (step === 1) {
      el.innerHTML = `<section class="card"><h2>Parte 1 de 2 · Lectura</h2>
        <h3 lang="en">${esc(X.title)}</h3>
        <div class="reading" lang="en">${X.text.split(/\n\s*\n/).map((p) => `<p>${esc(p.trim())}</p>`).join("")}</div>
        ${X.questions.map((q, k) => `<fieldset class="card"><legend lang="en">${k + 1}. ${esc(q.question)}</legend>
          ${q.options.map((o, j) => `<button class="secondary opt" data-q="${k}" data-o="${j}" aria-pressed="${picks[k] === j}" lang="en">${esc(o)}</button>`).join("")}</fieldset>`).join("")}
        <button class="primary" id="next">Pasar a escribir</button></section>`;
      el.querySelectorAll(".opt").forEach((b) => b.onclick = () => {
        picks[b.dataset.q] = +b.dataset.o;
        el.querySelectorAll(`.opt[data-q="${b.dataset.q}"]`).forEach((x) => x.setAttribute("aria-pressed", x === b));
      });
      $("#next").onclick = () => {
        const missing = X.questions.filter((_, k) => picks[k] == null).length;
        if (missing && !confirm(`Te ${missing === 1 ? "falta 1 pregunta" : `faltan ${missing} preguntas`}; contará como fallo. ¿Seguir?`)) return;
        step = 2; render();
      };
    } else {
      el.innerHTML = `<section class="card"><h2>Parte 2 de 2 · Escritura</h2>
        <p>${esc(X.writing_task.prompt_es)}</p><p class="muted" lang="en">${esc(X.writing_task.prompt_en)}</p>
        <p class="muted">Entre ${esc(X.writing_task.words)} palabras.</p>
        <label for="wtext" class="muted">Tu texto</label><textarea id="wtext" rows="9" lang="en" spellcheck="false"></textarea>
        <p class="muted" id="wcount" aria-live="polite">0 palabras</p>
        <button class="primary" id="send">Terminar y ver mi nivel</button><p class="status" id="st" role="status"></p></section>`;
      const words = () => ($("#wtext").value.trim().match(/\S+/g) || []).length;
      $("#wtext").oninput = () => { $("#wcount").textContent = `${words()} palabras`; };
      $("#send").onclick = async () => {
        const st = $("#st");
        if (words() < 40) { st.className = "status error"; st.textContent = "Escribe al menos 40 palabras para poder evaluarte."; return $("#wtext").focus(); }
        $("#send").disabled = true; st.className = "status muted"; st.innerHTML = `<span class="spinner" aria-hidden="true"></span>Evaluando…`;
        try {
          const r = await api("/api/writing", { task: X.writing_task.prompt_en, words: X.writing_task.words, text: $("#wtext").value });
          const R = Math.round((100 * X.questions.filter((q, k) => picks[k] === q.answer_index).length) / X.questions.length);
          const W = Math.max(0, Math.min(100, Math.round(r.score))), level = rwCefr(Math.round((R + W) / 2)), week = RW_START[level];
          S.rw = { start: today(), weekOffset: week - 1, placement: { date: today(), level, read: R, write: W } };
          r.corrections.forEach((c) => addCard(c.original, c.corrected, c.explanation_es));
          save(); sideStats();
          el.innerHTML = `<section class="card"><h2>Lectura y escritura: ${esc(level)}</h2>
            <div class="ring-row">${ring(R, "Lectura")}${ring(W, "Escritura")}</div>
            <p>${esc(r.summary_es)}</p>
            ${r.corrections.length ? `<h3>Errores a corregir</h3><ul class="clean">${r.corrections.map((c) => `<li><s lang="en">${esc(c.original)}</s> → <strong lang="en">${esc(c.corrected)}</strong><br><span class="muted">${esc(c.explanation_es)}</span></li>`).join("")}</ul>` : ""}
            <p>Tu plan de lectura y escritura empieza en la <strong>semana ${week}</strong>, con ${RW_PER_WEEK} sesiones por semana. Tu plan principal de habla y escucha no cambia.</p>
            <button class="primary" id="tor">Ir a Leer y escribir</button></section>`;
          $("#tor").onclick = () => go("read");
          announce(`Lectura y escritura ${level}`);
        } catch (e) { st.className = "status error"; st.textContent = e.message; $("#send").disabled = false; }
      };
    }
    $("#view").focus();
  }
  render();
}

// ---------- simulacro B2: escucha (2 partes, 2 escuchas) + habla (4 tareas) → nota y veredicto ----------
const verdict = (l, s, t) => (l < 50 || s < 50 ? (t >= 45 ? "Cerca de B2" : "Aún por debajo de B2")
  : t >= 75 ? "B2 con margen" : t >= 60 ? "B2 alcanzado" : t >= 45 ? "Cerca de B2" : "Aún por debajo de B2");
function exam(el) {
  let X = null, step = 0, pair = [];
  const picks = [[], []], speakRes = [];
  const pool = () => CFG.listenVoices || CFG.voices || [];
  const pickVoice = (pre) => { const c = pool().filter((v) => v.startsWith(pre)); return c[Math.floor(Math.random() * c.length)]; };
  const history = () => (S.exams || []).length ? `<h3>Tus simulacros</h3><div class="table-wrap"><table><thead><tr><th scope="col">Fecha</th><th scope="col">Escucha</th><th scope="col">Habla</th><th scope="col">Total</th><th scope="col">Resultado</th></tr></thead>
    <tbody>${S.exams.slice().reverse().map((e) => `<tr><td>${esc(e.date)}</td><td>${e.listen}</td><td>${e.speak}</td><td><strong>${e.total}</strong></td><td>${esc(e.verdict)}</td></tr>`).join("")}</tbody></table></div>` : "";
  function render() {
    stopAudio();
    const nL = X?.listening.length || 2, nS = X?.speaking.length || 4;
    if (step === 0) {
      el.innerHTML = `<section class="card"><h2>Simulacro B2</h2>
        <p>Unos 25 minutos, como el día del examen. Hazlo sin interrupciones, con auriculares y sin mirar el diccionario.</p>
        <ol class="clean exam-parts">
          <li><strong>Escucha · 2 partes.</strong> Una conversación y un monólogo a velocidad real. Cada audio se puede oír <strong>${PLAYS} veces</strong>; las preguntas se ven mientras escuchas. No hay transcripción hasta el final.</li>
          <li><strong>Habla · 4 tareas.</strong> Entrevista, turno largo, debate y opinión. Cada una tiene un tiempo sugerido: llénalo, porque una respuesta corta no llega a B2.</li>
        </ol>
        <p class="muted">Resultado: escucha y habla sobre 100 cada una, y un total. Para B2 hacen falta 60 de total y al menos 50 en cada parte.</p>
        <button class="primary" id="start">Empezar simulacro</button><p class="status" id="st" role="status"></p>
        ${history()}</section>`;
      $("#start").onclick = async () => {
        const b = $("#start"), st = $("#st"); b.disabled = true;
        st.className = "status"; st.textContent = "Preparando tu examen… puede tardar hasta un minuto.";
        try {
          X = await api("/api/exam", {});
          pair = Math.random() < 0.5 ? [pickVoice("af_"), pickVoice("am_")] : [pickVoice("am_"), pickVoice("af_")];
          prefetch(pair, ...X.listening.map((l) => l.passage)); // el audio se prepara mientras lees las instrucciones
          X.speaking.forEach((t) => speakRes.push({ ...t, text: "" }));
          step = 1; render();
        } catch (e) { st.className = "status error"; st.textContent = e.message; b.disabled = false; }
      };
    } else if (step <= nL) {
      const i = step - 1, part = X.listening[i], ans = picks[i];
      el.innerHTML = `<section class="card"><h2>Escucha · parte ${step} de ${nL}</h2>
        <p class="muted">${i === 0 ? "Una conversación entre dos personas." : "Una persona hablando."} Lee las preguntas, luego pulsa escuchar. Puedes oírlo ${PLAYS} veces.</p>
        <button class="primary" id="play"></button>
        ${part.questions.map((q, k) => `<fieldset class="card"><legend lang="en">${k + 1}. ${esc(q.question)}</legend>
          ${q.options.map((o, j) => `<button class="secondary opt" data-q="${k}" data-o="${j}" aria-pressed="${ans[k] === j}" lang="en">${esc(o)}</button>`).join("")}</fieldset>`).join("")}
        <div class="row"><button class="primary" id="next">${step < nL ? "Siguiente parte" : "Pasar a hablar"}</button></div></section>`;
      limitedPlay($("#play"), (onState) => speak(part.passage, 1, pair, onState));
      el.querySelectorAll(".opt").forEach((b) => b.onclick = () => {
        ans[b.dataset.q] = +b.dataset.o;
        el.querySelectorAll(`.opt[data-q="${b.dataset.q}"]`).forEach((x) => x.setAttribute("aria-pressed", x === b));
      });
      $("#next").onclick = () => {
        const missing = part.questions.filter((_, k) => ans[k] == null).length;
        if (missing && !confirm(`Te ${missing === 1 ? "falta 1 pregunta" : `faltan ${missing} preguntas`}; contará${missing === 1 ? "" : "n"} como fallo${missing === 1 ? "" : "s"}. ¿Seguir?`)) return;
        step++; render();
      };
    } else if (step <= nL + nS) {
      const i = step - nL - 1, t = speakRes[i];
      el.innerHTML = `<section class="card"><h2>Habla ${i + 1} de ${nS} · ${esc(t.part)}</h2>
        <p style="font-size:20px" lang="en">${esc(t.prompt)}</p>
        <p class="muted">Habla unos <strong>${Math.round(t.seconds)} segundos</strong>. Piensa 10 segundos y empieza; usa conectores (however, on the other hand, for example…).</p>
        <div class="row"><button class="secondary" id="hear" aria-label="Escuchar la pregunta">▶</button>
        <button class="mic" id="mic" aria-pressed="false" aria-label="Grabar respuesta">${ICON.mic}</button></div>
        <p class="status muted" id="st" role="status"></p>
        <label for="ans" class="muted">Tu respuesta (dicta o escribe)</label><textarea id="ans" rows="5" lang="en">${esc(t.text)}</textarea>
        <div class="row" style="margin-top:8px"><button class="primary" id="next">${i + 1 < nS ? "Siguiente tarea" : "Terminar y corregir"}</button></div></section>`;
      $("#hear").onclick = () => speak(t.prompt);
      $("#mic").onclick = async (e) => {
        const a = $("#ans"), before = a.value.trim();
        const x = await micFlow(e.currentTarget, $("#st"), { onInterim: (y) => (a.value = `${before} ${y}`.trim()), lock: [$("#next")] });
        if (x) { a.value = `${before} ${x}`.trim(); $("#st").className = "status good"; $("#st").textContent = "Listo. Puedes grabar más o pasar a la siguiente."; }
      };
      $("#next").onclick = () => { t.text = $("#ans").value.trim(); step++; render(); };
    } else {
      el.innerHTML = `<section class="card"><h2>Corrigiendo tu simulacro…</h2><p class="status" id="st" role="status">El examinador está evaluando tus respuestas orales.</p></section>`;
      const total = X.listening.reduce((a, l) => a + l.questions.length, 0);
      const correct = X.listening.reduce((a, l, i) => a + l.questions.filter((q, k) => picks[i][k] === q.answer_index).length, 0);
      const L = Math.round((100 * correct) / total);
      api("/api/exam/grade", { answers: speakRes }).then((g) => {
        const Sp = Math.max(0, Math.min(100, Math.round(g.speaking_score))), T = Math.round((L + Sp) / 2), v = verdict(L, Sp, T);
        S.exams = [...(S.exams || []), { date: today(), week: currentWeek() + 1, listen: L, speak: Sp, total: T, verdict: v, cefr: g.speaking_cefr, grammar: g.grammar, vocabulary: g.vocabulary }];
        save();
        const crit = [["Gramática", g.grammar], ["Vocabulario", g.vocabulary], ["Organización del discurso", g.discourse], ["Fluidez", g.fluency]];
        el.innerHTML = `<section class="card"><h2>${esc(v)}</h2>
          <div class="ring-row">${ring(L, "Escucha")}${ring(Sp, "Habla")}${ring(T, "Total")}</div>
          <p>Escucha: <strong>${correct} de ${total}</strong> · Habla: <strong>${esc(g.speaking_cefr)}</strong>. Para B2: total 60 o más y al menos 50 en cada parte.</p>
          <p>${esc(g.summary_es)}</p>
          <h3>Habla por criterios (de 0 a 5; 3 es un B2 sólido)</h3>
          <ul class="clean crit">${crit.map(([n, x]) => `<li><span>${n}</span><span class="crit-bar" aria-hidden="true"><i style="width:${Math.max(0, Math.min(5, x)) * 20}%"></i></span><strong>${Math.round(x * 10) / 10}</strong></li>`).join("")}</ul>
          <h3>Puntos fuertes</h3><ul class="clean">${g.strengths_es.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
          <h3>Antes del examen real, corrige esto</h3><ul class="clean">${g.priorities_es.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
          ${X.listening.map((l, i) => `<details><summary>Revisar escucha, parte ${i + 1}: ${esc(l.title)}</summary>
            <p lang="en" style="white-space:pre-line">${esc(l.passage)}</p>
            <ol class="clean">${l.questions.map((q, k) => { const me2 = picks[i][k], ok = me2 === q.answer_index; return `<li lang="en">${esc(q.question)}<br>
              <span class="${ok ? "good" : "error"}">${ok ? "✓" : "✗"} Tu respuesta: ${me2 == null ? "(sin responder)" : esc(q.options[me2])}</span>${ok ? "" : `<br><span class="good">Correcta: ${esc(q.options[q.answer_index])}</span>`}</li>`; }).join("")}</ol>
          </details>`).join("")}
          <div class="row" style="margin-top:16px"><button class="primary" id="again">Hacer otro simulacro</button><button class="secondary" id="toplan">Ir al plan</button></div></section>`;
        $("#again").onclick = () => exam(el);
        $("#toplan").onclick = () => go("today");
        announce(v);
      }).catch((e) => {
        $("#st").className = "status error"; $("#st").textContent = e.message;
        $("#st").insertAdjacentHTML("afterend", `<button class="primary" id="retry">Reintentar la corrección</button>`);
        $("#retry").onclick = () => render();
      });
    }
    $("#view").focus();
  }
  render();
}

speechSynthesis.onvoiceschanged = () => { if (location.hash === "#today" || !location.hash) go("today"); };
// un perfil recién creado empieza por el test de nivel: así el plan arranca en la semana que le toca
go(PROFILES.created ? "test" : views[location.hash.slice(1)] ? location.hash.slice(1) : "today");
