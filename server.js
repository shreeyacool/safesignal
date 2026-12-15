'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

const { Store } = require('./lib/store');
const { CaptchaService } = require('./lib/captcha');
const {
  hashSecret,
  verifySecret,
  signToken,
  verifyToken,
  parseCookies,
  containsLicensePlate,
  sanitizeText
} = require('./lib/security');
const {
  DEMO_CENTER,
  VOICE_PHRASES,
  PRESET_ROUTES
} = require('./lib/seed');
const {
  findNearestHelpPoints,
  evaluateRouteSafety,
  createAlert,
  detectMovementSignals,
  processEscalationTick,
  haversineKm
} = require('./lib/engine');

function loadEnvFile(envPath) {
  const vars = {};
  if (!fs.existsSync(envPath)) return vars;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    vars[k] = v;
  }
  return vars;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8'
};

function createApp(options = {}) {
  const rootDir = options.rootDir || __dirname;
  const envFromFile = loadEnvFile(path.join(rootDir, '.env'));
  const dbPath = options.dbPath || path.join(rootDir, 'data', 'db.json');
  const publicDir = options.publicDir || path.join(rootDir, 'public');
  const store = new Store(dbPath);
  const captchaService = new CaptchaService();

  const googleMapsApiKey =
    options.googleMapsApiKey ??
    process.env.GOOGLE_MAPS_API_KEY ??
    envFromFile.GOOGLE_MAPS_API_KEY ??
    '';

  function emitEvent() {
    // Client refreshes live state via lightweight polling while a trip is active
  }

  function sendJson(res, status, data, extraHeaders = {}) {
    const body = JSON.stringify(data);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders
    });
    res.end(body);
  }

  function readBody(req, maxBytes = 2 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          reject(new Error('PAYLOAD_TOO_LARGE'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (chunks.length === 0) return resolve({});
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          resolve(parsed);
        } catch {
          reject(new Error('INVALID_JSON'));
        }
      });
      req.on('error', reject);
    });
  }

  function getAuthUser(req) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies.ss_session;
    if (!token) return null;
    const payload = verifyToken(token, store.getSessionSecret());
    if (!payload || !payload.uid) return null;
    return store.state.users.find((u) => u.id === payload.uid) || null;
  }

  function buildSessionCookie(userId) {
    const token = signToken(
      { uid: userId, exp: Date.now() + 7 * 24 * 3600 * 1000 },
      store.getSessionSecret()
    );
    return `ss_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${7 * 24 * 3600}`;
  }

  function obfuscateLocation(loc, privacy) {
    if (!loc) return null;
    if (!privacy || privacy.locationPrecision === 'exact') {
      return {
        lat: loc.lat,
        lng: loc.lng,
        precision: 'exact',
        circleRadiusM: 35,
        updatedAt: loc.updatedAt
      };
    }
    const radiusM = Number(privacy.circleRadiusM || 150);
    // Shift slightly within 40% of circle radius so exact street address isn't exposed while user remains inside circle
    const offsetLat = ((Math.sin(loc.updatedAt || 1) * 0.35) * radiusM) / 111320;
    const offsetLng = ((Math.cos(loc.updatedAt || 1) * 0.35) * radiusM) / (111320 * Math.cos((loc.lat * Math.PI) / 180));
    return {
      lat: Number((loc.lat + offsetLat).toFixed(5)),
      lng: Number((loc.lng + offsetLng).toFixed(5)),
      precision: 'circle',
      circleRadiusM: radiusM,
      updatedAt: loc.updatedAt
    };
  }

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = reqUrl.pathname;
    const method = req.method || 'GET';

    try {
      // --- API Routes ---
      if (pathname === '/api/health' && method === 'GET') {
        return sendJson(res, 200, { ok: true, time: Date.now() });
      }

      if (pathname === '/api/config' && method === 'GET') {
        return sendJson(res, 200, {
          googleMapsApiKey,
          demoCenter: DEMO_CENTER,
          voicePhrases: VOICE_PHRASES,
          presetRoutes: PRESET_ROUTES,
          helpPoints: store.state.helpPoints
        });
      }

      if (pathname === '/api/captcha' && method === 'GET') {
        const challenge = captchaService.createChallenge();
        return sendJson(res, 200, challenge);
      }

      if (pathname === '/api/auth/signup' && method === 'POST') {
        const body = await readBody(req);
        const name = sanitizeText(body.name, 80);
        const email = sanitizeText(body.email, 120).toLowerCase();
        const password = String(body.password || '');
        const normalPin = String(body.normalPin || '').trim();
        const duressPin = String(body.duressPin || '').trim();

        if (!captchaService.verify(body.captchaId, body.captchaAnswer)) {
          return sendJson(res, 400, { error: 'Invalid or expired CAPTCHA verification. Please try again.' });
        }
        if (!name || !email || !email.includes('@') || password.length < 6) {
          return sendJson(res, 400, { error: 'Provide a valid name, email, and password (at least 6 characters).' });
        }
        if ((normalPin || duressPin) && (!/^\d{4,6}$/.test(normalPin) || !/^\d{4,6}$/.test(duressPin) || normalPin === duressPin)) {
          return sendJson(res, 400, { error: 'Normal PIN and Duress PIN must be distinct 4–6 digit numbers.' });
        }
        if (store.state.users.some((u) => u.email === email)) {
          return sendJson(res, 409, { error: 'An account with this email already exists.' });
        }

        const contacts = Array.isArray(body.contacts)
          ? body.contacts
              .slice(0, 3)
              .map((c, idx) => ({
                id: `c-${crypto.randomUUID().slice(0, 6)}`,
                name: sanitizeText(c.name, 60),
                relation: sanitizeText(c.relation || 'Trusted Contact', 40),
                email: sanitizeText(c.email, 120),
                phone: sanitizeText(c.phone, 24),
                isPrimary: idx === 0,
                verifiedAt: null
              }))
              .filter((c) => c.name && (c.email || c.phone))
          : [];

        const newUser = {
          id: `u-${crypto.randomUUID().slice(0, 8)}`,
          name,
          email,
          passwordHash: hashSecret(password),
          normalPinHash: normalPin ? hashSecret(normalPin) : hashSecret('2580'),
          duressPinHash: duressPin ? hashSecret(duressPin) : hashSecret('9999'),
          contacts,
          safeZones: [
            { id: 'sz-default', name: 'Home Zone', lat: DEMO_CENTER.lat, lng: DEMO_CENTER.lng, radiusM: 250 }
          ],
          voiceConfig: {
            language: 'en',
            phraseId: 'en_stove',
            customPhrase: ''
          },
          alertPreset: {
            preset: 'standard',
            firstContactMin: 10,
            allContactsMin: 20
          },
          privacy: {
            locationPrecision: 'circle',
            circleRadiusM: 150,
            autoDeleteDays: 7,
            anonymousCommunity: true
          },
          createdAt: Date.now()
        };
        store.state.users.push(newUser);
        store.save();

        return sendJson(
          res,
          201,
          { user: store.sanitizeUser(newUser) },
          { 'Set-Cookie': buildSessionCookie(newUser.id) }
        );
      }

      if (pathname === '/api/auth/login' && method === 'POST') {
        const body = await readBody(req);
        if (!captchaService.verify(body.captchaId, body.captchaAnswer)) {
          return sendJson(res, 400, { error: 'Invalid or expired CAPTCHA verification. Please refresh and try again.' });
        }
        const email = sanitizeText(body.email, 120).toLowerCase();
        const password = String(body.password || '');
        const user = store.state.users.find((u) => u.email === email);
        if (!user || !verifySecret(password, user.passwordHash)) {
          return sendJson(res, 401, { error: 'Incorrect email or password.' });
        }
        return sendJson(
          res,
          200,
          { user: store.sanitizeUser(user) },
          { 'Set-Cookie': buildSessionCookie(user.id) }
        );
      }

      if (pathname === '/api/auth/demo-login' && method === 'POST') {
        const demoUser = store.state.users.find((u) => u.id === 'user-demo') || store.state.users[0];
        if (!demoUser) return sendJson(res, 404, { error: 'Demo user unavailable.' });
        return sendJson(
          res,
          200,
          { user: store.sanitizeUser(demoUser) },
          { 'Set-Cookie': buildSessionCookie(demoUser.id) }
        );
      }

      if (pathname === '/api/auth/logout' && method === 'POST') {
        return sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': 'ss_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' }
        );
      }

      if (pathname === '/api/me' && method === 'GET') {
        const user = getAuthUser(req);
        if (!user) return sendJson(res, 200, { user: null, activeTrip: null, latestTrip: null, alerts: [] });
        const activeTrip = store.state.trips.find((t) => t.userId === user.id && t.status === 'active') || null;
        const latestTrip = store.state.trips.find((t) => t.userId === user.id) || null;
        const alerts = store.state.alerts.filter((a) => a.userId === user.id).slice(0, 30);
        return sendJson(res, 200, {
          user: store.sanitizeUser(user),
          activeTrip,
          latestTrip,
          alerts
        });
      }

      if (pathname === '/api/help-points/nearest' && method === 'GET') {
        const lat = Number(reqUrl.searchParams.get('lat') || DEMO_CENTER.lat);
        const lng = Number(reqUrl.searchParams.get('lng') || DEMO_CENTER.lng);
        const nearestHelp = findNearestHelpPoints(lat, lng, store.state.helpPoints, 3);
        return sendJson(res, 200, { nearestHelp });
      }

      if (pathname === '/api/help-points' && method === 'POST') {
        const user = getAuthUser(req);
        if (!user) return sendJson(res, 401, { error: 'Sign in to suggest a 24h safe spot.' });
        const body = await readBody(req);
        const name = sanitizeText(body.name, 90);
        const type = sanitizeText(body.type || '24h Safe Spot', 30);
        const note = sanitizeText(body.note, 220);
        const hours = sanitizeText(body.hours || 'Open 24 Hours', 40);
        const lat = Number(body.lat);
        const lng = Number(body.lng);
        if (!name || Number.isNaN(lat) || Number.isNaN(lng)) {
          return sendJson(res, 400, { error: 'Safe spot name and map location are required.' });
        }
        const safeSpot = {
          id: `hp-${crypto.randomUUID().slice(0, 6)}`,
          name,
          type,
          lat,
          lng,
          hours,
          note: note || 'Community-added lit safe spot.'
        };
        store.state.helpPoints.push(safeSpot);
        store.save();
        return sendJson(res, 201, { safeSpot, helpPoints: store.state.helpPoints });
      }

      // --- Authenticated Profile & Security Routes ---
      if (pathname === '/api/profile/pins' && method === 'PUT') {
        const user = getAuthUser(req);
        if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
        const body = await readBody(req);
        const normalPin = String(body.normalPin || '').trim();
        const duressPin = String(body.duressPin || '').trim();
        if (!/^\d{4,6}$/.test(normalPin) || !/^\d{4,6}$/.test(duressPin)) {
          return sendJson(res, 400, { error: 'Both PINs must be 4 to 6 digits.' });
        }
        if (normalPin === duressPin) {
          return sendJson(res, 400, { error: 'Normal PIN and Duress PIN must be different.' });
        }
        user.normalPinHash = hashSecret(normalPin);
        user.duressPinHash = hashSecret(duressPin);
        store.save();
        return sendJson(res, 200, { user: store.sanitizeUser(user), message: 'Security PINs updated.' });
      }

      if (pathname === '/api/profile/contacts' && method === 'PUT') {
        const user = getAuthUser(req);
        if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
        const body = await readBody(req);
        if (!Array.isArray(body.contacts) || body.contacts.length === 0 || body.contacts.length > 3) {
          return sendJson(res, 400, { error: 'Configure between 1 and 3 emergency contacts.' });
        }
        const cleaned = body.contacts.map((c, idx) => ({
          id: c.id || `c-${crypto.randomUUID().slice(0, 6)}`,
          name: sanitizeText(c.name, 60),
          relation: sanitizeText(c.relation || 'Trusted Contact', 40),
          email: sanitizeText(c.email, 120),
          phone: sanitizeText(c.phone, 24),
          isPrimary: Boolean(c.isPrimary) || idx === 0,
          verifiedAt: c.verifiedAt || null
        }));
        if (cleaned.some((c) => !c.name || (!c.email && !c.phone))) {
          return sendJson(res, 400, { error: 'Each contact requires a name and an email or phone number.' });
        }
        // Guarantee exactly one primary contact
        let primarySeen = false;
        for (const c of cleaned) {
          if (c.isPrimary && !primarySeen) primarySeen = true;
          else c.isPrimary = false;
        }
        if (!primarySeen) cleaned[0].isPrimary = true;

        user.contacts = cleaned;
        store.save();
        return sendJson(res, 200, { user: store.sanitizeUser(user), message: 'Emergency contacts saved.' });
      }

      if (pathname.startsWith('/api/profile/contacts/') && pathname.endsWith('/test') && method === 'POST') {
        const user = getAuthUser(req);
        if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
        const contactId = pathname.split('/')[4];
        const contact = (user.contacts || []).find((c) => c.id === contactId);
        if (!contact) return sendJson(res, 404, { error: 'Contact not found.' });
        contact.verifiedAt = Date.now();
        const alert = createAlert(store, {
          user,
          trip: null,
          type: 'test',
          recipients: [contact],
          message: `Test Check from ${user.name}: You are listed as a SafeSignal emergency contact${contact.isPrimary ? ' (Primary Call Contact)' : ''}. No action needed.`
        });
        store.save();
        emitEvent(user.id, 'alert', alert);
        return sendJson(res, 200, { ok: true, contact, alert });
      }

      if (pathname === '/api/profile/settings' && method === 'PUT') {
        const user = getAuthUser(req);
        if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
        const body = await readBody(req);
        if (body.voiceConfig) {
          const lang = ['en', 'hi', 'mr'].includes(body.voiceConfig.language) ? body.voiceConfig.language : 'en';
          user.voiceConfig = {
            language: lang,
            phraseId: sanitizeText(body.voiceConfig.phraseId, 40),
            customPhrase: sanitizeText(body.voiceConfig.customPhrase, 90)
          };
        }
        if (body.alertPreset) {
          const first = Math.max(2, Math.min(60, Number(body.alertPreset.firstContactMin || 10)));
          const all = Math.max(first + 2, Math.min(120, Number(body.alertPreset.allContactsMin || 20)));
          user.alertPreset = {
            preset: sanitizeText(body.alertPreset.preset || 'custom', 20),
            firstContactMin: first,
            allContactsMin: all
          };
        }
        if (body.privacy) {
          user.privacy = {
            locationPrecision: body.privacy.locationPrecision === 'exact' ? 'exact' : 'circle',
            circleRadiusM: Math.max(50, Math.min(500, Number(body.privacy.circleRadiusM || 150))),
            autoDeleteDays: Math.max(1, Math.min(30, Number(body.privacy.autoDeleteDays || 7))),
            anonymousCommunity: body.privacy.anonymousCommunity !== false
          };
        }
        if (Array.isArray(body.safeZones)) {
          user.safeZones = body.safeZones.slice(0, 6).map((sz) => ({
            id: sz.id || `sz-${crypto.randomUUID().slice(0, 6)}`,
            name: sanitizeText(sz.name, 50),
            lat: Number(sz.lat),
            lng: Number(sz.lng),
            radiusM: Math.max(100, Math.min(1000, Number(sz.radiusM || 200)))
          }));
        }
        store.save();
        return sendJson(res, 200, { user: store.sanitizeUser(user) });
      }

      if (pathname === '/api/profile/data' && method === 'DELETE') {
        const user = getAuthUser(req);
        if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
        const deleteAccount = reqUrl.searchParams.get('account') === 'true';
        store.state.trips = store.state.trips.filter((t) => t.userId !== user.id);
        store.state.alerts = store.state.alerts.filter((a) => a.userId !== user.id);
        if (deleteAccount && user.id !== 'user-demo') {
          store.state.users = store.state.users.filter((u) => u.id !== user.id);
          store.save();
          return sendJson(
            res,
            200,
            { wiped: true, accountDeleted: true },
            { 'Set-Cookie': 'ss_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' }
          );
        }
        store.save();
        return sendJson(res, 200, { wiped: true, accountDeleted: false });
      }

      // --- PIN Verification (Calculator Disguise & Check-ins) ---
      if (pathname === '/api/pin/verify' && method === 'POST') {
        const user = getAuthUser(req);
        if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
        const body = await readBody(req);
        const pin = String(body.pin || '').trim();

        if (verifySecret(pin, user.normalPinHash)) {
          return sendJson(res, 200, { matched: 'normal' });
        }

        if (verifySecret(pin, user.duressPinHash)) {
          const activeTrip = store.state.trips.find((t) => t.userId === user.id && t.status === 'active');
          if (activeTrip) {
            activeTrip.status = 'duress_sos';
            activeTrip.escalationStage = 2;
          }
          const alert = createAlert(store, {
            user,
            trip: activeTrip || null,
            type: 'duress',
            recipients: user.contacts || [],
            message: `SILENT DURESS SOS from ${user.name}! Duress PIN was entered in Calculator Disguise. Do not mention SafeSignal if calling — verify their safety immediately.`,
            metadata: activeTrip
              ? {
                  shareToken: activeTrip.shareToken,
                  lastLocation: activeTrip.lastLocation,
                  batteryPct: activeTrip.batteryPct
                }
              : {}
          });
          store.save();
          emitEvent(user.id, 'alert', alert);
          return sendJson(res, 200, {
            matched: 'duress',
            decoyWipe: true,
            alertId: alert.id
          });
        }

        return sendJson(res, 200, { matched: 'none' });
      }

      // --- Route Safety & Community Reports ---
      if (pathname === '/api/routes/evaluate' && method === 'GET') {
        const originLat = Number(reqUrl.searchParams.get('originLat'));
        const originLng = Number(reqUrl.searchParams.get('originLng'));
        const destLat = Number(reqUrl.searchParams.get('destLat'));
        const destLng = Number(reqUrl.searchParams.get('destLng'));
        if ([originLat, originLng, destLat, destLng].some(Number.isNaN)) {
          return sendJson(res, 400, { error: 'Valid origin and destination coordinates required.' });
        }
        const evaluation = evaluateRouteSafety(
          { lat: originLat, lng: originLng },
          { lat: destLat, lng: destLng },
          store.state.reports
        );
        const nearestHelp = findNearestHelpPoints(originLat, originLng, store.state.helpPoints, 3);
        return sendJson(res, 200, { evaluation, nearestHelp });
      }

      if (pathname === '/api/reports' && method === 'GET') {
        const now = Date.now();
        const category = reqUrl.searchParams.get('category');
        let list = store.state.reports.filter((r) => !r.expiresAt || r.expiresAt > now);
        if (category && category !== 'all') {
          list = list.filter((r) => r.category === category);
        }
        return sendJson(res, 200, {
          reports: list.sort((a, b) => b.createdAt - a.createdAt),
          helpPoints: store.state.helpPoints
        });
      }

      if (pathname === '/api/reports' && method === 'POST') {
        const user = getAuthUser(req);
        if (!user) return sendJson(res, 401, { error: 'Sign in to submit an anonymous community report.' });
        const body = await readBody(req);
        const category = sanitizeText(body.category, 40);
        const title = sanitizeText(body.title, 100);
        const description = sanitizeText(body.description, 320);
        const lat = Number(body.lat);
        const lng = Number(body.lng);
        const severity = ['low', 'medium', 'high'].includes(body.severity) ? body.severity : 'medium';

        if (!category || !title || Number.isNaN(lat) || Number.isNaN(lng)) {
          return sendJson(res, 400, { error: 'Category, title, and map location are required.' });
        }

        if (containsLicensePlate(`${title} ${description}`)) {
          return sendJson(res, 400, {
            error: 'No public license plates allowed. Remove vehicle registration numbers to protect privacy and prevent vigilantism.'
          });
        }

        // Burst rate limiting: max 3 reports per 10 minutes
        const now = Date.now();
        const windowMs = 10 * 60 * 1000;
        const recent = (store.state.reportRateLimits[user.id] || []).filter((t) => now - t < windowMs);
        if (recent.length >= 3) {
          return sendJson(res, 429, {
            error: 'Report burst limit reached (max 3 reports per 10 minutes). Please wait before posting again.'
          });
        }
        recent.push(now);
        store.state.reportRateLimits[user.id] = recent;

        const report = {
          id: `rep-${crypto.randomUUID().slice(0, 8)}`,
          category,
          title,
          description,
          lat,
          lng,
          severity,
          status: 'unverified',
          verifiedBy: null,
          sameHereCount: 1,
          clearVotes: 0,
          createdAt: now,
          expiresAt: now + 36 * 3600 * 1000
        };
        store.state.reports.unshift(report);
        store.save();
        return sendJson(res, 201, { report });
      }

      if (pathname.startsWith('/api/reports/') && pathname.endsWith('/vote') && method === 'POST') {
        const user = getAuthUser(req);
        if (!user) return sendJson(res, 401, { error: 'Sign in to corroborate or clear reports.' });
        const id = pathname.split('/')[3];
        const report = store.state.reports.find((r) => r.id === id);
        if (!report) return sendJson(res, 404, { error: 'Report not found.' });
        const body = await readBody(req);
        if (body.action === 'same_here') {
          report.sameHereCount = (report.sameHereCount || 0) + 1;
        } else if (body.action === 'looks_clear') {
          report.clearVotes = (report.clearVotes || 0) + 1;
          if (report.clearVotes >= 3) {
            report.status = 'cleared';
          }
        } else {
          return sendJson(res, 400, { error: 'Action must be same_here or looks_clear.' });
        }
        store.save();
        return sendJson(res, 200, { report });
      }

      if (pathname.startsWith('/api/reports/') && pathname.endsWith('/verify') && method === 'POST') {
        const user = getAuthUser(req);
        if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
        const id = pathname.split('/')[3];
        const report = store.state.reports.find((r) => r.id === id);
        if (!report) return sendJson(res, 404, { error: 'Report not found.' });
        const body = await readBody(req);
        const status = ['verified', 'unverified', 'cleared'].includes(body.status) ? body.status : 'verified';
        report.status = status;
        report.verifiedBy = status === 'verified' ? 'Moderator / Civic Desk' : null;
        store.save();
        return sendJson(res, 200, { report });
      }

      // --- Trips & Check-In Escalation ---
      if (pathname === '/api/trips' && method === 'POST') {
        const user = getAuthUser(req);
        if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
        const body = await readBody(req);
        if (!body.origin || !body.destination) {
          return sendJson(res, 400, { error: 'Origin and destination are required.' });
        }

        // Complete any lingering active trip cleanly before starting a new one
        for (const t of store.state.trips) {
          if (t.userId === user.id && t.status === 'active') {
            t.status = 'completed';
            t.completedAt = Date.now();
          }
        }

        const now = Date.now();
        const etaMinutes = Math.max(1, Math.min(480, Number(body.etaMinutes || 20)));
        const etaAt = body.etaAt && Number(body.etaAt) > now ? Number(body.etaAt) : now + etaMinutes * 60000;
        const firstDelayMin = Math.max(2, Math.min(60, Number(body.firstDelayMin || user.alertPreset?.firstContactMin || 10)));
        const allDelayMin = Math.max(
          firstDelayMin + 1,
          Math.min(120, Number(body.allDelayMin || user.alertPreset?.allContactsMin || 20))
        );

        const origin = {
          name: sanitizeText(body.origin.name, 100),
          lat: Number(body.origin.lat),
          lng: Number(body.origin.lng)
        };
        const destination = {
          name: sanitizeText(body.destination.name, 100),
          lat: Number(body.destination.lat),
          lng: Number(body.destination.lng)
        };

        const routeSummary = evaluateRouteSafety(origin, destination, store.state.reports);
        const nearestHelp = findNearestHelpPoints(origin.lat, origin.lng, store.state.helpPoints, 3);
        const photoDataUrl =
          typeof body.photoDataUrl === 'string' && body.photoDataUrl.startsWith('data:image/') && body.photoDataUrl.length < 400000
            ? body.photoDataUrl
            : null;

        const trip = {
          id: `trip-${crypto.randomUUID().slice(0, 8)}`,
          userId: user.id,
          shareToken: crypto.randomBytes(12).toString('hex'),
          status: 'active',
          origin,
          destination,
          etaAt,
          firstDelayMin,
          allDelayMin,
          firstAlertAt: etaAt + firstDelayMin * 60000,
          allAlertAt: etaAt + allDelayMin * 60000,
          vehiclePlate: sanitizeText(body.vehiclePlate, 24),
          hasPhoto: Boolean(photoDataUrl),
          photoDataUrl,
          routeSummary,
          lastLocation: {
            lat: origin.lat,
            lng: origin.lng,
            accuracy: 25,
            updatedAt: now
          },
          stationaryAnchor: { lat: origin.lat, lng: origin.lng },
          stationarySince: now,
          batteryPct: body.batteryPct !== undefined ? Number(body.batteryPct) : 82,
          battery15Sent: false,
          remindersSent: [],
          movementWarnings: [],
          escalationStage: 0,
          contact1Decision: null,
          createdAt: now,
          completedAt: null
        };

        store.state.trips.unshift(trip);
        store.save();
        return sendJson(res, 201, { trip, nearestHelp });
      }

      if (pathname.startsWith('/api/trips/') && pathname.endsWith('/location') && method === 'POST') {
        const user = getAuthUser(req);
        if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
        const tripId = pathname.split('/')[3];
        const trip = store.state.trips.find((t) => t.id === tripId && t.userId === user.id);
        if (!trip || trip.status !== 'active') return sendJson(res, 404, { error: 'Active trip not found.' });

        const body = await readBody(req);
        const lat = Number(body.lat);
        const lng = Number(body.lng);
        if (Number.isNaN(lat) || Number.isNaN(lng)) return sendJson(res, 400, { error: 'Valid coordinates required.' });

        const now = Date.now();
        const movedM = haversineKm(lat, lng, trip.stationaryAnchor.lat, trip.stationaryAnchor.lng) * 1000;
        if (movedM > 40) {
          trip.stationaryAnchor = { lat, lng };
          trip.stationarySince = now;
        }

        trip.lastLocation = {
          lat,
          lng,
          accuracy: Number(body.accuracy || 25),
          updatedAt: now
        };

        let batteryAlert = null;
        if (body.batteryPct !== undefined && body.batteryPct !== null) {
          trip.batteryPct = Math.max(0, Math.min(100, Number(body.batteryPct)));
          if (trip.batteryPct <= 15 && !trip.battery15Sent) {
            trip.battery15Sent = true;
            batteryAlert = createAlert(store, {
              user,
              trip,
              type: 'battery15',
              recipients: user.contacts || [],
              message: `Low Battery Breadcrumb (${trip.batteryPct}%): ${user.name}'s device battery is critical during trip ${trip.origin.name} → ${trip.destination.name}. Server timer remains active.`,
              metadata: {
                shareToken: trip.shareToken,
                lastLocation: trip.lastLocation,
                batteryPct: trip.batteryPct
              }
            });
            emitEvent(user.id, 'alert', batteryAlert);
          }
        }

        const signals = detectMovementSignals(trip, trip.lastLocation, user.safeZones);
        trip.movementWarnings = signals;
        const nearestHelp = findNearestHelpPoints(lat, lng, store.state.helpPoints, 3);
        store.save();

        return sendJson(res, 200, {
          trip,
          nearestHelp,
          signals,
          twoSignalsPrompt: signals.length >= 2,
          batteryAlert
        });
      }

      if (pathname.startsWith('/api/trips/') && pathname.endsWith('/checkin') && method === 'POST') {
        const user = getAuthUser(req);
        if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
        const tripId = pathname.split('/')[3];
        const trip = store.state.trips.find((t) => t.id === tripId && t.userId === user.id);
        if (!trip) return sendJson(res, 404, { error: 'Trip not found.' });

        const body = await readBody(req);
        if (body.pin && !verifySecret(String(body.pin), user.normalPinHash)) {
          // If someone enters duress PIN on check-in, silently escalate!
          if (verifySecret(String(body.pin), user.duressPinHash)) {
            trip.status = 'duress_sos';
            trip.escalationStage = 2;
            const alert = createAlert(store, {
              user,
              trip,
              type: 'duress',
              recipients: user.contacts || [],
              message: `SILENT DURESS SOS from ${user.name} during check-in! Contact them discreetly immediately.`
            });
            store.save();
            emitEvent(user.id, 'alert', alert);
            return sendJson(res, 200, { trip, decoyWipe: true });
          }
          return sendJson(res, 403, { error: 'Incorrect Normal PIN.' });
        }

        const wasEscalated = trip.escalationStage > 0 || Date.now() > trip.etaAt;
        trip.status = 'completed';
        trip.completedAt = Date.now();
        let allClearAlert = null;
        if (wasEscalated && (user.contacts || []).length > 0) {
          allClearAlert = createAlert(store, {
            user,
            trip,
            type: 'all_clear',
            recipients: user.contacts,
            message: `ALL-CLEAR from ${user.name}: Checked in safely at destination (${trip.destination.name}). Previous alert is resolved.`
          });
          emitEvent(user.id, 'alert', allClearAlert);
        }
        store.save();
        return sendJson(res, 200, { trip, allClearAlert });
      }

      if (pathname.startsWith('/api/trips/') && pathname.endsWith('/extend') && method === 'POST') {
        const user = getAuthUser(req);
        if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
        const tripId = pathname.split('/')[3];
        const trip = store.state.trips.find((t) => t.id === tripId && t.userId === user.id && t.status === 'active');
        if (!trip) return sendJson(res, 404, { error: 'Active trip not found.' });

        const body = await readBody(req);
        if (!verifySecret(String(body.pin || ''), user.normalPinHash)) {
          return sendJson(res, 403, { error: 'Valid Normal PIN is required to add travel time.' });
        }
        const addMin = Math.max(5, Math.min(60, Number(body.addMinutes || 10)));
        const deltaMs = addMin * 60000;
        trip.etaAt = Math.max(Date.now(), trip.etaAt) + deltaMs;
        trip.firstAlertAt = trip.etaAt + trip.firstDelayMin * 60000;
        trip.allAlertAt = trip.etaAt + trip.allDelayMin * 60000;
        trip.remindersSent = [];
        store.save();
        return sendJson(res, 200, { trip });
      }

      if (pathname.startsWith('/api/trips/') && pathname.endsWith('/sos') && method === 'POST') {
        const user = getAuthUser(req);
        if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
        const tripId = pathname.split('/')[3];
        const trip = store.state.trips.find((t) => t.id === tripId && t.userId === user.id) || null;
        const body = await readBody(req);
        const source = body.source === 'voice' ? 'voice_sos' : 'sos';

        if (trip) {
          trip.status = 'manual_sos';
          trip.escalationStage = 2;
        }
        const alert = createAlert(store, {
          user,
          trip,
          type: source,
          recipients: user.contacts || [],
          message:
            source === 'voice_sos'
              ? `VOICE SOS TRIGGERED by ${user.name} (phrase: "${sanitizeText(body.phraseUsed || 'voice trigger', 60)}"). Immediate assistance requested!`
              : `EMERGENCY SOS TRIGGERED by ${user.name}! Immediate check-in with emergency contacts requested.`,
          metadata: trip
            ? {
                shareToken: trip.shareToken,
                lastLocation: trip.lastLocation,
                batteryPct: trip.batteryPct
              }
            : {}
        });
        store.save();
        emitEvent(user.id, 'alert', alert);
        return sendJson(res, 200, { trip, alert });
      }

      if (pathname.startsWith('/api/trips/') && pathname.endsWith('/demo-fast-forward') && method === 'POST') {
        const user = getAuthUser(req);
        if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
        const tripId = pathname.split('/')[3];
        const trip = store.state.trips.find((t) => t.id === tripId && t.userId === user.id && t.status === 'active');
        if (!trip) return sendJson(res, 404, { error: 'Active trip not found.' });
        const body = await readBody(req);
        const shiftMin = Math.max(1, Math.min(120, Number(body.minutes || 10)));
        const shiftMs = shiftMin * 60000;
        trip.etaAt -= shiftMs;
        trip.firstAlertAt -= shiftMs;
        trip.allAlertAt -= shiftMs;
        store.save();
        processEscalationTick(store, emitEvent);
        return sendJson(res, 200, { trip });
      }

      if (pathname.startsWith('/api/trips/') && pathname.endsWith('/wipe') && method === 'POST') {
        const user = getAuthUser(req);
        if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
        const tripId = pathname.split('/')[3];
        store.state.trips = store.state.trips.filter((t) => !(t.id === tripId && t.userId === user.id));
        store.state.alerts = store.state.alerts.filter((a) => !(a.tripId === tripId && a.userId === user.id));
        store.save();
        return sendJson(res, 200, { wiped: true });
      }

      // --- Trusted Contact Live Portal ---
      if (pathname.startsWith('/api/track/') && !pathname.endsWith('/decision') && method === 'GET') {
        const token = pathname.split('/')[3];
        const trip = store.state.trips.find((t) => t.shareToken === token);
        if (!trip) return sendJson(res, 404, { error: 'Shared trip link is expired or was deleted by the user.' });
        const user = store.state.users.find((u) => u.id === trip.userId);
        if (!user) return sendJson(res, 404, { error: 'Trip owner not found.' });

        const alerts = store.state.alerts.filter((a) => a.tripId === trip.id).slice(0, 15);
        return sendJson(res, 200, {
          travelerName: user.name,
          trip: {
            id: trip.id,
            status: trip.status,
            origin: trip.origin,
            destination: trip.destination,
            etaAt: trip.etaAt,
            firstAlertAt: trip.firstAlertAt,
            allAlertAt: trip.allAlertAt,
            escalationStage: trip.escalationStage,
            contact1Decision: trip.contact1Decision,
            batteryPct: trip.batteryPct,
            vehiclePlate: trip.vehiclePlate,
            photoDataUrl: trip.photoDataUrl,
            location: obfuscateLocation(trip.lastLocation, user.privacy),
            locationAgeSec: trip.lastLocation ? Math.max(0, Math.round((Date.now() - trip.lastLocation.updatedAt) / 1000)) : null
          },
          contacts: user.contacts,
          alerts
        });
      }

      if (pathname.startsWith('/api/track/') && pathname.endsWith('/decision') && method === 'POST') {
        const token = pathname.split('/')[3];
        const trip = store.state.trips.find((t) => t.shareToken === token);
        if (!trip) return sendJson(res, 404, { error: 'Trip not found.' });
        const user = store.state.users.find((u) => u.id === trip.userId);
        if (!user) return sendJson(res, 404, { error: 'User not found.' });

        const body = await readBody(req);
        const decision = body.decision;
        const primary = (user.contacts || []).find((c) => c.isPrimary) || (user.contacts || [])[0];
        const actorName = primary ? primary.name : 'Primary Contact';

        if (decision === 'ok') {
          trip.contact1Decision = 'ok';
          trip.status = 'completed';
          trip.completedAt = Date.now();
          const alert = createAlert(store, {
            user,
            trip,
            type: 'all_clear',
            recipients: user.contacts || [],
            message: `${actorName} spoke with ${user.name} and confirmed they are OK. Escalation cancelled.`
          });
          store.save();
          emitEvent(user.id, 'alert', alert);
          return sendJson(res, 200, { trip, alert });
        }

        if (decision === 'wait10') {
          trip.contact1Decision = 'wait10';
          trip.allAlertAt = Math.max(Date.now(), trip.allAlertAt) + 10 * 60000;
          const alert = createAlert(store, {
            user,
            trip,
            type: 'stage1',
            recipients: [primary].filter(Boolean),
            message: `${actorName} chose "Wait 10 minutes" before escalating to all trusted contacts.`
          });
          store.save();
          emitEvent(user.id, 'alert', alert);
          return sendJson(res, 200, { trip, alert });
        }

        if (decision === 'alert_all') {
          trip.contact1Decision = 'alert_all';
          trip.escalationStage = 2;
          const alert = createAlert(store, {
            user,
            trip,
            type: 'stage2',
            recipients: user.contacts || [],
            message: `${actorName} escalated immediately to ALL trusted contacts for ${user.name}'s trip.`,
            metadata: {
              shareToken: trip.shareToken,
              lastLocation: trip.lastLocation,
              batteryPct: trip.batteryPct
            }
          });
          store.save();
          emitEvent(user.id, 'alert', alert);
          return sendJson(res, 200, { trip, alert });
        }

        return sendJson(res, 400, { error: 'Decision must be ok, wait10, or alert_all.' });
      }

      if (pathname === '/api/alerts' && method === 'GET') {
        const user = getAuthUser(req);
        if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
        const alerts = store.state.alerts.filter((a) => a.userId === user.id).slice(0, 40);
        const latestTrip = store.state.trips.find((t) => t.userId === user.id) || null;
        return sendJson(res, 200, { alerts, latestShareToken: latestTrip ? latestTrip.shareToken : null });
      }

      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { error: 'API endpoint not found.' });
      }

      // --- Static File Serving & SPA Fallback ---
      const safeRelPath = path.normalize(pathname === '/' ? '/index.html' : pathname).replace(/^(\.\.[/\\])+/, '');
      let filePath = path.join(publicDir, safeRelPath);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(publicDir, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const content = fs.readFileSync(filePath);
      res.writeHead(200, { 'Content-Type': contentType });
      res.end(content);
    } catch (err) {
      if (err && err.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(res, 413, { error: 'Payload too large.' });
      }
      if (err && err.message === 'INVALID_JSON') {
        return sendJson(res, 400, { error: 'Invalid JSON request body.' });
      }
      return sendJson(res, 500, { error: 'Internal server error.' });
    }
  });

  const tickInterval = setInterval(() => {
    try {
      processEscalationTick(store, emitEvent);
    } catch {
      // Keep background loop resilient
    }
  }, 1000);
  if (tickInterval.unref) tickInterval.unref();

  return {
    server,
    store,
    captchaService,
    close: () => {
      clearInterval(tickInterval);
      return new Promise((resolve) => server.close(resolve));
    }
  };
}

if (require.main === module) {
  const envVars = loadEnvFile(path.join(__dirname, '.env'));
  const port = Number(process.env.PORT || envVars.PORT || 3000);
  const app = createApp();
  app.server.listen(port, () => {
    console.log(`SafeSignal running at http://localhost:${port}`);
  });
}

module.exports = { createApp };
