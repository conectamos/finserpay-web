-- PROPUESTA DE ESQUEMA PARA ENSAYO LOCAL. NO ES UNA MIGRACIÓN.
-- El repositorio usa estas tablas en pruebas PostgreSQL aisladas.
-- No aplicar a producción. La futura migración, los privilegios y la integración
-- con la sesión administrativa requieren aprobación y validación aparte.
-- Ventanilla administrativa. Los importes de giro documentan evidencia y no
-- generan abonos, salidas de caja, movimientos del fondo ni estados de cartera.

CREATE TABLE fianza_claim_registry (
    batch_id text PRIMARY KEY CHECK (length(batch_id) BETWEEN 1 AND 80),
    version integer NOT NULL CHECK (version >= 0),
    origin_text text NOT NULL CHECK (jsonb_typeof(origin_text::jsonb) = 'object'),
    projection_text text NOT NULL CHECK (jsonb_typeof(projection_text::jsonb) = 'object'),
    load_actor text NOT NULL CHECK (length(load_actor) BETWEEN 1 AND 80),
    load_operation text NOT NULL CHECK (length(load_operation) BETWEEN 1 AND 128),
    loaded_at timestamptz NOT NULL,
    load_kind text NOT NULL CHECK (load_kind IN ('INITIAL', 'IMPORT')),
    loaded_version integer NOT NULL CHECK (loaded_version BETWEEN 0 AND version),
    CHECK (load_kind <> 'INITIAL' OR loaded_version = 0),
    -- El motor compara el origen, la proyección y las entradas preservando el
    -- orden textual de sus propiedades. Por eso se usa text con validación JSON.
    CHECK (coalesce(projection_text::jsonb ->> 'version' = version::text, false)),
    CHECK (coalesce(origin_text::jsonb ->> 'id' = batch_id, false)),
    CHECK (coalesce(projection_text::jsonb #>> '{batch,id}' = batch_id, false))
);

CREATE TABLE fianza_claim_event (
    batch_id text NOT NULL REFERENCES fianza_claim_registry(batch_id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
    version integer NOT NULL CHECK (version >= 0),
    operation_id text NOT NULL CHECK (length(operation_id) BETWEEN 1 AND 128),
    event_text text NOT NULL CHECK (jsonb_typeof(event_text::jsonb) = 'object'),
    PRIMARY KEY (batch_id, version),
    UNIQUE (batch_id, operation_id),
    CHECK (coalesce(event_text::jsonb ->> 'version' = version::text, false))
);

-- El ID canónico evita duplicar un crédito al presentarse un folio distinto
-- (por ejemplo el mismo crédito con número SADMIN confirmado después).
-- La futura migración deberá añadir la FK al Credito.id vigente. En el ensayo
-- la resolución de identidad se realiza por medio de un puerto inyectable.
-- Conserva una sola reclamación por ID a través de todo su historial. Una eventual
-- reapertura o nueva reclamación sobre un crédito excluido requerirá una transición
-- de ese expediente, evitando crear otra fila para el mismo ID.
CREATE TABLE fianza_claim_credit_identity (
    batch_id text NOT NULL REFERENCES fianza_claim_registry(batch_id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
    folio text NOT NULL CHECK (length(folio) BETWEEN 1 AND 42),
    credit_id integer NOT NULL UNIQUE CHECK (credit_id > 0),
    PRIMARY KEY (batch_id, folio)
);

-- Evidencia de Cartera por corte. Una nueva verificación no sustituye la previa
-- ni modifica la versión administrativa, los valores solicitados o los pagos.
CREATE TABLE fianza_claim_portfolio_cross (
    batch_id text NOT NULL REFERENCES fianza_claim_registry(batch_id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
    cut_at timestamptz NOT NULL CHECK (isfinite(cut_at)),
    recorded_at timestamptz NOT NULL CHECK (isfinite(recorded_at)),
    recorded_by text NOT NULL CHECK (length(recorded_by) BETWEEN 1 AND 80),
    operation_id text NOT NULL CHECK (operation_id ~ '^[0-9A-Za-z_-]{16,80}$'),
    snapshot_text text NOT NULL CHECK (jsonb_typeof(snapshot_text::jsonb) = 'object'),
    PRIMARY KEY (batch_id, cut_at),
    UNIQUE (batch_id, operation_id),
    CHECK (cut_at <= recorded_at),
    CHECK (coalesce(snapshot_text::jsonb ->> 'batchId' = batch_id, false)),
    CHECK (coalesce((snapshot_text::jsonb ->> 'asOf')::timestamptz = cut_at, false))
);

CREATE FUNCTION fianza_claim_event_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'El historial de reclamaciones es de solo incorporación';
END;
$$;

CREATE TRIGGER fianza_claim_event_protect_changes
    BEFORE UPDATE OR DELETE ON fianza_claim_event
    FOR EACH ROW EXECUTE FUNCTION fianza_claim_event_immutable();

CREATE TRIGGER fianza_claim_event_protect_truncate
    BEFORE TRUNCATE ON fianza_claim_event
    FOR EACH STATEMENT EXECUTE FUNCTION fianza_claim_event_immutable();

CREATE TRIGGER fianza_claim_credit_protect_changes
    BEFORE UPDATE OR DELETE ON fianza_claim_credit_identity
    FOR EACH ROW EXECUTE FUNCTION fianza_claim_event_immutable();

CREATE TRIGGER fianza_claim_credit_protect_truncate
    BEFORE TRUNCATE ON fianza_claim_credit_identity
    FOR EACH STATEMENT EXECUTE FUNCTION fianza_claim_event_immutable();

CREATE TRIGGER fianza_claim_cross_protect_changes
    BEFORE UPDATE OR DELETE ON fianza_claim_portfolio_cross
    FOR EACH ROW EXECUTE FUNCTION fianza_claim_event_immutable();

CREATE TRIGGER fianza_claim_cross_protect_truncate
    BEFORE TRUNCATE ON fianza_claim_portfolio_cross
    FOR EACH STATEMENT EXECUTE FUNCTION fianza_claim_event_immutable();

CREATE FUNCTION fianza_claim_registry_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'El lote debe conservarse';
    END IF;
    IF NEW.batch_id IS DISTINCT FROM OLD.batch_id OR
       NEW.origin_text IS DISTINCT FROM OLD.origin_text OR
       NEW.load_actor IS DISTINCT FROM OLD.load_actor OR
       NEW.load_operation IS DISTINCT FROM OLD.load_operation OR
       NEW.loaded_at IS DISTINCT FROM OLD.loaded_at OR
       NEW.load_kind IS DISTINCT FROM OLD.load_kind OR
       NEW.loaded_version IS DISTINCT FROM OLD.loaded_version OR
       NEW.version <> OLD.version + 1 THEN
        RAISE EXCEPTION 'No se permite modificar el origen ni saltar versiones';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM fianza_claim_event
      WHERE batch_id = OLD.batch_id AND version = NEW.version
    ) THEN
        RAISE EXCEPTION 'Falta el evento de la nueva versión';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER fianza_claim_registry_protect
    BEFORE UPDATE OR DELETE ON fianza_claim_registry
    FOR EACH ROW EXECUTE FUNCTION fianza_claim_registry_guard();

CREATE TRIGGER fianza_claim_registry_protect_truncate
    BEFORE TRUNCATE ON fianza_claim_registry
    FOR EACH STATEMENT EXECUTE FUNCTION fianza_claim_event_immutable();

