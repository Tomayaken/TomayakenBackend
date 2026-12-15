ALTER TABLE "checkins" ADD COLUMN "was_forecasted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "supplies" ADD COLUMN "target_age_groups" text[];--> statement-breakpoint
ALTER TABLE "supplies" ADD COLUMN "target_genders" text[];--> statement-breakpoint
ALTER TABLE "supplies" ADD COLUMN "target_care_needs" text[];--> statement-breakpoint
ALTER TABLE "user_location_points" ADD COLUMN "declared_shelter_id" uuid;--> statement-breakpoint
ALTER TABLE "user_location_points" ADD CONSTRAINT "user_location_points_declared_shelter_id_shelters_id_fk" FOREIGN KEY ("declared_shelter_id") REFERENCES "public"."shelters"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplies" ADD CONSTRAINT "supplies_target_age_groups_check" CHECK ("supplies"."target_age_groups" is null or "supplies"."target_age_groups" <@ array['infant', 'child', 'adult', 'elderly']::text[]);--> statement-breakpoint
ALTER TABLE "supplies" ADD CONSTRAINT "supplies_target_genders_check" CHECK ("supplies"."target_genders" is null or "supplies"."target_genders" <@ array['male', 'female', 'other']::text[]);--> statement-breakpoint
ALTER TABLE "supplies" ADD CONSTRAINT "supplies_target_care_needs_check" CHECK ("supplies"."target_care_needs" is null or "supplies"."target_care_needs" <@ array['mobility', 'nursing_care', 'pregnancy', 'food_allergy', 'medical', 'visual', 'hearing', 'other']::text[]);