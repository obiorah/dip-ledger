-- BIL-11, BIL-13: the AI add-on, default ₦25,000 (2,500,000 kobo) per station per month. CTO
-- decision, 19 Dec 2026, inside the PRD's proposed ₦20,000 to ₦30,000. It is data like the plans: a
-- new price is a new addon_versions row, never an edit here or a constant in code.
-- TODO(ADM-05): the admin console screen that edits add-on prices (P1.8).
--
-- Decision (CTO, 19 Dec 2026; BIL-11): there is one AI add-on at one price, and no separate AI3 add-on.
-- Which AI features a station gets is decided by its plan's entitlements: AI2 features for add-on
-- holders on Starter and Growth; AI3 features only on Growth (with the add-on) and Enterprise, which
-- includes AI (BR-AI-05). The add-on stays a draft with no feature keys for now; the migrations that
-- ship the AI features add them (BIL-12), and must not give AI3 to Starter through the add-on.
--
-- Draft, so it cannot be bought before the AI features exist (Phase 2). Its cap follows the
-- platform-wide one (ADM-12).
--
-- Reversible while no subscription_addons row points at it: delete these rows, children first.
INSERT INTO addons (id, key, name, display_order, status) VALUES
  ('00000000-0000-4000-8000-000000000201', 'ai', 'AI', 1, 'draft');
--> statement-breakpoint
INSERT INTO addon_versions (id, addon_id, version, price_per_station_kobo) VALUES
  ('00000000-0000-4000-8000-000000000301', '00000000-0000-4000-8000-000000000201', 1, 2500000);
--> statement-breakpoint
INSERT INTO addon_version_plans (addon_version_id, plan_id)
SELECT '00000000-0000-4000-8000-000000000301', id FROM plans WHERE key IN ('starter', 'growth');
--> statement-breakpoint
INSERT INTO addon_version_limits (addon_version_id, limit_key, value, follows_platform) VALUES
  ('00000000-0000-4000-8000-000000000301', 'ai_monthly_cap_kobo', NULL, true);
