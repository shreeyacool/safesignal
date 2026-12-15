'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createSeedReports, HELP_POINTS } = require('./seed');
const { hashSecret } = require('./security');

class Store {
  constructor(dbPath) {
    this.dbPath = dbPath;
    this.dir = path.dirname(dbPath);
    if (!fs.existsSync(this.dir)) {
      fs.mkdirSync(this.dir, { recursive: true });
    }
    this.state = this.load();
  }

  load() {
    if (fs.existsSync(this.dbPath)) {
      try {
        const raw = fs.readFileSync(this.dbPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.users) && Array.isArray(parsed.reports)) {
          return parsed;
        }
      } catch {
        // Fall through to clean seed
      }
    }

    const demoSecret = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const initial = {
      sessionSecret: demoSecret,
      users: [
        {
          id: 'user-demo',
          name: 'Aarohi Deshmukh',
          email: 'aarohi@safesignal.demo',
          passwordHash: hashSecret('SafeSignal2026!'),
          normalPinHash: hashSecret('2580'),
          duressPinHash: hashSecret('9999'),
          contacts: [
            {
              id: 'c-1',
              name: 'Meera Deshmukh',
              relation: 'Mother (Primary)',
              email: 'meera.family@example.com',
              phone: '+91 98220 11201',
              isPrimary: true,
              verifiedAt: now - 86400000
            },
            {
              id: 'c-2',
              name: 'Rohan Kulkarni',
              relation: 'Brother',
              email: 'rohan.k@example.com',
              phone: '+91 98220 11202',
              isPrimary: false,
              verifiedAt: now - 86400000
            },
            {
              id: 'c-3',
              name: 'Kavya Joshi',
              relation: 'Trusted Friend',
              email: 'kavya.j@example.com',
              phone: '+91 98220 11203',
              isPrimary: false,
              verifiedAt: null
            }
          ],
          safeZones: [
            { id: 'sz-1', name: 'Home (Kothrud)', lat: 18.5074, lng: 73.8077, radiusM: 250 },
            { id: 'sz-2', name: 'Campus Library', lat: 18.5226, lng: 73.8412, radiusM: 200 }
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
          createdAt: now - 86400000
        }
      ],
      trips: [],
      alerts: [],
      reports: createSeedReports(now),
      helpPoints: HELP_POINTS,
      reportRateLimits: {}
    };
    this.save(initial);
    return initial;
  }

  save(nextState = this.state) {
    this.state = nextState;
    const tmpPath = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.dbPath);
  }

  getSessionSecret() {
    if (!this.state.sessionSecret) {
      this.state.sessionSecret = crypto.randomBytes(32).toString('hex');
      this.save();
    }
    return this.state.sessionSecret;
  }

  sanitizeUser(user) {
    if (!user) return null;
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      hasPins: Boolean(user.normalPinHash && user.duressPinHash),
      contacts: user.contacts || [],
      safeZones: user.safeZones || [],
      voiceConfig: user.voiceConfig || { language: 'en', phraseId: 'en_stove', customPhrase: '' },
      alertPreset: user.alertPreset || { preset: 'standard', firstContactMin: 10, allContactsMin: 20 },
      privacy: user.privacy || {
        locationPrecision: 'circle',
        circleRadiusM: 150,
        autoDeleteDays: 7,
        anonymousCommunity: true
      },
      createdAt: user.createdAt
    };
  }
}

module.exports = { Store };
