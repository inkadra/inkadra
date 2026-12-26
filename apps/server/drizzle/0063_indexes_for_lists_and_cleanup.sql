DROP INDEX "audit_event_at_idx";--> statement-breakpoint
DROP INDEX "audit_event_action_idx";--> statement-breakpoint
-- lock-ok: runs during startup migration before serving traffic; partial index on 365-day bounded audit_event
CREATE INDEX "audit_event_target_idx" ON "audit_event" USING btree ("target_type","target_id") WHERE "audit_event"."target_type" is not null and "audit_event"."target_id" is not null;--> statement-breakpoint
-- lock-ok: runs during startup migration before serving traffic; partial index on boards with covers
CREATE INDEX "board_cover_asset_idx" ON "board" USING btree ("cover_asset_id") WHERE "board"."cover_asset_id" is not null;--> statement-breakpoint
-- lock-ok: runs during startup migration before serving traffic; small invitation table
CREATE INDEX "invitation_inviter_created_idx" ON "invitation" USING btree ("invited_by","created_at") WHERE "invitation"."invited_by" is not null;--> statement-breakpoint
-- lock-ok: runs during startup migration before serving traffic; small invitation table
CREATE INDEX "invitation_expires_idx" ON "invitation" USING btree ("expires_at");--> statement-breakpoint
-- lock-ok: runs during startup migration before serving traffic; partial index on revoked invitations
CREATE INDEX "invitation_revoked_idx" ON "invitation" USING btree ("revoked_at") WHERE "invitation"."revoked_at" is not null;--> statement-breakpoint
-- lock-ok: runs during startup migration before serving traffic; partial index on expiring-access invitations
CREATE INDEX "invitation_access_expires_idx" ON "invitation" USING btree ("access_expires_at") WHERE "invitation"."access_expires_at" is not null;--> statement-breakpoint
-- lock-ok: runs during startup migration before serving traffic; partial index on failed notification emails only
CREATE INDEX "notification_email_failed_idx" ON "notification" USING btree ("email_failed_at") WHERE "notification"."email_failed_at" is not null;--> statement-breakpoint
-- lock-ok: runs during startup migration before serving traffic; tiny project_export_settings table
CREATE INDEX "project_export_settings_logo_idx" ON "project_export_settings" USING btree ("logo_asset_id") WHERE "project_export_settings"."logo_asset_id" is not null;--> statement-breakpoint
-- lock-ok: runs during startup migration before serving traffic; session expiry index for daily cleanup
CREATE INDEX "session_expires_idx" ON "session" USING btree ("expires_at");--> statement-breakpoint
-- lock-ok: runs during startup migration before serving traffic; verification expiry index for daily cleanup
CREATE INDEX "verification_expires_idx" ON "verification" USING btree ("expires_at");--> statement-breakpoint
-- lock-ok: runs during startup migration before serving traffic; rebuilds audit_event_at_idx with DESC NULLS FIRST to match ORDER BY at DESC, id DESC
CREATE INDEX "audit_event_at_idx" ON "audit_event" USING btree ("at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
-- lock-ok: runs during startup migration before serving traffic; rebuilds audit_event_action_idx with DESC NULLS FIRST to match ORDER BY at DESC
CREATE INDEX "audit_event_action_idx" ON "audit_event" USING btree ("action","at" DESC NULLS FIRST);
