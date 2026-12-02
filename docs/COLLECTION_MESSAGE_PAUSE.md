# Lista de pausa de mensajes de cobro

El administrador central gestiona la lista desde **Cartera → Pausa de mensajes**. Puede agregar cédulas en un lote, indicar un motivo opcional, buscar las entradas activas y quitarlas. Quitar una entrada la desactiva y conserva el historial administrativo.

## Regla de contacto

Para los documentos que permanezcan en la lista, los mensajes de cobro se pausan mientras el crédito esté al día o tenga entre uno y cuatro días de mora. Desde **cinco días de mora**, vuelven a aplicarse las campañas y plantillas de cobro habituales. La entrada permanece en la lista: si el crédito vuelve a estar al día, la pausa vuelve a ser aplicable.

La mora se calcula por cada crédito cobrado, con el plan vigente, los pagos no anulados y la fecha de Colombia, usando la misma proyección de días vencidos de Cartera. La mora de otro crédito del titular no autoriza a cobrar por mensaje un crédito que todavía esté protegido por esta regla. Si falta evidencia válida para calcular la mora de un crédito de la lista, se conserva la pausa.

Las llamadas de cobranza mantienen su proceso existente: requieren mora y respetan sus horarios, acuerdos, protecciones y exclusiones. Esta lista solo controla mensajes. No modifica la deuda, cuotas, fechas, prórrogas, bloqueo del equipo, bienvenida ni firma.

El día cinco habilita la elegibilidad normal; no crea otra campaña, no envía mensajes inmediatamente y no reproduce recordatorios de vencimiento que ya no correspondan. Las plantillas financieras y campañas administradas por FINSERPAY aplican la pausa. Los mensajes de texto libre, los archivos, los reenvíos y los contactos realizados fuera de FINSERPAY conservan su gestión propia.

## Protección durante el envío

La lista se comprueba al seleccionar o reservar el mensaje y otra vez antes de contactar al proveedor. El segundo control usa los datos actuales del crédito y la lista vigente, para cubrir cambios de pagos, mora y pausas mientras el trabajo estaba pendiente. Los contactos ya aceptados por el proveedor conservan su estado real y no se reenvían.

La comprobación final y el alta de cédulas comparten un bloqueo de PostgreSQL. Un envío que ya inició conserva su resultado; la confirmación del alta espera ese trabajo y los siguientes envíos leen la nueva pausa antes de contactar al proveedor.

`COLLECTION_CONTACT_EXCLUDED_DOCUMENTS` sigue siendo una restricción absoluta independiente: conserva prioridad sobre esta lista y puede bloquear mensajes y llamadas incluso después del quinto día. Agregar o quitar una cédula en esta pantalla no modifica esa configuración previa.

## Administración

La API privada está en `/api/cartera/pausa-mensajes`:

- `GET`: lista activa con búsqueda por cédula y paginación.
- `POST`: agrega o reactiva las cédulas de `documents`, separadas por comas, punto y coma o saltos de línea; acepta `reason` opcional. Un lote admite como máximo 200 cédulas y no cambia parcialmente ante entradas inválidas.
- `PATCH`: desactiva una entrada por `id` y `version`. Una versión antigua exige actualizar la lista antes de repetir la acción.

El documento se conserva como texto, incluidos sus ceros iniciales. El acceso pertenece al administrador central autenticado; las escrituras verifican el origen y registran responsable, motivo y fecha. La lista no comparte el bloqueo de ventas de Lista Negra.

No guardar cédulas reales ni credenciales en el repositorio, pruebas o registros operativos. Las verificaciones automatizadas utilizan datos sintéticos y proveedores simulados.
