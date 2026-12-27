# FINSER PAY · WhatsApp Flows de laboratorio

Paquete aislado preparado para la revisión FINSER PAY `1922cd4b0db3e2cd296d939742880aa1587508fb`. Los cinco endpoints nuevos están deshabilitados por defecto. La prueba requiere una única ficha ficticia, un remitente controlado y una autorización de publicación separada. La aplicación no carga el servicio oficial de crédito ni los datos de los expedientes operativos.

## Persistencia aislada

Provisionar únicamente una base de datos PostgreSQL dedicada al laboratorio y bajo autoridad administrativa. El instalador SQL no debe ejecutarse usando la conexión de FINSER PAY productiva ni un acceso operativo existente. La separación validada por el runtime exige la base `finser_flow_fixture_lab`, el usuario autenticado `finser_flow_fixture_runtime`, TLS cifrado con raíz fijada y ausencia de parámetros de URL que alteren TLS.

En una instancia de laboratorio ya autorizada, un administrador crea:

- Base `finser_flow_fixture_lab` y rol propietario NOLOGIN `finser_flow_fixture_owner`.
- Login dedicado `finser_flow_fixture_runtime`, sin privilegios de administración, replicación ni membresías de roles operativos; contraseña generada y custodiada fuera de Git.
- Acceso CONNECT del login únicamente a la base ficticia y sin permisos a los objetos de otras bases.

Ejecutar `sql/finser-flow-fixture.sql` mediante la sesión TLS administrativa de esa base con rol efectivo propietario. La primera comprobación aborta la transacción si base o propietario no coinciden. La tabla `flow_fixture.fixture_case` tiene referencias LAB con formato fijo, tokens indexados por HMAC, contenido cifrado AES-GCM y permisos limitados a SELECT, INSERT y UPDATE de estado, hash seguro y contenido sellado. No se añade nada a las migraciones ni a los scripts predeploy normales. No se entrega ninguna contraseña ni DSN.

### Instalación alternativa en el PostgreSQL oficial

La variante `DATABASE_MODE=scoped-schema` instala únicamente el esquema nuevo `flow_fixture` en la base oficial ya existente. Añade tres roles dedicados, propietario NOLOGIN, grupo operativo NOLOGIN y login dedicado NOINHERIT. El runtime comprueba TLS como login autenticado, aplica SET LOCAL ROLE al grupo exacto y comprueba FORCE RLS activo. Los tres identificadores de ficha, solicitud y destinatario se fijan en las restricciones y la única política RLS. El login no tiene permisos directos sobre la tabla de laboratorio.

El candidato `scripts/movil-ai-mfin/install-flow-fixture.mjs` reutiliza los verificadores TLS/SCRAM existentes de FINSER. Con la rama de prioridad de `predeploy-branch.patch`, una publicación autorizada puede seleccionar exclusivamente el registro ficticio con el commit exacto `RELEASE_COMMIT` e `INSTALL_ENABLED=true`. Todas las puertas del fixture deben permanecer apagadas durante la instalación. La variante scoped crea roles/esquema/manifest en una única transacción; si detecta permisos heredados sobre tablas ajenas, secuencias, funciones SECURITY DEFINER o creación en esquemas existentes, revierte toda la transacción. Nunca revoca un permiso de una base operativa ni altera sus tablas. El esquema compartido solo procede si esas comprobaciones se satisfacen.

Para una segunda publicación de configuración, `INSTALL_ENABLED=false` verifica esquema, roles, ACL, política y login mediante la misma conexión TLS, sin aplicar DDL. El predeploy no envía WhatsApp ni consulta crédito. Antes de esa publicación, validar también las fuentes Meta y el alcance del remitente ficticio.

## Configuración del servicio dedicado

Todas las variables siguientes usan el prefijo `FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_`.

| Variable | Valor esperado |
|---|---|
| ENABLED, APPROVED | `false` durante instalación. Ambas requieren `true` para una ventana aprobada. |
| ORIGIN | `https://finserpay.com` |
| EXPIRES_AT | Fecha ISO UTC exacta, vigencia máxima de 24 h. |
| CASE_REF | `LAB-WF-` y 12 caracteres hexadecimales en mayúscula. |
| REQUEST_REF | `LAB-FLOW-REQ-` y 32 hexadecimales minúsculos. |
| RECIPIENT_REF | `LAB-RECIPIENT-` y 32 hexadecimales minúsculos. |
| DATABASE_URL | URL PostgreSQL dedicada, login y base exactos, sin query ni fragmento. |
| DATABASE_MODE | `dedicated-database` por defecto o `scoped-schema` exclusivamente aprobado. |
| DATABASE_NAME, DATABASE_HOST | Solo variante scoped: nombre exacto de la base oficial y hostname interno Railway. |
| RELEASE_COMMIT, INSTALL_ENABLED | SHA completo aprobado de Railway; instalación `true` con tres gates falsos, verificación posterior `false`. |
| PG_CA_PEM, PG_CA_SHA256 | CA pública oficial de la instancia de laboratorio y huella DER SHA-256 minúscula. |
| TOKEN_KEY, DATA_KEY, RECEIPT_KEY | Tres secretos independientes de 32 bytes base64url canónico. |
| INSTITUTION_ENABLED | `false` durante instalación; activa solo provision/status con HMAC. |
| PROVISION_REQUEST_KEY_ID, PROVISION_REQUEST_KEY | Identificador y clave HMAC del provisionamiento. |
| PROVISION_RECEIPT_KEY_ID, PROVISION_RECEIPT_KEY | Identificador y clave HMAC del recibo de provisionamiento. |
| STATUS_REQUEST_KEY_ID, STATUS_REQUEST_KEY | Identificador y clave HMAC de consulta. |
| STATUS_RECEIPT_KEY_ID, STATUS_RECEIPT_KEY | Identificador y clave HMAC del recibo de estado. |
| APP_SECRET, PRIVATE_KEY_PEM, PUBLIC_KEY_SHA256 | Credenciales Meta de la prueba autorizada; ver `meta-endpoint.md`. |

Las cuatro claves de transporte son distintas entre sí. El receptor institucional valida HMAC, ruta, canal, nonce base64url canónico de 16 bytes, timestamp ISO con desviación máxima de cinco minutos y serialización JSON exacta. La referencia de solicitud evita duplicados de negocio. La invitación y tokens expiran conjuntamente en máximo 20 minutos; solo la ficha exacta del entorno puede adquirirlos.

## Recorrido de prueba

1. `POST /api/mfin/flow-fixture/provision` autenticado: crea o recupera idempotentemente la invitación ficticia, con dos campos sintéticos preexistentes.
2. `POST /api/mfin/flow-fixture/meta`: Meta entrega la interacción cifrada, autenticada por su aplicación. El usuario puede omitir residencia o confirmar la combinación ficticia Antioquia y Medellín.
3. `POST /api/mfin/flow-fixture/status` firmado: devuelve únicamente cantidades y estado. El token protegido solo se entrega en el recibo autenticado mientras quedan datos pendientes.
4. `/precalificacion/movil-ai/flow-fixture#<token>`: la página elimina el fragmento al cargar; usa el token en memoria, dentro del POST protegido. Muestra solo los campos pendientes y permite cargar datos ficticios predefinidos.
5. El estado final es `ready-for-review`, con 14 campos obligatorios, o 20 si se autorizaron referencias ficticias. Los indicadores de consulta, verificación de identidad, aprobación y cierre permanecen en cero/falso.

Durante la instalación, las rutas devuelven 404 sin intentar conectarse a una base. Los secretos y datos ficticios aportados no aparecen en el estado, logs ni documentos de auditoría. El formulario no admite números, nombres, direcciones o contactos arbitrarios.

## Verificación

Los tests `tests/finser-flow-fixture.test.mjs`, `tests/finser-meta-flow-server.test.mjs` y `tests/finser-flow-fixture-pg18.test.mjs` operan sin llamadas a Meta ni FINSER PAY. El último inicia PostgreSQL 18 local descartable con certificados sintéticos y verifica TLS, instalación en la base aislada, concurrencia, persistencia cifrada, ausencia de autorización a borrar y una sola ficha completada; se omite si no están las herramientas locales.

El test `tests/finser-flow-fixture-installer.test.mjs` se ejecuta en el port exacto FINSER porque importa los verificadores institucionales existentes. Mediante PostgreSQL PGlite descartable verifica explícitamente la reversión ante exposición PUBLIC de una tabla ajena simulada, el aislamiento de permisos y la política FORCE RLS exacta.

Antes de cualquier publicación, verificar coincidencia del commit operativo, aprobación exacta de la publicación y del entorno independiente, inventario TLS, credenciales limitadas, conexión del canal Meta y mecanismo de aislamiento de la única prueba ficticia. Ninguna activación se ejecuta automáticamente.
