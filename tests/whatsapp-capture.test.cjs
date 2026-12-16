'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { makeHandler, configured } = require('../netlify/functions/whatsapp-capture.cjs');
const { normalizePayload, classify, extractEntities, followUpFor, digestMarkdown } =
  require('../netlify/functions/_shared/whatsapp-capture.cjs');

const env = {
  WHATSAPP_CAPTURE_ENABLED: 'true',
  WHATSAPP_VERIFY_TOKEN: 'test-verify-token',
  WHATSAPP_PHONE_NUMBER_ID: 'phone-1',
  WHATSAPP_APP_SECRET: 'test-app-secret',
};
const sign = raw => 'sha256=' + crypto.createHmac('sha256', env.WHATSAPP_APP_SECRET).update(raw).digest('hex');
const post = (payload, headers = {}) => {
  const body = JSON.stringify(payload);
  return { httpMethod: 'POST', headers: { 'x-hub-signature-256': sign(body), ...headers }, body };
};
const wrap = (field, value) => ({ object: 'whatsapp_business_account',
  entry: [{ id: 'waba-1', changes: [{ field, value: { messaging_product: 'whatsapp',
    metadata: { display_phone_number: '13015007946', phone_number_id: 'phone-1' }, ...value } }] }] });

const inbound = wrap('messages', {
  contacts: [{ wa_id: '15551234567', profile: { name: 'Jane Facility' } }],
  messages: [{ id: 'wamid.1', from: '15551234567', timestamp: '1795400000', type: 'text',
    text: { body: 'Hi, need a wheelchair ride tomorrow at 9 am to MedStar Montgomery, call 301-555-0100' } }],
});

test('disabled unless configured', async () => {
  assert.equal(configured({}), false);
  const res = await makeHandler({ env: {}, dbQuery: async () => { throw Error('no'); } })(post(inbound));
  assert.equal(res.statusCode, 503);
});

test('GET verification echoes challenge only with correct token', async () => {
  const h = makeHandler({ env, dbQuery: async () => {} });
  const ok = await h({ httpMethod: 'GET', headers: {}, queryStringParameters:
    { 'hub.mode': 'subscribe', 'hub.verify_token': 'test-verify-token', 'hub.challenge': '12345' } });
  assert.equal(ok.statusCode, 200); assert.equal(ok.body, '12345');
  const bad = await h({ httpMethod: 'GET', headers: {}, queryStringParameters:
    { 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '12345' } });
  assert.equal(bad.statusCode, 403);
});

test('signature verification enforced; unsigned rejected unless explicitly allowed', async () => {
  const h = makeHandler({ env, dbQuery: async () => {} });
  assert.equal((await h(post(inbound, { 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) }))).statusCode, 401);
  const noSecret = { ...env }; delete noSecret.WHATSAPP_APP_SECRET;
  assert.equal((await makeHandler({ env: noSecret, dbQuery: async () => {} })(post(inbound))).statusCode, 503);
  const allowed = { ...noSecret, WHATSAPP_ALLOW_UNSIGNED: 'true' };
  assert.equal((await makeHandler({ env: allowed, dbQuery: async () => {} })(post(inbound))).statusCode, 200);
});

test('inbound text normalized with contact name, body, follow-up extraction', async () => {
  const calls = [];
  const h = makeHandler({ env, dbQuery: async (sql, args) => calls.push({ sql, args }) });
  const res = await h(post(inbound));
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, messages: 1, followups: 1, contacts: 0, statuses: 0 });
  const msgInsert = calls.find(c => c.sql.includes('nex_whatsapp_messages'));
  const rows = JSON.parse(msgInsert.args[0]);
  assert.equal(rows[0].contact_name, 'Jane Facility');
  assert.match(rows[0].body, /wheelchair ride/);
  const fu = JSON.parse(calls.find(c => c.sql.includes('nex_whatsapp_followups')).args[0])[0];
  assert.equal(fu.category, 'trip_request');
  assert.ok(fu.entities.phones.length && fu.entities.dates.length && fu.entities.times.length);
  assert.ok(fu.entities.orgs.some(o => o.includes('MedStar')));
});

test('idempotency: same payload twice, conflict-safe inserts with identical keys', async () => {
  const calls = [];
  const h = makeHandler({ env, dbQuery: async (sql, args) => calls.push({ sql, args }) });
  await h(post(inbound)); await h(post(inbound));
  const inserts = calls.filter(c => c.sql.includes('INSERT INTO nex_whatsapp_messages'));
  assert.equal(inserts.length, 2);
  assert.match(inserts[0].sql, /ON CONFLICT .* DO NOTHING/);
  assert.equal(inserts[0].args[0], inserts[1].args[0]);
});

test('echo, history batch, contact sync, media/location/contacts types', () => {
  const echo = normalizePayload(wrap('smb_message_echoes', { message_echoes: [
    { id: 'wamid.2', from: '13015007946', to: '15551234567', timestamp: '1795400100',
      type: 'text', text: { body: 'We can help with that ride.' } }] }), env);
  assert.equal(echo.messages[0].direction, 'outbound_app');
  assert.equal(followUpFor(echo.messages[0]), null);

  const history = normalizePayload(wrap('history', { history: [{ threads: [
    { id: '15551234567', messages: [
      { id: 'wamid.h1', from: '15551234567', timestamp: '1790000000', type: 'text', text: { body: 'old inbound' } },
      { id: 'wamid.h2', from: '13015007946', timestamp: '1790000100', type: 'image',
        image: { id: 'media-1', mime_type: 'image/jpeg', caption: 'van photo' } },
    ] }] }] }), env);
  assert.deepEqual(history.messages.map(m => m.direction), ['inbound', 'outbound_app']);
  assert.equal(history.messages[1].media.id, 'media-1');
  assert.equal(history.messages[1].body, 'van photo');

  const sync = normalizePayload(wrap('smb_app_state_sync', { state_sync: [
    { type: 'contact', action: 'add', contact: { full_name: 'Dr. Campbell Office', phone_number: '+1 301-555-0111' } }] }), env);
  assert.equal(sync.contacts[0].contact_wa_id, '13015550111');

  const misc = normalizePayload(wrap('messages', { messages: [
    { id: 'wamid.3', from: '15551234567', type: 'location',
      location: { latitude: 39.1, longitude: -77.2, name: 'Clinic', address: '1 Main St' } },
    { id: 'wamid.4', from: '15551234567', type: 'contacts',
      contacts: [{ name: { formatted_name: 'Sam' }, phones: [{ phone: '301-555-0123' }] }] },
  ], statuses: [{ id: 'wamid.9', status: 'delivered' }] }), env);
  assert.match(misc.messages[0].body, /Clinic/);
  assert.match(misc.messages[1].body, /Sam/);
  assert.equal(misc.statuses, 1);
});

test('wrong phone number id rejected 403; malformed JSON 400; DB failure 503', async () => {
  const wrong = wrap('messages', { messages: [{ id: 'wamid.x', from: '15551234567', type: 'text', text: { body: 'hi' } }] });
  wrong.entry[0].changes[0].value.metadata.phone_number_id = 'other';
  const h = makeHandler({ env, dbQuery: async () => {} });
  assert.equal((await h(post(wrong))).statusCode, 403);
  const raw = '{nope';
  assert.equal((await h({ httpMethod: 'POST', body: raw,
    headers: { 'x-hub-signature-256': sign(raw) } })).statusCode, 400);
  const failing = makeHandler({ env, dbQuery: async () => { throw Error('db down'); }, logger: () => {} });
  assert.equal((await failing(post(inbound))).statusCode, 503);
});

test('classifier + entities + digest', () => {
  assert.equal(classify('The driver never showed, terrible service').category, 'complaint');
  assert.equal(classify('We are a nursing facility looking for a transport vendor, send rates').category, 'facility_partner');
  assert.equal(classify('Welcome our new surgeon now seeing patients').category, 'new_participant');
  assert.equal(classify('hello there').category, 'general');
  const e = extractEntities('Pickup Dec 20 at 8:30 am, call (301) 555-0145');
  assert.ok(e.dates.length && e.times.length && e.phones.length);
  assert.match(digestMarkdown('2026-12-16', []), /No new follow-ups/);
});
