-- PLT-10 (CTO decision, 19 Dec 2026): each station's devices download who is deactivated, so they refuse
-- that person's offline sign-in. infra/powersync/sync-config.yaml sends ids only, and only deactivated people.
-- Reversible: ALTER PUBLICATION powersync DROP TABLE memberships (then revoke the replication role's SELECT).
ALTER PUBLICATION powersync ADD TABLE memberships;
