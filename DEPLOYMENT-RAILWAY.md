# Publicacion de Conectamos en Railway

Esta guia esta pensada para alguien que no sabe de servidores y quiere publicar la app de la forma mas simple posible.

## Lo que vas a usar

- Railway para subir la aplicacion
- PostgreSQL dentro de Railway
- Un dominio propio opcional

## Antes de empezar

Necesitas:

- una cuenta en GitHub
- una cuenta en Railway
- este proyecto subido a un repositorio privado o publico de GitHub

## Variables de entorno obligatorias

En Railway debes crear estas variables:

- `DATABASE_URL`
- `SESSION_SECRET`
- `EQUALITY_HBM_ACCESS_TOKEN`
- `EQUALITY_HBM_BASE_URL`
- `WOMPI_PUBLIC_KEY`
- `WOMPI_PRIVATE_KEY` para Nequi directo y conciliación por referencia
- `WOMPI_INTEGRITY_SECRET`
- `WOMPI_EVENTS_SECRET`
- `WOMPI_CONECTAMOS_WEBHOOK_URL` para los eventos de la tienda
- `NEXT_PUBLIC_APP_URL`
- `VERIFF_BASE_URL`
- `VERIFF_API_KEY`
- `VERIFF_SHARED_SECRET`
- `VERIFF_CALLBACK_URL`
- `VERIFF_ENVIRONMENT`
- `VERIFF_IDENTITY_MODE`

### Ejemplo de `SESSION_SECRET`

Usa una cadena larga y dificil de adivinar, por ejemplo un texto de 32 a 64 caracteres.

## Paso 1. Subir el proyecto a GitHub

Si todavia no lo tienes en GitHub:

1. Crea un repositorio nuevo
2. Sube la carpeta `C:\finserpay-app`
3. Confirma que en GitHub se vea el codigo del proyecto

## Paso 2. Crear el proyecto en Railway

1. Entra a Railway
2. Pulsa `New Project`
3. Elige `Deploy from GitHub repo`
4. Selecciona tu repositorio

## Paso 3. Crear la base de datos

1. Dentro del proyecto en Railway, pulsa `New`
2. Elige `Database`
3. Elige `PostgreSQL`
4. Railway generara una base nueva

## Paso 4. Conectar la app con la base de datos

1. En el servicio de PostgreSQL, copia la variable `DATABASE_URL`
2. En el servicio de la app, abre `Variables`
3. Agrega:
   - `DATABASE_URL`
   - `SESSION_SECRET`
   - `EQUALITY_HBM_ACCESS_TOKEN`
   - `EQUALITY_HBM_BASE_URL`
   - `WOMPI_PUBLIC_KEY`
   - `WOMPI_PRIVATE_KEY` para Nequi directo y conciliación por referencia
   - `WOMPI_INTEGRITY_SECRET`
   - `WOMPI_EVENTS_SECRET`
   - `WOMPI_CONECTAMOS_WEBHOOK_URL` para los eventos de la tienda
   - `NEXT_PUBLIC_APP_URL`
   - `VERIFF_BASE_URL`
   - `VERIFF_API_KEY`
   - `VERIFF_SHARED_SECRET`
   - `VERIFF_CALLBACK_URL`
   - `VERIFF_ENVIRONMENT`
   - `VERIFF_IDENTITY_MODE`

Para Wompi, `NEXT_PUBLIC_APP_URL` debe ser el dominio publico de Railway o tu dominio propio, por ejemplo `https://finserpay-web.up.railway.app`.

Para Veriff, usa:

```bash
VERIFF_BASE_URL=https://stationapi.veriff.com
VERIFF_CALLBACK_URL=https://finserpay.com/validacion-identidad/completada
VERIFF_ENVIRONMENT=test
VERIFF_IDENTITY_MODE=soft
```

El callback anterior es una pantalla publica y neutral para el celular del
cliente. La decision continua llegando al panel autenticado mediante el webhook
y la consulta periodica; nunca apuntes este callback a `/dashboard` ni hagas
publicas las rutas administrativas.

En produccion, configura el webhook de decision de Veriff hacia:

```bash
https://finserpay.com/api/veriff/webhook
```

Mientras la integracion de Veriff este marcada como `PRUEBA`, deja `VERIFF_ENVIRONMENT=test`: esas aprobaciones solo prueban el flujo y FINSER PAY no las tomara como identidad real. Cuando Veriff active la integracion productiva con validaciones reales, cambia `VERIFF_ENVIRONMENT=live` y, despues de probar el flujo completo, cambia `VERIFF_IDENTITY_MODE` a `required` para impedir que se finalicen creditos sin identidad aprobada por Veriff.

En Wompi, la URL única de eventos es `https://TU-DOMINIO/api/wompi/webhook-router`.

El enrutador valida la firma y comprueba la referencia con Wompi cuando la firma no la incluye. Si llega `X-Event-Checksum`, debe coincidir con la firma del cuerpo. Se rechaza un ambiente declarado distinto al del secreto de eventos. Solo la consulta de lectura por identificador puede repetirse una vez ante un fallo de transporte, con un plazo compartido de cuatro segundos. Si no se puede verificar la operación, se devuelve HTTP 503 para que Wompi [reintente el aviso](https://docs.wompi.co/docs/colombia/eventos/).

Un aviso pendiente de FINSER PAY cuya consulta devuelve una aprobación permite procesar los datos actuales del proveedor cuando coinciden identificador, referencia, importe y moneda. Se conserva el procesamiento por referencia y el control de abonos repetidos. La tienda recibe únicamente el cuerpo firmado original de sus avisos verificados.

- Las referencias `FP-` se procesan localmente en FINSER PAY.
- Solo las referencias `wp_` seguidas de un UUID en minúsculas se envían a CONECTAMOS. La variable `WOMPI_CONECTAMOS_WEBHOOK_URL` debe contener la URL HTTPS de la tienda con la ruta exacta `/api/payments/wompi/events`, sin credenciales, parámetros ni fragmentos. Si falta o es inválida, el enrutador responde 503 para que se reintente la entrega. No sigue redirecciones.
- Para las demás referencias verificadas, el enrutador confirma la recepción con HTTP 200 y `target=unrouted`. No registra abonos ni reenvía el evento. Para la revisión manual se puede buscar `[wompi] Referencia sin destino` en los registros del servicio. El campo `transactionHash` contiene el SHA-256 hexadecimal del identificador de la transacción de Wompi en UTF-8. Los reintentos de una misma transacción conservan la misma huella.

La llave privada de Wompi se usa únicamente en el servidor. `WOMPI_INTEGRITY_SECRET` protege el checkout y `WOMPI_EVENTS_SECRET` permite validar los eventos. Son secretos distintos y deben mantenerse fuera del repositorio.

### Verificación de pagos directos por Nequi

Usar las llaves del mismo [ambiente de Wompi](https://docs.wompi.co/docs/colombia/ambientes-y-llaves/). Si se configura `WOMPI_API_BASE_URL`, validar que corresponda al mismo entorno. Asignar una URL de eventos independiente a Sandbox, con datos ficticios y destinos de prueba. Nunca enviar eventos de ensayo a producción.

La consulta de [tokens de aceptación](https://docs.wompi.co/docs/colombia/tokens-de-aceptacion/) usa `GET /merchants/info` y el encabezado `x-merchant-public-key`. El plazo es de ocho segundos. Se exigen los dos tokens antes de iniciar el pago. La solicitud de cobro usa la llave privada en el servidor, tiene un plazo de quince segundos y no sigue redirecciones ni se repite automáticamente.

Antes de solicitar el cobro se reserva la referencia en el crédito con estado `CREATING_NEQUI`. Si se pierde la respuesta, Wompi devuelve HTTP 408, 409 o 5xx, o la respuesta es incoherente, se mantiene la reserva para verificarla. Se intenta guardar `PENDING` y `awaitingVerification`. Si falla la base, la reserva original sigue permitiendo la consulta. Cuando ya se recibió una respuesta válida, se puede repetir una sola vez la escritura local condicionada al estado original. Nunca se reenvía el cobro por un error de persistencia. Una aprobación concurrente conserva su prioridad.

Para el mismo crédito, valor y selección de cuotas o liquidación, el segundo clic recupera la referencia activa de Nequi. Se impide abrir un nuevo checkout para esa operación mientras está en curso o en revisión. Los avisos, la consulta del cliente y la conciliación pueden completar el registro. Si el pago sigue pendiente, verificar la referencia en Wompi, el abono y el ingreso en caja antes de considerar otro cobro. Una demora por sí sola no acredita un rechazo.

### Supervisión de la conciliación

El proceso periódico solicita hasta 50 pendientes cada cinco minutos. Alterna pendientes, intentos fallidos recientes y auditorías de operaciones procesadas. Se da prioridad a los registros con revisión más antigua, usando el identificador para desempatar. Las búsquedas vacías o fallidas también rotan. Una reserva de procesamiento activa conserva su plazo. Los pagos inciertos de Nequi sin identificador del proveedor siguen recuperables después de 14 días.

Las lecturas externas tienen un máximo de cinco segundos por solicitud y las de fecha efectiva, cuatro. El ciclo reserva 80 segundos para consultas y diez adicionales para reparaciones. El límite es cooperativo y permite terminar una operación en curso. Las órdenes de desbloqueo quedan en la cola persistente de Trustonic.

El cron registra conteos agregados. Revisar `errors`, `manualReview`, `deferred` y `budgetExhausted` si aparecen de forma sostenida. El informe de ejecución autenticado incluye `manualReviewIntentIds` para las intenciones antiguas que se revisaron y siguen sin resolución. El acceso POST a `/api/wompi/reconcile-pending` ejecuta la conciliación y puede aplicar pagos. No usarlo como una consulta de solo lectura. En una auditoría de producción usar únicamente registros y vistas de lectura autorizados. No copiar diagnósticos internos al portal del cliente.

## Paso 5. Comandos de build y arranque

Railway normalmente detecta Node solo, pero si te pide comandos usa estos:

### Build Command

```bash
npm install && npm run prisma:generate && npm run build
```

### Start Command

```bash
npm run start:standalone
```

## Paso 6. Crear tablas en produccion

Antes de usar la app por primera vez, y despues de cambios que agreguen tablas como pagos Wompi, en Railway abre una terminal del servicio de la app y ejecuta:

```bash
npm run db:push
```

Luego, si hace falta, ejecuta tambien:

```bash
npm run prisma:generate
```

## Paso 7. Crear o revisar el usuario admin

Cuando la base ya este conectada:

- verifica que exista tu usuario admin
- confirma que puedes iniciar sesion
- prueba login, fabrica de creditos, dashboard e Equality Zero Touch

## Paso 8. Poner dominio

Puedes usar el dominio gratis de Railway o conectar uno propio:

1. Entra al servicio de la app
2. Abre `Settings` o `Networking`
3. Agrega un dominio personalizado
4. Railway te dira que registros DNS crear
5. En tu proveedor de dominio, pega esos DNS

## Paso 9. Despues de publicar

Cada vez que hagas cambios:

1. pruebas localmente
2. subes cambios a GitHub
3. Railway redeploya solo
4. si cambias la base, ejecutas:

```bash
npm run db:push
```

## Procesos automaticos nocturnos

El servicio principal de Railway ejecuta automaticamente los procesos nocturnos cuando levanta el servidor:

- Efecty: 11:15 p. m., 11:25 p. m., 11:35 p. m. y 11:45 p. m. hora Colombia.
- Mora y bloqueos: 11:30 p. m. hora Colombia.

No necesitas crear servicios Cron adicionales en Railway. Solo confirma que el servicio web tenga configuradas las variables normales de produccion, incluyendo:

- `EFECTY_SFTP_HOST`
- `EFECTY_SFTP_PORT`
- `EFECTY_SFTP_REMOTE_DIR`
- `EFECTY_SFTP_USERNAME`
- `EFECTY_SFTP_PASSWORD` o `EFECTY_SFTP_PRIVATE_KEY`
- `EFECTY_VALID_COMPANIES`
- `EQUALITY_HBM_ACCESS_TOKEN`
- `EQUALITY_HBM_BASE_URL`

Si algun dia necesitas apagar temporalmente la programacion interna, agrega:

```bash
FINSERPAY_INTERNAL_CRON=false
```

Los workflows de GitHub quedan solo como respaldo manual.

## Recomendacion importante

Antes de abrir la app a todas las sedes:

- prueba con 1 o 2 sedes reales
- confirma login, generacion de creditos, inscripcion y validacion de entregabilidad
- haz respaldo de la base de datos
- define `SESSION_SECRET` antes de publicar
- si el token de Equality Zero Touch ha sido compartido o mostrado, regeneralo

## Enlaces oficiales

- Next.js self-hosting: https://nextjs.org/docs/app/guides/self-hosting
- Railway docs: https://docs.railway.com
- Prisma deploy: https://www.prisma.io/docs/orm/prisma-client/deployment/deploy-database-changes-with-prisma-migrate
