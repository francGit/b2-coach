// Lógica de IA común a la app de escritorio (server.mjs) y a la de Android (mobile/api.js):
// llamadas a Gemini, schemas y prompts. Solo usa fetch y zod, nada de Node.
import { z } from "zod";

// voces Kokoro de inglés americano: las 4 para elegir y, en Escuchar, más hablantes para acostumbrar el oído
export const VOICES = ["af_heart", "am_michael", "af_bella", "am_puck"];
export const ALL_VOICES = [...VOICES, "af_nicole", "af_sarah", "af_aoede", "am_fenrir", "am_adam", "am_eric"];
// "A: …\nB: …" → un trozo por turno con la voz de cada hablante
export function ttsParts(text, voice, voice2) {
  voice = ALL_VOICES.includes(voice) ? voice : VOICES[0];
  const other = ALL_VOICES.includes(voice2) ? voice2 : voice.startsWith("am_") ? "af_heart" : "am_michael";
  const lines = splitDialogue(text).split("\n").map((l) => l.trim()).filter(Boolean);
  const dialogue = lines.length > 1 && lines.every((l) => /^[AB]:/.test(l));
  return { voice, other, parts: dialogue ? lines.map((l) => ({ text: l.slice(2).trim(), voice: l[0] === "A" ? voice : other })) : [{ text, voice }] };
}
export const DEFAULT_MODELS = ["gemini-4-hydrogen", "gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite"];
// fallo de red (Node: «fetch failed» con causa; navegador: «Failed to fetch»): no es culpa del modelo
const isNetError = (e) => e?.name === "TypeError" && (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|ECONNRESET|UND_ERR_CONNECT/.test(`${e.cause?.code} ${e.cause?.message}`) || /Failed to fetch|Load failed|NetworkError/i.test(e.message));

export function createGemini({ key, models = DEFAULT_MODELS }) {
  // modelos que acaban de fallar se saltan un rato: sin cuota (429) 30 min, saturados o lentos 3 min.
  // Así no se pierde tiempo preguntando primero a un modelo que va a fallar otra vez.
  const cooldown = new Map();
  const rest = (model, status) => cooldown.set(model, Date.now() + (status === 429 ? 30 : 3) * 60000);
  // Gemini (REST generateContent). Devuelve texto, o el JSON ya parseado si hay schema.
  // usage (opcional): aquí se dejan el modelo que contestó y los tokens, para el registro de consumo
  async function gemini({ system, messages, schema, usage }) {
    const contents = messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: Array.isArray(m.content) ? m.content : [{ text: m.content }] }));
    const generationConfig = {};
    if (schema) {
      const { $schema, ...json } = z.toJSONSchema(schema);
      Object.assign(generationConfig, { responseMimeType: "application/json", responseJsonSchema: json });
    }
    const body = JSON.stringify({ ...(system && { systemInstruction: { parts: [{ text: system }] } }), contents, generationConfig });
    let data, lastErr, offline = 0, tried = 0;
    const live = models.filter((m) => !(cooldown.get(m) > Date.now()));
    for (const model of live.length ? live : models) {
      if (usage) usage.model = model;
      try {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: "POST", body, signal: AbortSignal.timeout(45000),
          headers: { "content-type": "application/json", "x-goog-api-key": key },
        });
        const d = await r.json().catch(() => ({}));
        if (r.ok) { data = d; break; }
        lastErr = Object.assign(new Error(`Gemini (${model}): ${d.error?.message || r.status}`), { status: r.status });
        if (![429, 500, 503, 504].includes(r.status)) throw lastErr;
      } catch (e) {
        if (e.status && ![429, 500, 503, 504].includes(e.status)) throw e;
        // sin red: no es culpa del modelo, no se le pone en espera
        if (isNetError(e)) { offline++; tried++; lastErr = e; continue; }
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
    const um = data.usageMetadata || {};
    if (usage) Object.assign(usage, { input: um.promptTokenCount || 0, output: (um.candidatesTokenCount || 0) + (um.thoughtsTokenCount || 0) });
    const text = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
    if (!text) throw Object.assign(new Error(`Gemini no devolvió texto (${data.candidates?.[0]?.finishReason || data.promptFeedback?.blockReason || "sin motivo"}).`), { status: 422 });
    return schema ? schema.parse(JSON.parse(text)) : text;
  }
  return gemini;
}

// transcripción de un WAV en base64 con Gemini (respaldo en el Mac; la única en Android)
export const TRANSCRIBE_PROMPT = "Transcribe exactly what this English learner says, keeping their mistakes. Output only the transcript, no quotes or comments. If there is no speech, output nothing.";
export const BLIND_PROMPT = "Write down exactly the words you hear, as an American listener who does not know what the speaker meant. Do not guess or fix anything. Output only the words.";
export const geminiTranscribe = (gemini, audio, prompt = TRANSCRIBE_PROMPT) =>
  gemini({ messages: [{ role: "user", content: [{ inlineData: { mimeType: "audio/wav", data: String(audio || "") } }, { text: prompt }] }] })
    .catch((e) => (/no devolvió texto/.test(e.message) ? "" : Promise.reject(e)));

// "A: hola B: qué tal" → una línea por turno
export const splitDialogue = (t) => (/^\s*A:/.test(t) ? t.replace(/\s+(?=[AB]:)/g, "\n").trim() : t);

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

// handlers de /api/*: json() devuelve el objeto del schema; chatReply() el texto del compañero;
// blindTranscript(audio) lo que entiende un oyente que no conoce la frase
export function makeAI({ json, chatReply, blindTranscript }) {
  async function chat(body) {
    const history = (body.history || []).slice(-30).map((m) => ({ role: m.role, content: String(m.content) }));
    if (history[0]?.role !== "user") history.unshift({ role: "user", content: "(Start the conversation with a greeting and an opening question.)" });
    return { reply: await chatReply({ system: partnerSystem(body), messages: history }) };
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

  async function pronounce(body) {
    const audio = String(body.audio || "");
    // 1) transcripción a ciegas (sin la frase objetivo): lo que un nativo entendería de verdad
    const heard = await blindTranscript(audio).catch(() => "");
    // 2) evaluación con el audio, la frase objetivo y esa transcripción. Sin red o sin cuota, la app
    //    compara las palabras de esa transcripción con la frase
    return json({
      schema: Pronunciation,
      system: "Be strict: a native-like score (90+) needs native-like sounds, not just intelligible words. Any word the blind transcription got wrong was almost certainly mispronounced — mark it not ok and explain why. You are an expert American English pronunciation coach for Spanish speakers. Listen carefully to the audio itself (not just the words) and judge pronunciation against General American: vowel length and quality, consonants (th, v/b, z, sh, h, final consonants, -ed and -s endings), word stress, rhythm, linking and intonation. Typical Spanish-speaker errors: epenthetic 'e' before s+consonant, /iː/-/ɪ/ merger, /b/-/v/, /dʒ/-/j/, unreleased final consonants, syllable-timed rhythm. Be specific and fair; do not invent errors you cannot hear. Explanations in Spanish.",
      messages: [{ role: "user", content: [
        { inlineData: { mimeType: "audio/wav", data: audio } },
        { text: `Target sentence the learner tried to say: "${String(body.target || "").slice(0, 300)}"\nBlind transcription by a listener who did not see the target: "${heard}"` },
      ] }],
    }).catch((e) => { if (e.code && heard) return { fallback: e.code, heard }; throw e; });
  }

  return { chat, feedback, placement, exam, examGrade, reading, writing, listening, pronounce };
}

// ---------- pronunciación escrita: IPA americana → lectura aproximada para hispanohablantes ----------
const ES_UNITS = [["tʃ","ch"],["dʒ","dy"],["aɪ","ai"],["aʊ","au"],["ɔɪ","oi"],["eɪ","ei"],["oʊ","ou"],["ɜː","er"],["iː","i"],["uː","u"],["ɑː","a"],["ɔː","o"],["oː","o"],
  ["ɚ","er"],["ɝ","er"],["ɜ","er"],["ɪ","i"],["ᵻ","i"],["ɛ","e"],["æ","a"],["ɑ","a"],["ɔ","o"],["ʊ","u"],["ʌ","a"],["ə","e"],["ɐ","a"],["i","i"],["u","u"],["e","e"],["o","o"],["a","a"],
  ["θ","th"],["ð","dh"],["ʃ","sh"],["ʒ","zh"],["ŋ","ng"],["ɹ","r"],["ɾ","r"],["ʔ",""],["j","y"],["h","j"],["w","u"],["ɡ","g"]];
const TILDE = { a: "á", e: "é", i: "í", o: "ó", u: "ú" };
const VOWEL = /^[aeiouɪᵻɛæɑɔʊʌəɐɚɝɜ]/;
export function esWord(w) {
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
