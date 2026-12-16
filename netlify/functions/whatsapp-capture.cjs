'use strict';
// WhatsApp coexistence capture endpoint (Dualhook Webhook Override).
// Meta sends webhooks directly here: GET verification + POST events.
// Stores raw payload + normalized messages + extraction follow-ups.
// Idempotent by (phone_number_id, provider_message_id, direction).
// No auto-replies. Deployment is gated by WHATSAPP_CAPTURE_ENABLED and
// Fletcher's website PIN approval (see ENDPOINT.md in the coexistence docs).
const query = (...args) => require('./_shared/db.cjs').query(...args); // lazy: tests run without pg installed
const { json } = require('./_shared/http.cjs');
const { verifySignature, normalizePayload, followUpFor } = require('./_shared/whatsapp-capture.cjs');

const MAX_BODY_BYTES = 5 * 1024 * 1024; // history batches are large

function configured(env) {
  return env.WHATSAPP_CAPTURE_ENABLED === 'true'
    && Boolean(env.WHATSAPP_VERIFY_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID);
}

function makeHandler({ env = process.env, dbQuery = query, logger = () => console.warn('[WHATSAPP_CAPTURE] failed; payload not logged') } = {}) {
  return async event => {
    const method = String(event.httpMethod || '').toUpperCase();
    if (!configured(env)) return json(503, { error: 'WhatsApp capture not configured' });

    if (method === 'GET') {
      const q = event.queryStringParameters || {};
      if (q['hub.mode'] === 'subscribe' && q['hub.verify_token'] === env.WHATSAPP_VERIFY_TOKEN && q['hub.challenge']) {
        return { statusCode: 200, headers: { 'content-type': 'text/plain' }, body: String(q['hub.challenge']) };
      }
      return json(403, { error: 'Verification failed' });
    }
    if (method !== 'POST') return json(405, { error: 'Method not allowed' }, { allow: 'GET, POST' });

    try {
      const raw = event.isBase64Encoded
        ? Buffer.from(event.body || '', 'base64').toString('utf8')
        : String(event.body || '');
      if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) return json(413, { error: 'Webhook payload too large' });

      const sig = event.headers?.['x-hub-signature-256'] || event.headers?.['X-Hub-Signature-256'];
      const verdict = verifySignature(raw, sig, env.WHATSAPP_APP_SECRET);
      if (verdict === false) return json(401, { error: 'Invalid signature' });
      // verdict === null: app secret not set yet (pre-signup). Accept only if
      // explicitly allowed, so production never silently runs unsigned.
      if (verdict === null && env.WHATSAPP_ALLOW_UNSIGNED !== 'true') {
        return json(503, { error: 'WhatsApp app secret not configured' });
      }

      let body;
      try { body = JSON.parse(raw); } catch { return json(400, { error: 'Malformed webhook JSON' }); }

      const { messages, contacts, statuses, fields } = normalizePayload(body, env);

      await dbQuery(
        `INSERT INTO nex_whatsapp_capture_events (fields, raw_payload)
         VALUES ($1::text[], $2::jsonb)`,
        [fields, raw]);

      if (messages.length) {
        await dbQuery(
          `INSERT INTO nex_whatsapp_messages
             (provider_message_id, phone_number_id, contact_wa_id, contact_name,
              direction, message_type, body, media, context_message_id, occurred_at, raw)
           SELECT x.provider_message_id, x.phone_number_id, x.contact_wa_id, x.contact_name,
                  x.direction, x.message_type, x.body, x.media, x.context_message_id,
                  x.occurred_at, x.raw
           FROM jsonb_to_recordset($1::jsonb) AS x(
             provider_message_id text, phone_number_id text, contact_wa_id text,
             contact_name text, direction text, message_type text, body text,
             media jsonb, context_message_id text, occurred_at timestamptz, raw jsonb)
           ON CONFLICT (phone_number_id, provider_message_id, direction) DO NOTHING`,
          [JSON.stringify(messages)]);
      }

      const followUps = messages.map(followUpFor).filter(Boolean);
      if (followUps.length) {
        await dbQuery(
          `INSERT INTO nex_whatsapp_followups
             (provider_message_id, contact_wa_id, contact_name, category,
              confidence, priority, entities, summary, status)
           SELECT x.provider_message_id, x.contact_wa_id, x.contact_name, x.category,
                  x.confidence, x.priority, x.entities, x.summary, x.status
           FROM jsonb_to_recordset($1::jsonb) AS x(
             provider_message_id text, contact_wa_id text, contact_name text,
             category text, confidence numeric, priority text, entities jsonb,
             summary text, status text)
           ON CONFLICT (provider_message_id) DO NOTHING`,
          [JSON.stringify(followUps)]);
      }

      if (contacts.length) {
        await dbQuery(
          `INSERT INTO nex_whatsapp_contacts (contact_wa_id, contact_name)
           SELECT x.contact_wa_id, x.contact_name
           FROM jsonb_to_recordset($1::jsonb) AS x(contact_wa_id text, contact_name text)
           ON CONFLICT (contact_wa_id) DO UPDATE
             SET contact_name = COALESCE(EXCLUDED.contact_name, nex_whatsapp_contacts.contact_name),
                 updated_at = now()`,
          [JSON.stringify(contacts)]);
      }

      return json(200, { ok: true, messages: messages.length, followups: followUps.length, contacts: contacts.length, statuses });
    } catch (error) {
      if (error?.statusCode === 403) return json(403, { error: 'Number not authorized' });
      if (error?.statusCode === 413) return json(413, { error: 'Webhook batch too large' });
      logger();
      return json(503, { error: 'WhatsApp capture temporarily unavailable' }); // Meta retries
    }
  };
}

exports.makeHandler = makeHandler;
exports.handler = makeHandler();
exports.configured = configured;
