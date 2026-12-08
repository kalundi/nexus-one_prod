'use strict';
/*
 * Proactive booking-video offer: Nex attaches the first-party booking
 * walkthrough to estimate, pricing, and booking answers — once per
 * conversation — so visitors see the video without ever asking about
 * social media. The offer is tracked by a one-bit state flag
 * (bookingVideoOffered) that the widget echoes back with each message
 * and sanitizeState preserves only as the strict boolean true.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAssistant } = require('../netlify/functions/_shared/visitor-assistant-core.cjs');
const { createEstimator, mergeSettings } = require('../netlify/functions/_shared/visitor-estimate.cjs');
const { sanitizeState } = require('../netlify/functions/_shared/visitor-conversation.cjs');
const { bookingVideo } = require('../netlify/functions/_shared/nex-social-content.cjs');

const noFetch = async () => { throw new Error('network disabled in tests'); };
const estimatorFor = () => createEstimator({ loadSettings: async () => mergeSettings(null) });
const assistantFor = (overrides = {}) => createAssistant({ fetchImpl: noFetch, env: {}, estimator: estimatorFor(), ...overrides });

const LEAD_IN = 'Want to see how booking works? Here\u2019s a short walkthrough:';
const VIDEO_URL = 'https://nexusmt.com/assets/nexus-booking-app-walkthrough-v6-narrated.mp4';

const BASE_INPUT = {
  pickup: '22505 Gateway Center Dr, Clarksburg, MD 20871',
  dropoff: '9100 Key West Ave, Rockville, MD 20850',
  service: 'ambulatory',
  tripType: 'ONE_WAY',
  date: '2027-01-06',
  time: '10:00',
  loadedMiles: 20,
  durationMinutes: 32,
  pickupState: 'MD',
  dropoffState: 'MD',
  pickupLat: 39.235, pickupLng: -77.285,
  dropoffLat: 39.105, dropoffLng: -77.15
};

async function makeState(estimator, overrides = {}) {
  const inputs = { ...BASE_INPUT, ...overrides };
  const res = await estimator.estimate(inputs, '10.6.0.1');
  assert.equal(res.status, 200);
  assert.equal(res.body.mode, 'estimate');
  return {
    lastEstimate: {
      inputs: { ...inputs, pickupResolved: inputs.pickup, dropoffResolved: inputs.dropoff },
      result: res.body.estimate
    }
  };
}

function videosIn(body) {
  return (body.relatedContent || []).filter(item => item && item.kind === 'video');
}

// ------------------------------------------------------------ provider

test('bookingVideo provider returns the verified first-party walkthrough, or nothing', () => {
  const video = bookingVideo();
  assert.ok(video, 'a booking video exists in the vetted sources');
  assert.equal(video.kind, 'video');
  assert.equal(video.url, VIDEO_URL);
  assert.equal(video.steps.length, 5);
  assert.equal(bookingVideo([]), null, 'an empty catalog yields no offer');
  assert.equal(bookingVideo([
    { id: 'fake', topic: 'booking', kind: 'video', title: 'Booking walkthrough', url: VIDEO_URL, priority: 99, verified: false }
  ]), null, 'unverified videos never qualify');
});

// ------------------------------------------------------------ sanitizer

test('sanitizeState preserves bookingVideoOffered only as the strict boolean true', async () => {
  const state = await makeState(estimatorFor());
  const kept = sanitizeState({ ...state, bookingVideoOffered: true });
  assert.equal(kept.bookingVideoOffered, true);
  assert.ok(kept.lastEstimate, 'the stored estimate rides along');
  assert.deepEqual(sanitizeState({ bookingVideoOffered: true }), { lastEstimate: null, bookingVideoOffered: true });
  assert.deepEqual(sanitizeState({ bookingVideoOffered: 'yes' }), { lastEstimate: null }, 'truthy strings do not count');
  assert.deepEqual(sanitizeState({ bookingVideoOffered: 1 }), { lastEstimate: null }, 'numbers do not count');
  const unflagged = sanitizeState(state);
  assert.equal(unflagged.lastEstimate.inputs.service, 'ambulatory');
  assert.ok(!('bookingVideoOffered' in unflagged), 'no flag in, no flag out');
});

// ------------------------------------------------------------ (a) offers

test('(a) a pricing answer proactively offers the booking walkthrough video', async () => {
  const assistant = assistantFor();
  const { status, body } = await assistant.ask('How much does a ride cost?', '10.6.1.1');
  assert.equal(status, 200);
  assert.ok(body.sources.includes('pricing'));
  const videos = videosIn(body);
  assert.equal(videos.length, 1, 'exactly one video is attached');
  assert.equal(videos[0].url, VIDEO_URL);
  assert.ok(body.answer.trimEnd().endsWith(LEAD_IN), 'the lead-in line closes the answer');
  assert.equal(body.state.bookingVideoOffered, true, 'the offer is marked in the returned state');
});

test('(a) a follow-up estimate answer proactively offers the booking walkthrough video', async () => {
  const estimator = estimatorFor();
  const state = await makeState(estimator);
  const assistant = assistantFor({ estimator });
  const { body } = await assistant.ask('for the same what would be the price for stretcher', '10.6.1.2', { state });
  assert.equal(body.mode, 'followup-estimate');
  const videos = videosIn(body);
  assert.equal(videos.length, 1, 'exactly one video is attached');
  assert.equal(videos[0].url, VIDEO_URL);
  assert.ok(body.answer.includes(LEAD_IN), 'the lead-in line is in the answer text');
  assert.equal(body.state.bookingVideoOffered, true, 'the offer is marked in the returned state');
  assert.equal(body.state.lastEstimate.inputs.service, 'stretcher', 'the re-priced trip still rides along in state');
});

test('a booking how-to answer keeps its single curated video and marks the offer made', async () => {
  const assistant = assistantFor();
  const { body } = await assistant.ask('How does your booking work?', '10.6.1.3');
  assert.ok(body.sources.includes('booking-how'));
  assert.equal(videosIn(body).length, 1, 'the curated video is not duplicated by the proactive offer');
  assert.equal(body.state.bookingVideoOffered, true, 'the offer counts as made, so a later estimate does not re-attach it');
});

// ------------------------------------------------------------ (b) once only

test('(b) a repeat estimate in the same conversation does not re-offer the video', async () => {
  const estimator = estimatorFor();
  const state = await makeState(estimator);
  const assistant = assistantFor({ estimator });
  const first = await assistant.ask('for the same what would be the price for stretcher', '10.6.2.1', { state });
  assert.equal(videosIn(first.body).length, 1, 'the first estimate makes the offer');
  const second = await assistant.ask('and round trip?', '10.6.2.1', { state: first.body.state });
  assert.equal(second.body.mode, 'followup-estimate');
  assert.equal(videosIn(second.body).length, 0, 'no second video is attached');
  assert.ok(!second.body.answer.includes(LEAD_IN), 'the lead-in is not repeated');
  assert.equal(second.body.state.bookingVideoOffered, true, 'the flag stays set');
});

test('(b) a pricing question after the offer was made does not re-offer the video', async () => {
  const assistant = assistantFor();
  const first = await assistant.ask('How much does a ride cost?', '10.6.2.2');
  assert.equal(videosIn(first.body).length, 1);
  const second = await assistant.ask('How much does a ride cost?', '10.6.2.2', { state: first.body.state });
  assert.equal(videosIn(second.body).length, 0, 'no second video is attached');
  assert.ok(!second.body.answer.includes(LEAD_IN), 'the lead-in is not repeated');
});

// ------------------------------------------------------------ (c) never on safety/greetings

test('(c) emergency and greeting answers never carry the video offer', async () => {
  const assistant = assistantFor();
  const emergency = await assistant.ask('Someone is having a heart attack, send an ambulance now', '10.6.3.1');
  assert.equal(emergency.body.mode, 'safety');
  assert.equal(emergency.body.relatedContent, undefined);
  assert.ok(!emergency.body.answer.includes(LEAD_IN));
  assert.notEqual(emergency.body.state.bookingVideoOffered, true);
  const greeting = await assistant.ask('Hello', '10.6.3.2');
  assert.equal(greeting.body.mode, 'greeting');
  assert.equal(greeting.body.relatedContent, undefined);
  assert.ok(!greeting.body.answer.includes(LEAD_IN));
});

// ------------------------------------------------------------ (d) no video in the index

test('(d) when no booking video exists, answers are left exactly as before', async () => {
  const assistant = assistantFor({ bookingVideo: () => null });
  const { body } = await assistant.ask('How much does a ride cost?', '10.6.4.1');
  assert.ok(body.sources.includes('pricing'));
  assert.equal(body.relatedContent, undefined, 'nothing is attached');
  assert.ok(!body.answer.includes(LEAD_IN), 'no lead-in is added');
  assert.ok(body.answer.trimEnd().endsWith('You can book online at https://mynexusride.com or call (888) 639-5766.'),
    'the pricing answer still closes with the booking call to action');
  assert.notEqual(body.state.bookingVideoOffered, true, 'no offer is marked');
});
