-- Reverse of local_draft_keys. Dropping the table destroys every device's local-draft key, so
-- any typing still only on a device can no longer be read (it never reached the record).
DROP TABLE IF EXISTS "local_draft_key";
