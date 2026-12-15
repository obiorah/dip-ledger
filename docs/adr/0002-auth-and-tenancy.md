# 0002: How Better Auth, tenancy and shared devices fit together

- Status: proposed (for CTO review in the P1.1 PLT-03..14 PR)
- Date: 15 December 2026

## Context

Better Auth with the organization plugin is the locked auth choice, and every tenant query must run as `app_user`
inside `withTenant` under row-level security. Better Auth expects to own its tables and query them freely. Its
data is also partly global (a person, their password, their sessions) and partly per tenant (memberships,
invitations). Staff on shared forecourt devices sign in with a staff number and PIN, which Better Auth does not
cover.

## Decision

1. **Table mapping.** The organization plugin's models are mapped onto our tables: organization → `tenants`,
   member → `memberships` (`organizationId` → `tenant_id`), invitation → `invitations`, and the session's active
   organization → `sessions.active_tenant_id`. `users`, `accounts`, `sessions` and `verifications` are global
   identity tables with no `tenant_id`.
2. **Better Auth runs under RLS.** Its Drizzle adapter uses a `contextDb` proxy. Inside a request, every query
   joins the request's `withUser` (no tenant) or `withTenant` transaction through AsyncLocalStorage. Two named
   self-read policies let a person with no tenant set see only their own memberships and their own tenants.
   No query bypasses RLS.
3. **Allow-list.** The API serves only the Better Auth routes it needs (`AUTH_ROUTES`). Sign-up and organization
   create/delete/invite are not served: our own endpoints do invitations, roles and deactivation, with audit and
   permission checks.
4. **Roles in code.** We do not use the plugin's role strings or access-control feature. Role keys and the
   permission matrix are in `packages/domain`. Assignments are rows in `role_assignments` (membership, role,
   station or company-wide).
5. **Shared devices outside Better Auth.** A device has a credential (`x-device-credential`, secret stored as
   SHA-256). Staff sign in with staff number + PIN (scrypt). The server creates a row in the same `sessions` table
   bound to the tenant and the device, used as a bearer token. One guard therefore handles web and device sessions.
6. **People without email** get a synthetic address on `no-email.dipledger.invalid`, because Better Auth needs a
   unique email. Mail is never sent to `.invalid` addresses, and the API returns `email: null` for them.

## Consequences

- Upgrading Better Auth needs a check that the allow-listed routes and the mapped field names still match. The
  sign-in, lockout and tenant-switch tests cover this.
- Ending a person's sessions in one tenant (PLT-10) deletes their session rows for that tenant. Device sessions
  end at once, which is stricter than the PRD's "at next sync".
- The self-read policies are listed in `ALLOWED_POLICIES` in `packages/db/src/rls-check.ts`. Any other extra
  policy fails CI.
- If someone asks to switch to a business they don't belong to, Better Auth refuses (403) and also clears the
  session's active business. Tenant routes then answer `NO_ACTIVE_TENANT` until the person picks one of their
  own again. This fails safe, and the web switcher must handle it by asking again.
- Raw SQL through Drizzle's node-postgres driver returns timestamps as strings, not `Date`s. Compare times in
  SQL (`locked_until > now()`), not in TypeScript, when using `db.execute`.
