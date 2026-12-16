# Revisión de desbloqueos y pagos del 15 de diciembre de 2026

Rama local `codex/trustonic-wompi-20261215`, basada en `e01ba825`. La revisión de producción se hizo en solo lectura. Los cambios y las pruebas se limitaron a un entorno aislado. Este informe contiene solo resultados agregados.

## Qué se pudo comprobar

El corte de la cola abarca los pagos de Wompi del 15 de diciembre hasta las 20:52:11 en Bogotá. Se revisaron 26 órdenes en reintento.

| Comprobación en los registros guardados | Resultado |
| --- | --- |
| Pago aprobado con abono vigente en el crédito y por el valor correcto | 26 de 26 |
| Identificador de la orden coincide con el equipo del crédito | 26 de 26 |
| Contrato y solicitud identifican iPhone, con marca Apple | 26 de 26 |
| Última respuesta de Trustonic con `DEVICE_UID_NOT_FOUND` y sin estado remoto | 26 de 26 |
| Indicador de bloqueo por robo o mora activo en el crédito | 0 de 26 |

Trustonic no encontró esos dispositivos. El registro no permite determinar si los teléfonos estaban bloqueados o desbloqueados. Para establecerlo hace falta evidencia del canal de administración de iPhone. No se consultó ningún dispositivo ni se enviaron órdenes.

En el corte de pagos, las 35 aprobaciones registradas en Finser Pay tenían abono y movimiento de caja. La revisión corresponde a la información interna disponible. Una conciliación independiente con el total del comercio en Wompi requiere el reporte del proveedor.

Los registros del enrutador incluían errores de negociación TLS y peticiones interrumpidas. También se observaron respuestas HTTP 404 del receptor externo histórico. El código volvía a llamar a la propia aplicación mediante una URL construida a partir de la petición recibida. No hay evidencia para atribuir todos los errores a una referencia o a un destino concreto.

## Comportamiento de la rama

- Al registrar o recuperar un pago, el contrato determina la plataforma. Si falta, se usa la marca. Los iPhone quedan fuera de la cola de Trustonic.
- Si se publica esta versión, el proceso periódico marcará las órdenes pendientes de iPhone como `CANCELLED` cuando les toque procesarse. Se conservarán la última respuesta y el motivo. El cierre afecta a la orden técnica, sin anular el abono, modificar el crédito ni confirmar un desbloqueo.
- En Android, la consulta debe identificar el mismo equipo. Se envía una orden únicamente ante un bloqueo explícito sin transición pendiente. Si el proveedor no encuentra el equipo, se programa otra consulta. Se vuelve a comprobar el crédito ante cambios simultáneos.
- Las dos rutas de Wompi usan el mismo procesamiento local para Finser Pay. Si la referencia no está firmada, se contrasta con la transacción del proveedor. Un error temporal permite reintentar el evento. El pago conserva el control de duplicados y la conciliación periódica.
- El aviso de pago ya no espera la respuesta de Trustonic. La cola persiste junto con el abono y el proceso programado la consume. Los avisos repetidos de Wompi respetan el estado y la espera de la orden original.
- La conciliación y la respuesta de Nequi comprueban el estado previo antes de escribir. Una respuesta tardía no debe sustituir una aprobación por un estado pendiente o fallido.
- Los receptores externos mantienen sus destinos separados. El límite es de 15 segundos por envío, sin seguir redirecciones. Ante un 404 se devuelve un error al remitente y se registra el destino lógico sin incluir el cuerpo del pago.

## Pruebas aisladas

Pasaron 233 pruebas automatizadas, sin omisiones. La batería de pagos, programación y desbloqueos cubrió 180 casos. Otros 53 verificaron la compatibilidad con Equality y Trustonic, incluida la cancelación de consultas y el acceso por rol. La prueba de las 26 órdenes utiliza datos ficticios y PostgreSQL en memoria. Ejecuta el SQL real de la cola, con accesos al crédito y proveedores simulados. Procesó lotes de 20 y 6 y verificó que la siguiente ejecución no encontró órdenes pendientes. No hubo solicitudes remotas, confirmaciones de desbloqueo ni escrituras en los créditos simulados.

También se comprobaron reintentos y concurrencia en Android, reporte de robo durante la consulta, mora, cambio de equipo, estados ambiguos, firma inválida, referencia alterada, respuesta tardía, error de persistencia, pago repetido, liquidación anticipada, pagos parciales y fallos del receptor externo.

Para repetir la batería en el árbol aislado con dependencias instaladas y sin credenciales reales se utilizó PowerShell.

```powershell
$env:NODE_ENV = 'test'
$env:NEXT_TELEMETRY_DISABLED = '1'
$env:DATABASE_URL = 'postgresql://codex:codex@127.0.0.1:1/finserpay_aislado'
node --experimental-strip-types --test --test-concurrency=2 tests/device-unlock-queue.test.mjs tests/wompi*.test.mjs tests/efecty-early-payoff-processing.test.mjs tests/credit-principal-payment-consumers.test.mjs tests/credit-partial-payment-api.test.mjs tests/internal-cron-schedule.test.mjs tests/payment-next-date-after-payment.test.mjs
node --experimental-strip-types --test --test-concurrency=1 tests/ally-sales-equality.test.mjs tests/equality-console-ui.test.mjs tests/mora-exception-equality-timeout.test.mjs
```

## Antes de publicar

1. Comprobar el estado de los 26 teléfonos por el canal de iPhone, sin repetir cobros ni ordenar desbloqueos masivos.
2. Validar con el responsable de Kaiowa la ruta que recibe los eventos y ensayarla con un pago sintético en su ambiente de pruebas. El cambio local no resuelve el 404 de ese receptor.
3. Verificar que el proceso programado de la cola esté activo en el entorno de destino. Comprobar un pago de prueba de extremo a extremo con los proveedores en sus entornos de prueba. Revisar abono, caja y orden por separado.
4. Obtener autorización expresa para cualquier publicación. No se han reprocesado pagos ni modificado órdenes, configuraciones o datos de producción.
