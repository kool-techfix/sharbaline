-- Migration: local draft keys (D-013, D-041)
-- Prisma-generated DDL first, then hand-written SQL (D-001). Hand-written objects:
--   checks    local_draft_key_salt_length (32 bytes), local_draft_key_expiry_after_issue
--   grants    hms_app: full DML (rows are deleted to destroy a device's key); no TRUNCATE
-- Safe on existing data: new table only. Reverse: down.sql in this folder.

-- CreateTable
CREATE TABLE "local_draft_key" (
    "user_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "salt" BYTEA NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_issued_at" TIMESTAMPTZ(6) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "local_draft_key_pkey" PRIMARY KEY ("user_id","device_id")
);

-- AddForeignKey
ALTER TABLE "local_draft_key" ADD CONSTRAINT "local_draft_key_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "local_draft_key" ADD CONSTRAINT "local_draft_key_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "device"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written below this line.

ALTER TABLE "local_draft_key"
  ADD CONSTRAINT "local_draft_key_salt_length" CHECK (octet_length("salt") = 32),
  ADD CONSTRAINT "local_draft_key_expiry_after_issue" CHECK ("expires_at" > "last_issued_at");

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hms_app') THEN
    REVOKE TRUNCATE ON "local_draft_key" FROM hms_app;
  END IF;
END
$$;
