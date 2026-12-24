# Ejecución de fianzas · Fase 10 · Entorno local

El módulo permite revisar un corte y construir escenarios en memoria. **Toda ejecución real está bloqueada en el servidor.** Esta versión carece de un mecanismo de activación y de un libro contable operativo. Reiniciar descarta la selección, los movimientos, el motivo, las comparaciones de recibos, los soportes y las reclamaciones de prueba. Recargar consulta de nuevo el corte y procesa la selección original de la URL, si existe.

La [guía de conciliación y certificación](fianzas/CONCILIACION.md) explica cómo contrastar recibos, revisar las retenciones, ensayar una aprobación y registrar una reclamación a terceros. La aprobación simulada siempre mantiene en cero el importe autorizado. El acceso a cada sección está sujeto al control del administrador central.

La [guía de validación](fianzas/VALIDACION.md) recoge el alcance de las fases, las pruebas de concurrencia aisladas y las condiciones pendientes. El **Control del corte** resume la conciliación inicial y permite descargar los grupos elegibles con sus importes en centavos. El módulo conserva los datos reales del corte separados de todas las operaciones de ensayo.

## Uso

1. Un administrador de FINSERPAY central entra por **Cartera → Ejecución de fianzas**. También puede marcar créditos en **Cartera → Resumen → Clientes que requieren gestión** o abrir un grupo por sede o vendedor en **Cartera → Detalle de mora** y elegir **EJECUTAR FIANZA · Simulación**.
2. Abrir **Conciliación del fondo** para revisar retenciones por grupo. El importe de un soporte externo puede compararse al centavo con la base inicial del mismo corte. El importe introducido se mantiene en memoria local y queda fuera del reporte, del servidor y del cálculo. Incluso si coincide, la certificación continúa pendiente.
3. En **Mora ordinaria** se puede buscar por número o ID, filtrar equipos en garantía y desplegar la verificación de cada fila. **Seleccionar elegibles** añade los elegibles del filtro actual, hasta 250 por lote. Un ID ausente o en revisión detiene el lote completo hasta corregir la selección. Las garantías abiertas o sin verificar requieren revisión operativa. La garantía de equipo por sí sola no retiene la fianza histórica ya recaudada.
4. El resumen indica el capital, los conceptos por condonar, la diferencia con el prorrateo, el saldo del fondo y el resultado. Si falta dinero, hay que reducir la selección. **Simular ejecución** muestra de nuevo los importes y pide un motivo. Evitar incluir datos personales. Al confirmar se compara la selección con un corte fresco de solo lectura. Si el acceso, los saldos o la elegibilidad cambian, o si no se puede comprobar la respuesta, el escenario queda intacto. Se puede descargar el historial antes de recargar.
5. En **Mora Fianza**, **Simular pago** admite un importe en pesos colombianos con hasta dos decimales. Un código de prueba opcional permite detectar un recibo repetido incluso en otro crédito del escenario. Al completar el capital, el crédito pasa a **Recuperado Fianza**. La simulación conserva ambos estados únicamente en esta página y muestra las restricciones a verificar. Una marca de robo se conserva en todos los estados.
6. **Descargar historial JSON** reconstruye y comprueba los movimientos locales antes de generar una copia en centavos de COP. Incluye ID del administrador, identificadores de operación, fecha local expresada en UTC, fecha de verificación del servidor para cada cobertura, créditos simulados, componentes, ajustes y saldos antes y después. El motivo queda incorporado al archivo. Evitar datos personales y custodiar el archivo como información financiera. La copia descargada sobrevive al reinicio. Es un informe de prueba editable, sin valor de certificación ni garantía de inmutabilidad.

## Origen y alcance de los valores

El corte abarca la cartera central. Los filtros de Cartera delimitan la selección inicial, sin limitar el fondo global. El servidor obtiene la hora del corte de PostgreSQL y calcula las fechas de mora en Bogotá. La sesión administrativa recibe los importes y alertas por ID de crédito, con ID, fecha, valor e indicaciones de conciliación por abono. La vista de mora incluye el número de crédito y un ordinal de cliente válido para ese corte. Los nombres, identificaciones personales, documentos firmados, observaciones y sellos permanecen en el servidor.

### Mora según el perfil

La clasificación **MORA FIANZA** y **RECUPERADO FIANZA** pertenece al administrador central. La cobertura interna retira el crédito de su indicador de mora ordinaria y lo mantiene en la cartera de recuperación de fianzas hasta el pago total del capital. Los aliados mantienen su indicador **Clientes en mora**, las mismas listas de gestión, los días de mora y las restricciones operativas aplicables. Una cobertura interna o un giro registrado de Afianzamos no elimina al cliente de esos conteos ni se considera un pago suyo. Mientras exista saldo por recuperar, el aliado sigue viendo al cliente en mora. Al completar el pago real, se aplica el cierre habitual visible para el aliado. El saldo del fondo, las condonaciones, las coberturas y los estados internos se reservan para la administración central.

- **Base simulada**. Se parte de la porción documentada de la fianza histórica que atribuye el desglose de Cartera. Quedan fuera las asignaciones estimadas y los recaudos sin clasificar. Para cada crédito se aparta su fianza documentada una vez, por prioridad de revisión de pagos, cruce de aliado o falta de soporte de firma. Se incluye la cartera al día, en mora y saldada. El simulador y la revisión de certificación parten del mismo importe prudente. Los escenarios posteriores no modifican el corte de conciliación.
- **Señales adicionales**. Se revisan las marcas del contrato. Si existe la tabla auxiliar de Comisiones, se consulta su indicador histórico de prueba sin trasladar las reglas comerciales. Si una fuente presente falla, se detiene la lectura. La garantía de equipo se consulta en el mismo corte que los pagos.
- **Capital y cargos**. Se exige una amortización original conciliable, un sello correspondiente al titular y al crédito, y saldos compatibles con los recaudos, el calendario y la evidencia de pago. Se revisan caja, aplicación de Wompi y Efecty, atribución al aliado, revisiones y excepciones. Las discrepancias de centavos, pagos en revisión, estimaciones e importaciones no conciliadas dejan el crédito en revisión. Si faltan fuentes imprescindibles se bloquea el corte completo.
- **Cargos condonables**. Se suman la fianza y el seguro de las cuotas pendientes. El interés neto corresponde al residual de las cuotas comerciales después del capital, la fianza y el seguro. Así se conserva el descuento comercial aplicado. El plan admitido actualmente carece de un concepto adicional documentado. Los otros cargos se muestran en cero y cualquier nuevo concepto deberá conciliarse de forma explícita antes de incorporarlo.
- **Mora ordinaria central**. Cartera informa un capital prorrateado. Para cada lote se presenta un ajuste igual al capital conciliado menos el prorrateado del mismo lote. Al capital comparable se le resta exactamente el capital cubierto. Así se mantiene la suma de los créditos restantes con su criterio original. El saldo contractual ordinario central disminuye en capital y cargos. El indicador de clientes en mora de los aliados conserva al cliente mientras exista saldo de recuperación.
- **Cobertura**. La tarifa de fianza del contrato y la cobertura son independientes. El débito simulado cubre el 100 % del capital conciliado. Se reconoce una sola vez como capital recuperado interno, sin recaudo, abono de cliente, caja, banco ni comunicación externa.
- **Recuperación posterior**. Cada pago reduce en igual cuantía la deuda de recuperación, incrementa el fondo y aumenta el recaudo proyectado. Se rechazan sobrepagos y una segunda cobertura incluso tras recuperar el último centavo. La suma del fondo y del capital por recuperar debe conservar la base inicial.
- **Ganancia estimada**. La fórmula de Cartera usa el saldo sano y ya excluye la mora. Con inversión, gastos y ganancia reconocida constantes, la cobertura y la condonación tienen variación cero en ese indicador. Los pagos posteriores incrementan la proyección por el importe efectivamente simulado. No se añade de nuevo el capital cubierto.
- **Porcentajes**. La cobertura divide el fondo entre el capital ordinario pendiente. Puede superar el 100 %. Si no hay capital ordinario, figura «Sin base». La recuperación es el total reintegrado dividido entre el capital ejecutado en el escenario.

## Controles del módulo

| Control | Comportamiento |
| --- | --- |
| Bloqueo de operaciones | `POST /api/fianzas/ejecutar` devuelve HTTP 423 sin procesar la solicitud ni abrir una conexión. La protección del proxy puede rechazar antes una sesión sin permiso. No hay ruta para certificar, activar ni aplicar pagos reales. |
| Verificación del lote | `POST /api/fianzas/prevalidar` admite una única lista de IDs, con JSON de hasta 4096 bytes y origen coincidente. Exige sesión personal de ADMIN central, usuario, sede y aliado activos. El resultado excluye cualquier autorización, reserva o escritura. |
| Consistencia | Cada consulta compara con los valores iniciales del escenario, incluso si ya tiene movimientos locales. Se comprueban los indicadores, los componentes, los bloqueos y los abonos de cada crédito seleccionado por ID, fecha de Bogotá, importe y señales de conciliación. La verificación debe ser al menos tan reciente como el corte. Los movimientos conservan el orden temporal. Si el reloj del navegador va atrasado se bloquea el ensayo. |
| Reintentos | Cada movimiento simulado lleva ID de operación y versión esperada del escenario. Repetir la operación con los mismos datos conserva el estado, y reutilizar el ID para otra instrucción produce error. Una operación nueva sobre una versión anterior se rechaza. |
| Trazabilidad | La suma de fondo simulado y recuperación pendiente conserva la base inicial tras retenciones. La cobertura usa el capital conciliado una sola vez y el pago posterior incrementa únicamente el recaudo proyectado y el fondo. |

La prevalidación termina antes de actualizar la simulación local. Las comprobaciones de versión y reintentos solo rigen en memoria dentro de cada escenario. Un corte nuevo no reserva dinero ni impide que otros procesos registren pagos después de la consulta. Las transacciones de escritura y los bloqueos entre usuarios forman parte de la propuesta futura.

## Límites técnicos y pruebas

La ruta dinámica `/dashboard/fianzas` se sirve desde `app/(simulacion)/dashboard/fianzas` para evitar la inicialización operativa del layout habitual. La sesión se valida con lectura sin inicializadores. La consulta vuelve a comprobar ADMIN, usuario, sede y aliado central activos dentro de una transacción `REPEATABLE READ` con `SET TRANSACTION READ ONLY`. El motor puro en `lib/fianzas-simulation.ts` trabaja con centavos enteros y se ejecuta en el navegador sin API de mutación. El módulo no invoca pagos, cobranza, bloqueos, liberación, paz y salvo ni notificaciones.

Pruebas locales con datos sintéticos y dependencias instaladas

```powershell
node --experimental-strip-types --test tests/fianzas-*.test.mjs
node tests/fianzas-browser.mjs
```

La segunda orden usa Chrome con red bloqueada. La demo en `tmp-fianzas-browser/demo.html` y sus capturas utilizan exclusivamente datos ficticios. La prueba sustituye el transporte de verificación en su propio entorno y cubre las cuatro secciones. La ruta integrada siempre exige una nueva consulta al servidor al confirmar la cobertura simulada. Las pruebas SQL usan PostgreSQL embebido en memoria. Ningún corte de las fases anteriores determina el saldo neto actual.

## Ejemplo de control

| Indicador en COP | Inicio | Tras cubrir 10 créditos de $2.000.000 |
| --- | ---: | ---: |
| Fondo simulado | $391.234.567,89 | $371.234.567,89 |
| Capital recuperado total | $500.000.000,00 | $520.000.000,00 |
| Capital en mora ordinaria | $241.234.567,89 | $221.234.567,89 |
| Cambio en el recaudo | $0,00 | $0,00 |

## Certificación y persistencia pendientes

La [propuesta de persistencia](fianzas/PERSISTENCIA.md) y el [borrador de modelos](fianzas/modelos.prisma) están separados del esquema activo y del flujo de compilación. Antes de certificar el fondo se deberá documentar la procedencia y fecha del saldo de custodia, conciliar los movimientos y los importes retenidos, resolver discrepancias y obtener la aprobación de los responsables facultados. Ninguna comparación local habilita operaciones reales.

Antes de operar con dinero real se requiere conciliar la disponibilidad, las atribuciones y las diferencias por crédito, además de validar el tratamiento contractual de las condonaciones y la recuperación. El diseño de una fase operativa deberá incluir autorización específica, libro de movimientos inmutable, clave única de ejecución por crédito, idempotencia por operación y pago, transacción con bloqueo del fondo y de los créditos, validación del saldo bajo bloqueo, historial con usuario y motivo, y revalidación completa al confirmar. Los canales de pago, los indicadores, la cobranza y la liberación del dispositivo deberán reconocer los estados persistidos y gestionar reintentos. Cualquier migración o cambio de producción requiere autorización expresa independiente.
