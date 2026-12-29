-- contract: the check only allows more than before, so the version that runs next to it goes on as it was
ALTER TABLE "app"."items" DROP CONSTRAINT "items_incomplete_slab_check";--> statement-breakpoint
ALTER TABLE "app"."items" ADD CONSTRAINT "items_incomplete_slab_check" CHECK ("app"."items"."grader" is null or "app"."items"."grade" is not null or "app"."items"."visibility" = 'private');