'use strict';

import { SafeSignalMap } from './maps.js';
import { VoiceSosController } from './voice.js';
import { CalculatorDisguise } from './calculator.js';

const OFFLINE_QUEUE_KEY = 'safesignal_offline_queue_v1';
const OFFLINE_CARD_KEY = 'safesignal_offline_card_v1';
const MAPS_KEY_STORAGE = 'safesignal_google_maps_key';

const KNOWN_PLACES = {
  'fergusson college road, pune': { name: 'Fergusson College Road, Pune', lat: 18.5226, lng: 73.8412 },
  'koregaon park lane 5, pune': { name: 'Koregaon Park Lane 5, Pune', lat: 18.5365, lng: 73.8936 },
  'shivajinagar bus stand, pune': { name: 'Shivajinagar Bus Stand, Pune', lat: 18.5314, lng: 73.8446 },
  'kothrud depot, pune': { name: 'Kothrud Depot, Pune', lat: 18.5065, lng: 73.8091 },
  'pune railway station': { name: 'Pune Railway Station', lat: 18.5289, lng: 73.8744 },
  'mg road, camp, pune': { name: 'MG Road, Camp, Pune', lat: 18.5138, lng: 73.8794 },
  'jm road, pune': { name: 'JM Road, Pune', lat: 18.5215, lng: 73.8479 },
  'deccan gymkhana, pune': { name: 'Deccan Gymkhana, Pune', lat: 18.5162, lng: 73.8414 }
};

const state = {
  config: null,
  user: null,
  activeTrip: null,
  latestTrip: null,
  alerts: [],
  reports: [],
  helpPoints: [],
  nearestHelp: [],
  communityNearestHelp: [],
  currentView: 'home',
  authMode: 'login',
  captchaId: null,
  origin: null,
  destination: null,
  mapPickMode: null, // 'origin' | 'dest'
  reportDraftCoords: null,
  selectedPreset: 'standard',
  firstDelayMin: 10,
  allDelayMin: 20,
  photoDataUrl: null,
  batteryPct: 82,
  geoWatchId: null,
  travelMap: null,
  communityMap: null,
  pollTimer: null,
  pinResolver: null,
  portalShareToken: null,
  fakeCallInterval: null,
  demoStepProgress: 0,
  lastReminderText: ''
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function toast(msg, tone = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${tone}`;
  el.textContent = msg;
  $('#toast-stack').appendChild(el);
  setTimeout(() => el.remove(), 4600);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtClock(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function fmtCountdown(targetTs) {
  const diffSec = Math.round((targetTs - Date.now()) / 1000);
  const abs = Math.abs(diffSec);
  const mins = Math.floor(abs / 60);
  const secs = abs % 60;
  const formatted = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  return diffSec < 0 ? `+${formatted} late` : formatted;
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// --- Offline Queue & Saved Safety Card ---
function saveOfflineCardSnapshot() {
  const snapshot = {
    savedAt: Date.now(),
    userName: state.user?.name || 'Traveler',
    contacts: state.user?.contacts || [],
    helpPoints: (state.nearestHelp.length ? state.nearestHelp : state.helpPoints).slice(0, 3)
  };
  localStorage.setItem(OFFLINE_CARD_KEY, JSON.stringify(snapshot));
}

function queueOfflineAction(url, method, body) {
  const queue = JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY) || '[]');
  queue.push({ url, method, body, queuedAt: Date.now() });
  localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
}

async function flushOfflineQueue() {
  if (!navigator.onLine) return;
  const queue = JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY) || '[]');
  if (!queue.length) return;
  const remaining = [];
  for (const item of queue) {
    try {
      await api(item.url, { method: item.method, body: JSON.stringify(item.body) });
    } catch {
      remaining.push(item);
    }
  }
  localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(remaining));
  if (remaining.length < queue.length) {
    toast('Back online — queued check-in synced.');
    await refreshMe();
  }
}

function openOfflineSafetyCard() {
  const snap = JSON.parse(localStorage.getItem(OFFLINE_CARD_KEY) || 'null');
  const contacts = snap?.contacts?.length ? snap.contacts : state.user?.contacts || [];
  const help = snap?.helpPoints?.length ? snap.helpPoints : state.helpPoints.slice(0, 3);
  $('#offline-card-body').innerHTML = `
    <p><strong>Traveler:</strong> ${escapeHtml(snap?.userName || state.user?.name || 'Guest')}</p>
    <p class="mt-10"><strong>Your 3 Trusted Contacts:</strong></p>
    ${
      contacts.length
        ? `<ul>${contacts
            .map((c) => `<li><strong>${escapeHtml(c.name)}</strong> (${escapeHtml(c.relation)}) — ${escapeHtml(c.email || c.phone)}</li>`)
            .join('')}</ul>`
        : '<p class="muted-text">No contacts saved yet.</p>'
    }
    <p class="mt-10"><strong>Nearest 24h Safe Spots:</strong></p>
    <ul>${help.map((h) => `<li><strong>${escapeHtml(h.name)}</strong> (${escapeHtml(h.hours || '24h')}) — ${escapeHtml(h.note || '')}</li>`).join('')}</ul>
  `;
  $('#offline-card-modal').classList.remove('hidden');
}

// --- Navigation & Modals ---
function switchView(viewName) {
  state.currentView = viewName;
  $$('.view').forEach((el) => el.classList.toggle('active', el.id === `view-${viewName}`));
  $$('.nav-btn').forEach((btn) => btn.classList.toggle('active', btn.dataset.view === viewName));

  if (viewName === 'travel' && state.travelMap) {
    state.travelMap.resize();
    renderTravelMapLayers();
  }
  if (viewName === 'community' && state.communityMap) {
    state.communityMap.resize();
    renderCommunityMapLayers();
  }
  if (viewName === 'portal') {
    loadAlertsInbox();
    const tokenToLoad = state.activeTrip?.shareToken || state.latestTrip?.shareToken;
    if (tokenToLoad) {
      $('#portal-token-input').value = tokenToLoad;
      loadPortalTrip(tokenToLoad);
    }
  }
}

function openModal(id) {
  $(`#${id}`).classList.remove('hidden');
}

function closeModal(id) {
  $(`#${id}`).classList.add('hidden');
}

function promptForPin(title, desc) {
  return new Promise((resolve) => {
    state.pinResolver = resolve;
    $('#pin-modal-title').textContent = title;
    $('#pin-modal-desc').textContent = desc;
    $('#pin-modal-input').value = '';
    $('#pin-modal-error').classList.add('hidden');
    openModal('pin-modal');
    $('#pin-modal-input').focus();
  });
}

// --- Auth & CAPTCHA ---
async function loadCaptcha() {
  try {
    const data = await api('/api/captcha');
    state.captchaId = data.id;
    $('#captcha-svg-wrap').innerHTML = data.svg;
    $('#auth-captcha-answer').value = '';
  } catch {
    $('#captcha-svg-wrap').textContent = 'CAPTCHA error';
  }
}

function setAuthMode(mode) {
  state.authMode = mode;
  $('#tab-login').classList.toggle('active', mode === 'login');
  $('#tab-signup').classList.toggle('active', mode === 'signup');
  $('#signup-extra-fields').classList.toggle('hidden', mode === 'login');
  $('#auth-modal-title').textContent = mode === 'login' ? 'Sign In to SafeSignal' : 'Create SafeSignal Account';
  $('#btn-auth-submit').textContent = mode === 'login' ? 'Login' : 'Create Account';
  $('#auth-error-msg').classList.add('hidden');
}

function openAuthModal(mode = 'login') {
  setAuthMode(mode);
  openModal('auth-modal');
  loadCaptcha();
}

async function handleDemoLogin() {
  try {
    const res = await api('/api/auth/demo-login', { method: 'POST', body: '{}' });
    state.user = res.user;
    closeModal('auth-modal');
    toast(`Signed in as ${state.user.name} (Demo). Normal PIN: 2580 | Duress PIN: 9999`);
    await refreshMe();
  } catch (err) {
    toast(err.message, 'danger');
  }
}

// --- Maps Initialization ---
function getActiveMapsKey() {
  return localStorage.getItem(MAPS_KEY_STORAGE) || state.config?.googleMapsApiKey || '';
}

async function initMaps() {
  const apiKey = getActiveMapsKey();
  const center = state.config.demoCenter;

  state.travelMap = new SafeSignalMap($('#travel-map'), {
    center,
    apiKey,
    onClick: (coords) => {
      if (!state.mapPickMode) return;
      if (state.mapPickMode === 'origin') {
        state.origin = { name: `Pinned (${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)})`, ...coords };
        $('#trip-origin-input').value = state.origin.name;
      } else if (state.mapPickMode === 'dest') {
        state.destination = { name: `Pinned (${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)})`, ...coords };
        $('#trip-dest-input').value = state.destination.name;
      }
      state.mapPickMode = null;
      $$('.map-pick-bar .btn-chip').forEach((b) => b.classList.remove('active'));
      evaluatePlannedRoute();
      renderTravelMapLayers();
    }
  });

  state.communityMap = new SafeSignalMap($('#community-map'), {
    center,
    apiKey,
    onClick: async (coords) => {
      state.reportDraftCoords = coords;
      $('#rep-coords-label').textContent = `Pinned: ${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)}`;
      await updateCommunityNearestHelp(coords.lat, coords.lng);
      renderCommunityMapLayers();
      toast('Pinned location — Nearest Help Spot updated.');
    }
  });

  const travelMode = await state.travelMap.init();
  await state.communityMap.init();

  if (travelMode === 'google') {
    $('#maps-provider-dot').classList.add('live');
    $('#maps-provider-label').textContent = 'Google Maps Live';
    $('#travel-map-status').textContent = 'Google Maps JS API + Places active';
    state.travelMap.attachAutocomplete($('#trip-origin-input'), (place) => {
      state.origin = place;
      evaluatePlannedRoute();
      renderTravelMapLayers();
    });
    state.travelMap.attachAutocomplete($('#trip-dest-input'), (place) => {
      state.destination = place;
      evaluatePlannedRoute();
      renderTravelMapLayers();
    });
  } else {
    $('#maps-provider-dot').classList.remove('live');
    $('#maps-provider-label').textContent = 'OSM Fallback';
    $('#travel-map-status').textContent = 'OpenStreetMap preview (click "OSM Fallback" above to add Google Maps key)';
  }

  renderTravelMapLayers();
  renderCommunityMapLayers();
}

function renderTravelMapLayers() {
  if (!state.travelMap) return;
  state.travelMap.clearLayers();

  const refLoc = state.activeTrip?.lastLocation || state.origin || state.config.demoCenter;

  // 24h Safe Spots & Help Points
  const helpToDraw = state.nearestHelp.length ? state.nearestHelp : state.helpPoints.slice(0, 3);
  for (const hp of helpToDraw) {
    state.travelMap.addMarker({
      lat: hp.lat,
      lng: hp.lng,
      title: hp.name,
      color: '#1e7a4c',
      radius: 9,
      html: `<strong>Safe Spot: ${escapeHtml(hp.name)}</strong><br/>${escapeHtml(hp.type)} · ${escapeHtml(hp.hours || '24h')}<br/><small>${escapeHtml(hp.note || '')}</small>`
    });
  }

  // Active community incident pins on travel map
  for (const r of state.reports.filter((x) => x.status !== 'cleared')) {
    const color = r.category === 'Verified Safe Corridor' ? '#3d8b5e' : r.severity === 'high' ? '#b53838' : '#b97524';
    state.travelMap.addMarker({
      lat: r.lat,
      lng: r.lng,
      title: r.title,
      color,
      radius: 6,
      html: `<strong>${escapeHtml(r.category)}</strong><br/>${escapeHtml(r.title)}`
    });
  }

  if (state.activeTrip) {
    state.travelMap.drawRoute(state.activeTrip.origin, state.activeTrip.destination);
    state.travelMap.addMarker({ lat: state.activeTrip.origin.lat, lng: state.activeTrip.origin.lng, title: 'Start', color: '#355440', radius: 9 });
    state.travelMap.addMarker({ lat: state.activeTrip.destination.lat, lng: state.activeTrip.destination.lng, title: 'Destination', color: '#16261d', radius: 9 });
    if (state.activeTrip.lastLocation) {
      state.travelMap.addCircle({
        lat: state.activeTrip.lastLocation.lat,
        lng: state.activeTrip.lastLocation.lng,
        radiusM: state.user?.privacy?.circleRadiusM || 150,
        color: '#355440',
        fillOpacity: 0.16
      });
      state.travelMap.addMarker({
        lat: state.activeTrip.lastLocation.lat,
        lng: state.activeTrip.lastLocation.lng,
        title: 'Your Live Location',
        color: '#2176ff',
        radius: 9
      });
    }
  } else {
    if (state.origin) {
      state.travelMap.addMarker({ lat: state.origin.lat, lng: state.origin.lng, title: state.origin.name, color: '#355440', radius: 9 });
    }
    if (state.destination) {
      state.travelMap.addMarker({ lat: state.destination.lat, lng: state.destination.lng, title: state.destination.name, color: '#16261d', radius: 9 });
    }
    if (state.origin && state.destination) {
      state.travelMap.drawRoute(state.origin, state.destination);
    } else {
      state.travelMap.panTo(refLoc.lat, refLoc.lng, 13);
    }
  }
}

function renderCommunityMapLayers() {
  if (!state.communityMap) return;
  state.communityMap.clearLayers();
  const showHeatmap = $('#toggle-heatmap').checked;
  const filterCat = $('#rep-filter-category').value;
  const visible = state.reports.filter((r) => filterCat === 'all' || r.category === filterCat);

  for (const r of visible) {
    const color =
      r.status === 'cleared'
        ? '#8da195'
        : r.category === 'Verified Safe Corridor'
        ? '#2e8b57'
        : r.severity === 'high'
        ? '#b53838'
        : '#c9822b';

    if (showHeatmap && r.status !== 'cleared' && r.category !== 'Verified Safe Corridor') {
      state.communityMap.addCircle({
        lat: r.lat,
        lng: r.lng,
        radiusM: r.severity === 'high' ? 420 : 280,
        color,
        fillOpacity: 0.24
      });
    } else {
      state.communityMap.addMarker({
        lat: r.lat,
        lng: r.lng,
        title: r.title,
        color,
        radius: 8,
        html: `<strong>${escapeHtml(r.category)}</strong> (${escapeHtml(r.status)})<br/>${escapeHtml(r.title)}<br/><small>${escapeHtml(r.description)}</small>`
      });
    }
  }

  for (const hp of state.helpPoints) {
    state.communityMap.addMarker({
      lat: hp.lat,
      lng: hp.lng,
      title: hp.name,
      color: '#1b6e44',
      radius: 9,
      html: `<strong>Safe Spot: ${escapeHtml(hp.name)}</strong><br/>${escapeHtml(hp.type)} · ${escapeHtml(hp.hours || '24h')}<br/><small>${escapeHtml(hp.note || '')}</small>`
    });
  }

  if (state.reportDraftCoords) {
    state.communityMap.addMarker({
      lat: state.reportDraftCoords.lat,
      lng: state.reportDraftCoords.lng,
      title: 'Selected Location',
      color: '#2176ff',
      radius: 9
    });
  }
}

// --- Nearest Help Spot Renderer (Shared by Travel & Community pages) ---
function renderNearestHelpSet(list, spotlightSelector, gridSelector, targetMap) {
  const spotlightEl = $(spotlightSelector);
  const gridEl = $(gridSelector);
  if (!spotlightEl || !gridEl) return;

  if (!list || list.length === 0) {
    spotlightEl.innerHTML = '<p class="muted-text">No safe spots loaded yet.</p>';
    gridEl.innerHTML = '';
    return;
  }

  const top = list[0];
  spotlightEl.innerHTML = `
    <div>
      <span class="nearest-spotlight-tag">Closest Safe Spot · ${escapeHtml(top.distanceLabel || 'Nearby')}</span>
      <h4>${escapeHtml(top.name)}</h4>
      <p>${escapeHtml(top.type)} · ${escapeHtml(top.hours || 'Open 24 Hours')} — ${escapeHtml(top.note || '')}</p>
    </div>
    <button type="button" class="btn btn-primary btn-sm" data-focus-lat="${top.lat}" data-focus-lng="${top.lng}">Show on Map</button>
  `;

  gridEl.innerHTML = list
    .map(
      (hp, idx) => `
      <div class="help-mini-card">
        <strong>${idx + 1}. ${escapeHtml(hp.name)}</strong>
        <span class="muted-text">${escapeHtml(hp.type)} · ${escapeHtml(hp.distanceLabel || hp.hours || '24h')}</span>
        <small class="muted-text">${escapeHtml(hp.hours || 'Open 24 Hours')}</small>
        <div class="mt-10"><button type="button" class="btn-chip" data-focus-lat="${hp.lat}" data-focus-lng="${hp.lng}">Locate</button></div>
      </div>`
    )
    .join('');

  const bindFocus = (root) => {
    root.querySelectorAll('[data-focus-lat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const lat = Number(btn.dataset.focusLat);
        const lng = Number(btn.dataset.focusLng);
        if (targetMap) targetMap.panTo(lat, lng, 15);
      });
    });
  };
  bindFocus(spotlightEl);
  bindFocus(gridEl);
}

async function updateCommunityNearestHelp(lat, lng) {
  try {
    const res = await api(`/api/help-points/nearest?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`);
    state.communityNearestHelp = res.nearestHelp || [];
  } catch {
    state.communityNearestHelp = state.helpPoints.slice(0, 3);
  }
  renderNearestHelpSet(
    state.communityNearestHelp,
    '#community-nearest-spotlight',
    '#community-safe-spots-list',
    state.communityMap
  );
}

// --- Voice SOS Controller ---
const voiceController = new VoiceSosController({
  onStatus: (msg) => {
    const el = $('#voice-transcript-status');
    if (el) el.textContent = msg;
  },
  onPhraseDetected: async (heard) => {
    toast(`Voice SOS phrase detected: "${heard}" — alerting contacts!`, 'danger');
    $('#btn-toggle-voice').textContent = 'Start Mic';
    if (state.activeTrip) {
      await api(`/api/trips/${state.activeTrip.id}/sos`, {
        method: 'POST',
        body: JSON.stringify({ source: 'voice', phraseUsed: heard })
      });
      await refreshMe();
    }
  }
});

function populateVoicePhrases(lang) {
  const langConfig = state.config.voicePhrases[lang] || state.config.voicePhrases.en;
  const select = $('#trip-voice-phrase');
  select.innerHTML = langConfig.phrases
    .map((p) => `<option value="${p.id}">${escapeHtml(p.text)} — (${escapeHtml(p.hint)})</option>`)
    .join('');

  if (state.user?.voiceConfig?.language === lang && state.user.voiceConfig.phraseId) {
    select.value = state.user.voiceConfig.phraseId;
  }
}

function getSelectedVoiceConfig() {
  const lang = $('#trip-voice-lang').value || 'en';
  const langObj = state.config.voicePhrases[lang] || state.config.voicePhrases.en;
  const phraseId = $('#trip-voice-phrase').value;
  const custom = $('#trip-voice-custom').value.trim();
  const preset = langObj.phrases.find((p) => p.id === phraseId) || langObj.phrases[0];
  return {
    language: lang,
    speechLang: langObj.speechLang,
    phraseText: custom || preset.text,
    romanized: custom ? '' : preset.romanized || ''
  };
}

// --- Route Safety & Clock Preview ---
function resolveTypedPlace(text, fallback) {
  const key = String(text || '').trim().toLowerCase();
  if (KNOWN_PLACES[key]) return { ...KNOWN_PLACES[key] };
  if (fallback && text && fallback.name === text) return fallback;
  return null;
}

function updateClockPreview() {
  const etaMin = Math.max(2, Number($('#trip-eta-min').value || 20));
  const now = Date.now();
  const etaAt = now + etaMin * 60000;
  const firstAt = etaAt + state.firstDelayMin * 60000;
  const allAt = etaAt + state.allDelayMin * 60000;
  $('#clock-preview-strip').textContent = `Arrival ${fmtClock(etaAt)} → Contact 1 at ${fmtClock(firstAt)} → Alert everyone at ${fmtClock(allAt)}`;
}

async function evaluatePlannedRoute() {
  if (!state.origin || !state.destination) return;
  try {
    const q = new URLSearchParams({
      originLat: state.origin.lat,
      originLng: state.origin.lng,
      destLat: state.destination.lat,
      destLng: state.destination.lng
    });
    const res = await api(`/api/routes/evaluate?${q.toString()}`);
    const ev = res.evaluation;
    state.nearestHelp = res.nearestHelp || [];
    const box = $('#route-safety-box');
    box.className = `route-banner ${ev.tone}`;
    $('#route-safety-label').textContent = ev.label;
    $('#route-safety-summary').textContent = ev.summary;
    $('#route-distance-pill').textContent = `${ev.routeDistanceKm || '--'} km`;
    renderNearestHelpSet(
      state.nearestHelp,
      '#travel-nearest-spotlight',
      '#nearest-help-list',
      state.travelMap
    );
  } catch (err) {
    toast(err.message, 'warn');
  }
}

// --- Active Trip & Live Polling ---
function renderActiveTripUI() {
  const trip = state.activeTrip;
  const hasTrip = Boolean(trip && trip.status === 'active');
  $('#trip-planner-panel').classList.toggle('hidden', hasTrip);
  $('#active-trip-panel').classList.toggle('hidden', !hasTrip);
  $('#live-share-link-pill').classList.toggle('hidden', !hasTrip);

  if (!hasTrip) {
    stopDeviceTracking();
    return;
  }

  $('#active-trip-route').textContent = `${trip.origin.name} → ${trip.destination.name}`;
  const stageBadge = $('#active-escalation-badge');
  if (trip.escalationStage === 0) {
    stageBadge.textContent = 'Monitoring';
    stageBadge.className = 'pill pill-sage';
  } else if (trip.escalationStage === 1) {
    stageBadge.textContent = 'Stage 1: Contact 1 Notified';
    stageBadge.className = 'pill pill-amber';
  } else {
    stageBadge.textContent = 'Stage 2: All Contacts Alerted';
    stageBadge.className = 'pill pill-danger';
  }

  $('#clock-eta-target').textContent = `ETA ${fmtClock(trip.etaAt)}`;
  $('#clock-stage1-target').textContent = `Alert @ ${fmtClock(trip.firstAlertAt)}`;
  $('#clock-stage2-target').textContent = `All @ ${fmtClock(trip.allAlertAt)}`;
  updateCountdowns();

  const vc = getSelectedVoiceConfig();
  voiceController.setConfig(vc);
  $('#active-voice-phrase-display').textContent = `Trigger (${vc.language.toUpperCase()}): "${vc.phraseText}"`;

  if (trip.remindersSent?.length) {
    const latest = trip.remindersSent[trip.remindersSent.length - 1];
    const msgMap = {
      pre_arrival: '5 minutes until your estimated arrival. Ready to check in when you arrive.',
      arrival: 'Arrival time reached. Tap "I Arrived Safely" or add time with your Normal PIN.',
      pre_escalate: 'Final check-in reminder before Contact 1 is notified.'
    };
    const msg = msgMap[latest] || '';
    if (msg && msg !== state.lastReminderText) {
      state.lastReminderText = msg;
      $('#reminder-feed').classList.remove('hidden');
      $('#reminder-feed').textContent = msg;
    }
  } else {
    $('#reminder-feed').classList.add('hidden');
  }

  if (trip.movementWarnings?.length >= 2) {
    $('#movement-warning-box').classList.remove('hidden');
    $('#movement-warning-box').innerHTML = `
      <div>
        <strong>Private Check: Unusual Movement Detected</strong>
        <p>${trip.movementWarnings.map((w) => escapeHtml(w.detail)).join(' · ')}</p>
      </div>
      <button type="button" id="btn-movement-ok" class="btn btn-chip">I'm OK</button>`;
    const okBtn = $('#btn-movement-ok');
    if (okBtn) okBtn.addEventListener('click', () => $('#btn-arrived-safe').click());
  } else {
    $('#movement-warning-box').classList.add('hidden');
  }

  $('#battery-breadcrumb-box').classList.toggle('hidden', !(trip.batteryPct !== null && trip.batteryPct <= 15));
  $('#live-battery-pill').textContent = `Battery: ${trip.batteryPct ?? state.batteryPct}%`;

  startDeviceTracking();
  renderTravelMapLayers();
}

function updateCountdowns() {
  if (!state.activeTrip || state.activeTrip.status !== 'active') return;
  $('#countdown-eta').textContent = fmtCountdown(state.activeTrip.etaAt);
  $('#countdown-stage1').textContent = fmtCountdown(state.activeTrip.firstAlertAt);
  $('#countdown-stage2').textContent = fmtCountdown(state.activeTrip.allAlertAt);
}

function startDeviceTracking() {
  if ('geolocation' in navigator && state.geoWatchId === null) {
    state.geoWatchId = navigator.geolocation.watchPosition(
      async (pos) => {
        if (!state.activeTrip || state.activeTrip.status !== 'active') return;
        try {
          const res = await api(`/api/trips/${state.activeTrip.id}/location`, {
            method: 'POST',
            body: JSON.stringify({
              lat: pos.coords.latitude,
              lng: pos.coords.longitude,
              accuracy: pos.coords.accuracy,
              batteryPct: state.batteryPct
            })
          });
          state.activeTrip = res.trip;
          state.nearestHelp = res.nearestHelp || state.nearestHelp;
          renderNearestHelpSet(
            state.nearestHelp,
            '#travel-nearest-spotlight',
            '#nearest-help-list',
            state.travelMap
          );
          renderActiveTripUI();
        } catch {
          // Offline safe
        }
      },
      () => {},
      { enableHighAccuracy: true, maximumAge: 10000 }
    );
  }
}

function stopDeviceTracking() {
  if (state.geoWatchId !== null && 'geolocation' in navigator) {
    navigator.geolocation.clearWatch(state.geoWatchId);
    state.geoWatchId = null;
  }
}

function startLivePolling() {
  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = setInterval(async () => {
    if (!state.user) return;
    if (!state.activeTrip && state.currentView !== 'portal') return;
    try {
      const me = await api('/api/me');
      const prevStage = state.activeTrip?.escalationStage ?? 0;
      state.activeTrip = me.activeTrip;
      state.latestTrip = me.latestTrip;
      state.alerts = me.alerts || [];
      if (state.activeTrip && state.activeTrip.escalationStage > prevStage) {
        toast(
          state.activeTrip.escalationStage === 1
            ? 'Stage 1 Escalation: Contact 1 notified!'
            : 'Stage 2 Escalation: All 3 contacts notified!',
          'danger'
        );
      }
      renderHomeSummary();
      renderActiveTripUI();
      if (state.currentView === 'portal') {
        loadAlertsInbox();
      }
    } catch {
      // ignore transient offline polls
    }
  }, 2500);
}

// --- Community Reports ---
async function loadReports() {
  const cat = $('#rep-filter-category').value;
  const res = await api(`/api/reports?category=${encodeURIComponent(cat)}`);
  state.reports = res.reports || [];
  state.helpPoints = res.helpPoints || state.helpPoints;
  renderCommunityReportsList();
  renderCommunityMapLayers();
}

function renderCommunityReportsList() {
  const adminMode = $('#toggle-admin-mode').checked;
  $('#community-count-pill').textContent = `${state.reports.length} reports`;
  $('#community-reports-list').innerHTML = state.reports
    .map((r) => {
      const statusTone = r.status === 'verified' ? 'pill-sage' : r.status === 'cleared' ? 'pill' : 'pill-amber';
      const ageHrs = Math.max(1, Math.round((Date.now() - r.createdAt) / 3600000));
      return `
        <div class="report-item">
          <div class="report-item-top">
            <div>
              <strong>${escapeHtml(r.title)}</strong>
              <div class="muted-text">${escapeHtml(r.category)} · ${ageHrs}h ago</div>
            </div>
            <span class="pill ${statusTone}">${escapeHtml(r.status)}</span>
          </div>
          <p>${escapeHtml(r.description || 'No extra notes provided.')}</p>
          <div class="report-actions">
            <button type="button" class="btn-chip" data-vote-id="${r.id}" data-vote-action="same_here">Same here (${r.sameHereCount || 0})</button>
            <button type="button" class="btn-chip" data-vote-id="${r.id}" data-vote-action="looks_clear">Looks clear now (${r.clearVotes || 0})</button>
            ${
              adminMode
                ? `<button type="button" class="btn-chip active" data-verify-id="${r.id}" data-verify-status="${r.status === 'verified' ? 'unverified' : 'verified'}">${
                    r.status === 'verified' ? 'Unverify' : 'Verify Report'
                  }</button>`
                : ''
            }
          </div>
        </div>
      `;
    })
    .join('');

  $$('[data-vote-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/reports/${btn.dataset.voteId}/vote`, {
          method: 'POST',
          body: JSON.stringify({ action: btn.dataset.voteAction })
        });
        await loadReports();
      } catch (err) {
        toast(err.message, 'warn');
      }
    });
  });

  $$('[data-verify-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/reports/${btn.dataset.verifyId}/verify`, {
          method: 'POST',
          body: JSON.stringify({ status: btn.dataset.verifyStatus })
        });
        await loadReports();
      } catch (err) {
        toast(err.message, 'warn');
      }
    });
  });
}

// --- Contacts & Privacy Setup ---
function renderContactsEditor() {
  const existing = state.user?.contacts || [];
  const slots = [0, 1, 2].map(
    (idx) =>
      existing[idx] || {
        id: '',
        name: '',
        relation: idx === 0 ? 'Primary Call Contact' : 'Trusted Contact',
        email: '',
        phone: '',
        isPrimary: idx === 0
      }
  );

  $('#contacts-editor').innerHTML = slots
    .map(
      (c, idx) => `
      <div class="contact-card-edit" data-slot="${idx}">
        <div class="contact-card-head">
          <strong>Emergency Contact ${idx + 1} ${idx === 0 ? '(Alerted First)' : ''}</strong>
          ${
            c.id
              ? `<button type="button" class="btn-chip" data-test-contact="${c.id}">Send Test Message</button>`
              : '<span class="muted-text">Unsaved</span>'
          }
        </div>
        <div class="form-grid">
          <label class="field"><span>Name</span><input type="text" class="c-name" value="${escapeHtml(c.name)}" placeholder="Full name" /></label>
          <label class="field"><span>Relationship</span><input type="text" class="c-rel" value="${escapeHtml(c.relation)}" placeholder="Mother / Friend" /></label>
          <label class="field"><span>Email</span><input type="email" class="c-email" value="${escapeHtml(c.email)}" placeholder="contact@example.com" /></label>
          <label class="field"><span>Phone (optional)</span><input type="text" class="c-phone" value="${escapeHtml(c.phone)}" placeholder="+91 98..." /></label>
        </div>
      </div>`
    )
    .join('');

  $$('[data-test-contact]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/profile/contacts/${btn.dataset.testContact}/test`, { method: 'POST', body: '{}' });
        toast('Test safety check delivered to Trusted Contact Portal!');
        await loadAlertsInbox();
      } catch (err) {
        toast(err.message, 'warn');
      }
    });
  });
}

// --- Trusted Contact Portal & Inbox ---
async function loadAlertsInbox() {
  if (!state.user) {
    $('#alerts-inbox-list').innerHTML = '<p class="muted-text">Sign in to inspect dispatched alerts.</p>';
    return;
  }
  try {
    const res = await api('/api/alerts');
    state.alerts = res.alerts || [];
    if (res.latestShareToken && !$('#portal-token-input').value) {
      $('#portal-token-input').value = res.latestShareToken;
      loadPortalTrip(res.latestShareToken);
    }
    const badge = $('#alert-badge');
    if (state.alerts.length > 0) {
      badge.textContent = String(state.alerts.length);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }

    $('#alerts-inbox-list').innerHTML = state.alerts.length
      ? state.alerts
          .map(
            (a) => `
          <div class="report-item">
            <div class="report-item-top">
              <strong>${escapeHtml(a.type.toUpperCase())}</strong>
              <span class="pill">${fmtClock(a.createdAt)}</span>
            </div>
            <p>${escapeHtml(a.message)}</p>
            <div class="muted-text">To: ${(a.recipients || []).map((r) => escapeHtml(r.name)).join(', ')}</div>
          </div>`
          )
          .join('')
      : '<p class="muted-text">No alerts dispatched yet.</p>';
  } catch {
    // ignore
  }
}

async function loadPortalTrip(token) {
  if (!token) return;
  try {
    const res = await api(`/api/track/${encodeURIComponent(token)}`);
    state.portalShareToken = token;
    const t = res.trip;
    const loc = t.location;
    $('#portal-trip-card').innerHTML = `
      <div class="panel-title-row">
        <h4>${escapeHtml(res.travelerName)} — ${escapeHtml(t.origin.name)} → ${escapeHtml(t.destination.name)}</h4>
        <span class="pill ${t.status === 'active' ? 'pill-sage' : t.status === 'completed' ? 'pill' : 'pill-danger'}">${escapeHtml(t.status)}</span>
      </div>
      <div class="mini-grid-2">
        <div class="stat-tile">
          <span class="muted-label">Last Location (${escapeHtml(loc?.precision || 'circle')})</span>
          <strong>${loc ? `${loc.lat.toFixed(4)}, ${loc.lng.toFixed(4)}` : 'Pending'}</strong>
          <small>Age: ${t.locationAgeSec ?? '--'}s · Search circle ${loc?.circleRadiusM || 150}m</small>
        </div>
        <div class="stat-tile">
          <span class="muted-label">Device &amp; ETA</span>
          <strong>Battery ${t.batteryPct ?? '--'}%</strong>
          <small>ETA ${fmtClock(t.etaAt)} · Plate: ${escapeHtml(t.vehiclePlate || 'Not provided')}</small>
        </div>
      </div>
      ${t.photoDataUrl ? `<img src="${t.photoDataUrl}" alt="Private trip attachment" class="trip-photo-preview" />` : ''}
      <div>
        <p class="muted-label mb-12">Contact 1 Escalation Actions</p>
        <div class="portal-decision-bar">
          <button type="button" class="btn btn-primary btn-sm" data-decision="ok">Confirm User is OK</button>
          <button type="button" class="btn btn-sage-soft btn-sm" data-decision="wait10">Wait 10 Minutes</button>
          <button type="button" class="btn btn-danger btn-sm" data-decision="alert_all">Alert Everyone Now</button>
        </div>
      </div>
    `;
    $$('[data-decision]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api(`/api/track/${encodeURIComponent(token)}/decision`, {
            method: 'POST',
            body: JSON.stringify({ decision: btn.dataset.decision })
          });
          toast(`Contact decision recorded: ${btn.dataset.decision}`);
          await refreshMe();
          await loadPortalTrip(token);
        } catch (err) {
          toast(err.message, 'warn');
        }
      });
    });
  } catch (err) {
    $('#portal-trip-card').innerHTML = `<p class="error-banner">${escapeHtml(err.message)}</p>`;
  }
}

// --- Fake Call & Calculator ---
function startFakeCall() {
  const overlay = $('#fake-call-overlay');
  overlay.classList.remove('hidden');
  $('#fakecall-timer').classList.add('hidden');
  $('#fakecall-script').classList.add('hidden');
  $('#btn-fakecall-answer').classList.remove('hidden');

  if (state.fakeCallInterval) clearInterval(state.fakeCallInterval);
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 440;
    gain.gain.value = 0.04;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    setTimeout(() => {
      osc.stop();
      ctx.close();
    }, 850);
  } catch {
    // ignore audio restrictions
  }
}

function answerFakeCall() {
  $('#btn-fakecall-answer').classList.add('hidden');
  $('#fakecall-timer').classList.remove('hidden');
  $('#fakecall-script').classList.remove('hidden');
  let sec = 0;
  state.fakeCallInterval = setInterval(() => {
    sec += 1;
    $('#fakecall-timer').textContent = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
  }, 1000);
}

function endFakeCall() {
  if (state.fakeCallInterval) clearInterval(state.fakeCallInterval);
  $('#fake-call-overlay').classList.add('hidden');
}

const calculator = new CalculatorDisguise({
  overlayEl: $('#calculator-overlay'),
  onVerifyPin: async (pin) => {
    if (!state.user) {
      if (pin === '2580') return { matched: 'normal' };
      if (pin === '9999') return { matched: 'duress', decoyWipe: true };
      return { matched: 'none' };
    }
    return api('/api/pin/verify', { method: 'POST', body: JSON.stringify({ pin }) });
  },
  onUnlock: () => {
    toast('Unlocked SafeSignal.');
  },
  onDuressWipe: () => {
    state.activeTrip = null;
    localStorage.removeItem(OFFLINE_CARD_KEY);
    renderHomeSummary();
    renderActiveTripUI();
  }
});

function renderHomeSummary() {
  if (state.user) {
    $('#home-user-greeting').textContent = `Signed in as ${state.user.name}`;
    $('#btn-auth-trigger').textContent = 'Sign Out';
    $('#home-contacts-count').textContent = `${(state.user.contacts || []).length} / 3`;
    $('#home-pins-status').textContent = state.user.hasPins ? 'Configured' : 'Not set';
    $('#priv-precision').value = state.user.privacy?.locationPrecision || 'circle';
    $('#priv-retention').value = String(state.user.privacy?.autoDeleteDays || 7);
    $('#priv-anon-community').checked = state.user.privacy?.anonymousCommunity !== false;
  } else {
    $('#home-user-greeting').textContent = 'Guest Preview — Sign in or use Demo Account';
    $('#btn-auth-trigger').textContent = 'Sign In';
    $('#home-contacts-count').textContent = '0 / 3';
    $('#home-pins-status').textContent = 'Not set';
  }

  if (state.activeTrip && state.activeTrip.status === 'active') {
    $('#home-trip-title').textContent = `${state.activeTrip.origin.name} → ${state.activeTrip.destination.name}`;
    $('#home-trip-meta').textContent = `ETA ${fmtClock(state.activeTrip.etaAt)} · Stage ${state.activeTrip.escalationStage} escalation`;
  } else {
    $('#home-trip-title').textContent = 'No active journey';
    $('#home-trip-meta').textContent = 'Set your ETA, escalation window, and secret voice phrase before heading out.';
  }
}

async function refreshMe() {
  const me = await api('/api/me');
  state.user = me.user;
  state.activeTrip = me.activeTrip;
  state.latestTrip = me.latestTrip;
  state.alerts = me.alerts || [];
  renderHomeSummary();
  renderContactsEditor();
  renderActiveTripUI();
  loadAlertsInbox();
  saveOfflineCardSnapshot();
}

// --- Bootstrap ---
async function init() {
  window.addEventListener('online', () => {
    $('#offline-banner').classList.add('hidden');
    flushOfflineQueue();
  });
  window.addEventListener('offline', () => {
    $('#offline-banner').classList.remove('hidden');
  });
  if (!navigator.onLine) $('#offline-banner').classList.remove('hidden');

  state.config = await api('/api/config');
  state.helpPoints = state.config.helpPoints || [];
  state.nearestHelp = state.helpPoints.slice(0, 3);
  state.communityNearestHelp = state.helpPoints.slice(0, 3);
  state.reportDraftCoords = { lat: state.config.demoCenter.lat, lng: state.config.demoCenter.lng };

  $('#preset-route-select').innerHTML =
    '<option value="">Quick Demo Routes…</option>' +
    state.config.presetRoutes.map((r) => `<option value="${r.id}">${escapeHtml(r.name)}</option>`).join('');

  populateVoicePhrases('en');
  updateClockPreview();
  await loadReports();
  await refreshMe();
  await initMaps();

  renderNearestHelpSet(
    state.nearestHelp,
    '#travel-nearest-spotlight',
    '#nearest-help-list',
    state.travelMap
  );
  await updateCommunityNearestHelp(state.config.demoCenter.lat, state.config.demoCenter.lng);

  if (window.location.pathname.startsWith('/track/')) {
    const token = window.location.pathname.split('/track/')[1];
    if (token) {
      $('#portal-token-input').value = token;
      switchView('portal');
      loadPortalTrip(token);
    }
  }

  setInterval(updateCountdowns, 1000);
  startLivePolling();
  bindAllEvents();
}

function bindAllEvents() {
  // Navigation
  $$('[data-view]').forEach((el) => {
    el.addEventListener('click', () => switchView(el.dataset.view));
  });
  $$('[data-close-modal]').forEach((el) => {
    el.addEventListener('click', () => closeModal(el.dataset.closeModal));
  });

  // Auth
  $('#btn-auth-trigger').addEventListener('click', async () => {
    if (state.user) {
      await api('/api/auth/logout', { method: 'POST', body: '{}' });
      state.user = null;
      state.activeTrip = null;
      state.latestTrip = null;
      toast('Signed out.');
      await refreshMe();
    } else {
      openAuthModal('login');
    }
  });
  $('#tab-login').addEventListener('click', () => setAuthMode('login'));
  $('#tab-signup').addEventListener('click', () => setAuthMode('signup'));
  $('#btn-refresh-captcha').addEventListener('click', loadCaptcha);
  $('#btn-hero-demo').addEventListener('click', handleDemoLogin);
  $('#btn-modal-demo-login').addEventListener('click', handleDemoLogin);

  $('#auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#auth-error-msg').classList.add('hidden');
    const payload = {
      email: $('#auth-email').value.trim(),
      password: $('#auth-password').value,
      captchaId: state.captchaId,
      captchaAnswer: $('#auth-captcha-answer').value.trim()
    };
    if (state.authMode === 'signup') {
      payload.name = $('#auth-name').value.trim();
      payload.normalPin = $('#auth-normal-pin').value.trim();
      payload.duressPin = $('#auth-duress-pin').value.trim();
    }
    try {
      const endpoint = state.authMode === 'login' ? '/api/auth/login' : '/api/auth/signup';
      await api(endpoint, { method: 'POST', body: JSON.stringify(payload) });
      closeModal('auth-modal');
      toast(state.authMode === 'login' ? 'Welcome back!' : 'Account created safely!');
      await refreshMe();
    } catch (err) {
      $('#auth-error-msg').textContent = err.message;
      $('#auth-error-msg').classList.remove('hidden');
      loadCaptcha();
    }
  });

  // Google Maps Key Modal
  $('#btn-maps-key').addEventListener('click', () => {
    $('#input-google-maps-key').value = getActiveMapsKey();
    openModal('maps-key-modal');
  });
  $('#btn-save-maps-key').addEventListener('click', async () => {
    const key = $('#input-google-maps-key').value.trim();
    localStorage.setItem(MAPS_KEY_STORAGE, key);
    closeModal('maps-key-modal');
    await initMaps();
    toast(key ? 'Google Maps API key applied!' : 'Switched to OpenStreetMap fallback.');
  });
  $('#btn-clear-maps-key').addEventListener('click', async () => {
    localStorage.removeItem(MAPS_KEY_STORAGE);
    closeModal('maps-key-modal');
    await initMaps();
    toast('OpenStreetMap fallback active.');
  });

  // Disguise, Fake Call, Offline Card
  $('#btn-open-disguise').addEventListener('click', () => calculator.open());
  $('#btn-travel-disguise').addEventListener('click', () => calculator.open());
  $('#btn-home-fakecall').addEventListener('click', startFakeCall);
  $('#btn-travel-fakecall').addEventListener('click', startFakeCall);
  $('#btn-fakecall-answer').addEventListener('click', answerFakeCall);
  $('#btn-fakecall-decline').addEventListener('click', endFakeCall);
  $('#btn-home-offline-card').addEventListener('click', openOfflineSafetyCard);
  $('#btn-open-offline-card').addEventListener('click', openOfflineSafetyCard);

  // PIN Modal (supports Enter key and button click)
  $('#pin-modal-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (state.pinResolver) {
      const val = $('#pin-modal-input').value.trim();
      const fn = state.pinResolver;
      state.pinResolver = null;
      closeModal('pin-modal');
      fn(val);
    }
  });

  // Travel Planner Controls
  $('#preset-route-select').addEventListener('change', (e) => {
    const route = state.config.presetRoutes.find((r) => r.id === e.target.value);
    if (!route) return;
    state.origin = { ...route.origin };
    state.destination = { ...route.destination };
    $('#trip-origin-input').value = route.origin.name;
    $('#trip-dest-input').value = route.destination.name;
    $('#trip-eta-min').value = String(route.suggestedMin);
    updateClockPreview();
    evaluatePlannedRoute();
    renderTravelMapLayers();
  });

  $('#trip-origin-input').addEventListener('change', (e) => {
    const resolved = resolveTypedPlace(e.target.value, state.origin);
    if (resolved) {
      state.origin = resolved;
      evaluatePlannedRoute();
      renderTravelMapLayers();
    }
  });

  $('#trip-dest-input').addEventListener('change', (e) => {
    const resolved = resolveTypedPlace(e.target.value, state.destination);
    if (resolved) {
      state.destination = resolved;
      evaluatePlannedRoute();
      renderTravelMapLayers();
    }
  });

  $('#btn-pick-origin').addEventListener('click', (e) => {
    state.mapPickMode = 'origin';
    $$('.map-pick-bar .btn-chip').forEach((b) => b.classList.remove('active'));
    e.target.classList.add('active');
    toast('Click anywhere on the map to set Origin.');
  });
  $('#btn-pick-dest').addEventListener('click', (e) => {
    state.mapPickMode = 'dest';
    $$('.map-pick-bar .btn-chip').forEach((b) => b.classList.remove('active'));
    e.target.classList.add('active');
    toast('Click anywhere on the map to set Destination.');
  });
  $('#btn-use-my-loc').addEventListener('click', () => {
    if (!navigator.geolocation) return toast('Geolocation unavailable.', 'warn');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        state.origin = { name: 'Current GPS Location', lat: pos.coords.latitude, lng: pos.coords.longitude };
        $('#trip-origin-input').value = state.origin.name;
        evaluatePlannedRoute();
        renderTravelMapLayers();
      },
      () => toast('Location permission denied — use Demo Route or click map.', 'warn')
    );
  });

  $('#trip-eta-min').addEventListener('input', updateClockPreview);
  $('#trip-eta-clock').addEventListener('change', (e) => {
    if (!e.target.value) return;
    const [hh, mm] = e.target.value.split(':').map(Number);
    const target = new Date();
    target.setHours(hh, mm, 0, 0);
    if (target.getTime() <= Date.now()) target.setDate(target.getDate() + 1);
    const diffMin = Math.max(2, Math.round((target.getTime() - Date.now()) / 60000));
    $('#trip-eta-min').value = String(diffMin);
    updateClockPreview();
  });

  $$('#trip-preset-pills .preset-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('#trip-preset-pills .preset-pill').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.selectedPreset = btn.dataset.preset;
      const isCustom = state.selectedPreset === 'custom';
      $('#custom-timing-row').classList.toggle('hidden', !isCustom);
      if (!isCustom) {
        state.firstDelayMin = Number(btn.dataset.first);
        state.allDelayMin = Number(btn.dataset.all);
      } else {
        state.firstDelayMin = Number($('#trip-first-delay').value || 10);
        state.allDelayMin = Math.max(state.firstDelayMin + 2, Number($('#trip-all-delay').value || 20));
      }
      updateClockPreview();
    });
  });

  $('#trip-first-delay').addEventListener('input', () => {
    state.firstDelayMin = Math.max(2, Math.min(60, Number($('#trip-first-delay').value || 10)));
    if (state.allDelayMin <= state.firstDelayMin) {
      state.allDelayMin = state.firstDelayMin + 2;
      $('#trip-all-delay').value = String(state.allDelayMin);
    }
    updateClockPreview();
  });
  $('#trip-all-delay').addEventListener('input', () => {
    state.allDelayMin = Math.max(state.firstDelayMin + 1, Number($('#trip-all-delay').value || 20));
    updateClockPreview();
  });

  $('#trip-voice-lang').addEventListener('change', (e) => populateVoicePhrases(e.target.value));

  $('#trip-photo').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      state.photoDataUrl = String(reader.result);
    };
    reader.readAsDataURL(file);
  });

  $('#btn-start-trip').addEventListener('click', async () => {
    if (!state.user) {
      openAuthModal('login');
      return toast('Sign in (or use Demo Account) to start a server-backed journey.', 'warn');
    }
    const typedOrigin = resolveTypedPlace($('#trip-origin-input').value, state.origin);
    const typedDest = resolveTypedPlace($('#trip-dest-input').value, state.destination);
    if (typedOrigin) state.origin = typedOrigin;
    if (typedDest) state.destination = typedDest;

    if (!state.origin || !state.destination) {
      const fallback = state.config.presetRoutes[0];
      state.origin = state.origin || { ...fallback.origin };
      state.destination = state.destination || { ...fallback.destination };
      $('#trip-origin-input').value = state.origin.name;
      $('#trip-dest-input').value = state.destination.name;
    }

    try {
      const vc = getSelectedVoiceConfig();
      await api('/api/profile/settings', {
        method: 'PUT',
        body: JSON.stringify({
          voiceConfig: {
            language: vc.language,
            phraseId: $('#trip-voice-phrase').value,
            customPhrase: $('#trip-voice-custom').value.trim()
          }
        })
      });

      const res = await api('/api/trips', {
        method: 'POST',
        body: JSON.stringify({
          origin: state.origin,
          destination: state.destination,
          etaMinutes: Number($('#trip-eta-min').value || 20),
          firstDelayMin: state.firstDelayMin,
          allDelayMin: state.allDelayMin,
          vehiclePlate: $('#trip-plate').value.trim(),
          photoDataUrl: state.photoDataUrl,
          batteryPct: state.batteryPct
        })
      });
      state.activeTrip = res.trip;
      state.latestTrip = res.trip;
      state.nearestHelp = res.nearestHelp || state.nearestHelp;
      state.demoStepProgress = 0;
      renderNearestHelpSet(
        state.nearestHelp,
        '#travel-nearest-spotlight',
        '#nearest-help-list',
        state.travelMap
      );
      renderActiveTripUI();
      renderHomeSummary();
      toast('Protected journey started! Server timer active.');
    } catch (err) {
      toast(err.message, 'danger');
    }
  });

  // Active Trip Actions
  $('#btn-toggle-voice').addEventListener('click', () => {
    const active = voiceController.toggle();
    $('#btn-toggle-voice').textContent = active ? 'Stop Mic' : 'Start Mic';
  });

  $('#btn-voice-demo').addEventListener('click', () => {
    const vc = getSelectedVoiceConfig();
    const ok = voiceController.speakDemo(vc.speechLang, vc.phraseText);
    toast(ok ? `Speaking voice demo (${vc.language.toUpperCase()}): "${vc.phraseText}"` : 'Speech synthesis unavailable in this browser.');
  });

  $('#btn-simulate-phrase').addEventListener('click', async () => {
    const vc = getSelectedVoiceConfig();
    if (!state.activeTrip) return;
    await api(`/api/trips/${state.activeTrip.id}/sos`, {
      method: 'POST',
      body: JSON.stringify({ source: 'voice', phraseUsed: vc.phraseText })
    });
    toast(`Simulated Voice SOS ("${vc.phraseText}") — all 3 contacts alerted!`, 'danger');
    await refreshMe();
  });

  // Press-and-hold SOS (1.5s)
  let holdTimer = null;
  let holdStart = 0;
  const startHold = () => {
    if (!state.activeTrip) return;
    holdStart = Date.now();
    holdTimer = setInterval(async () => {
      const pct = Math.min(100, ((Date.now() - holdStart) / 1500) * 100);
      $('#sos-hold-progress').style.width = `${pct}%`;
      if (pct >= 100) {
        clearInterval(holdTimer);
        holdTimer = null;
        $('#sos-hold-progress').style.width = '0%';
        await api(`/api/trips/${state.activeTrip.id}/sos`, { method: 'POST', body: JSON.stringify({ source: 'manual' }) });
        toast('EMERGENCY SOS SENT to all 3 contacts!', 'danger');
        await refreshMe();
      }
    }, 40);
  };
  const cancelHold = () => {
    if (holdTimer) {
      clearInterval(holdTimer);
      holdTimer = null;
    }
    $('#sos-hold-progress').style.width = '0%';
  };
  $('#btn-hold-sos').addEventListener('pointerdown', startHold);
  $('#btn-hold-sos').addEventListener('pointerup', cancelHold);
  $('#btn-hold-sos').addEventListener('pointerleave', cancelHold);

  $('#btn-arrived-safe').addEventListener('click', async () => {
    if (!state.activeTrip) return;
    const isLate = Date.now() > state.activeTrip.etaAt || state.activeTrip.escalationStage > 0;
    let pin = null;
    if (isLate) {
      pin = await promptForPin('Late Check-In Verification', 'Enter your Normal PIN to confirm you are safe and send an All-Clear.');
      if (!pin) return;
    }
    if (!navigator.onLine) {
      queueOfflineAction(`/api/trips/${state.activeTrip.id}/checkin`, 'POST', { pin });
      toast('Offline: Check-in queued and will sync automatically when back online.', 'warn');
      return;
    }
    try {
      const res = await api(`/api/trips/${state.activeTrip.id}/checkin`, {
        method: 'POST',
        body: JSON.stringify({ pin })
      });
      if (res.decoyWipe) {
        state.activeTrip = null;
        calculator.open();
        return;
      }
      toast(res.allClearAlert ? 'Checked in safely! All-Clear sent to contacts.' : 'Checked in safely — journey complete.');
      await refreshMe();
    } catch (err) {
      toast(err.message, 'danger');
    }
  });

  $('#btn-add-time').addEventListener('click', async () => {
    if (!state.activeTrip) return;
    const pin = await promptForPin('Add 10 Minutes', 'Enter your Normal PIN to extend your arrival timer.');
    if (!pin) return;
    try {
      const res = await api(`/api/trips/${state.activeTrip.id}/extend`, {
        method: 'POST',
        body: JSON.stringify({ pin, addMinutes: 10 })
      });
      state.activeTrip = res.trip;
      renderActiveTripUI();
      toast('Added 10 minutes to your check-in timer.');
    } catch (err) {
      toast(err.message, 'danger');
    }
  });

  $('#btn-wipe-trip').addEventListener('click', async () => {
    if (!state.activeTrip) return;
    await api(`/api/trips/${state.activeTrip.id}/wipe`, { method: 'POST', body: '{}' });
    toast('Stopped sharing and deleted active trip data.');
    await refreshMe();
  });

  // Demo Simulator Buttons
  $('#btn-demo-step').addEventListener('click', async () => {
    if (!state.activeTrip) return;
    state.demoStepProgress = Math.min(1, state.demoStepProgress + 0.25);
    const o = state.activeTrip.origin;
    const d = state.activeTrip.destination;
    const lat = o.lat + (d.lat - o.lat) * state.demoStepProgress;
    const lng = o.lng + (d.lng - o.lng) * state.demoStepProgress;
    const res = await api(`/api/trips/${state.activeTrip.id}/location`, {
      method: 'POST',
      body: JSON.stringify({ lat, lng, batteryPct: state.batteryPct })
    });
    state.activeTrip = res.trip;
    state.nearestHelp = res.nearestHelp || state.nearestHelp;
    renderNearestHelpSet(
      state.nearestHelp,
      '#travel-nearest-spotlight',
      '#nearest-help-list',
      state.travelMap
    );
    renderActiveTripUI();
    toast(`Simulated GPS progress (${Math.round(state.demoStepProgress * 100)}%).`);
  });

  $('#btn-demo-drift').addEventListener('click', async () => {
    if (!state.activeTrip) return;
    const o = state.activeTrip.origin;
    await api(`/api/trips/${state.activeTrip.id}/demo-fast-forward`, { method: 'POST', body: JSON.stringify({ minutes: 18 }) });
    const res = await api(`/api/trips/${state.activeTrip.id}/location`, {
      method: 'POST',
      body: JSON.stringify({ lat: o.lat + 0.0085, lng: o.lng + 0.0085, batteryPct: state.batteryPct })
    });
    state.activeTrip = res.trip;
    renderActiveTripUI();
    toast('Simulated off-route drift + stopping short signals.', 'warn');
  });

  $('#btn-demo-battery15').addEventListener('click', async () => {
    if (!state.activeTrip) return;
    state.batteryPct = 14;
    const loc = state.activeTrip.lastLocation;
    const res = await api(`/api/trips/${state.activeTrip.id}/location`, {
      method: 'POST',
      body: JSON.stringify({ lat: loc.lat, lng: loc.lng, batteryPct: 14 })
    });
    state.activeTrip = res.trip;
    renderActiveTripUI();
    toast('Simulated 14% battery — contacts received last location alert!', 'warn');
  });

  $('#btn-demo-ff10').addEventListener('click', async () => {
    if (!state.activeTrip) return;
    const res = await api(`/api/trips/${state.activeTrip.id}/demo-fast-forward`, {
      method: 'POST',
      body: JSON.stringify({ minutes: 10 })
    });
    state.activeTrip = res.trip;
    await refreshMe();
    toast('Fast-forwarded trip timer by 10 minutes.');
  });

  // Community & Safe Spots Controls
  $('#tab-mode-report').addEventListener('click', () => {
    $('#tab-mode-report').classList.add('active');
    $('#tab-mode-safespot').classList.remove('active');
    $('#report-form').classList.remove('hidden');
    $('#safespot-form').classList.add('hidden');
  });
  $('#tab-mode-safespot').addEventListener('click', () => {
    $('#tab-mode-safespot').classList.add('active');
    $('#tab-mode-report').classList.remove('active');
    $('#safespot-form').classList.remove('hidden');
    $('#report-form').classList.add('hidden');
  });

  $('#btn-community-gps').addEventListener('click', () => {
    if (!navigator.geolocation) return toast('Geolocation unavailable — click on the map instead.', 'warn');
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const coords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        state.reportDraftCoords = coords;
        $('#rep-coords-label').textContent = `GPS: ${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)}`;
        await updateCommunityNearestHelp(coords.lat, coords.lng);
        if (state.communityMap) state.communityMap.panTo(coords.lat, coords.lng, 14);
        renderCommunityMapLayers();
        toast('Updated Nearest Help Spot to your GPS location.');
      },
      () => toast('Location permission denied — click any road on the map.', 'warn')
    );
  });

  $('#btn-pick-report-loc').addEventListener('click', () => {
    toast('Click anywhere on the Community Map to set the pin.');
  });
  $('#rep-filter-category').addEventListener('change', loadReports);
  $('#toggle-heatmap').addEventListener('change', renderCommunityMapLayers);
  $('#toggle-admin-mode').addEventListener('change', renderCommunityReportsList);

  $('#report-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.user) {
      openAuthModal('login');
      return toast('Sign in to post an anonymous report.', 'warn');
    }
    try {
      await api('/api/reports', {
        method: 'POST',
        body: JSON.stringify({
          category: $('#rep-category').value,
          severity: $('#rep-severity').value,
          title: $('#rep-title').value.trim(),
          description: $('#rep-desc').value.trim(),
          lat: state.reportDraftCoords.lat,
          lng: state.reportDraftCoords.lng
        })
      });
      $('#rep-title').value = '';
      $('#rep-desc').value = '';
      toast('Anonymous report published to community map.');
      await loadReports();
    } catch (err) {
      toast(err.message, 'danger');
    }
  });

  $('#safespot-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.user) {
      openAuthModal('login');
      return toast('Sign in to add a 24h safe spot.', 'warn');
    }
    try {
      const res = await api('/api/help-points', {
        method: 'POST',
        body: JSON.stringify({
          type: $('#ss-type').value,
          hours: $('#ss-hours').value.trim(),
          name: $('#ss-name').value.trim(),
          note: $('#ss-note').value.trim(),
          lat: state.reportDraftCoords.lat,
          lng: state.reportDraftCoords.lng
        })
      });
      state.helpPoints = res.helpPoints;
      $('#ss-name').value = '';
      $('#ss-note').value = '';
      toast('24h Safe Spot added to the map!');
      await updateCommunityNearestHelp(state.reportDraftCoords.lat, state.reportDraftCoords.lng);
      renderCommunityMapLayers();
    } catch (err) {
      toast(err.message, 'danger');
    }
  });

  // Setup: Contacts, PINs, Privacy
  $('#btn-save-contacts').addEventListener('click', async () => {
    if (!state.user) return openAuthModal('login');
    const contacts = $$('.contact-card-edit')
      .map((card, idx) => ({
        name: card.querySelector('.c-name').value.trim(),
        relation: card.querySelector('.c-rel').value.trim(),
        email: card.querySelector('.c-email').value.trim(),
        phone: card.querySelector('.c-phone').value.trim(),
        isPrimary: idx === 0
      }))
      .filter((c) => c.name && (c.email || c.phone));
    try {
      const res = await api('/api/profile/contacts', { method: 'PUT', body: JSON.stringify({ contacts }) });
      state.user = res.user;
      renderContactsEditor();
      renderHomeSummary();
      saveOfflineCardSnapshot();
      toast('Emergency contacts saved.');
    } catch (err) {
      toast(err.message, 'danger');
    }
  });

  $('#pins-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.user) return openAuthModal('login');
    try {
      const res = await api('/api/profile/pins', {
        method: 'PUT',
        body: JSON.stringify({
          normalPin: $('#setup-normal-pin').value.trim(),
          duressPin: $('#setup-duress-pin').value.trim()
        })
      });
      state.user = res.user;
      $('#setup-normal-pin').value = '';
      $('#setup-duress-pin').value = '';
      renderHomeSummary();
      toast('Normal & Duress PINs updated.');
    } catch (err) {
      toast(err.message, 'danger');
    }
  });

  $('#btn-save-privacy').addEventListener('click', async () => {
    if (!state.user) return openAuthModal('login');
    try {
      const res = await api('/api/profile/settings', {
        method: 'PUT',
        body: JSON.stringify({
          privacy: {
            locationPrecision: $('#priv-precision').value,
            autoDeleteDays: Number($('#priv-retention').value),
            anonymousCommunity: $('#priv-anon-community').checked
          }
        })
      });
      state.user = res.user;
      toast('Privacy preferences saved.');
    } catch (err) {
      toast(err.message, 'danger');
    }
  });

  $('#btn-wipe-all-trips').addEventListener('click', async () => {
    if (!state.user) return openAuthModal('login');
    await api('/api/profile/data', { method: 'DELETE' });
    toast('All trips and alert logs wiped.');
    await refreshMe();
  });

  $('#btn-delete-account').addEventListener('click', async () => {
    if (!state.user) return openAuthModal('login');
    const res = await api('/api/profile/data?account=true', { method: 'DELETE' });
    toast(res.accountDeleted ? 'Account and all data permanently deleted.' : 'Demo account data cleared.');
    await refreshMe();
  });

  // Portal
  $('#btn-load-portal-token').addEventListener('click', () => {
    loadPortalTrip($('#portal-token-input').value.trim());
  });
  $('#btn-refresh-alerts').addEventListener('click', loadAlertsInbox);
}

init().catch((err) => {
  toast(`Initialization error: ${err.message}`, 'danger');
});
