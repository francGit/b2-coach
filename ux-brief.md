# B2 Coach — UX brief

Viene de `requirements.md`. El problema: necesitas defenderte en inglés en entrevistas técnicas y en el trabajo remoto (nivel B2) con 30-45 minutos al día. La app actual no tiene relación con tu plan técnico, tiene 11 secciones, te hace esperar, la voz falla y no ves tu progreso.

## Conceptos explorados
| Concepto | Idea | Gana en | Pierde en | Resultado |
|---|---|---|---|---|
| A · Sesión guiada | Sesión de 35′ como en Dev Coach | Coherencia entre las dos apps, cero dudas | Las partes van separadas | Forma del híbrido |
| B · Una conversación al día | Escucha, shadowing y conversación salen de una sola situación técnica | Todo se refuerza; parecido a la vida real | Menos variedad | Contenido del híbrido |
| C · Mapa de nivel | Panel de habilidades CEFR y tú eliges | Progreso visible | Tú decides cada día | Solo su tarjeta de progreso |

**Elegido:** la forma de A, el contenido de B y la tarjeta de progreso de C.

## Recorrido
| Etapa | Qué quieres | Qué haces | Qué te frena hoy | Oportunidad |
|---|---|---|---|---|
| Primer día | Empezar | Abrir la app: detecta Dev Coach | 11 secciones | Arranque sin preguntas |
| Sesión diaria | 35′ sin pensar | Pulsar «Empezar» | Esperas y voz | Preparada de antemano; estados de voz claros |
| Entrevista en inglés | Llegar preparado | La oferta con fecha llega desde Dev Coach | Nada lo conecta hoy | Simulacro técnico en inglés |
| Progreso | Saber si estás en B2 | Mirar la tarjeta | No se ve | Nivel estimado y preparación |

## Flujos
### Sesión del día
1. «Hoy» muestra la situación técnica del día: la semana de Dev Coach más la gramática B2.
2. Pulsas «Empezar».
3. **Escucha:** un nativo hace la situación; tienes 3 reproducciones y preguntas.
4. **Shadowing:** 3 frases clave del audio.
5. **Conversación:** haces tú la situación con la IA, por voz.
6. **Repaso:** tus errores y tarjetas.
7. **Resumen:** nivel estimado y lo que toca mañana.

**Si algo falla:**
- **Sin conexión:** se usa una situación ya guardada.
- **Voz:** si falla, se puede escribir; los estados se ven siempre.
### Entrevista en inglés
1. Dev Coach tiene una oferta activa con fecha.
2. «Hoy» muestra la cuenta atrás.
3. La conversación del día pasa a ser un simulacro técnico en inglés de esa oferta.
### Sin Dev Coach
Temas de trabajo tech por defecto (standups, code review, entrevista).

## Arquitectura de la información
- **Hoy** (sustituye a Plan).
- **Practicar:** Conversación, Escucha, Shadowing, Repaso y Libre.
- **Examen:** Examen, Lectura, y el test de lectura y escritura.
- **Ajustes:** incluye la conexión con Dev Coach y el test de nivel.

## Pantallas
| Pantalla | Acción principal | Contenido, por prioridad | Estados | Tipo |
|---|---|---|---|---|
| **Hoy** | Empezar o seguir | Situación del día y tema de Dev Coach, paso actual, tarjeta de nivel y preparación para la entrevista, cuenta atrás | Primera vez, sin Dev Coach, sin conexión, terminada | **Clave (pantalla principal)** |
| Escucha | Reproducir y responder | Audio, reproducciones que quedan, preguntas | Preparando, sonando, terminó | Clave |
| Shadowing | Grabar la frase | Frase, audio, comparación | Grabando, transcribiendo | Apoyo |
| Conversación | Hablar | Chat de voz, micrófono, escribir si falla | Grabando, transcribiendo, error de voz | Clave |
| Repaso | Responder la tarjeta | Tarjeta y audio | Vacío | Apoyo |
| Resumen | Terminar | Nivel, errores y mañana | — | Apoyo |
| Practicar | Elegir | Las 5 prácticas | — | Apoyo |
| Examen | Elegir prueba | Lectura, escritura y examen | — | Apoyo |
| Ajustes | — | IA, voces, Dev Coach, test | Dev Coach no encontrado | Apoyo |

## Pantalla principal
**Hoy.** Comparte estructura con Dev Coach para que las dos apps sean una familia.

## Principios de UX
1. Una sola acción principal por pantalla.
2. Nunca esperar al empezar.
3. Una situación al día, y todo sale de ella.
4. La voz siempre dice qué está pasando.

**Voz:** entrenador directo; la interfaz en español y la práctica en inglés.

## Conexión con Dev Coach
- B2 Coach lee, sin modificarlo, el plan activo de Dev Coach: semana, temas, oferta, fecha de la entrevista y el requisito de inglés.
- En el Mac lo lee directamente; en Android, por la copia en la nube.
