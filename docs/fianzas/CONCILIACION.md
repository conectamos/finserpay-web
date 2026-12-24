# Conciliación histórica y certificación · Simulación local

## Alcance

El administrador central puede estudiar un corte, comparar recibos y ensayar una revisión de soportes desde **Cartera → Ejecución de fianzas**. Las cuatro secciones mantienen su estado en memoria al cambiar de vista. **Reiniciar** borra los ensayos con confirmación. Recargar descarta los datos locales. Los informes descargados permanecen en el equipo y deben custodiarse como información financiera.

La ruta de ejecución devuelve HTTP 423 de forma incondicional. El administrador no dispone de controles de activación. Los informes son editables y no constituyen certificados. El importe autorizado para operaciones reales es siempre cero.

## Conciliación histórica

El cálculo parte de los abonos de créditos incluidos en la cartera, con sus calendarios, revisiones y evidencias de distribución. El control vuelve a sumar por crédito los importes recibidos, las porciones documentadas y estimadas y las retenciones. Rechaza ID duplicados, importes inseguros, saldos inconsistentes y diferencias de un centavo en esas sumas. Los abonos activos de créditos anulados o cancelados figuran por separado. Se debe localizar su devolución, traslado o compensación individual.

| Partida | Tratamiento en el corte |
| --- | --- |
| Fianza documentada | Se parte de la porción asignada mediante el desglose financiero. Requiere contraste con los soportes de custodia. |
| Fianza estimada | Se excluye, con desglose por ausencia de tabla, cuota parcial, plan revisado y otras causas. |
| Pagos | Las alertas de fecha, caja, origen, pago electrónico, prueba o duplicidad retienen la fianza documentada del crédito. |
| Aliados | Un abono sin cruce confirmado retiene la fianza documentada si el crédito no se retuvo ya por pago. Se separan los abonos anteriores al 1 de septiembre de 2026 y los posteriores, incluido ese día en Bogotá. |
| Firma | Si no hay retención anterior, se aparta la fianza documentada cuando faltan las aceptaciones de contrato y pagaré o el documento final activo al corte. La presencia del registro no valida el contenido del documento. |
| Redondeos | Para diferencias de componentes en mora se prueban sumas de importes a seis decimales y redondeo final. El resultado es diagnóstico. Se conserva el impedimento original para el lote. |

**Base prudente = fianza documentada − revisión de pagos − cruce de aliados − falta de soporte.** Solo se resta una retención por crédito. Los importes completos de abonos con aliados también se presentan para cotejo, sin volver a restarlos. Una alerta de dispositivo indica el estado registrado localmente. El módulo no consulta al proveedor ni ordena bloqueos o liberaciones.

### Comparar recibos

En **Comparar recibos** pega hasta 2.000 filas por lote, separadas por saltos de línea, sin encabezado y con tabulaciones o punto y coma. La comparación también se puede iniciar desde **Ver detalle**, donde solo se admite el crédito abierto. Escribe los importes en pesos sin separadores de miles, con coma o punto decimal y hasta dos decimales. No incluyas nombres, identificaciones personales ni datos bancarios.

| Posición | Campo |
| --- | --- |
| 1–3 | ID interno de crédito, ID de abono y fecha en Bogotá con formato AAAA-MM-DD |
| 4 | Referencia única de recibo |
| 5–9 | Capital, interés, fianza, seguro, otros |
| 10–11 | Opcionales y solo para abonos de aliado pendientes. Referencia de liquidación e importe que corresponde a ese abono |

En la demo local, este recibo ficticio coincide con el abono 51 del crédito 21.

```text
21;51;2026-09-01;REC-51;50000;10000;35000;5000;0
```

Para probar una discrepancia de un centavo, deshaz el último lote y cambia los importes de fianza y seguro a `35000,01;4999,99`. Se conserva el importe del abono y aparece una diferencia respecto a la fianza del corte.

- La suma de los cinco conceptos debe coincidir con el abono. El ID de crédito, la fecha y el ID de abono se verifican en el mismo corte.
- Una fila inválida descarta todo el lote. Repetir un recibo idéntico no lo duplica. Un importe distinto para el mismo abono exige deshacer el lote previo.
- El módulo compara la fianza de los recibos contra la suma documentada y estimada solo al completar todos los abonos del crédito. Las comparaciones parciales y las diferencias impiden preparar la revisión.
- Agregar o deshacer recibos invalida la preparación y la aprobación previas. El informe de conciliación JSON incluye el detalle del corte y los recibos de comparación en centavos. Las referencias no prueban un cruce pagado ni liberan importes.

### Cruce por lotes con una hoja de cálculo

En **Conciliación histórica**, selecciona el filtro deseado, abre **Comparar recibos** y despliega **Plantilla para Excel**. La plantilla incluye como máximo 2.000 abonos pendientes del filtro, incluso si están en otras páginas. Desde el detalle de un crédito se limita a ese crédito. Se omiten abonos sin fecha o valor válido y se muestra cuántos requieren revisión.

1. Copia la plantilla en una hoja de acceso restringido. Pega como texto y conserva el encabezado y las cuatro primeras columnas con los ID, la fecha de Bogotá y el valor en COP.
2. Completa la referencia anónima y los cinco importes con la información del recibo, sin separadores de miles. Escribe cero en los conceptos ausentes. Para un cruce de aliado, completa las dos últimas columnas con la referencia y su importe. No suministres documentos, cuentas, nombres ni datos de contacto.
3. Copia el bloque completo con encabezado y pégalo en **Recibos al corte**. Una fila incorrecta descarta el nuevo lote completo. El detalle señala la fila que se debe corregir. Un reintento idéntico conserva la comparación.
4. Revisa el progreso, los abonos pendientes y las diferencias por crédito. Una comparación completa solo contrasta los importes ingresados. El control conserva las retenciones y la exclusión de las estimaciones.

## Certificación

1. Clasifica la titularidad. Los recursos de terceros o por determinar quedan fuera de la aprobación interna. Para un saldo mixto, separa primero el importe propio respaldado.
2. Registra la fecha de Bogotá y el saldo de custodia correspondiente al instante del corte. Una fecha diferente, una diferencia de un centavo o una base sin saldo impiden preparar la revisión.
3. Añade referencias anónimas al convenio, la titularidad, la custodia, los giros y liquidaciones, el desglose de comisión e IVA, la facultad de cobro y la distribución de recuperaciones. Si existen estimaciones o retenciones, documenta también su segregación.
4. Usa **Preparar revisión** y **Simular aprobación**. El mismo administrador realiza ambas etapas en esta versión local. La confirmación registra el actor y las fechas del ensayo. Cualquier edición invalida la revisión. La descarga JSON está disponible también para borradores con pendientes.

La aplicación comprueba importes, fecha y formato de referencias. No recibe los archivos originales ni verifica firmas, titularidad o custodia de forma independiente. Los soportes del ensayo se limitan a códigos introducidos en memoria. Una certificación operativa requeriría evidencia validada, autorizaciones efectivas y trazabilidad persistente.

## Reclamaciones

Este ensayo representa una garantía externa, independiente de la simulación de cobertura interna. Las cifras de ambos escenarios nunca se suman. El mismo crédito puede estudiarse en ambos para comparar alternativas.

- Selecciona un crédito elegible. Marca los soportes de registro, aceptación, pagaré y estado de cuenta. La solicitud se limita al capital conciliado del crédito.
- Simula el reconocimiento total o parcial, o el rechazo. Un rechazo cierra el expediente de prueba. El reconocimiento registra una respuesta, sin asumir que ya se recibió el dinero.
- Registra pagos del garante hasta el monto reconocido. Para ensayar el recobro, acredita la titularidad del garante y, si recauda FINSER PAY, también el mandato. El acumulado de recobros se limita a lo efectivamente pagado en ese ensayo.
- Cada movimiento exige una referencia única y confirmación. El historial conserva el administrador y las cifras de la operación en memoria. No se envía ninguna radicación ni se aplica la recuperación al fondo propio.

## Registro local de reclamaciones en Cartera

El lote conserva los créditos del detalle del Excel y las cifras del corte de origen. Comprueba los folios FC contra el número de crédito documentado. Los importes vencido y pendiente provienen del Excel. El importe reclamado se ingresa cuando exista radicado y soporte por crédito.

Desde este directorio de trabajo, abre el registro en el equipo local.

```powershell
node scripts/fianzas-reclamaciones-local.mjs
```

En el navegador abre **Cartera → Reclamaciones** en `http://127.0.0.1:4317/dashboard/cartera`. Este visor carga el mismo componente de Cartera y conserva el registro al recargar y volver a abrir. Inicia un servidor de loopback independiente de Next.js, Prisma y sus tareas de fondo. El actor de la bitácora corresponde a la cuenta del equipo. La integración en una instalación de desarrollo de Next ya existente requiere que se limite a `127.0.0.1`, use una base de datos local, tenga `FINSER_LOCAL_CLAIMS=1` y compruebe una sesión de administrador central.

La semilla y la bitácora se guardan en `tmp/reclamaciones-afianzamos/`, fuera de Git y de los paquetes de despliegue. Conserva ambos archivos en el equipo. La inicialización reutiliza un registro existente y rechaza un historial inconsistente. Los cambios requieren la versión vigente. Si el proceso se interrumpe durante una escritura y queda un archivo `registry.lock`, comprueba primero que se haya detenido la instancia antes de retirar ese archivo de bloqueo.

1. Mantén los créditos seleccionados en **Pendiente de radicación** hasta que el responsable entregue el radicado de Afianzamos.
2. Registra radicado, fecha, referencia del soporte e importe solicitado para cada crédito incluido. Puedes gestionar subconjuntos con una referencia común.
3. Registra la respuesta con el monto reconocido o cero cuando el garante rechace un crédito. Registra cada giro por su referencia única e indica la parte recibida por crédito.

Estos registros documentan el seguimiento. El registro de un giro conserva su evidencia local y queda fuera de caja, bancos, pagos del cliente y cobertura interna. El registro está disponible localmente mientras la ruta de ejecución continúa bloqueada.

### Preparación de la persistencia

El repositorio `lib/fianza-registry-postgres.ts` permite ensayar la carga de un lote con su historial original, la asociación de cada folio con un ID único de Cartera y el registro de nuevos eventos mediante transacciones. La importación conserva el actor y la fecha de cada entrada local y guarda por separado el administrador que la incorpora a PostgreSQL.

Cada cambio comprueba el administrador central vigente dentro de la transacción, la versión del lote y una clave de idempotencia. La bitácora valida que el estado sea reproducible. Una referencia de giro duplicada y un cambio incompatible con la versión se rechazan. Los cortes históricos de Cartera se conservan como evidencia independiente del estado de radicación.

El archivo [reclamaciones-schema.sql](reclamaciones-schema.sql) es un borrador de ensayo. Está fuera de Prisma y del directorio de migraciones. Las pruebas usan PostgreSQL aislado con tablas sintéticas. Una futura integración deberá vincular la identidad canónica a `Credito.id` con una clave foránea y configurar los privilegios del usuario de la aplicación para impedir modificaciones de la bitácora.

El visor de archivos conserva su funcionamiento. La ruta integrada admite la opción de ensayo `FINSER_LOCAL_CLAIMS_STORAGE=postgres` en un entorno de desarrollo aislado con base de datos local, `FINSER_LOCAL_CLAIMS=1`, `FINSER_LOCAL_CLAIMS_BATCH_ID` y `FINSER_LOCAL_CLAIMS_ORIGIN` explícitos. Una configuración inválida bloquea esta opción. No se inicializan tablas desde la página ni desde el API. El handler preparado exige una sesión nominal y una clave de idempotencia para guardar cambios.

El modo producción sigue deshabilitado. Para abrir el registro administrativo se necesita validar la conexión y el flujo de sesión en preproducción y recibir autorización para la migración y el despliegue. Esta preparación mantiene la ejecución financiera y los canales de pago fuera del registro administrativo.

Pruebas locales del registro y su preparación persistente

```powershell
node --experimental-strip-types --test tests/fianza-registry*.test.mjs
node tests/fianza-registry-browser.mjs
```

## Reproducción local

La demo autónoma está en `tmp-fianzas-browser/demo.html`. Emplea datos ficticios, sustituye únicamente el transporte de prevalidación en la prueba y bloquea solicitudes de red. El saldo prudente ficticio es $391.234.567,89 al 20 de diciembre de 2026. En la sección de certificación se puede probar con referencias como `DOC-001` hasta `DOC-007`.

La [guía general](../EJECUCION_FIANZAS.md) contiene las órdenes de prueba. El diseño de [persistencia futura](PERSISTENCIA.md) permanece separado de Prisma. Antes de cualquier operación real se requieren el convenio vigente y sus anexos, la conciliación de custodia y giros al mismo corte, el tratamiento de los derechos de cobro y las aprobaciones correspondientes. Una migración o intervención en producción requiere autorización expresa independiente.
