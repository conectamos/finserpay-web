# Integracion DataCredito MiDecisor

## Alcance

Esta integracion cubre exclusivamente la consulta de persona natural para la
precalificacion de una venta Android o iPhone. MiDecisor entrega informacion de
riesgo y un puntaje; FINSER PAY aplica una politica interna versionada para
producir la decision y la oferta.

No forman parte de este alcance:

- reporte de obligaciones a centrales de riesgo;
- validacion biometrica o documental (continua a cargo del flujo Veriff);
- uso directo del `montoSugerido` de Experian para calcular la oferta;
- cambios a Wompi, Efecty, Zero Touch, FirmaSeguro o la aplicacion Android.

## Flujo operativo

### Continuación de una solicitud aprobada

Una solicitud abierta y vigente conserva la evaluación aprobada y la oferta
financiera completa que tiene vinculadas en el servidor. Retomarla no aplica la
política actual del aliado, no clona la evaluación ni consulta otra vez al
proveedor. La ventana de reutilización de la consulta para solicitudes nuevas
sigue siendo independiente: su vencimiento original no se modifica.

La aprobación de esa misma solicitud puede usarse hasta el vencimiento del
borrador. La respuesta distingue `expiresAt` (vigencia de la aprobación del
borrador) de `assessmentExpiresAt` (vencimiento original de la consulta). Se
mantienen identidad consultada, documento, plataforma, propietario, aliado,
retención de evidencia y uso único. Un apellido de presentación ausente no se
rellena con el apellido usado en la consulta: se verifica la identidad original
contra su expediente cifrado y sus hashes.

Veriff, firma y cierre comprueban el mismo vínculo en el servidor. La reserva
requiere el borrador abierto; el consumo de una consulta vencida requiere que la
misma transacción haya finalizado ese borrador para ese crédito exacto. Los
borradores cerrados, vencidos, ajenos o con datos inconsistentes no obtienen esta
continuidad. Las solicitudes nuevas usan la política vigente del aliado.

1. El asesor elige Android o iPhone.
2. Registra cedula y primer apellido.
3. Confirma que el titular autorizo la consulta antes de ejecutarla.
4. El servidor consulta MiDecisor, valida el puntaje y construye el resumen
   normalizado del sector TELCOS y de los totales generales informados por el
   proveedor.
5. Si TELCOS está informado y su mora vigente agregada en COP supera el umbral
   configurado para la plataforma consultada, se aplica
   `TELCO_DELINQUENCY_THRESHOLD` y el flujo termina con `NO APROBADO` antes
   de evaluar el puntaje. La prioridad es igual para Android e iPhone, pero cada
   plataforma conserva su propio umbral.
6. Si TELCOS no produce rechazo, se compara la mora vigente total con el umbral
   independiente de la plataforma. Solo cuando la mora total válida es superior
   se aplica `TOTAL_DELINQUENCY_THRESHOLD` y el flujo termina con
   `NO APROBADO`.
7. Si ninguna regla prioritaria rechaza, el servidor resuelve la banda de
   puntaje vigente.
8. Si la banda rechaza, el flujo termina con `NO APROBADO`.
9. Si la banda aprueba, se fijan la cuota inicial, la fianza y el credito
   maximo de esa banda; luego se abre la validacion de identidad existente.
10. Al crear el credito, el servidor vuelve a validar y consume la evaluacion;
   el navegador nunca decide ni puede modificar la banda aplicada.

Una falla tecnica, una respuesta parcial o un puntaje ausente, malformado o
fuera de rango se presenta como `No se pudo evaluar`; nunca se convierte en
aprobacion ni rechazo. Solo una respuesta `ACCEPTED` con codigo `TX=17`, o con
`TX=01..08` y `conInformacion=false` explicito, activa la regla comercial
`Sin informacion`. Si el sector TELCOS está marcado como disponible pero su
`saldoMora` es nulo, negativo, fraccionario, excede el rango seguro o no puede
normalizarse a COP, también se devuelve un error técnico; no se interpreta como
mora cero ni como rechazo. La misma protección aplica a la mora total cuando su
regla está publicada. Los códigos internos son `TELCO_RISK_METRIC_UNAVAILABLE`
y `TOTAL_DELINQUENCY_RISK_METRIC_UNAVAILABLE`, respectivamente.

## Contrato MiDecisor usado

Solicitud de persona natural:

```json
{
  "tipoIdentificacion": "1",
  "numeroIdentificacion": "<cedula de 3 a 13 digitos>",
  "apellidoRazonSocial": "<primer apellido>"
}
```

La ruta de consulta queda configurable porque los documentos recibidos no son
consistentes entre `/co/cs/midecisor/v1/client` y
`/co/cs/midecisor/v1/pn`. El valor predeterminado es la ruta unificada
`/co/cs/midecisor/v1/client` y debe confirmarse en certificacion.

La autenticacion obtiene un JWT con `POST /spla/oauth2/v1/token`, enviando
`client_id` y `client_secret` en headers, y `username` y `password` en JSON.
El token solo se conserva en memoria, respetando `expires_in`; no se persiste ni
se registra.

## Unidad monetaria de indicadores MiDecisor PN

FINSER PAY versiona la interpretación confirmada como
`MIDECISOR_PN_MILES_COP_V1`. DataCrédito Experian indica oficialmente que los
cupos, saldos y moras por sector de MiDecisor se expresan en miles:

https://www.datacredito.com.co/empresas/midecisor-empresas

Por tanto, los campos monetarios de `indicadoresValores`, sus `sectores`,
`evolucionSaldoCuotaPN` y `evolucionRoPN` se convierten a pesos colombianos
multiplicando el valor informado por 1.000. Por ejemplo, `saldoMora: 359`
equivale a `$359.000 COP`.

La conversión solo se aplica a valores monetarios: valor inicial, saldo, cuota,
mora y cupo. Los conteos y porcentajes conservan la unidad informada. El payload
original permanece intacto dentro del expediente cifrado; la normalización se
realiza al construir el resumen derivado, por lo que también corrige la lectura
de expedientes históricos sin reescribirlos ni generar una nueva consulta.

La primera regla prioritaria usa exclusivamente
`summary.telcos.delinquentBalance`: la mora vigente agregada de la fila sectorial
identificada como TELCOS. No suma mora de otros sectores ni infiere una mora
TELCOS cuando ese sector no está reportado. La segunda usa exclusivamente
`summary.totals.delinquentBalance`, el `saldoMora` global que MiDecisor informa
en `indicadoresValores`. Ese total tampoco se reconstruye sumando sectores.
Ambos valores se convierten con `MIDECISOR_PN_MILES_COP_V1`; el orden de
evaluación es TELCOS, mora total y, por último, banda de puntaje.

Por cautela, `montoSugerido` e `ingreso` no se convierten con esta regla hasta
confirmar de forma específica su unidad contractual con Experian.

## Separación de ambientes

Las respuestas de DEMO, sandbox, certificación o UAT usan datos de prueba y no
autorizan ventas reales, aunque MiDecisor devuelva un puntaje o una decisión
aprobada. En una ejecución con `NODE_ENV=production`, el servidor exige que
`DATACREDITO_ENVIRONMENT` sea `prod` o `production` antes de consultar al
proveedor. Este guard está activo por defecto y una discrepancia responde como
error técnico, no como rechazo.

`DATACREDITO_ALLOW_NON_PRODUCTION_PROVIDER=true` es un override excepcional
para pruebas controladas de certificación sobre un despliegue construido en modo
producción. Debe permanecer ausente o en `false` para ventas reales y nunca
convierte datos DEMO/UAT en información válida para originar créditos.

## Variables de entorno

Todas son variables exclusivas del servidor. Ninguna debe usar el prefijo
`NEXT_PUBLIC_` ni guardarse en Git, imagenes, logs o archivos del repositorio.

| Variable | Uso |
| --- | --- |
| `DATACREDITO_QUERY_ENABLED` | Activa el requisito de precalificacion. Por defecto debe ser `false`. |
| `DATACREDITO_ENVIRONMENT` | Ambiente real del proveedor. Solo `prod` o `production` habilitan ventas en una ejecución productiva. |
| `DATACREDITO_ALLOW_NON_PRODUCTION_PROVIDER` | Override excepcional para certificación controlada sobre un build productivo. Debe quedar ausente o `false` en ventas reales. |
| `DATACREDITO_AUTH_BASE_URL` | Host HTTPS confirmado para autenticacion. |
| `DATACREDITO_API_BASE_URL` | Host HTTPS confirmado para MiDecisor. |
| `DATACREDITO_CLIENT_ID` | Identificador confidencial del cliente. |
| `DATACREDITO_CLIENT_SECRET` | Secreto confidencial del cliente. |
| `DATACREDITO_USERNAME` | Usuario confidencial de Experian. |
| `DATACREDITO_PASSWORD` | Contrasena confidencial de Experian. |
| `DATACREDITO_TOKEN_PATH` | Ruta del token; predeterminado `/spla/oauth2/v1/token`. |
| `DATACREDITO_QUERY_PATH` | Ruta de consulta; predeterminado `/co/cs/midecisor/v1/client`. |
| `DATACREDITO_TIMEOUT_MS` | Tiempo maximo por solicitud saliente. |
| `DATACREDITO_RESPONSE_MAX_BYTES` | Tamano maximo aceptado de una respuesta. |
| `DATACREDITO_AUDIT_HMAC_SECRET` | Llave aleatoria separada para seudonimizar datos de auditoria. |
| `DATACREDITO_RECORD_ENCRYPTION_KEYS_JSON` | Keyring JSON servidor, con uno o más identificadores y claves AES de 32 bytes codificadas en base64. |
| `DATACREDITO_RECORD_ENCRYPTION_ACTIVE_KEY_ID` | Identificador de la clave del keyring usada para cifrar expedientes nuevos. |
| `DATACREDITO_ASSESSMENT_TTL_MINUTES` | Variable histórica ignorada por el runtime nuevo. La vigencia contractual es fija: 21.600 minutos (15 días), sin ventana deslizante. |
| `DATACREDITO_RETENTION_DAYS` | Retención de la evaluación, su expediente cifrado y las auditorías asociadas. Mínimo 15 días; recomendado 90 días. |
| `DATACREDITO_RETENTION_TOKEN` | Token aleatorio de al menos 32 bytes para el cron de eliminacion por retencion. Puede usarse `CRON_SECRET` como respaldo. |
| `DATACREDITO_RATE_LIMIT_MAX` | Maximo de intentos en 15 minutos por usuario o cedula seudonimizada dentro de la sede. Es un control tecnico antiabuso y no reemplaza el cupo comercial diario del aliado. |

`DATACREDITO_AUDIT_HMAC_SECRET` no debe reutilizar la clave de sesion ni otra
credencial. Debe tener al menos 32 bytes aleatorios y rotarse mediante un plan
que contemple los hashes historicos.

### Keyring del expediente

El keyring debe configurarse en el gestor de secretos del ambiente antes de
activar `DATACREDITO_QUERY_ENABLED`. Su formato es un objeto JSON; cada valor es
una clave aleatoria de exactamente 32 bytes codificada en base64:

```json
{
  "dc-2026-08": "<base64 de 32 bytes>",
  "dc-anterior": "<base64 de 32 bytes>"
}
```

`DATACREDITO_RECORD_ENCRYPTION_ACTIVE_KEY_ID` debe coincidir con una clave del
objeto, por ejemplo `dc-2026-08`. La clave activa cifra registros nuevos; las
claves anteriores deben conservarse en el keyring mientras existan expedientes
cifrados con ellas. Retirar una clave antes de que termine la retención hace
irrecuperables esos expedientes. No se deben imprimir, copiar al repositorio ni
reutilizar estas claves como HMAC, sesión o credenciales de Experian.

## Perfiles de política por aliado

El administrador central puede crear varios perfiles nombrados y asignar
exactamente uno a cada aliado. Cada guardado crea una revisión inmutable dentro
del perfil; reasignar un aliado solo afecta consultas futuras. La evaluación
guarda tanto la versión como el identificador de revisión que emitió la oferta,
por lo que un crédito ya evaluado no cambia si después se publica o asigna otra
política.

El perfil fijo `Política general` recibe, de forma idempotente, todas las
versiones de la tabla global legado y queda asignado a aliados existentes o
nuevos durante la migración. La tabla legado y un trigger de sincronización se
conservan durante el despliegue blue-green. Este perfil técnico no inventa una
oferta: sin una revisión activa y válida, la aplicación responde `503` antes de
contactar a Experian.

Cada revisión contiene bandas separadas para `ANDROID` e `IPHONE`:

Al quitar una banda numérica, el administrador elige una banda vecina de la
misma plataforma que cubrirá sus puntajes. La vista previa muestra el rango
resultante y la decisión, inicial, cupo y plazo que recibirán esos puntajes.
La confirmación prepara el borrador y la publicación crea la nueva revisión.
Cada plataforma conserva cobertura completa de 0 a 1000 y su regla obligatoria
`Sin información`. Una fila nueva sin rango válido puede descartarse del borrador.

```json
{
  "id": "identificador-estable",
  "platform": "ANDROID",
  "scoreMin": 0,
  "scoreMax": 1000,
  "decision": "APROBADO",
  "initialPaymentPercentage": 20,
  "suretyPercentage": 60,
  "maxFinancedAmount": 1800000
}
```

Además, cada revisión nueva contiene dos reglas prioritarias anteriores a las
bandas, cada una con un umbral independiente para cada plataforma. Los montos
del siguiente ejemplo son ilustrativos: el sistema no asigna topes comerciales
predeterminados para la mora total y el administrador debe definirlos antes de
publicar la revisión:

```json
{
  "priorityRules": {
    "telcoDelinquency": {
      "enabled": true,
      "rejectAboveCopByPlatform": {
        "ANDROID": 2000000,
        "IPHONE": 1000000
      }
    },
    "totalDelinquency": {
      "enabled": true,
      "rejectAboveCopByPlatform": {
        "ANDROID": 5000000,
        "IPHONE": 7000000
      }
    }
  }
}
```

Cada umbral es un entero en COP y la comparación siempre es estricta (`>`). Un
valor exactamente igual al umbral continúa a la siguiente regla; solo un valor
superior rechaza. El orden es `TELCO_DELINQUENCY_THRESHOLD`, luego
`TOTAL_DELINQUENCY_THRESHOLD` y después la banda. Por eso, si ambos topes se
superan, la causa auditada es TELCOS; si solo se supera el total, la causa es
mora total aunque el puntaje aprobara. La auditoría conserva la regla que tomó
la decisión y los umbrales configurados en la revisión exacta evaluada.

Una revisión histórica con el campo escalar TELCOS `rejectAboveCop` se
normaliza únicamente en memoria usando ese mismo valor para Android e iPhone;
el JSON histórico no se reescribe. Una revisión sin
`priorityRules.telcoDelinquency` continúa con sus bandas. Una revisión que sí
tiene TELCOS pero no `priorityRules.totalDelinquency` conserva exactamente esa
conducta: la mora total no se activa ni recibe umbrales por defecto. La consola
la marca como pendiente y exige completar ambos topes y publicar una nueva
revisión; esa publicación solo afecta consultas futuras.

La administracion exige cobertura completa de 0 a 1000 para cada plataforma al
publicar una revisión nueva. Las revisiones almacenadas que terminan en 950 se
pueden seguir leyendo y aplicando dentro de sus bandas, sin extender la banda
superior automáticamente. Los puntajes de 951 a 1000 requieren una banda
explícitamente autorizada dentro de una revisión nueva. La validación exige
rangos sin huecos ni solapes y exactamente una regla `Sin informacion` adicional por
plataforma. Esa regla se serializa internamente como el rango `-1..-1`; `-1` no
es un puntaje de Experian, nunca se acepta desde el campo `score` del proveedor
y no se muestra al asesor. Guardar genera una revisión nueva. Los umbrales, la
decisión, la inicial, la fianza y el crédito máximo siguen siendo una definición
comercial explícita de FINSER PAY; el perfil general solo conserva y asigna esa
configuración.

La cobertura interna ampliada admite el puntaje entero original hasta 1000.
La documentación pública de MiDecisor continúa indicando 0–950, por lo que la
ampliación se maneja como una decisión de política de FINSER PAY. Un valor fuera
del rango interno sigue sin convertirse en una oferta.

Para configurar la revisión solicitada, la banda independiente 951–1000 tiene
decisión aprobada, inicial 0 %, cupo $2.500.000 y 16 cuotas para Android, e
inicial 20 %, cupo $4.000.000, 48 cuotas y tope por cuota de $160.000 para iPhone.
Las tres políticas activas deben publicar la revisión con fianza de 75 % en
todas las bandas, y parámetros financieros de cuota fija ARES_FRANCES_V2,
interés E.A. 29,24 %, fianza total 75 %, seguro por cuota 0,03 % y frecuencia
quincenal. Las reglas de mora, el resto de los rangos, las iniciales, cupos y
plazos vigentes se conservan. Cada revisión se registra por el flujo normal
del administrador con concurrencia optimista; los expedientes y ofertas previos
conservan su revisión original.

La ampliación de rango se publica primero con compatibilidad de lectura para
revisiones antiguas. Las nuevas revisiones de políticas se registran una vez
comprobado el despliegue compatible. No se revierte a un binario con techo 950
después de publicar revisiones con cobertura 1000: una reversión comercial
requiere otra revisión explícita compatible con el rango. Las vinculaciones de
MOVIL AI que exigen la última revisión activa requieren una revisión operativa
de sus casos vigentes antes del cambio en la política asignada.

### API administrativa

`GET /api/creditos/datacredito/politicas` devuelve el catálogo completo de
perfiles, su última revisión, `revisionCreatedAt`, aliados y estado público del
proveedor. Para cada aliado incluye `dailyQueryLimit`, `dailyQueriesUsed`,
`dailyQueriesRemaining` y `dailyQuotaResetsAt`. `POST` crea un perfil con su
revisión 1 y devuelve `createdPolicyId`. `PATCH` admite:

- `SAVE_REVISION` con `policyId`, `expectedVersion`, `bands`,
  `financialSettings` y `priorityRules`;
- `ASSIGN_ALLY` con `allyId`, `policyId` y `expectedPolicyId`;
- `SET_ALLY_DAILY_QUOTA` con `allyId`, `dailyQueryLimit`,
  `expectedDailyQueryLimit` y, opcionalmente, `reason` de hasta 240 caracteres.

Las mutaciones usan concurrencia optimista. Un cambio de cupo debe enviar en
`expectedDailyQueryLimit` el valor observado, incluido `null`; si otra sesión lo
cambió primero, la API responde `409 ALLY_DAILY_QUERY_LIMIT_CONFLICT` e informa
`currentDailyQueryLimit`. Un valor fuera de contrato responde
`400 ALLY_DAILY_QUERY_LIMIT_INVALID`; un cuerpo mal formado responde
`400 INVALID_DAILY_QUOTA`. Los demás conflictos continúan devolviendo
`POLICY_VERSION_CONFLICT` o `POLICY_ASSIGNMENT_CONFLICT`, y crear nombres
duplicados devuelve `POLICY_NAME_CONFLICT`. El catálogo y todas sus mutaciones
son exclusivos del administrador central.

Al duplicar una política, el editor conserva una instantánea del origen y su
versión, y prepara bandas, reglas y parámetros financieros independientes. La
creación envía ese borrador como un perfil nuevo; el editor del origen permanece
oculto durante la preparación. Cambiar de perfil, pestaña, cancelar o recargar
requiere confirmar que se descarta la copia pendiente. Los errores de validación
o nombre repetido conservan sus campos para corregirlos y volver a guardar.

Si una mutación se confirmó pero falló la lectura posterior del catálogo, la API
responde con el estado de éxito de esa operación y las marcas
`operationCommitted: true`, `catalogReloadRequired: true` y
`POLICY_CATALOG_REFRESH_FAILED`, además de su identificador. La consola muestra
que el cambio quedó guardado, bloquea nuevos envíos y recupera el listado mediante
`GET`. Conserva los cambios todavía pendientes del lote de aliados; nunca repite
una asignación o un cupo ya confirmado para reconstruir la pantalla.

`maxFinancedAmount` es un entero en pesos colombianos y representa el saldo
máximo que DataCrédito permite financiar. No es una base sobre la cual se
calcula el porcentaje de inicial. Primero se calcula la inicial exigida por la
plataforma y el tope del equipo; después DataCrédito solo agrega la diferencia
necesaria si el saldo resultante todavía supera el cupo aprobado:

`inicial mínima = max(inicial de plataforma, valor equipo - cupo DataCrédito)`.

`ajuste adicional por cupo = max(0, inicial mínima - inicial de plataforma)`.

Por ejemplo, para un equipo de `$2.915.000`, inicial de plataforma del `30%`
y cupo aprobado de `$2.500.000`, la inicial mínima es `$874.500` y el saldo
financiado es `$2.040.500`. Como ese saldo cabe dentro del cupo, el ajuste
adicional de DataCrédito es `$0`.

Si el cupo aprobado es `$1.200.000` pero el tope financiable del equipo es
`$800.000`, prevalece el tope del equipo. Con inicial del `20%`, los valores de
equipo de `$700.000`, `$900.000`, `$1.200.000` y `$1.300.000` exigen iniciales
de `$140.000`, `$260.000`, `$560.000` y `$660.000`, respectivamente. El saldo
financiado nunca supera `$640.000`, equivalente al `80%` de `$800.000`.

La misma salvaguarda aplica a iPhone. Con precio base de modelo de `$2.200.000`,
venta de `$3.000.000`, cupo y tope iPhone de `$3.500.000` e inicial del `20%`,
la inicial mínima es `$440.000 + $800.000 = $1.240.000`. El cupo superior no
permite financiar el sobrecosto sobre el precio base del equipo.

### Simulador con parámetros generales

El simulador Android e iPhone usa los parámetros generales de crédito, con las
opciones de inicial del 20 % y 30 %. Crear, editar o reasignar políticas de riesgo
a un aliado no cambia la cotización base ni sus porcentajes. La configuración se
consulta, con una sesión autenticada, mediante
`GET /api/creditos/datacredito/politica?purpose=simulation&platform=ANDROID|IPHONE`.

Esta lectura se resuelve antes de revisar la integración DataCrédito. No requiere
proveedor habilitado, auditoría, política asignada, puntajes ni bandas aprobadas.
La respuesta es `simulation: { kind: "GENERAL_CREDIT_SETTINGS", simulationOnly:
true, platform, settings, globalSettings }`: `settings` adapta los parámetros a
la plataforma y `globalSettings` conserva la configuración general de origen.
No entrega una oferta aprobada, una decisión, condiciones de bandas ni una
revisión de política.

El cálculo usa la tasa, fianza, seguro, frecuencia, versión y redondeo generales.
Cada plataforma conserva sus plazos configurados; iPhone también conserva sus
topes generales de financiado y cuota. El precio base del modelo sigue limitando
la financiación y el excedente permanece en la inicial para Android e iPhone.
El asesor puede aumentar la inicial y elegir un plazo disponible dentro de las
reglas generales. Los parámetros se vuelven a leer al abrir o recargar el simulador.

La simulación no consulta a Experian, no consume cupo diario, no aplica excepciones
por cédula y no crea evaluaciones, créditos ni contratos. Durante una venta real,
la precalificación continúa utilizando la política asignada al aliado y sus reglas
prioritarias. La banda evaluada por el servidor conserva las condiciones autorizadas
para originar ese crédito.

## Reutilización de consultas durante 15 días

Una respuesta terminal `APROBADO` o `RECHAZADO` se reutiliza durante 15 días
para la misma cédula y ambiente de proveedor en todo FINSER PAY, aunque cambien
aliado, asesor, sede o plataforma. El primer apellido debe coincidir con el del
inquiry raíz; una diferencia se bloquea sin crear otra consulta ni asociar el
puntaje a una identidad distinta. El consentimiento siempre se vuelve a exigir.
Si identidad y scope coinciden exactamente se devuelve el mismo assessment; si
cambia el contexto autorizado, se crea una fila operativa actual enlazada al
inquiry raíz, sin duplicar el expediente cifrado ni llamar otra vez a Experian.

Si cambia Android/iPhone o el aliado, el servidor toma del inquiry raíz el
puntaje y los resúmenes TELCOS y total ya cifrados, y recalcula la decisión/oferta con la
plataforma solicitada y la revisión vigente asignada al aliado actual. No genera
una consulta nueva y conserva el vencimiento original, de modo que reutilizar no
extiende la ventana. Una revisión histórica sin una de las reglas conserva su
conducta publicada y no la activa durante la reutilización. Solo un cambio de
ambiente de proveedor separa la reutilización.

La reserva y el lock documental usan únicamente el HMAC de la cédula y el
ambiente del proveedor. Así, dos aliados que consulten simultáneamente la misma
cédula no pueden iniciar dos consumos facturables. Un resultado consumido no
puede reutilizarse ni reclamarse de nuevo: claim y consumo se coordinan para todo
FINSER PAY. Solo el assessment reclamado recibe `creditId`; las demás raíces o
clones quedan bloqueados globalmente sin exponer el crédito de otro aliado.

Si el proveedor pudo haber recibido la solicitud pero el resultado no pudo
persistirse de forma concluyente, el registro queda pendiente de revisión hasta
el vencimiento original. Tampoco se consulta de nuevo cuando MiDecisor ya
respondió sin información evaluable o faltó un dato necesario para aplicar la
política. Esta decisión prioriza evitar un segundo cobro; soporte debe conciliar
el caso usando la correlación y el expediente disponible.

El preflight instala esta barrera de forma compatible con despliegues
blue-green: conserva sin redefinir los índices legacy y agrega índices globales
con nombres nuevos. Dentro de la misma transacción bloquea la tabla, convierte
reservas `PENDING` de más de seis minutos en resultados ambiguos protegidos e
instala triggers permanentes antes de crear la llave única global. Los triggers
también serializan claim/consumo entre runtimes nuevos y antiguos, y convierten
el consumo masivo legado en una actualización exclusiva del assessment
reclamado. Si ya existen dos claims vigentes para la misma cédula y ambiente, la
migración falla cerrada y debe reintentarse cuando hayan vencido.

## Cupo diario de consultas por aliado

El administrador central puede configurar `dataCreditoDailyQueryLimit` para
cada aliado. Su semántica es explícita:

- `null`: no limita las consultas nuevas. El sistema sigue midiendo el uso para
  que la consola muestre la actividad del día y permita activar un límite sin
  perder contexto.
- `0`: bloquea toda reserva nueva; no llama a DataCrédito.
- `1..10000`: máximo de consultas nuevas que puede reservar el aliado durante
  un día calendario de Colombia.

El contador agrupa todas las sedes, usuarios y asesores del mismo aliado. La
fecha operativa se calcula con `America/Bogota` después de bloquear el registro
del aliado y cambia a las 00:00 de Bogotá. La respuesta administrativa y el
error de agotamiento informan `resetsAt`, el instante exacto del próximo
reinicio. Cambiar el límite no borra el uso ya acumulado: si se reduce por debajo
de lo consumido, las restantes quedan en cero hasta el siguiente día; si se
aumenta, las restantes se recalculan de inmediato.

### Cuándo consume y cuándo no consume

La reserva se realiza de forma atómica en PostgreSQL, dentro de la misma
transacción que crea el assessment `PENDING`. Las solicitudes concurrentes no
pueden superar el límite y una transacción fallida no incrementa el contador.
Solo consume una consulta nueva que llegó al punto de preparar un despacho al
proveedor. No consume:

- reutilizar un inquiry vigente durante los 15 días, incluso si lo reutiliza
  otro aliado o cambia la plataforma;
- usar el simulador;
- encontrar una evaluación en curso, agotar el límite técnico antiabuso o
  detectar el cupo diario agotado antes de crear el `PENDING`;
- una validación que termina antes de reservar una consulta nueva.

Si ocurre un fallo local ordinario después de crear el `PENDING` pero antes de
iniciar la llamada HTTP a DataCrédito, una segunda transacción marca ese
assessment como `NO_EVALUADO` y resta exactamente una unidad de
`DataCreditoDailyQuotaUsage` para el aliado y la fecha Colombia originalmente
reservados. Una vez iniciado el despacho, la reserva permanece consumida aunque
el resultado sea aprobado, rechazado, sin información o termine en un error
ambiguo del proveedor. Este criterio conservador evita exceder el presupuesto
cuando DataCrédito pudo haber recibido la solicitud.

### API y experiencia operativa

Cuando no hay cupo, `POST /api/creditos/datacredito/evaluaciones` responde
`429` con `status: "NO_EVALUADO"`, código
`ALLY_DAILY_QUERY_LIMIT_REACHED` y el objeto
`dailyQuota: { limit, used, remaining, resetsAt }`. No se crea una decisión
crediticia y la interfaz muestra `Cupo diario de consultas agotado` como alerta
ámbar de negocio; nunca muestra `NO APROBADO` ni lo trata como error técnico.
Los datos ingresados permanecen en el flujo para continuar cuando el
administrador amplíe el cupo o llegue el reinicio de Bogotá.

En `/dashboard/parametros-credito`, la pestaña de asignación muestra por aliado
las columnas `Cupo diario` y `Uso hoy`, con consultas usadas, restantes y hora
de reinicio. El campo vacío guarda `null`, `0` bloquea y cualquier otro valor
debe ser un entero hasta `10000`. La política y el cupo comparten una sola acción
principal y una sola confirmación; los borradores inválidos impiden guardar. Un
conflicto obliga a recargar para no sobrescribir el cambio de otro
administrador.

### Persistencia, auditoría y preflight

- `Aliado.dataCreditoDailyQueryLimit` conserva el límite y tiene una restricción
  PostgreSQL que solo permite `null` o `0..10000`.
- `DataCreditoDailyQuotaUsage` conserva `allyId`, `businessDate` y `usedCount`;
  su llave primaria compuesta impide dos contadores para el mismo aliado y día.
- `DataCreditoDailyQuotaAudit` registra cada cambio efectivo con límite
  anterior, límite nuevo, actor, correlación, motivo opcional y fecha. El índice
  por aliado y fecha permite la revisión operativa.

Estas tablas no guardan cédula, apellido, puntaje ni respuesta crediticia. El
preflight idempotente `npm run db:setup-datacredito` instala la columna, las dos
tablas, restricciones, llaves foráneas e índices. En producción el runtime solo
verifica ese esquema; si falta una pieza o una restricción es inválida, falla
cerrado con `503` y no intenta crearla durante una consulta.

## Protección, expediente y auditoría

- La fila operativa de la evaluación no guarda cédula ni apellido en claro:
  conserva HMAC, últimos cuatro dígitos, decisión, oferta, versión de política y
  metadatos técnicos minimizados.
- La cédula completa, el primer apellido y la respuesta de MiDecisor sí se
  conservan como un expediente separado, cifrado en reposo con AES-256-GCM. El
  cifrado usa nonce aleatorio, etiqueta de autenticación y datos autenticados
  asociados al identificador de evaluación, correlación, versión y clave.
- El expediente solo se descifra bajo demanda para el administrador central de
  FINSER PAY. El módulo `/dashboard/datacredito` lista consultas con documento
  enmascarado y permite abrir el detalle completo según la retención vigente.
  Cuando aplica un rechazo prioritario, el listado y el detalle muestran la
  causa, la mora normalizada correspondiente y el umbral de la revisión.
- Cada apertura del expediente central genera una auditoría con actor,
  correlación, resultado del acceso e IP/agente de usuario seudonimizados.
- IP y agente de usuario se conservan como HMAC, no en claro.
- El analista central activo con rol `ANALISTA_APROBACION` tiene una lectura
  limitada en `/dashboard/aprobaciones`: puntaje y campos de la oferta de la
  evaluación consumida vinculada al crédito que revisa. El acceso no descifra el
  expediente cifrado ni entrega la respuesta del proveedor, mora o umbrales, y
  no ejecuta una nueva consulta. Respeta la retención vigente; el valor `-1` se
  presenta como **Sin información**. Véase [Aprobaciones documentales](CREDIT_APPROVAL.md).
- El asesor no recibe el puntaje, la respuesta completa, la mora TELCOS, la
  mora total ni los umbrales.
- Los errores públicos incluyen un identificador de correlación, no detalles de
  credenciales, claves de cifrado ni del proveedor.
- Cada evaluación operativa se vincula a usuario, asesor, aliado, sede,
  apellido y plataforma actuales. La reutilización nunca entrega directamente
  una fila de otro contexto: crea un clon auditable y reclamable para el scope
  actual, enlazado al inquiry raíz.
- Las llamadas tienen timeout y límite de bytes. Solo un `401` permite renovar
  el token y repetir una vez; no se reintentan consultas ambiguas.
- En producción la aplicación no crea ni altera tablas o índices. Solo verifica
  mediante catálogos PostgreSQL que el preflight fue aplicado y responde `503`
  si el esquema no está listo.

Las evaluaciones creadas antes de habilitar el expediente cifrado mantienen su
auditoría minimizada, pero su cédula completa y respuesta histórica no se pueden
recuperar. El módulo central las identifica como históricas sin expediente y no
ejecuta una nueva consulta pagada para reconstruirlas.

Si el navegador recibe un error despues de enviar el alta final, soporte debe
buscar primero el credito por folio o borrador antes de reintentar. El credito y
el consumo de la evaluacion se confirman en una sola transaccion, pero los
enlaces posteriores con FirmaSeguro y Veriff pertenecen al flujo existente y
pueden requerir conciliacion operativa; nunca debe ejecutarse otra consulta
pagada sin verificar si el credito ya fue creado.

## Activación segura

1. Desplegar el código con `DATACREDITO_QUERY_ENABLED=false`. Mantener la
   bandera apagada durante todo el preflight.
2. Ejecutar `npm run db:setup-datacredito` contra la base del ambiente. El SQL
   es idempotente y debe finalizar antes de activar la bandera; la preparación
   automática existe solo fuera de producción y no sustituye este preflight.
   Debe ejecutarlo la identidad de despliegue/migración; la aplicación en
   producción no necesita permisos `CREATE`, `ALTER` ni `CREATE INDEX`.
3. Crear el keyring en el gestor de secretos, cargar
   `DATACREDITO_RECORD_ENCRYPTION_KEYS_JSON` y seleccionar una clave mediante
   `DATACREDITO_RECORD_ENCRYPTION_ACTIVE_KEY_ID`. Verificar que la clave activa
   exista, decodifique a 32 bytes y que las claves anteriores necesarias sigan
   presentes. Sin un keyring válido la consulta debe permanecer deshabilitada.
4. Configurar `DATACREDITO_RETENTION_TOKEN` y un servicio cron diario de
   Railway usando `railway.datacredito-retention.json` como Config File Path.
   El cron ejecuta `npm run cron:datacredito-retention` a las 06:30 UTC, usa
   HTTPS, tiene timeout, termina al finalizar y elimina evaluaciones, expedientes
   cifrados y auditorías cuya retención ya venció.
5. Configurar y revisar las bandas desde Parámetros de crédito. Si existe una
   versión anterior sin regla `-1..-1` por plataforma o sin
   `maxFinancedAmount`, o una revisión sin
   `priorityRules.telcoDelinquency` o
   `priorityRules.totalDelinquency`, publicar primero una versión compatible
   mediante una operación controlada. Toda revisión nueva debe guardar
   `rejectAboveCopByPlatform.ANDROID` y
   `rejectAboveCopByPlatform.IPHONE` dentro de ambas reglas. No deben rellenarse
   revisiones históricas automáticamente.
6. Configurar el cupo diario de cada aliado desde la pestaña de asignación del
   catálogo central. Confirmar expresamente cuáles quedan sin límite y probar en
   un ambiente no productivo los valores `0`, un cupo pequeño, su agotamiento,
   el reinicio de Bogotá, la reutilización sin consumo y la compensación previa
   al despacho.
7. Cargar las credenciales y hosts de certificación, nunca en el repositorio, y
   fijar `DATACREDITO_ENVIRONMENT=uat` (o la etiqueta no productiva acordada).
   Confirmar que el guard impide ventas reales. Usar
   `DATACREDITO_ALLOW_NON_PRODUCTION_PROVIDER=true` solo durante una prueba
   controlada que requiera un build productivo y retirarlo al terminar.
8. Configurar y probar `VERIFF_BASE_URL`, `VERIFF_API_KEY` y
   `VERIFF_SHARED_SECRET`, junto con el modo compatible del flujo. Un caso
   aprobado debe abrir y completar Veriff antes de habilitar consultas para
   asesores.
9. Validar casos oficiales de aprobado, rechazado, sin información y error, y
   comprobar que el módulo central muestra el expediente y registra su acceso.
10. Confirmar que la ruta, módulos, límites y cobro de consultas coinciden con el
    contrato de Experian.
11. Obtener validación legal escrita del texto, evidencia, finalidad y retención
    del consentimiento. Sin esa aprobación, producción debe permanecer con
    `DATACREDITO_QUERY_ENABLED=false`.
12. Activar la bandera primero en certificación. Los resultados DEMO/UAT solo
    validan conectividad y reglas; no originan ventas reales.
13. Repetir todo el preflight con keyring, credenciales y hosts de producción
    separados. Confirmar `DATACREDITO_ENVIRONMENT=production`, ausencia del
    override no productivo y acceso central antes de activar la bandera.

## Confirmaciones pendientes de Experian

- host canonico de certificacion y host productivo;
- ruta canonica de MiDecisor para el producto contratado;
- ubicacion definitiva de credenciales de cliente en la solicitud de token;
- modulos habilitados, escala contractual y tratamiento de puntaje ausente;
- sujetos de prueba con respuestas deterministas;
- limite de peticiones, SLA, timeouts y efecto/costo de repetir una consulta;
- requisitos de IP allowlist, VPN, certificados o mTLS;
- evidencia de autorizacion exigida y periodo de conservacion;
- unidad contractual especifica de `montoSugerido` e `ingreso`;
- confirmacion de que el reporte de obligaciones requiere otro producto/API.

La clave recibida por correo abre el archivo de manuales. No es una credencial
de API y no debe configurarse en Railway.
## Timeouts y revisión técnica

La autenticación OAuth y la consulta de MiDecisor son operaciones distintas. El
servidor marca el primer despacho justo antes del POST de consulta; obtener o
renovar el token no marca por sí solo una consulta crediticia. Si falla OAuth
antes de ese despacho, se libera la reserva del cupo diario y se conserva el
error original con duración de consulta nula. No se crea el bloqueo de resultado
ambiguo de 15 días por una operación que no llegó a enviarse.

Después del primer despacho, un timeout o error de red conserva el resultado
incierto y el cupo utilizado. Un fallo de OAuth durante la renovación posterior
a un HTTP 401 también conserva ese primer despacho. Se mantiene exclusivamente
el reintento por 401 ya existente; no se agregan reintentos automáticos por
timeout ni consultas por abrir o recargar el formulario.

Los registros técnicos incluyen correlación, código, fase (`AUTH_TOKEN`,
`QUERY_REQUEST` o `QUERY_RESPONSE`), existencia de despacho y estado HTTP del
proveedor cuando exista. No incluyen nombres, cédulas, credenciales ni respuestas
crediticias. Los fallos al leer el cuerpo que provengan del tiempo límite siguen
siendo `TIMEOUT`; no se convierten en un error de red genérico.

El 26 de octubre de 2026 se configuró `DATACREDITO_TIMEOUT_MS=30000` en producción
para sustituir el corte anterior de 12 segundos. El valor es por petición HTTP;
la transacción y el umbral de pendientes se calculan a partir del mismo límite.
La interfaz no envía otra consulta por vencer un temporizador local.

Los registros ambiguos anteriores a este cambio no guardan la fase histórica y
no se liberan automáticamente. Su estado, duración, código original y correlación
se revisan sin descifrar el expediente. La existencia de un sobre cifrado no
prueba que contenga una decisión: puede ser el registro pendiente inicial.
Si no hay una respuesta confirmada reutilizable, debe conciliarse el resultado
con el proveedor antes de autorizar otra consulta que pueda generar costo.
Una revisión técnica no equivale a aprobación y no permite inventar una decisión.

La administración central puede revisar estos casos en **Liberar consulta**.
Para una raíz `PROVIDER_OUTCOME_AMBIGUOUS` sin puntaje, decisión, oferta ni reserva,
con duración de despacho y estado HTTP 5xx o ausente, la pantalla exige aceptar
el posible nuevo cobro y confirmar la liberación. Registra
`OPS_AMBIGUOUS_RETRY_AUTHORIZED` con `AUTHORIZED_WITH_RISK_ACK` y el usuario
responsable. El próximo intento requiere consentimiento nuevo y envío manual.
Las solicitudes desistidas requieren una solicitud nueva. El acceso nominal
del analista conserva el flujo de corrección de apellido TX06.

La regresión de cliente y API cubre OAuth fallido sin POST de consulta, devolución
de cupo con SQL real, timeout después del envío sin devolución ni duplicado,
renovación OAuth fallida después de un 401 y correlaciones independientes cuando
varios solicitantes comparten la autenticación. Se ejecuta con
`npm run test:datacredito`; los escenarios usan respuestas de prueba.
## Respuestas recibidas no evaluables y reconsulta autorizada

`NO_EVALUABLE_INFORMATION` significa que la respuesta recibida no permite obtener
un puntaje evaluable según el contrato de la integración. Una respuesta
`ACCEPTED` con `TX=07` no basta por sí sola para aprobar, rechazar o aplicar la
banda `Sin informacion`: el parser exige los campos de información de riesgo y
su indicador explícito. La ausencia del bloque no se convierte en riesgo cero.

La pantalla conserva el código y muestra `Respuesta pendiente de revisión` tanto
al recibir el POST como al restaurar el GET. Su explicación usa un texto seguro,
sin exponer errores arbitrarios ni datos del proveedor. En ese estado se ofrecen
los enlaces de revisión del expediente y se evita el ciclo de disponibilidad o
un nuevo POST de consulta.

Una autorización operativa explícita para otra consulta puede cerrar únicamente
la vigencia reutilizable del resultado original. Para `ACCEPTED/TX07`, el replay
utiliza `OPS_NO_EVALUABLE_RETRY_AUTH` y `AUTHORIZED_WITH_RISK_ACK`: requiere raíz
`NO_EVALUADO/NO_EVALUABLE_INFORMATION`, score, decisión y oferta nulos, duración
presente y ausencia de reserva, consumo o crédito. Conserva la respuesta cifrada,
los códigos originales, retención y cupo utilizado. La autorización puede implicar
otro cobro; no consulta automáticamente ni constituye aprobación del crédito.
Se reaplica después del backfill de 15 días para que un despliegue no restaure
el bloqueo autorizado. Una respuesta nueva no hereda esa autorización.

El formulario de una evaluación vencida exige un envío manual y consentimiento
nuevo. Las solicitudes cerradas permanecen cerradas. Las pruebas de replay usan
PostgreSQL embebido e incluyen casos sin autorización, estados o códigos distintos,
puntaje presente, reservas y créditos; sólo el caso expresamente autorizado vence.

### Reconsulta anticipada individual desde Administración Central

En **Liberar consulta DataCrédito**, Central puede buscar la cédula exacta y
autorizar una consulta nueva antes de vencer la vigencia normal. El registro
individual admite una autorización por cédula y ambiente del proveedor durante
cada periodo móvil de 15 días, compartida por todos los aliados y plataformas.
Los flujos existentes para corrección TX06 y resultado técnico incierto mantienen
sus condiciones específicas.

La opción contempla respuestas aceptadas sin información evaluable, incluidas
las transacciones `TX01` con resultado no evaluable, los códigos de transacción
ausentes y `TX-`, así como decisiones terminales evaluadas. La consulta original
debe seguir vigente y se comprueba que no esté en uso. La liberación de una
respuesta `TX01` no evaluable exige mantener nulos el puntaje, la decisión y la
oferta originales. Si una respuesta anterior fue no evaluable por superar el
techo histórico de 950, esa respuesta queda intacta. Los puntajes de 951 a 1000
son válidos para consultas nuevas, pero una evaluación con una revisión sin
banda para ese puntaje queda `NO_EVALUADO` con código
`POLICY_SCORE_BAND_UNCONFIGURED` y puede liberarse bajo los mismos controles
cuando corresponde a una respuesta `ACCEPTED/TX01`.
La autorización exige motivo, confirmación del posible cobro y el registro del
administrador responsable. Se retira la vigencia reutilizable de la evaluación
original y de sus reutilizaciones, conservando su respuesta, puntaje, decisión,
historial y consumo. La autorización queda registrada de manera independiente.

Los créditos vinculados, las evaluaciones reservadas o consumidas y las
solicitudes con operaciones avanzadas impiden la liberación. Una solicitud
abierta compatible puede volver a pedir la consulta en el primer paso. Si la
solicitud original está cerrada, se puede retomar la única solicitud canónica
ya abierta por revisión de esa respuesta no evaluable, previa comprobación de
su identidad, titularidad, trazabilidad del cierre y ausencia de nuevos intentos.
En los demás casos elegibles con solicitud cerrada debe crearse una nueva.
La siguiente consulta requiere que el
asesor obtenga nuevamente el consentimiento del titular y realice el envío
manual; se aplican los controles de cupo y el filtro porcentual vigentes. La
autorización se consume en la reserva de la nueva evaluación, dentro de la
transacción de base de datos. El resultado nuevo se determina con los datos del
proveedor y la política aplicable. Si la reserva falla localmente antes del
despacho a DataCrédito, se conserva la compensación de cupo y la recuperación
normal sin crear una segunda autorización individual. Un error posterior al
despacho queda sujeto al bloqueo de resultado incierto y a revisión.

La autorización disponible vence en la fecha de vigencia original. El registro
de la autorización y su consumo queda protegido por los controles de retención.
La publicación específica usa `FINSER_EARLY_REQUERY_PREDEPLOY_COMMIT`, fijada al
SHA autorizado, conserva los controles administrativos y porcentuales anteriores
y prepara únicamente el esquema de la reconsulta, sin ejecutar los procesos
financieros generales de predespliegue.
La ampliación de puntaje y recuperación TX01 usa `FINSER_DATACREDITO_SCORE_RANGE_RELEASE_COMMIT`
fijada al SHA autorizado. Reemplaza exclusivamente la función de protección de
reconsulta, comprueba su definición instalada y conserva las revisiones de
política y el registro de autorizaciones existentes.
La prueba integral nativa se activa con `DATACREDITO_EARLY_NATIVE=1` y
`npm run test:datacredito`; crea un clúster PostgreSQL temporal local con datos
sintéticos para comprobar la migración, las autorizaciones y las reservas.

## Autorización interna excepcional individual

Una autorización expresa de riesgo puede permitir continuar una solicitud concreta
sin atribuir una aprobación a DataCrédito. Se registra en `CreditRiskException`,
separada de la evaluación original, que conserva `NO_EVALUADO`, puntaje y oferta
nulos y su expediente cifrado íntegro. Esta implementación está limitada a una
única solicitud y evaluación autorizadas; no agrega un endpoint general para
aprobar consultas técnicas ni cambia la interpretación de `HC09/TX07`.

El registro exige un administrador central activo, motivo, reconocimiento del
riesgo, coincidencia de documento y alcance y una política asignada activa.
Congela las condiciones vigentes de la banda `Sin información` sin asignar un
puntaje ficticio al proveedor. La identidad se completa mediante el procedimiento
administrativo auditado cuando el proveedor no la entrega; esos datos se muestran
como ingreso manual. El apellido usado en la consulta sigue separado de los datos
verificados o completados del cliente.

Cada guardado y operación vuelve a validar la autorización ligada a la columna
servidora `CreditoBorrador.creditRiskExceptionId`. Recarga, Veriff, FirmaSeguro,
enrolamiento y cierre usan el mismo documento y oferta autorizada. Los metadatos
del navegador no conceden permisos. Veriff, FirmaSeguro y entrega conservan sus
requisitos; los cupos manuales no pueden aumentar el máximo excepcional.

La reserva y el consumo único usan el bloqueo común por documento y una auditoría
inmutable. El consumo ocurre en la misma transacción que crea el crédito y cierra
la solicitud. Una falla revierte el consumo; una reserva abandonada vence. La
decisión, sus condiciones y su auditoría no se borran al depurar el expediente del
proveedor. No se generan nuevas consultas pagas para aplicar esta autorización.
