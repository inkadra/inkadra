CREATE TABLE "board_asset" (
	"board_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	CONSTRAINT "board_asset_board_id_asset_id_pk" PRIMARY KEY("board_id","asset_id")
);
--> statement-breakpoint
ALTER TABLE "asset" ADD COLUMN "board_id" uuid;--> statement-breakpoint
ALTER TABLE "board_asset" ADD CONSTRAINT "board_asset_board_id_board_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."board"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "board_asset_asset_idx" ON "board_asset" USING btree ("asset_id");--> statement-breakpoint
-- Files are opened through the boards that show them (decision 0148). The files of cards the
-- search index already knows are there at once; the backfill then indexes every board again and
-- adds the rest (pictures in notes, character references, the animatic's sound).
INSERT INTO "board_asset" ("board_id", "asset_id")
SELECT DISTINCT "board_id", "asset_id" FROM "board_element_index" WHERE "asset_id" IS NOT NULL
ON CONFLICT DO NOTHING;--> statement-breakpoint
UPDATE "board_doc" SET "indexed_at" = NULL;
