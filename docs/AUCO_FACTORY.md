# AUCO en la fábrica de créditos

## Alcance

El selector de proveedor se ejecuta al reservar un borrador nuevo. El registro de AUCO se crea en la misma transacción. Un borrador sin asignación conserva Veriff y FirmaSeguro. Nunca se reasigna un borrador por abrirlo, duplicar una pestaña o recibir una notificación.

En el paso de identidad y firma se genera un acceso de cinco minutos, utilizable una sola vez. El asesor puede mostrar el QR o abrir WhatsApp con el enlace para confirmar el envío. Renovarlo revoca la sesión anterior. El cliente acepta en su celular antes de iniciar AucoFace. El servidor compara la identidad, las alertas y los intentos y, después de aprobar, prepara el folio original de seis hojas. Son dos operaciones de AUCO. El costo efectivo depende del plan.

La firma requiere seis posiciones y el certificado con foto. El sello, el tiempo, la cadena, la revocación, el contenido original y las marcas visibles se revisan en el servidor. Detectar una imagen en el certificado no identifica por sí solo a la persona. La identidad depende del resultado de AucoFace. La fábrica solo habilita la entrega tras verificar ambas operaciones. La firma no formaliza automáticamente el crédito.

## Antes de habilitar

1. Ejecutar `npm run test:auco-factory`, `npm run test:credit-origination` y la compilación. En una imagen limpia, verificar el arranque de los dos validadores de PDF, las dependencias nativas y `tests/auco-production-pki.py`. Probar la migración con PostgreSQL aislado.
2. Confirmar con AUCO el método de acceso restringido a una validación. `AUCO_PRODUCTION_SDK_PUBLIC_KEY` es una protección local propuesta. AUCO aún debe confirmar si admite esta modalidad o un enlace alojado. Usar una cadena diferente no demuestra que el permiso sea restringido. Nunca pasar la llave de consulta de la compañía al celular. Si AUCO provee un token efímero se debe adaptar el intercambio y probarlo antes de continuar.
3. Confirmar con AUCO el dominio de descarga, los hashes y el sello de producción. La lista permitida de documentos y las anclas GSE y APED del verificador son supuestos pendientes de contrastar con un documento autorizado. Si AUCO oculta el encabezado del webhook, sustituir su comparación por una comprobación autenticada de entrega. No debilitar la comprobación de firma ni la de organización.
4. Con los interruptores apagados, aplicar las tablas de recepción y de fábrica mediante el predespliegue. Verificar el servicio, sus llaves selladas, creador y organización. Configurar `AUCO_PRODUCTION_COMPANY_SHA256` con la huella SHA-256 del identificador de la organización verificada. Generar `AUCO_PRODUCTION_STORAGE_KEY` con 32 bytes aleatorios en base64url sin relleno y guardarla en un secreto sellado independiente con respaldo seguro. Conservarla para leer los expedientes. Nunca registrar tokens, respuestas biométricas, enlaces ni documentos.
5. Coordinar el webhook de la organización sin sobrescribir otros destinos. El receptor es `https://finserpay.com/api/auco/webhook` con autenticación Bearer y secreto independiente. Confirmar un único destino esperado antes de enviar datos. Una notificación solo inicia una consulta de un trámite conocido. No autoriza un desembolso.
6. Antes de habilitar la venta general, comprobar en un entorno aislado con un firmante autorizado y un folio de prueba que no genere deuda el recorrido por QR y por enlace, la actualización al terminar en el celular, el PDF, las evidencias, el cierre y la reapertura. Contrastar el consumo con el reporte del plan. No procesar datos reales a modo de prueba sin autorización.

## Operación y reversión

La activación requiere ambos interruptores `AUCO_PRODUCTION_ENABLED` y `AUCO_PRODUCTION_WEBHOOKS_ENABLED` en el servicio web de producción, la URL exacta y todos los controles anteriores. Para detener nuevas altas y las consultas remotas, desactivar ambos y conservar el código, las tablas y la llave de cifrado. Ningún trámite AUCO pendiente debe continuar con el proveedor anterior. Al reanudar, conciliar sus estados en el proveedor.

Ante una creación de resultado incierto, un estado reservado persistente o una alerta, no repetir el alta. Comparar el identificador interno y el reporte de AUCO bajo acceso autorizado. Escalar los casos pendientes. Las correcciones que obligan a emitir un contrato nuevo, como un cambio de IMEI, permanecen bloqueadas para AUCO hasta disponer de reemisión con el mismo proveedor. No cambiar el PDF firmado.

Referencias de AUCO para [AucoFace web](https://docs.auco.ai/sdk/aucoface), [consulta de la compañía](https://docs.auco.ai/api/company/get), [creación de la validación](https://docs.auco.ai/api/aucoface/create) y [carga del documento](https://docs.auco.ai/api/manager/documents/upload).
