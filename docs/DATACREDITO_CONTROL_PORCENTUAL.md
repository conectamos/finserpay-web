# Control porcentual de consultas a DataCrédito

**Estado de entrega** · Desarrollo y pruebas locales. La publicación, el despliegue nocturno y cualquier activación requieren autorización expresa por separado. No hay una tarea programada.

## Operación por aliado

En el administrador central, abrir **Aliados → detalle del aliado → Control de consultas DataCrédito**. Sin registro de configuración, el filtro está inactivo y el selector indica 100 %. La operación habitual permanece disponible para aliados nuevos y existentes.

- Un administrador central puede ajustar el porcentaje entero entre 0 y 100, indicar el motivo y confirmar. El 0 % activo exige una confirmación adicional en la petición. **Restablecer operación normal** desactiva el filtro y conserva el porcentaje elegido. El panel permite guardar y restablecer sin ingresar ni enviar una tarifa.
- La API privada `/api/creditos/datacredito/admin/control-consultas/[allyId]` comprueba la sesión en cada GET y PATCH. Valida el aliado y registra el actor desde el servidor. Cada escritura utiliza versión esperada y un identificador de operación. Ante un conflicto 409, recargar y revisar la revisión vigente.
- El aliado y la sede se obtienen del borrador y del acceso autorizado. La creación de la solicitud de precalificación y la captura de la versión se confirman en la misma transacción. Una activación posterior no cambia los borradores anteriores, incluidos los creados antes de instalar el control.

La configuración se lee bajo el mismo bloqueo del aliado que usa administración. El servidor conserva en `CreditoBorrador.percentageContext` una copia de la política al crear la solicitud. Ese campo queda fuera del contenido enviado al cliente. Sin configuración, con el filtro apagado o bajo pausa al ingresar, se utilizan las escrituras habituales del borrador y la evaluación. La fábrica omite las escrituras de decisiones e intentos porcentuales y el disparador adicional de finalización. Sigue necesitando el esquema instalado, la lectura de la política y la comprobación de rechazos vigentes. Si la política no puede determinarse, la operación se detiene antes de enviar.

Para una solicitud creada con el filtro activo se valida la decisión y la disponibilidad del índice de intentos pendientes y del disparador de finalización antes de autorizar la reserva. La pausa posterior de una solicitud que ya tenía control activo conserva la trazabilidad de esa solicitud.

## Qué consume una posición

La reserva de evaluación conserva las verificaciones de identidad, consentimiento, autorización, consultas vigentes, evaluaciones en curso, límites de frecuencia y cupos de aliado y sede. Solo una solicitud elegible que requiere una consulta nueva participa del reparto. Una evaluación reutilizada evita la llamada, incluso al 0 %. Una solicitud bloqueada por cupos puede esperar sin avanzar la secuencia.

El contador pertenece al aliado y a la versión de secuencia. El orden corresponde al de reserva bajo bloqueo en PostgreSQL. La posición n se autoriza si `ceil(n × porcentaje / 100)` supera el acumulado de la posición anterior. Al 50 % alterna desde la primera consulta. Al 75 % permite tres y rechaza una. Se calcula por ciclos de 100 con posición bigint.

- Cambiar el porcentaje, activar o desactivar abre una nueva versión de secuencia. La primera posición activa es 1. Cambiar solo la tarifa incrementa la revisión administrativa y mantiene el contador. Medianoche, reinicios y despliegues conservan la posición. Las solicitudes anteriores continúan con su versión original.
- La decisión, el avance y, según corresponda, el cierre o la reserva de cupos y evaluación se confirman juntos antes del envío. Un fallo transaccional revierte el conjunto. Un error posterior a la reserva conserva la decisión. El porcentaje asignado puede diferir del porcentaje de consultas confirmadas.
- Un rechazo cierra el borrador en el paso uno como `CERRADO / RECHAZADA`, con origen FINSER y motivo interno `FINSER_PERCENTAGE_REJECTION`. Se responde **RECHAZADO**. Quedan sin evaluación, puntaje, historia del proveedor, consumo de cupo ni envío facturable.
- En el muro, el detalle de una solicitud **Rechazada** muestra **Solicitud cerrada** y omite la fecha de desistimiento automático. Las fechas de solicitud y última actualización siguen visibles.
- El mismo ID conserva el rechazo. Un intento de crear otra solicitud para el mismo aliado, ambiente y huella HMAC de documento durante los 15 días posteriores al rechazo devuelve la decisión anterior. Esta ventana sigue la vigencia de los borradores y debe validarse antes de activar. Mantener estable la clave de huellas durante ese período o planificar su rotación con compatibilidad.
- Tras un fallo local previo al envío cabe reintentar bajo las reglas vigentes. Si el resultado es ambiguo, conciliar antes de autorizar cualquier reintento operativo. Las autorizaciones de TX06, de TX07 con vigencia cerrada y de resultado ambiguo conservan la posición y generan un intento trazable. Una caída entre el despacho y la confirmación impide deducir la facturación únicamente del estado local.

## Autorización de una consulta individual

En **Aliados → detalle del aliado → Control de consultas DataCrédito**, la
administración central puede buscar una cédula y autorizar de manera expresa una
nueva consulta cuando existe un rechazo porcentual vigente sin evaluación.
Debe verificar la solicitud rechazada e indicar el motivo de la autorización.
Se conserva la decisión original para auditoría.

La autorización aplica al documento, al aliado y al ambiente de proveedor de la
solicitud rechazada, una única vez y dentro de la vigencia original del rechazo.
El asesor debe iniciar una nueva solicitud con el consentimiento del titular.
La autorización permite superar el reparto porcentual de esa consulta. Los
controles normales de identidad, consentimiento, cupos, reutilización y
disponibilidad del proveedor siguen vigentes; la decisión financiera continúa
a cargo de las reglas de precalificación aplicables.

Se vincula la autorización a la nueva solicitud, se registra su uso al reservar
la evaluación y se conserva su trazabilidad. Una vez reservada, la autorización
queda utilizada incluso si se produce un fallo antes del envío al proveedor.
Este control no concede automáticamente otro intento. La consulta individual no avanza
la secuencia porcentual y puede generar un consumo cuando el proveedor confirma
la respuesta. El reporte conserva el rechazo original y registra por separado
la operación posterior y sus resultados.

## Auditoría y tablero

Los registros nuevos se agrupan por aliado, ambiente y fecha de recepción de la solicitud, desde el inicio del primer día hasta el inicio del día siguiente al último en Bogotá. No se reconstruyen eventos históricos. El tablero de precalificación se calcula por separado de los indicadores de cartera, FPD 3, 7 y 15 y de las aprobaciones históricas.

| Registro | Evidencia |
| --- | --- |
| `DataCreditoPercentageControl` | Preferencias, tarifa unitaria COP y revisión vigente por aliado |
| `DataCreditoPercentageControlAudit` | Cambio administrativo, fecha, actor, motivo, valores anterior y nuevo, identificador único |
| `DataCreditoPercentageSequence` | Última posición por aliado y versión de secuencia |
| `CreditoBorrador` y `DataCreditoAssessment` | Copia privada de la política y plazo, vínculo con la solicitud, tarifa de la reserva y marca de seguimiento. En modo inactivo el tablero utiliza el estado y la evidencia de la evaluación original |
| `DataCreditoPercentageDecision` | Con control activo al ingresar, solicitud, aliado, sede, usuario, asesor, actor, ambiente, huella, configuración capturada, posición, motivos, fechas y resultado de precalificación |
| `DataCreditoPercentageAttempt` | Evaluación, reserva, primer envío, confirmación, finalización, resultado, motivo y tarifa en cada intento |
| `DataCreditoPercentageAuthorization` | Rechazo original, documento mediante huella, aliado, ambiente, administrador, motivo, vigencia y solicitud y evaluación posteriores, si se reservan |

Las decisiones `WAITING` aún no han consumido posición. `REUSED` indica una evaluación existente. `BYPASS` se calcula en el informe para reservas de solicitudes inactivas. Solo se escribe como decisión si la solicitud entró con control activo y se suspendió el reparto antes de asignar la posición. `QUERY` y `REJECT` son los dos resultados del reparto activo.

| Indicador | Cálculo |
| --- | --- |
| Recibidas y elegibles | Borradores registrados y subconjunto con decisión QUERY, REJECT o BYPASS |
| Enviadas | Solicitudes únicas con marca de despacho bajo control activo. En modo inactivo se infiere el envío de la duración, el estado o código del proveedor o la decisión crediticia guardada. Un envío interrumpido sin evidencia persistida requiere conciliación |
| Consultas confirmadas | Intentos con respuesta ACCEPTED y código de transacción, incluso si la precalificación queda sin evaluar |
| Consulta efectiva | Solicitudes con al menos una confirmación divididas entre las elegibles |
| Aprobación general | Aprobadas divididas entre recibidas |
| Aprobación sobre evaluadas | Aprobadas divididas entre aprobadas más rechazadas por evaluación, incluidas las decisiones crediticias reutilizadas |
| Costo y ahorro | Suma de tarifas de intentos confirmados y suma de tarifas de rechazos internos, respectivamente |

La configuración del porcentaje conserva cualquier tarifa registrada. El tablero muestra cada importe solo si hay operaciones de ese tipo y todas cuentan con una tarifa. Cada intento conserva la tarifa vigente al reservar y cada rechazo la vigente al decidir. Los cambios posteriores no recalculan importes anteriores. Conciliar con el proveedor los envíos inciertos y los códigos cobrables antes de usar los importes para contabilidad. Los denominadores vacíos se muestran con un guion.

## Conservación de la evidencia

La tarea existente de depuración borra en la misma transacción los intentos vinculados a evaluaciones vencidas y, al agotarse los intentos vigentes, la decisión con su huella y el contexto adicional del borrador. Las decisiones sin evaluación, incluidos los rechazos internos, vencen según `DATACREDITO_RETENTION_DAYS` capturado al ingreso, con 90 días por defecto y un intervalo de 15 a 730. Se cuenta desde la decisión o, si sigue pendiente, desde la recepción. Los intentos huérfanos se depuran por antigüedad. El proceso conserva los contadores por aliado y versión, el historial administrativo y el borrador comercial según su propio ciclo de vida.

Las autorizaciones individuales conservan su registro a partir de la fecha de
autorización, según el plazo de retención aplicable. Al vincular la solicitud y
reservar la evaluación, conservan la mayor de las fechas de retención de esos
registros, sin extender la vigencia de los 15 días para autorizar una consulta.
La depuración elimina el registro y su huella una vez alcanzado ese plazo.

El tablero porcentual refleja la evidencia aún conservada. Un período anterior al plazo puede mostrar totales parciales tras la depuración. Las posiciones ya depuradas no se reasignan. Confirmar el plazo con el responsable de la política de reclamaciones antes de activar aliados.

## Pruebas en entorno aislado

Usar una copia sin archivos de entorno productivos, con datos sintéticos, sin credenciales de proveedor, sin cron y con la integración externa deshabilitada. Requiere dependencias del proyecto, Node compatible y PostgreSQL local para la prueba nativa. En PowerShell, se pueden ejecutar las siguientes verificaciones dentro de esa copia.

```powershell
$env:DATABASE_URL='postgresql://isolated:isolated@127.0.0.1:1/finserpay_offline'
$env:DATACREDITO_QUERY_ENABLED='false'
$env:FINSERPAY_INTERNAL_CRON='false'
$env:NEXT_TELEMETRY_DISABLED='1'
node --experimental-strip-types --test tests/datacredito-percentage-control.test.mjs tests/datacredito-evaluation-security.test.mjs tests/solicitudes-operation-date.test.mjs tests/solicitudes-wall.test.mjs
$env:DATACREDITO_PERCENTAGE_NATIVE='1'
node --experimental-strip-types --test tests/datacredito-percentage-postgres.test.mjs
npm.cmd run build
```

La prueba nativa inicia su propio clúster temporal en 127.0.0.1, ensaya la actualización completa dos veces con una evaluación sintética anterior, valida el bloque nuevo sobre un esquema mínimo, reinicia PostgreSQL y lo detiene al terminar. Usa PostgreSQL 18 de Windows o la ruta local de binarios en `DATACREDITO_BRANCH_NATIVE_PG_BIN`. Verificar 10 y 10 en veinte solicitudes concurrentes al 50 %, 75 y 25 en cien al 75 %, un único avance frente a duplicados, independencia, cambio en curso, reversión transaccional, auditoría y pausa global. Complementar con regresión de DataCrédito simulado, solicitudes, FirmaSeguro, cupos, permisos y cartera.

## Ventana nocturna propuesta

Cuando la publicación general está limitada por las autorizaciones de
reclamaciones y de revisión AUCO, preparar exclusivamente este esquema con
`FINSER_PERCENTAGE_AUTHORIZATION_PREDEPLOY_COMMIT`, establecido en el SHA
completo de la revisión que se va a publicar en `finserpay-web`. Este modo
verifica en solo lectura los permisos y esquemas administrativos existentes,
aplica en una transacción únicamente el bloque porcentual de DataCrédito y
comprueba el catálogo resultante. Conserva los indicadores anteriores y evita
los demás procedimientos de predeploy. El SHA debe corresponder a la revisión
autorizada; cualquier publicación posterior requiere revisar el indicador de
acuerdo con su alcance.

**Antes de autorizar**

1. Comparar la revisión que está en servicio con el cambio revisado, identificar la imagen estable previa y el responsable de reversión. Ensayar la versión anterior y la nueva en un entorno separado con esquema representativo y datos anonimizados. Probar restauración y medir tiempos de bloqueos.
2. Validar la política de rechazo interno, el plazo de reintento, la atención de reclamaciones y el contrato de consultas. Mantener la activación como una decisión posterior y exclusiva del administrador central.
3. Confirmar una ventana sin actividad con operaciones. Revisar tráfico, solicitudes PENDING, borradores recién modificados, operaciones de firma, Veriff, entregas, cierres y tareas programadas. Distinguir borradores inactivos de procesos en ejecución. Si hay actividad o dudas, aplazar sin cancelar operaciones.
4. Tras autorización, obtener respaldo consistente, registrar el punto de recuperación, comprobar su disponibilidad y confirmar el procedimiento de restauración en una instancia separada. Conservar el estado inicial de cupos, errores, latencia y bloqueos para comparar.

Consultas de diagnóstico de solo lectura para el operador autorizado durante la ventana.

```sql
SELECT count(*) AS pendientes, min("createdAt") AS primera
FROM "DataCreditoAssessment" WHERE status='PENDING';

SELECT estado, "currentStep", count(*) AS borradores, max("updatedAt") AS ultimo_cambio
FROM "CreditoBorrador" WHERE estado='ABIERTO'
GROUP BY estado, "currentStep";
```

**Despliegue sujeto a autorización**

1. Mantener desactivadas todas las configuraciones. Como barrera adicional durante la publicación se puede usar `DATACREDITO_PERCENTAGE_PAUSED=true` en todas las instancias. No cambiar la habilitación original del proveedor.
2. Ejecutar el flujo existente de predespliegue una sola vez. `scripts/railway-predeploy.mjs` invoca `scripts/ensure-datacredito-schema.mjs` y `scripts/setup-datacredito.sql` antes de preparar solicitudes. El bloque nuevo es aditivo, crea cinco tablas, índices y disparadores e incorpora tres columnas opcionales a las evaluaciones y una a los borradores. La preparación de solicitudes añade también esta última si el borrador se crea después. No insertar configuraciones ni actualizar solicitudes históricas. El SQL compartido también contiene mantenimiento previo de evaluaciones e índices. Ensayar el archivo completo en la copia representativa y respetar los límites existentes de bloqueo de 10 s y sentencia de 120 s. Si falla, detener la publicación y revisar antes de repetir.
3. Verificar objetos y configuraciones. Publicar la aplicación compatible con el esquema ya disponible. Esperar a que todas las instancias ejecuten la misma versión y a que `/api/health` responda satisfactoriamente. No activar aliados durante el cambio.
4. Confirmar acceso exclusivo de administración central mediante lecturas. Revisar el panel, el muro de solicitudes, la recuperación de borradores y los indicadores históricos. Hacer las pruebas que disparan consultas exclusivamente con simulación en el entorno aislado.
5. Al reabrir la operación, comparar latencias, conexiones, bloqueos, errores 409, 429 y 5xx, tiempos de espera, pendientes, cupos y envíos ambiguos con la línea de base. Seguir el primer ciclo operativo completo. Escalar cualquier rechazo inesperado o diferencia de cupos.

Comprobaciones posteriores de solo lectura. Los tres recuentos de anomalías deben ser cero en la instalación inicial.

```sql
SELECT count(*) AS activos FROM "DataCreditoPercentageControl" WHERE enabled;

SELECT count(*) AS rechazos_con_consulta
FROM "DataCreditoPercentageDecision" p
WHERE p.decision='REJECT' AND (p."assessmentId" IS NOT NULL OR EXISTS (
  SELECT 1 FROM "DataCreditoPercentageAttempt" t WHERE t."solicitudId"=p."solicitudId"
));

SELECT count(*) AS discrepancias
FROM "DataCreditoPercentageDecision" p
LEFT JOIN "DataCreditoPercentageSequence" s
  ON p."allyId"=s."allyId" AND p."sequenceVersion"=s."sequenceVersion"
WHERE p.position IS NOT NULL AND (s.position IS NULL OR p.position > s.position);
```

## Reversión inmediata

- **Un aliado** · Restablecer la operación normal y verificar la nueva revisión. Se respetan las solicitudes creadas con una revisión anterior.
- **Todos los aliados** · Ante un rechazo indebido, una discrepancia, fallos de reserva o degradación sostenida, suspender la asignación porcentual con `DATACREDITO_PERCENTAGE_PAUSED=true` en todas las instancias bajo la autorización operativa correspondiente. Comprobar que la pausa está vigente en cada instancia. Conserva decisiones, posiciones e intentos. No habilita ni deshabilita la integración de DataCrédito.
- **Reversión de versión** · Si no hubo activaciones ni decisiones internas, volver a la imagen estable anterior dejando el esquema aditivo intacto. Si existen rechazos o reintentos pendientes, mantener una versión compatible con su lectura y bloqueo, con la pausa aplicada. Una versión anterior al control no puede garantizar esa protección. Conciliar operaciones en curso antes de retirar la versión compatible.
- Comprobar salud, lectura, cupos y errores de nuevo. Preservar auditoría y evidencias. Evitar eliminar tablas o restaurar la base sobre operaciones nuevas. Si hay daño de datos, recuperar primero en una instancia separada y reconciliar los movimientos posteriores con autorización específica.
