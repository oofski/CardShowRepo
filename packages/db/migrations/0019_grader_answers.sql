-- contract: no grader was ever connected, so no version writes here
ALTER TABLE "app"."cert_lookups" ADD CONSTRAINT "cert_lookups_no_psa" CHECK ("app"."cert_lookups"."grader" <> 'PSA');