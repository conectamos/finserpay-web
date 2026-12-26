# Archivo de autorización de reutilización en FINSER PAY

Código portado a la copia aislada de FINSER PAY. La ruta `POST /api/mfin/consent-archive` existe en código con cierre por defecto. El montaje aún no confirma instalación de SQL, provisión de claves ni archivo de datos reales.

## Qué conserva

El canal de archivo registra el acto vigente `reuse-finser-v1`, su texto, propósito, enlace de privacidad, botones y huella exactos. Conserva el resultado `granted` o `denied`, la fecha de decisión original, la recepción original autenticada en MOVIL AI, el momento de archivo en FINSER y la fecha de inserción de su base de datos. Mantiene los bytes JSON originales, firma y metadatos técnicos del evento de CONECTAMOS, junto con el acuse nativo confirmado, la declaración de origen firmada de MOVIL AI y la recepción firmada del canal exclusivo de archivo.

La admisión para el archivo se vincula a la remisión, caso y operador institucional vigentes comprobados por FINSER. La relación con un titular, borrador o evaluación individual solo se conserva si una autoridad institucional independiente la acredita. El lector agregado devuelve `holderBindingVerified=false` cuando aún falta esa relación, como en C02.

Cada decisión autenticada se conserva una vez. Reintentar la misma evidencia devuelve `duplicate` sin editar el registro. Una alteración de fuente, acuse, caso, identidad institucional o firma falla. Una revocación requiere su propia prueba autenticada vinculada a la decisión concedida anterior. El registro original permanece intacto. El emisor nativo actual de MOVIL AI rechaza revocaciones porque su contrato solo acredita la decisión original. Para habilitar el archivo de una revocación futura se necesita el emisor de evidencia de revocación correspondiente.

## Montaje y operación

1. Validar e instalar `scripts/movil-ai-mfin/consent-archive-schema.sql` con `FINSER_MFIN_CONSENT_ARCHIVE_ENABLED=false`. Crea una tabla separada, fuerza RLS por aliado, dos grupos NOLOGIN, una guarda de integridad de los cuerpos originales y bloqueos de modificación/borrado. Verificar que los grupos no tengan permisos adicionales. Asignar credenciales dedicadas con autorización y TLS oficial de FINSER.
2. Configurar `createArchiveInstitutionPost` mediante las variables siguientes. La ruta permanece cerrada mientras falte cualquiera de las comprobaciones. El canal acepta exclusivamente `{submission,attestation}`. El emisor de la declaración de origen y la clave de transporte HMAC son independientes. La clave CONECTAMOS→MOVIL permanece en el custodio anterior.
3. El emisor MOVIL usa `issueConsentArchiveOrigin` y revalida evidencia nativa y acuse confirmados antes de firmar. FINSER verifica la declaración firmada y el principal institucional vigente por separado. Estos controles no sustituyen la autenticación del titular.
4. Comprobar que la puerta cerrada responde `503`, que las credenciales ajenas reciben denegación, y que una solicitud válida produce una sola entrada. Una repetición exacta devuelve `status=duplicate` y la misma `archiveRef`. No se envía otro mensaje al cliente ni se consulta DataCrédito.

| Variable | Uso |
| --- | --- |
| `FINSER_MFIN_CONSENT_ARCHIVE_ENABLED` | Interruptor independiente, por defecto apagado |
| `FINSER_MFIN_ARCHIVE_TRANSPORT_KEY_ID` / `FINSER_MFIN_ARCHIVE_TRANSPORT_KEY` | Identificador de la clave HMAC exclusiva y clave de 32 bytes codificada base64url canónica |
| `FINSER_MFIN_ARCHIVE_ORIGIN_ISSUER_KEY_ID` / `FINSER_MFIN_ARCHIVE_ORIGIN_PUBLIC_KEY_PEM` | Identificador y pública Ed25519 PEM del emisor de evidencia |
| `FINSER_MFIN_ARCHIVE_CASE_REF`, `FINSER_MFIN_ARCHIVE_SCOPE_REF`, `FINSER_MFIN_ARCHIVE_ACTOR_REF`, `FINSER_MFIN_ARCHIVE_REFERRAL_REF` | Pins opacos exactos del único caso autorizado |
| `FINSER_MFIN_ARCHIVE_OPERATOR_KEY_ID` / `FINSER_MFIN_ARCHIVE_OPERATOR_FINGERPRINT` | Identidad del principal institucional vigente ya inscrito en FINSER |
| `FINSER_MFIN_ARCHIVE_WRITER_DATABASE_URL` / `FINSER_MFIN_ARCHIVE_WRITER_LOGIN_ROLE` | LOGIN exacto `finser_movil_consent_archive_writer_login`, miembro exclusivo de `finser_movil_consent_archive_writer` |
| `FINSER_MFIN_RUNTIME_DATABASE_URL` / `FINSER_MFIN_RUNTIME_LOGIN_ROLE` | Lector institucional ya aprovisionado, LOGIN exacto `finser_mfin_runtime_login` |
| `FINSER_MFIN_PG_CA_PEM` / `FINSER_MFIN_EXPECTED_PG_CA_SHA256` | Certificado raíz oficial PostgreSQL y pin SHA256 exacto |

El escritor comprueba la sesión SQL cifrada, su identidad, rol de archivo y privilegios mínimos. Ambos pools usan validación de TLS y hostname y deben apuntar al mismo endpoint privado PostgreSQL. La configuración de archivo no modifica las puertas del motor financiero.

La consulta histórica conserva una finalidad diferente. El archivo actual no constituye prueba retrospectiva de la autorización original para evaluar riesgo financiero ni libera el expediente de C02. La autenticación histórica del titular y la vinculación con el expediente oficial siguen pendientes. No se puede emitir una constancia histórica nueva a partir de la decisión de reutilización.

## Prueba local

Desde la raíz de la copia FINSER:

```powershell
node --test tests/consent-archive.test.mjs
```

La prueba usa exclusivamente datos ficticios y una instancia PostgreSQL descartable PGlite. Incluye puerta apagada, autenticación de transporte y origen, ámbito institucional, preservación exacta del acto, ausencia de vínculo de titular, reintentos, RLS, rechazo de manipulación e intento de modificación directa, revocación por fuente independiente de fixture y composición completa de la ruta con roles TLS simulados. Ninguna prueba accede a producción.
