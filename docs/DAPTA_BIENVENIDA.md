# Autorizaciones del titular y bienvenida de créditos

## Firma del crédito

Durante Identidad y firma, el titular selecciona las autorizaciones del expediente.
La versión vigente del texto se define en `lib/credit-authorizations.ts`. El trámite
requiere tratamiento de datos, centrales de riesgo y gestión de cartera y cobranza.
La información del crédito por WhatsApp y las comunicaciones comerciales por
WhatsApp tienen decisiones voluntarias e independientes. Los cinco estados y el
número registrado aparecen en el folio de seis páginas que el titular firma.

La consulta inicial a DataCrédito conserva su autorización previa y su evidencia
existente. El checklist queda vinculado a la versión que se envía a AUCO o
FirmaSeguro. La decisión confirmada por el proveedor se toma de los términos
sellados al cerrar el crédito.

La tabla `CreditHolderAuthorization` se prepara mediante el predeploy general
de Railway. En la transacción de creación del crédito se conserva la versión,
texto, decisiones de aceptación, fecha de firma verificada, identificación del
titular, teléfono, proveedor, proceso, hash SHA-256 del PDF firmado y checksum
de los términos sellados. La tabla impide modificar o eliminar la evidencia.
El expediente PDF consulta este registro con los permisos existentes.

Los folios históricos ya iniciados mantienen su evidencia original. El envío de
bienvenida por el consentimiento firmado aplica a los nuevos créditos con ese
registro. Para otros casos, se conserva el flujo existente de permiso explícito
del cliente y sus comprobaciones de identidad.

## Bienvenida automática

Cuando el crédito nuevo está entregable y verificado, la autorización firmada
de WhatsApp habilita el mensaje transaccional seleccionado por MOVIL AI.
El servidor comprueba que la identificación y el teléfono vigente correspondan
al titular del documento firmado. La aceptación de comunicaciones comerciales
es independiente de este envío. Una elección negativa de WhatsApp queda registrada
y el flujo de bienvenida respeta esa decisión.

La plantilla `finser_bienvenida_plan_v2` aprobada por Meta contiene el nombre,
cuota inicial, valor del crédito, valor de la cuota, plazo con las fechas reales
de pago, total a pagar en cuotas y primer vencimiento. Adjunta el PDF del plan
generado mediante la lógica existente y contiene el botón **APP FINSER PAY** que
abre https://finserpay.com/clientes. El mensaje también conserva los medios de
pago Bre-B, Efecty y el portal de clientes.

El disparador se intenta después de confirmar la creación. El worker recupera
las activaciones nuevas pendientes a partir de la autorización persistida.
El outbox nativo de Meta conserva la clave `bienvenida:credito:<id>` y evita
envíos duplicados. La recuperación respeta las reservas y el control de
envíos del transporte existente. La aceptación de Meta requiere el identificador
del mensaje y su entrega se concilia en el webhook de Atención.

## Configuración y publicación

La bienvenida utiliza el transporte nativo de Meta y los controles del canal
descritos en [WHATSAPP_AUTOMATIONS_META.md](WHATSAPP_AUTOMATIONS_META.md). Requiere
las siguientes opciones privadas de servidor.

```text
DAPTA_BIENVENIDA_ENABLED=true
WHATSAPP_AUTOMATIONS_PROVIDER=meta
WHATSAPP_FINSER_WELCOME_PLAN_ENABLED=true
WHATSAPP_FINSER_WELCOME_PLAN_OWNER_CONFIRMED=true
WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE=finser_bienvenida_plan_v2
```

También requiere el número emisor, la cuenta, el token privado y los controles
de habilitación de Atención. El adaptador confirma la categoría, el idioma,
el cuerpo, el encabezado documental y el botón de la plantilla. El envío queda
pendiente cuando esas condiciones no se cumplen. El flujo antiguo de bienvenida
de Dapta queda fuera del disparador de creación.

La publicación acotada usa `FINSER_CREDIT_HOLDER_AUTH_RELEASE_COMMIT` con el
SHA exacto del commit autorizado. Instala el esquema de autorizaciones y verifica
el catálogo nativo existente del outbox antes de que arranque el servicio.
La activación inicial de cada crédito se verifica con el mensaje y el PDF en Atención.
