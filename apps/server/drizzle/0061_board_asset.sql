CREATE TABLE "board_asset" (
	"board_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	CONSTRAINT "board_asset_board_id_asset_id_pk" PRIMARY KEY("board_id","asset_id")
);
--> statement-breakpoint
ALTER TABLE "asset" ADD COLUMN "board_id" uuid;--> statement-breakpoint
-- Files are opened through the boards that show them (decision 0148). Documents stored before
-- have no board_asset rows yet: false marks them for the index backfill, which fills the table
-- in batches after the start, outside this transaction. New documents are true from the start.
ALTER TABLE "board_doc" ADD COLUMN "files_indexed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "board_doc" ALTER COLUMN "files_indexed" SET DEFAULT true;--> statement-breakpoint
ALTER TABLE "board_asset" ADD CONSTRAINT "board_asset_board_id_board_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."board"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "board_asset_asset_idx" ON "board_asset" USING btree ("asset_id");--> statement-breakpoint
-- lock-ok: one row per board; the backfill and the file rule look up the boards still to do.
CREATE INDEX "board_doc_files_unindexed_idx" ON "board_doc" USING btree ("board_id") WHERE not "board_doc"."files_indexed";