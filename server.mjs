import http from "node:http";
import { readFile, writeFile, mkdir, readdir, rename, unlink } from "node:fs/promises";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { AsyncLocalStorage } from "node:async_hooks";
import { fork } from "node:child_process";
import { appendFile } from "node:fs/promises";
import { createUsage } from "./core/usage.mjs";
import { accounts, anyAccount, accountRoute, accountStatus } from "./core/accounts.mjs";
import { DEFAULT_MODELS, createGemini, geminiTranscribe, BLIND_PROMPT, makeAI, esWord, VOICES, ALL_VOICES, ttsParts } from "./core/ai.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(here, "public");
try { process.loadEnvFile(path.join(here, ".env")); } catch {} // claves en b2-coach/.env
const PORT = Number(process.env.PORT) || 5173;
const MODEL = "claude-opus-5-5";
const GEMINI_KEY = process.env.GEMINI_API_KEY;
// en orden: si uno está saturado (503), sin cuota (429) o no responde, se prueba el siguiente
const GEMINI_MODELS = process.env.GEMINI_MODEL ? process.env.GEMINI_MODEL.split(",").map((m) => m.trim()).filter(Boolean) : DEFAULT_MODELS;
const GEMINI_MODEL = GEMINI_MODELS[0];
const client = GEMINI_KEY || anyAccount() ? null : new Anthropic();

const gemini = createGemini({ key: GEMINI_KEY, models: GEMINI_MODELS });

// Claude: JSON con structured outputs.
async function claudeJson({ system, messages, schema, effort, usage }) {
  const msg = await client.messages.parse({
    model: MODEL,
    max_tokens: 4096,
    output_config: { effort, format: zodOutputFormat(schema) },
    ...(system && { system }),
    messages,
  });
  if (usage) Object.assign(usage, { model: msg.model, input: msg.usage?.input_tokens || 0, output: msg.usage?.output_tokens || 0 });
  refusalCheck(msg);
  if (!msg.parsed_output) throw new Error("No se pudo leer la respuesta del modelo.");
  return msg.parsed_output;
}
// IA en relevo: tu cuenta (Claude o Gemini, como lpm; la elegida primero en Ajustes) y luego la clave de Gemini.
// Si una está saturada, sin cupo, sin sesión o no recibe audio (pronunciación), contesta la siguiente
const ENV_FILE = path.join(process.env.B2_DATA || here, ".env");
// consumo de IA: una línea JSON por llamada en ai-usage.jsonl, con la función (ruta) que la pidió
const USAGE_FILE = path.join(process.env.B2_DATA || here, "ai-usage.jsonl");
const reqCtx = new AsyncLocalStorage();
const usage = createUsage({
  load: existsSync(USAGE_FILE) ? readFileSync(USAGE_FILE, "utf8").split("\n").filter(Boolean).slice(-5000).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : [],
  persist: (row) => appendFile(USAGE_FILE, JSON.stringify(row) + "\n").catch(() => {}),
  context: () => ({ route: reqCtx.getStore() }),
});
const usageRoute = async (b) => {
  if (b.clear) { usage.clear(); await writeFile(USAGE_FILE, ""); }
  return usage.summary(Number(b.days) || 0);
};
const meteredGemini = usage.meter("gemini", gemini); // llamadas directas (dictado)
const providers = () => [...accounts(), ...(GEMINI_KEY ? [["gemini", gemini]] : [])];
async function relay(args) {
  const list = providers(), errors = [];
  for (const [name, fn] of list) {
    try { return await usage.meter(name, fn)(args); }
    catch (e) { errors.push(e); if (e.code !== "skip") console.warn(`${name} falló (${e.message}) → siguiente`); }
  }
  const real = errors.filter((e) => e.code !== "skip");
  if (real.length && real.every((e) => e.code === "offline")) throw Object.assign(new Error("Sin conexión a internet: esta parte necesita la IA."), { status: 503, code: "offline" });
  if (real.some((e) => e.code === "quota" || e.status === 429 || e.status === 503)) throw Object.assign(new Error("La IA está saturada o sin cupo ahora; se recupera sola. Prueba en unos minutos o cambia la conexión en Ajustes."), { status: 429, code: "quota" });
  throw real.at(-1) || errors.at(-1) || Object.assign(new Error("Conecta Claude o Gemini en Ajustes → Conexión con tu cuenta."), { status: 400 });
}
const useRelay = () => providers().length > 0;
const json = (args) => (useRelay() ? relay(args) : usage.meter("anthropic", claudeJson)(args));
// Ajustes → conexión con tu cuenta
async function accountsRoute(b) {
  return (await accountRoute(b, { envFile: ENV_FILE })) || { ...accountStatus(), geminiKey: Boolean(GEMINI_KEY) };
}


function refusalCheck(msg) {
  if (msg.stop_reason === "refusal") throw Object.assign(new Error("El modelo rechazó esta petición."), { status: 422 });
}

// chat sin Gemini: Claude con respaldo de modelo en el servidor
async function claudeChat({ system, messages, usage }) {
  const msg = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 1024,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low" },
    system,
    messages,
  });
  if (usage) Object.assign(usage, { model: msg.model, input: msg.usage?.input_tokens || 0, output: msg.usage?.output_tokens || 0 });
  refusalCheck(msg);
  return msg.content.filter((b) => b.type === "text").map((b) => b.text).join(" ").trim();
}


// dictado: audio WAV en base64 → texto (solo con Gemini; Claude no recibe audio)
// dictado: Whisper en este Mac (gratis, sin cuota). Si fallara, Gemini como respaldo.
let whisper;
function getWhisper() {
  if (!whisper) whisper = (async () => {
    const { pipeline, env } = await import("@huggingface/transformers");
    env.cacheDir = path.join(process.env.B2_DATA || here, "models");
    return pipeline("automatic-speech-recognition", "onnx-community/whisper-base.en", { dtype: "q8", device: "cpu" });
  })().catch((e) => { whisper = null; throw e; });
  return whisper;
}
// WAV PCM 16 bits mono (lo que envía la app) → Float32Array
function wavSamples(b64) {
  const buf = Buffer.from(String(b64 || ""), "base64");
  let o = 12;
  while (o + 8 <= buf.length && buf.toString("ascii", o, o + 4) !== "data") o += 8 + buf.readUInt32LE(o + 4);
  const pcm = buf.subarray(o + 8), out = new Float32Array(pcm.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = pcm.readInt16LE(i * 2) / 32768;
  return out;
}
let asrQueue = Promise.resolve();
async function localTranscript(audio) {
  const job = asrQueue.then(async () => {
    const pcm = wavSamples(audio);
    // sin voz Whisper se inventa palabras ("you", "thank you"): si casi no hay sonido, no hay texto
    let loud = 0; for (const v of pcm) if (Math.abs(v) > 0.05) loud++;
    if (loud < 1600) return ""; // < 0,1 s por encima del ruido
    const asr = await getWhisper();
    const { text } = await asr(pcm, { chunk_length_s: 30 });
    // Whisper escribe [BLANK_AUDIO], (silence)… cuando no hay voz
    return text.replace(/\[[^\]]*\]|\([^)]*\)/g, "").trim();
  });
  asrQueue = job.catch(() => {});
  return job;
}
async function transcribe(body) {
  try { return { text: await localTranscript(body.audio) }; }
  catch (e) {
    console.warn("Whisper falló, uso Gemini:", e.message);
    if (!GEMINI_KEY) throw Object.assign(new Error("No pude transcribir tu voz. Escribe tu respuesta."), { status: 500 });
  }
  return { text: await geminiTranscribe(meteredGemini, body.audio) };
}


// voz natural: Kokoro (modelo abierto, corre en este Mac, gratis y sin límites). Diálogos "A:/B:" → dos voces.
export { VOICES, ALL_VOICES };
const TTS_DIR = path.join(process.env.B2_DATA || here, "tts-cache");
mkdirSync(TTS_DIR, { recursive: true });
const ttsFile = (key) => path.join(TTS_DIR, createHash("sha1").update(key).digest("hex") + ".wav");
// el modelo corre en un proceso aparte (core/kokoro-worker.mjs) para no congelar la app; se carga la primera vez
// (descarga ~90 MB una sola vez). Si el proceso se cae, se vuelve a crear en la siguiente petición
let kokoro, jobId = 0;
const pending = new Map();
function kokoroWorker() {
  if (kokoro) return kokoro;
  // en Electron, process.execPath es la propia app: ELECTRON_RUN_AS_NODE la arranca como Node, sin ventana ni icono
  kokoro = fork(path.join(here, "core", "kokoro-worker.mjs"), [], {
    serialization: "advanced", // los Float32Array del audio pasan tal cual
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", KOKORO_CACHE: path.join(process.env.B2_DATA || here, "models") },
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  kokoro.on("message", ({ id, pcm, rate, error }) => {
    const p = pending.get(id); pending.delete(id);
    error ? p?.reject(new Error(error)) : p?.resolve({ pcm, rate });
  });
  const me = kokoro;
  const down = (e) => { if (kokoro === me) kokoro = null; for (const p of pending.values()) p.reject(e instanceof Error ? e : new Error("La voz natural se detuvo.")); pending.clear(); };
  kokoro.on("error", down); kokoro.on("exit", down);
  return kokoro;
}
// al salir se cierra también el proceso de la voz
export const stopTTS = () => { kokoro?.kill(); kokoro = null; return Promise.resolve(); };
const synth = (parts) => new Promise((resolve, reject) => { const id = ++jobId; pending.set(id, { resolve, reject }); kokoroWorker().send({ id, parts }); });
let queue = Promise.resolve(); // una síntesis cada vez: el modelo no es reentrante
async function tts(body) {
  const text = String(body.text || "").slice(0, 4000).trim();
  if (!text) throw Object.assign(new Error("Texto vacío."), { status: 400 });
  const { voice, other, parts } = ttsParts(text, body.voice, body.voice2);
  const cached = ttsFile(`kokoro|${voice}|${other}|${text}`);
  if (existsSync(cached)) return readFile(cached);
  const job = queue.then(async () => { const { pcm, rate } = await synth(parts); return wav24k(pcm, rate); });
  queue = job.catch(() => {});
  const wav = await job;
  await writeFile(cached, wav);
  return wav;
}
function wav24k(chunks, rate = 24000) {
  const n = chunks.reduce((t, c) => t + c.length, 0), buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write("WAVEfmt ", 8); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write("data", 36); buf.writeUInt32LE(n * 2, 40);
  let o = 44;
  for (const c of chunks) for (const v of c) { buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 0x7fff), o); o += 2; }
  return buf;
}

const AI = makeAI({
  json,
  chatReply: (args) => (useRelay() ? relay(args) : usage.meter("anthropic", claudeChat)(args)),
  // primero Whisper en este Mac; si falla, Gemini
  blindTranscript: (audio) => localTranscript(audio).catch(() => geminiTranscribe(meteredGemini, audio, BLIND_PROMPT)),
});
const { chat, feedback, placement, exam, examGrade, reading, writing, listening } = AI;
const pronounce = (body) => (GEMINI_KEY ? AI.pronounce(body) : fail(400, "La corrección de pronunciación necesita GEMINI_API_KEY."));

// ---------- perfiles y progreso en SQLite (progress.db junto al .env del usuario) ----------
// profiles: una persona por perfil, con PIN opcional. states: el progreso actual de cada perfil.
// snapshots: una copia por perfil y día (últimos 90), para poder volver atrás.
const db = new DatabaseSync(path.join(process.env.B2_DATA || here, "progress.db"));
db.exec(`PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS profiles (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, pin TEXT, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS states (profile INTEGER PRIMARY KEY REFERENCES profiles(id), json TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS snapshots (profile INTEGER NOT NULL REFERENCES profiles(id), day TEXT NOT NULL, json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (profile, day));`);
// versión anterior (un solo usuario): sus tablas se pasan al primer perfil y se dejan intactas
if (!db.prepare("SELECT 1 FROM profiles").get() && db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'state'").get()) {
  const old = db.prepare("SELECT json, updated_at FROM state WHERE id = 1").get();
  if (old) {
    db.exec("BEGIN");
    db.prepare("INSERT INTO profiles (id, name, created_at) VALUES (1, 'Mi plan', ?)").run(new Date().toISOString());
    db.prepare("INSERT INTO states (profile, json, updated_at) VALUES (1, ?, ?)").run(old.json, old.updated_at);
    db.exec("INSERT INTO snapshots (profile, day, json, updated_at) SELECT 1, day, json, updated_at FROM backups");
    db.exec("COMMIT");
  }
}

// sesión: el perfil abierto en la ventana (app local de una sola ventana)
let active = null, failures = 0, lockedUntil = 0;
const fail = (status, msg) => { throw Object.assign(new Error(msg), { status }); };
const me = () => active ?? fail(401, "Elige tu perfil para continuar.");
const hashPin = (pin) => { const salt = randomBytes(16).toString("hex"); return `${salt}:${scryptSync(pin, salt, 32).toString("hex")}`; };
const pinOk = (pin, stored) => { const [salt, h] = stored.split(":"); return timingSafeEqual(Buffer.from(h, "hex"), scryptSync(String(pin || ""), salt, 32)); };
function cleanProfile({ name, pin }) {
  name = String(name || "").trim().replace(/\s+/g, " ");
  if (!name || name.length > 30) fail(400, "Escribe un nombre de 1 a 30 caracteres.");
  if (pin != null && pin !== "" && !/^\d{4,8}$/.test(String(pin))) fail(400, "El PIN debe tener de 4 a 8 números.");
  return { name, pin: pin ? hashPin(String(pin)) : null };
}
const profilesList = () => ({ active, profiles: db.prepare("SELECT id, name, pin IS NOT NULL AS hasPin FROM profiles ORDER BY name").all().map((p) => ({ ...p, hasPin: !!p.hasPin })) });
function profileCreate(body) {
  const { name, pin } = cleanProfile(body);
  try { active = Number(db.prepare("INSERT INTO profiles (name, pin, created_at) VALUES (?, ?, ?)").run(name, pin, new Date().toISOString()).lastInsertRowid); }
  catch { fail(409, "Ya hay un perfil con ese nombre."); }
  return profilesList();
}
function login({ id, pin }) {
  if (Date.now() < lockedUntil) fail(429, "Demasiados intentos. Espera 30 segundos.");
  const p = db.prepare("SELECT id, pin FROM profiles WHERE id = ?").get(Number(id)) ?? fail(404, "Ese perfil no existe.");
  if (p.pin && !pinOk(pin, p.pin)) {
    if (++failures >= 5) { failures = 0; lockedUntil = Date.now() + 30000; }
    fail(403, "PIN incorrecto.");
  }
  failures = 0; active = p.id;
  return profilesList();
}
const logout = () => { active = null; return {}; };
// cambia nombre y/o PIN del perfil abierto; pin "" lo quita, sin pin lo deja como está
function profileUpdate(body) {
  const id = me(), { name, pin } = cleanProfile(body);
  try { db.prepare("UPDATE profiles SET name = ? WHERE id = ?").run(name, id); } catch { fail(409, "Ya hay un perfil con ese nombre."); }
  if (body.pin !== undefined) db.prepare("UPDATE profiles SET pin = ? WHERE id = ?").run(pin, id);
  return profilesList();
}

const isState = (x) => x && typeof x === "object" && !Array.isArray(x) && typeof x.start === "string" && x.days && typeof x.days === "object" && Array.isArray(x.deck);
function stateGet() {
  cloudPull(me()); // si el móvil (u otro equipo) dejó en la nube un progreso más nuevo, se adopta
  const row = db.prepare("SELECT json, updated_at FROM states WHERE profile = ?").get(me());
  return row ? { state: JSON.parse(row.json), updated_at: row.updated_at } : {};
}
// todos los perfiles con su progreso (para el recordatorio de Electron)
export const allStates = () => db.prepare("SELECT p.id, p.name, s.json FROM profiles p JOIN states s ON s.profile = p.id").all().map((r) => ({ id: r.id, name: r.name, state: JSON.parse(r.json) }));
function stateSave({ state, keepPrevious }) {
  const id = me();
  if (!isState(state)) fail(400, "Progreso no válido.");
  const json = JSON.stringify(state), now = new Date().toISOString();
  if (json.length > 5e6) fail(413, "Progreso demasiado grande.");
  // al importar o restaurar, el progreso que se reemplaza queda guardado aparte
  if (keepPrevious) db.prepare("INSERT OR REPLACE INTO snapshots (profile, day, json, updated_at) SELECT profile, ?, json, ? FROM states WHERE profile = ?").run(`${new Date().toLocaleString("sv").slice(0, 16)} (antes de reemplazar)`, now, id);
  db.prepare("INSERT INTO states (profile, json, updated_at) VALUES (?, ?, ?) ON CONFLICT(profile) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at").run(id, json, now);
  db.prepare("INSERT INTO snapshots (profile, day, json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(profile, day) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at").run(id, new Date().toLocaleDateString("sv"), json, now); // día local
  db.prepare("DELETE FROM snapshots WHERE profile = ? AND day NOT IN (SELECT day FROM snapshots WHERE profile = ? ORDER BY day DESC LIMIT 90)").run(id, id);
  cloudSchedule(id, state);
  return { updated_at: now };
}
const backupsList = () => { const id = me(); return { cloud: cloudStatus.get(id) || null, backups: db.prepare("SELECT day, updated_at, length(json) AS size FROM snapshots WHERE profile = ? ORDER BY day DESC").all(id) }; };

// ---------- copia en una carpeta sincronizada (Google Drive, iCloud Drive, Dropbox) ----------
// solo se escribe dentro de <carpeta>/B2 Coach/<perfil>/: progreso.json (lo último) y una copia por día (30 días)
const cloudStatus = new Map(), cloudPending = new Map();
function cloudSchedule(id, state) {
  if (!state.cloud?.dir) return;
  clearTimeout(cloudPending.get(id));
  cloudPending.set(id, setTimeout(() => cloudWrite(id), 15000)); // agrupa cambios seguidos en una sola escritura
}
async function cloudWrite(id) {
  clearTimeout(cloudPending.get(id)); cloudPending.delete(id);
  const row = db.prepare("SELECT p.name, s.json, s.updated_at FROM profiles p JOIN states s ON s.profile = p.id WHERE p.id = ?").get(id);
  const state = row && JSON.parse(row.json), dir = state?.cloud?.dir;
  if (!dir) return null;
  try {
    if (!path.isAbsolute(dir) || !existsSync(dir) || !statSync(dir).isDirectory()) throw new Error("La carpeta no está disponible. ¿Está abierta la app de Google Drive?");
    const folder = cloudFolder(dir, row.name, id);
    await mkdir(folder, { recursive: true });
    // updated_at: cuándo se guardó este progreso; quien lea el archivo lo adopta solo si es más nuevo que el suyo
    const now = new Date(), body = JSON.stringify({ app: "b2coach", version: 1, exported_at: now.toISOString(), updated_at: row.updated_at, device: "mac", profile: row.name, state }, null, 2);
    for (const name of ["progreso.json", `progreso-${now.toLocaleDateString("sv")}.json`]) {
      await writeFile(path.join(folder, `.${name}.tmp`), body); // sin archivos a medias en la nube
      await rename(path.join(folder, `.${name}.tmp`), path.join(folder, name));
    }
    const daily = (await readdir(folder)).filter((f) => /^progreso-\d{4}-\d\d-\d\d\.json$/.test(f)).sort();
    for (const f of daily.slice(0, -30)) await unlink(path.join(folder, f));
    cloudStatus.set(id, { at: now.toISOString(), folder });
  } catch (e) { cloudStatus.set(id, { error: e.message }); }
  return cloudStatus.get(id);
}
const cloudNow = async () => ({ cloud: await cloudWrite(me()) });
const cloudFolder = (dir, name, id) => path.join(dir, "B2 Coach", name.replace(/[^\p{L}\p{N} _-]/gu, "").trim() || `perfil ${id}`);
// lectura de la nube: si progreso.json trae un progreso guardado después del de aquí (en el móvil),
// se adopta; el de aquí queda en Copias. La carpeta elegida en este Mac se conserva.
function cloudPull(id) {
  const row = db.prepare("SELECT p.name, s.json, s.updated_at FROM profiles p JOIN states s ON s.profile = p.id WHERE p.id = ?").get(id);
  const state = row && JSON.parse(row.json), dir = state?.cloud?.dir;
  if (!dir) return false;
  let f;
  try { f = JSON.parse(readFileSync(path.join(cloudFolder(dir, row.name, id), "progreso.json"), "utf8")); } catch { return false; }
  if (f?.app !== "b2coach" || !f.state || typeof f.updated_at !== "string" || !(f.updated_at > row.updated_at)) return false;
  db.prepare("INSERT OR REPLACE INTO snapshots (profile, day, json, updated_at) VALUES (?, ?, ?, ?)").run(id, `${new Date().toLocaleString("sv").slice(0, 16)} (antes de traer de la nube)`, row.json, row.updated_at);
  db.prepare("UPDATE states SET json = ?, updated_at = ? WHERE profile = ?").run(JSON.stringify({ ...f.state, cloud: state.cloud }), f.updated_at, id);
  return true;
}
const cloudPullNow = () => ({ changed: cloudPull(me()) });
// al cerrar la app no se pierde la última copia pendiente
export const flushCloud = () => Promise.all([...cloudPending.keys()].map(cloudWrite));
function backupRestore({ day }) {
  const row = db.prepare("SELECT json FROM snapshots WHERE profile = ? AND day = ?").get(me(), String(day || "")) ?? fail(404, "No hay copia de ese día.");
  return { state: JSON.parse(row.json) };
}

const ipaCache = new Map();
// phonemizer (espeak compilado con Emscripten, también dentro de kokoro-js) instala al cargarse manejadores
// globales que relanzan cualquier error no capturado y tumban la app entera: se quitan justo después de cargar
async function importQuiet(spec) {
  const events = ["unhandledRejection", "uncaughtException"], before = events.map((e) => new Set(process.listeners(e)));
  try { return await import(spec); }
  finally { events.forEach((e, i) => process.listeners(e).forEach((l) => before[i].has(l) || process.off(e, l))); }
}
async function ipa({ text }) {
  text = String(text || "").slice(0, 500);
  if (!ipaCache.has(text)) {
    const { phonemize } = await importQuiet("phonemizer");
    const ipa = (await phonemize(text, "en-us")).join(" · ");
    ipaCache.set(text, { ipa, es: ipa.split(" ").map((w) => w === "·" ? "·" : esWord(w)).join(" ") });
  }
  return ipaCache.get(text);
}

// la semana activa de Dev Coach (lo deja Dev Coach en su carpeta de datos, en este Mac)
async function devcoach() {
  if (!process.env.DEVCOACH_DATA) return { link: null };
  try { return { link: JSON.parse(await readFile(path.join(process.env.DEVCOACH_DATA, "devcoach-link.json"), "utf8")) }; }
  catch { return { link: null }; }
}
const routes = { "/api/devcoach": devcoach, "/api/usage": usageRoute, "/api/accounts": accountsRoute, "/api/profiles": profilesList, "/api/profiles/create": profileCreate, "/api/profiles/update": profileUpdate, "/api/login": login, "/api/logout": logout, "/api/state/get": stateGet, "/api/state/save": stateSave, "/api/backups": backupsList, "/api/backups/restore": backupRestore, "/api/cloud/now": cloudNow, "/api/cloud/pull": cloudPullNow, "/api/exam": exam, "/api/reading": reading, "/api/writing": writing, "/api/exam/grade": examGrade, "/api/chat": chat, "/api/feedback": feedback, "/api/listening": listening, "/api/placement": placement, "/api/transcribe": transcribe, "/api/tts": tts, "/api/pronounce": pronounce, "/api/ipa": ipa };
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".woff2": "font/woff2" };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/api/config") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ provider: useRelay() ? "relay" : "claude", transcribe: true, pronounce: !!GEMINI_KEY, tts: true, voices: VOICES, listenVoices: ALL_VOICES }));
  // solo la propia app: una web abierta en el navegador no puede cambiar ajustes ni progreso con un POST a localhost
  const origin = req.headers.origin;
  if (req.method === "POST" && origin && origin !== `http://localhost:${PORT}` && origin !== `http://127.0.0.1:${PORT}`) return res.writeHead(403).end();
  if (req.method === "POST" && routes[url.pathname]) {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    try {
      const out = await reqCtx.run(url.pathname, () => routes[url.pathname](JSON.parse(raw || "{}")));
      if (Buffer.isBuffer(out)) return res.writeHead(200, { "content-type": "audio/wav" }).end(out);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out));
    } catch (err) {
      const status = err instanceof Anthropic.APIError ? err.status || 502 : err.status || 500;
      const message = !useRelay() && (err instanceof Anthropic.AuthenticationError || /credentials|api key|apiKey/i.test(err.message))
        ? "Falta la clave: pon GEMINI_API_KEY (o ANTHROPIC_API_KEY) en b2-coach/.env y reinicia."
        : err.message;
      console.error(url.pathname, status, err.message);
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: message, code: err.code }));
    }
    return;
  }
  const file = path.join(PUBLIC, url.pathname === "/" ? "index.html" : path.normalize(url.pathname));
  if (!file.startsWith(PUBLIC)) return res.writeHead(403).end();
  try {
    const data = await readFile(file);
    res.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" }).end(data);
  } catch {
    res.writeHead(404).end("Not found");
  }
});

export const ready = new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`B2 Coach → http://localhost:${PORT} (IA: ${useRelay() ? providers().map(([n]) => n).join(" → ") : MODEL})`);
    synth([]).catch((e) => console.warn("Voz local no disponible:", e.message)); // precarga del modelo de voz (en su hilo)
    getWhisper().catch((e) => console.warn("Dictado local no disponible:", e.message));
    resolve(PORT);
  });
});
