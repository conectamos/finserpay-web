# AUCO en la fábrica de créditos

## Alcance

El selector de proveedor se ejecuta al reservar un borrador nuevo. El registro de AUCO se crea en la misma transacción. Un borrador sin asignación conserva Veriff y FirmaSeguro. Nunca se reasigna un borrador por abrirlo, duplicar una pestaña o recibir una notificación.

En el paso 3 de contratos el asesor confirma el destino y el permiso de contacto. El servidor comprueba que la huella del número sigue vigente, fija el canal y reserva el proceso antes de iniciar AucoFace en WhatsApp. Exige aprobación, coincidencia de identidad, ausencia de alertas y las tres referencias del intento correcto. Solo entonces envía el folio al mismo número. AUCO solicita el código del firmante. El cliente lo introduce directamente en el chat. FINSER PAY nunca solicita, registra ni valida el código. Las respuestas de la API pueden omitir el detalle de la autenticación.

El QR web es una alternativa opcional y excluyente. El acceso dura cinco minutos, se usa una sola vez y abre una sesión en el celular. Renovarlo revoca la sesión anterior. Este canal requiere una credencial de alcance comprobado. Ambos canales crean dos procesos. El consumo facturado depende del plan.

La firma requiere seis posiciones y el certificado con foto. El sello, el tiempo, la cadena, la revocación, el contenido original y las marcas visibles se revisan en el servidor. Detectar una imagen en el certificado no identifica por sí solo a la persona. La identidad depende del resultado de AucoFace. La fábrica solo habilita la entrega tras verificar ambas operaciones. La firma no formaliza automáticamente el crédito.

## Antes de habilitar

1. Ejecutar `npm run test:auco-factory`, `npm run test:credit-origination` y la compilación. En una imagen limpia, verificar el arranque de los dos validadores de PDF, las dependencias nativas y `tests/auco-production-pki.py`. Probar la migración con PostgreSQL aislado.
2. Activar el canal nativo con `AUCO_PRODUCTION_WHATSAPP_ENABLED` en el servicio web únicamente. Dejar `AUCO_PRODUCTION_SDK_PUBLIC_KEY` ausente. Esta variable es una protección local propuesta para un futuro acceso web y no se necesita para WhatsApp. Nunca transmitir la llave de consulta de la organización a los celulares.
3. Comprobar el dominio de descarga y el sello. En la prueba por WhatsApp en Stage, los dos validadores comprobaron la cadena GSE, el sello de tiempo APED, el nombre y NIT del operador y el contenido de las siete páginas. La producción aplica una lista cerrada de dominios. Si AUCO oculta el encabezado del webhook en la consulta de compañía, verificar la entrega autenticada antes de habilitar altas.
4. Con los interruptores apagados, aplicar las tablas de recepción y de fábrica mediante el predespliegue. Verificar el servicio, sus llaves selladas, creador y organización. Configurar `AUCO_PRODUCTION_COMPANY_SHA256` con la huella SHA-256 del identificador de la organización verificada. Generar `AUCO_PRODUCTION_STORAGE_KEY` con 32 bytes aleatorios en base64url sin relleno y guardarla en un secreto sellado independiente con respaldo seguro. Conservarla para leer los expedientes. Nunca registrar tokens, respuestas biométricas, enlaces ni documentos.
5. Registrar el receptor `https://finserpay.com/api/auco/webhook` con autenticación Bearer y secreto independiente. Evitar sobrescribir otros destinos. Una notificación solo inicia la conciliación de un trámite conocido. Para enviar la firma deben existir la autorización de contacto, dos comprobaciones de identidad aprobada por API y una reserva única. El webhook por sí solo nunca autoriza una firma ni un desembolso.
6. Comprobar con un firmante autorizado en Stage la llegada de los mensajes, la actualización tras la firma, el PDF y el bloqueo de duplicados. Simular cierre y reapertura en una base aislada. En la primera operación real supervisar el envío, el certificado, el estado final y el reporte del plan. No crear créditos ficticios en producción.

## Operación y reversión

La activación requiere `AUCO_PRODUCTION_ENABLED` y `AUCO_PRODUCTION_WEBHOOKS_ENABLED` en el servicio web de producción, el canal WhatsApp activo, la URL exacta y los controles anteriores. Para detener nuevas altas y consultas remotas, desactivar ambos y conservar el código, las tablas y la llave de cifrado. Los trámites AUCO pendientes mantienen su proveedor. Al reanudar, conciliar sus estados en el proveedor.

Ante una creación de resultado incierto, un estado reservado persistente o una alerta, no repetir el alta. Comparar el identificador interno y el reporte de AUCO bajo acceso autorizado. Escalar los casos pendientes. Las correcciones que obligan a emitir un contrato nuevo, como un cambio de IMEI, permanecen bloqueadas para AUCO hasta disponer de reemisión con el mismo proveedor. No cambiar el PDF firmado.

## Correcciones desde Aprobaciones

**Solicitudes abiertas.** Desde el Centro del analista, busca al titular por cédula y selecciona su solicitud. En WhatsApp de AUCO, usa «Gestionar envío» para registrar otro celular del mismo titular. Confirma la autorización con el cliente. La venta, el teléfono contractual y el correo permanecen iguales. Solo se admite un primer envío o el reemplazo de una invitación de WhatsApp que AUCO confirme en curso, sin intentos ni señales. La referencia anterior deja de servir en FINSER PAY. Esto no confirma que el enlace antiguo deje de abrir en AUCO. El cliente debe utilizar únicamente la invitación nueva.

**Créditos finalizados.** Si el trazo de la firma es incorrecto, abre el crédito en Aprobaciones y selecciona «Enviar firma». Verifica el destino con el titular y registra el motivo. El cliente deberá realizar de nuevo la validación facial y la firma en el WhatsApp previamente verificado. No se puede introducir otro número en esta acción. Se usan los mismos bytes del folio original de seis páginas. Se conservan el archivo firmado inicialmente y las versiones sucesivas con su historial. Una modificación del contrato requiere otro procedimiento.

La reemisión requiere un crédito de AUCO elegible para revisión y que aún no esté incluido en una liquidación. Al solicitarla se invalida la aprobación anterior y se impiden la aprobación y la liquidación mientras falta una firma válida. Ante un resultado incierto o bloqueado, evita un segundo envío y revisa el caso con AUCO. Una vez verificados el nuevo PDF, las seis marcas y el certificado, revisa el expediente y confirma nuevamente el OK si corresponde. Cuando solo cambia la firma, el mismo crédito conserva su grabación válida con la fecha y autoría originales. Si cambian los datos, las condiciones o las evidencias, la grabación anterior queda en el historial y se comprueba de nuevo el requisito de llamada. Cada operación de AUCO puede afectar el saldo del plan.

Referencias de AUCO para [AucoFace web](https://docs.auco.ai/sdk/aucoface), [consulta de la compañía](https://docs.auco.ai/api/company/get), [creación de la validación](https://docs.auco.ai/api/aucoface/create) y [carga del documento](https://docs.auco.ai/api/manager/documents/upload).
