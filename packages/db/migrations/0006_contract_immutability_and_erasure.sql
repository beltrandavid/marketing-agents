-- Contract versions become immutable, and one function may erase a person from the insert-only ledgers.
-- - contract_versions: content never changes and rows are never deleted; an unapproved version may be approved once.
-- - reject_ledger_change (from 0001) keeps rejecting every change, except the exact ones erase_person makes:
--   delete a provenance row, blank consent or suppression evidence, blank an event payload. Every other column must
--   stay as it was, so a decision, a date or a reason can never be altered. cost_entries has no exception.
-- - The exception needs both the marker that erase_person sets on itself and the table owner's rights, which the
--   function has through SECURITY DEFINER. Once the apps run as a role that does not own the tables, setting the
--   marker by hand is not enough.
-- Functions and triggers only: no rewrite, brief lock. Fix forward with a new migration.
-- Edited once before it was ever merged or applied outside a test database: as first written, erase_person carried
-- `SET marketing.erasing = 'on'`, which Postgres refuses from any role that is not a superuser, so the file could
-- not be applied on Neon at all and no later migration could have repaired that.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
SET LOCAL statement_timeout = '30s';--> statement-breakpoint
CREATE FUNCTION reject_contract_version_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.approved_at IS NULL AND NEW.approved_at IS NOT NULL
      AND to_jsonb(NEW) - 'approved_at' - 'approved_by' = to_jsonb(OLD) - 'approved_at' - 'approved_by' THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'contract_versions is immutable: % is not allowed', TG_OP USING ERRCODE = 'restrict_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER contract_versions_immutable BEFORE UPDATE OR DELETE ON contract_versions FOR EACH ROW EXECUTE FUNCTION reject_contract_version_change();--> statement-breakpoint
CREATE TRIGGER contract_versions_no_truncate BEFORE TRUNCATE ON contract_versions FOR EACH STATEMENT EXECUTE FUNCTION reject_contract_version_change();--> statement-breakpoint
CREATE OR REPLACE FUNCTION reject_ledger_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  erased CONSTANT jsonb := '{"erased": true}';
  blanked text;
BEGIN
  IF TG_LEVEL = 'ROW'
    AND current_setting('marketing.erasing', true) = 'on'
    AND current_user = (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = TG_RELID)
  THEN
    IF TG_OP = 'DELETE' AND TG_TABLE_NAME = 'field_provenance' THEN
      RETURN OLD;
    END IF;
    IF TG_OP = 'UPDATE' THEN
      blanked := CASE TG_TABLE_NAME
        WHEN 'consent_records' THEN 'evidence'
        WHEN 'suppressions' THEN 'evidence'
        WHEN 'events' THEN 'payload'
      END;
      IF blanked IS NOT NULL
        AND to_jsonb(NEW) -> blanked = erased
        AND to_jsonb(NEW) - blanked = to_jsonb(OLD) - blanked
      THEN
        RETURN NEW;
      END IF;
    END IF;
  END IF;
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;--> statement-breakpoint
-- Remove one person from a tenant. Each of their contact points keeps only its channel and normalized value, permits
-- no use, and gets an opt-out if it has none, so the person is not contacted again if the address is found again.
CREATE FUNCTION erase_person(p_tenant uuid, p_person uuid, p_actor text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  erased CONSTANT jsonb := '{"erased": true}';
  point_ids uuid[];
  employment_ids uuid[];
  lead_ids uuid[];
  review_ids uuid[];
  subject_ids text[];
BEGIN
  PERFORM 1 FROM people WHERE tenant_id = p_tenant AND id = p_person FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT coalesce(array_agg(id), '{}') INTO point_ids FROM contact_points WHERE tenant_id = p_tenant AND person_id = p_person;
  SELECT coalesce(array_agg(id), '{}') INTO employment_ids FROM employments WHERE tenant_id = p_tenant AND person_id = p_person;
  SELECT coalesce(array_agg(id), '{}') INTO lead_ids FROM leads WHERE tenant_id = p_tenant AND person_id = p_person;
  -- A queued item that names this person as a possible match holds a candidate who may be them, so it goes too.
  SELECT coalesce(array_agg(id), '{}') INTO review_ids FROM entity_review_items
    WHERE tenant_id = p_tenant AND entity_type = 'person' AND (resolved_entity_id = p_person OR p_person = ANY (matched_ids));
  subject_ids := (p_person || point_ids || employment_ids || lead_ids || review_ids)::text[];

  -- The marker that lets the ledger triggers accept the changes below. It is set here, in the body, and not with a
  -- SET clause on the function: only a superuser may attach a custom setting to a function, and the role that runs
  -- migrations on Neon is not one. It is set back before returning; if anything below fails, the failed statement's
  -- transaction or savepoint takes the setting back with it.
  PERFORM set_config('marketing.erasing', 'on', true);

  UPDATE consent_records SET evidence = erased
    WHERE tenant_id = p_tenant AND contact_point_id = ANY (point_ids) AND evidence <> erased;
  UPDATE suppressions SET evidence = erased
    WHERE tenant_id = p_tenant AND contact_point_id = ANY (point_ids) AND evidence <> erased;
  INSERT INTO suppressions (tenant_id, contact_point_id, channel, reason, evidence, effective_at, recorded_by)
    SELECT p_tenant, p.id, p.channel, 'opt_out', '{"source": "erasure_request"}', now(), p_actor
    FROM contact_points p
    WHERE p.tenant_id = p_tenant AND p.id = ANY (point_ids)
      AND NOT EXISTS (
        SELECT 1 FROM suppressions s
        WHERE s.tenant_id = p_tenant AND s.contact_point_id = p.id AND s.reason = 'opt_out'
      );
  UPDATE events SET payload = erased
    WHERE tenant_id = p_tenant AND subject_id = ANY (subject_ids) AND payload NOT IN (erased, '{}');

  DELETE FROM field_provenance WHERE tenant_id = p_tenant AND (
    (entity_type = 'person' AND entity_id = p_person)
    OR (entity_type = 'contact_point' AND entity_id = ANY (point_ids))
    OR (entity_type = 'employment' AND entity_id = ANY (employment_ids))
    OR (entity_type = 'lead' AND entity_id = ANY (lead_ids)));
  DELETE FROM scores WHERE tenant_id = p_tenant AND (
    (entity_type = 'person' AND entity_id = p_person) OR (entity_type = 'lead' AND entity_id = ANY (lead_ids)));
  DELETE FROM entity_review_items WHERE tenant_id = p_tenant AND id = ANY (review_ids);
  DELETE FROM employments WHERE tenant_id = p_tenant AND id = ANY (employment_ids);
  DELETE FROM leads WHERE tenant_id = p_tenant AND id = ANY (lead_ids);
  UPDATE contact_points
    SET value = normalized_value, person_id = NULL, organization_id = NULL, obtained_via = 'erased',
        permitted_uses = '{}', erased_at = now(), version = version + 1
    WHERE tenant_id = p_tenant AND id = ANY (point_ids);
  DELETE FROM people WHERE tenant_id = p_tenant AND id = p_person;
  PERFORM set_config('marketing.erasing', 'off', true);

  RETURN jsonb_build_object(
    'contactPoints', cardinality(point_ids), 'roles', cardinality(employment_ids),
    'leads', cardinality(lead_ids), 'reviewItems', cardinality(review_ids));
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION erase_person(uuid, uuid, text) FROM PUBLIC;
