'use strict';
// WhatsApp coexistence capture + extraction (Dualhook Webhook Override -> Meta
// Cloud API webhook format). Fletcher approved content capture Dec 16, 2026 for
// follow-up extraction. This is separate from whatsapp-webhook.cjs, which stays
// metadata-only. No auto-replies are sent from here.
const crypto = require('node:crypto');

const MAX_MESSAGES = 1000;

function verifySignature(rawBody, signatureHeader, appSecret) {
  if (!appSecret) return null; // not configured: caller decides policy
  const header = String(signatureHeader || '');
  if (!/^sha256=[a-f0-9]{64}$/i.test(header)) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody, 'utf8').digest('hex');
  const a = Buffer.from(header.toLowerCase());
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function tsOf(raw) {
  const s = Number(raw);
  if (!Number.isFinite(s) || s < 946684800 || s > 4102444800) return null;
  return new Date(s * 1000).toISOString();
}

function bodyOf(m) {
  switch (m.type) {
    case 'text': return m.text?.body || null;
    case 'image': case 'video': case 'document': case 'audio': case 'voice': case 'sticker':
      return m[m.type]?.caption || null;
    case 'location': {
      const l = m.location || {};
      return [l.name, l.address, (l.latitude != null && l.longitude != null) ? `${l.latitude},${l.longitude}` : null]
        .filter(Boolean).join(' ') || null;
    }
    case 'contacts': {
      const c = (m.contacts || [])[0] || {};
      const phone = c.phones?.[0]?.phone || c.phones?.[0]?.wa_id || '';
      return [c.name?.formatted_name, phone].filter(Boolean).join(' ') || null;
    }
    case 'button': return m.button?.text || null;
    case 'interactive': return m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || null;
    case 'reaction': return m.reaction?.emoji || null;
    default: return null;
  }
}

function mediaOf(m) {
  const media = m[m.type];
  if (!media || typeof media !== 'object' || !media.id) return null;
  return { id: String(media.id), mime_type: media.mime_type || null, sha256: media.sha256 || null,
           filename: media.filename || null, caption: media.caption || null };
}

function normalizeMessage(m, direction, phoneId, contactName) {
  const id = String(m?.id || '').trim();
  const contact = String(direction === 'inbound' ? m?.from : m?.to || '').trim();
  if (!id || id.length > 255 || !/^[0-9]{6,20}$/.test(contact)) return null;
  return {
    provider_message_id: id,
    phone_number_id: phoneId,
    contact_wa_id: contact,
    contact_name: contactName || null,
    direction,
    message_type: String(m?.type || 'unknown').replace(/[^a-z0-9_]/gi, '').slice(0, 32) || 'unknown',
    body: bodyOf(m),
    media: mediaOf(m),
    context_message_id: m?.context?.id || null,
    occurred_at: tsOf(m?.timestamp),
    raw: m,
  };
}

// Parse a Meta webhook payload into normalized messages + contacts + statuses count.
function normalizePayload(payload, env = {}) {
  const out = { messages: [], contacts: [], statuses: 0, fields: [] };
  if (payload?.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry)) return out;
  for (const entry of payload.entry) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      const field = String(change?.field || '');
      const value = change?.value || {};
      out.fields.push(field);
      const phoneId = String(value.metadata?.phone_number_id || '');
      if (env.WHATSAPP_PHONE_NUMBER_ID && phoneId && phoneId !== env.WHATSAPP_PHONE_NUMBER_ID) {
        throw Object.assign(Error('Unexpected WhatsApp number'), { statusCode: 403 });
      }
      const names = {};
      for (const c of Array.isArray(value.contacts) ? value.contacts : []) {
        if (c?.wa_id) names[String(c.wa_id)] = c.profile?.name || null;
      }
      const push = (m, direction) => {
        const n = normalizeMessage(m, direction, phoneId,
          names[String(direction === 'inbound' ? m?.from : m?.to || '')]);
        if (n) out.messages.push(n);
        if (out.messages.length > MAX_MESSAGES) {
          throw Object.assign(Error('Webhook batch too large'), { statusCode: 413 });
        }
      };
      if (field === 'messages') {
        for (const m of value.messages || []) push(m, 'inbound');
        out.statuses += Array.isArray(value.statuses) ? value.statuses.length : 0;
      } else if (field === 'smb_message_echoes') {
        for (const m of value.message_echoes || []) push(m, 'outbound_app');
      } else if (field === 'history') {
        // Coexistence history sync: value.history[].threads[].messages[]
        // Direction: from == business number means app-sent.
        const biz = String(value.metadata?.display_phone_number || '').replace(/\D/g, '');
        for (const h of value.history || []) {
          for (const thread of h?.threads || []) {
            for (const m of thread?.messages || []) {
              const from = String(m?.from || '').replace(/\D/g, '');
              const direction = biz && from.endsWith(biz.slice(-10)) ? 'outbound_app' : 'inbound';
              push(direction === 'outbound_app' ? { ...m, to: thread.id || m.to } : m, direction);
            }
          }
        }
      } else if (field === 'smb_app_state_sync') {
        for (const s of value.state_sync || []) {
          const c = s?.contact || {};
          const waId = String(c.phone_number || '').replace(/\D/g, '');
          if (/^[0-9]{6,20}$/.test(waId)) {
            out.contacts.push({ contact_wa_id: waId, contact_name: c.full_name || c.first_name || null,
                                action: s.action || null });
          }
        }
      }
      // Other fields (account_update, template status, etc.) are acknowledged, not stored as messages.
    }
  }
  return out;
}

// ---- Extraction layer (rule-based v1; no auto-reply) ----
const RULES = [
  ['complaint', /\b(complaint|unhappy|angry|terrible|awful|refund|late again|never showed|no[- ]show|driver (was|rude)|unsafe)\b/i],
  ['facility_partner', /\b(facility|hospital|nursing|rehab|clinic|dialysis center|case manager|social worker|discharge planner|contract|partnership|vendor|rates?|quote)\b/i],
  ['new_participant', /\b(new (doctor|provider|surgeon|director|practice|location|clinic)|joining|welcome|now seeing patients|grand opening|opening)\b/i],
  ['trip_request', /\b(ride|trip|pick ?up|drop ?off|transport|appointment|dialysis|wheelchair|stretcher|ambulatory|book(ing)?|schedule|discharge|transfer)\b/i],
];

function classify(text) {
  const t = String(text || '');
  if (!t.trim()) return { category: 'general', confidence: 0.3 };
  for (const [category, re] of RULES) {
    if (re.test(t)) return { category, confidence: 0.7 };
  }
  return { category: 'general', confidence: 0.4 };
}

function extractEntities(text) {
  const t = String(text || '');
  const phones = [...t.matchAll(/(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/g)].map(m => m[0]);
  const dates = [...t.matchAll(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b|\b(?:today|tomorrow|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/gi)].map(m => m[0]);
  const times = [...t.matchAll(/\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/gi)].map(m => m[0]);
  const orgs = [...t.matchAll(/\b(?:MedStar|Adventist|Holy Cross|Johns Hopkins|Kaiser|DaVita|Fresenius|FutureCare|Genesis|Brookdale|Sunrise)[A-Za-z ]*/g)].map(m => m[0].trim());
  return { phones, dates, times, orgs };
}

function followUpFor(message) {
  if (message.direction !== 'inbound') return null;
  const { category, confidence } = classify(message.body);
  const entities = extractEntities(message.body);
  const priority = category === 'complaint' ? 'high'
    : category === 'trip_request' || category === 'facility_partner' ? 'normal' : 'low';
  return {
    provider_message_id: message.provider_message_id,
    contact_wa_id: message.contact_wa_id,
    contact_name: message.contact_name,
    category, confidence, priority, entities,
    summary: String(message.body || `[${message.message_type}]`).slice(0, 280),
    status: 'open',
  };
}

function digestMarkdown(date, followUps) {
  const lines = [`# WhatsApp follow-ups — ${date}`, ''];
  if (!followUps.length) lines.push('No new follow-ups.');
  for (const f of followUps) {
    lines.push(`- [${f.priority}] ${f.category} · ${f.contact_name || f.contact_wa_id} (${f.contact_wa_id}): ${f.summary}`);
  }
  return lines.join('\n') + '\n';
}

module.exports = { verifySignature, normalizePayload, normalizeMessage, classify, extractEntities, followUpFor, digestMarkdown, MAX_MESSAGES };
