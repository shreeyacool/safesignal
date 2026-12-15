'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createApp } = require('../server');
const { containsLicensePlate, hashSecret, verifySecret } = require('../lib/security');
const { evaluateRouteSafety, findNearestHelpPoints } = require('../lib/engine');
const { createSeedReports, HELP_POINTS } = require('../lib/seed');

function makeTempDbPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safesignal-test-'));
  return { dir, dbPath: path.join(dir, 'db.json') };
}

test('security helpers hash secrets and block public vehicle plates', () => {
  const hashed = hashSecret('2580');
  assert.equal(verifySecret('2580', hashed), true);
  assert.equal(verifySecret('9999', hashed), false);

  assert.equal(containsLicensePlate('Driver in MH 12 AB 1234 refused meter'), true);
  assert.equal(containsLicensePlate('Dark street near bus bay after 9 PM'), false);
});

test('route evaluation classifies caution, fewer reports, and not enough data', () => {
  const reports = createSeedReports();
  const caution = evaluateRouteSafety(
    { lat: 18.528, lng: 73.866 },
    { lat: 18.534, lng: 73.886 },
    reports
  );
  assert.equal(caution.label, 'Proceed with caution');

  const clear = evaluateRouteSafety(
    { lat: 18.504, lng: 73.805 },
    { lat: 18.509, lng: 73.812 },
    reports
  );
  assert.equal(clear.label, 'Fewer reports');

  const remote = evaluateRouteSafety(
    { lat: 28.6139, lng: 77.209 },
    { lat: 28.625, lng: 77.22 },
    reports
  );
  assert.equal(remote.label, 'Not enough data');

  const nearest = findNearestHelpPoints(18.5204, 73.8567, HELP_POINTS, 3);
  assert.equal(nearest.length, 3);
  assert.ok(nearest[0].distanceKm <= nearest[1].distanceKm);
});

test('end-to-end API flow: demo login, dual PINs, duress wipe, community rules, and trip escalation', async () => {
  const { dir, dbPath } = makeTempDbPath();
  const app = createApp({ dbPath });
  await new Promise((resolve) => app.server.listen(0, resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  let cookie = '';

  async function req(urlPath, opts = {}) {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      headers: {
        'Content-Type': 'application/json',
        ...(cookie ? { Cookie: cookie } : {})
      },
      ...opts
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const data = await res.json();
    return { status: res.status, data };
  }

  try {
    // 1. Health & Config
    const health = await req('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);

    // 2. Demo login
    const login = await req('/api/auth/demo-login', { method: 'POST', body: '{}' });
    assert.equal(login.status, 200);
    assert.equal(login.data.user.contacts.length, 3);

    // 3. Signup requires valid CAPTCHA
    const badSignup = await req('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Test User',
        email: 'test@example.com',
        password: 'password123',
        captchaId: 'invalid',
        captchaAnswer: 'WRONG'
      })
    });
    assert.equal(badSignup.status, 400);

    // 4. PIN verification (normal vs duress)
    const normalRes = await req('/api/pin/verify', {
      method: 'POST',
      body: JSON.stringify({ pin: '2580' })
    });
    assert.equal(normalRes.data.matched, 'normal');

    const duressRes = await req('/api/pin/verify', {
      method: 'POST',
      body: JSON.stringify({ pin: '9999' })
    });
    assert.equal(duressRes.data.matched, 'duress');
    assert.equal(duressRes.data.decoyWipe, true);

    // 4b. Nearest 24h Safe Spot & adding a community safe spot
    const nearestRes = await req('/api/help-points/nearest?lat=18.5250&lng=73.8520');
    assert.equal(nearestRes.status, 200);
    assert.equal(nearestRes.data.nearestHelp.length, 3);
    assert.match(nearestRes.data.nearestHelp[0].name, /24h Medical/i);

    const addSpot = await req('/api/help-points', {
      method: 'POST',
      body: JSON.stringify({
        name: 'NightCare 24h Chemist',
        type: '24h Medical',
        hours: 'Open 24 Hours',
        note: 'Lit storefront on dark corner',
        lat: 18.521,
        lng: 73.855
      })
    });
    assert.equal(addSpot.status, 201);

    // 5. Community report plate blocking
    const plateBlocked = await req('/api/reports', {
      method: 'POST',
      body: JSON.stringify({
        category: 'Cab / Auto Concern',
        title: 'Auto MH 12 XY 9876 overcharged',
        description: 'Near station',
        lat: 18.52,
        lng: 73.85,
        severity: 'medium'
      })
    });
    assert.equal(plateBlocked.status, 400);

    // 6. Start trip, fast-forward to Stage 1, then resolve via Contact 1 decision
    const tripStart = await req('/api/trips', {
      method: 'POST',
      body: JSON.stringify({
        origin: { name: 'FC Road', lat: 18.5226, lng: 73.8412 },
        destination: { name: 'Koregaon Park', lat: 18.5365, lng: 73.8936 },
        etaMinutes: 10,
        firstDelayMin: 5,
        allDelayMin: 10
      })
    });
    assert.equal(tripStart.status, 201);
    const { id: tripId, shareToken } = tripStart.data.trip;

    // Fast-forward 16 minutes -> should cross ETA + 5m firstDelayMin
    const ff = await req(`/api/trips/${tripId}/demo-fast-forward`, {
      method: 'POST',
      body: JSON.stringify({ minutes: 16 })
    });
    assert.equal(ff.status, 200);
    assert.equal(ff.data.trip.escalationStage, 1);

    // Contact 1 confirms user is OK via Trusted Contact Portal
    const decision = await req(`/api/track/${shareToken}/decision`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'ok' })
    });
    assert.equal(decision.status, 200);
    assert.equal(decision.data.trip.contact1Decision, 'ok');
    assert.equal(decision.data.trip.status, 'completed');
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
