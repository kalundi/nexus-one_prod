'use strict';
/*
 * Holiday promotion (Fletcher, 2026-12-08): 20% off STANDARD-rate
 * website ride requests, stacked on top of the other discounts in
 * the standard rate set, active for trip dates 2026-12-08 through
 * 2026-12-31 (America/New_York) and automatically off from
 * 2027-01-01. Institutional / government competitive-rate trips
 * are excluded, as are non-website booking sources. The gate and
 * the stacking live in nexus-fare.js (calculateBooking); the
 * booking app displays the engine's promoPct as its own breakdown
 * line and applies it after its member/schedule savings.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const Fare = require('../nexus-fare.js');

const RATE = { base: 100, includedMiles: 0, perMile: 0, waitPer15: 0 };
const settings = {
  pricing: { ambulatory: RATE },
  fareRules: { waitingPolicyVersion: 2, freeWaitMinutes: 15 },
  pricingGov: { ambulatory: RATE },
  fareRulesGov: { waitingPolicyVersion: 2, freeWaitMinutes: 15 }
};

function book(bookingOverrides = {}, inputOverrides = {}) {
  return Fare.calculateBooking(
    { service: 'ambulatory', date: '2026-12-15', time: '10:00', tripType: 'ONE_WAY', ...bookingOverrides },
    { miles: 10, durationMinutes: 20, trafficDurationMinutes: 20, stopWaitMinutes: 0, discountPct: 0, deadheadSegments: [0, 0], ...inputOverrides },
    settings
  );
}

test('holiday promo: the date gate is active Dec 8-31, 2026 and off outside it', () => {
  assert.equal(Fare.holidayPromoPct('2026-12-07'), 0, 'off before the promotion starts');
  assert.equal(Fare.holidayPromoPct('2026-12-08'), 20, 'on from the first day');
  assert.equal(Fare.holidayPromoPct('2026-12-31'), 20, 'still on for New Year\u2019s Eve trips');
  assert.equal(Fare.holidayPromoPct('2027-01-01'), 0, 'automatically off from Jan 1, 2027');
  assert.equal(Fare.HOLIDAY_PROMO_END, '2026-12-31', 'the end date is a single named constant');
});

test('holiday promo: 20% off a standard fare, as its own reconciling fields', () => {
  const result = book();
  assert.equal(result.rateSet, 'standard');
  assert.ok(result.total > 0, 'the fixture prices a fare');
  assert.equal(result.promoPct, 20);
  assert.equal(result.promoLabel, 'Holiday discount');
  assert.ok(Math.abs(result.promoAmount - result.total * 0.20) < 0.011, 'the promo is 20% of the fare');
  assert.ok(Math.abs(result.discountedTotal - (result.total - result.promoAmount)) < 0.001,
    'the final total is the fare minus the promo amount');
});

test('holiday promo: stacks on top of the standard rate set\u2019s other discounts', () => {
  const result = book({}, { discountPct: 10 });
  assert.equal(result.discountPct, 10, 'the member/schedule discount still applies first');
  const afterMember = result.total * 0.90;
  assert.ok(Math.abs(result.promoAmount - afterMember * 0.20) < 0.011,
    'the 20% is figured on the already-discounted fare, not the full fare');
  assert.ok(Math.abs(result.discountedTotal - afterMember * 0.80) < 0.011,
    'the final total is the discounted fare times 0.80');
});

test('holiday promo: institutional/gov-rate fares are unchanged by the promo', () => {
  const gov = book({ institutionName: 'Suburban Hospital' });
  assert.equal(gov.rateSet, 'gov', 'the fixture prices on the competitive rate set');
  assert.equal(gov.promoPct, 0, 'no promo on the institutional rate');
  assert.equal(gov.promoAmount, 0);
  const govAfterPromo = book({ institutionName: 'Suburban Hospital', date: '2027-01-05' });
  assert.equal(gov.discountedTotal, govAfterPromo.discountedTotal,
    'the gov fare inside the promo window equals the same fare outside it');
});

test('holiday promo: broker trips never get the website promo', () => {
  const broker = book({ bookingSource: 'BROKER', brokerCompanyName: 'MTM' });
  assert.equal(broker.promoPct, 0);
  assert.equal(broker.promoAmount, 0);
  assert.equal(broker.discountedTotal, broker.total, 'the broker fare is the engine total, undiscounted');
});

test('holiday promo: a Jan 1, 2027 standard trip gets no promo', () => {
  const result = book({ date: '2027-01-01' });
  assert.equal(result.promoPct, 0);
  assert.equal(result.promoAmount, 0);
  assert.equal(result.discountedTotal, result.total);
});

test('holiday promo: the booking app shows it as its own breakdown line, applied last', () => {
  const client = fs.readFileSync(path.join(__dirname, '..', 'booking-app.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'booking-app.html'), 'utf8');
  assert.match(client, /breakdown\.promoPct/, 'the app takes eligibility from the fare engine result');
  assert.match(client, /applySavings\(discountView\.total, promoPct\)/, 'the app applies the promo after member/schedule savings');
  assert.match(client, /estimateState = \{[^}]*promoSavings: promoView\.memberSavings/s, 'the promo amount is kept on the estimate state');
  assert.match(html, /id="estHolidayPromoRow"[^>]*><b>Holiday discount \(20%\)<\/b>/, 'the estimate breakdown has a labelled holiday discount line');
  assert.match(html, /id="fareHolidayPromoRow"[^>]*><b>Holiday discount \(20%\)<\/b>/, 'the fare summary has the same line');
});
