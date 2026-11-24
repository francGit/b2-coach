// Kokoro (voz natural) en un proceso aparte: sintetizar un diálogo ocupa la CPU varios segundos seguidos
// y, en el proceso del servidor (que en el Mac es el de la app), dejaba la ventana congelada.
// Proceso y no hilo: onnxruntime cargado en un hilo de Electron a la vez que en el principal (Whisper) tumba la app

let model;
async function getModel() {
  if (!model) model = (async () => {
    const { env } = await import("@huggingface/transformers");
    env.cacheDir = process.env.KOKORO_CACHE;
    const { KokoroTTS } = await import("kokoro-js");
    return KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", { dtype: "q8", device: "cpu" });
  })().catch((e) => { model = null; throw e; });
  return model;
}

// si la app se cierra sin avisar, el proceso no se queda huérfano
process.on("disconnect", () => process.exit(0));

// { id, parts: [{ text, voice }] } → { id, pcm: [Float32Array…], rate } o { id, error }
process.on("message", async ({ id, parts }) => {
  try {
    const m = await getModel(), pcm = [];
    let rate = 24000;
    for (const p of parts) {
      const a = await m.generate(p.text, { voice: p.voice });
      rate = a.sampling_rate;
      pcm.push(a.audio, new Float32Array(Math.round(rate * 0.35))); // pausa entre turnos
    }
    process.send({ id, pcm, rate });
  } catch (e) {
    process.send({ id, error: String(e?.message || e) });
  }
});
