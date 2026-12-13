-- Unknown commercial channel must be stored as NULL.
-- A catalog placeholder (web, whatsapp, other, pending) would invent a sales channel
-- and break Viator/GYG modality, duplicate detection and finance classification.
-- Duplicates remain unique per identified (channel_id, external_code); several
-- unidentified rows may share a reference until the channel is completed.

ALTER TABLE ops.reservations
  ALTER COLUMN channel_id DROP NOT NULL;

COMMENT ON COLUMN ops.reservations.channel_id IS
  'Sales channel. NULL = pending identification. Never store a fake channel row.';
