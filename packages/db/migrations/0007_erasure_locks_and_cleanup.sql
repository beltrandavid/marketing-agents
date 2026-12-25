-- Fixes from the review of 0005 and 0006, before either was merged.
-- - erase_person locks the person's contact points, roles, and leads before it cleans anything. Before, a source,
--   consent record, or score written at the same moment could commit after the cleanup had passed it and be left
--   behind. It sets its marker in its body, as 0006 now does, so a role that is not a superuser can create it.
-- - An erased contact point also loses its deliverability result, check time, and verifier, and the
--   contact_points_erased check now requires that, so only the channel and normalized value remain.
-- - entity_review_items.candidate_key: what makes a later sighting the same candidate, so one question is asked
--   once and an operator's decision is applied to the next sighting. Nullable, no default: no rewrite.
-- - people.normalized_name and match_key are computed again under the name rules as they are now: a leading
--   honorific and a trailing suffix are dropped and "Last, First" is turned around. The expression repeats
--   normalizePersonName and personMatchKey in packages/core/src/entities/people.ts; a test compares the two.
-- - Still to do when the app gets its own database role (WI-04): GRANT EXECUTE ON FUNCTION erase_person to that
--   role. 0006 revoked it from everyone, and only the owner can run it until then.
-- One function replaced, one check constraint swapped, one nullable column and one index added, two UPDATEs. The
-- UPDATEs, the new check, and the index scan people, contact_points, and entity_review_items, which are empty or
-- small before first deployment; no rewrite, brief locks. Fix forward with a new migration.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
SET LOCAL statement_timeout = '30s';--> statement-breakpoint
CREATE OR REPLACE FUNCTION erase_person(p_tenant uuid, p_person uuid, p_actor text) RETURNS jsonb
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
  -- Every row about the person is locked before anything is cleaned. A writer that already holds one of them
  -- (adding a source, a consent record, a deliverability check, or a score) finishes first, so the cleanup below
  -- sees what it wrote; a writer that comes later waits, then finds the row erased or gone.
  SELECT coalesce(array_agg(id), '{}') INTO point_ids FROM (
    SELECT id FROM contact_points WHERE tenant_id = p_tenant AND person_id = p_person ORDER BY id FOR UPDATE) held;
  SELECT coalesce(array_agg(id), '{}') INTO employment_ids FROM (
    SELECT id FROM employments WHERE tenant_id = p_tenant AND person_id = p_person ORDER BY id FOR UPDATE) held;
  SELECT coalesce(array_agg(id), '{}') INTO lead_ids FROM (
    SELECT id FROM leads WHERE tenant_id = p_tenant AND person_id = p_person ORDER BY id FOR UPDATE) held;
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
        permitted_uses = '{}', deliverability = 'unverified', deliverability_checked_at = NULL,
        deliverability_verifier = NULL, erased_at = now(), version = version + 1
    WHERE tenant_id = p_tenant AND id = ANY (point_ids);
  DELETE FROM people WHERE tenant_id = p_tenant AND id = p_person;
  PERFORM set_config('marketing.erasing', 'off', true);

  RETURN jsonb_build_object(
    'contactPoints', cardinality(point_ids), 'roles', cardinality(employment_ids),
    'leads', cardinality(lead_ids), 'reviewItems', cardinality(review_ids));
END;
$$;--> statement-breakpoint
UPDATE "contact_points"
  SET "deliverability" = 'unverified', "deliverability_checked_at" = NULL, "deliverability_verifier" = NULL
  WHERE "erased_at" IS NOT NULL
    AND ("deliverability" <> 'unverified' OR "deliverability_checked_at" IS NOT NULL OR "deliverability_verifier" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "contact_points" DROP CONSTRAINT "contact_points_erased";--> statement-breakpoint
ALTER TABLE "contact_points" ADD CONSTRAINT "contact_points_erased" CHECK ("contact_points"."erased_at" IS NULL OR ("contact_points"."organization_id" IS NULL AND "contact_points"."person_id" IS NULL AND "contact_points"."value" = "contact_points"."normalized_value" AND cardinality("contact_points"."permitted_uses") = 0 AND "contact_points"."deliverability" = 'unverified' AND "contact_points"."deliverability_checked_at" IS NULL AND "contact_points"."deliverability_verifier" IS NULL));--> statement-breakpoint
ALTER TABLE "entity_review_items" ADD COLUMN "candidate_key" text;--> statement-breakpoint
CREATE INDEX "entity_review_items_candidate_idx" ON "entity_review_items" USING btree ("tenant_id","entity_type","candidate_key","created_at");--> statement-breakpoint
UPDATE "people" AS p
  SET "normalized_name" = k.name,
      "match_key" = CASE WHEN position(' ' in k.name) > 0 THEN left(k.name, 1) || ' ' || regexp_replace(k.name, '^.* ', '') ELSE k.name END
  FROM (
    SELECT id, tenant_id,
      regexp_replace(regexp_replace(cleaned, '^((mr|mrs|ms|miss|mx|dr|prof|professor|sir|rev) )+(?=\S)', ''), '( (jr|sr|ii|iii|iv|phd|md|esq|cpa|mba|dds))+$', '') AS name
    FROM (
      SELECT id, tenant_id, trim(regexp_replace(regexp_replace(ordered, '[''’.]', '', 'g'), '[^[:alnum:]]+', ' ', 'g')) AS cleaned
      FROM (
        SELECT id, tenant_id,
          CASE WHEN base ~ '^[^,]+,[^,]+$'
                AND trim(regexp_replace(regexp_replace(split_part(base, ',', 2), '[''’.]', '', 'g'), '[^[:alnum:]]+', ' ', 'g'))
                    !~ '^(jr|sr|ii|iii|iv|phd|md|esq|cpa|mba|dds)( (jr|sr|ii|iii|iv|phd|md|esq|cpa|mba|dds))*$'
               THEN split_part(base, ',', 2) || ' ' || split_part(base, ',', 1)
               ELSE base END AS ordered
        FROM (
          SELECT id, tenant_id, lower(regexp_replace(normalize("full_name", NFKD), '[\u0300-\u036f]', '', 'g')) AS base FROM "people"
        ) AS based
      ) AS swapped
    ) AS cleaned_names
  ) AS k
  WHERE p.id = k.id AND p.tenant_id = k.tenant_id;
