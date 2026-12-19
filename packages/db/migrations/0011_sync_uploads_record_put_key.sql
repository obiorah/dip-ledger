-- DEV-05: a record created on a device is applied once, whatever opId it is re-uploaded under.
-- Reversible: DROP INDEX "sync_uploads_record_put_key";
CREATE UNIQUE INDEX "sync_uploads_record_put_key" ON "sync_uploads" USING btree ("tenant_id","table_name","record_id") WHERE "sync_uploads"."op" = 'PUT' AND "sync_uploads"."status" IN ('applied', 'held');