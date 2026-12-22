-- =============================================================================
-- Migration 004: AES-256-GCM Encrypted API Key Vault for Auto-Connected Dental Sites
-- Allows Super Admin to reveal/copy .env.local credentials on demand while keeping
-- SHA-256 api_key_hash for constant-time webhook verification and never exposing
-- plaintext keys in database tables or GET list responses.
-- =============================================================================

ALTER TABLE websites
  ADD COLUMN api_key_encrypted TEXT NULL AFTER api_key_prefix;
