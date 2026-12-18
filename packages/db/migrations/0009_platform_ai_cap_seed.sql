-- ADM-12: the platform-wide AI add-on cap, 1,000,000 kobo (₦10,000) per station per month. CTO
-- decision, 18 Dec 2026; resolves the TODO(ADM-12) left in 0006_addons_and_ai_cap (until now an
-- add-on that follows the platform granted a cap of 0). Effective from Lagos midnight that day.
--
-- One-way: platform_ai_cap_versions is append-only. A later change is a new row from the admin
-- console, never an edit of this one.
INSERT INTO platform_ai_cap_versions (value_kobo, effective_at, grandfather, created_by, reason)
VALUES (1000000, '2026-12-18 00:00:00+01', false, NULL,
        'Initial platform-wide AI add-on cap (CTO decision, 18 Dec 2026)');
