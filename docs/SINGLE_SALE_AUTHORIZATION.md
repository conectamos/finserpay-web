# Habilitación individual de una venta

La habilitación preparada en esta entrega corresponde exclusivamente a la solicitud
nominal definida en `lib/datacredito/paid-credit-case-scope.ts`. No es una función
general para aprobar evaluaciones rechazadas.

El administrador central consulta la cédula desde **Parámetros de crédito →
Habilitación de venta**. La consulta privada por POST comprueba la solicitud, su
evaluación y raíz, el crédito anterior realmente pagado y la ausencia de otros
créditos pendientes. La confirmación registra una autoridad independiente, con
motivo, responsable, máximo financiable y vencimiento.

La autoridad permite continuar esa solicitud y financiar hasta $1.500.000 una sola
vez. Conserva la inicial, fianza, plazo y condiciones de su oferta. El resultado
original `RECHAZADO`, la respuesta del proveedor, el puntaje y el historial no se
modifican. Las validaciones de lista negra, identidad, firma y entrega permanecen.
Un cupo manual mayor no aumenta el máximo de esta autorización.

La preparación del esquema crea únicamente las tablas independientes
`PaidCreditCaseAuthorization` y `PaidCreditCaseAuthorizationAudit`, con límites
nominales en SQL, términos inmutables y auditoría inmutable. No concede ninguna
venta durante el despliegue. La concesión requiere la confirmación del
administrador en la aplicación. No se alteran las tablas de excepciones anteriores
ni las reglas de bloqueo o desbloqueo de equipos.

La reserva usa un token temporal y el mismo bloqueo por documento de la operación
ordinaria. El cierre consume la autorización en la transacción que crea y vincula
el crédito. Las operaciones ordinarias también impiden consumir otra evaluación
cuando esta autoridad está vigente, reservada o tiene un crédito pendiente.

Pruebas locales relevantes:

- `tests/paid-credit-case-api.test.mjs`: permisos, alcance nominal, atribución del
  responsable y errores sin datos privados.
- `tests/individual-credit-authorization-ui.test.mjs`: confirmación explícita,
  resultados inciertos y repetición de la misma petición.
- `tests/paid-credit-case-gates.test.mjs`: reanudación y proyección estrictas del
  rechazo autorizado; fuentes cambiadas o vencidas fallan cerradas.
- `tests/paid-credit-case-postgres.test.mjs`: concesión, reserva, consumo único,
  integridad de condiciones y pagos con SQL real en una base local de prueba.

Los datos de clientes y las credenciales no forman parte de esta documentación.
