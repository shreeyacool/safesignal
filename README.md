# SafeSignal — Intelligent Personal Safety & Emergency Response System

A beginner-friendly, zero-dependency hackathon web prototype with a forest-sage UI, 24-hour Safe Spots (*Nearest Help Spot* like 24h medicals on dark roads), server-backed check-in escalation, Google Maps JS API integration (with automatic OpenStreetMap fallback), dual Normal/Duress PINs inside a working Calculator Disguise, multilingual random-phrase Voice SOS, and privacy-first community reporting.

## Quick Start (Windows)
1. Install Node.js 18+ (no `npm install` needed).
2. Double-click `Start-SafeSignal.bat` inside `C:\Users\Hp\.gemini\antigravity\scratch\safesignal` — it runs the tests, starts the server, and opens `http://localhost:3000`.
3. Optional: paste a Google Maps JavaScript API key into `.env` (`GOOGLE_MAPS_API_KEY=...`) or click the **OSM Fallback / Map Key** button in the top bar.

## Demo Account & PINs
Click **Instant Demo Account** on the homepage (`Aarohi Deshmukh`) with 3 seeded emergency contacts:
- **Normal PIN**: `2580` (unlocks Calculator Disguise, adds travel time, verifies late check-ins)
- **Duress PIN**: `9999` (entered in Calculator Disguise to silently alert all 3 emergency contacts and wipe active trip info into a decoy note)

## 24-Hour Hackathon Team Split (4 Beginners)
1. **Person 1 — UI & Forest-Sage Theme**: `public/index.html`, `public/styles.css` (landing page, modals, safe spot cards).
2. **Person 2 — Maps & Safe Spots**: `public/js/maps.js`, `lib/seed.js` (Google Maps / OSM fallback, 24h medicals, community pins).
3. **Person 3 — Travel Timer, Voice SOS & Disguise**: `public/js/voice.js`, `public/js/calculator.js`, `public/js/app.js`.
4. **Person 4 — Backend & Escalation**: `server.js`, `lib/engine.js`, `lib/captcha.js`, `lib/store.js`.
