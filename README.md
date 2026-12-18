# Cursoteca — tus cursos en video, resumidos y en orden

Extensión de Chrome gratuita y de código abierto que convierte tus **cursos en video** (Hotmart, Skool, YouTube y
otras plataformas) en **apuntes ordenados**. Se abre en un **panel lateral junto a la clase**, escucha **solo el
audio del video** (la voz del profesor, nunca tu micrófono) y te entrega:

- **Transcripción sincronizada con el video**: haces clic en cualquier frase y el video salta a ese minuto.
- **Resumen estilo Fathom adaptado a clases**:
  - idea principal (TL;DR)
  - resumen por temas
  - conceptos clave y paso a paso
  - tareas con casilla
  - recursos mencionados y frases destacadas
  - capítulos clicables y preguntas de repaso
- **Pregúntale a la clase**: un chat que responde citando el minuto exacto, como enlace.
- **Capturas de pantalla** de slides, código o dashboards, que la IA usa para entender lo que se mostró.
- **Mis clases**: todas tus clases guardadas, con buscador. Al volver a abrir una lección, sus apuntes
  aparecen solos. Si quedó a medias, puedes **Continuar transcribiendo** desde el primer hueco.
- **Organización por curso y módulo**: cada clase con su curso, módulo numerado y número de clase. Las
  clases nuevas del mismo curso se clasifican solas.
- **Clases en otro idioma**: transcripción y resumen traducidos al español (o al idioma que elijas).
- **Escuchar el resumen**: léelo en voz alta con la voz del navegador (gratis, al instante) o crea un **audio
  con voz natural de Gemini** que queda guardado con la clase y se puede descargar (.wav).
- **Exportar a Markdown** (Notion, Obsidian, Google Docs) una clase, **un módulo** o **un curso completo** en un solo archivo.

Funciona con servicios de IA **gratuitos y sin tarjeta** (Gemini de Google y Groq). Tus claves y tus apuntes se
quedan en tu navegador.

| Resumen de la clase | Transcripción sincronizada | Mis clases por curso | Ajustes |
|---|---|---|---|
| ![Resumen](docs/img/resumen.png) | ![Transcripción](docs/img/transcripcion.png) | ![Mis clases](docs/img/mis-clases.png) | ![Ajustes](docs/img/ajustes.png) |

> Las capturas son de la prueba automática, con una clase de ejemplo.

## Instalación (2 minutos)

1. Descarga la última versión desde **[Releases](https://github.com/villa-369/cursoteca/releases/latest)**:
   el archivo `cursoteca-X.Y.Z.zip`, por ejemplo
   [cursoteca-1.4.1.zip](https://github.com/villa-369/cursoteca/releases/download/v1.4.1/cursoteca-1.4.1.zip).
   Descomprímelo en un lugar fijo de tu computadora: si mueves o borras la carpeta, Chrome deja de encontrar
   la extensión y tus apuntes.
2. En Chrome (o Edge / Brave), abre `chrome://extensions`.
3. Activa **Modo de desarrollador** (arriba a la derecha).
4. Pulsa **Cargar descomprimida** y elige la carpeta que descomprimiste (la que tiene `manifest.json`).
5. Fija el icono de Cursoteca en la barra: pulsa el icono de la pieza de rompecabezas y luego la chincheta.

**Actualizar a una versión nueva:** descarga el zip nuevo, reemplaza el contenido de la misma carpeta y pulsa ↻
en la tarjeta de Cursoteca en `chrome://extensions`. Usar la misma carpeta conserva tus apuntes.

**Desde el código:** si prefieres `git clone https://github.com/villa-369/cursoteca.git`, en el paso 4 elige la
subcarpeta **`extension`**, no la carpeta raíz: la raíz contiene las pruebas y `node_modules`, y Chrome no la carga.

Requiere Chrome 116 o posterior. No hay paso de compilación: si cambias el código, pulsa ↻ en `chrome://extensions`.

## Configuración de claves (una vez): gratis y sin tarjeta

Hay dos opciones gratuitas. Si Groq te muestra «Access denied. Please check your network settings», no da
servicio en tu país o en tu red: usa la opción B.

**Opción A: Groq para transcribir + Gemini para resumir** (la transcripción más precisa)

| | Servicio | Dónde se consigue la clave |
|---|---|---|
| Transcripción | **Groq** (`whisper-large-v3-turbo`) | [console.groq.com/keys](https://console.groq.com/keys) → *Create API Key* (empieza por `gsk_`) |
| Resumen y chat | **Gemini** (modelo automático) | [aistudio.google.com/apikey](https://aistudio.google.com/apikey) → *Create API key* (empieza por `AIza`) |

**Opción B: solo Gemini** (una sola clave de Google para todo)

1. En **Transcripción**, elige *Gemini (Google, gratis)* y deja la clave vacía.
2. En **Resumen (IA)**, deja *Gemini* y pega la clave `AIza…`. Se usa también para transcribir.

Cada tramo grabado se convierte a WAV (mono, 16 kHz) y se envía a Gemini, que devuelve el texto con los
segundos. Para transcribir se usa el modelo **Flash-Lite**, que tiene más cupo diario. Los minutos son algo
menos precisos que con Whisper, pero bastan para saltar a cada momento de la clase.

En ambos casos, al terminar:

1. Elige el idioma de las clases (español por defecto) y el de los apuntes.
2. Pulsa **Probar claves**. Debes ver «✅ Transcripción OK» y «✅ Resumen OK».
3. Pulsa **Guardar**.

### Límites de los planes gratis

Cambian con frecuencia; consúltalos en la consola de cada servicio.

- **Groq**: transcribe unas 8 horas de audio al día. A 1,5× eso equivale a unas 12 horas de clase.
- **Gemini**:
  - El modelo Flash gratuito tiene pocas peticiones al día. Cada clase gasta 1 en el resumen y 1 por cada
    pregunta del chat.
  - Si también transcribes con Gemini, cada tramo de audio (máx. 5 min) es una petición a Flash-Lite. Una
    clase de 1 hora a 1,5× gasta unas 8–12; más si pausas o saltas mucho, porque cada corte crea un tramo.
  - Si se agota el cupo o Flash está saturado, Cursoteca pasa solo al modelo **Flash-Lite**, que admite muchas más.
  - **Respaldo con NVIDIA (opcional):** si pones una clave en Ajustes → «Respaldo con NVIDIA» y el servicio
    sigue saturado o sin cupo, lo hace NVIDIA (gratis):
    - el resumen y «Pregúntale», con Nemotron 3.5 Super VL (si el resumen usa Gemini);
    - la transcripción, con Nemotron 3 Nano Omni (si transcribes con Groq o Gemini). Transcribe algo peor,
      sobre todo con ruido, pero no pierdes ese tramo de la clase.
  - **Audio del resumen**: cada «Crear audio con Gemini» gasta 1 petición del modelo de voz (Flash TTS), que en
    el plan gratis tiene muy pocas al día (unas 10). Si se agota, «▶ Escuchar» sigue funcionando: usa la voz del
    navegador y no gasta nada.
  - El cupo se renueva cada día. En **Avanzado** puedes escribir un modelo concreto.
  - Lee también las capturas de pantalla.

### Otras opciones

- **NVIDIA** ([build.nvidia.com](https://build.nvidia.com)): gratis con el modelo Nemotron 3.5 Super VL, con más cupo diario que Gemini Flash (unas 40 peticiones por minuto). Lee también las capturas.
- **Groq también para el resumen**: es gratis, pero su cupo por minuto es bajo y sirve solo para clases cortas.
- **Claude / OpenAI**: de pago, y Claude es el de mejor calidad.
- **Ollama** en tu PC, gratis e ilimitado si tienes un buen equipo. Inícialo con `OLLAMA_ORIGINS=chrome-extension://*`.
- Cualquier servidor compatible con la API de OpenAI, desde **Avanzado** (modelo y URL base). Si usas una URL
  personalizada, Chrome te pedirá permiso para acceder a ella.

Las claves se guardan **solo** en `chrome.storage.local` de tu navegador y se envían únicamente al servicio que
elijas.

## Uso

1. Abre la lección en Hotmart o Skool.
2. Pulsa el **icono de Cursoteca** en la barra: se abre el panel al lado de la clase.
   Ese clic es también el permiso que Chrome exige para capturar el audio de la pestaña.
3. Deja marcado **Desde el inicio**, elige la **velocidad** (1,5× por defecto) y pulsa **▶ Transcribir esta clase**.
   Si quieres empezar en otro punto, escribe el minuto en **o desde el minuto** (`12`, `12:30` o `1:02:30`).
4. El video se coloca al inicio, cambia a esa velocidad y se reproduce. Sigues oyendo la clase normalmente.
   Cada pocos minutos aparece la transcripción. Mientras tanto verás:
   - el punto rojo de grabación
   - el minuto actual / la duración y la velocidad
   - la barra con las partes ya escuchadas y el % de la clase escuchado
   - los tramos pendientes de transcribir
5. Puedes pausar, adelantar o retroceder. Cursoteca sigue el minuto real del video y no duplica lo que ya escuchó.
6. Al terminar el video se genera el resumen automáticamente. También puedes:
   - **Terminar y resumir** en cualquier momento.
   - **Detener**: guarda lo transcrito sin generar el resumen.
   - **Pausar**: pausa el video y la escucha.

### Organizar por cursos y módulos

Debajo del título de cada clase guardada aparece **＋ Asignar a un curso**. Ahí indicas el **curso**, el
**módulo** (opcional) y el **número de la clase**.

- En el mismo formulario puedes **cambiar el título de la clase** (o pulsa ✏️ junto al título). Si lo dejas
  vacío, vuelve el título automático. Tu título se mantiene aunque regeneres el resumen.
- Al escribir un curso que ya existe, se proponen su último módulo y el siguiente número.
- Las clases nuevas del **mismo curso** se clasifican solas, con el siguiente número. Cursoteca reconoce el
  curso por la dirección: en Skool por el código del curso, en Hotmart por el producto y en YouTube por la
  lista de reproducción (`&list=…`). En otras plataformas eliges el curso una vez por clase.
- Cada módulo tiene un **número** (Módulo nº): se propone solo (el siguiente del curso, o el que ya tiene ese
  módulo) y es el mismo para todas sus clases. Los módulos se ordenan por ese número.
- **Mis clases** muestra cada curso con sus módulos («Módulo 2 · Cierre») y clases en orden. Pulsa el nombre
  del curso para plegarlo, **#** para cambiar el número de un módulo y ✏️ para cambiar el nombre de un curso
  o de un módulo en todas sus clases.
- Arriba, el filtro **Todos los cursos** permite ver un solo curso, y **Plegar todo** deja solo la lista de
  cursos. Cursoteca recuerda lo que plegaste y el curso elegido.
- **⬇ .md** junto al curso descarga **todo el curso en un solo archivo**: un índice y, por módulo, cada clase
  con su resumen, sus preguntas a Cursoteca y su transcripción.
- **⬇ .md** junto a un módulo descarga **solo ese módulo**: un índice de sus clases y cada una con su resumen y
  sus preguntas a Cursoteca y su transcripción.

### Consejos

- **No silencies el video** desde el reproductor: Cursoteca necesita ese audio. Sí puedes bajar el volumen del sistema.
- **1,5×** es un buen equilibrio. A 2× la transcripción puede perder palabras.
- Deja la pestaña de la clase **visible** si quieres capturas de pantalla. Si el video está protegido y la
  captura sale negra, se descarta sola.
- Si aparece «Chrome no dio permiso para capturar el audio», vuelve a **pulsar el icono de Cursoteca estando
  en la clase**. Chrome lo exige cada vez que navegas a otra página.
- También funciona en otras plataformas: Kajabi, Teachable, YouTube, Vimeo, Loom, Wistia, Vidalytics, Panda Video…
  Si no encuentra el reproductor, transcribe igual usando el reloj de la grabación (no podrás saltar a minutos).
- Si cambias de lección o cierras la pestaña, Cursoteca detiene la escucha y termina de transcribir lo pendiente.
- **Escuchar el resumen** (pestaña Resumen):
  - **▶ Escuchar** lee todo el resumen con la voz del navegador, en el orden de la pantalla: idea principal,
    resumen, conceptos clave, paso a paso, tareas, recursos, frases destacadas, capítulos, preguntas de repaso
    y lo que se vio en pantalla, sin minutos ni símbolos. Las voces «Google español» de Chrome o las «Natural» de Edge suenan mejor.
  - **🎧 Crear audio con Gemini** usa tu clave de Gemini (la del resumen o la de transcripción) y tarda hasta un
    minuto. El audio se guarda con la clase: puedes oírlo en el panel o pulsar «Descargar audio (.wav)» para
    llevarlo al celular. Si regeneras el resumen, el panel avisa de que el audio quedó viejo.

### Clases en otro idioma (por ejemplo, un video de YouTube en inglés)

El resumen, el chat y los apuntes salen siempre en el **Idioma de los apuntes**. Para tener también la
transcripción traducida:

1. En **Ajustes**, pon **Idioma de las clases** en el idioma del profesor (por ejemplo, *Inglés*).
2. Marca **Traducir la transcripción al idioma de los apuntes** y pulsa **Guardar**.

- **Con Gemini** escucha y traduce en la misma petición: no gasta cupo extra.
- **Con Groq**, Whisper transcribe en inglés y luego cada tramo se traduce con el servicio del resumen
  (Flash-Lite si usas Gemini): una petición más por tramo. Si esa traducción falla, el tramo se guarda en
  el idioma original para no perderlo.
- La transcripción queda traducida, no literal. Los minutos no cambian.
- Al volver a tus cursos en español, pon otra vez **Idioma de las clases: Español**. Con la casilla marcada y
  ambos idiomas iguales, no se traduce nada.

## Tu Cursoteca en la nube (opcional): ver tus clases en el celular

Puedes publicar tu propia copia de Cursoteca en **tu cuenta de Cloudflare** (gratis para uso personal) y ver tus
cursos en el celular como una app: «Mis clases» por curso y módulo, cada clase con su resumen, tareas, capítulos,
transcripción con buscador, capturas y **«Pregúntale»** para hacerle preguntas a la clase desde el celular
(lo que preguntes ahí aparece también en el chat de la extensión). En el resumen, **▶ Escuchar** lo lee con la
voz del celular y, si creaste el audio con Gemini en la extensión, puedes oírlo y **descargarlo** también ahí. Los minutos de los videos de YouTube abren el video en ese punto.

- Tus datos quedan en **tu** cuenta de Cloudflare (Workers + base de datos D1), no en un servidor ajeno.
- Se entra con **una clave secreta** que solo tú conoces. La dirección `*.workers.dev` queda desactivada.
- Es opcional: sin configurarla, Cursoteca sigue funcionando 100 % en tu navegador.

### Publicarla (una vez, ~10 minutos)

Necesitas una cuenta de Cloudflare con un dominio, y Node.js instalado.

```powershell
npm install
cd cloud
copy wrangler.example.toml wrangler.toml
npx wrangler login
npx wrangler d1 create cursoteca
```

1. En `cloud/wrangler.toml` cambia `cursoteca.ejemplo.com` por tu subdominio y pon el `database_id` que mostró
   el último comando.
2. Crea las tablas y publica:
   ```powershell
   npx wrangler d1 migrations apply cursoteca --remote
   npx wrangler deploy
   ```
3. Crea tu clave (larga y aleatoria) y guárdala en Cloudflare como secreto:
   ```powershell
   node -e "require('fs').writeFileSync('.clave-cursoteca.txt', require('crypto').randomBytes(24).toString('base64url'))"
   npx wrangler secret put CURSOTECA_TOKEN < .clave-cursoteca.txt
   ```
   Abre `cloud/.clave-cursoteca.txt` para copiar la clave. Ese archivo no se sube a GitHub.
4. Para «Pregúntale» en el celular, guarda tu clave de Gemini (la misma de la extensión) como secreto
   y pégala cuando te la pida:
   ```powershell
   npx wrangler secret put LLM_KEY
   ```
   Usa Gemini por defecto. Para otro servicio, añade en `wrangler.toml` una sección `[vars]` con
   `LLM_PROVIDER` (`openai`, `anthropic`, `groq`…) y, si quieres, `LLM_MODEL` y `NOTES_LANG` (idioma de las respuestas).
   Opcional, para que NVIDIA responda si Gemini está saturado:
   ```powershell
   npx wrangler secret put NVIDIA_KEY
   ```

### Conectarla

1. En la extensión, **Ajustes → Nube (opcional)**: escribe la dirección (`https://cursoteca.tudominio.com`)
   y la clave, y pulsa **Probar la nube** y luego **Subir todas mis clases**.
2. Desde entonces, cada clase se sube sola cuando termina o cuando la cambias (curso, título, tareas, chat).
   Si la borras en la extensión, también se borra de la nube.
3. El audio de Gemini de cada clase se sube junto con ella, una sola vez (al crearlo o con «Subir todas mis
   clases»). Pesa unos 3 MB por minuto (WAV sin comprimir) y se guarda en tu base D1:
   en el plan gratis cada base admite 500 MB, unas 2,5 horas de audio en total. Si se llena, la clase se sigue
   subiendo y la extensión avisa de que su audio no se pudo subir.

**Si ya tenías la nube publicada**, vuelve a publicarla para que tenga el audio (crea la tabla nueva):

```powershell
npm run cloud:deploy
```
3. En el celular abre tu dirección, escribe la clave una vez y usa **Agregar a pantalla de inicio**
   (Chrome: menú ⋮; Safari: botón Compartir).

Para actualizar la nube después de bajar una versión nueva: `npm run cloud:deploy`.

## Cómo funciona

```
Página de la clase (content.js en todos los marcos: minuto, play/pausa, velocidad del <video>)
        │ cada segundo y en cada evento
        ▼
Icono → panel.html ⇄ sw.js (service worker: coordina, guarda, capturas, resumen)
                         │  tabCapture.getMediaStreamId → documento offscreen
                         ▼
                    offscreen.js: graba el audio de la pestaña en TRAMOS de reproducción continua
                         │  (corta al pausar, al saltar >2,5 s, al cambiar la velocidad o cada 5 min)
                         └─► Whisper (Groq/OpenAI) o Gemini → frases → tiempoVideo = inicioTramo + tiempoAudio × velocidad
                                    │
                         sw.js une los tramos (sin duplicar lo ya escuchado) en chrome.storage.local
                                    │
                         transcripción + capturas ──► Gemini / Claude / OpenAI / Ollama → resumen JSON
```

| Archivo | Qué hace |
|---|---|
| `extension/manifest.json` | Permisos: captura de pestaña, panel lateral, offscreen, almacenamiento, scripting |
| `extension/sw.js` | Abre el panel, inicia y detiene la captura, une los tramos (en serie por clase), toma capturas y pide el resumen. El estado de la sesión vive en `chrome.storage.session` y sobrevive a reinicios del service worker |
| `extension/offscreen.js` | Graba el audio en tramos ligados al minuto del video y los transcribe en una cola secuencial con reintentos. Al detener, espera el último tramo antes de cerrar |
| `extension/content.js` | Encuentra el `<video>` principal (también en iframes y shadow DOM), informa su estado y salta a minutos |
| `extension/ai.js` | Transcripción y resumen (Groq, Gemini, NVIDIA, OpenAI, Claude, Ollama), prompts y reintentos. Las clases de más de ~150.000 caracteres se resumen por partes |
| `extension/core.js` | Lógica pura y probada: tiempos, clave de la lección, cobertura, unión de tramos, filtro de frases inventadas, Markdown y normalización del JSON |
| `extension/panel.*` | Interfaz del panel lateral: Clase, Mis clases y Ajustes |
| `extension/speech.js`, `panel-audio.js`, `audio-store.js` | Escuchar el resumen: texto que se lee, voz del navegador, audio de Gemini TTS (PCM → WAV) y su guardado en IndexedDB |
| `extension/render.js` | HTML de los apuntes, compartido por el panel y la web del celular |
| `extension/cloud.js`, `panel-cloud.js` | Sincronización opcional con tu nube y su sección en Ajustes |
| `cloud/` | Cursoteca en la nube: Worker de Cloudflare con API, base de datos D1 y páginas para el celular |

### Datos guardados

- `lesson:<hash>`: la clase, con transcripción, cobertura, resumen y chat.
- `frames:<hash>`: hasta 40 capturas JPEG de 1024 px. Al modelo se mandan hasta 12, repartidas por la clase.
- `done:<hash>`: tareas marcadas.
- `index`: lista para «Mis clases».
- `settings`: ajustes y claves.
- Audio del resumen: en IndexedDB (base `cursoteca-audio`), un WAV por clase. Se borra al borrar la clase.

La clave de la lección es la URL sin `#hash` ni parámetros de campaña (`utm_*`, `fbclid`…). Se conservan los
parámetros que identifican la lección, como el `?md=` de Skool.

## Pruebas

```powershell
npm install
npx playwright install chromium
npm test            # tests unitarios de core.js, ai.js y speech.js (Node)
npm run test:e2e    # prueba de extremo a extremo con Playwright (necesita ffmpeg en el PATH)
npm run test:cloud  # la nube en local (wrangler dev + D1 local): API, acceso con clave y páginas del celular
```

La prueba de extremo a extremo:

1. Genera un video de 60 s con ffmpeg y lo sirve en una página local que imita una plataforma: el reproductor
   está en un iframe y dentro de un shadow DOM.
2. Crea una copia de la extensión en `tests/e2e/.work/ext` en la que tabCapture devuelve un oscilador y las
   APIs de IA están simuladas.
3. Verifica:
   - el inicio a 1,5× desde el principio
   - la pausa y el retroceso sin frases duplicadas
   - el 100 % de cobertura y el resumen automático al terminar
   - las capturas, el salto al minuto desde capítulos, transcripción y chat
   - el buscador, la descarga `.md` y la biblioteca
   - Pausar / Detener / «Continuar transcribiendo»
   - el aviso de clase incompleta y el error de permiso
   - «▶ Escuchar» (voz del navegador simulada) y el audio de Gemini: reproducir, descargar el .wav y seguir
     guardado al volver a abrir el panel

Las capturas del panel quedan en `tests/e2e/screenshots/`. Con `HEADED=1` se ve el navegador.

## Privacidad

- Tus claves de API, transcripciones y resúmenes se guardan **solo en tu navegador** (`chrome.storage.local`).
  No hay servidor de Cursoteca ni cuentas.
- El audio de la clase y las capturas se envían **únicamente al servicio de IA que elijas** en Ajustes (Groq,
  Gemini, NVIDIA, OpenAI, Claude u Ollama en tu propia máquina), con tu propia clave.
- Para crear el audio del resumen se envía **solo el texto del resumen** a Gemini, con tu clave. «▶ Escuchar»
  usa la voz del navegador: con las voces de Google de Chrome el texto pasa por los servidores de Google.
- Si desinstalas la extensión, Chrome borra todos sus datos: descarga antes el .md de tus cursos.

## Contribuir

Las sugerencias y los reportes de errores son bienvenidos en **Issues**. Si propones un cambio de código,
ejecuta `npm test` y `npm run test:e2e` antes de enviar el pull request.

## Licencia

[MIT](LICENSE): puedes usarlo, copiarlo y modificarlo libremente, manteniendo el aviso de copyright.

## Nota

Cursoteca no descarga ni copia los videos y no intenta saltarse ningún DRM: solo escucha el audio que tu
navegador ya reproduce, como si tomaras apuntes. Úsala para tu estudio personal de los cursos a los que tienes
acceso y respeta los términos de cada plataforma.
