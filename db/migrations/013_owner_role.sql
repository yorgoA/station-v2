-- 013_owner_role.sql
-- Adds the 'owner' role: a read-only account that can open the /today page
-- and nothing else. Every other API route lists the roles it accepts
-- (requireRole) and none of them lists 'owner', so an owner account is
-- refused everywhere except /api/today.
--
-- ALTER TYPE ... ADD VALUE cannot run in the same transaction as a statement
-- that uses the new value, so run this on its own (no surrounding BEGIN/COMMIT
-- needed -- paste and run by itself in the SQL Editor).
--
-- Changes no existing row. Run it before creating the first owner account in
-- Settings -> Accounts.

alter type user_role add value if not exists 'owner';
