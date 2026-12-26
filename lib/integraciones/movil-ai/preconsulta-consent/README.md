# Archivo y control de autorización previa a DataCrédito

Candidato aislado para futuras consultas institucionales. Se preparó contra la revisión examinada de FINSER PAY `37138265202169c766f170e0bd4ada18af3ce9d7`. No se tocó la aplicación oficial, ninguna credencial, ningún expediente ni ningún proveedor. La función prospectiva permanece desactivada por defecto.

## Qué conserva

- Acto `risk-finser-v1` con texto y opciones completos, finalidad `evaluate-financial-risk`, versión, enlace de privacidad y huella de la versión aprobada.
- Decisión específica del titular, instante de decisión, validación, recepción independiente y vencimiento. Firma Ed25519 de un emisor institucional acreditado, identificador de llave, huella de autorización y vínculo con constancia original custodiada mediante referencia opaca y digest.
- Identidad del titular acreditada, vínculo de identidad opaco, caso, borrador oficial, perfil comercial, aliado, sede y plataforma. No se guardan aquí documentos, nombres, teléfonos, credenciales ni respuestas crediticias. El documento original protegido se conserva en la bóveda oficial que acredita su existencia e integridad.
- Recepciones inmutables, decisiones negativas y revocaciones; la repetición exacta es idempotente. Un segundo acto solo puede revocar una autorización previamente concedida con el mismo alcance, no reescribir la anterior.
- Un único despacho por consentimiento concedido, con identificador y correlación de la evaluación oficial, huella de la ficha oficial y fecha del inicio. Si el proveedor o el proceso fallan después de la reserva, queda consumida. La consulta no se repite por efecto de una respuesta incierta.

El texto interno `DATACREDITO_CONSENT_VERSION=v1` y su huella actual permanecen como declaración del operador. La constancia del titular y dicha declaración tienen huellas distintas. El acto `reuse-finser-v1` obtenido para el expediente existente es una finalidad separada y no habilita esta consulta prospectiva.

## Montaje propuesto en el flujo institucional

1. El canal protegido de FINSER debe acreditar identidad efectiva del titular y mostrar el acto exacto. El emisor institucional debe verificar el acto original, archivarlo en la bóveda oficial y firmar `SignedHolderDecision` con una llave dedicada. La clave privada del emisor y la evidencia original quedan bajo custodia institucional. La prueba entregada por el cliente HTTP jamás suministra por sí sola el alcance esperado. `verifyCustody` requiere una lectura autenticada y exacta del recibo de custodia, su digest, decisión, titular, remitente verificable y alcance; si el servicio no responde, el control bloquea.
2. Resolver el `InquiryScope` por fuentes oficiales del caso y borrador, con sesión comercial y directorio vigentes. La ruta actual `app/api/creditos/datacredito/evaluaciones/route.ts` crea o retoma un borrador con `reserveSolicitudForIdentity`. Para consultas futuras, primero preparar el borrador en el canal protegido y obtener el acto auténtico. `register` conserva el sobre antes del pago. La vista del asesor debe solicitar el enlace para obtener la autorización, mostrar su estado y permitir continuar únicamente cuando la fuente institucional confirma que existe la autorización archivada. El checkbox actual se mantiene como declaración de operador para su propio hash oficial.
3. `check` se ejecuta antes de que la rama de consulta nueva reserve la evaluación y consuma un cupo. Conservar la lógica vigente de recuperación del expediente y no utilizar esta puerta para dar autoridad retrospectiva. La fecha `consentAt` oficial corresponde a la declaración del operador, posterior a la constancia ya archivada.
4. Tras crear la evaluación oficial PENDING, el servidor carga una proyección `OfficialPendingAssessment` desde la ficha real y su vínculo verificado con el borrador y titular. `createPreInquiryDispatchHook` se cablea al callback `onProviderDispatch` que invoca `queryDataCreditoNaturalPerson`. Ese callback ocurre inmediatamente antes de cada POST a DataCrédito, incluso el reintento 401 del cliente actual. El hook exige el claim nuevo, y ejecuta la auditoría existente `recordInquiryDispatch`. Un claim duplicado o un fallo de auditoría bloquea el POST. Antes de activar, el caso de segundo intento 401 debe conservar estado incierto y tratamiento normal de conciliación, sin cobro duplicado. Los flujos generales existentes no están modificados por este candidato.
5. `historicalCandidate` únicamente deriva un payload para revisión del emisor histórico si están presentes el sobre firmado original, la custodia y un único despacho archivado anterior a la respuesta oficial actual. Comprueba la misma evaluación y correlación, identidad, alcance, hash del operador y cronología. El emisor oficial debe leer esas fuentes, verificar el payload, firmarlo e ingresarlo en el registro de `historical-assessment-consent` que consume `preexisting-dual-consent.ts`. El módulo no firma ni emite esa constancia. La decisión de reutilización vigente y la prueba histórica anterior a la consulta deben seguir verificándose separadamente.

## SQL y activación

`scripts/movil-ai-mfin/preinquiry-consent-schema.sql` es una instalación nueva y candidate; permite únicamente evidencia institucional para la tabla real. Separa dos roles sin LOGIN global, `finser_mfin_preinquiry_writer` y `finser_mfin_preinquiry_dispatcher`, bajo RLS forzada por aliado, privilegios mínimos, locks y guardas de inmutabilidad. El adaptador PostgreSQL verifica `current_user`, separa los pools, mantiene alcance de transacción y evita que un rol de despacho archive una decisión. No crea credenciales de conexión. La migración debe ejecutarse una sola vez, por dueño autorizado, verificando los roles y objetos preexistentes, manifiesto, TLS, cuentas mínimas, alcance institucional y permisos antes de la instalación. Los objetos existentes de FINSER y sus rutas no se ven afectados.

Se requiere instalación expresa de esta migración, composición de los pools segregados, provisión oficial del emisor y registro de llaves públicas, `verifyCustody` con fuente real, resolución de titular, consulta y ámbito verificada, UI protegida, pruebas de los entrypoints de pago y aprobación de un único piloto antes de activar. El expediente actual no se modifica por esta propuesta y no se crea evidencia histórica de una acción anterior.

## Pruebas locales

Desde la copia técnica FINSER PAY, con `node_modules` existentes:

```powershell
$p='lib/integraciones/movil-ai/preconsulta-consent'
node --test tests/consent-preinquiry.test.mjs
node node_modules/typescript/bin/tsc --noEmit --strict --skipLibCheck --module esnext --moduleResolution bundler --target ES2017 --lib esnext,dom,dom.iterable "$p/preinquiry-consent.ts" "$p/preinquiry-postgres.ts"
```

Cinco pruebas PGlite aprobadas, compilación TypeScript estricta exitosa. Cubren registro de evidencia, idempotencia, enlace oficial anterior a la consulta, reenvío, identidad/alcance, otra finalidad, firma alterada, evidencia ausente, bloqueo por revocación o vencimiento, RLS, separación de roles y control del callback de proveedor, incluso segundo intento y fallo posterior al claim. Las fixtures utilizan llaves generadas localmente, referencias sintéticas y ningún acceso a sistemas reales.
