'use strict';

const crypto = require('crypto');

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function pointToSegmentKm(pLat, pLng, aLat, aLng, bLat, bLng) {
  const dx = bLng - aLng;
  const dy = bLat - aLat;
  if (dx === 0 && dy === 0) return haversineKm(pLat, pLng, aLat, aLng);
  const t = Math.max(0, Math.min(1, ((pLng - aLng) * dx + (pLat - aLat) * dy) / (dx * dx + dy * dy)));
  const projLat = aLat + t * dy;
  const projLng = aLng + t * dx;
  return haversineKm(pLat, pLng, projLat, projLng);
}

function findNearestHelpPoints(lat, lng, helpPoints, limit = 3) {
  return (helpPoints || [])
    .map((hp) => {
      const distKm = haversineKm(lat, lng, hp.lat, hp.lng);
      return {
        ...hp,
        distanceKm: Number(distKm.toFixed(2)),
        distanceLabel: distKm < 1 ? `${Math.round(distKm * 1000)} m` : `${distKm.toFixed(1)} km`
      };
    })
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, limit);
}

function evaluateRouteSafety(origin, destination, reports, now = Date.now()) {
  if (!origin || !destination) {
    return {
      label: 'Not enough data',
      tone: 'neutral',
      riskScore: 0,
      nearbyReports: [],
      summary: 'Select both an origin and destination to evaluate corridor reports.'
    };
  }

  const active = (reports || []).filter((r) => (!r.expiresAt || r.expiresAt > now) && r.status !== 'cleared');
  const corridorRadiusKm = 1.4;
  const routeLenKm = haversineKm(origin.lat, origin.lng, destination.lat, destination.lng);

  // Reports within 1.4 km of the route corridor
  const nearby = [];
  let weightedRisk = 0;
  let positiveCorridors = 0;

  for (const r of active) {
    const distKm = pointToSegmentKm(r.lat, r.lng, origin.lat, origin.lng, destination.lat, destination.lng);
    if (distKm <= corridorRadiusKm) {
      nearby.push({ ...r, distanceKm: Number(distKm.toFixed(2)) });
      if (r.category === 'Verified Safe Corridor') {
        positiveCorridors += 1;
        continue;
      }
      const sevWeight = r.severity === 'high' ? 32 : r.severity === 'medium' ? 18 : 8;
      const verBoost = r.status === 'verified' ? 1.3 : 0.9;
      const ageHours = Math.max(0.5, (now - r.createdAt) / 3600000);
      const decay = Math.max(0.4, 1 - ageHours / 48);
      weightedRisk += sevWeight * verBoost * decay + Math.min(12, (r.sameHereCount || 0) * 1.5);
    }
  }

  // If route is far from seeded area (> 25 km) and zero community coverage exists, be honest: Not enough data
  const anyReportsInRegion = active.some(
    (r) => haversineKm(origin.lat, origin.lng, r.lat, r.lng) <= 25 || haversineKm(destination.lat, destination.lng, r.lat, r.lng) <= 25
  );

  if (!anyReportsInRegion || (routeLenKm > 15 && nearby.length === 0)) {
    return {
      label: 'Not enough data',
      tone: 'neutral',
      riskScore: 15,
      routeDistanceKm: Number(routeLenKm.toFixed(2)),
      nearbyReports: [],
      summary: 'Limited recent community reports along this corridor. Stay on main lit roads and enable check-ins.'
    };
  }

  const normalizedScore = Math.max(0, Math.min(100, Math.round(weightedRisk - positiveCorridors * 10)));
  if (normalizedScore >= 35 || nearby.some((r) => r.severity === 'high' && r.category !== 'Verified Safe Corridor')) {
    return {
      label: 'Proceed with caution',
      tone: 'amber',
      riskScore: normalizedScore,
      routeDistanceKm: Number(routeLenKm.toFixed(2)),
      nearbyReports: nearby.sort((a, b) => a.distanceKm - b.distanceKm),
      summary: `${nearby.filter((r) => r.category !== 'Verified Safe Corridor').length} active incident report(s) near this corridor. Consider main arterial roads or share live tracking.`
    };
  }

  return {
    label: 'Fewer reports',
    tone: 'sage',
    riskScore: normalizedScore,
    routeDistanceKm: Number(routeLenKm.toFixed(2)),
    nearbyReports: nearby.sort((a, b) => a.distanceKm - b.distanceKm),
    summary: positiveCorridors > 0
      ? 'Verified safe corridor signals nearby with minimal negative incident reports.'
      : 'Low recent incident density along this corridor.'
  };
}

function createAlert(store, { user, trip, type, recipients, message, metadata = {} }) {
  const alert = {
    id: `al-${crypto.randomUUID().slice(0, 8)}`,
    userId: user.id,
    tripId: trip ? trip.id : null,
    type,
    recipients: (recipients || []).map((c) => ({
      id: c.id,
      name: c.name,
      email: c.email,
      phone: c.phone,
      isPrimary: Boolean(c.isPrimary)
    })),
    message,
    metadata,
    acknowledgedBy: null,
    createdAt: Date.now()
  };
  store.state.alerts.unshift(alert);
  if (store.state.alerts.length > 150) {
    store.state.alerts = store.state.alerts.slice(0, 150);
  }
  return alert;
}

function detectMovementSignals(trip, newLoc, safeZones = []) {
  const signals = [];
  if (!trip || !trip.origin || !trip.destination || !newLoc) return signals;

  const inSafeZone = safeZones.some(
    (sz) => haversineKm(newLoc.lat, newLoc.lng, sz.lat, sz.lng) * 1000 <= (sz.radiusM || 200)
  );
  if (inSafeZone) return signals;

  // 1. Route drift (> 0.5 km off origin-destination corridor)
  const driftKm = pointToSegmentKm(
    newLoc.lat,
    newLoc.lng,
    trip.origin.lat,
    trip.origin.lng,
    trip.destination.lat,
    trip.destination.lng
  );
  if (driftKm > 0.55) {
    signals.push({
      type: 'route_drift',
      detail: `Off planned corridor by ${(driftKm * 1000).toFixed(0)} m`
    });
  }

  // 2. Long stop (> 4 min within 35 m of previous anchor)
  if (trip.stationarySince && trip.stationaryAnchor) {
    const movedM = haversineKm(newLoc.lat, newLoc.lng, trip.stationaryAnchor.lat, trip.stationaryAnchor.lng) * 1000;
    const stoppedMin = (Date.now() - trip.stationarySince) / 60000;
    if (movedM < 35 && stoppedMin >= 4) {
      signals.push({
        type: 'long_stop',
        detail: `Stationary for ${Math.round(stoppedMin)} min away from destination`
      });
    }
  }

  // 3. Stopping short (near ETA but > 0.6 km away from destination)
  const distToDestKm = haversineKm(newLoc.lat, newLoc.lng, trip.destination.lat, trip.destination.lng);
  if (Date.now() >= trip.etaAt - 2 * 60000 && distToDestKm > 0.6) {
    signals.push({
      type: 'stopping_short',
      detail: `Still ${distToDestKm.toFixed(1)} km from destination near arrival time`
    });
  }

  return signals;
}

function processEscalationTick(store, emitEvent) {
  const now = Date.now();
  let changed = false;

  for (const trip of store.state.trips) {
    if (trip.status !== 'active') continue;
    const user = store.state.users.find((u) => u.id === trip.userId);
    if (!user) continue;

    const contacts = user.contacts || [];
    const primaryContact = contacts.find((c) => c.isPrimary) || contacts[0];

    // Reminder: 5 minutes before ETA
    if (now >= trip.etaAt - 5 * 60000 && now < trip.etaAt && !trip.remindersSent.includes('pre_arrival')) {
      trip.remindersSent.push('pre_arrival');
      changed = true;
      emitEvent(user.id, 'reminder', {
        tripId: trip.id,
        kind: 'pre_arrival',
        message: '5 minutes until your estimated arrival. Ready to check in when you arrive.'
      });
    }

    // Reminder: At arrival
    if (now >= trip.etaAt && !trip.remindersSent.includes('arrival')) {
      trip.remindersSent.push('arrival');
      changed = true;
      emitEvent(user.id, 'reminder', {
        tripId: trip.id,
        kind: 'arrival',
        message: 'Arrival time reached. Tap "I Arrived Safely" or add time with your Normal PIN.'
      });
    }

    // Reminder: 2 minutes before first contact escalation
    if (
      trip.escalationStage === 0 &&
      now >= trip.firstAlertAt - 2 * 60000 &&
      now < trip.firstAlertAt &&
      !trip.remindersSent.includes('pre_escalate')
    ) {
      trip.remindersSent.push('pre_escalate');
      changed = true;
      emitEvent(user.id, 'reminder', {
        tripId: trip.id,
        kind: 'pre_escalate',
        message: 'Final check-in reminder: your first trusted contact will be asked to call you shortly.'
      });
    }

    // Stage 1: First delay -> Ask Contact 1 to call user
    if (trip.escalationStage === 0 && now >= trip.firstAlertAt) {
      trip.escalationStage = 1;
      changed = true;
      if (primaryContact) {
        const alert = createAlert(store, {
          user,
          trip,
          type: 'stage1',
          recipients: [primaryContact],
          message: `${user.name} missed their SafeSignal check-in (${trip.origin.name} → ${trip.destination.name}). Please call them now and confirm if they are OK.`,
          metadata: {
            shareToken: trip.shareToken,
            lastLocation: trip.lastLocation,
            batteryPct: trip.batteryPct
          }
        });
        emitEvent(user.id, 'alert', alert);
      }
    }

    // Stage 2: Second delay -> Alert all contacts unless Contact 1 already confirmed OK
    if (trip.escalationStage === 1 && trip.contact1Decision !== 'ok' && now >= trip.allAlertAt) {
      trip.escalationStage = 2;
      changed = true;
      if (contacts.length > 0) {
        const alert = createAlert(store, {
          user,
          trip,
          type: 'stage2',
          recipients: contacts,
          message: `URGENT ESCALATION: ${user.name} has still not checked in after ${trip.allDelayMin} min past arrival. All trusted contacts notified with last known search circle and trip details.`,
          metadata: {
            shareToken: trip.shareToken,
            lastLocation: trip.lastLocation,
            batteryPct: trip.batteryPct
          }
        });
        emitEvent(user.id, 'alert', alert);
      }
    }
  }

  if (changed) {
    store.save();
  }
}

module.exports = {
  haversineKm,
  pointToSegmentKm,
  findNearestHelpPoints,
  evaluateRouteSafety,
  createAlert,
  detectMovementSignals,
  processEscalationTick
};
