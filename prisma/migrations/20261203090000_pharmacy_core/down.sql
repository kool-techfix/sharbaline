-- Reverse of pharmacy_core: dev/test or a reviewed rollback only. Drops the drug catalogue, every
-- batch and the whole stock ledger. The guards are triggers on the tables, so they go with them.
DROP VIEW IF EXISTS "stock_ledger_drift";
DROP TABLE IF EXISTS "stock_take_count";
DROP TABLE IF EXISTS "stock_movement_review";
DROP TABLE IF EXISTS "stock_movement";
DROP TABLE IF EXISTS "stock_take";
DROP TABLE IF EXISTS "stock_batch";
DROP TABLE IF EXISTS "drug_allergen";
DROP TABLE IF EXISTS "drug";
DROP TABLE IF EXISTS "allergen_group";
DROP TABLE IF EXISTS "drug_alternative_group";
DROP FUNCTION IF EXISTS stock_take_guard();
DROP FUNCTION IF EXISTS stock_movement_review_guard();
DROP FUNCTION IF EXISTS stock_batch_guard();
DROP FUNCTION IF EXISTS stock_movement_apply();
DROP FUNCTION IF EXISTS hospital_today();
DROP TYPE IF EXISTS "StockReviewOutcome";
DROP TYPE IF EXISTS "StockMovementType";
