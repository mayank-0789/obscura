-- Idempotent: on a fresh database 0000 already declares this value (see the note there).
ALTER TYPE "public"."tx_status" ADD VALUE IF NOT EXISTS 'uncertain';