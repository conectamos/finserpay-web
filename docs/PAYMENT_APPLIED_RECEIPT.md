# Recibo al aplicar un pago

Al registrar un pago manual nuevo, su intención de envío se guarda en la misma
transacción del abono. Incluye pagos ordinarios, cancelaciones anticipadas que
usan la ruta de abonos y abonos a capital confirmados. Una vista previa o un
reintento de una operación ya aplicada no genera otra intención.

No importa pagos anteriores, conciliaciones históricas ni pagos de Wompi o
Efecty. El flujo del botón «YA REALICÉ EL PAGO» continúa siendo independiente;
el cliente puede pedir expresamente otra copia del comprobante.

## Mensaje y destinatario

La plantilla `recibo_pago_finserpay_v2`, en español, incorpora como encabezado
DOCUMENT el PDF oficial del abono exacto y el agradecimiento solicitado por el
usuario. No lleva parámetros ni un enlace público al recibo. Meta la clasifica
como MARKETING por las frases de oportunidades futuras de financiación; se
conserva el texto autorizado. Se exige estado APPROVED, texto y estructura
exactos, la cuenta y la línea oficial +57 3124085562 antes de enviar.

El destinatario es únicamente el celular principal registrado en el crédito.
Un teléfono inválido, compartido por titulares distintos, un crédito anulado o
un pago anulado/no verificado detienen la operación. Los cambios de datos entre
generación y envío invalidan el documento preparado.

## Operación

`PAYMENT_APPLIED_RECEIPT_ENABLED=true` habilita el productor y el worker.
También se requieren las credenciales privadas y los permisos de envío de
Atención, con la cuenta/número correctos y Graph v25.0. No se amplían los
permisos de Diana ni se reactivan las prórrogas.

El instalador `ensure-payment-applied-receipt-schema.mjs` se ejecuta en el
predeploy, después del esquema de Atención. No crea intenciones para abonos
existentes. El worker consulta intenciones durables cada cinco segundos;
renderizar el PDF o subirlo a Meta no acredita el envío.

Si Meta devuelve `133010` al cargar o enviar, se conserva el diagnóstico
`META_PHONE_NOT_REGISTERED`, sin incluir mensajes privados del proveedor.
La línea debe registrarse nuevamente en Cloud API con su verificación legítima;
una plantilla `APPROVED` y un número visible en la cuenta no acreditan ese
registro. No se cambia el PIN ni se intenta registrar automáticamente.
Los recibos aún no enviados conservan su cola para revalidarse tras la
reconexión; los aceptados o inciertos no se vuelven a enviar.

Los estados son PENDING, PREPARING, SENDING, UNKNOWN, ACCEPTED, SENT, DELIVERED,
READ, FAILED y BLOCKED. Una plantilla todavía pendiente se vuelve a comprobar
sin enviar. Tras cruzar el límite de POST, un resultado incierto se conserva
como UNKNOWN y nunca se reenvía automáticamente; sólo el webhook firmado y
correlacionado puede confirmar la entrega. ACCEPTED no significa DELIVERED.

## Cierre del chat

Después de aceptar el recibo y el agradecimiento, se registra el mensaje de
sistema y se cierra la conversación correspondiente en Atención de FINSERPAY,
si su identidad y versión siguen siendo las que se observaron antes del envío.
No se cierra una conversación nueva, reasignada o con actividad posterior del
cliente/asesor, ni una sin vinculación inequívoca. Un fallo posterior sólo puede
reabrir el cierre intacto que hizo esta automatización. No se modifica el estado
de una conversación remota de Dapta.

Verificación: `npm run test:payment-applied-receipts`, las regresiones de abonos,
capital y cancelación anticipada, TypeScript y ESLint. Las pruebas usan datos
sintéticos y proveedores simulados, sin mensajes a clientes reales.
