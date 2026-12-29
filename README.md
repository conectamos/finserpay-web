# MOVIL AI · Transcripción de audios privada

Servicio HTTP aislado para audios de WhatsApp en español. Usa exclusivamente CPU local, Whisper.cpp y los modelos multilingües `base-q8_0` y `small-q5_1`. El primero cubre las solicitudes reconocidas con suficiente confianza. Si entrega una transcripción en español estructuralmente válida pero incierta, el segundo puede mejorar el resultado dentro del presupuesto original de 30 segundos. Una posible revocación del contacto o consulta sensible o financiera incierta se mantiene retenida: un segundo modelo discrepante no puede convertirla en una solicitud comercial. Ambos modelos usan los mismos umbrales, sin instrucciones de contenido ni vocabulario sugerido. El resultado firmado identifica el modelo que realmente lo produjo. La aplicación de origen mantiene la comprobación del contexto, los permisos y la autorización de cualquier operación financiera.

## Arranque y límites

La imagen se inicia con el servicio desactivado. No requiere secretos ni abre SQLite en ese estado, pero verifica los permisos del directorio `/data` antes de iniciar el proceso sin privilegios. `GET /health` devuelve `200` con `{"status":"disabled","busy":false}`. Si se habilita sin configuración completa, devuelve `503` con estado `unavailable`. En estado habilitado y verificado devuelve `200` con `status: ready` y la marca `busy` del proceso. Los endpoints de transcripción exigen autenticación HMAC.

| Variable | Uso |
| --- | --- |
| `PORT` | Puerto HTTP, por defecto 8080 (Railway puede asignarlo). |
| `MOVIL_AUDIO_ENABLED` | Únicamente `true` habilita el servicio. Por defecto `false`. |
| `MOVIL_AUDIO_HMAC_KEY_HEX` | 32 bytes aleatorios, 64 caracteres hexadecimales minúsculos. Clave privada compartida exclusivamente con el cliente autorizado. |
| `MOVIL_AUDIO_LEDGER_KEY_HEX` | 32 bytes distintos de la clave HMAC, para cifrado AES-256-GCM de respuestas. |
| `MOVIL_AUDIO_LEDGER_PATH` | Ruta opcional fija `/data/audio-ledger.sqlite`. |

Se debe utilizar una única réplica privada, sin dominio público, con un volumen persistente dedicado de 500 MB en `/data`. Como Railway monta los volúmenes con propiedad de root, el arranque ajusta exclusivamente el directorio `/data` a UID/GID 1000 y modo 0700, usando un descriptor que rechaza enlaces simbólicos. Los archivos SQLite existentes deben pertenecer ya al servicio y tener permisos privados. Inmediatamente después, el proceso elimina grupos suplementarios, abandona permanentemente sus privilegios y comprueba UID/GID reales, efectivos y guardados y capacidades Linux antes de leer la configuración, verificar el modelo o abrir la red. Cualquier fallo deja el servicio indisponible con diagnóstico de etapa sin datos sensibles. Escucha privada dual-stack IPv4/IPv6. Valor inicial de recursos propuesto: 1 GB de RAM, 2 vCPU. Whisper usa exactamente 2 hilos, FFmpeg 1 hilo de decodificación. Máximo 4 MiB por cuerpo, audio de 200 ms a 30 s y presupuesto local de procesamiento de 30 s. El servicio limita a 8 conexiones y una inferencia simultánea, incluso si más de un proceso accede a la misma base de reconciliación.

El ensayo previo en Windows con Whisper.cpp v1.8.3/base-q8_0 usó 4 hilos y registró unos 234 MiB de memoria de trabajo y 2,4 s de tiempo de pared para audio sintético de 6,145 s. La comparación local posterior con 2 hilos registró aproximadamente 234 MiB para `base` y 479 MiB para `small`, ejecutados secuencialmente. Son mediciones de laboratorio separadas. No acreditan aún latencia ni consumo del contenedor Linux.

## Contrato privado HTTP v1

Enviar audio binario mediante `POST /v1/transcribe` sin query string ni codificación adicional. `Content-Length` es obligatorio. Se admite WAV PCM16 mono 16 kHz (`audio/wav` o `audio/x-wav`) y Ogg Opus de un solo stream (`audio/ogg` o `audio/ogg; codecs=opus`). La forma MIME canónica es `audio/wav` o `audio/ogg; codecs=opus` respectivamente.

Cabeceras requeridas (una aparición por nombre):

- `X-Movil-Audio-Job`: referencia opaca de 64 caracteres hexadecimales minúsculos, derivada del identificador interno de trabajo por el cliente autorizado.
- `X-Movil-Audio-Timestamp`: milisegundos Unix decimales (13 dígitos), dentro de ±60 s del servidor.
- `X-Movil-Audio-Sha256`: SHA-256 hexadecimal minúsculo de los bytes exactos del audio.
- `X-Movil-Audio-Signature`: HMAC-SHA256 hexadecimal minúsculo de este mensaje UTF-8, sin salto final, utilizando la clave HMAC dedicada.

```text
v1
POST
/v1/transcribe
<job>
<timestamp>
<mime-canónico>
<sha256>
```

Una respuesta autenticada incluye `X-Movil-Audio-Response-Signature`, que firma los bytes UTF-8 de:

```text
v1
RESPONSE
<job>
<timestamp-de-la-solicitud>
<status-HTTP-decimal>
<sha256-exacto-del-cuerpo-JSON>
```

Ejemplo ficticio de respuesta HTTP 200:

```json
{"status":"transcribed","language":"es","engineVersion":"whisper.cpp/v1.8.3/base-q8_0","durationMs":1650,"transcript":"Quiero consultar mis cuotas.","meanTokenProbability":0.93,"replayed":false}
```

HTTP 422 indica audio inválido o transcripción retenida (`uncertain`, `timeout`, `integrity`, `engine-failed`, `expired`). HTTP 409 indica conflicto entre el mismo trabajo y distinta huella o MIME. HTTP 429 indica una inferencia en curso. HTTP 413 corresponde a un tamaño superior al límite. HTTP 401 invalida la autenticación. HTTP 503 corresponde a servicio no disponible o capacidad de reconciliación agotada. Las respuestas sin autenticación válida carecen de firma. El cliente verifica firma y resultado antes de utilizar la transcripción y puede reconciliar una misma referencia con exactamente los mismos bytes del audio, sin crear otra operación financiera.

## Custodia y recuperación

SQLite utiliza WAL, transacciones `BEGIN IMMEDIATE`, escritura síncrona y un índice único de trabajo activo. El audio original permanece en el directorio temporal privado del contenedor durante la inferencia. El temporal se elimina al finalizar. No se guarda audio en el volumen. Los resultados se conservan cifrados durante 15 minutos para conciliación de fallos de transporte. Tras ese plazo queda una marca terminal de referencia, MIME y huella durante siete días, con un máximo de 50.000 entradas. Un trabajo con proceso interrumpido y lease vencido después de 45 s queda terminal sin reejecución. El sistema de origen debe mantener la unicidad y el estado de trabajo por mensaje original más allá de esa retención. El límite requiere monitorización de capacidad según volumen real.

El servicio no realiza llamadas de red durante la inferencia, no llama a servicios de IA externos y no registra audio, transcriptos, claves ni identificadores en logs. La firma y la confianza del modelo son comprobaciones complementarias. Una transcripción es contenido suministrado por el interlocutor y conserva las restricciones que aplica FINSER PAY al mensaje de texto equivalente.

## Build y pruebas

```sh
node --no-warnings --test tests/service.test.mjs
docker build -t movil-audio-lab:1.0 .
```

Fuente de Whisper.cpp [v1.8.3, commit `2eeeba56e9edd762b4b38467bab96c2517163158`](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.8.3) y modelos multilingües de revisión fija [base-q8_0](https://huggingface.co/ggerganov/whisper.cpp/blob/0b364b566045a405be7225ee1e415a073e04da77/ggml-base-q8_0.bin), SHA-256 `c577b9a86e7e048a0b7eada054f4dd79a56bbfa911fbdacf900ac5b567cbb7d9`, y [small-q5_1](https://huggingface.co/ggerganov/whisper.cpp/blob/0b364b566045a405be7225ee1e415a073e04da77/ggml-small-q5_1.bin), SHA-256 `ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb`. Whisper.cpp y Whisper se distribuyen bajo MIT. [Licencia Whisper.cpp](https://github.com/ggml-org/whisper.cpp/blob/v1.8.3/LICENSE) y [licencia Whisper](https://github.com/openai/whisper#license). Node 24.14.1 Bookworm Slim se fija por digest oficial. FFmpeg se instala desde el repositorio Debian de la imagen y su huella exacta se guarda en el manifiesto del build; los hashes de ambos modelos y de sus ejecutables se verifican antes de habilitar.

Las pruebas automatizadas de este servicio usan un proveedor de transcripción doble, audio sintético y SQLite real. La transcripción real y el flujo FINSER integrado se probaron de forma independiente en `test-results/whatsapp-audio-lab`. El motor Linux y los permisos del volumen deben verificarse en el primer despliegue del servicio privado antes de habilitarlo.
