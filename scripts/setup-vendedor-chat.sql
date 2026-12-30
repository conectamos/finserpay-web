-- Install explicitly before enabling the seller chat. Keep message contents,
-- document numbers, credit amounts, session cookies and challenges out of logs.
CREATE TABLE IF NOT EXISTS public."VendedorChatEvento" (
  id uuid PRIMARY KEY,
  creado timestamptz NOT NULL DEFAULT clock_timestamp(),
  usuario integer NOT NULL,
  vendedor integer NOT NULL,
  aliado integer NOT NULL,
  sede integer NOT NULL,
  documento char(64) NOT NULL,
  accion text NOT NULL CHECK (accion IN ('ubicacion','condiciones','prorroga','desistir')),
  confirma uuid UNIQUE REFERENCES public."VendedorChatEvento"(id),
  resultado text NOT NULL CHECK (resultado IN ('started','ok','blocked','confirm','error')),
  finalizado timestamptz,
  CHECK (confirma IS NULL OR accion IN ('prorroga','desistir'))
);
CREATE INDEX IF NOT EXISTS vendedor_chat_consumo ON public."VendedorChatEvento"(vendedor, creado DESC);
REVOKE ALL ON public."VendedorChatEvento" FROM PUBLIC;
