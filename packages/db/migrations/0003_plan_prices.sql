-- BIL-01: plan prices per station per month, in kobo (CTO decision, 16 Dec 2026).
-- Starter ₦40,000, Growth ₦70,000, Enterprise ₦100,000. Migration 0002 seeded these first plan
-- versions at 0 as placeholders before launch; no tenant is billed yet, so the v1 rows are corrected
-- in place rather than versioned. One-way: the placeholder prices are not restored on rollback.
UPDATE plan_versions SET price_per_station_kobo = 4000000 WHERE id = '00000000-0000-4000-8000-000000000101';--> statement-breakpoint
UPDATE plan_versions SET price_per_station_kobo = 7000000 WHERE id = '00000000-0000-4000-8000-000000000102';--> statement-breakpoint
UPDATE plan_versions SET price_per_station_kobo = 10000000 WHERE id = '00000000-0000-4000-8000-000000000103';
