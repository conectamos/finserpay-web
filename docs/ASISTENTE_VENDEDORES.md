# Sofía para vendedores

La burbuja del panel de FINSER PAY permite consultar una solicitud y gestionar una prórroga desde una sesión de vendedor. Se reconoce la intención en el navegador con reglas y similitud de texto entrenada con ejemplos de cuatro tareas. Las decisiones y los importes siempre se obtienen del servidor. No se envía el texto a terceros.

## Uso

1. El vendedor abre Sofía, escribe una pregunta con la cédula o elige una de las cuatro gestiones. Puede escribir la cédula en el siguiente mensaje. Si escribe solo el número sin una gestión pendiente, Sofía busca las condiciones del estudio existente.
2. La conversación muestra solo parte del número. Una pregunta posterior puede referirse al mismo documento. Para cambiar de persona se usa «Nueva consulta» o una nueva cédula. Un número ambiguo descarta el caso anterior.
3. El chat flota sobre el panel. Puedes seguir trabajando, minimizarlo con el botón o con Escape y abrirlo de nuevo. Si llega una respuesta al estar minimizado, aparece un indicador. Volver a la pestaña comprueba el acceso antes de mostrar el historial.
4. En la misma pestaña y sesión de vendedor se recuperan hasta 60 mensajes, el borrador y el estado de la ventana. La copia en el navegador se cifra y vence a las ocho horas del último guardado. La clave se obtiene mediante la acción `chat-memory` con el perfil vigente y solo se usa en memoria. Si el navegador impide guardar, el chat avisa y se puede seguir trabajando en la página actual.
5. «Nueva consulta» borra el chat actual de la pestaña. Una sesión distinta o un cambio de perfil impiden recuperar el contenido de otro vendedor. La bitácora operativa se conserva. Las confirmaciones caducan por separado. Al recargar se vuelve a pedir la gestión para consultar condiciones actualizadas y evitar repetir operaciones.

| Gestión | Alcance |
| --- | --- |
| Condiciones del estudio | Todo vendedor autenticado y habilitado, de cualquier aliado, puede consultar el porcentaje de inicial, el cupo máximo efectivo y la vigencia en hora de Colombia de un estudio vigente vinculado a una única solicitud abierta sin venta. Aplica la autorización oficial de la solicitud de origen y los topes manuales pertinentes. No se inicia otra consulta a DataCrédito. |
| Dónde está la solicitud | Ante una solicitud activa identificable se proyectan aliado, sede y vendedor, incluso de otro aliado. No muestra teléfonos, puntajes ni condiciones ajenas. |
| Desistir solicitud | Exige una sola solicitud abierta elegible, más de 120 horas desde su creación y evidencia de permanencia en paso 1. Se admite otro vendedor o aliado. No se cierra una operación con firma, crédito, evaluación pendiente o historial incierto. El vendedor debe seleccionar la acción, aceptar el cierre definitivo y confirmar. |
| Prórroga de pago | Requiere un único crédito disponible asignado al perfil y sede. Se aplican el calendario, abonos, restricciones y cumplimiento de cartera. Solo se ofrecen las fechas vigentes de uno o dos días después del vencimiento. El vendedor confirma la solicitud del titular y el compromiso por la cuota indicada. |

La consulta de condiciones es de solo lectura. No cambia la asignación ni amplía las facultades de modificar la solicitud, desistir o conceder prórrogas. Para conocer el aliado, la sede y el vendedor se elige «Dónde está la solicitud». El chat no devuelve la identidad del titular, el puntaje ni el informe. La bitácora registra al vendedor que pregunta. Se excluyen borradores vacíos, preaprobaciones sueltas, cierres, ventas, estudios consumidos o reservados y vínculos ambiguos.

La vigencia termina en la primera fecha límite aplicable entre la solicitud, la autorización efectiva del estudio y la conservación de la evaluación. La ventana para reutilizar una consulta puede terminar antes de la vigencia de la aprobación vinculada. Los importes corresponden al momento de la consulta. Al recargar, el historial conserva el turno sin volver a mostrar una oferta anterior. «Actualizar condiciones» vuelve a comprobar la solicitud sin repetir el estudio de crédito. Al pedir de nuevo las condiciones, la respuesta anterior queda sin importes.

El registro de prórroga usa la categoría interna existente ANALYST_REQUEST, con el vendedor real en los campos de autor y el origen VENDEDOR_CHAT en la evidencia. Crea el evento de gestión y la decisión dentro de la misma transacción. La sincronización de mora ocurre después de confirmar. La notificación depende del circuito ordinario de FINSER PAY. Si la actualización del equipo falla, conservar la gestión y reconciliarla sin repetir la aprobación.

## Preparación de un entorno

La opción está desactivada por defecto. Antes de activarla en un entorno nuevo se debe verificar la revisión desplegada y la existencia de los esquemas de solicitudes, desistimientos, firma, estudios y cartera usados por esa revisión.

1. En Railway, para la revisión autorizada del servicio web, establecer `FINSER_VENDEDOR_CHAT_RELEASE_COMMIT` con el SHA completo y `FINSER_VENDEDOR_CHAT_ENABLED=true` antes de publicar. El predespliegue usa la conexión TLS institucional, verifica los controles de desistimiento e instala `scripts/setup-vendedor-chat.sql` y `scripts/setup-vendedor-chat-desistir.sql` en una sola transacción. Comprueba el índice único de confirmaciones y los disparadores de seguimiento y auditoría. Si la verificación falla, la aplicación nueva no entra en servicio. Retirar el selector temporal del commit tras comprobar el despliegue y conservar el indicador funcional.
2. Verificar en un entorno de pruebas que la sesión normal y el perfil de vendedor están vigentes y que se dispone de la clave de sesión configurada. Cada petición requiere origen válido y el perfil que abrió el chat. Quedan excluidos los accesos de aprobación, administración y supervisión.
3. Habilitar `FINSER_VENDEDOR_CHAT_ENABLED=true` solo en el entorno aprobado y verificar el panel, la atención de errores, la bitácora y la ausencia de rutas de consulta al proveedor de riesgo. El primer desistimiento que pueda acreditar el seguimiento desde el alta requiere más de cinco días de historia. Las altas anteriores con historial desconocido quedan bloqueadas.
4. Para desactivar, retirar el indicador o fijarlo a `false`. La ruta devolverá 404 y se ocultará la burbuja al recargar. Conservar el seguimiento de pasos, las auditorías y las operaciones confirmadas.

## Controles y pruebas

La ruta POST `/api/ventas/asistente` acepta la intención, una cédula, y cuando corresponde un comprobante firmado y el compromiso. Cada confirmación vence a los tres minutos y se vincula a la sesión, perfil, acción, documento y versión de la oferta. Se vuelven a comprobar las condiciones durante la operación. La bitácora contiene una huella del documento, vendedor, usuario, aliado, sede, fecha, acción y resultado. El límite por vendedor es de 12 peticiones por minuto y 90 consultas iniciales por hora.

Ejecutar `node --test --test-concurrency=2 tests/vendedor-chat*.test.mjs` en el laboratorio. La batería incluye pruebas con PGlite, dobles HTTP y sincronización simulada. Por separado, se repitieron los escenarios de desistimiento con Prisma y PostgreSQL 18.3 local descartable sobre TLS. Nunca apuntar las pruebas de laboratorio a una base operativa.
