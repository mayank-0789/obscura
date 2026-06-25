-- T1-3/T1-13: add the 'registering' status. MUST be its own migration: Postgres
-- forbids using a newly-added enum value in the same transaction that adds it, so
-- the SET DEFAULT 'registering' lives in 0012 (runs after this one commits).
ALTER TYPE "public"."umbra_account_status" ADD VALUE 'registering' BEFORE 'active';
