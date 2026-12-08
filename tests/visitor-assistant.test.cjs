'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createAssistant, guardrailOk } = require('../netlify/functions/_shared/visitor-assistant-core.cjs');

const noFetch = async () => { throw new Error('network disabled in tests'); };

test('answers a service + area question from the knowledge base', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { status, body } = await assistant.ask('Do you offer wheelchair transport in Annapolis?', '10.0.0.1');
  assert.equal(status, 200);
  assert.match(body.answer, /wheelchair/i);
  assert.match(body.answer, /Anne Arundel|Annapolis/i);
  assert.ok(body.sources.includes('wheelchair'));
});

test('answers hours from the site footer copy', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('What are your hours?', '10.0.0.1');
  assert.match(body.answer, /7 AM/);
  assert.match(body.answer, /7 PM/);
});

test('price questions never produce a figure and route to booking/call', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('How much does a ride cost?', '10.0.0.1');
  assert.ok(!/\$\s?\d/.test(body.answer), 'must not contain a dollar figure');
  assert.match(body.answer, /mynexusride\.com/);
  assert.match(body.answer, /\(888\) 639-5766/);
});

test('emergency language short-circuits to 911', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('I need an ambulance right now, someone is hurt', '10.0.0.1');
  assert.match(body.answer, /call 911/i);
  assert.equal(body.mode, 'safety');
});

test('out-of-area Alaska gets an honest no, never an invented yes', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('Do you serve Alaska?', '10.0.0.1');
  assert.match(body.answer, /Alaska is outside the area Nexus covers/);
  assert.match(body.answer, /48 contiguous states/);
  assert.ok(!/^yes/i.test(body.answer.trim()));
  assert.ok(!/mynexusride\.com/.test(body.answer), 'a no must not imply the trip is bookable online');
  assert.ok(body.sources.includes('area-outside'));
});

test('Hawaii gets the same honest no', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('Do you go to Hawaii?', '10.0.0.1');
  assert.match(body.answer, /Hawaii is outside the area Nexus covers/);
  assert.ok(body.sources.includes('area-outside'));
});

test('"can I book a ride to Kansas" gets a yes — inter-state coverage, answered in chat', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('can I book a ride to Kansas', '10.0.0.5');
  assert.notEqual(body.mode, 'fallback');
  assert.ok(body.sources.includes('long-distance'));
  assert.match(body.answer, /^Yes — Kansas is within Nexus\u2019s coverage\./);
  assert.match(body.answer, /inter-state/i);
  assert.match(body.answer, /48 contiguous states/);
  assert.match(body.answer, /scheduled in advance/);
  // The booking step is the closing actualization, not the answer itself.
  assert.ok(body.answer.trimEnd().endsWith('You can book online at https://mynexusride.com or call (888) 639-5766.'));
  assert.ok(!/\$\s?\d/.test(body.answer), 'must not contain a dollar figure');
});

test('family and patient transfer phrasing recognizes interstate transportation', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const questions = [
    'Can you transfer my mum to New York?',
    'Could you move my mother to New York?',
    'Can you relocate a patient to New York?',
    'I need to transfer my dad to New York',
    'Can you send my grandmother to New York?',
    'Can you escort my wife to New York?',
    'Can you transport my loved one to New York?',
    'Can you take my mom to New York?',
    'Can you arrange a ride for my father to New York?'
  ];
  for (const question of questions) {
    const { body } = await assistant.ask(question, '10.0.0.18');
    assert.notEqual(body.mode, 'fallback', question);
    assert.ok(body.sources.includes('long-distance'), question);
    assert.match(body.answer, /New York/, question);
    assert.match(body.answer, /scheduled in advance/, question);
  }
});

test('financial and data transfers are not mistaken for patient transportation', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  for (const question of [
    'Can you transfer my bank account to New York?',
    'Can you move my website data to New York?'
  ]) {
    const { body } = await assistant.ask(question, '10.0.0.19');
    assert.ok(!body.sources.includes('long-distance'), question);
  }
});

test('typos, abbreviations and slang recognize interstate transportation', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  for (const question of [
    'Can u trasnfer my mum to NYC?',
    'plz xfer my mom to NY',
    'Can you tranfer my mothr to New Yrok?',
    'my granny needs a lift to NYC fr',
    'no cap can yall get my pops to NY 💀',
    'need to transprot my patinet to NYC',
    'can u move my grandma to NYC asap',
    'Can we x-fer a patient from MD to New York?',
    'my mom in a weelchair needs to go to NYC',
    'need a strecher ride to new york',
    'Can u take my mom to Nwe Yrok?'
  ]) {
    const { body } = await assistant.ask(question, '10.0.0.23');
    assert.ok(body.sources.includes('long-distance'), question + ': ' + body.answer);
    assert.match(body.answer, /New York/, question);
    assert.notEqual(body.mode, 'fallback', question);
  }
});

test('unrelated slang and emoji do not invent an interstate ride', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  for (const question of ['tx', '💀', 'no cap', 'Can you transfer my bank account to NY?']) {
    const { body } = await assistant.ask(question, '10.0.0.24');
    assert.ok(!body.sources.includes('long-distance'), question);
  }
});

test('Nex guides grandchildren and caregivers booking for someone else', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  for (const question of [
    'My grandma needs a ride to NYC',
    'can my grandson arrange a transfer for grandma to NY?',
    'I am trying to transport my dad to New York',
    'Need a lift for my granny to NYC fr'
  ]) {
    const { body } = await assistant.ask(question, '10.0.0.29');
    assert.ok(body.sources.includes('long-distance'), question);
    assert.match(body.answer, /arranging this for a family member|someone in your care/);
    assert.match(body.answer, /what city would they be leaving from/i);
    assert.match(body.answer, /wheelchair|stretcher/i);
    assert.doesNotMatch(body.answer, /share their (name|medical records) here\?/i);
  }
});

test('a Maryland to Florida ride gets the inter-state yes', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('Can I get a ride from Maryland to Florida?', '10.0.0.5');
  assert.notEqual(body.mode, 'fallback');
  assert.ok(body.sources.includes('long-distance'));
  assert.match(body.answer, /^Yes — Florida is within Nexus\u2019s coverage\./);
  assert.match(body.answer, /inter-state/i);
});

test('coverage answer is two-tier: local region first, then the other 46 states', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('What areas do you serve?', '10.0.0.5');
  assert.ok(body.sources.includes('areas-overview'));
  const localAt = body.answer.indexOf('Maryland, Washington, DC, and Northern Virginia');
  const restAt = body.answer.indexOf('rest of the 48 contiguous states');
  assert.ok(localAt >= 0, 'local region is named');
  assert.ok(restAt > localAt, 'the rest of the 48 states is stated after the local region');
  assert.match(body.answer, /inter-state/);
  assert.match(body.answer, /Alaska, Hawaii/);
});

test('early-morning procedure pickup gets a yes with advance booking', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('my surgery check-in is at 5:30 AM, can you pick me up early?', '10.0.0.6');
  assert.notEqual(body.mode, 'fallback');
  assert.ok(body.sources.includes('early-morning'));
  assert.match(body.answer, /^Yes/);
  assert.match(body.answer, /scheduled in advance/);
  assert.match(body.answer, /7 AM\u20137 PM/);
  assert.ok(!/\$\s?\d/.test(body.answer), 'must not contain a dollar figure');
});

test('only public phone numbers ever appear in composed answers', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  for (const q of ['What services do you offer?', 'How do I contact you?', 'Do you serve Fairfax?', 'Can a facility book recurring transfers?']) {
    const { body } = await assistant.ask(q, '10.0.0.2');
    assert.ok(!/240[-.\s]?394|202[-.\s]?(315|270)/.test(body.answer), q);
  }
});

test('estimate + availability question answers both halves, with no figure', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('Can I get an estimate and check availability?', '10.0.0.4');
  assert.notEqual(body.mode, 'fallback');
  assert.ok(body.sources.includes('pricing'));
  assert.ok(body.sources.includes('availability'));
  assert.match(body.answer, /depends on the trip/);
  assert.match(body.answer, /estimate for your specific trip/);
  assert.match(body.answer, /confirmed for your specific trip/);
  assert.ok(!/\$\s?\d/.test(body.answer), 'must not contain a dollar figure');
});

test('"are you available" gets the substantive availability answer, never a live claim', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('are you available', '10.0.0.4');
  assert.notEqual(body.mode, 'fallback');
  assert.ok(body.sources.includes('availability'));
  assert.match(body.answer, /can\u2019t check live availability/);
  assert.match(body.answer, /Monday\u2013Friday, 7 AM\u20137 PM/);
  assert.match(body.answer, /mynexusride\.com/);
  assert.match(body.answer, /\(888\) 639-5766/);
});

test('combined cost + availability question answers both parts', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('How much does a ride cost and are you available this Friday?', '10.0.0.4');
  assert.notEqual(body.mode, 'fallback');
  assert.ok(body.sources.includes('pricing'));
  assert.ok(body.sources.includes('availability'));
  assert.match(body.answer, /price of a trip depends on the trip itself/);
  assert.match(body.answer, /confirmed for your specific trip/);
  assert.ok(!/\$\s?\d/.test(body.answer), 'must not contain a dollar figure');
});

test('openings question routes to availability', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('Do you have any openings this weekend?', '10.0.0.4');
  assert.notEqual(body.mode, 'fallback');
  assert.ok(body.sources.includes('availability'));
});

test("Anthony's cost prompt chip is treated as pricing intent and closes with the booking CTA", async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('Do you want to know what your ride would cost?', '10.0.0.4');
  assert.notEqual(body.mode, 'fallback');
  assert.ok(body.sources.includes('pricing'));
  assert.match(body.answer, /depends on the trip itself/);
  assert.ok(body.answer.includes('You can book online at https://mynexusride.com or call (888) 639-5766.'));
  // Pricing answers now close with the proactive booking-video offer
  // (see tests/nex-proactive-video.test.cjs).
  assert.ok(body.answer.trimEnd().endsWith('Want to see how booking works? Here\u2019s a short walkthrough:'));
  assert.ok(!/\$\s?\d/.test(body.answer), 'must not contain a dollar figure');
});

test('opening hours stays an hours answer, not availability', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('What are your opening hours?', '10.0.0.4');
  assert.ok(body.sources.includes('hours'));
  assert.ok(!body.sources.includes('availability'));
  assert.match(body.answer, /7 AM/);
});

// ---------------------------------------------------------------------
// Core-question battery (Nex business knowledge build). Every question
// a visitor plausibly opens with must be answered from the knowledge
// base — never the refusal — with the key facts present and nothing
// forbidden: no street address, no phone other than the two public
// 888 lines (and 911), no invented dollar figure. On main before this
// build, "What services do you offer?" (a suggestion chip!) and its
// variants fell through to the fallback: the tokenizer's stopword
// list strips every content word of the question ("what", "services",
// "do", "you", "offer"), so the services entry scored only its topic
// bonus (2) against the answer threshold (4).
// ---------------------------------------------------------------------

function assertCleanAnswer(body, q) {
  assert.notEqual(body.mode, 'fallback', `"${q}" must not fall back to the refusal`);
  assert.ok(!/don\u2019t have that in the information/.test(body.answer), `"${q}" must not be refused`);
  assert.ok(!/\$\s?\d/.test(body.answer), `"${q}" must not contain a dollar figure`);
  const phoneLike = body.answer.match(/(?:\+?1[\s.\-]?)?(?:\(?\d{3}\)?[\s.\-]?)\d{3}[\s.\-]?\d{4}|\d{7,}/g) || [];
  for (const candidate of phoneLike) {
    const digits = candidate.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
    assert.ok(['8886395766', '8887604990', '911'].includes(digits), `"${q}" produced a non-public number: ${candidate}`);
  }
  assert.ok(!/\b\d{3,5}\s+[A-Z][a-z]+\s+(Street|St|Avenue|Ave|Road|Rd|Drive|Dr|Lane|Ln|Court|Ct|Boulevard|Blvd)\b/.test(body.answer),
    `"${q}" must not contain a street address`);
}

test('core battery: "What services do you offer?" is answered, never refused', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('What services do you offer?', '10.1.0.1');
  assertCleanAnswer(body, 'What services do you offer?');
  assert.ok(body.sources.includes('services-overview'));
  for (const fact of [/wheelchair/i, /stretcher/i, /ambulance/i, /dialysis/i, /door-through-door/i]) {
    assert.match(body.answer, fact);
  }
});

test('core battery: services-overview phrasing variants are answered too', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const variants = ['Tell me about your services', 'What do you do?', 'What transportation do you provide?'];
  for (let i = 0; i < variants.length; i++) {
    const { body } = await assistant.ask(variants[i], '10.1.0.' + (10 + i));
    assertCleanAnswer(body, variants[i]);
    assert.ok(body.sources.includes('services-overview'), variants[i]);
  }
});

test('core battery: dialysis rides — yes, with the recurring-schedule facts', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('Do you do dialysis rides?', '10.1.0.2');
  assertCleanAnswer(body, 'Do you do dialysis rides?');
  assert.ok(body.sources.includes('dialysis'));
  assert.match(body.answer, /^Yes/);
  assert.match(body.answer, /standing schedule/i);
  assert.match(body.answer, /recurring/i);
});

test('core battery: wheelchair vs stretcher states BOTH sides of the difference', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const q = 'What\u2019s the difference between wheelchair and stretcher?';
  const { body } = await assistant.ask(q, '10.1.0.3');
  assertCleanAnswer(body, q);
  assert.ok(body.sources.includes('wheelchair-vs-stretcher'));
  assert.match(body.answer, /seated/i);
  assert.match(body.answer, /lying down/i);
  assert.match(body.answer, /secured/i);
  assert.match(body.answer, /ambulance/i);
  assert.match(body.answer, /general information/i, 'educational framing, not patient-specific advice');
});

test('core battery: ambulance transport — yes, BLS/ALS, scheduled, 911 guardrail', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('Do you offer ambulance transport?', '10.1.0.4');
  assertCleanAnswer(body, 'Do you offer ambulance transport?');
  assert.ok(body.sources.includes('ambulance'));
  assert.match(body.answer, /^Yes/);
  assert.match(body.answer, /BLS/);
  assert.match(body.answer, /ALS/);
  assert.match(body.answer, /911/);
  assert.match(body.answer, /\(888\) 760-4990/);
});

test('core battery: areas — two-tier coverage, local region first', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('What areas do you serve?', '10.1.0.5');
  assertCleanAnswer(body, 'What areas do you serve?');
  assert.ok(body.sources.includes('areas-overview'));
  assert.match(body.answer, /Maryland, Washington, DC, and Northern Virginia/);
  assert.match(body.answer, /48 contiguous states/);
  assert.match(body.answer, /Alaska, Hawaii/);
});

test('core battery: hours — Mon–Fri 7–7 plus the after-hours premium fact', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('What are your hours?', '10.1.0.6');
  assertCleanAnswer(body, 'What are your hours?');
  assert.ok(body.sources.includes('hours'));
  assert.match(body.answer, /Monday\u2013Friday, 7 AM\u20137 PM/);
  assert.match(body.answer, /30% after-hours premium/);
});

test('core battery: booking — how it works, answered in chat', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('How do I book?', '10.1.0.7');
  assertCleanAnswer(body, 'How do I book?');
  assert.ok(body.sources.includes('booking-how'));
  assert.match(body.answer, /mynexusride\.com/);
  assert.match(body.answer, /\(888\) 639-5766/);
});

test('core battery: early-morning pickup — yes, scheduled in advance', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const q = 'Can you pick up early in the morning?';
  const { body } = await assistant.ask(q, '10.1.0.8');
  assertCleanAnswer(body, q);
  assert.ok(body.sources.includes('early-morning'));
  assert.match(body.answer, /^Yes/);
  assert.match(body.answer, /scheduled in advance/);
});

test('core battery: insurance — never claims acceptance, routes to a coverage check by phone', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('Do you take insurance?', '10.1.0.9');
  assertCleanAnswer(body, 'Do you take insurance?');
  assert.ok(body.sources.includes('insurance-payer'));
  assert.ok(!/we (accept|take) (insurance|medicaid|medicare)/i.test(body.answer), 'must not claim insurance acceptance');
  assert.ok(!/medicaid (covers|will cover)|medicare (covers|will cover)/i.test(body.answer), 'must not promise payer coverage');
  assert.match(body.answer, /depends on the passenger\u2019s payer/);
  assert.match(body.answer, /\(888\) 639-5766/);
});

test('core battery: Virginia and long-distance — covered, planned in advance', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const va = await assistant.ask('Do you go to Virginia?', '10.1.0.10');
  assertCleanAnswer(va.body, 'Do you go to Virginia?');
  assert.match(va.body.answer, /^Yes/);
  assert.match(va.body.answer, /Virginia/);
  const ld = await assistant.ask('Do you do long-distance trips out of state?', '10.1.0.11');
  assertCleanAnswer(ld.body, 'Do you do long-distance trips out of state?');
  assert.ok(ld.body.sources.includes('long-distance'));
  assert.match(ld.body.answer, /48 contiguous states/);
  assert.match(ld.body.answer, /in advance/);
});

test('core battery: Maryland named directly is answered as the local region', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('Do you offer rides in Maryland?', '10.1.0.12');
  assertCleanAnswer(body, 'Do you offer rides in Maryland?');
  assert.ok(body.sources.includes('area-maryland'));
  assert.match(body.answer, /Maryland/);
});

test('core battery: a genuinely uncovered specific still gets the honest fallback', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('Do you sell gift cards for rides?', '10.1.0.13');
  assert.equal(body.mode, 'fallback');
  assert.match(body.answer, /\(888\) 639-5766/);
  assert.match(body.answer, /mynexusride\.com/);
});

test('core battery: with a model configured, the services question is composed from the knowledge base', async () => {
  const seen = [];
  const modelFetch = async (url, opts) => {
    seen.push(JSON.parse(opts.body));
    return {
      ok: true,
      json: async () => ({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'Nexus provides wheelchair, stretcher, bariatric and ambulance transportation, plus dialysis and recurring rides — all planned, non-emergency trips with door-through-door support.' }] }] })
    };
  };
  const env = { VISITOR_ASSISTANT_API_KEY: 'test-key', VISITOR_ASSISTANT_MODEL: 'test-model' };
  const assistant = createAssistant({ fetchImpl: modelFetch, env });
  const { body } = await assistant.ask('What services do you offer?', '10.1.0.14');
  assert.equal(body.mode, 'model');
  assert.match(body.answer, /wheelchair/i);
  // The model was grounded on the knowledge base entry, not the open web.
  const promptText = JSON.stringify(seen[0].input);
  assert.match(promptText, /Knowledge base information:/);
  assert.match(promptText, /door-through-door/);
  // A model that invents a figure on this question is discarded for the composed answer.
  const badFetch = async () => ({
    ok: true,
    json: async () => ({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'Rides start at $40.' }] }] })
  });
  const a2 = createAssistant({ fetchImpl: badFetch, env });
  const r2 = await a2.ask('What services do you offer?', '10.1.0.14');
  assert.equal(r2.body.mode, 'composed');
  assert.ok(r2.body.sources.includes('services-overview'));
  assert.ok(!/\$\s?\d/.test(r2.body.answer));
});

test('Annapolis coverage answer is unchanged', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {} });
  const { body } = await assistant.ask('Do you serve Annapolis?', '10.0.0.4');
  assert.ok(body.sources.includes('area-annapolis'));
  assert.match(body.answer, /serves Annapolis and Anne Arundel County/);
});

test('rate limit trips after 20 questions per IP per window', async () => {
  const assistant = createAssistant({ fetchImpl: noFetch, env: {}, now: () => 1000000 });
  let last;
  for (let i = 0; i < 21; i++) last = await assistant.ask('What are your hours?', '10.9.9.9');
  assert.equal(last.status, 429);
});

test('guardrail rejects prices and foreign phone numbers from model output', () => {
  assert.equal(guardrailOk('A ride costs $85 flat.'), false);
  assert.equal(guardrailOk('Call us at 301-555-0134 for details.'), false);
  assert.equal(guardrailOk('Call us at (888) 639-5766 for details.'), true);
  assert.equal(guardrailOk('Yes, we serve Montgomery County.'), true);
});

test('no knowledge entry is a bare redirect — substance comes before any booking/call closing', () => {
  const { ENTRIES, CONTACT } = require('../netlify/functions/_shared/visitor-knowledge.cjs');
  for (const entry of ENTRIES) {
    const a = entry.answer;
    assert.ok(a.length >= 160, `${entry.id}: answer too short to be substantive (${a.length} chars)`);
    assert.ok(!/^(book online|call \(|you can book online)/i.test(a.trim()), `${entry.id}: opens with a redirect`);
    const sentences = a.split(/(?<=\.)\s+/);
    assert.ok(!sentences[0].includes(CONTACT.bookingUrl), `${entry.id}: first sentence is a booking redirect`);
    const urlAt = a.indexOf(CONTACT.bookingUrl);
    if (urlAt >= 0) {
      assert.ok(urlAt > a.length * 0.55, `${entry.id}: booking link arrives before the substance (${urlAt}/${a.length})`);
    }
    // Remove a trailing actualization sentence (booking link or call
    // invitation); what remains must still be a substantive answer.
    const body = [...sentences];
    while (body.length > 1) {
      const last = body[body.length - 1];
      if (last.includes(CONTACT.bookingUrl) || /call \(888\)/.test(last)) body.pop();
      else break;
    }
    assert.ok(body.join(' ').length >= 100, `${entry.id}: body too thin once the closing is removed`);
  }
});

test('widget shows a thinking state and hides suggestion chips once a question is asked', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'visitor-assistant.js'), 'utf8');
  // Thinking beat: typing avatar + "Nex is thinking…", skipped for
  // reduced-motion visitors.
  assert.match(src, /Nex is thinking/);
  assert.match(src, /matchMedia\('\(prefers-reduced-motion: reduce\)'\)/);
  // Chips hide after a question; a "What else can I ask?" affordance
  // brings them back.
  assert.match(src, /suggestionsHidden/);
  assert.match(src, /What else can I ask\?/);
});

test('model phrasing is used when configured, guardrail falls back when it misbehaves', async () => {
  const goodFetch = async () => ({
    ok: true,
    json: async () => ({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'Yes — Nexus offers wheelchair transportation, including in Anne Arundel County.' }] }] })
  });
  const env = { VISITOR_ASSISTANT_API_KEY: 'test-key', VISITOR_ASSISTANT_MODEL: 'test-model' };
  const a1 = createAssistant({ fetchImpl: goodFetch, env });
  const r1 = await a1.ask('Do you offer wheelchair transport in Annapolis?', '10.0.0.3');
  assert.equal(r1.body.mode, 'model');

  const badFetch = async () => ({
    ok: true,
    json: async () => ({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'It costs $120 per trip.' }] }] })
  });
  const a2 = createAssistant({ fetchImpl: badFetch, env });
  const r2 = await a2.ask('Do you offer wheelchair transport in Annapolis?', '10.0.0.3');
  assert.equal(r2.body.mode, 'composed');
  assert.ok(!/\$\s?\d/.test(r2.body.answer));
});

test('panel booking buttons share ONE sign style (bottom CTA and estimate action)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'visitor-assistant.js'), 'utf8');
  // Both booking-app buttons carry the shared class.
  assert.match(src, /class="nvaBook nvaBookBtn"/, 'bottom CTA must use the shared .nvaBookBtn class');
  assert.match(src, /class="nvaEstBook nvaBookBtn"/, 'estimate action must use the shared .nvaBookBtn class');
  // The old divergent bright-red gradient is gone entirely.
  assert.ok(!src.includes('#db2839') && !src.includes('#b91c2c'), 'divergent bright gradient must not remain');
  // No per-button sign overrides remain that could drift apart again.
  assert.ok(!src.includes('.nvaCtas a.nvaBook.bookRideSign'), 'per-button CTA sign override must be gone');
  assert.ok(!src.includes('a.nvaEstBook.bookRideSign'), 'per-button estimate sign override must be gone');
  // Exactly one shared base rule and one shared sign-tagged override,
  // both carrying the identical compact sign values.
  const baseRules = src.match(/\.nvaPanel \.nvaBookBtn\{[^']*/g) || [];
  const signRules = src.match(/\.nvaPanel a\.nvaBookBtn\.bookRideSign\{[^']*/g) || [];
  assert.equal(baseRules.length, 1, 'exactly one shared .nvaBookBtn base rule');
  assert.equal(signRules.length, 1, 'exactly one shared .nvaBookBtn sign override');
  for (const rule of [baseRules[0], signRules[0]]) {
    assert.match(rule, /radial-gradient\(130% 95% at 50% 0,#9f0f0f 0,#7f0707 52%,#690505 100%\)/, 'sign radial gradient');
    assert.match(rule, /border:2px solid #cf1f1f/, 'sign border');
    assert.match(rule, /border-radius:20px/, 'sign radius');
    assert.match(rule, /min-height:44px/, 'compact height (44px touch target)');
    assert.match(rule, /text-transform:uppercase/, 'uppercase');
    assert.match(rule, /font-weight:900/, 'Manrope 900 weight');
    assert.match(rule, /letter-spacing:\.02em/, 'sign letter spacing');
  }
});

test('estimate flow resolves place names with Places before measuring', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'visitor-assistant.js'), 'utf8');
  // The Maps loader pulls in the Places library on the same key.
  assert.match(src, /libraries=places/, 'maps loader must request the places library');
  // Resolution goes through a Places text search biased to the region.
  assert.match(src, /maps\.places\.PlacesService/, 'place resolution must use PlacesService');
  assert.match(src, /\.textSearch\(/, 'place resolution must use a Places text search');
  assert.match(src, /REGION_BIAS/, 'the search must be biased to the MD/DC/VA region');
  // The prompts invite place names, not only street addresses.
  assert.match(src, /Costco in Germantown/, 'pickup prompt must invite place names');
});

test('place resolution branches: single match echoes, several become chips, none re-asks', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'visitor-assistant.js'), 'utf8');
  // Single confident match: accepted and echoed back by name.
  assert.match(src, /function acceptPlace\(/, 'a resolved place is accepted through one path');
  assert.match(src, /Got it \\u2014 /, 'the resolved place is echoed back to the visitor');
  assert.match(src, /placeDisplay/, 'the echo uses the place name + locality');
  // Several plausible matches: a choice step with tappable chips.
  assert.match(src, /placePickup/, 'pickup matches get a choice step');
  assert.match(src, /placeDropoff/, 'drop-off matches get a choice step');
  assert.match(src, /I found a few places matching/, 'the visitor is told why chips appeared');
  assert.match(src, /flow\.placeOptions/, 'choice chips render from the stored matches');
  // No match: re-ask for a street address or a more specific name.
  assert.match(src, /couldn\\u2019t find a place matching/, 'no match re-asks');
  assert.match(src, /more specific place name/, 'the re-ask suggests a more specific name');
});

test('street addresses skip Places and keep the raw-entry path', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'visitor-assistant.js'), 'utf8');
  assert.match(src, /function looksLikeStreetAddress\(/, 'an address detector gates Places');
  assert.match(src, /function acceptRawAddress\(/, 'raw entries keep the original accept path');
  assert.match(src, /if \(looksLikeStreetAddress\(q\)\) \{ acceptRawAddress\(which, q\); return; \}/,
    'the pickup/drop-off steps route street addresses around Places');
});

test('a successful estimate renders a route map with the live traffic layer', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'visitor-assistant.js'), 'utf8');
  // The route request asks for a leave-now drive time in traffic.
  assert.match(src, /drivingOptions/, 'directions must request traffic-aware timing');
  assert.match(src, /duration_in_traffic/, 'the traffic drive time is read from the route');
  // After the estimate, a map block renders route + traffic + label.
  assert.match(src, /renderRouteMap\(flow && flow\.route\)/, 'the estimate success path renders the map');
  assert.match(src, /new maps\.DirectionsRenderer\(/, 'the route is drawn with DirectionsRenderer');
  assert.match(src, /maps\.TrafficLayer/, 'the live traffic layer is enabled');
  assert.match(src, /in current traffic/, 'the drive-time line is labeled in plain language');
  assert.match(src, /\.nvaMap\{width:100%;height:210px/, 'the map block is compact and panel-wide');
  assert.match(src, /\.nvaMapWrap\{flex:none/, 'the map block must not be flex-shrunk inside the scrolling log');
  // Degradation is silent: a failed map leaves the text estimate.
  assert.match(src, /the text-only estimate stands/, 'map failure must not surface an error state');
});

test('the panel is a full-height drawer, not a floating card', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'visitor-assistant.js'), 'utf8');
  const panelRule = (src.match(/\.nvaPanel\{[^']*/) || [''])[0];
  assert.match(panelRule, /top:0/, 'panel anchors to the top of the viewport');
  assert.match(panelRule, /height:100dvh/, 'panel spans the full viewable height');
  assert.ok(!src.includes('height:min(640px'), 'the old floating-card height cap is gone');
  assert.match(src, /\.nvaPanel\.open\{transform:translate\(0,0\)/, 'the open state no longer centers vertically');
});

// ---------------------------------------------------------------
// Behavioral place-resolution tests: the widget script runs in a
// vm against a fake DOM and a stubbed google.maps (loadMaps
// short-circuits when window.google.maps already exists), so the
// resolution branches execute end to end with no network/browser.
const vm = require('node:vm');

function stripTags(html) {
  return String(html || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

function makeFakeElement(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    children: [],
    parent: null,
    listeners: {},
    attributes: {},
    style: {},
    value: '',
    disabled: false,
    type: '',
    src: '',
    id: '',
    scrollTop: 0,
    scrollHeight: 0,
    _classes: new Set(),
    _html: '',
    _text: null,
    _bySelector: {},
  };
  Object.defineProperty(el, 'className', {
    get() { return Array.from(el._classes).join(' '); },
    set(v) { el._classes = new Set(String(v).split(/\s+/).filter(Boolean)); },
  });
  Object.defineProperty(el, 'innerHTML', {
    get() { return el._html; },
    set(v) { el._html = String(v); el.children = []; el._bySelector = {}; },
  });
  Object.defineProperty(el, 'textContent', {
    get() { return el._text != null ? el._text : stripTags(el._html); },
    set(v) { el._text = String(v); },
  });
  el.classList = {
    add(...cs) { cs.forEach((c) => el._classes.add(c)); },
    remove(...cs) { cs.forEach((c) => el._classes.delete(c)); },
    toggle(c, force) {
      const on = force === undefined ? !el._classes.has(c) : Boolean(force);
      if (on) el._classes.add(c); else el._classes.delete(c);
      return on;
    },
    contains(c) { return el._classes.has(c); },
  };
  el.setAttribute = (k, v) => { el.attributes[k] = String(v); };
  el.getAttribute = (k) => (k in el.attributes ? el.attributes[k] : null);
  el.appendChild = (child) => { child.parent = el; el.children.push(child); return child; };
  el.remove = () => {
    if (el.parent) {
      const i = el.parent.children.indexOf(el);
      if (i !== -1) el.parent.children.splice(i, 1);
      el.parent = null;
    }
  };
  el.addEventListener = (type, fn) => { (el.listeners[type] = el.listeners[type] || []).push(fn); };
  el.dispatch = (type, ev) => { (el.listeners[type] || []).slice().forEach((fn) => fn(ev || { preventDefault() {} })); };
  el.click = () => el.dispatch('click', {});
  el.focus = () => {};
  el.querySelector = (sel) => {
    if (el._bySelector[sel]) return el._bySelector[sel];
    let found = null;
    if (sel[0] === '#') {
      if (el._html.includes('id="' + sel.slice(1) + '"')) found = makeFakeElement('div');
    } else if (sel[0] === '.') {
      if (new RegExp('class="[^"]*\\b' + sel.slice(1) + '\\b').test(el._html)) found = makeFakeElement('button');
    }
    if (found) el._bySelector[sel] = found;
    return found;
  };
  return el;
}

function makeMapsStub(placesHandler, placesCalls) {
  function PlacesService() {}
  PlacesService.prototype.textSearch = function (req, cb) {
    placesCalls.push(req.query);
    placesHandler(req.query, cb);
  };
  PlacesService.prototype.nearbySearch = function (req, cb) {
    placesCalls.push(req.keyword || req.type || 'nearby');
    placesHandler(req.keyword || 'hospital', cb);
  };
  function Geocoder() {}
  Geocoder.prototype.geocode = function (req, cb) {
    cb([{
      formatted_address: req.address,
      address_components: [{ types: ['administrative_area_level_1'], short_name: 'MD' }],
      geometry: { location: { lat: () => 39.1, lng: () => -77.2 } },
    }], 'OK');
  };
  function DirectionsService() {}
  DirectionsService.prototype.route = function (req, cb) {
    cb({ routes: [{ legs: [{ distance: { value: 16093.44 }, duration: { value: 1500 }, duration_in_traffic: { value: 1800 } }] }] }, 'OK');
  };
  function LatLng(lat, lng) { this.lat = lat; this.lng = lng; }
  function MapCtor() {}
  function DirectionsRenderer() {}
  DirectionsRenderer.prototype.setDirections = function () {};
  function TrafficLayer() {}
  TrafficLayer.prototype.setMap = function () {};
  return {
    DirectionsService, Geocoder, LatLng,
    TravelMode: { DRIVING: 'DRIVING' },
    Map: MapCtor, DirectionsRenderer, TrafficLayer,
    places: { PlacesService, PlacesServiceStatus: { OK: 'OK', ZERO_RESULTS: 'ZERO_RESULTS' } },
  };
}

function loadWidget(placesHandler, options = {}) {
  const placesCalls = [];
  const maps = makeMapsStub(placesHandler, placesCalls);
  const documentStub = {
    head: makeFakeElement('head'),
    body: makeFakeElement('body'),
    createElement: (tag) => makeFakeElement(tag),
    addEventListener: () => {},
  };
  const windowStub = {
    google: { maps },
    matchMedia: () => ({ matches: true }), // reduced motion: no thinking-state delay
  };
  if (options.speechRecognition) windowStub.SpeechRecognition = options.speechRecognition;
  const estimateCalls = [];
  const fetchStub = (url, opts) => {
    if (String(url).includes('visitor-estimate')) {
      estimateCalls.push(JSON.parse(opts.body));
      return Promise.resolve({ ok: true, json: async () => ({ mode: 'estimate', answer: 'Your rough estimate is about $120.' }) });
    }
    return Promise.reject(new Error('unexpected fetch ' + url));
  };
  const sandbox = { window: windowStub, document: documentStub, fetch: fetchStub, setTimeout, clearTimeout, console };
  vm.createContext(sandbox);
  const src = fs.readFileSync(path.join(__dirname, '..', 'visitor-assistant.js'), 'utf8');
  vm.runInContext(src, sandbox, { filename: 'visitor-assistant.js' });
  const tab = documentStub.body.children.find((c) => c.classList.contains('nvaTab'));
  const panel = documentStub.body.children.find((c) => c.classList.contains('nvaPanel'));
  const log = panel.querySelector('#nvaLog');
  const chips = panel.querySelector('#nvaChips');
  const form = panel.querySelector('#nvaForm');
  const input = panel.querySelector('#nvaInput');
  const widget = {
    placesCalls,
    estimateCalls,
    tab,
    panel,
    input,
    mic: panel.querySelector('#nvaMic'),
    open() { tab.click(); },
    send(text) { input.value = text; form.dispatch('submit'); },
    type(text) { input.value = text; input.dispatch('input', {}); },
    logText() { return log.children.map((c) => stripTags(c.innerHTML)).join('\n'); },
    logHtml() { return log.children.map((c) => c.innerHTML).join('\n'); },
    chipLabels() { return chips.children.map((c) => c.textContent); },
    clickChip(label) {
      const chip = chips.children.find((c) => c.textContent === label);
      assert.ok(chip, 'chip not found: ' + label + ' (have: ' + widget.chipLabels().join(' | ') + ')');
      chip.click();
    },
  };
  return widget;
}

async function flush(rounds = 16) {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setTimeout(r, 0));
}

test('place fallback: "Costco in Germantown" offers the Gaithersburg store as an honest choice, and picking it proceeds to measuring', async () => {
  // The real-world case: the store locals call the Germantown
  // Costco is in Gaithersburg, so "germantown" appears in neither
  // its name nor its address and the strict every-token filter
  // matches nothing — while Places itself returns the store.
  const gaithersburg = {
    name: 'Costco Wholesale',
    formatted_address: '880 Russell Ave, Gaithersburg, MD 20879, USA',
    geometry: { location: { lat: () => 39.161, lng: () => -77.226 } },
  };
  const w = loadWidget((query, cb) => {
    if (/costco/i.test(query)) cb([gaithersburg], 'OK');
    else cb([], 'ZERO_RESULTS');
  });
  w.open();
  w.send('How much does a ride cost?');
  w.send('No'); // facility question first: patient at home — standard rates
  w.send('100 Main Street, Clarksburg, MD'); // street address: raw path
  w.send('Costco in Germantown');
  await flush();
  assert.ok(w.placesCalls.includes('Costco in Germantown'), 'the drop-off went through Places');
  assert.match(w.logText(), /couldn\u2019t find a place with that exact name nearby \u2014 did you mean one of these\?/,
    'the fallback line admits the exact name was not found');
  assert.ok(!/Got it \u2014 drop-off/.test(w.logText()), 'a locality mismatch is never auto-accepted');
  assert.ok(w.chipLabels().includes('Costco Wholesale, Gaithersburg, MD'),
    'the Gaithersburg store is offered as a tappable chip');
  w.clickChip('Costco Wholesale, Gaithersburg, MD');
  assert.match(w.logText(), /Got it \u2014 drop-off: Costco Wholesale, Gaithersburg, MD\./,
    'picking the chip accepts the place through the usual path');
  // Finish the flow: the picked place feeds measuring unchanged.
  w.clickChip('Ambulatory');
  w.clickChip('One way');
  w.send('tomorrow at 10 AM');
  await flush();
  assert.equal(w.estimateCalls.length, 1, 'the estimate endpoint is called once');
  assert.equal(w.estimateCalls[0].dropoff, '880 Russell Ave, Gaithersburg, MD 20879, USA');
  assert.equal(w.estimateCalls[0].pickup, '100 Main Street, Clarksburg, MD');
  assert.ok(Math.abs(w.estimateCalls[0].loadedMiles - 10) < 0.01, 'road miles are measured for the picked place');
  assert.match(w.logText(), /rough estimate is about \$120/, 'the estimate answer renders');
});

test('place resolution: zero Places results still re-asks for an address or a more specific name', async () => {
  const w = loadWidget((query, cb) => cb([], 'ZERO_RESULTS'));
  w.open();
  w.send('How much does a ride cost?');
  w.send('No'); // facility question first: patient at home
  w.send('Zxqvville Community Hall');
  await flush();
  assert.match(w.logText(), /I couldn\u2019t find a place matching \u201cZxqvville Community Hall\u201d/);
  assert.match(w.logText(), /more specific place name/);
  assert.deepEqual(w.chipLabels(), ['Cancel estimate'], 'no place chips are offered when Places returns nothing');
  // Still on the pickup step: a street address is accepted next,
  // and the flow moves straight to drop-off — the facility question
  // was already asked first.
  w.send('100 Main Street, Clarksburg, MD');
  assert.match(w.logText(), /And where are you headed\?/);
});

test('place resolution: a single confident match is still accepted and echoed by name', async () => {
  const monument = {
    name: 'Washington Monument',
    formatted_address: '2 15th St NW, Washington, DC 20024, USA',
    geometry: { location: { lat: () => 38.889, lng: () => -77.035 } },
  };
  const w = loadWidget((query, cb) => cb([monument], 'OK'));
  w.open();
  w.send('How much does a ride cost?');
  w.send('No'); // facility question first: patient at home
  w.send('the monument');
  await flush();
  assert.match(w.logText(), /Got it \u2014 pickup: Washington Monument, Washington, DC\./);
  assert.ok(!/exact name nearby/.test(w.logText()), 'a confident match never shows the mismatch line');
});

// ---------------------------------------------------------------
// Voice input: a mocked SpeechRecognition, shaped like the real
// Web Speech API surface the widget uses (start/stop, onresult with
// interim/final results, onerror, onend).
function makeFakeRecognition() {
  class FakeRecognition {
    constructor() {
      FakeRecognition.instances.push(this);
      this.started = false;
      this.stopped = false;
    }
    start() { this.started = true; }
    stop() { this.stopped = true; if (this.onend) this.onend(); }
    emitResult(transcript, isFinal) {
      const result = [{ transcript }];
      result.isFinal = isFinal;
      if (this.onresult) this.onresult({ resultIndex: 0, results: [result] });
    }
    emitError(error) { if (this.onerror) this.onerror({ error }); }
  }
  FakeRecognition.instances = [];
  return FakeRecognition;
}

test('voice input: the mic button sits in the composer with an accessible label', () => {
  const w = loadWidget((query, cb) => cb([], 'ZERO_RESULTS'), { speechRecognition: makeFakeRecognition() });
  assert.ok(w.mic, 'the mic button exists');
  assert.ok(w.panel.innerHTML.includes('id="nvaMic"'), 'the mic button is part of the composer markup');
  assert.ok(w.panel.innerHTML.includes('aria-label="Speak to Nex by voice"'), 'the mic button carries an accessible label');
  assert.ok(w.panel.innerHTML.includes('title="Speak to Nex"'), 'the mic button carries a title');
  assert.equal(w.mic.disabled, false, 'the mic is enabled when speech recognition exists');
});

test('voice input: without SpeechRecognition the mic is disabled with an explanation, and typing still works', async () => {
  const w = loadWidget((query, cb) => cb([], 'ZERO_RESULTS'));
  assert.ok(w.mic, 'the mic button still renders');
  assert.equal(w.mic.disabled, true, 'the mic is disabled when the browser has no speech recognition');
  assert.match(w.mic.getAttribute('title') || '', /isn\u2019t supported in this browser/, 'the title explains the fallback');
  w.open();
  w.send('How much does a ride cost?');
  assert.match(w.logText(), /is the patient at a healthcare facility/, 'typed chat works exactly as before');
});

test('voice input: interim results fill the input, and a final transcript is sent like a typed message', async () => {
  const FakeRecognition = makeFakeRecognition();
  const w = loadWidget((query, cb) => cb([], 'ZERO_RESULTS'), { speechRecognition: FakeRecognition });
  w.open();
  w.mic.click();
  assert.equal(FakeRecognition.instances.length, 1, 'tapping the mic starts a recognition session');
  const recognition = FakeRecognition.instances[0];
  assert.equal(recognition.started, true);
  assert.equal(recognition.lang, 'en-US');
  assert.ok(w.mic.classList.contains('listening'), 'the mic shows its listening state');
  assert.equal(w.input.getAttribute('placeholder'), 'Listening\u2026', 'the input announces listening');
  recognition.emitResult('How much does a ride', false);
  assert.equal(w.input.value, 'How much does a ride', 'interim speech fills the input without sending');
  assert.ok(!/How much does a ride cost/.test(w.logText()), 'nothing is sent on an interim result');
  recognition.emitResult('How much does a ride cost?', true);
  assert.match(w.logText(), /How much does a ride cost\?/, 'the final transcript lands in the log as the visitor\u2019s message');
  assert.match(w.logText(), /is the patient at a healthcare facility/, 'the final transcript went through the normal send path');
  assert.ok(!w.mic.classList.contains('listening'), 'listening stops after the final result');
});

test('voice input: a second tap stops listening, closing the chat stops it too, and errors are spoken back in chat', async () => {
  const FakeRecognition = makeFakeRecognition();
  const w = loadWidget((query, cb) => cb([], 'ZERO_RESULTS'), { speechRecognition: FakeRecognition });
  w.open();
  w.mic.click();
  const first = FakeRecognition.instances[0];
  w.mic.click();
  assert.equal(first.stopped, true, 'a second tap stops the session');
  assert.ok(!w.mic.classList.contains('listening'), 'the listening state clears on stop');

  w.mic.click();
  const second = FakeRecognition.instances[1];
  second.emitError('no-speech');
  assert.match(w.logText(), /didn\u2019t hear anything/, 'a no-speech error is explained in chat, never a dead button');
  assert.ok(!w.mic.classList.contains('listening'), 'the listening state clears on error');

  w.mic.click();
  const third = FakeRecognition.instances[2];
  w.tab.click(); // close the panel
  assert.equal(third.stopped, true, 'closing the chat stops listening');
  assert.ok(!w.mic.classList.contains('listening'), 'the listening state clears when the chat closes');
});

// ---------------------------------------------------------------
// Smart Nex: conversation memory + follow-ups, end to end in the
// widget. The fetch stub routes to the REAL assistant core and the
// REAL estimate service (platform default settings), so the whole
// loop — wizard, stored state, server-side re-price — executes.
// The maps stub measures 10.0 road miles / 25 minutes each way.
const { createAssistant: createAssistantCore } = require('../netlify/functions/_shared/visitor-assistant-core.cjs');
const { createEstimator: createEstimatorSvc, mergeSettings: mergeSettingsSvc } = require('../netlify/functions/_shared/visitor-estimate.cjs');

function loadSmartWidget() {
  const placesCalls = [];
  const maps = makeMapsStub((query, cb) => cb([], 'ZERO_RESULTS'), placesCalls);
  let routeCalls = 0;
  const BaseDS = maps.DirectionsService;
  maps.DirectionsService = function () {
    const inst = new BaseDS();
    const orig = inst.route.bind(inst);
    inst.route = (req, cb) => { routeCalls++; orig(req, cb); };
    return inst;
  };
  const documentStub = {
    head: makeFakeElement('head'),
    body: makeFakeElement('body'),
    createElement: (tag) => makeFakeElement(tag),
    addEventListener: () => {},
  };
  const windowStub = {
    google: { maps },
    matchMedia: () => ({ matches: true }), // reduced motion: no thinking-state delay
  };
  const widgetEstimator = createEstimatorSvc({ loadSettings: async () => mergeSettingsSvc(null) });
  const assistantCore = createAssistantCore({
    fetchImpl: noFetch, env: {},
    estimator: createEstimatorSvc({ loadSettings: async () => mergeSettingsSvc(null) })
  });
  const estimateCalls = [];
  const assistantCalls = [];
  const fetchStub = async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (String(url).includes('visitor-estimate')) {
      estimateCalls.push(body);
      const res = await widgetEstimator.estimate(body, '10.7.0.1');
      return { ok: res.status === 200, json: async () => res.body };
    }
    if (String(url).includes('visitor-assistant')) {
      assistantCalls.push(body);
      const res = await assistantCore.ask(body.question, '10.7.0.2', { state: body.state, history: body.history });
      return { ok: res.status === 200, json: async () => res.body };
    }
    throw new Error('unexpected fetch ' + url);
  };
  const sandbox = { window: windowStub, document: documentStub, fetch: fetchStub, setTimeout, clearTimeout, console };
  vm.createContext(sandbox);
  const src = fs.readFileSync(path.join(__dirname, '..', 'visitor-assistant.js'), 'utf8');
  vm.runInContext(src, sandbox, { filename: 'visitor-assistant.js' });
  const tab = documentStub.body.children.find((c) => c.classList.contains('nvaTab'));
  const panel = documentStub.body.children.find((c) => c.classList.contains('nvaPanel'));
  const log = panel.querySelector('#nvaLog');
  const chips = panel.querySelector('#nvaChips');
  const form = panel.querySelector('#nvaForm');
  const input = panel.querySelector('#nvaInput');
  const widget = {
    estimateCalls,
    assistantCalls,
    routeCalls: () => routeCalls,
    open() { tab.click(); },
    send(text) { input.value = text; form.dispatch('submit'); },
    logText() { return log.children.map((c) => stripTags(c.innerHTML)).join('\n'); },
    logHtml() { return log.children.map((c) => c.innerHTML).join('\n'); },
    inputLabelText() { const l = panel.querySelector('#nvaInputLabel'); return l ? l.textContent : null; },
    chipLabels() { return chips.children.map((c) => c.textContent); },
    clickChip(label) {
      const chip = chips.children.find((c) => c.textContent === label);
      assert.ok(chip, 'chip not found: ' + label + ' (have: ' + widget.chipLabels().join(' | ') + ')');
      chip.click();
    },
  };
  return widget;
}

const SMART_TRIP = {
  pickup: '100 Main Street, Clarksburg, MD',
  dropoff: '200 Elm Street, Rockville, MD',
  date: '2027-01-06', // a Wednesday
  time: '10:00',
  loadedMiles: 10,
  durationMinutes: 25,
  pickupState: 'MD', dropoffState: 'MD',
  pickupLat: 39.1, pickupLng: -77.2, dropoffLat: 39.1, dropoffLng: -77.2
};

async function expectedTotal(overrides) {
  const est = createEstimatorSvc({ loadSettings: async () => mergeSettingsSvc(null) });
  const res = await est.estimate({ ...SMART_TRIP, service: 'ambulatory', tripType: 'ONE_WAY', ...overrides }, '10.7.0.9');
  assert.equal(res.status, 200);
  return res.body.estimate.displayTotal;
}

async function completeFirstEstimate(w) {
  w.open();
  w.send('How much does a ride cost?');
  w.send('No'); // facility question first: patient at home — standard rates, flow otherwise unchanged
  w.send(SMART_TRIP.pickup);
  w.send(SMART_TRIP.dropoff);
  w.clickChip('Ambulatory');
  w.clickChip('One way');
  w.send('January 6, 2027 at 10 AM');
  await flush(24);
  assert.equal(w.estimateCalls.length, 1, 'the wizard priced the trip once');
}

test('smart Nex: follow-ups re-price the same trip without restarting the wizard or re-measuring', async () => {
  const w = loadSmartWidget();
  await completeFirstEstimate(w);
  const ambTotal = await expectedTotal({});
  assert.match(w.logText(), new RegExp('about \\$' + ambTotal + '\\b'), 'the first estimate renders');
  assert.equal(w.routeCalls(), 1, 'one Directions measurement for the one-way trip');

  // Anthony's scenario, verbatim: change only the ride type.
  w.send('for the same what would be the price for stretcher');
  await flush(24);
  const stretcherTotal = await expectedTotal({ service: 'stretcher' });
  assert.match(w.logText(), /Same trip as a stretcher ride \u2014 everything else unchanged\./);
  assert.match(w.logText(), new RegExp('about \\$' + stretcherTotal + '\\b'));
  assert.equal(w.estimateCalls.length, 1, 'the follow-up did NOT restart the wizard estimate path');
  assert.equal(w.routeCalls(), 1, 'the follow-up reuses the stored miles — no new Directions call');
  const swapCall = w.assistantCalls[w.assistantCalls.length - 1];
  assert.equal(swapCall.state.lastEstimate.inputs.service, 'ambulatory', 'the widget sent the stored trip with the question');
  assert.equal(swapCall.state.lastEstimate.inputs.loadedMiles, 10);

  // Flip to round trip.
  w.send('and round trip?');
  await flush(24);
  const rtTotal = await expectedTotal({ service: 'stretcher', tripType: 'ROUND_TRIP', returnMiles: 10 });
  assert.match(w.logText(), /Same trip as a round trip \u2014 everything else unchanged\./);
  assert.match(w.logText(), new RegExp('about \\$' + rtTotal + '\\b'));
  assert.equal(w.routeCalls(), 1, 'still no re-measuring');

  // A knowledge question mid-conversation answers normally.
  w.send('What are your hours?');
  await flush(24);
  assert.match(w.logText(), /7 AM/);
  assert.match(w.logText(), /7 PM/);

  // And back to one way — the stretcher price returns.
  w.send('OK back to one way');
  await flush(24);
  assert.match(w.logText(), /Same trip as a one-way trip \u2014 everything else unchanged\./);
  const totals = w.logText().match(new RegExp('about \\$' + stretcherTotal + '\\b', 'g')) || [];
  assert.ok(totals.length >= 2, 'the one-way stretcher figure is quoted again after flipping back');
  assert.equal(w.estimateCalls.length, 1, 'the wizard never restarted');
});

test('smart Nex: an address change re-enters the flow with every other detail kept', async () => {
  const w = loadSmartWidget();
  await completeFirstEstimate(w);
  w.send('change the pickup to 300 Pine Street, Bethesda, MD');
  await flush(30);
  assert.equal(w.estimateCalls.length, 2, 'the changed trip is re-measured and re-priced');
  assert.equal(w.estimateCalls[1].pickup, '300 Pine Street, Bethesda, MD');
  assert.equal(w.estimateCalls[1].dropoff, SMART_TRIP.dropoff, 'the untouched end carries over');
  assert.equal(w.estimateCalls[1].service, 'ambulatory', 'the ride type carries over');
  assert.equal(w.estimateCalls[1].date, SMART_TRIP.date, 'the date carries over');
  assert.equal(w.routeCalls(), 2, 'only the address change re-measures');
});

test('smart Nex: naming a facility prices the estimate at the institutional rate and carries into the booking link', async () => {
  const w = loadSmartWidget();
  w.open();
  w.send('How much does a ride cost?');
  assert.match(w.logText(), /is the patient at a healthcare facility/, 'the facility question comes first, before the pickup');
  w.send('Yes');
  await flush(8);
  w.send('Silver Spring Nursing Home'); // free-fill: counts the same as a listed facility
  assert.match(w.logText(), /price this at our institutional rate/);
  w.send(SMART_TRIP.pickup); // a typed name has no resolved place: the pickup is asked next
  w.send(SMART_TRIP.dropoff);
  w.clickChip('Ambulatory');
  w.clickChip('One way');
  w.send('January 6, 2027 at 10 AM');
  await flush(24);
  assert.equal(w.estimateCalls.length, 1, 'the wizard priced the trip once');
  assert.equal(w.estimateCalls[0].institutionName, 'Silver Spring Nursing Home', 'the estimate request carries the institution');
  const govTotal = await expectedTotal({ institutionName: 'Silver Spring Nursing Home' });
  const stdTotal = await expectedTotal({});
  assert.ok(govTotal < stdTotal, 'the institutional rate is lower than standard for the same trip');
  assert.match(w.logText(), new RegExp('about \\$' + govTotal + '\\b'), 'the institutional total renders');
  assert.ok(w.logHtml().includes('mynexusride.com/?institution=Silver%20Spring%20Nursing%20Home'),
    'the booking link carries the institution into the booking app');
  assert.ok(!w.logHtml().includes('institutionAddress'),
    'a typed facility name has no resolved address, so the link carries the name alone and the app asks for the pickup');
  assert.ok(w.logHtml().includes('&pickup=100%20Main%20Street%2C%20Clarksburg%2C%20MD&dropoff=200%20Elm%20Street%2C%20Rockville%2C%20MD'),
    'the booking link still carries the trip pickup and dropoff the visitor entered');
});

test('smart Nex: a plain trip booking link carries the pickup and dropoff', async () => {
  const w = loadSmartWidget();
  await completeFirstEstimate(w);
  assert.ok(w.logHtml().includes('mynexusride.com/?pickup=100%20Main%20Street%2C%20Clarksburg%2C%20MD&dropoff=200%20Elm%20Street%2C%20Rockville%2C%20MD'),
    'the booking link pre-populates both ends of the trip in the booking app');
  assert.ok(!w.logHtml().includes('institution='), 'no institution parameters on a trip from home');
});

test('smart Nex: picking a listed facility makes it the pickup', async () => {
  const facility = {
    name: 'Silver Spring Nursing Home',
    vicinity: '100 Nursing Way, Silver Spring, MD',
    place_id: 'facility-1',
    geometry: { location: { lat: () => 39.05, lng: () => -77.05 } },
  };
  const w = loadWidget((query, cb) => {
    if (/nursing|hospital/i.test(String(query))) cb([facility], 'OK');
    else cb([], 'ZERO_RESULTS');
  });
  w.open();
  w.send('How much does a ride cost?');
  w.clickChip('Yes \u2014 at a facility');
  await flush(12);
  assert.ok(w.chipLabels().includes('Silver Spring Nursing Home'), 'the nearby facility is offered as a chip');
  w.clickChip('Silver Spring Nursing Home');
  assert.match(w.logText(), /I\u2019ll use Silver Spring Nursing Home as the pickup/, 'the facility is announced as the pickup');
  assert.match(w.logText(), /price this at our institutional rate/);
  // No pickup question follows: the flow is already at drop-off.
  w.send('200 Hospital Road, Annapolis, MD');
  w.clickChip('Ambulatory');
  w.clickChip('One way');
  w.send('tomorrow at 10 AM');
  await flush(24);
  assert.equal(w.estimateCalls.length, 1, 'the estimate endpoint is called once');
  assert.equal(w.estimateCalls[0].pickup, 'Silver Spring Nursing Home, 100 Nursing Way, Silver Spring, MD',
    'the estimate is measured from the facility');
  assert.equal(w.estimateCalls[0].institutionName, 'Silver Spring Nursing Home', 'the estimate request carries the institution');
  assert.ok(w.logHtml().includes('mynexusride.com/?institution=Silver%20Spring%20Nursing%20Home&institutionAddress=Silver%20Spring%20Nursing%20Home%2C%20100%20Nursing%20Way%2C%20Silver%20Spring%2C%20MD'),
    'the booking link carries the listed facility\u2019s address so the app pre-populates the pickup');
  assert.ok(w.logHtml().includes('&pickup=Silver%20Spring%20Nursing%20Home%2C%20100%20Nursing%20Way%2C%20Silver%20Spring%2C%20MD&dropoff=200%20Hospital%20Road%2C%20Annapolis%2C%20MD'),
    'the generic pickup on the same link is that same facility address, and the dropoff travels too');
});

test('facility type-ahead: typing a name surfaces filtered institution suggestions, and picking one sets it as the pickup', async () => {
  const listed = {
    name: 'Silver Spring Nursing Home',
    vicinity: '100 Nursing Way, Silver Spring, MD',
    place_id: 'facility-1',
    types: ['nursing_home'],
    geometry: { location: { lat: () => 39.05, lng: () => -77.05 } },
  };
  const suburban = {
    name: 'Suburban Hospital',
    formatted_address: '8600 Old Georgetown Rd, Bethesda, MD 20814, USA',
    place_id: 'suburban-1',
    types: ['hospital'],
    geometry: { location: { lat: () => 39.0, lng: () => -77.1 } },
  };
  const hardware = {
    name: 'Suburban Hardware',
    place_id: 'hardware-1',
    types: ['hardware_store', 'store'],
    geometry: { location: { lat: () => 39.01, lng: () => -77.11 } },
  };
  const postOffice = {
    name: 'Suburban Post Office',
    place_id: 'postoffice-1',
    types: ['post_office'],
    geometry: { location: { lat: () => 39.02, lng: () => -77.12 } },
  };
  const w = loadWidget((query, cb) => {
    const q = String(query);
    if (/^sub/i.test(q)) cb([suburban, hardware, postOffice, listed], 'OK');
    else if (/nursing|hospital/i.test(q)) cb([listed], 'OK');
    else cb([], 'ZERO_RESULTS');
  });
  w.open();
  w.send('How much does a ride cost?');
  w.clickChip('Yes \u2014 at a facility');
  await flush(12);
  assert.ok(w.chipLabels().includes('Silver Spring Nursing Home'), 'the region-guided facility is offered first');
  // Typing 3+ characters pre-completes from Places.
  w.type('Sub');
  await new Promise((r) => setTimeout(r, 400)); // debounce + search
  await flush(12);
  assert.ok(w.placesCalls.includes('Sub'), 'the typed text went to Places as a text search');
  const labels = w.chipLabels();
  assert.ok(labels.includes('Suburban Hospital'), 'the matching hospital is suggested');
  assert.ok(!labels.includes('Suburban Hardware'), 'a non-institution result is filtered out');
  assert.ok(!labels.includes('Suburban Post Office'), 'a post office is filtered out');
  assert.ok(!labels.includes('Silver Spring Nursing Home'),
    'a facility already shown as a region-guided option is not duplicated in the suggestions');
  // Deleting back below 3 characters restores the region-guided row.
  w.type('Su');
  await flush(8);
  assert.ok(w.chipLabels().includes('Silver Spring Nursing Home'), 'clearing the typing restores the region-guided chips');
  // Type again and pick the suggestion: exactly the listed-pick path.
  w.type('Sub');
  await new Promise((r) => setTimeout(r, 400));
  await flush(12);
  w.clickChip('Suburban Hospital');
  assert.match(w.logText(), /I\u2019ll use Suburban Hospital as the pickup/, 'the picked suggestion becomes the pickup');
  assert.match(w.logText(), /price this at our institutional rate/);
  w.send('200 Hospital Road, Annapolis, MD');
  w.clickChip('Ambulatory');
  w.clickChip('One way');
  w.send('tomorrow at 10 AM');
  await flush(24);
  assert.equal(w.estimateCalls.length, 1, 'the estimate endpoint is called once');
  assert.equal(w.estimateCalls[0].pickup, '8600 Old Georgetown Rd, Bethesda, MD 20814, USA',
    'the estimate is measured from the suggestion\u2019s resolved address');
  assert.equal(w.estimateCalls[0].institutionName, 'Suburban Hospital', 'the estimate request carries the institution');
  assert.equal(w.estimateCalls[0].institutionAddress, '8600 Old Georgetown Rd, Bethesda, MD 20814, USA',
    'the estimate request carries the resolved facility address');
  assert.ok(w.logHtml().includes('mynexusride.com/?institution=Suburban%20Hospital&institutionAddress=8600%20Old%20Georgetown%20Rd%2C%20Bethesda%2C%20MD%2020814%2C%20USA'),
    'the booking link carries the facility address so the app opens with the pickup pre-populated');
});

test('facility type-ahead: a picked suggestion with no resolvable address asks for the address, then proceeds', async () => {
  const noAddress = {
    name: 'Suburban Rehab Center',
    place_id: 'rehab-1',
    types: ['health'],
    geometry: { location: { lat: () => 39.0, lng: () => -77.1 } },
  };
  const w = loadWidget((query, cb) => {
    if (/^sub/i.test(String(query))) cb([noAddress], 'OK');
    else cb([], 'ZERO_RESULTS');
  });
  w.open();
  w.send('How much does a ride cost?');
  w.clickChip('Yes \u2014 at a facility');
  await flush(12);
  w.type('Sub');
  await new Promise((r) => setTimeout(r, 400));
  await flush(12);
  assert.ok(w.chipLabels().includes('Suburban Rehab Center'), 'the address-less match is still suggested by name');
  w.clickChip('Suburban Rehab Center');
  assert.match(w.logText(), /don\u2019t have an address for Suburban Rehab Center yet/, 'Nex asks for the address instead of proceeding without one');
  assert.match(w.logText(), /price this at our institutional rate/, 'institutional pricing still applies');
  // The typed address answer is accepted as the pickup; the flow continues.
  w.send('8600 Old Georgetown Rd, Bethesda, MD');
  w.send('200 Hospital Road, Annapolis, MD');
  w.clickChip('Ambulatory');
  w.clickChip('One way');
  w.send('tomorrow at 10 AM');
  await flush(24);
  assert.equal(w.estimateCalls.length, 1, 'the estimate endpoint is called once');
  assert.equal(w.estimateCalls[0].pickup, '8600 Old Georgetown Rd, Bethesda, MD', 'the typed address became the pickup');
  assert.equal(w.estimateCalls[0].institutionName, 'Suburban Rehab Center', 'the estimate request carries the institution');
});

test('facility type-ahead: a typed name that matches no suggestion still free-fills exactly as written', async () => {
  const suburban = {
    name: 'Suburban Hospital',
    formatted_address: '8600 Old Georgetown Rd, Bethesda, MD 20814, USA',
    place_id: 'suburban-1',
    types: ['hospital'],
    geometry: { location: { lat: () => 39.0, lng: () => -77.1 } },
  };
  const w = loadWidget((query, cb) => {
    if (/^sub/i.test(String(query))) cb([suburban], 'OK');
    else cb([], 'ZERO_RESULTS');
  });
  w.open();
  w.send('How much does a ride cost?');
  w.clickChip('Yes \u2014 at a facility');
  await flush(12);
  w.type('Sub');
  await new Promise((r) => setTimeout(r, 400));
  await flush(12);
  assert.ok(w.chipLabels().includes('Suburban Hospital'), 'suggestions are showing');
  // Autocomplete is an aid, never a gate: sending a different name
  // takes it verbatim through the free-fill path.
  w.send('Nonexistent Care Home');
  assert.match(w.logText(), /Got it \u2014 Nonexistent Care Home/, 'the typed name is accepted as written');
  assert.match(w.logText(), /price this at our institutional rate/, 'the free-filled name prices at the institutional rate');
  assert.match(w.logText(), /don\u2019t have an address for Nonexistent Care Home yet/, 'and its address is asked for next');
});

test('smart Nex: with no estimate yet, a follow-up-shaped message behaves as before', async () => {
  const w = loadSmartWidget();
  w.open();
  w.send('What are your hours?');
  await flush(24);
  assert.match(w.logText(), /7 AM/);
  assert.equal(w.assistantCalls.length, 1);
  assert.equal(w.assistantCalls[0].state, null, 'no state is sent before any estimate exists');
});



// ---------------------------------------------------------------
// Estimate block + Section 508 pass: the key values a visitor
// came for render as a structured block (from the response's
// structured fields, not the prose), and the widget carries its
// accessibility contract — live region, named controls, visible
// focus, 3:1 control borders, 44px targets, per-step input label.

test('estimate block: the guided estimate opens with the structured block, then the narrative', async () => {
  const w = loadSmartWidget();
  await completeFirstEstimate(w);
  const ambTotal = await expectedTotal({});
  const html = w.logHtml();
  const blockAt = html.indexOf('nvaEstBlock');
  assert.ok(blockAt >= 0, 'the estimate renders a structured block');
  assert.match(html, /<span class="nvaEstLabel">Your rough estimate<\/span>/, 'the block is labeled, not color alone');
  assert.match(html, new RegExp('<span class="nvaEstTotal">\\$' + ambTotal + '<\\/span>'), 'the tool-returned total is the hero figure');
  assert.match(html, /<span class="nvaEstMeta">Ambulatory \u00b7 One way \u00b7 10\.0 mi \u00b7 Wed, Jan 6 at 10:00 AM<\/span>/,
    'the meta line is built from the structured service, trip type, miles and date/time');
  const narrativeAt = html.indexOf('How I got there');
  assert.ok(narrativeAt > blockAt, 'the narrative explanation follows the block');
  assert.match(html, new RegExp('<strong>\\$' + ambTotal + '<\\/strong>'), 'the narrative bolds the tool-returned total');
});

test('estimate block: a follow-up re-price renders its own block for the changed trip', async () => {
  const w = loadSmartWidget();
  await completeFirstEstimate(w);
  w.send('for the same what would be the price for stretcher');
  await flush(24);
  const stretcherTotal = await expectedTotal({ service: 'stretcher' });
  const html = w.logHtml();
  const blocks = html.match(/nvaEstBlock/g) || [];
  assert.equal(blocks.length, 2, 'each priced answer gets its own block');
  assert.match(html, new RegExp('<span class="nvaEstTotal">\\$' + stretcherTotal + '<\\/span>'), 'the re-priced total leads its block');
  assert.match(html, /<span class="nvaEstMeta">Stretcher \u00b7 One way \u00b7 10\.0 mi \u00b7 Wed, Jan 6 at 10:00 AM<\/span>/,
    'the follow-up block describes the changed trip from the echoed structured state');
  assert.match(html, new RegExp('<strong>\\$' + stretcherTotal + '<\\/strong>'), 'the follow-up narrative bolds its tool-returned total');
});

test('the chat input label follows the estimate flow step', async () => {
  const w = loadSmartWidget();
  w.open();
  w.send('How much does a ride cost?');
  assert.equal(w.inputLabelText(), 'Whether the patient is at a healthcare facility');
  w.send('No');
  assert.equal(w.inputLabelText(), 'Pickup address or place name');
  w.send(SMART_TRIP.pickup);
  assert.equal(w.inputLabelText(), 'Drop-off address or place name');
  w.send(SMART_TRIP.dropoff);
  assert.equal(w.inputLabelText(), 'Ride type');
  w.clickChip('Ambulatory');
  assert.equal(w.inputLabelText(), 'One way or round trip');
  w.clickChip('One way');
  assert.equal(w.inputLabelText(), 'Pickup date and time');
});

test('508 contract: live region, focus visibility, contrast borders, target sizes, estimate hero', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'visitor-assistant.js'), 'utf8');
  // The chat log announces answers: a polite live region with log semantics.
  assert.match(src, /id="nvaLog" role="log" aria-live="polite"/, 'chat log is a polite live region');
  // Keyboard focus is visible on every control.
  assert.match(src, /:focus-visible/, 'keyboard focus is styled');
  assert.match(src, /outline:3px solid #0e5c8c/, 'focus ring meets 3:1 on light surfaces');
  assert.match(src, /outline:3px solid #ffffff/, 'dark controls get a light ring with a halo');
  // Interactive-component borders meet the 3:1 non-text minimum;
  // the old sub-3:1 border colors are gone.
  assert.ok(!src.includes('#b9cfdd') && !src.includes('#aebfcb'), 'sub-3:1 control border colors are gone');
  assert.match(src, /\.nvaChip\{[^}]*border:1px solid #6e8ca3/, 'chip border meets 3:1');
  assert.match(src, /\.nvaInput\{[^}]*border:1px solid #6e8ca3/, 'input border meets 3:1');
  assert.match(src, /\.nvaCall\{flex:1\.3;[^}]*border:1px solid #6e8ca3/, 'call button border meets 3:1');
  // Touch targets: the restore-suggestions button joins the 44px set.
  assert.match(src, /\.nvaAskMore\{min-height:44px/, 'the restore-suggestions button is a 44px target');
  // Reduced motion stills the typing indicator (the text remains).
  assert.match(src, /prefers-reduced-motion:reduce\)\{[\s\S]{0,120}\.nvaTypingGif\{display:none\}/, 'reduced motion stills the typing indicator');
  // The chat input has a real label element whose text follows the flow.
  assert.match(src, /id="nvaInputLabel"/, 'the chat input has a real label element');
  // The estimate total is large and heavy — emphasis by size and
  // weight with a text label, never by color alone.
  assert.match(src, /\.nvaEstTotal\{[^}]*font:800 27px/, 'the estimate total renders large and heavy');
  assert.match(src, /\.nvaEstLabel\{[^}]*text-transform:uppercase/, 'the estimate block carries a text label');
});

// ---------------------------------------------------------------
// Entry welcome bubble: once per session, after a short beat, the
// widget pops a welcome beside the edge tab. These tests run the
// widget in the fake DOM with a manual timer queue (so the beat,
// the modal polling and the 30s auto-collapse are deterministic),
// a Map-backed sessionStorage shared across loads (two loads = two
// page views in one session), captured document listeners (for
// Escape) and focus tracking (to prove the pop never steals focus).

const EXPECTED_WELCOME = 'Hi, I\u2019m Nex \u2014 the Nexus Medical Transit Virtual Assistant. I can answer questions about our rides and work out what a ride would cost. Do you want to know what your ride would cost?';

function loadWelcomeWidget(options) {
  const opts = options || {};
  const storageData = opts.storageData || new Map();
  const sessionStorageStub = {
    getItem: (k) => (storageData.has(k) ? storageData.get(k) : null),
    setItem: (k, v) => { storageData.set(k, String(v)); },
    removeItem: (k) => { storageData.delete(k); },
  };
  let now = 0;
  let nextTimer = 1;
  const timers = new Map();
  const fakeSetTimeout = (fn, delay) => {
    const id = nextTimer++;
    timers.set(id, { fn, at: now + (Number(delay) || 0) });
    return id;
  };
  const fakeClearTimeout = (id) => { timers.delete(id); };
  function advance(ms) {
    const target = now + ms;
    for (;;) {
      let dueId = null;
      let dueAt = Infinity;
      for (const [id, t] of timers) {
        if (t.at <= target && (t.at < dueAt || (t.at === dueAt && id < dueId))) { dueId = id; dueAt = t.at; }
      }
      if (dueId === null) break;
      const t = timers.get(dueId);
      timers.delete(dueId);
      now = t.at;
      t.fn();
    }
    now = target;
  }
  const docListeners = {};
  const modal = makeFakeElement('div');
  modal.setAttribute('aria-modal', 'true');
  const modalChild = makeFakeElement('button');
  modal.appendChild(modalChild);
  modal.contains = (target) => target === modal || target === modalChild;
  modalChild.closest = (sel) => (String(sel).includes('aria-modal') ? modal : null);
  const documentStub = {
    head: makeFakeElement('head'),
    body: makeFakeElement('body'),
    activeElement: null,
    createElement: (tag) => makeFakeElement(tag),
    addEventListener: (type, fn) => { (docListeners[type] = docListeners[type] || []).push(fn); },
    querySelector: (sel) => {
      if (sel === 'dialog[open]' || sel === '[aria-modal="true"]' || sel === 'dialog[open],[aria-modal="true"]') {
        return opts.isModalOpen && opts.isModalOpen() ? modal : null;
      }
      return null;
    },
  };
  const windowStub = {
    google: { maps: makeMapsStub((query, cb) => cb([], 'ZERO_RESULTS'), []) },
    matchMedia: () => ({ matches: opts.reducedMotion !== false }),
    sessionStorage: sessionStorageStub,
  };
  if (opts.config) windowStub.NEXUS_VISITOR_ASSISTANT = opts.config;
  const sandbox = {
    window: windowStub, document: documentStub,
    fetch: opts.fetchImpl || (async () => { throw new Error('network disabled in welcome tests'); }),
    setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout, console,
  };
  vm.createContext(sandbox);
  const src = fs.readFileSync(path.join(__dirname, '..', 'visitor-assistant.js'), 'utf8');
  vm.runInContext(src, sandbox, { filename: 'visitor-assistant.js' });
  const tab = documentStub.body.children.find((c) => c.classList.contains('nvaTab'));
  const panel = documentStub.body.children.find((c) => c.classList.contains('nvaPanel'));
  const bubble = documentStub.body.children.find((c) => c.classList.contains('nvaBubble'));
  const live = documentStub.body.children.find((c) => c.classList.contains('nvaSrOnly'));
  const bubbleMain = bubble.querySelector('.nvaBubbleMain');
  const bubbleClose = bubble.querySelector('.nvaBubbleClose');
  const log = panel.querySelector('#nvaLog');
  const chips = panel.querySelector('#nvaChips');
  const form = panel.querySelector('#nvaForm');
  const input = panel.querySelector('#nvaInput');
  const close = panel.querySelector('.nvaClose');
  const outside = makeFakeElement('main');
  const panelChildren = [log, chips, form, input, close];
  const isWithin = (root, target) => {
    let node = target;
    while (node) {
      if (node === root) return true;
      node = node.parent;
    }
    return false;
  };
  panel.contains = (target) => panelChildren.includes(target) || isWithin(panel, target) || isWithin(log, target);
  tab.contains = (target) => target === tab;
  bubble.contains = (target) => target === bubble || target === bubbleMain || target === bubbleClose;
  for (const el of [tab, bubbleMain, bubbleClose, input, close, outside]) {
    el.focus = () => { documentStub.activeElement = el; };
  }
  const widget = {
    storageData,
    advance,
    tab, panel, bubble, live, bubbleMain, bubbleClose,
    log, chips, form, input, close, outside, modal, modalChild,
    bubbleShown: () => bubble.classList.contains('show'),
    panelOpen: () => panel.classList.contains('open'),
    activeElement: () => documentStub.activeElement,
    logText: () => log.children.map((c) => stripTags(c.innerHTML)).join('\n'),
    chipLabels: () => chips.children.map((c) => c.textContent),
    clickChip: (label) => {
      const chip = chips.children.find((c) => c.textContent === label);
      assert.ok(chip, 'chip not found: ' + label + ' (have: ' + widget.chipLabels().join(' | ') + ')');
      chip.click();
    },
    send: (text) => { input.value = text; form.dispatch('submit'); },
    dispatchPointerDown: (target) => (docListeners.pointerdown || []).forEach((fn) => fn({ target, preventDefault() {} })),
    tapOutside: (target) => {
      (docListeners.pointerdown || []).forEach((fn) => fn({ target, preventDefault() {} }));
      (docListeners.click || []).forEach((fn) => fn({ target, preventDefault() {} }));
    },
    pressEscape: () => (docListeners.keydown || []).forEach((fn) => fn({ key: 'Escape', preventDefault() {} })),
  };
  return widget;
}

test('welcome bubble: 508 and placement contract in the widget source', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'visitor-assistant.js'), 'utf8');
  // The bubble text reuses Anthony's cost-prompt line as its invitation.
  assert.match(src, /var WELCOME_TEXT = 'Hi, I\\u2019m Nex[\s\S]{0,200}\+ COST_PROMPT;/, 'welcome text is built on the established cost prompt');
  // Placement: beside the 56px tab, width capped with room to spare.
  assert.match(src, /\.nvaBubble\{[^}]*left:64px/, 'bubble sits beside the edge tab');
  assert.match(src, /\.nvaBubble\{[^}]*width:min\(300px,calc\(100vw - 78px\)\)/, 'bubble width is constrained on narrow screens');
  // It never steals focus: announcement goes through a polite region.
  assert.match(src, /welcomeLive\.setAttribute\('aria-live', 'polite'\)/, 'welcome is announced politely');
  assert.match(src, /welcomeLive\.setAttribute\('role', 'status'\)/, 'welcome announcer is a status region');
  // Both bubble controls are keyboard-operable with visible focus;
  // the dismiss control is a labeled 44px target.
  assert.match(src, /\.nvaBubbleMain:focus-visible,\.nvaBubbleClose:focus-visible\{outline:3px solid #0e5c8c/, 'bubble controls have a visible focus ring');
  assert.match(src, /\.nvaBubbleClose\{[^}]*width:44px;height:44px/, 'dismiss control is 44x44px');
  assert.match(src, /aria-label="Dismiss Nex\\u2019s welcome message"/, 'dismiss control is labeled');
  // Reduced motion: no bubble transition, and the avatar GIF is
  // stilled exactly like the typing indicator.
  assert.match(src, /prefers-reduced-motion:reduce\)\{[^}]*\.nvaBubble\{transition:none!important\}/, 'reduced motion stills the bubble transition');
  assert.match(src, /prefers-reduced-motion:reduce\)\{[\s\S]{0,160}\.nvaBubbleAvatar\{display:none\}/, 'reduced motion stills the bubble avatar');
  // Blocking UI is checked before popping; the session flag is the
  // only thing stored.
  assert.match(src, /document\.querySelector\('dialog\[open\]'\)/, 'an open native dialog blocks the pop');
  assert.match(src, /document\.querySelector\('\[aria-modal="true"\]'\)/, 'an aria-modal dialog blocks the pop');
  assert.match(src, /WELCOME_SEEN_KEY = 'nvaWelcomeSeen'/, 'the session flag key is namespaced');
  assert.match(src, /setTimeout\(showWelcome, 1500\)/, 'the pop waits for the 1.5s beat');
  assert.match(src, /hideWelcome\(\); \}, 30000\)/, 'an ignored bubble gently collapses after 30s');
});

test('welcome bubble: pops once after the beat, announces politely, and never steals focus', () => {
  const shared = new Map();
  const w = loadWelcomeWidget({ storageData: shared });
  assert.equal(w.bubbleShown(), false, 'no bubble before the beat');
  w.advance(1499);
  assert.equal(w.bubbleShown(), false, 'still no bubble just before 1.5s');
  w.advance(1);
  assert.equal(w.bubbleShown(), true, 'the bubble pops at 1.5s');
  assert.equal(w.live.textContent, EXPECTED_WELCOME, 'the polite live region announces the welcome text');
  assert.ok(w.bubble.innerHTML.includes(EXPECTED_WELCOME), 'the bubble shows the welcome text');
  assert.equal(w.activeElement(), null, 'showing the bubble does not move keyboard focus');
  assert.equal(shared.get('nvaWelcomeSeen'), '1', 'the session flag is set when the bubble shows');

  // Second page view in the same session: no re-pop.
  const w2 = loadWelcomeWidget({ storageData: shared });
  w2.advance(10000);
  assert.equal(w2.bubbleShown(), false, 'a later page view in the session does not re-pop');
});

test('welcome bubble: dismiss persists for the rest of the session', () => {
  const shared = new Map();
  const w = loadWelcomeWidget({ storageData: shared });
  w.advance(1500);
  assert.equal(w.bubbleShown(), true);
  w.bubbleClose.click();
  assert.equal(w.bubbleShown(), false, 'the close control dismisses the bubble');
  assert.equal(shared.get('nvaWelcomeSeen'), '1', 'dismissal is recorded for the session');
  const w2 = loadWelcomeWidget({ storageData: shared });
  w2.advance(10000);
  assert.equal(w2.bubbleShown(), false, 'the dismissed welcome stays dismissed on later page views');
});

test('welcome bubble: opening Nex first suppresses the pop-up', () => {
  const shared = new Map();
  const w = loadWelcomeWidget({ storageData: shared });
  w.tab.click();
  assert.equal(w.panelOpen(), true, 'the drawer opens from the tab');
  w.advance(10000);
  assert.equal(w.bubbleShown(), false, 'no pop once Nex has been opened');
  assert.equal(shared.get('nvaWelcomeSeen'), '1', 'opening Nex settles the welcome for the session');
  assert.match(w.logText(), /I answer questions using the information on this website/, 'the tab path keeps the established full greeting');
});

test('welcome bubble: tapping it opens the drawer with the welcome as the first message and the usual chips', () => {
  const w = loadWelcomeWidget({});
  w.advance(1500);
  w.bubbleMain.click();
  assert.equal(w.panelOpen(), true, 'tapping the bubble opens the drawer');
  assert.equal(w.bubbleShown(), false, 'the bubble hides once the drawer opens');
  const firstMessage = w.logText().split('\n')[0];
  assert.equal(firstMessage, EXPECTED_WELCOME, 'the welcome text is the first message in the chat log');
  assert.deepEqual(w.chipLabels(), [
    'Do you want to know what your ride would cost?',
    'What services do you offer?',
    'What areas do you serve?',
    'What are your hours?',
    'How does booking work?',
  ], 'the usual suggestion chips are present');
});

test('welcome bubble: reduced-motion visitors still get the pop, without animation', () => {
  const w = loadWelcomeWidget({ reducedMotion: true });
  w.advance(1500);
  assert.equal(w.bubbleShown(), true, 'the bubble still appears for reduced-motion visitors');
  assert.equal(w.live.textContent, EXPECTED_WELCOME, 'the announcement still fires');
  const src = fs.readFileSync(path.join(__dirname, '..', 'visitor-assistant.js'), 'utf8');
  assert.match(src, /@media \(prefers-reduced-motion:reduce\)\{\.nvaPanel,\.nvaTab,\.nvaBubble\{transition:none!important\}\.nvaTypingGif\{display:none\}\.nvaBubbleAvatar\{display:none\}\}/,
    'the reduced-motion rule covers the bubble and its avatar');
});

test('welcome bubble: Escape dismisses it only while a bubble control has focus, and returns focus to the tab', () => {
  const w = loadWelcomeWidget({});
  w.advance(1500);
  assert.equal(w.bubbleShown(), true);
  // Focus elsewhere on the page: Escape is not hijacked.
  w.pressEscape();
  assert.equal(w.bubbleShown(), true, 'Escape with focus elsewhere leaves the bubble alone');
  // Focus on the bubble itself: Escape dismisses and focus lands on the tab.
  w.bubbleMain.focus();
  assert.equal(w.activeElement(), w.bubbleMain);
  w.pressEscape();
  assert.equal(w.bubbleShown(), false, 'Escape dismisses the bubble when it has focus');
  assert.equal(w.activeElement(), w.tab, 'focus returns to the Nex tab');
});

test('welcome bubble: an open modal delays the pop until it closes', () => {
  let modalOpen = true;
  const shared = new Map();
  const w = loadWelcomeWidget({ storageData: shared, isModalOpen: () => modalOpen });
  w.advance(1500);
  assert.equal(w.bubbleShown(), false, 'no pop over an open modal');
  w.advance(3000);
  assert.equal(w.bubbleShown(), false, 'the welcome keeps waiting while the modal is open');
  assert.equal(shared.has('nvaWelcomeSeen'), false, 'the session flag is not set while waiting');
  modalOpen = false;
  w.advance(1000);
  assert.equal(w.bubbleShown(), true, 'the welcome pops once the modal closes');
  assert.equal(shared.get('nvaWelcomeSeen'), '1');
});

test('welcome bubble: blocking UI that never closes skips the page view without setting the session flag', () => {
  let modalOpen = true;
  const shared = new Map();
  const w = loadWelcomeWidget({ storageData: shared, isModalOpen: () => modalOpen });
  w.advance(40000);
  assert.equal(w.bubbleShown(), false, 'the welcome gives up on this page view');
  assert.equal(shared.has('nvaWelcomeSeen'), false, 'skipping does not burn the once-per-session pop');
  // A later page view in the same session may still pop.
  modalOpen = false;
  const w2 = loadWelcomeWidget({ storageData: shared, isModalOpen: () => modalOpen });
  w2.advance(1500);
  assert.equal(w2.bubbleShown(), true, 'the next page view pops normally');
});

test('welcome bubble: an ignored bubble gently collapses after 30 seconds and does not re-pop', () => {
  const shared = new Map();
  const w = loadWelcomeWidget({ storageData: shared });
  w.advance(1500);
  assert.equal(w.bubbleShown(), true);
  w.advance(29999);
  assert.equal(w.bubbleShown(), true, 'the bubble is still there just before 30s');
  w.advance(1);
  assert.equal(w.bubbleShown(), false, 'the bubble collapses at 30s');
  assert.equal(shared.get('nvaWelcomeSeen'), '1', 'the session flag survives the collapse');
  const w2 = loadWelcomeWidget({ storageData: shared });
  w2.advance(10000);
  assert.equal(w2.bubbleShown(), false, 'no re-pop later in the session');
});

// ---------------------------------------------------------------
// Nex placement + panel closing: the default placement is the left
// edge; a page-level opt-in can mirror Nex to the right (the facility
// portal). The panel closes only when the visitor closes it — X,
// tab, Escape or an outside press; there is no inactivity
// auto-close. Closing hides the panel only and leaves the session
// intact.

test('Nex placement: right-side variant is opt-in and left remains the default', () => {
  const widgetSrc = fs.readFileSync(path.join(__dirname, '..', 'visitor-assistant.js'), 'utf8');
  const platformSrc = fs.readFileSync(path.join(__dirname, '..', 'platform.js'), 'utf8');
  const facilityHtml = fs.readFileSync(path.join(__dirname, '..', 'facility.html'), 'utf8');
  assert.match(widgetSrc, /WIDGET_CONFIG\.side === 'right' \? 'right' : 'left'/, 'only an explicit right setting mirrors Nex');
  assert.doesNotMatch(widgetSrc, /PANEL_IDLE_CLOSE_MS|idleCloseMs/, 'the idle auto-close is gone from the widget entirely');
  assert.match(widgetSrc, /\.nvaTab\.nvaRight\{[^}]*left:auto;right:0/, 'the right tab anchors to the right edge');
  assert.match(widgetSrc, /\.nvaTab\.nvaRight\{[^}]*top:calc\(50% \+ 110px\)/, 'the right tab sits below the centered accessibility control');
  assert.match(widgetSrc, /\.nvaBubble\.nvaRight\{[^}]*top:calc\(50% \+ 110px\)/, 'the right bubble aligns with the offset tab');
  assert.match(widgetSrc, /\.nvaPanel\.nvaRight\{[^}]*left:auto;right:0[^}]*transform:translate\(112%,0\)/, 'the right panel hides off the right edge');
  assert.match(widgetSrc, /\.nvaBubble\.nvaRight\{[^}]*left:auto;right:64px/, 'the right welcome bubble sits beside the right tab');
  assert.match(widgetSrc, /\.nvaBubble\.nvaRight:before\{[^}]*right:-7px/, 'the right bubble arrow is mirrored');
  assert.match(platformSrc, /var optedIn=!!\(window\.NEXUS_VISITOR_ASSISTANT && window\.NEXUS_VISITOR_ASSISTANT\.enabled\);/, 'the loader reads the page opt-in');
  assert.match(platformSrc, /utilityPage\.test\(location\.pathname\) && !optedIn/, 'only the password and test-payment utility pages stay excluded without the opt-in');
  assert.doesNotMatch(platformSrc, /staffOrApp/, 'staff and back-office pages no longer exclude Nex (staff mode rollout)');
  assert.doesNotMatch(platformSrc, /appSurface/, 'app pages no longer exclude Nex (everywhere rollout)');
  assert.ok(facilityHtml.indexOf("window.NEXUS_VISITOR_ASSISTANT={enabled:true,side:'right'}") < facilityHtml.indexOf('/platform.js'), 'facility.html sets the opt-in before platform.js loads');

  const left = loadWelcomeWidget({});
  assert.equal(left.tab.getAttribute('data-nva-side'), 'left');
  assert.equal(left.tab.classList.contains('nvaRight'), false);
  assert.equal(left.panel.classList.contains('nvaRight'), false);
  assert.equal(left.bubble.classList.contains('nvaRight'), false);

  const right = loadWelcomeWidget({ config: { enabled: true, side: 'right' } });
  assert.equal(right.tab.getAttribute('data-nva-side'), 'right');
  assert.equal(right.tab.classList.contains('nvaRight'), true);
  assert.equal(right.panel.classList.contains('nvaRight'), true);
  assert.equal(right.bubble.classList.contains('nvaRight'), true);
});

test('Nex panel: X closes it and returns focus from inside the panel to the tab', () => {
  const w = loadWelcomeWidget({ config: { enabled: true, side: 'right' } });
  w.tab.click();
  assert.equal(w.panelOpen(), true);
  w.close.focus();
  w.close.click();
  assert.equal(w.panelOpen(), false, 'the X button closes the panel');
  assert.equal(w.activeElement(), w.tab, 'focus returns to the Ask Nex tab');
  w.tab.click();
  assert.equal(w.panelOpen(), true, 'the panel can reopen after closing');
  assert.match(w.logText(), /I answer questions using the information on this website/, 'the greeting remains in the reopened log');
  assert.equal(w.logText().split('I answer questions using the information on this website').length - 1, 1, 'reopening does not duplicate the greeting');
});

test('Nex panel: an outside tap closes it, while panel and host-modal taps do not', () => {
  let modalOpen = false;
  const w = loadWelcomeWidget({ isModalOpen: () => modalOpen });
  w.tab.click();
  w.dispatchPointerDown(w.input);
  assert.equal(w.panelOpen(), true, 'a press inside the panel does not close it');
  modalOpen = true;
  w.tapOutside(w.modalChild);
  assert.equal(w.panelOpen(), true, 'a press inside an open host-page modal does not close Nex');
  modalOpen = false;
  w.input.focus();
  w.tapOutside(w.outside);
  assert.equal(w.panelOpen(), false, 'a tap outside the widget closes the panel');
  assert.equal(w.activeElement(), w.tab, 'focus inside the panel returns to the tab on an outside close');

  // With focus outside the panel, closing must not steal it.
  w.tab.click();
  w.outside.focus();
  w.tapOutside(w.outside);
  assert.equal(w.panelOpen(), false);
  assert.equal(w.activeElement(), w.outside, 'an outside close does not move focus that was already outside');
});

test('Nex panel: no idle auto-close — an untouched panel is still open after 10 minutes', () => {
  // The idleCloseMs config is passed on purpose: the widget no
  // longer reads it, and even a page that still sets it must not
  // resurrect a timer. Anthony's instruction (Nov 2, 2026): remove
  // the 15 seconds entirely.
  const w = loadWelcomeWidget({ config: { enabled: true, side: 'right', idleCloseMs: 1000 } });
  w.tab.click();
  assert.equal(w.panelOpen(), true);
  w.advance(600000);
  assert.equal(w.panelOpen(), true, 'ten minutes untouched: the panel is still open');
  // Panel interactions change nothing about that — there is no
  // timer for them to reset.
  w.panel.dispatch('input');
  w.log.dispatch('scroll');
  w.panel.dispatch('click');
  w.advance(600000);
  assert.equal(w.panelOpen(), true, 'twenty minutes in, the panel has never closed on its own');
});

test('Nex panel: composing a message is never interrupted, however long the pause', () => {
  const w = loadWelcomeWidget({ config: { enabled: true, side: 'right' } });
  w.tab.click();
  // The visitor presses into the composer and types, then pauses for
  // minutes with the draft still in the box: the panel must not
  // close on them mid-thought.
  w.input.dispatch('pointerdown');
  w.input.focus();
  w.input.value = 'What does a ride cost from here?';
  w.input.dispatch('input');
  w.advance(60000);
  assert.equal(w.panelOpen(), true, 'a draft in the composer is never closed on');
  assert.equal(w.activeElement(), w.input, 'focus stays in the composer');
  assert.equal(w.input.value, 'What does a ride cost from here?', 'the draft survives the pause');
  // Clearing the draft and moving focus out changes nothing: with
  // no idle timer left, the empty panel simply stays open.
  w.input.value = '';
  w.input.dispatch('input');
  w.outside.focus();
  w.input.dispatch('focusout');
  w.advance(60000);
  assert.equal(w.panelOpen(), true, 'an empty, unfocused panel still does not close on its own');
  assert.equal(w.activeElement(), w.outside, 'focus stays where the visitor left it');
});

test('Nex panel: the panel stays open after the visitor sends a message, however long they read', async () => {
  const w = loadWelcomeWidget({ config: { enabled: true, side: 'right' } });
  w.tab.click();
  w.send('What are your hours?');
  await flush();
  assert.match(w.logText(), /What are your hours\?/, 'the sent question is in the log');
  // The composer is empty again and the only focus in it is the
  // focus the widget restored itself after the send: this post-send
  // pause — sitting reading the answer — is the one that kept
  // closing on Anthony. Minutes pass; the panel must stay open.
  w.advance(120000);
  assert.equal(w.panelOpen(), true, 'a post-send reading pause never closes the panel');
});

test('Nex panel: the panel stays open through the estimate flow, however long the pauses', async () => {
  const w = loadWelcomeWidget({ config: { enabled: true, side: 'right' } });
  w.tab.click();
  w.clickChip('Do you want to know what your ride would cost?');
  assert.match(w.logText(), /is the patient at a healthcare facility/, 'the cost chip starts the estimate flow with the facility question');
  // Pausing between flow steps — reading the question, looking up
  // an address — must not close the panel either.
  w.advance(60000);
  assert.equal(w.panelOpen(), true, 'an in-progress estimate never closes on its own');
  w.send('No');
  await flush(8);
  assert.match(w.logText(), /Where should we pick you up\?/, 'the flow is still alive after the pause');
  w.send('100 Main Street, Clarksburg, MD');
  await flush(8);
  assert.match(w.logText(), /where are you headed\?/, 'the flow advances to drop-off after the pickup');
  w.advance(60000);
  assert.equal(w.panelOpen(), true, 'later flow steps never close on their own either');
});

test('Nex panel: an untouched panel stays open even while the composer holds widget-placed focus', () => {
  const w = loadWelcomeWidget({ config: { enabled: true, side: 'right' } });
  w.tab.click();
  w.advance(60);
  assert.equal(w.activeElement(), w.input, 'opening moves focus into the composer');
  w.advance(600000);
  assert.equal(w.panelOpen(), true, 'an untouched panel never closes on its own');
});

test('Nex panel: conversation and in-progress estimate flow persist through X and outside closes, and never close on their own mid-conversation', async () => {
  const w = loadWelcomeWidget({ config: { enabled: true, side: 'right' } });
  w.tab.click();
  w.send('How much does a ride cost?');
  assert.match(w.logText(), /is the patient at a healthcare facility/, 'the estimate flow starts at the facility question');

  w.close.click();
  assert.equal(w.panelOpen(), false, 'X closes mid-flow');
  w.tab.click();
  assert.match(w.logText(), /is the patient at a healthcare facility/, 'the facility step is still there after reopening');
  w.send('No');
  await flush(8);
  assert.match(w.logText(), /Where should we pick you up\?/, 'the preserved flow advances to the pickup after reopening');
  w.send('100 Main Street, Clarksburg, MD');
  await flush(8);
  assert.match(w.logText(), /where are you headed\?/, 'the preserved flow advances to drop-off after the pickup');

  w.tapOutside(w.outside);
  assert.equal(w.panelOpen(), false, 'an outside tap closes mid-flow');
  w.tab.click();
  w.send('200 Hospital Road, Annapolis, MD');
  await flush(8);
  assert.match(w.logText(), /What type of ride is it\?/, 'the preserved flow advances to ride type after the outside close');

  // With the idle auto-close removed entirely, minutes pass
  // mid-flow and the panel stays open on the same step.
  w.advance(120000);
  assert.equal(w.panelOpen(), true, 'the panel never closes on its own once the conversation has started');
  assert.ok(w.chipLabels().includes('Wheelchair'), 'the flow is still on the ride-type step after the minutes pass');
  w.clickChip('Wheelchair');
  assert.match(w.logText(), /One way, or round trip\?/, 'the preserved flow continues');
});
