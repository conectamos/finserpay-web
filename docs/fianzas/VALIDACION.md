# Validación de la ejecución de fianzas

## Alcance del cierre local

La numeración distingue el diagnóstico previo y diez fases. Las etapas 8 a 10 agrupan las tareas locales de cierre. La única ruta de ejecución devuelve HTTP 423 de forma incondicional. El importe autorizado permanece en cero aunque el operador complete una aprobación de prueba.

| Fase | Alcance |
| --- | --- |
| 0 | Diagnóstico técnico y auditoría de solo lectura. |
| 1 y 2 | Simulador de cobertura y contraste inicial con un corte de cartera. |
| 3 | Prevalidación, trazabilidad local y diseño de persistencia fuera del esquema activo. |
| 4 y 5 | Conciliación del fondo, retenciones y revisión de soportes faltantes. |
| 6 y 7 | Motor histórico, ensayo de certificación, reclamación y contraste con datos reales de solo lectura. |
| 8 | Plantilla de recibos por lote, revisión de canales y control del corte con grupos de dispositivos. |
| 9 | Pruebas de cobertura, reintegros, idempotencia, atomicidad y concurrencia en entornos aislados. |
| 10 | Validación integral del simulador, informe del corte y revisión de los requisitos para operar. |

## Cómo interpretar el control

El informe del corte comprueba la suma de abonos, fianza atribuida y retenciones. Detalla los casos sin conciliación de fecha, caja o canal aunque la fianza asignada sea íntegramente estimada. Los pagos automáticos exigen un vínculo con el canal correspondiente. Un Nequi manual puede existir sin intención electrónica. La detección de la marca automática también depende de la descripción histórica. Los campos de Prisma de tipo `timestamp` sin zona representan UTC. El día operativo se obtiene después en Bogotá.

La selección **Con bloqueo de mora** agrupa los elegibles con bloqueo registrado por mora y sin marca de robo. **Revisar dispositivo** incluye las demás situaciones. El estado registrado es una referencia al momento del corte. Está prohibido interpretar esos grupos como una verificación del proveedor o como instrucciones de desbloqueo. La falta de bloqueo por mora requiere revisión operativa. Una marca de robo impide recomendar la liberación por mora. Si hay más de 250 créditos en un grupo se muestran sus totales y se omite la cotización conjunta.

## Comprobación local

Desde la raíz de este worktree, con las dependencias ya instaladas, se pueden reproducir las pruebas sin configurar credenciales ni apuntar a una base operativa.

```powershell
node --experimental-strip-types --test tests/fianzas-*.test.mjs
node tests/fianzas-browser.mjs
node tests/fianzas-concurrency.mjs
.\node_modules\.bin\tsc.cmd --noEmit --incremental false
```

- Las pruebas del lector ejercitan consultas de PostgreSQL con fuentes sintéticas. El ensayo del libro usa tablas temporales de PGlite en memoria. Comprueba un fallo a mitad del lote, permisos, suspensión, diferencia de un centavo, duplicados y vínculo del recibo con el crédito.
- La demo usa Chrome local y datos ficticios, bloquea la red y sustituye la prevalidación por una respuesta de prueba. Valida escritorio y celular, cambios del corte, importes, estados, duplicados, conciliación, certificación simulada y reclamación.
- La prueba de concurrencia es optativa y requiere los binarios locales de PostgreSQL 18 para Windows. Crea un clúster desechable aislado con datos ficticios, credenciales efímeras, dos conexiones y aislamiento serializable. En dos lotes superpuestos y dos intentos de reintegro espera una confirmación y una reversión por conflicto en cada caso. El proceso termina y retira su propio directorio. El ensayo comprueba el patrón de transacción y carece de conexión con los canales reales.

La comprobación de visibilidad de aliados se realiza con las pruebas vigentes de Cartera, Dashboard FPD, detalle de mora y navegación de Fianzas. La prueba heredada `tests/ally-financial-visibility.test.mjs` tiene un entorno simulado incompatible con las importaciones del rediseño previo (falla al resolver `@/lib/roles`, importación presente desde la base del candidato). El conjunto focal de esta corrección superó 162 pruebas, incluido el nuevo escenario de reclasificación por perfil.

## Pendientes para una operación real

1. Acreditar convenio aplicable, titularidad, custodia, giros, comisiones, impuestos y derecho de recobro. Separar la porción propia de cualquier garantía externa.
2. Contrastar recibos, liquidaciones de aliados, diferencias de redondeo y firmas. Rastrear reintegros o compensaciones de abonos fuera de cartera. Documentar cada exclusión y conciliar el saldo propio al mismo instante del corte.
3. Implementar y revisar en un entorno separado los permisos específicos, la segunda aprobación, el libro inmutable, la auditoría y las integraciones operativas descritas en [Persistencia](PERSISTENCIA.md). Probar pagos concurrentes reales de prueba, reversión compensatoria, cobranza y liberación con los proveedores en su entorno de pruebas.
   La proyección de cartera debe distinguir el administrador central del aliado. La cobertura mueve el crédito a MORA FIANZA solo en central; el cliente sigue exactamente en el conteo operativo de mora de su aliado hasta el cierre real, deduplicado por cliente según sus demás créditos vencidos. Verificar la misma regla en detalle y exportaciones, y que los estados internos de fianza queden reservados a central.
4. Mantener la ejecución bloqueada hasta certificar el fondo y contar con autorización expresa para las acciones de producción. El simulador no incluye un interruptor de activación.
