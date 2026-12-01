# B2 Coach — Requisitos

## Resumen
B2 Coach es una app personal (sobre todo en el Mac, también en Android) para hablar y entender inglés a **nivel B2, orientado a entrevistas técnicas y al trabajo remoto como junior React**. Complementa a Dev Coach: cuando está conectada, cada día practica en inglés los temas técnicos de esa semana en Dev Coach. La interfaz está en español y la práctica en inglés.

## Planteamiento del problema
### El problema
Necesitas defenderte en inglés en entrevistas técnicas y en el trabajo remoto (nivel B2) con 30-45 minutos al día. Hoy B2 Coach practica inglés general sin relación con tu plan técnico, tiene muchas secciones, te hace esperar, la voz falla y no ves si te acercas.

### Usuario principal
- Una sola persona, el dueño de la app: hispanohablante, de B1 a B2, que prepara entrevistas de Junior React.
- Usa B2 Coach en el Mac, después de Dev Coach.
- Lo que le frustra:
  - no saber qué hacer;
  - esperas al generar;
  - fallos de voz y micrófono;
  - no ver su progreso.

### Situaciones clave
1. **Después de Dev Coach:** en el Mac, haces 30-45 minutos de inglés sobre los temas de esa semana (por ejemplo, explicar Redux en inglés).
2. **Entrevista en inglés:** dentro de 3 días. Quieres un simulacro técnico en inglés de esa oferta.
3. **Progreso:** quieres saber si ya estás en B2 y si pasarías una entrevista en inglés.
4. **Sin conexión con Dev Coach:** el plan usa el inglés de trabajo de un junior por defecto (standups, code review, entrevista).

### Preguntas de oportunidad («¿Cómo podríamos…?»)
1. ¿Cómo podríamos hacer que el inglés de cada día refuerce lo técnico de ese día?
2. ¿Cómo podríamos quitar las esperas y los fallos de voz?
3. ¿Cómo podríamos mostrar lo cerca que estás de B2 y de una entrevista en inglés?
4. ¿Cómo podríamos reducir las 11 secciones a un siguiente paso claro?

## Problema
- La app tiene 11 secciones: Plan, Conversación, Escucha, Shadowing, Repaso, Test, Libre, Examen, Lectura, Test de lectura y escritura, y Ajustes.
- El plan de 12 semanas trabaja inglés general, sin relación con Dev Coach.
- La escucha y la conversación tardan en generarse, y el audio y el micrófono han dado problemas.
- No se ve el avance hacia B2 ni la preparación para una entrevista en inglés.

## Objetivos y métricas de éxito
- **Éxito:** defenderte en entrevistas técnicas y en el trabajo remoto en inglés, con el B2 como medida.
- **Señales que se pueden medir:**
  - nivel CEFR estimado en conversación;
  - aciertos de escucha;
  - nota de los simulacros técnicos en inglés;
  - errores frecuentes que ya no se repiten.

## Usuarios
- **Principal:** tú.
- **Secundarios:** ninguno.
- **Roles:** uno solo.
- **Contexto:** Mac, con micrófono y auriculares, 30-45 minutos al día, después de Dev Coach.

## Tareas principales (por orden de importancia)
1. Conversación por voz: role-plays y entrevista técnica en inglés, con corrección.
2. Escucha con preguntas (3 reproducciones).
3. Shadowing y repaso.
4. Examen, lectura y escritura tipo B2.

## Alcance
### Imprescindible
- Las 4 tareas principales.
- Un siguiente paso claro.
- Una sesión de 30-45 minutos preparada sin esperas.
- Progreso visible hacia B2 y hacia la entrevista en inglés.
- **Conexión con Dev Coach:**
  - En el Mac, B2 Coach lee automáticamente el plan activo de Dev Coach (semana, temas, oferta y su requisito de inglés).
  - El plan B2 mantiene la gramática y el nivel, y usa esos temas en shadowing, escucha y conversación.
  - Sin conexión con Dev Coach, usa temas de trabajo tech por defecto.
  - En Android, la conexión va por la copia en la nube.
### Deseable
- Simulacro técnico en inglés de una oferta concreta con fecha.
### No entra (en esta versión)
- Uso por varias personas.
- Funciones sociales.
- Premios o insignias.
- Cuentas propias en la nube.

## Contenido y datos
- El progreso y las tarjetas se guardan en el equipo, con la copia en la nube actual.
- Dev Coach se lee pero no se modifica.

## Plataforma e integraciones
- Electron en Mac (principal) y Capacitor en Android.
- Voz local: Whisper y Kokoro.
- IA: cuentas y proveedores gratuitos.
- Integración con Dev Coach: solo lectura.

## Limitaciones
- 30-45 minutos al día.
- Coste cero.
- La tecnología actual.

## Marca y tono
- **Personalidad:** entrenador directo, igual que Dev Coach.
- **Nunca debe sentirse:** como un curso genérico, una app lenta o una app infantil.
- **Estilo visual:** el de la propia app.

## Ciclo de vida
- **Primera vez:** test opcional.
- **Día a día:** abrir la app y hacer la sesión.
- **Recordatorio:** el que ya existe.

## Casos límite y estados
- **Sin conexión o sin IA:** lo guardado funciona (audios y frases ya generados, repaso).
- **Voz:**
  - estados claros: preparando, sonando, terminó, grabando y transcribiendo;
  - si falla, ofrecer escribir.
- **Dev Coach no instalado o sin plan:** se usan los temas por defecto.

## Supuestos (aprobados)
1. Una sola persona; sin funciones sociales ni premios.
2. Los datos se guardan en el equipo y en la nube actual.
3. Sin conexión, sigue funcionando lo guardado.
4. WCAG AA y uso por teclado; interfaz en español y práctica en inglés.

## Preguntas abiertas
- Ninguna.

## Registro de decisiones
| Decisión | Opciones consideradas | Elegida | Por qué |
|---|---|---|---|
| Éxito | Entrevistas en inglés / Certificado / Ambas | Entrevistas técnicas en inglés | Encaja con Dev Coach |
| Tiempo | 30-45 / 45-60 / <20 min | 30-45 min | Sostenible junto a Dev Coach |
| Inglés técnico | Dentro de la sesión / Una tarea más / Semanas alternas | Dentro de la sesión | Refuerza lo técnico del día |
| Contexto | Móvil / Mac / Ambos | Mac | Elección del usuario |
| Sin Dev Coach | Inglés de trabajo tech / B2 general | Inglés de trabajo tech | Siempre apunta al mismo objetivo |
| Tono | Directo / Cercano | Directo | Coherente con Dev Coach |
| Conexión | Automática / Importar / En los dos sentidos | Automática en el Mac (Android por la nube) | Sin pasos manuales |
