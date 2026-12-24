CREATE TABLE "garmin_activities" (
	"user_id" uuid NOT NULL,
	"activity_id" text NOT NULL,
	"date" date NOT NULL,
	"type" text,
	"name" text,
	"minutes" integer,
	"distance_m" real,
	"kcal" integer,
	"avg_hr" integer,
	"max_hr" integer,
	"sets" integer,
	"volume_kg" real,
	"lifts" jsonb,
	"sets_raw" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "garmin_activities_user_id_activity_id_pk" PRIMARY KEY("user_id","activity_id")
);
--> statement-breakpoint
CREATE TABLE "garmin_days" (
	"user_id" uuid NOT NULL,
	"date" date NOT NULL,
	"weight_kg" real,
	"body_fat" real,
	"muscle_mass_kg" real,
	"bone_mass_kg" real,
	"body_water" real,
	"visceral_fat" real,
	"rhr" integer,
	"steps" integer,
	"distance_m" real,
	"active_kcal" integer,
	"bmr_kcal" integer,
	"intensity_minutes" integer,
	"vo2_max" real,
	"sleep" jsonb,
	"hrv" jsonb,
	"body_battery" jsonb,
	"stress" jsonb,
	"training" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "garmin_days_user_id_date_pk" PRIMARY KEY("user_id","date")
);
--> statement-breakpoint
CREATE TABLE "garmin_links" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"region" text DEFAULT 'intl' NOT NULL,
	"session_cipher" text NOT NULL,
	"token_expires_at" timestamp with time zone,
	"display_name" text,
	"remote_name" text,
	"last_sync_at" timestamp with time zone,
	"last_error" text,
	"imported" integer DEFAULT 0 NOT NULL,
	"needs_reauth" boolean DEFAULT false NOT NULL,
	"backfilled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "garmin_activities" ADD CONSTRAINT "garmin_activities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "garmin_days" ADD CONSTRAINT "garmin_days_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "garmin_links" ADD CONSTRAINT "garmin_links_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;