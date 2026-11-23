// Kokoro (la misma voz natural del Mac) dentro del teléfono, en un hilo aparte para no congelar la app.
// El modelo (~90 MB) se descarga la primera vez y queda guardado en la caché del WebView.
import { KokoroTTS } from "kokoro-js";
import { env } from "@huggingface/transformers";

// motor ONNX incluido en la app (con extensión .js: el servidor local de Android no conoce .mjs)
env.backends.onnx.wasm.wasmPaths = { mjs: `${self.location.origin}/ort/ort-wasm.js`, wasm: `${self.location.origin}/ort/ort-wasm.wasm` };
// varios núcleos solo si el WebView lo permite (aislamiento entre orígenes); si no, uno
env.backends.onnx.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
let tts;
const load = () => (tts ??= KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", {
  dtype: "q8", device: "wasm",
  progress_callback: (p) => p.status === "progress" && postMessage({ type: "progress", file: p.file, loaded: p.loaded, total: p.total }),
}).catch((e) => { tts = null; throw e; }));

let queue = Promise.resolve(); // una síntesis cada vez: el modelo no es reentrante
self.onmessage = ({ data: { id, parts } }) => {
  queue = queue.then(async () => {
    try {
      const model = await load(), pcm = [];
      let rate = 24000;
      for (const p of parts) {
        const a = await model.generate(p.text, { voice: p.voice });
        rate = a.sampling_rate;
        pcm.push(a.audio, new Float32Array(Math.round(rate * 0.35))); // pausa entre turnos
      }
      postMessage({ type: "audio", id, pcm, rate, threads: env.backends.onnx.wasm.numThreads });
    } catch (e) { postMessage({ type: "error", id, error: e.message || String(e) }); }
  });
};
