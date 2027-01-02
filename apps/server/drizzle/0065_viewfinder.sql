CREATE TABLE "camera_package" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"settings" jsonb NOT NULL,
	"created_by" uuid,
	"imported_author" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lens_check" (
	"phone_model" text NOT NULL,
	"camera" text NOT NULL,
	"user_id" uuid NOT NULL,
	"field_of_view" double precision NOT NULL,
	"error" double precision NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lens_check_phone_model_camera_user_id_pk" PRIMARY KEY("phone_model","camera","user_id")
);
--> statement-breakpoint
CREATE TABLE "viewfinder_photo" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"scene" jsonb,
	"settings" jsonb NOT NULL,
	"note" text NOT NULL,
	"taken_at" timestamp with time zone NOT NULL,
	"lat" double precision,
	"lon" double precision,
	"accuracy" double precision,
	"created_by" uuid,
	"imported_author" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "viewfinder_photo_asset_id_unique" UNIQUE("asset_id")
);
--> statement-breakpoint
CREATE TABLE "viewfinder_settings" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"location" boolean DEFAULT false NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "camera_package" ADD CONSTRAINT "camera_package_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "camera_package" ADD CONSTRAINT "camera_package_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lens_check" ADD CONSTRAINT "lens_check_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "viewfinder_photo" ADD CONSTRAINT "viewfinder_photo_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "viewfinder_photo" ADD CONSTRAINT "viewfinder_photo_asset_id_asset_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."asset"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "viewfinder_photo" ADD CONSTRAINT "viewfinder_photo_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "viewfinder_settings" ADD CONSTRAINT "viewfinder_settings_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "camera_package_project_idx" ON "camera_package" USING btree ("project_id","created_at","id");--> statement-breakpoint
CREATE INDEX "camera_package_created_by_idx" ON "camera_package" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "lens_check_user_idx" ON "lens_check" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "viewfinder_photo_project_taken_idx" ON "viewfinder_photo" USING btree ("project_id","taken_at","id");--> statement-breakpoint
CREATE INDEX "viewfinder_photo_created_by_idx" ON "viewfinder_photo" USING btree ("created_by");