-- A fix from the third review round of 0005 to 0008, before any of them was merged.
-- erase_person also deletes queued candidates that list one of the person's addresses under a name the name rule
-- of 0008 does not connect to them: "Bob Smith" queued with the address that "Robert Smith" is later stored with.
-- 0008's header says a same-named candidate who is someone else is queued again by the next sighting; if nobody
-- of that name is left to compare with, the next sighting stores them instead. Everything else is as in 0008.
-- One function replaced; no table is changed or scanned by the migration itself. Fix forward with a new migration.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
SET LOCAL statement_timeout = '30s';--> statement-breakpoint
CREATE OR REPLACE FUNCTION erase_person(p_tenant uuid, p_person uuid, p_actor text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  erased CONSTANT jsonb := '{"erased": true}';
  person_name text;
  point_ids uuid[];
  point_keys text[];
  employment_ids uuid[];
  lead_ids uuid[];
  review_ids uuid[];
  subject_ids text[];
BEGIN
  SELECT normalized_name INTO person_name FROM people WHERE tenant_id = p_tenant AND id = p_person FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  -- Every row about the person is locked before anything is cleaned. A writer that already holds one of them
  -- (adding a source, a consent record, a deliverability check, or a score) finishes first, so the cleanup below
  -- sees what it wrote; a writer that comes later waits, then finds the row erased or gone.
  SELECT coalesce(array_agg(id), '{}') INTO point_ids FROM (
    SELECT id FROM contact_points WHERE tenant_id = p_tenant AND person_id = p_person ORDER BY id FOR UPDATE) held;
  SELECT coalesce(array_agg(id), '{}') INTO employment_ids FROM (
    SELECT id FROM employments WHERE tenant_id = p_tenant AND person_id = p_person ORDER BY id FOR UPDATE) held;
  SELECT coalesce(array_agg(id), '{}') INTO lead_ids FROM (
    SELECT id FROM leads WHERE tenant_id = p_tenant AND person_id = p_person ORDER BY id FOR UPDATE) held;
  SELECT coalesce(array_agg(channel::text || ':' || normalized_value), '{}') INTO point_keys
    FROM contact_points WHERE tenant_id = p_tenant AND id = ANY (point_ids);
  -- A queued item that names this person as a possible match holds a candidate who may be them, so it goes too.
  -- So does an open or rejected item that does not name them but holds a candidate whose name is theirs or a
  -- shortened form of it (the rule of isNameVariant in packages/core/src/entities/people.ts): it may have been
  -- queued before the person was stored. The name is the first part of candidate_key. If that candidate is
  -- someone else, the next crawl sees them again. An item decided as another person is that person's.
  -- An item in any state whose candidate lists one of the person's addresses goes as well, whatever name it was
  -- listed under (a nickname is not a shortened form): candidate_key holds the candidate's own addresses as
  -- channel:value parts after the name, organization, and title.
  SELECT coalesce(array_agg(i.id), '{}') INTO review_ids
    FROM entity_review_items i
    CROSS JOIN LATERAL (SELECT split_part(i.candidate_key, '|', 1) AS name) c
    WHERE i.tenant_id = p_tenant AND i.entity_type = 'person' AND (
      i.resolved_entity_id = p_person
      OR p_person = ANY (i.matched_ids)
      OR (i.candidate_key IS NOT NULL AND string_to_array(i.candidate_key, '|') && point_keys)
      OR (i.status IN ('open', 'rejected') AND i.candidate_key IS NOT NULL AND (
        c.name = person_name
        OR (position(' ' in c.name) > 0 AND position(' ' in person_name) > 0
          AND regexp_replace(c.name, '^.* ', '') = regexp_replace(person_name, '^.* ', '')
          AND (starts_with(split_part(c.name, ' ', 1), split_part(person_name, ' ', 1))
            OR starts_with(split_part(person_name, ' ', 1), split_part(c.name, ' ', 1)))))));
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
        permitted_uses = '{}', deliverability = 'unverified', deliverability_checked_at = NULL,
        deliverability_verifier = NULL, erased_at = now(), version = version + 1
    WHERE tenant_id = p_tenant AND id = ANY (point_ids);
  DELETE FROM people WHERE tenant_id = p_tenant AND id = p_person;
  PERFORM set_config('marketing.erasing', 'off', true);

  RETURN jsonb_build_object(
    'contactPoints', cardinality(point_ids), 'roles', cardinality(employment_ids),
    'leads', cardinality(lead_ids), 'reviewItems', cardinality(review_ids));
END;
$$;
