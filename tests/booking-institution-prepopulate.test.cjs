'use strict';
/*
 * Nex -> booking app handoff: the ?institution= pre-apply in
 * booking-app.js. The booking app has no DOM unit harness (its
 * .test.cjs coverage is source-pattern based, like
 * booking-guidance.test.cjs), so these tests pin the wiring of
 * applyInstitutionFromUrl: the facility name pre-populates as
 * before, and a resolved facility address arriving as
 * ?institutionAddress= pre-populates the pickup, registered exactly
 * like a facility picked in the app (PR #216 semantics).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const js = fs.readFileSync(path.join(__dirname, '..', 'booking-app.js'), 'utf8');

function functionBody(name) {
  const start = js.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists in booking-app.js`);
  const rest = js.slice(start);
  const next = rest.indexOf('\n  function ', 10);
  return next > 0 ? rest.slice(0, next) : rest;
}

test('Nex handoff: the institution parameter pre-populates the facility name', () => {
  const body = functionBody('applyInstitutionFromUrl');
  assert.match(body, /params\.get\('institution'\)/, 'the institution parameter is read');
  assert.match(body, /custom\.value = raw/, 'the facility name fills the custom institution input');
  assert.match(body, /select\.value = '__custom__'/, 'the institution question is answered with that name');
  assert.match(body, /if\(!raw\)\{\s*if\(routeApplied/, 'with no institution parameter the facility pre-apply stays inert (the route pre-fill above it still applies)');
});

test('Nex handoff: a resolved facility address pre-populates the pickup like a picked facility', () => {
  const body = functionBody('applyInstitutionFromUrl');
  assert.match(body, /params\.get\('institutionAddress'\)/, 'the address parameter is read');
  assert.match(body, /institutionPlace = \{ name: raw, address/, 'the resolved place is kept, like a facility picked in the app');
  assert.match(body, /institutionPickupAddress = address/, 'the pre-populated address is tracked for the clear take-back rule');
  assert.match(body, /pickupInput\.value = address/, 'the pickup field is filled with the facility address');
  assert.match(body, /selectedTimingPlaces\.set\(address/, 'the pickup is registered in selectedTimingPlaces like a normal facility pickup');
  assert.match(body, /pickup set to \$\{address\}/, 'the status line tells the visitor the pickup came from the chat');
});

test('Nex handoff: the trip pickup and dropoff parameters pre-populate the route fields', () => {
  const body = functionBody('applyInstitutionFromUrl');
  assert.match(body, /params\.get\('pickup'\)/, 'the pickup parameter is read');
  assert.match(body, /params\.get\('dropoff'\)/, 'the dropoff parameter is read');
  assert.match(body, /pickupInput\.value = effectivePickup/, 'the pickup field is filled from the link');
  assert.match(body, /destinationInput\.value = dropoffParam/, 'the destination field is filled from the link');
  assert.match(body, /selectedTimingPlaces\.set\(effectivePickup/, 'the pickup is registered like an autocomplete pick');
  assert.match(body, /selectedTimingPlaces\.set\(dropoffParam/, 'the dropoff is registered like an autocomplete pick');
  assert.ok(body.indexOf("params.get('pickup')") < body.indexOf('if(!raw){'),
    'the route pre-fill runs even when the link carries no institution');
});

test('Nex handoff: a resolved facility address wins over the generic pickup parameter', () => {
  const body = functionBody('applyInstitutionFromUrl');
  assert.match(body, /const effectivePickup = facilityAddress \|\| pickupParam/,
    'precedence is explicit: institutionAddress is the pickup when present');
  assert.match(body, /if\(effectivePickup && !facilityAddress\)/,
    'the generic pickup registration does not overwrite the facility pickup');
  assert.match(body, /institutionPickupAddress = address/,
    'the facility block still registers the winning address under the facility name');
});

test('Nex handoff: the in-app facility pick keeps the same registration shape', () => {
  const body = functionBody('applyInstitutionAsPickup');
  assert.match(body, /institutionPlace = place/);
  assert.match(body, /institutionPickupAddress = place\.address/);
  assert.match(body, /selectedTimingPlaces\.set\(place\.address/, 'the URL pre-apply mirrors this registration');
});
