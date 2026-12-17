import { hello } from '@dip-ledger/domain';

// TODO(ADM-12): AI cap screen, in the ADM sprint. The platform admin sets the platform-wide AI monthly
// cap (a new platform_ai_cap_versions row, with reason, effective date and BR-SUB-08 notice or
// grandfather choice) and, per plan and per add-on version (ADM-05), the AI cap or "follows the
// platform-wide value". New AI add-ons default to following it (addon_version_limits.follows_platform).
// The data model and entitlement resolution exist: packages/db/src/schema/addons.ts and
// platformAiCapFor in packages/domain.
export default function Page() {
  return <h1>{hello('admin')}</h1>;
}
