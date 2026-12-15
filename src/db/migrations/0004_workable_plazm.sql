ALTER TABLE "users" ADD COLUMN "device_token_hash" text;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_device_token_hash_unique" UNIQUE("device_token_hash");