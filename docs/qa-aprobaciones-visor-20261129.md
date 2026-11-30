# Aprobaciones: revision con visor de evidencias

Validacion local del 29 de noviembre de 2026 (America/Bogota), con el
`ApprovalConsole` real y APIs simuladas. No se consultaron expedientes reales ni
se ejecutaron llamadas, contratos, pagos o liquidaciones de produccion.

## Verificaciones

- Escritorio 1440 x 1000 y celular 390 x 844: logo original transparente,
  identidad fija, imagen completa, resumen y miniaturas horizontales en movil.
- Busqueda por nombre, limpieza, filtros por aliado y fecha; regreso a la bandeja
  conserva los criterios y el orden.
- Anterior/siguiente entre casos con identidades distintas, incluida la siguiente
  pagina; archivos faltantes y firma ausente mantienen bloqueado el OK.
- Gestion lateral, expediente completo e historial; cerrar vuelve a la misma
  evidencia. Creacion SADMIN llega al destino de prueba.
- Reemplazo PNG mediante el formulario real, confirmacion, version 2 del archivo
  y relectura obligatoria antes del OK.
- OK simulado desde celular: confirmacion del cliente correcto, pendientes 4 a 3
  y aprobadas 1 a 2. Los fixtures se restauraron al finalizar.
- 22 verificaciones HTTP en el entorno local: busqueda, filtros, paginacion,
  acceso a evidencia, reemplazo con fallo/reintento, historial, revision obsoleta,
  fallo/reintento del OK y contadores. Operaciones de proveedores reales: cero.
- 69 pruebas focalizadas de interfaz y concurrencia aprobadas; TypeScript y
  ESLint sin errores. La suite ampliada de Aprobaciones ejecuto 732 casos:
  721 aprobados, cero fallos y 11 omitidos por requerir bases aisladas opcionales.

## Protecciones conservadas

Permisos y capacidades del DTO, revision y hash vigentes, grabacion segun el
servidor, validacion de cinco evidencias, firma, novedades y confirmacion del OK.
Las respuestas tardias y callbacks de otro expediente se descartan; la
confirmacion queda vinculada al credito seleccionado. Los endpoints productivos
y las reglas financieras no se modificaron.

Capturas locales: `tmp/approval-redesign-captures/escritorio.jpg`, `celular.jpg`,
`gestion.jpg` y `gestion-celular.jpg`. El entorno y los recibos de prueba viven
en `tmp/` y no se publican.

## Ajustes del 30 de noviembre de 2026

- Se retira el bloque de administracion del acceso compartido anterior de la
  bandeja nominal. Se conservan permisos, sesiones, cierre del acceso actual e
  historial; no se revocaron enlaces ni se escribieron registros productivos.
- El logo conserva la silueta original sobre fondo transparente, con FINSER
  oscuro y PAY verde, sin sombra ni recuadro negro.
- Firma es una sexta opcion visual tras Remision. La seleccion carga por GET
  privado la ultima pagina del PDF firmado guardado; no crea otra evidencia
  obligatoria ni permite reemplazar el contrato. La version del lienzo incluye
  credito, revision, proceso y URL vigentes.
- El expediente bajo Primer pago muestra cedula, celular, equipo e IMEI. Su
  acceso abre la pestaña Expediente del panel existente y al cerrar conserva la
  misma evidencia o firma seleccionada.
- Verificado con PDF sinteticos de dos paginas en escritorio y celular:
  ultima pagina correcta, zoom/Ajustar, reintento, cambio entre dos titulares y
  ausencia de firma sin reutilizar el lienzo anterior. No se ejecutaron llamadas,
  firmas, pagos o liquidaciones reales.
- Suite completa: 741 casos, 730 aprobados, cero fallos y 11 omitidos por requerir
  bases aisladas opcionales. TypeScript y ESLint sin errores.
- Capturas locales: `tmp/approval-signature-captures/escritorio.jpg` y `celular.jpg`.
