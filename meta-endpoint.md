# Endpoint candidato de WhatsApp Flows de prueba

Ruta reservada `POST /api/mfin/flow-fixture/meta` de FINSER PAY. El paquete contiene exclusivamente la interfaz HTTP del formulario y el contrato mínimo del servicio ficticio. Se preparó en una copia separada. No se instaló en el servidor oficial, no se modificó una variable real y no se usó una credencial de Meta.

## Provisión y alcance

La aplicación Meta seleccionada debe pertenecer al entorno autorizado de la cuenta WhatsApp que realizará la prueba. WhatsApp Manager muestra FINSER PAY Atención como candidata. Antes de vincularla, comprobar el identificador, el propietario de la aplicación, los permisos efectivos sobre la WABA y que el secreto existente corresponde a esa aplicación. Si se acredita esa identidad, el operador de FINSER puede suministrar un alias privado del secreto ya custodiado; el código utiliza exclusivamente el alias dedicado de abajo. No copiar valores al repositorio ni al expediente.

La clave RSA registrada para Flows está asociada al número de WhatsApp. Antes de provisionar, consultar `GET /{PHONE_NUMBER_ID}/whatsapp_business_encryption` y verificar el estado de la firma y la huella pública. Si existe una clave operativa, no sustituirla como parte de esta prueba. Cualquier nueva inscripción o rotación requiere revisar las Flows existentes y el procedimiento autorizado del administrador. Meta firma la clave pública y el dueño conserva la clave privada.

| Variable | Condición para activar |
| --- | --- |
| `FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_ENABLED` | `true` explícito, apagado por defecto |
| `FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_APPROVED` | `true` explícito, apagado por defecto |
| `FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_ORIGIN` | `https://finserpay.com` |
| `FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_EXPIRES_AT` | UTC ISO 8601 canónico, futuro y a no más de 24 h |
| `FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_APP_SECRET` | Secreto de la aplicación Meta exacta, 32 caracteres hexadecimales |
| `FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_PRIVATE_KEY_PEM` | Clave privada RSA de 2048 bits de la clave pública registrada para esa línea |
| `FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_PRIVATE_KEY_PASSPHRASE` | Opcional si la clave privada importada está cifrada |
| `FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_PUBLIC_KEY_SHA256` | SHA-256 hexadecimal del SPKI DER de la clave pública correspondiente |

El servicio de expedientes ficticios usa su propia persistencia y contrato de claves documentados por el adaptador de almacenamiento. El endpoint no tiene proveedores, acceso al piloto comercial ni credenciales de consulta crediticia. El token opaco de una prueba debe nacer de una admisión autenticada del servicio ficticio. Una entrada `INIT` con un token no registrado no crea un expediente.

## Protocolo HTTP

- Meta presenta `Content-Type: application/json` y `X-Hub-Signature-256` en la entrada HTTPS. El servidor limita la lectura a 64 KiB y verifica HMAC SHA-256 sobre los bytes recibidos. Sólo después interpreta el sobre cifrado.
- RSA-OAEP/SHA-256 recupera la clave AES-128, y AES-GCM verifica el tag de 16 bytes. La respuesta usa el complemento de bits del IV y entrega Base64 en texto plano por HTTPS. Los códigos de rechazo no contienen cuerpo ni datos.
- Las versiones de mensaje de Data API `3.0` y `4.0` están aceptadas. El Flow JSON se mantiene en versión `7.3` y declara Data API `4.0`. Para toda acción distinta de `ping`, se exige JWT HS256 firmado con el mismo secreto Meta, ligado al `flow_token` opaco.
- `ping` responde cifrado con `{data:{status:'active'}}` sin abrir persistencia. Una notificación de error autenticada responde sólo `{data:{acknowledged:true}}` y no ejecuta acciones comerciales. Un error de firma usa 432, cifrado inválido 421, token ajeno o expirado 427.
- La última respuesta es `SUCCESS` con `extension_message_response.params.flow_token` y `status: received|held`. El token del formulario protegido, los valores del titular y el resultado crediticio permanecen dentro de FINSER.

## Comprobación antes de publicar

1. Confirmar que los dos interruptores siguen apagados durante la instalación candidata y que únicamente se instala el componente ficticio.
2. Comprobar la configuración de la aplicación y la clave pública de la línea elegida. Vincular la URI pública HTTPS a la Flow aprobada cuando exista autorización de instalación y acceso íntegro al servicio ficticio.
3. Validar el JSON en Meta y comprobar la salud del endpoint mediante WhatsApp Manager. La comprobación de salud cifrada no implica que un token real haya sido admitido.
4. Generar una única sesión ficticia autorizada. La vista previa interactiva oficial puede recibir su `flow_token` explícito. Ensayar el recorrido con esa sesión y verificar el recibo agregado, el estado de los campos faltantes y un contador de consultas crediticias igual a cero.
5. Confirmar que la publicación, la prueba dirigida y cualquier envío tienen alcance y autorización propios. El ejemplo local no ha publicado un Flow, registrado una clave, enviado mensajes ni consultado sistemas productivos.

## Evidencia local

El asset `flow-fixture.json` ofrece únicamente Antioquia y Medellín como opciones ficticias de residencia, elimina la entrada de texto libre y aclara que el formulario es una demostración. Es una copia separada del Flow comercial cuya validación oficial ya consta en la memoria de MOVIL AI. Requiere su propia validación Meta antes de usarla.

Desde la raíz de MOVIL AI ejecutar `node --test output/finser-whatsapp-flow-fixture/tests/finser-meta-flow-server.test.mjs`. Resultado obtenido 10/10. Se verificó la ruta Next real del candidato deshabilitada por defecto, versiones cifradas 3.0 y 4.0, firma/HMAC, error de token, alteración de ciphertext, control de host, límite de tamaño, acuse de errores y el recorrido nativo integral conectado al servicio de fixture. El recorrido recibió 2 campos previos, 2 campos de Flow y 10 campos del formulario protegido, para 14/14, con cero consultas crediticias y cierre comercial falso. El servicio usa el store de memoria del paquete en esta prueba. TypeScript estricto con el compilador instalado en el checkout FINSER `1922cd4`, target ES2017 y resolución Bundler, terminó con código 0.

Documentación oficial de Meta. [Flows API](https://developers.facebook.com/documentation/business-messaging/whatsapp/flows/guides/flowsapi), [implementación de endpoint](https://developers.facebook.com/documentation/business-messaging/whatsapp/flows/guides/implementingyourflowendpoint), [códigos de error](https://developers.facebook.com/documentation/business-messaging/whatsapp/flows/reference/error-codes), [cifrado de WhatsApp Business](https://developers.facebook.com/documentation/business-messaging/whatsapp/flows/guides/whatsapp-business-encryption), [política de mensajería](https://business.whatsapp.com/policy/preview?lang=es_LA).
