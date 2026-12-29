ALTER TABLE "board_element_index" ADD COLUMN "tags_text" text DEFAULT '' NOT NULL;--> statement-breakpoint
-- lock-ok: runs during startup migration before serving traffic; backfills rebuilt search index tags_text
UPDATE "board_element_index" SET "tags_text" = chr(1) || array_to_string("tags", chr(1)) WHERE cardinality("tags") > 0;--> statement-breakpoint
-- lock-ok: runs during startup migration before serving traffic; partial FK index on small board_asset_approval table
CREATE INDEX "board_asset_approval_approved_by_idx" ON "board_asset_approval" USING btree ("approved_by") WHERE "board_asset_approval"."approved_by" is not null;--> statement-breakpoint
-- lock-ok: runs during startup migration before serving traffic; partial GIN trigram index on tagged rows of rebuilt board_element_index
CREATE INDEX "board_element_index_tags_text_idx" ON "board_element_index" USING gin ("tags_text" gin_trgm_ops) WHERE "board_element_index"."tags_text" <> '';--> statement-breakpoint
-- lock-ok: runs during startup migration before serving traffic; FK index on 7-day bounded creation_request table
CREATE INDEX "creation_request_user_idx" ON "creation_request" USING btree ("user_id");--> statement-breakpoint
-- lock-ok: runs during startup migration before serving traffic; FK index on 30-day bounded revoked_token table
CREATE INDEX "revoked_token_user_idx" ON "revoked_token" USING btree ("user_id");--> statement-breakpoint
-- lock-ok: runs during startup migration before serving traffic; partial FK index on share_pick asset references
CREATE INDEX "share_pick_asset_idx" ON "share_pick" USING btree ("asset_id") WHERE "share_pick"."asset_id" is not null;
