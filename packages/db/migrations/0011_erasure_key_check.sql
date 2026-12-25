-- From the adversarial review of the erased-person markers (finding N9): nothing compared the keys of the
-- worker and the console. A process holding another ERASURE_MARKER_KEY hashed a name differently and stored
-- an erased person again without an error.
-- - New table erasure_key_check, one row for the whole database: a keyed hash of a constant, written by the
--   first process that uses its key. Every process compares its own value with it once per open database and
--   refuses to write or erase people when they differ. The value says nothing about a person.
-- - If the row was written with a wrong key before anyone was erased (erased_person_markers is empty), delete
--   the row and start the apps with the right key. After an erasure the key that made the markers is the right one.
-- - Still to do when the app gets its own database role (WI-04): GRANT SELECT, INSERT on this table to it.
-- One new, empty table. Fix forward with a new migration.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
SET LOCAL statement_timeout = '30s';--> statement-breakpoint
CREATE TABLE "erasure_key_check" (
	"only" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"key_check" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "erasure_key_check_only" CHECK ("erasure_key_check"."only"),
	CONSTRAINT "erasure_key_check_hash" CHECK ("erasure_key_check"."key_check" ~ '^[0-9a-f]{64}$')
);
