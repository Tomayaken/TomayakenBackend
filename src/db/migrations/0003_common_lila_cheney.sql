ALTER TABLE "users" ADD COLUMN "gender" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "birth_year_month" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "care_needs" text[];--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "care_needs_other" text;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_gender_check" CHECK ("users"."gender" in ('male', 'female', 'other', 'unanswered'));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_birth_year_month_check" CHECK ("users"."birth_year_month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' and "users"."birth_year_month" >= '1900-01');--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_care_needs_other_check" CHECK ("users"."care_needs_other" is null or (coalesce('other' = any("users"."care_needs"), false) and char_length("users"."care_needs_other") between 1 and 100));