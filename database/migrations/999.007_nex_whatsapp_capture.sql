-- WhatsApp coexistence capture (Dualhook Webhook Override), approved by Fletcher
-- Dec 16, 2026. Stores message content for follow-up extraction. Separate from
-- 999.005 metadata-only intake, which is unchanged.
-- NOTE: migrations auto-run at Netlify build; do not merge/deploy until
-- Fletcher's website PIN approval is given.
CREATE TABLE IF NOT EXISTS nex_whatsapp_capture_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 fields text[] NOT NULL DEFAULT '{}',
 raw_payload jsonb NOT NULL,
 received_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS nex_whatsapp_messages (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 provider_message_id text NOT NULL,
 phone_number_id text NOT NULL,
 contact_wa_id text NOT NULL,
 contact_name text,
 direction varchar(16) NOT NULL CHECK(direction IN ('inbound','outbound_app')),
 message_type varchar(32) NOT NULL,
 body text,
 media jsonb,
 context_message_id text,
 occurred_at timestamptz,
 raw jsonb NOT NULL,
 received_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(phone_number_id,provider_message_id,direction)
);
CREATE INDEX IF NOT EXISTS nex_wa_messages_contact_idx
 ON nex_whatsapp_messages(contact_wa_id,occurred_at DESC);
CREATE INDEX IF NOT EXISTS nex_wa_messages_received_idx
 ON nex_whatsapp_messages(received_at DESC);
CREATE TABLE IF NOT EXISTS nex_whatsapp_followups (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 provider_message_id text NOT NULL UNIQUE,
 contact_wa_id text NOT NULL,
 contact_name text,
 category varchar(32) NOT NULL CHECK(category IN
   ('trip_request','facility_partner','new_participant','complaint','general')),
 confidence numeric(3,2) NOT NULL DEFAULT 0.4,
 priority varchar(8) NOT NULL DEFAULT 'low' CHECK(priority IN ('high','normal','low')),
 entities jsonb NOT NULL DEFAULT '{}'::jsonb,
 summary text NOT NULL,
 status varchar(16) NOT NULL DEFAULT 'open' CHECK(status IN ('open','done','flagged')),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS nex_wa_followups_open_idx
 ON nex_whatsapp_followups(status,priority,created_at DESC);
CREATE TABLE IF NOT EXISTS nex_whatsapp_contacts (
 contact_wa_id text PRIMARY KEY,
 contact_name text,
 updated_at timestamptz NOT NULL DEFAULT now()
);
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN
  REVOKE ALL ON nex_whatsapp_capture_events,nex_whatsapp_messages,
   nex_whatsapp_followups,nex_whatsapp_contacts FROM anon;
 END IF;
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
  REVOKE ALL ON nex_whatsapp_capture_events,nex_whatsapp_messages,
   nex_whatsapp_followups,nex_whatsapp_contacts FROM authenticated;
 END IF;
END $$;

INSERT INTO schema_migrations(version,description)
VALUES('999.007','WhatsApp coexistence capture events, messages, follow-ups and contacts')
ON CONFLICT(version) DO NOTHING;
