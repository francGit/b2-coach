# Design system

Artefacto: https://claude.ai/artifact/KjdgJmiMYeyENhDX9k31US · tokens: `design-tokens.css` (`--app-action` = action-b2 (naranja)).

Sistema de diseño compartido por **Dev Coach** (React junior) y **B2 Coach** (inglés B2 para entrevistas técnicas). Las dos apps son una familia: misma estructura, mismas superficies, mismos componentes. Solo cambia el color de acción: lima en Dev Coach (`action`) y naranja en B2 Coach (`action-b2`).

Nace de la pantalla «Hoy» aprobada (dirección C · Agenda, variante C3 con las barras de C2) en el lienzo https://claude.ai/artifact/2CmCaRRPf4yP1xNZyGvrhz

## Principios
1. **Una sola acción principal por pantalla.** Es el único elemento en `action`. Lo demás es `strong` (negro), con borde `line` o texto subrayado.
2. **Nunca esperar al empezar.** «Hoy» abre con el primer paso ya en pantalla.
3. **Superficies, no sombras.** La jerarquía va de `surface-0` (fondo) a `surface-1` (paneles) y `surface-2` (el paso actual). `strong` invierte para lo que manda: la franja de la oferta y el paso en curso.
4. **El color de estado solo significa estado.** `ok` y `bad` marcan respuestas, nunca preparación. Las barras de preparación van en una sola tinta (`ink`) y lo de hoy lleva la etiqueta `action`.

## Voz
Entrenador directo. Interfaz en español. En B2 Coach, la práctica en inglés. Frases cortas que dicen qué pasa: «Comprobar», «Saltar este paso», «Entrevista en 3 días». Sin exclamaciones ni premios.

## Color
- `surface-0/1/2`: fondo, paneles y paso actual.
- `ink` e `ink-muted`: texto. `ink-muted` cumple 4.5:1 en todas las superficies y temas.
- `strong` y `on-strong`: superficie invertida. En oscuro se invierte (claro sobre oscuro), así que sigue destacando.
- `action` / `action-b2` con `on-action`: acción principal, cuenta atrás, etiqueta «hoy». Nunca como color de texto.
- `ok` / `bad`: solo estados, siempre con texto o icono.

## Tipografía
La fuente del sistema (SF en el Mac) y una monoespaciada para el código. `question` es el tamaño de la pregunta del paso actual; `label` y `tag` llevan los metadatos. El código va en `code` sobre `chip`.

## Espaciado y forma
Paso de 4 px. Paneles con `radius-lg` y relleno `space-6`. Opciones y filas con `radius-md`. Botones, franjas y etiquetas son píldoras (`radius-pill`). Objetivos táctiles de 44 px como mínimo (los botones miden 56).

## Iconos
Trazo de 2 px, extremos redondeados, 22 px y `currentColor`. Sin emoji. Los botones que solo llevan icono tienen `aria-label`.

## Disposición
- **Mac:** navegación de 76 px a la izquierda (Hoy, Empleo o Examen, Practicar, Ajustes). Arriba, la franja de la oferta. Debajo, dos columnas: la sesión (300 px) y el paso actual.
- **Móvil:** el paso actual arriba, la sesión y la preparación plegadas, y la navegación abajo.
