import http from "node:http";
import { readFile, writeFile, mkdir, readdir, rename, unlink } from "node:fs/promises";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(here, "public");
try { process.loadEnvFile(path.join(here, ".env")); } catch {} // claves en b2-coach/.env
const PORT = Number(process.env.PORT) || 5173;
const MODEL = "claude-opus-5-5";
const GEMINI_KEY = process.env.GEMINI_API_KEY;
// en orden: si uno está saturado (503), sin cuota (429) o no responde, se prueba el siguiente
const GEMINI_MODELS = (process.env.GEMINI_MODEL || "gemini-4-hydrogen,gemini-3.8-flash,gemini-3.6-flash,gemini-3.5-flash-lite").split(",").map((m) => m.trim()).filter(Boolean);
const GEMINI_MODEL = GEMINI_MODELS[0];
const client = GEMINI_KEY ? null : new Anthropic();

// modelos que acaban de fallar se saltan un rato: sin cuota (429) 30 min, saturados o lentos 3 min.
// Así no se pierde tiempo preguntando primero a un modelo que va a fallar otra vez.
const cooldown = new Map();
const rest = (model, status) => cooldown.set(model, Date.now() + (status === 429 ? 30 : 3) * 60000);
// Gemini (REST generateContent). Devuelve texto, o el JSON ya parseado si hay schema.
async function gemini({ system, messages, schema }) {
  const contents = messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: Array.isArray(m.content) ? m.content : [{ text: m.content }] }));
  const generationConfig = {};
  if (schema) {
    const { $schema, ...json } = z.toJSONSchema(schema);
    Object.assign(generationConfig, { responseMimeType: "application/json", responseJsonSchema: json });
  }
  const body = JSON.stringify({ ...(system && { systemInstruction: { parts: [{ text: system }] } }), contents, generationConfig });
  let data, lastErr, offline = 0, tried = 0;
  const live = GEMINI_MODELS.filter((m) => !(cooldown.get(m) > Date.now()));
  for (const model of live.length ? live : GEMINI_MODELS) {
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST", body, signal: AbortSignal.timeout(45000),
        headers: { "content-type": "application/json", "x-goog-api-key": GEMINI_KEY },
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok) { data = d; break; }
      lastErr = Object.assign(new Error(`Gemini (${model}): ${d.error?.message || r.status}`), { status: r.status });
      if (![429, 500, 503, 504].includes(r.status)) throw lastErr;
    } catch (e) {
      if (e.status && ![429, 500, 503, 504].includes(e.status)) throw e;
      // sin red: no es culpa del modelo, no se le pone en espera
      if (e.name === "TypeError" && /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|ECONNRESET|UND_ERR_CONNECT/.test(`${e.cause?.code} ${e.cause?.message}`)) { offline++; tried++; lastErr = e; continue; }
      lastErr = e.name === "TimeoutError" ? Object.assign(new Error(`Gemini (${model}) no respondió a tiempo.`), { status: 504 }) : e;
    }
    tried++;
    rest(model, lastErr.status);
    console.warn(lastErr.message, "→ siguiente modelo");
  }
  // errores con código para que la app explique qué pasa y qué sigue funcionando
  if (!data && offline === tried) throw Object.assign(new Error("Sin conexión a internet: esta parte necesita la IA."), { status: 503, code: "offline" });
  if (!data && lastErr.status === 429) throw Object.assign(new Error("Se agotó por ahora la cuota gratuita de Gemini; se recupera sola."), { status: 429, code: "quota" });
  if (!data) throw lastErr;
  const text = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
  if (!text) throw Object.assign(new Error(`Gemini no devolvió texto (${data.candidates?.[0]?.finishReason || data.promptFeedback?.blockReason || "sin motivo"}).`), { status: 422 });
  return schema ? schema.parse(JSON.parse(text)) : text;
}

// Claude: JSON con structured outputs.
async function claudeJson({ system, messages, schema, effort }) {
  const msg = await client.messages.parse({
    model: MODEL,
    max_tokens: 4096,
    output_config: { effort, format: zodOutputFormat(schema) },
    ...(system && { system }),
    messages,
  });
  refusalCheck(msg);
  if (!msg.parsed_output) throw new Error("No se pudo leer la respuesta del modelo.");
  return msg.parsed_output;
}
const json = (args) => (GEMINI_KEY ? gemini(args) : claudeJson(args));

const Feedback = z.object({
  cefr_estimate: z.enum(["A2", "B1", "B1+", "B2", "B2+", "C1"]),
  score: z.number().describe("0-100 overall speaking score for this conversation"),
  summary_es: z.string().describe("2-3 sentences in Spanish: what went well and the main weakness"),
  corrections: z.array(z.object({
    original: z.string(),
    corrected: z.string(),
    explanation_es: z.string(),
  })).describe("The most important grammar/word-choice errors, max 8"),
  upgrades: z.array(z.object({
    basic: z.string(),
    b2: z.string().describe("A more natural B2-level way to say it"),
  })).describe("Max 5 vocabulary or phrasing upgrades"),
  next_focus_es: z.string().describe("One concrete thing to practise next, in Spanish"),
});

const Listening = z.object({
  title: z.string(),
  passage: z.string().describe("Casual spoken American English, 180-260 words, dialogue lines prefixed 'A:' / 'B:' or a monologue. Written AS IT IS SAID: reductions spelled out (gonna, wanna, gotta, kinda, sorta, dunno, lemme, gimme, y'know, 'cause, ya), contractions everywhere, fillers (like, um, I mean, you know), false starts and self-corrections"),
  questions: z.array(z.object({
    question: z.string(),
    options: z.array(z.string()),
    answer_index: z.number(),
  })).describe("4 comprehension questions, 3 options each, testing gist, detail and inference"),
  dictation: z.array(z.string()).describe("3 sentences copied exactly from the passage"),
  vocab: z.array(z.object({ term: z.string(), meaning_es: z.string() })).describe("5 useful B2 expressions from the passage"),
  reductions: z.array(z.object({
    heard: z.string().describe("Chunk as it sounds, quoted from the passage, e.g. 'whaddaya', 'gonna', 'kinda'"),
    full: z.string().describe("Full written form, e.g. 'what do you', 'going to'"),
    tip_es: z.string().describe("Why it sounds like that (linking, flap t, dropped h, schwa...), in Spanish"),
  })).describe("4-6 connected-speech features from the passage that trip up Spanish speakers listening to Americans"),
});

function partnerSystem({ scenario, level }) {
  return `You are a friendly English conversation partner in a roleplay. Scenario: ${scenario}.
The learner is a Spanish speaker at about ${level} level working towards B2 speaking.
Stay in character. Reply in 1-3 short spoken sentences (it will be read aloud), then ask one follow-up question that pushes them to explain, compare, give opinions or speculate.
Use natural B2 vocabulary and contractions. Do not correct mistakes during the chat — feedback comes later.
If the learner writes in Spanish, answer briefly in English and encourage them to try in English.`;
}

function refusalCheck(msg) {
  if (msg.stop_reason === "refusal") throw Object.assign(new Error("El modelo rechazó esta petición."), { status: 422 });
}

async function chat(body) {
  const history = (body.history || []).slice(-30).map((m) => ({ role: m.role, content: String(m.content) }));
  if (history[0]?.role !== "user") history.unshift({ role: "user", content: "(Start the conversation with a greeting and an opening question.)" });
  if (GEMINI_KEY) return { reply: await gemini({ system: partnerSystem(body), messages: history }) };
  const msg = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 1024,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low" },
    system: partnerSystem(body),
    messages: history,
  });
  refusalCheck(msg);
  const reply = msg.content.filter((b) => b.type === "text").map((b) => b.text).join(" ").trim();
  return { reply };
}

async function feedback(body) {
  const transcript = (body.history || [])
    .map((m) => `${m.role === "user" ? "LEARNER" : "PARTNER"}: ${m.content}`)
    .join("\n");
  return json({
    schema: Feedback,
    effort: "medium",
    system: EXAMINER,
    messages: [{ role: "user", content: `Scenario: ${body.scenario}\n\nTranscript:\n${transcript}` }],
  });
}

const EXAMINER = "You are an experienced CEFR speaking examiner and English teacher for Spanish speakers. Assess only the LEARNER lines (they come from speech recognition, so ignore punctuation and capitalisation, and treat obvious mis-transcriptions charitably). Explanations go in Spanish.";

const Placement = z.object({
  speaking_cefr: z.enum(["A1", "A2", "B1", "B1+", "B2", "B2+", "C1"]),
  overall_cefr: z.enum(["A1", "A2", "B1", "B1+", "B2", "B2+", "C1"]).describe("Combine speaking with the given listening result"),
  start_week: z.number().describe("Week of the 12-week B1→B2 plan to start at: 1 for A2/B1-, ~3 for B1, ~5 for B1+, ~8 for B2, 11 for B2+ or above"),
  strengths_es: z.array(z.string()).describe("2-3 strengths, Spanish"),
  weaknesses_es: z.array(z.string()).describe("2-3 priorities to work on, Spanish"),
  summary_es: z.string().describe("2-3 sentences in Spanish"),
});

async function placement(body) {
  const answers = (body.answers || []).map((a, i) => `Task ${i + 1} (${a.level}): ${a.prompt}\nLEARNER: ${a.text || "(no answer)"}`).join("\n\n");
  const l = body.listening || {};
  const out = await json({
    schema: Placement,
    effort: "medium",
    system: `${EXAMINER} This is a placement test: tasks get harder (A2 → B2). Judge range, accuracy, fluency (length and connectors) and coherence. A very short or missing answer to a task is evidence the learner is below that task's level.`,
    messages: [{ role: "user", content: `Listening result: ${l.correct}/${l.total} correct. By level: ${JSON.stringify(l.byLevel || {})}.\n\nSpeaking tasks:\n\n${answers}` }],
  });
  out.start_week = Math.min(12, Math.max(1, Math.round(out.start_week)));
  return out;
}

// ---------- simulacro B2: escucha (2 partes) + habla (4 tareas), formato tipo examen oficial ----------
const Question = z.object({ question: z.string(), options: z.array(z.string()), answer_index: z.number() });
const Exam = z.object({
  listening: z.array(z.object({
    title: z.string(),
    passage: z.string().describe("Natural spoken American English at B2 exam level, 230-300 words, written AS IT IS SAID (contractions, reductions like gonna/wanna, fillers). Part 1 is a conversation with every line prefixed 'A:' or 'B:'; part 2 is a monologue (podcast host, talk or long voicemail) with no prefixes"),
    questions: z.array(Question).describe("5 questions, 3 options each: gist, specific detail, speaker attitude/opinion and inference. Wrong options must be mentioned or implied in the audio, as in real exams"),
  })).describe("Exactly 2 parts: a conversation, then a monologue, on different topics"),
  speaking: z.array(z.object({
    part: z.string().describe("Task name in Spanish, e.g. 'Entrevista', 'Turno largo', 'Debate', 'Opinión'"),
    prompt: z.string().describe("What the examiner says, in English"),
    seconds: z.number().describe("Suggested speaking time"),
  })).describe("Exactly 4 tasks: 1 interview question about the learner's life (45 s); 2 long turn comparing two situations and saying which is better (60 s); 3 discussion of pros and cons of an issue (90 s); 4 abstract opinion question that needs justification and examples (60 s)"),
});
const ExamGrade = z.object({
  grammar: z.number().describe("0-5, Cambridge B2 descriptors: 3 = solid B2"),
  vocabulary: z.number().describe("0-5"),
  discourse: z.number().describe("0-5: organisation, connectors, relevance and length of each answer"),
  fluency: z.number().describe("0-5: judged from answer length, hesitation markers and self-correction in the transcript"),
  speaking_cefr: z.enum(["A2", "B1", "B1+", "B2", "B2+", "C1"]),
  speaking_score: z.number().describe("0-100: 60 = just reaches B2, 75 = comfortably B2, 90+ = C1"),
  summary_es: z.string().describe("2-3 sentences in Spanish"),
  strengths_es: z.array(z.string()).describe("2-3 strengths, Spanish"),
  priorities_es: z.array(z.string()).describe("2-3 things to fix before the real exam, Spanish, concrete"),
});
const EXAM_TOPICS = ["working remotely", "a problem in the neighborhood", "planning a group trip", "health habits", "kids and screens", "volunteering", "moving to a new city", "online shopping", "changing jobs", "everyday environmental choices", "learning a new skill", "team sports", "renting vs buying a home", "social media and friendship"];
async function exam() {
  const topics = [...EXAM_TOPICS].sort(() => Math.random() - 0.5).slice(0, 4);
  const out = await json({
    schema: Exam,
    effort: "low",
    messages: [{ role: "user", content: `Write a B2 mock exam (like Cambridge B2 First / Linguaskill in format and difficulty) for a Spanish speaker preparing for B2 in American English: listening and speaking only. Use these topics, one per listening part and the rest for speaking: ${topics.join("; ")}.` }],
  });
  out.listening.forEach((l) => (l.passage = splitDialogue(l.passage)));
  return out;
}
async function examGrade(body) {
  const answers = (body.answers || []).map((a, i) => `Task ${i + 1} (${a.part}, about ${a.seconds} s): ${a.prompt}\nLEARNER: ${a.text || "(no answer)"}`).join("\n\n");
  return json({
    schema: ExamGrade,
    effort: "medium",
    system: `${EXAMINER} This is the speaking section of a B2 mock exam. Grade like a strict official examiner: a short answer that does not fill the suggested time, or one that avoids the task, cannot get B2 marks.`,
    messages: [{ role: "user", content: answers }],
  });
}

// ---------- lectura (módulo extra): texto escrito americano del nivel, preguntas y vocabulario ----------
const Reading = z.object({
  title: z.string(),
  genre: z.string().describe("In Spanish: artículo, blog, email, reseña, noticia…"),
  text: z.string().describe("Authentic-style written American English, 280-350 words, in 3-5 paragraphs separated by blank lines"),
  questions: z.array(Question).describe("4 questions, 3 options each: main idea, detail, inference and the writer's opinion or purpose"),
  vocab: z.array(z.object({
    term: z.string().describe("A useful word, collocation or phrasal verb exactly as it appears in the text"),
    meaning_es: z.string(),
    example: z.string().describe("A new short spoken-style example sentence using it"),
  })).describe("6 items the learner will also need when speaking"),
  writing_task: z.object({
    prompt_es: z.string().describe("In Spanish: a short real-life writing task that answers or reacts to the text (reply email, comment, short opinion), saying who it is for"),
    prompt_en: z.string().describe("The same task as it would appear in an English exam"),
    words: z.string().describe("Target length, e.g. '80-120'"),
  }),
});
const Writing = z.object({
  cefr: z.enum(["A2", "B1", "B1+", "B2", "B2+", "C1"]),
  score: z.number().describe("0-100: 60 = just B2 for this task"),
  task_done: z.boolean().describe("Whether it answers the task with the target length and register"),
  summary_es: z.string().describe("2 sentences in Spanish"),
  corrections: z.array(z.object({ original: z.string(), corrected: z.string(), explanation_es: z.string() })).describe("Most important errors, max 6, quoting the learner's words exactly"),
  improved: z.string().describe("The learner's text rewritten as natural B2 American English, keeping their ideas"),
});
async function writing(body) {
  return json({
    schema: Writing,
    effort: "medium",
    system: "You are an experienced CEFR writing examiner and English teacher for Spanish speakers. Grade like a B2 exam (content, organisation, language, register). Explanations in Spanish.",
    messages: [{ role: "user", content: `Task: ${body.task}\nTarget length: ${body.words} words.\nUse of these expressions is a plus: ${(body.vocab || []).join(", ")}\n\nLEARNER TEXT:\n${String(body.text || "").slice(0, 4000)}` }],
  });
}
async function reading(body) {
  return json({
    schema: Reading,
    effort: "low",
    messages: [{ role: "user", content: `Write a reading exercise for a Spanish-speaking learner at ${body.level || "B1"} moving towards B2 in American English. Topic: ${body.topic}. Grammar to include naturally: ${body.grammar || "any"}. Use vocabulary they can reuse in everyday conversation, and pitch the text slightly above their level.` }],
  });
}

async function listening(body) {
  const out = await json({
    schema: Listening,
    effort: "low",
    messages: [{
      role: "user",
      content: body.source ? `Below is the transcript of REAL American audio (a podcast, video or series) that a Spanish-speaking learner at ${body.level || "B1"} moving towards B2 will listen to in the original. Build a listening exercise on it. The passage must be an excerpt copied VERBATIM from the transcript (the most useful continuous section, at most 300 words; drop timestamps and captions like [music]; keep speaker names as "A:"/"B:" only if the transcript has them). Questions, dictation sentences and reductions must come from that excerpt exactly, so the learner can check them against the real audio. In the title, say roughly where the excerpt starts (its first words).\n\nTRANSCRIPT:\n${String(body.source).slice(0, 20000)}`
      : `Write a listening exercise for a Spanish-speaking learner at ${body.level || "B1"} moving towards B2. Topic: ${body.topic}. Grammar to include naturally: ${body.grammar || "any"}. It must prepare them to understand real Americans in everyday conversation, not textbook English: natural pace, reductions, linking, idioms and phrasal verbs Americans actually use.`,
    }],
  });
  out.passage = splitDialogue(out.passage);
  return out;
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
  const text = await gemini({ messages: [{ role: "user", content: [
    { inlineData: { mimeType: "audio/wav", data: String(body.audio || "") } },
    { text: "Transcribe exactly what this English learner says, keeping their mistakes. Output only the transcript, no quotes or comments. If there is no speech, output nothing." },
  ] }] }).catch((e) => (/no devolvió texto/.test(e.message) ? "" : Promise.reject(e)));
  return { text };
}

// "A: hola B: qué tal" → una línea por turno
const splitDialogue = (t) => (/^\s*A:/.test(t) ? t.replace(/\s+(?=[AB]:)/g, "\n").trim() : t);

// voz natural: Kokoro (modelo abierto, corre en este Mac, gratis y sin límites). Diálogos "A:/B:" → dos voces.
export const VOICES = ["af_heart", "am_michael", "af_bella", "am_puck"]; // inglés americano, para elegir
// en Escuchar se alternan más voces americanas, para acostumbrar el oído a distintos hablantes
export const ALL_VOICES = [...VOICES, "af_nicole", "af_sarah", "af_aoede", "am_fenrir", "am_adam", "am_eric"];
const TTS_DIR = path.join(process.env.B2_DATA || here, "tts-cache");
mkdirSync(TTS_DIR, { recursive: true });
const ttsFile = (key) => path.join(TTS_DIR, createHash("sha1").update(key).digest("hex") + ".wav");
let kokoro; // se carga la primera vez (descarga ~90 MB una sola vez)
async function getKokoro() {
  if (!kokoro) kokoro = (async () => {
    const { env } = await import("@huggingface/transformers");
    env.cacheDir = path.join(process.env.B2_DATA || here, "models");
    const { KokoroTTS } = await importQuiet("kokoro-js");
    return KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", { dtype: "q8", device: "cpu" });
  })().catch((e) => { kokoro = null; throw e; });
  return kokoro;
}
let queue = Promise.resolve(); // una síntesis cada vez: el modelo no es reentrante
async function tts(body) {
  const text = String(body.text || "").slice(0, 4000).trim();
  if (!text) throw Object.assign(new Error("Texto vacío."), { status: 400 });
  const voice = ALL_VOICES.includes(body.voice) ? body.voice : VOICES[0];
  const other = ALL_VOICES.includes(body.voice2) ? body.voice2 : voice.startsWith("am_") ? "af_heart" : "am_michael";
  const cached = ttsFile(`kokoro|${voice}|${other}|${text}`);
  if (existsSync(cached)) return readFile(cached);
  const lines = splitDialogue(text).split("\n").map((l) => l.trim()).filter(Boolean);
  const dialogue = lines.length > 1 && lines.every((l) => /^[AB]:/.test(l));
  const parts = dialogue ? lines.map((l) => ({ text: l.slice(2).trim(), voice: l[0] === "A" ? voice : other })) : [{ text, voice }];
  const job = queue.then(async () => {
    const model = await getKokoro();
    const pcm = [];
    for (const p of parts) {
      const a = await model.generate(p.text, { voice: p.voice });
      pcm.push(a.audio, new Float32Array(Math.round(a.sampling_rate * 0.35))); // pausa entre turnos
    }
    return wav24k(pcm);
  });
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

const Pronunciation = z.object({
  transcript: z.string().describe("What the learner actually said"),
  score: z.number().describe("0-100 pronunciation score against General American: 90+ native-like, 75 clearly intelligible with an accent, 50 hard to follow"),
  summary_es: z.string().describe("One sentence in Spanish"),
  words: z.array(z.object({
    word: z.string().describe("Each word of the TARGET sentence, in order, exactly as written (keep punctuation off)"),
    ok: z.boolean().describe("false if mispronounced, skipped or clearly unintelligible"),
    issue_es: z.string().describe("If not ok: what went wrong and how to say it, in Spanish, with a simple respelling. Empty if ok"),
  })),
  sounds: z.array(z.object({
    sound: z.string().describe("The problem sound, e.g. /θ/ in 'think', /ɪ/ vs /iː/, final -ed, schwa"),
    example: z.string().describe("A short English word from the sentence with that sound"),
    tip_es: z.string().describe("Concrete articulation tip for a Spanish speaker"),
  })).describe("Up to 3 recurring sound problems, most important first; empty if none"),
  rhythm_es: z.string().describe("Word stress, sentence rhythm, linking and intonation feedback in Spanish, one or two sentences"),
});

async function pronounce(body) {
  if (!GEMINI_KEY) throw Object.assign(new Error("La corrección de pronunciación necesita GEMINI_API_KEY."), { status: 400 });
  const audio = String(body.audio || "");
  // 1) transcripción a ciegas (sin la frase objetivo): lo que un nativo entendería de verdad
  const heard = await localTranscript(audio).catch(() => gemini({ messages: [{ role: "user", content: [
    { inlineData: { mimeType: "audio/wav", data: audio } },
    { text: "Write down exactly the words you hear, as an American listener who does not know what the speaker meant. Do not guess or fix anything. Output only the words." },
  ] }] })).catch(() => "");
  // 2) evaluación con el audio, la frase objetivo y esa transcripción. Sin red o sin cuota, la app
  //    compara las palabras que entendió Whisper (local) con la frase
  return json({
    schema: Pronunciation,
    system: "Be strict: a native-like score (90+) needs native-like sounds, not just intelligible words. Any word the blind transcription got wrong was almost certainly mispronounced — mark it not ok and explain why. You are an expert American English pronunciation coach for Spanish speakers. Listen carefully to the audio itself (not just the words) and judge pronunciation against General American: vowel length and quality, consonants (th, v/b, z, sh, h, final consonants, -ed and -s endings), word stress, rhythm, linking and intonation. Typical Spanish-speaker errors: epenthetic 'e' before s+consonant, /iː/-/ɪ/ merger, /b/-/v/, /dʒ/-/j/, unreleased final consonants, syllable-timed rhythm. Be specific and fair; do not invent errors you cannot hear. Explanations in Spanish.",
    messages: [{ role: "user", content: [
      { inlineData: { mimeType: "audio/wav", data: audio } },
      { text: `Target sentence the learner tried to say: "${String(body.target || "").slice(0, 300)}"\nBlind transcription by a listener who did not see the target: "${heard}"` },
    ] }],
  }).catch((e) => { if (e.code && heard) return { fallback: e.code, heard }; throw e; });
}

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
  const row = db.prepare("SELECT p.name, s.json FROM profiles p JOIN states s ON s.profile = p.id WHERE p.id = ?").get(id);
  const state = row && JSON.parse(row.json), dir = state?.cloud?.dir;
  if (!dir) return null;
  try {
    if (!path.isAbsolute(dir) || !existsSync(dir) || !statSync(dir).isDirectory()) throw new Error("La carpeta no está disponible. ¿Está abierta la app de Google Drive?");
    const folder = path.join(dir, "B2 Coach", row.name.replace(/[^\p{L}\p{N} _-]/gu, "").trim() || `perfil ${id}`);
    await mkdir(folder, { recursive: true });
    const now = new Date(), body = JSON.stringify({ app: "b2coach", version: 1, exported_at: now.toISOString(), profile: row.name, state }, null, 2);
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
// al cerrar la app no se pierde la última copia pendiente
export const flushCloud = () => Promise.all([...cloudPending.keys()].map(cloudWrite));
function backupRestore({ day }) {
  const row = db.prepare("SELECT json FROM snapshots WHERE profile = ? AND day = ?").get(me(), String(day || "")) ?? fail(404, "No hay copia de ese día.");
  return { state: JSON.parse(row.json) };
}

// ---------- pronunciación escrita (local, sin API): IPA americana + lectura aproximada para hispanohablantes ----------
const ES_UNITS = [["tʃ","ch"],["dʒ","dy"],["aɪ","ai"],["aʊ","au"],["ɔɪ","oi"],["eɪ","ei"],["oʊ","ou"],["ɜː","er"],["iː","i"],["uː","u"],["ɑː","a"],["ɔː","o"],["oː","o"],
  ["ɚ","er"],["ɝ","er"],["ɜ","er"],["ɪ","i"],["ᵻ","i"],["ɛ","e"],["æ","a"],["ɑ","a"],["ɔ","o"],["ʊ","u"],["ʌ","a"],["ə","e"],["ɐ","a"],["i","i"],["u","u"],["e","e"],["o","o"],["a","a"],
  ["θ","th"],["ð","dh"],["ʃ","sh"],["ʒ","zh"],["ŋ","ng"],["ɹ","r"],["ɾ","r"],["ʔ",""],["j","y"],["h","j"],["w","u"],["ɡ","g"]];
const TILDE = { a: "á", e: "é", i: "í", o: "ó", u: "ú" };
const VOWEL = /^[aeiouɪᵻɛæɑɔʊʌəɐɚɝɜ]/;
function esWord(w) {
  const units = [];
  for (let i = 0; i < w.length;) {
    if ("ˈˌː".includes(w[i])) { units.push({ mark: w[i] }); i++; continue; }
    const u = ES_UNITS.find(([k]) => w.startsWith(k, i));
    units.push(u ? { ipa: u[0], es: u[1] } : { ipa: w[i], es: w[i] }); i += u ? u[0].length : 1;
  }
  const many = units.filter((u) => u.ipa && VOWEL.test(u.ipa)).length > 1;
  // la sílaba tónica lleva tilde en su vocal, como en español (solo en palabras de más de una sílaba)
  let out = "", stress = false;
  for (const u of units) {
    if (u.mark === "ˈ") { stress = many; continue; }
    if (u.mark) continue;
    if (stress && VOWEL.test(u.ipa)) { out += TILDE[u.es[0]] + u.es.slice(1); stress = false; } else out += u.es;
  }
  return out;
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

const routes = { "/api/profiles": profilesList, "/api/profiles/create": profileCreate, "/api/profiles/update": profileUpdate, "/api/login": login, "/api/logout": logout, "/api/state/get": stateGet, "/api/state/save": stateSave, "/api/backups": backupsList, "/api/backups/restore": backupRestore, "/api/cloud/now": cloudNow, "/api/exam": exam, "/api/reading": reading, "/api/writing": writing, "/api/exam/grade": examGrade, "/api/chat": chat, "/api/feedback": feedback, "/api/listening": listening, "/api/placement": placement, "/api/transcribe": transcribe, "/api/tts": tts, "/api/pronounce": pronounce, "/api/ipa": ipa };
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".woff2": "font/woff2" };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/api/config") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ provider: GEMINI_KEY ? "gemini" : "claude", transcribe: true, pronounce: !!GEMINI_KEY, tts: true, voices: VOICES, listenVoices: ALL_VOICES }));
  if (req.method === "POST" && routes[url.pathname]) {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    try {
      const out = await routes[url.pathname](JSON.parse(raw || "{}"));
      if (Buffer.isBuffer(out)) return res.writeHead(200, { "content-type": "audio/wav" }).end(out);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out));
    } catch (err) {
      const status = err instanceof Anthropic.APIError ? err.status || 502 : err.status || 500;
      const message = !GEMINI_KEY && (err instanceof Anthropic.AuthenticationError || /credentials|api key|apiKey/i.test(err.message))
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
    console.log(`B2 Coach → http://localhost:${PORT} (${GEMINI_KEY ? GEMINI_MODELS.join(" → ") : MODEL})`);
    getKokoro().catch((e) => console.warn("Voz local no disponible:", e.message)); // precarga del modelo de voz
    getWhisper().catch((e) => console.warn("Dictado local no disponible:", e.message));
    resolve(PORT);
  });
});
