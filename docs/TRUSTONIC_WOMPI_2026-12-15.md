# Revisión de desbloqueos y pagos del 15 de diciembre de 2026

Rama local `codex/trustonic-wompi-20261215`, basada en `e01ba825`. La revisión de producción se hizo en solo lectura. Los cambios y las pruebas se limitaron a un entorno aislado. Este informe contiene solo resultados agregados.

## Órdenes de Android en revisión manual

La cola de desbloqueos por pago usa la respuesta actual de Trustonic para el identificador de la orden. Comprueba el estado tanto antes de enviar un desbloqueo como en cada lectura posterior.

| Estado verificado | Comportamiento de la cola | Comprobación operativa |
| --- | --- | --- |
| `Released` | Pasa a `REVIEW_REQUIRED` en la primera lectura válida. | Verificar que la liberación fue autorizada. |
| `Idle` o `Inactive` | Concede hasta tres intentos totales por orden. Si continúa inactivo al llegar al límite, pasa a `REVIEW_REQUIRED`. | Revisar activación y última conexión en Trustonic. |
| Fallo temporal, equipo distinto en la respuesta o estado ambiguo | Conserva el reintento con espera progresiva. | Validar la nueva respuesta antes de decidir. |

El límite utiliza el contador persistente de la orden, incluidos los intentos anteriores a la corrección. Si se obtiene un estado inactivo desde el tercer intento, se interrumpe el ciclo aunque haya una transición a `Ready For Use`. Una transición pendiente por sí sola nunca confirma el desbloqueo. Si el equipo se activa a tiempo, la cola vuelve a validar el pago y el crédito antes de confirmar.

Las órdenes en revisión conservan la respuesta y el motivo en la tabla existente. No se modifica el estado del crédito ni se registra un desbloqueo por esta decisión. La fecha anterior de reintento queda sin efecto. Los avisos repetidos, la recuperación de Wompi y las respuestas de intentos vencidos no reabren la orden. Un abono nuevo puede generar su propia orden. Esta regla se limita a la cola por pago y conserva las verificaciones independientes de mora.

El resumen del lote contabiliza `reviewRequired`. La API de pagos manuales informa de la revisión cuando se detecta al finalizar el crédito. Para localizar las órdenes, el personal autorizado puede consultar estos campos sin exportar la respuesta del proveedor.

```sql
SELECT "id", "creditoId", "source", "attempts", "lastAttemptAt", "lastError"
FROM "DeviceUnlockCommand"
WHERE "status" = 'REVIEW_REQUIRED'
ORDER BY "lastAttemptAt" DESC;
```

### Comprobación aislada de la corrección

Pasaron 317 pruebas automatizadas sin omisiones, incluidas las nueve regresiones nuevas. Para reproducir esta batería se añade `tests/mass-credit-manual-payoff.test.mjs` al comando de la segunda auditoría. Los 26 escenarios de auditoría conservaron sus resultados. En nueve recorridos locales desde el aviso de Wompi, cada pago produjo un solo abono y un solo movimiento de caja pese a las repeticiones.

En la simulación mixta se procesaron 1.012 órdenes ficticias en 55 lotes. Se excluyeron de Trustonic 1.009 órdenes de iPhone, los dos Android con muchos intentos quedaron en revisión y el Android de control se desbloqueó una sola vez. Tres ejecuciones adicionales no retomaron órdenes. Las pruebas usaron PostgreSQL en memoria para la cola y proveedores simulados. Los dos casos reales siguen sin intervención.

La publicación queda pendiente de la prueba integral con un receptor HTTPS aislado para los eventos de Wompi en modo de pruebas y un Android de ensayo en una cuenta de pruebas de Trustonic.

## Actualización tras las verificaciones nocturnas

El responsable confirmó que los iPhone están enrolados en Padlock y que Kaiowa está en desuso. La rama elimina el reenvío histórico, incluso si permanece configurada la variable anterior. La única entrega externa de eventos de Wompi es la de CONECTAMOS. Las referencias verificadas sin destino generan un aviso con la huella de la transacción para revisión manual. La [guía de despliegue](../DEPLOYMENT-RAILWAY.md) explica cómo identificar esos avisos.

El proceso de desbloqueos comprueba antes de tomar el lote si una orden debe esperar a otra del mismo crédito o equipo. Vuelve a comprobarlo al reservar la orden bajo bloqueo. La prueba de regresión usa 20 pares de órdenes con fechas de reintento invertidas. El primer ciclo procesa 20, el segundo procesa las 20 restantes y el tercero encuentra la cola vacía.

La batería indicada abajo pasó con 302 pruebas. Se repitieron 26 escenarios de auditoría y cinco recorridos locales de pago con proveedores simulados. En la prueba con 1.007 órdenes ficticias de iPhone y fechas de reintento desordenadas, la cola completó el cierre técnico en 52 lotes sin consultar al proveedor, confirmar desbloqueos ni modificar créditos. Los resultados anteriores se conservan como antecedentes.

## Resultado de la segunda auditoría aislada

Esta sección actualiza la revisión inicial del mismo día. El equipo de desarrollo puede repetir la batería en el árbol aislado con dependencias instaladas, sin secretos de proveedores ni acceso a la base real.

- Las notificaciones de Wompi se validan antes de elegir el destinatario. Cuando la firma no incluye la referencia se comprueba por ID. Los datos inconsistentes y la falta de respuesta impiden el envío.
- Una transacción nueva sobre una referencia ya utilizada requiere comprobar en Wompi los intentos anteriores y la aprobación. La sustitución de un intento fallido comprueba el estado guardado, el importe y la moneda. Las aprobaciones múltiples quedan para revisión. La conciliación programada revisa hasta cinco fallos de las últimas 24 horas por ejecución, aparte del lote de pendientes.
- La tarea de mora y las excepciones excluyen los iPhone. Un resultado solo se considera confirmado si la consulta identifica el equipo y su estado coincide, sin transiciones pendientes. Si falla la confirmación, se conserva el estado local para una nueva comprobación.
- La cola verifica el abono de origen antes de consultar, antes de enviar y antes de guardar el resultado. La recuperación de Wompi exige aprobación y un abono vigente con el mismo crédito e importe. Se coordinan las órdenes simultáneas del mismo equipo y se evitan reasignaciones desde una identidad vacía.

Se aprobaron 299 pruebas seleccionadas y se repitieron los 26 escenarios adicionales de la auditoría con dependencias simuladas. Compilación y análisis estático correctos. El informe financiero se conserva fuera de Git. Los resultados de la primera revisión quedan a continuación como antecedente.

```powershell
$env:NODE_ENV = 'test'
$env:FINSERPAY_INTERNAL_CRON = 'false'
$env:DATABASE_URL = 'postgresql://codex:codex@127.0.0.1:1/finserpay_aislado'
node --experimental-strip-types --test --test-concurrency=2 tests/mora-exception-sync-race.test.mjs tests/device-unlock-queue.test.mjs tests/wompi*.test.mjs tests/efecty-early-payoff-processing.test.mjs tests/credit-principal-payment-consumers.test.mjs tests/credit-partial-payment-api.test.mjs tests/internal-cron-schedule.test.mjs tests/payment-next-date-after-payment.test.mjs tests/ally-sales-equality.test.mjs tests/equality-console-ui.test.mjs tests/mora-exception-equality-timeout.test.mjs tests/mora-exception-device-routes.test.mjs tests/mora-exception-api.test.mjs tests/ally-payments-core.test.mjs
```

## Revisión inicial

### Qué se pudo comprobar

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

El proceso periódico estaba activo en la versión de producción observada en modo de solo lectura. El responsable dio por cerrado el punto de enrolamiento en Padlock. La comprobación física de los equipos queda fuera de este cierre.

Sigue pendiente la prueba integral con Wompi y Trustonic en los entornos de prueba de los proveedores. Comprobar el abono, el ingreso en caja y la orden de Android, incluida la consulta posterior y el reenvío del mismo aviso. Una publicación requiere autorización expresa. Esta revisión no cambió la configuración ni los datos de producción.
