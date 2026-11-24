# B2 Coach — 12 semanas hacia B2 en speaking y listening

1. Copia `.env.example` como `.env` (ya está creado) y pon tu `GEMINI_API_KEY`.
   Sin clave también funciona con tu cuenta, como lpm: Claude (suscripción Pro/Max, con Claude Code) o Gemini (cuenta de Google, con Antigravity CLI: Google ya no deja usar Gemini CLI con cuentas personales).
   En Ajustes → «Conexión con tu cuenta» eliges cuál va primero e inicias sesión (abre Terminal). La pronunciación sigue usando la clave de Gemini, porque escucha tu audio.
2. Arranca:
```bash
cd b2-coach
npm run app     # app de escritorio (Electron)
npm start       # o solo el servidor: abre http://localhost:5173 en Chrome
```
En la app de escritorio el dictado graba tu voz y la transcribe Gemini (necesita `GEMINI_API_KEY`). En Chrome usa el reconocimiento del navegador, que procesa el audio en servidores de Google. La voz es Kokoro, un modelo abierto que corre en tu Mac: inglés americano natural, gratis y sin límites (la primera vez descarga ~90 MB). Se elige en Plan → Ajustes.

- **Test de nivel**: 8 audios de A2 a C1 y 4 preguntas orales; la IA estima tu nivel y te pone en la semana adecuada.
- **Plan**: 12 semanas con tema, gramática, dos role-plays y una escucha cada una, más un registro diario de 45 minutos. El progreso se guarda en localStorage.
- **Hablar**: role-play con Claude (`claude-opus-5-5`); puedes responder por voz o por texto. «Evaluar conversación» devuelve el nivel MCER estimado, una puntuación, correcciones y mejoras B2, y todo eso pasa a Repaso.
- **Escuchar**: audio nuevo generado para cada semana, a tres velocidades, con 4 preguntas y dictado.
- **Pronunciar**: shadowing, con el % de palabras reconocidas.
- **Repaso**: repetición espaciada tipo Leitner (1, 3, 7, 14 y 30 días).
