# Recibo al confirmar un pago por WhatsApp

Cuando el contacto pulsa el botón **YA REALICÉ EL PAGO**, FINSERPAY consulta los pagos del mismo día en Colombia para la identidad asociada al chat. Si existe evidencia suficiente, envía los comprobantes oficiales en PDF, después el mensaje de cierre aprobado y finalmente cierra la conversación.

## Alcance

- El disparador es el botón o la frase completa y exacta `YA REALICÉ EL PAGO`, recibidos en un webhook firmado de la línea de Atención. Esto conserva la misma intención cuando Dapta sólo expone el texto visible. Una lista interactiva, otra frase o un payload con cédulas/IDs no autoriza la automatización.
- La cédula y los créditos proceden del vínculo vigente del chat y del teléfono principal del cliente. Un teléfono ambiguo, una referencia familiar o un vínculo inconsistente requieren revisión; el bot no adivina identidades ni pide datos al payload.
- El pago debe estar activo, sin anulación, con valor positivo y fecha efectiva verificada. Se consulta `fechaAbono` dentro del día de Colombia; no se sustituye con la fecha de creación del registro.
- Un recibo antiguo no sirve para confirmar el caso actual. No se registran pagos nuevos, no se consulta el banco y no se declara el crédito al día por el hecho de encontrar un abono.
- Los recibos se generan con el formato oficial ya utilizado en Atención. Los PDF se suben de forma privada a Meta; no se crean enlaces públicos.
- Sin pagos comprobables o con datos ambiguos, el chat permanece abierto y no se envía el cierre de caso resuelto.

## Envíos y cierre

Cada clic tiene un registro durable y los comprobantes conservan sus propios identificadores de envío. Los reintentos del webhook y los clics repetidos no deben duplicar recibos. Un resultado incierto del proveedor se conserva para conciliación con sus estados firmados; no se repite automáticamente.

Se revisan de nuevo la identidad y los pagos antes del envío. El cierre requiere comprobantes y mensaje final aceptados de forma verificable por Meta. Una nueva intervención del cliente o del equipo evita cerrar una conversación cuyo contexto cambió durante el proceso.

El mensaje final es el solicitado por el usuario:

> ✅ Caso finalizado
>
> Su solicitud ha sido atendida y resuelta. Cerraremos esta conversación.
>
> Puede revisar su crédito por medio de nuestra app: https://finserpay.com/clientes
>
> Síguenos en nuestro Instagram para participar por sorteos semanales
> https://www.instagram.com/finserpay?psln=eTB1OXZtYnh1d2cz&utm_source=qr

## Operación

`ATENCION_PAYMENT_RECEIPT_AUTOMATION_ENABLED=true` habilita la cola y el worker. El esquema se instala en predeploy, después del de Atención. La automatización utiliza la conexión de Meta ya configurada, sus validaciones de línea y su ventana de atención.

Diana debe ceder el turno del mensaje exacto a este flujo, sin emitir texto ni llamar a sus herramientas. Sus reglas generales para otras declaraciones de pago, fotos y atención humana siguen vigentes. Esta excepción no concede a la IA acceso a recibos ni acredita por sí misma una cédula; la validación pertenece al servicio de FINSERPAY.

El historial identifica los mensajes del sistema y conserva los estados reales de envío. Las pruebas usan clientes, pagos y respuestas del proveedor sintéticos. No se incluyen cédulas reales ni credenciales en el repositorio o en logs.
