// Backend de B2 Coach dentro de la app de Android: atiende las mismas rutas /api/* que server.mjs,
// pero en el propio teléfono. La IA va directa a Gemini con la clave que pones en Ajustes;
// el progreso se guarda en archivos de la app y, si lo vinculas, en el progreso.json de tu Drive.
import { Capacitor, registerPlugin } from "@capacitor/core";
import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import { Preferences } from "@capacitor/preferences";
import { TextToSpeech } from "@capacitor-community/text-to-speech";
import { SpeechRecognition } from "@capacitor-community/speech-recognition";
import { createUsage } from "../core/usage.mjs";
import { createGemini, geminiTranscribe, BLIND_PROMPT, makeAI, esWord, VOICES, ALL_VOICES, ttsParts } from "../core/ai.mjs";

const CloudFile = registerPlugin("CloudFile"); // android/…/CloudFilePlugin.java

if (Capacitor.isNativePlatform()) {
  const realFetch = window.fetch.bind(window);
  const fail = (status, msg, code) => { throw Object.assign(new Error(msg), { status, code }); };

  // ---------- archivos de la app ----------
  const read = (path) => Filesystem.readFile({ path, directory: Directory.Data, encoding: Encoding.UTF8 }).then((r) => JSON.parse(r.data), () => null);
  const write = (path, obj) => Filesystem.writeFile({ path, directory: Directory.Data, encoding: Encoding.UTF8, recursive: true, data: JSON.stringify(obj) });
  const list = (path) => Filesystem.readdir({ path, directory: Directory.Data }).then((r) => r.files.map((f) => f.name), () => []);
  const remove = (path) => Filesystem.deleteFile({ path, directory: Directory.Data }).catch(() => {});

  // ---------- clave de Gemini ----------
  // consumo de IA en este teléfono (últimas 1000 llamadas, en el almacenamiento de la app)
  let curRoute = null;
  const usage = createUsage({
    load: (() => { try { return JSON.parse(localStorage.getItem("ai-usage") || "[]"); } catch { return []; } })(),
    persist: (_, rows) => localStorage.setItem("ai-usage", JSON.stringify(rows.slice(-1000))),
    context: () => ({ route: curRoute }),
  });
  const usageRoute = (b) => { if (b.clear) { usage.clear(); localStorage.removeItem("ai-usage"); } return usage.summary(Number(b.days) || 0); };
  let key = "", gemini = createGemini({ key });
  const metered = (a) => usage.meter("gemini", gemini)(a);
  const ready = Preferences.get({ key: "gemini" }).then(({ value }) => { key = value || ""; gemini = createGemini({ key }); });
  const needKey = () => key || fail(400, "Pon tu clave de Gemini en Ajustes → Clave de Gemini.");
  const AI = makeAI({
    json: (a) => (needKey(), metered(a)),
    chatReply: (a) => (needKey(), metered(a)),
    blindTranscript: (audio) => geminiTranscribe(metered, audio, BLIND_PROMPT),
  });

  // ---------- perfiles (como en el Mac: PIN opcional, 5 fallos → 30 s de espera) ----------
  let active = Number(sessionStorage.getItem("b2.active")) || null, failures = 0, lockedUntil = 0;
  const setActive = (id) => { active = id; id ? sessionStorage.setItem("b2.active", id) : sessionStorage.removeItem("b2.active"); };
  const me = () => active ?? fail(401, "Elige tu perfil para continuar.");
  const profiles = async () => (await read("profiles.json")) || { next: 1, list: [] };
  const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
  async function pbkdf2(pin, salt) {
    const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(String(pin)), "PBKDF2", false, ["deriveBits"]);
    return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: 150000 }, k, 256));
  }
  const hashPin = async (pin) => { const salt = hex(crypto.getRandomValues(new Uint8Array(16))); return `${salt}:${await pbkdf2(pin, salt)}`; };
  const pinOk = async (pin, stored) => { const [salt, h] = stored.split(":"); return (await pbkdf2(pin || "", salt)) === h; };
  function cleanName(name) {
    name = String(name || "").trim().replace(/\s+/g, " ");
    if (!name || name.length > 30) fail(400, "Escribe un nombre de 1 a 30 caracteres.");
    return name;
  }
  const checkPin = (pin) => { if (pin != null && pin !== "" && !/^\d{4,8}$/.test(String(pin))) fail(400, "El PIN debe tener de 4 a 8 números."); };
  const profilesList = async () => ({ active, profiles: (await profiles()).list.map(({ id, name, pin }) => ({ id, name, hasPin: !!pin })).sort((a, b) => a.name.localeCompare(b.name)) });
  async function profileCreate({ name, pin }) {
    name = cleanName(name); checkPin(pin);
    const P = await profiles();
    if (P.list.some((p) => p.name.toLowerCase() === name.toLowerCase())) fail(409, "Ya hay un perfil con ese nombre.");
    const p = { id: P.next++, name, pin: pin ? await hashPin(String(pin)) : null, created_at: new Date().toISOString() };
    P.list.push(p); await write("profiles.json", P);
    setActive(p.id);
    return profilesList();
  }
  async function login({ id, pin }) {
    if (Date.now() < lockedUntil) fail(429, "Demasiados intentos. Espera 30 segundos.");
    const p = (await profiles()).list.find((x) => x.id === Number(id)) ?? fail(404, "Ese perfil no existe.");
    if (p.pin && !(await pinOk(pin, p.pin))) {
      if (++failures >= 5) { failures = 0; lockedUntil = Date.now() + 30000; }
      fail(403, "PIN incorrecto.");
    }
    failures = 0; setActive(p.id);
    return profilesList();
  }
  const logout = async () => { setActive(null); return profilesList(); };
  async function profileUpdate({ name, pin }) {
    const P = await profiles(), p = P.list.find((x) => x.id === me());
    if (name != null) {
      name = cleanName(name);
      if (P.list.some((x) => x.id !== p.id && x.name.toLowerCase() === name.toLowerCase())) fail(409, "Ya hay un perfil con ese nombre.");
      p.name = name;
    }
    if (pin != null) { checkPin(pin); p.pin = pin ? await hashPin(String(pin)) : null; }
    await write("profiles.json", P);
    return profilesList();
  }

  // ---------- progreso y copias por día (90) ----------
  const localDay = () => new Date().toLocaleDateString("sv");
  const snapDir = (id) => `snaps-${id}`;
  async function snapshot(id, day, row) {
    await write(`${snapDir(id)}/${day.replace(/[^\d -:a-záéíóúñ()]/gi, "")}.json`, row);
    const days = (await list(snapDir(id))).sort();
    for (const f of days.slice(0, -90)) await remove(`${snapDir(id)}/${f}`);
  }
  async function stateGet() {
    const id = me();
    await cloudPull(id);
    const row = await read(`state-${id}.json`);
    return row ? { state: JSON.parse(row.json), updated_at: row.updated_at } : {};
  }
  async function stateSave({ state, keepPrevious }) {
    const id = me();
    if (!state || typeof state !== "object" || Array.isArray(state)) fail(400, "Progreso no válido.");
    const json = JSON.stringify(state), now = new Date().toISOString();
    if (json.length > 5e6) fail(413, "Progreso demasiado grande.");
    const prev = await read(`state-${id}.json`);
    if (keepPrevious && prev) await snapshot(id, `${new Date().toLocaleString("sv").slice(0, 16)} (antes de reemplazar)`, prev);
    const row = { json, updated_at: now };
    await write(`state-${id}.json`, row);
    await snapshot(id, localDay(), row);
    cloudSchedule(id);
    return { updated_at: now };
  }
  async function backupsList() {
    const id = me(), days = (await list(snapDir(id))).sort().reverse();
    const backups = [];
    for (const f of days) { const r = await read(`${snapDir(id)}/${f}`); if (r) backups.push({ day: f.replace(/\.json$/, ""), updated_at: r.updated_at, size: r.json.length }); }
    return { cloud: cloudStatus.get(id) || null, backups };
  }
  async function backupRestore({ day }) {
    const r = (await read(`${snapDir(me())}/${String(day || "")}.json`)) ?? fail(404, "No hay copia de ese día.");
    return { state: JSON.parse(r.json) };
  }

  // ---------- progreso compartido: el progreso.json de Drive que eliges (permiso solo para ese archivo) ----------
  const cloudStatus = new Map(), cloudPending = new Map();
  const linkOf = async (id) => (await Preferences.get({ key: `cloud.${id}` })).value;
  async function cloudSchedule(id) {
    if (!(await linkOf(id))) return;
    clearTimeout(cloudPending.get(id));
    cloudPending.set(id, setTimeout(() => cloudWrite(id), 15000));
  }
  async function cloudWrite(id) {
    clearTimeout(cloudPending.get(id)); cloudPending.delete(id);
    const uri = await linkOf(id), row = await read(`state-${id}.json`);
    if (!uri || !row) return null;
    const name = (await profiles()).list.find((p) => p.id === id)?.name;
    try {
      await CloudFile.write({ uri, text: JSON.stringify({ app: "b2coach", version: 1, exported_at: new Date().toISOString(), updated_at: row.updated_at, device: "android", profile: name, state: JSON.parse(row.json) }, null, 2) });
      cloudStatus.set(id, { at: new Date().toISOString(), folder: "Drive (progreso.json)" });
    } catch (e) { cloudStatus.set(id, { error: `No se pudo escribir en Drive: ${e.message}` }); }
    return cloudStatus.get(id);
  }
  // si el archivo trae un progreso guardado después del de aquí (en el Mac), se adopta; el de aquí queda en Copias
  async function cloudPull(id) {
    const uri = await linkOf(id);
    if (!uri) return false;
    let f;
    try { f = JSON.parse((await CloudFile.read({ uri })).text); } catch { return false; }
    const row = await read(`state-${id}.json`);
    if (f?.app !== "b2coach" || !f.state || typeof f.updated_at !== "string" || (row && !(f.updated_at > row.updated_at))) return false;
    if (row) await snapshot(id, `${new Date().toLocaleString("sv").slice(0, 16)} (antes de traer de la nube)`, row);
    await write(`state-${id}.json`, { json: JSON.stringify(f.state), updated_at: f.updated_at });
    cloudStatus.set(id, { at: new Date().toISOString(), folder: `Drive · traído (guardado en ${f.device === "mac" ? "el Mac" : "otro equipo"})` });
    return true;
  }

  // ---------- pronunciación escrita: espeak (wasm) en el teléfono ----------
  const ipaCache = new Map();
  async function ipa({ text }) {
    text = String(text || "").slice(0, 500);
    if (!ipaCache.has(text)) {
      const { phonemize } = await import("phonemizer");
      const out = (await phonemize(text, "en-us")).join(" · ");
      ipaCache.set(text, { ipa: out, es: out.split(" ").map((w) => (w === "·" ? "·" : esWord(w))).join(" ") });
    }
    return ipaCache.get(text);
  }

  // ---------- voz natural: Kokoro en un worker (tts-worker.js); cada audio se guarda y no se vuelve a generar ----------
  let worker, nextId = 0;
  const pending = new Map();
  function synth(parts) {
    if (!worker) {
      worker = new Worker("tts-worker.js", { type: "module" });
      worker.onmessage = ({ data }) => {
        if (data.type === "progress") return window.B2_MOBILE?.onVoiceProgress?.(data);
        const p = pending.get(data.id); pending.delete(data.id);
        data.type === "audio" ? p?.resolve(data) : p?.reject(new Error(data.error));
      };
      worker.onerror = (e) => { pending.forEach((p) => p.reject(new Error(e.message || "La voz natural falló."))); pending.clear(); worker = null; };
    }
    const id = ++nextId;
    return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); worker.postMessage({ id, parts }); });
  }
  function wav(chunks, rate) {
    const n = chunks.reduce((t, c) => t + c.length, 0), v = new DataView(new ArrayBuffer(44 + n * 2));
    const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, n * 2, true);
    let o = 44;
    for (const c of chunks) for (const x of c) { v.setInt16(o, Math.round(Math.max(-1, Math.min(1, x)) * 0x7fff), true); o += 2; }
    return new Blob([v.buffer], { type: "audio/wav" });
  }
  async function tts({ text, voice, voice2 }) {
    text = String(text || "").slice(0, 4000).trim();
    if (!text) fail(400, "Texto vacío.");
    const t = ttsParts(text, voice, voice2);
    const hash = hex(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(`kokoro|${t.voice}|${t.other}|${text}`)));
    const cache = await caches.open("b2-tts"), req = new Request(`/tts-cache/${hash}.wav`);
    const hit = await cache.match(req);
    if (hit) return hit.blob();
    const { pcm, rate } = await synth(t.parts);
    const blob = wav(pcm, rate);
    await cache.put(req, new Response(blob, { headers: { "content-type": "audio/wav" } })).catch(() => {});
    return blob;
  }

  const routes = {
    "/api/config": () => ({ provider: "gemini", mobile: true, transcribe: !!key, pronounce: !!key, tts: true, voices: VOICES, listenVoices: ALL_VOICES }),
    "/api/profiles": profilesList, "/api/profiles/create": profileCreate, "/api/profiles/update": profileUpdate,
    "/api/login": login, "/api/logout": logout,
    "/api/state/get": stateGet, "/api/state/save": stateSave, "/api/backups": backupsList, "/api/backups/restore": backupRestore,
    "/api/cloud/now": async () => ({ cloud: await cloudWrite(me()) }), "/api/cloud/pull": async () => ({ changed: await cloudPull(me()) }),
    "/api/transcribe": async ({ audio }) => ({ text: (needKey(), await geminiTranscribe(metered, audio)) }),
    "/api/usage": usageRoute,
    "/api/pronounce": (b) => (needKey(), AI.pronounce(b)),
    "/api/tts": tts,
    "/api/ipa": ipa,
    "/api/devcoach": () => ({ link: null }), // en Android aún no llega el plan de Dev Coach
    "/api/chat": AI.chat, "/api/feedback": AI.feedback, "/api/listening": AI.listening, "/api/placement": AI.placement,
    "/api/reading": AI.reading, "/api/writing": AI.writing, "/api/exam": AI.exam, "/api/exam/grade": AI.examGrade,
  };
  const respond = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  async function handle(path, raw) {
    await ready;
    try {
      curRoute = path;
      const out = await routes[path](raw ? JSON.parse(raw) : {});
      return out instanceof Blob ? new Response(out, { headers: { "content-type": "audio/wav" } }) : respond(200, out);
    }
    catch (e) { console.error(path, e); return respond(e.status || 500, { error: e.message, code: e.code }); }
  }
  const apiPath = (input) => {
    const u = new URL(typeof input === "string" ? input : input.url, location.href);
    return u.origin === location.origin && routes[u.pathname] ? u.pathname : null;
  };
  window.fetch = async (input, init = {}) => {
    const path = apiPath(input);
    if (!path) return realFetch(input, init);
    const body = init.body instanceof Blob ? await init.body.text() : init.body;
    return handle(path, body);
  };
  navigator.sendBeacon = (url, data) => { const p = apiPath(url); if (p) (data instanceof Blob ? data.text() : Promise.resolve(data)).then((b) => handle(p, b)); return true; };
  // al salir de la app, lo pendiente se escribe ya en Drive
  document.addEventListener("visibilitychange", () => document.hidden && [...cloudPending.keys()].forEach(cloudWrite));

  // ---------- dictado: reconocimiento de voz de Android (rápido, en el teléfono) con la interfaz de
  // webkitSpeechRecognition que la app ya sabe usar. continuous: sigue escuchando tras las pausas hasta stop()
  class AndroidSpeech {
    lang = "en-US"; interimResults = true; continuous = false; onresult = null; onerror = null; onend = null;
    async start() {
      Object.assign(this, { text: "", prefix: "", stopped: false, done: false });
      const perm = await SpeechRecognition.requestPermissions().catch(() => ({}));
      if (perm.speechRecognition !== "granted") { this.onerror?.({ error: "not-allowed" }); return this.onend?.(); }
      this.subs = [
        await SpeechRecognition.addListener("partialResults", (d) => {
          const t = d.matches?.[0];
          if (t == null) return;
          this.text = t; this.emit(false);
          if (this.ending) { clearTimeout(this.fin); this.fin = setTimeout(() => this.finish(), 700); }
        }),
        await SpeechRecognition.addListener("listeningState", (d) => {
          if (d.status === "started") { clearTimeout(this.idle); this.ending = false; }
          if (d.status === "stopped") { this.ending = true; clearTimeout(this.fin); this.fin = setTimeout(() => this.finish(), 1500); }
        }),
      ];
      this.listen();
    }
    listen() {
      this.ending = false; clearTimeout(this.idle);
      this.idle = setTimeout(() => this.finish("no-speech"), 10000); // nadie habla
      SpeechRecognition.start({ language: this.lang, partialResults: true, popup: false, maxResults: 1 }).catch(() => this.finish("no-speech"));
    }
    full() { return `${this.prefix} ${this.text}`.trim(); }
    emit(isFinal) { this.onresult?.({ results: [Object.assign([{ transcript: this.full() }], { isFinal })] }); }
    finish(err) {
      clearTimeout(this.fin); clearTimeout(this.idle);
      if (this.done) return;
      if (this.continuous && !this.stopped && (!err || this.full())) { this.prefix = this.full(); this.text = ""; if (!err) return this.listen(); }
      this.done = true;
      this.subs?.forEach((s) => s.remove());
      SpeechRecognition.stop().catch(() => {});
      if (err && !this.full()) this.onerror?.({ error: err }); else this.emit(true);
      this.onend?.();
    }
    stop() { this.stopped = true; SpeechRecognition.stop().catch(() => {}); clearTimeout(this.fin); this.fin = setTimeout(() => this.finish(), 900); }
  }
  window.webkitSpeechRecognition = AndroidSpeech;

  // ---------- voz de respaldo: la de Android (inglés de EE. UU.); en diálogos A:/B:, dos tonos distintos ----------
  if (!window.speechSynthesis) window.speechSynthesis = { getVoices: () => [], cancel() {}, speak() {} };
  let speaking = 0;
  window.B2_MOBILE = {
    async speak(text, rate = 1) {
      const id = ++speaking;
      await TextToSpeech.stop().catch(() => {});
      const lines = String(text).split("\n").map((l) => l.trim()).filter(Boolean);
      for (const l of lines) {
        if (id !== speaking) return;
        const b = /^B:/.test(l);
        await TextToSpeech.speak({ text: l.replace(/^[AB]:\s*/, ""), lang: "en-US", rate: Math.max(0.5, Math.min(2, rate)), pitch: b ? 0.82 : 1.05 }).catch(() => {});
      }
    },
    stop() { speaking++; TextToSpeech.stop().catch(() => {}); },
    hasKey: () => !!key,
    async setKey(k) {
      k = String(k || "").trim();
      const test = createGemini({ key: k });
      await test({ messages: [{ role: "user", content: "Reply with: ok" }] }); // falla si la clave no sirve
      key = k; gemini = test;
      await Preferences.set({ key: "gemini", value: k });
    },
    async linkDrive() {
      const id = me(), r = await CloudFile.pick();
      await Preferences.set({ key: `cloud.${id}`, value: r.uri });
      const changed = await cloudPull(id);
      if (!changed) await cloudWrite(id);
      return { name: r.name, changed };
    },
    async unlinkDrive() { await Preferences.remove({ key: `cloud.${me()}` }); cloudStatus.delete(me()); },
    linked: async () => !!(await linkOf(me())),
  };
}
