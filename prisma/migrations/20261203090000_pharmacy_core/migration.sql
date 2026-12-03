-- Migration: pharmacy core (M5a; D-006, D-009, D-042)
-- Prisma-generated DDL first, then hand-written SQL (D-001). Hand-written objects:
--   indexes   drug_identity_unique, drug_alternative_group_name_unique, allergen_group_name_unique,
--             stock_take_one_open (partial unique), stock_movement_needs_review (partial)
--   checks    drug_*, *_group_name, stock_batch_*, stock_movement_*, stock_movement_review_*,
--             stock_take_*, stock_take_count_*
--   function  hospital_today()             today's date in Africa/Lagos (expiry is a hospital date)
--   function  stock_movement_apply()       BEFORE INSERT: checks the row against its batch, then
--                                          applies quantity_delta to stock_batch.quantity_on_hand
--   function  stock_batch_guard()          identity fixed; quantity changes only through a movement
--   function  stock_movement_review_guard() only flagged movements, once, never by their own actor
--   function  stock_take_guard()           a completed stock take and its counts never change
--   view      stock_ledger_drift           batches whose cache differs from their ledger (should be empty)
--   triggers  append-only guards on stock_movement and stock_movement_review; no deletes on drug,
--             stock_batch, stock_take, stock_take_count and the groups; the guards above
--   grants    hms_app: no UPDATE/DELETE/TRUNCATE on the append-only tables, no DELETE/TRUNCATE on
--             the others (drug_allergen rows are catalogue links and may be removed)
-- Safe on existing data: new tables only. Reverse: down.sql in this folder.
-- CreateEnum
CREATE TYPE "StockMovementType" AS ENUM ('receive', 'dispense', 'adjust', 'expire');

-- CreateEnum
CREATE TYPE "StockReviewOutcome" AS ENUM ('accepted', 'queried');

-- CreateTable
CREATE TABLE "drug_alternative_group" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "drug_alternative_group_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "allergen_group" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "allergen_group_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "drug" (
    "id" UUID NOT NULL,
    "generic_name" TEXT NOT NULL,
    "brand_name" TEXT,
    "strength" TEXT NOT NULL,
    "form" TEXT NOT NULL,
    "dispensing_unit" TEXT NOT NULL,
    "alternative_group_id" UUID,
    "low_stock_threshold" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "drug_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "drug_allergen" (
    "drug_id" UUID NOT NULL,
    "allergen_group_id" UUID NOT NULL,

    CONSTRAINT "drug_allergen_pkey" PRIMARY KEY ("drug_id","allergen_group_id")
);

-- CreateTable
CREATE TABLE "stock_batch" (
    "id" UUID NOT NULL,
    "drug_id" UUID NOT NULL,
    "batch_number" TEXT NOT NULL,
    "expiry_date" DATE NOT NULL,
    "supplier" TEXT,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "quantity_on_hand" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "stock_batch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_movement" (
    "id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "drug_id" UUID NOT NULL,
    "type" "StockMovementType" NOT NULL,
    "quantity_delta" INTEGER NOT NULL,
    "reason" TEXT,
    "stock_take_id" UUID,
    "corrects_movement_id" UUID,
    "requires_review" BOOLEAN NOT NULL,
    "actor_id" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_movement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_movement_review" (
    "id" UUID NOT NULL,
    "movement_id" UUID NOT NULL,
    "reviewer_id" UUID NOT NULL,
    "outcome" "StockReviewOutcome" NOT NULL,
    "comment" TEXT,
    "reviewed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_movement_review_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_take" (
    "id" UUID NOT NULL,
    "started_by_id" UUID NOT NULL,
    "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_by_id" UUID,
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "stock_take_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_take_count" (
    "stock_take_id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "counted_quantity" INTEGER NOT NULL,
    "expected_quantity" INTEGER NOT NULL,
    "counted_by_id" UUID NOT NULL,
    "counted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_take_count_pkey" PRIMARY KEY ("stock_take_id","batch_id")
);

-- CreateIndex
CREATE INDEX "drug_alternative_group_id_idx" ON "drug"("alternative_group_id");

-- CreateIndex
CREATE INDEX "drug_allergen_allergen_group_id_idx" ON "drug_allergen"("allergen_group_id");

-- CreateIndex
CREATE INDEX "stock_batch_drug_id_expiry_date_idx" ON "stock_batch"("drug_id", "expiry_date");

-- CreateIndex
CREATE UNIQUE INDEX "stock_batch_drug_id_batch_number_expiry_date_key" ON "stock_batch"("drug_id", "batch_number", "expiry_date");

-- CreateIndex
CREATE INDEX "stock_movement_batch_id_occurred_at_idx" ON "stock_movement"("batch_id", "occurred_at");

-- CreateIndex
CREATE INDEX "stock_movement_drug_id_occurred_at_idx" ON "stock_movement"("drug_id", "occurred_at");

-- CreateIndex
CREATE INDEX "stock_movement_occurred_at_idx" ON "stock_movement"("occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "stock_movement_review_movement_id_key" ON "stock_movement_review"("movement_id");

-- AddForeignKey
ALTER TABLE "drug" ADD CONSTRAINT "drug_alternative_group_id_fkey" FOREIGN KEY ("alternative_group_id") REFERENCES "drug_alternative_group"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drug_allergen" ADD CONSTRAINT "drug_allergen_drug_id_fkey" FOREIGN KEY ("drug_id") REFERENCES "drug"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drug_allergen" ADD CONSTRAINT "drug_allergen_allergen_group_id_fkey" FOREIGN KEY ("allergen_group_id") REFERENCES "allergen_group"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_batch" ADD CONSTRAINT "stock_batch_drug_id_fkey" FOREIGN KEY ("drug_id") REFERENCES "drug"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "stock_batch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_drug_id_fkey" FOREIGN KEY ("drug_id") REFERENCES "drug"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_stock_take_id_fkey" FOREIGN KEY ("stock_take_id") REFERENCES "stock_take"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_corrects_movement_id_fkey" FOREIGN KEY ("corrects_movement_id") REFERENCES "stock_movement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movement_review" ADD CONSTRAINT "stock_movement_review_movement_id_fkey" FOREIGN KEY ("movement_id") REFERENCES "stock_movement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_take_count" ADD CONSTRAINT "stock_take_count_stock_take_id_fkey" FOREIGN KEY ("stock_take_id") REFERENCES "stock_take"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_take_count" ADD CONSTRAINT "stock_take_count_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "stock_batch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- ===================== Hand-written SQL (not managed by Prisma) =====================

CREATE FUNCTION hospital_today() RETURNS date
LANGUAGE sql STABLE AS $$ SELECT (now() AT TIME ZONE 'Africa/Lagos')::date $$;

-- Catalogue names are unique ignoring case and surrounding spaces.
CREATE UNIQUE INDEX "drug_identity_unique" ON "drug" (
  lower(btrim("generic_name")), lower(btrim(coalesce("brand_name", ''))), lower(btrim("strength")), lower(btrim("form")));
CREATE UNIQUE INDEX "drug_alternative_group_name_unique" ON "drug_alternative_group" (lower(btrim("name")));
CREATE UNIQUE INDEX "allergen_group_name_unique" ON "allergen_group" (lower(btrim("name")));

ALTER TABLE "drug"
  ADD CONSTRAINT "drug_lengths" CHECK (
    char_length(btrim("generic_name")) BETWEEN 1 AND 120
    AND ("brand_name" IS NULL OR char_length(btrim("brand_name")) BETWEEN 1 AND 120)
    AND char_length(btrim("strength")) BETWEEN 1 AND 40
    AND char_length(btrim("form")) BETWEEN 1 AND 40
    AND char_length(btrim("dispensing_unit")) BETWEEN 1 AND 40),
  ADD CONSTRAINT "drug_threshold" CHECK ("low_stock_threshold" BETWEEN 0 AND 1000000);
ALTER TABLE "drug_alternative_group"
  ADD CONSTRAINT "drug_alternative_group_name" CHECK (char_length(btrim("name")) BETWEEN 1 AND 120);
ALTER TABLE "allergen_group"
  ADD CONSTRAINT "allergen_group_name" CHECK (char_length(btrim("name")) BETWEEN 1 AND 120);

-- The backstop for rule 10: whatever the service does, a batch can't go below zero.
ALTER TABLE "stock_batch"
  ADD CONSTRAINT "stock_batch_not_negative" CHECK ("quantity_on_hand" >= 0),
  ADD CONSTRAINT "stock_batch_lengths" CHECK (
    char_length(btrim("batch_number")) BETWEEN 1 AND 60
    AND ("supplier" IS NULL OR char_length(btrim("supplier")) BETWEEN 1 AND 120));

ALTER TABLE "stock_movement"
  ADD CONSTRAINT "stock_movement_sign" CHECK (
    CASE "type"
      WHEN 'receive' THEN "quantity_delta" > 0
      WHEN 'dispense' THEN "quantity_delta" < 0
      WHEN 'expire' THEN "quantity_delta" < 0
      ELSE "quantity_delta" <> 0
    END),
  ADD CONSTRAINT "stock_movement_reason" CHECK (
    ("reason" IS NULL OR char_length(btrim("reason")) BETWEEN 3 AND 500)
    AND ("type" <> 'adjust' OR "reason" IS NOT NULL)),
  -- Only adjustments correct or reconcile, and every adjustment goes to admin review (D-042).
  ADD CONSTRAINT "stock_movement_adjust_only" CHECK (
    ("type" = 'adjust' OR ("corrects_movement_id" IS NULL AND "stock_take_id" IS NULL))
    AND "corrects_movement_id" IS DISTINCT FROM "id"),
  ADD CONSTRAINT "stock_movement_review_flag" CHECK ("requires_review" = ("type" = 'adjust'));

CREATE INDEX "stock_movement_needs_review" ON "stock_movement" ("occurred_at") WHERE "requires_review";

ALTER TABLE "stock_movement_review"
  ADD CONSTRAINT "stock_movement_review_comment" CHECK (
    ("comment" IS NULL OR char_length(btrim("comment")) BETWEEN 3 AND 1000)
    AND ("outcome" <> 'queried' OR "comment" IS NOT NULL));

CREATE UNIQUE INDEX "stock_take_one_open" ON "stock_take" ((true)) WHERE "completed_at" IS NULL;
ALTER TABLE "stock_take"
  ADD CONSTRAINT "stock_take_completed" CHECK (
    ("completed_at" IS NULL) = ("completed_by_id" IS NULL)
    AND ("completed_at" IS NULL OR "completed_at" >= "started_at"));
ALTER TABLE "stock_take_count"
  ADD CONSTRAINT "stock_take_count_quantities" CHECK (
    "counted_quantity" BETWEEN 0 AND 10000000 AND "expected_quantity" >= 0);

-- Every quantity change is a ledger row, and the row moves the batch's cached quantity in the
-- same statement: the cache can't drift from the ledger, and two movements on one batch queue on
-- its row lock. Runs BEFORE INSERT so a refused movement never exists.
CREATE FUNCTION stock_movement_apply() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  b record;
  corrected record;
BEGIN
  SELECT drug_id, expiry_date INTO b FROM stock_batch WHERE id = NEW.batch_id;
  IF NOT FOUND OR b.drug_id <> NEW.drug_id THEN
    RAISE EXCEPTION 'a stock movement must name its batch''s drug' USING ERRCODE = 'HM007';
  END IF;
  -- Expired batches are never dispensed from (D-006).
  IF NEW.type = 'dispense' AND b.expiry_date < hospital_today() THEN
    RAISE EXCEPTION 'cannot dispense from an expired batch' USING ERRCODE = 'HM008';
  END IF;
  IF NEW.corrects_movement_id IS NOT NULL THEN
    SELECT batch_id INTO corrected FROM stock_movement WHERE id = NEW.corrects_movement_id;
    IF NOT FOUND OR corrected.batch_id <> NEW.batch_id THEN
      RAISE EXCEPTION 'a correction must be on the same batch as the movement it corrects' USING ERRCODE = 'HM007';
    END IF;
  END IF;
  -- The CHECK on stock_batch refuses this if it would take the batch below zero.
  UPDATE stock_batch SET quantity_on_hand = quantity_on_hand + NEW.quantity_delta WHERE id = NEW.batch_id;
  RETURN NEW;
END
$$;

CREATE TRIGGER "stock_movement_apply" BEFORE INSERT ON "stock_movement"
  FOR EACH ROW EXECUTE FUNCTION stock_movement_apply();

-- A batch's identity never changes, and its quantity only moves with a ledger row (the update
-- made by stock_movement_apply, one trigger level down). New batches start at zero.
CREATE FUNCTION stock_batch_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.quantity_on_hand <> 0 THEN
      RAISE EXCEPTION 'a batch starts empty; stock arrives through a receive movement' USING ERRCODE = 'HM007';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.drug_id IS DISTINCT FROM OLD.drug_id
     OR NEW.batch_number IS DISTINCT FROM OLD.batch_number OR NEW.expiry_date IS DISTINCT FROM OLD.expiry_date
     OR NEW.received_at IS DISTINCT FROM OLD.received_at THEN
    RAISE EXCEPTION 'a batch''s drug, number, expiry and receipt cannot change' USING ERRCODE = 'HM003';
  END IF;
  IF NEW.quantity_on_hand IS DISTINCT FROM OLD.quantity_on_hand AND pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'stock quantity changes only through a stock movement' USING ERRCODE = 'HM007';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "stock_batch_guard" BEFORE INSERT OR UPDATE ON "stock_batch"
  FOR EACH ROW EXECUTE FUNCTION stock_batch_guard();

CREATE FUNCTION stock_movement_review_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  m record;
BEGIN
  SELECT requires_review, actor_id INTO m FROM stock_movement WHERE id = NEW.movement_id;
  IF NOT FOUND OR NOT m.requires_review THEN
    RAISE EXCEPTION 'only movements flagged for review can be reviewed' USING ERRCODE = 'HM005';
  END IF;
  IF m.actor_id = NEW.reviewer_id THEN
    RAISE EXCEPTION 'a stock correction must be reviewed by someone else' USING ERRCODE = 'HM005';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "stock_movement_review_guard" BEFORE INSERT ON "stock_movement_review"
  FOR EACH ROW EXECUTE FUNCTION stock_movement_review_guard();

-- Counts change only while their stock take is open; completing it is the one update it gets.
CREATE FUNCTION stock_take_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  take_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'stock_take' THEN
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.started_by_id IS DISTINCT FROM OLD.started_by_id
       OR NEW.started_at IS DISTINCT FROM OLD.started_at OR OLD.completed_at IS NOT NULL THEN
      RAISE EXCEPTION 'a stock take can only be completed, once' USING ERRCODE = 'HM003';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.stock_take_id IS DISTINCT FROM OLD.stock_take_id OR NEW.batch_id IS DISTINCT FROM OLD.batch_id) THEN
    RAISE EXCEPTION 'a count stays with its stock take and batch' USING ERRCODE = 'HM003';
  END IF;
  take_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.stock_take_id ELSE NEW.stock_take_id END;
  IF EXISTS (SELECT 1 FROM stock_take WHERE id = take_id AND completed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'a completed stock take cannot change' USING ERRCODE = 'HM003';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;

CREATE TRIGGER "stock_take_guard" BEFORE UPDATE ON "stock_take"
  FOR EACH ROW EXECUTE FUNCTION stock_take_guard();
CREATE TRIGGER "stock_take_count_guard" BEFORE INSERT OR UPDATE ON "stock_take_count"
  FOR EACH ROW EXECUTE FUNCTION stock_take_guard();

-- Rule 10's invariant, checked by `pnpm stock:check` and the tests. Empty means healthy.
CREATE VIEW "stock_ledger_drift" AS
  SELECT b.id AS batch_id, b.drug_id, b.quantity_on_hand, coalesce(sum(m.quantity_delta), 0)::int AS ledger_sum
  FROM stock_batch b LEFT JOIN stock_movement m ON m.batch_id = b.id
  GROUP BY b.id
  HAVING b.quantity_on_hand <> coalesce(sum(m.quantity_delta), 0);

-- Append-only (rule 9) and never-deleted tables. Triggers, so it holds for every login.
CREATE TRIGGER "stock_movement_no_update_delete" BEFORE UPDATE OR DELETE ON "stock_movement"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER "stock_movement_no_truncate" BEFORE TRUNCATE ON "stock_movement"
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER "stock_movement_review_no_update_delete" BEFORE UPDATE OR DELETE ON "stock_movement_review"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER "stock_movement_review_no_truncate" BEFORE TRUNCATE ON "stock_movement_review"
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER "drug_no_delete" BEFORE DELETE ON "drug" FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER "drug_no_truncate" BEFORE TRUNCATE ON "drug" FOR EACH STATEMENT EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER "stock_batch_no_delete" BEFORE DELETE ON "stock_batch" FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER "stock_batch_no_truncate" BEFORE TRUNCATE ON "stock_batch" FOR EACH STATEMENT EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER "stock_take_no_delete" BEFORE DELETE ON "stock_take" FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER "stock_take_no_truncate" BEFORE TRUNCATE ON "stock_take" FOR EACH STATEMENT EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER "stock_take_count_no_delete" BEFORE DELETE ON "stock_take_count" FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER "stock_take_count_no_truncate" BEFORE TRUNCATE ON "stock_take_count" FOR EACH STATEMENT EXECUTE FUNCTION forbid_delete();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hms_app') THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON "stock_movement", "stock_movement_review" FROM hms_app;
    REVOKE DELETE, TRUNCATE ON "drug", "stock_batch", "stock_take", "stock_take_count",
      "drug_alternative_group", "allergen_group" FROM hms_app;
    REVOKE TRUNCATE ON "drug_allergen" FROM hms_app;
    GRANT SELECT ON "stock_ledger_drift" TO hms_app;
  END IF;
END
$$;
