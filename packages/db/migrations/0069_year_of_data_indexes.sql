CREATE INDEX "audit_log_action_idx" ON "audit_log" USING btree ("tenant_id","action","server_at");--> statement-breakpoint
CREATE INDEX "audit_log_device_person_idx" ON "audit_log" USING btree ("tenant_id","device_id","user_id");--> statement-breakpoint
CREATE INDEX "sync_uploads_attention_idx" ON "sync_uploads" USING btree ("tenant_id","received_at") WHERE "sync_uploads"."status" IN ('held', 'rejected') OR "sync_uploads"."code" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "shift_closing_segments_shift_idx" ON "shift_closing_segments" USING btree ("tenant_id","shift_id");--> statement-breakpoint
CREATE INDEX "shift_nozzles_shift_idx" ON "shift_nozzles" USING btree ("tenant_id","shift_id");