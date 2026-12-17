-- BIL-12: plan limits (CTO decision, 17 Dec 2026). Values are per station unless noted; the API
-- multiplies users, devices and the AI cap by the tenant's stations (packages/domain tenantLimit).
--                         Starter   Growth   Enterprise
--   stations              unlimited on every plan
--   users (per station)        15       40   unlimited
--   devices (per station)       3        8   unlimited
--   storage_gb (per tenant)     5       25         100
--   api_calls_per_day (tenant)  0    5,000      50,000
--   ai_monthly_cap_kobo         0        0           0
-- AI is an add-on on Starter and Growth (BIL-11), so their plan cap is 0.
-- TODO(PRD-GAP): Enterprise includes AI with a cap (BR-AI-04, BR-AI-05), but the PRD gives no cap
-- amount; it stays 0 until the product owner sets one. AI is Phase 2, so nothing reads it yet.
-- Migration 0002 seeded the v1 plan versions with placeholder limits before launch; no tenant is
-- billed yet, so the v1 rows are corrected in place rather than versioned (as in 0003).
-- One-way: the placeholder limits are not restored on rollback.
UPDATE plan_version_limits AS l SET value = v.value
  FROM (VALUES
    ('00000000-0000-4000-8000-000000000101'::uuid, 'stations', NULL::bigint),
    ('00000000-0000-4000-8000-000000000101'::uuid, 'users', 15),
    ('00000000-0000-4000-8000-000000000101'::uuid, 'devices', 3),
    ('00000000-0000-4000-8000-000000000101'::uuid, 'storage_gb', 5),
    ('00000000-0000-4000-8000-000000000101'::uuid, 'api_calls_per_day', 0),
    ('00000000-0000-4000-8000-000000000101'::uuid, 'ai_monthly_cap_kobo', 0),
    ('00000000-0000-4000-8000-000000000102'::uuid, 'stations', NULL),
    ('00000000-0000-4000-8000-000000000102'::uuid, 'users', 40),
    ('00000000-0000-4000-8000-000000000102'::uuid, 'devices', 8),
    ('00000000-0000-4000-8000-000000000102'::uuid, 'storage_gb', 25),
    ('00000000-0000-4000-8000-000000000102'::uuid, 'api_calls_per_day', 5000),
    ('00000000-0000-4000-8000-000000000102'::uuid, 'ai_monthly_cap_kobo', 0),
    ('00000000-0000-4000-8000-000000000103'::uuid, 'stations', NULL),
    ('00000000-0000-4000-8000-000000000103'::uuid, 'users', NULL),
    ('00000000-0000-4000-8000-000000000103'::uuid, 'devices', NULL),
    ('00000000-0000-4000-8000-000000000103'::uuid, 'storage_gb', 100),
    ('00000000-0000-4000-8000-000000000103'::uuid, 'api_calls_per_day', 50000),
    ('00000000-0000-4000-8000-000000000103'::uuid, 'ai_monthly_cap_kobo', 0)
  ) AS v(plan_version_id, limit_key, value)
 WHERE l.plan_version_id = v.plan_version_id AND l.limit_key = v.limit_key;
