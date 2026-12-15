'use strict';

const DEMO_CENTER = {
  lat: 18.5204,
  lng: 73.8567,
  label: 'Pune Central'
};

const VOICE_PHRASES = {
  en: {
    label: 'English',
    speechLang: 'en-IN',
    phrases: [
      { id: 'en_stove', text: 'Did I leave the stove on', hint: 'Sounds like a normal household reminder' },
      { id: 'en_umbrella', text: 'Blue umbrella weather', hint: 'Short, casual phrase for quick trigger' },
      { id: 'en_grocery', text: 'Check the grocery list', hint: 'Blends naturally into a phone call' },
      { id: 'en_parcel', text: 'Keep the green parcel outside', hint: 'Natural delivery instruction phrase' }
    ]
  },
  hi: {
    label: 'हिन्दी (Hindi)',
    speechLang: 'hi-IN',
    phrases: [
      { id: 'hi_gas', text: 'क्या मैंने गैस बंद की', romanized: 'kya maine gas band ki', hint: 'Sounds like asking about the kitchen stove' },
      { id: 'hi_chhata', text: 'नीला छाता मौसम', romanized: 'neela chhata mausam', hint: 'Unusual weather phrase unlikely in normal chat' },
      { id: 'hi_dawai', text: 'दवाई का समय हो गया', romanized: 'dawai ka samay ho gaya', hint: 'Blends into a casual family call' }
    ]
  },
  mr: {
    label: 'मराठी (Marathi)',
    speechLang: 'mr-IN',
    phrases: [
      { id: 'mr_gas', text: 'मी गॅस बंद केला का', romanized: 'mi gas band kela ka', hint: 'Sounds like an everyday home reminder' },
      { id: 'mr_chhatri', text: 'निळी छत्री हवामान', romanized: 'nili chhatri hawaman', hint: 'Distinct phrase easy to catch on mic' },
      { id: 'mr_yadi', text: 'किराणा यादी तपासा', romanized: 'kirana yadi tapasa', hint: 'Natural-sounding errand phrase' }
    ]
  }
};

// 24-hour safe spots & help points (medicals on dark roads, lit kiosks, hospitals, security booths)
const HELP_POINTS = [
  {
    id: 'hp-1',
    name: 'Apollo 24h Medical & Pharmacy (Canal Road)',
    type: '24h Medical',
    lat: 18.5253,
    lng: 73.8524,
    hours: 'Open 24 Hours',
    note: 'Brightly lit chemist counter right beside the dark canal stretch; staff & CCTV inside.'
  },
  {
    id: 'hp-2',
    name: 'Deccan Gymkhana 24x7 Safe Booth',
    type: 'Safe Spot',
    lat: 18.5162,
    lng: 73.8414,
    hours: 'Open 24 Hours',
    note: 'Well-lit public kiosk with security guard and seating.'
  },
  {
    id: 'hp-3',
    name: 'Ruby Hall 24h Emergency Medical Wing',
    type: '24h Hospital',
    lat: 18.5335,
    lng: 73.8772,
    hours: 'Open 24 Hours',
    note: 'Main emergency reception open all night with security at gate.'
  },
  {
    id: 'hp-4',
    name: 'Koregaon Park 24h Shell Station & Mart',
    type: '24h Safe Spot',
    lat: 18.5362,
    lng: 73.8939,
    hours: 'Open 24 Hours',
    note: 'Floodlit forecourt, open convenience store, and active night attendants.'
  },
  {
    id: 'hp-5',
    name: 'Pune Station Lit Help Desk & MedCare',
    type: '24h Medical',
    lat: 18.5289,
    lng: 73.8744,
    hours: 'Open 24 Hours',
    note: '24-hour pharmacy and staffed transit help counter.'
  },
  {
    id: 'hp-6',
    name: 'Kothrud Metro Security Kiosk & MedPlus',
    type: 'Safe Spot',
    lat: 18.5074,
    lng: 73.8077,
    hours: '05:30 - 23:30',
    note: 'Lit plaza with metro security personnel and late-night medical shop.'
  }
];

const PRESET_ROUTES = [
  {
    id: 'route-fc-kp',
    name: 'FC Road → Koregaon Park',
    origin: { name: 'Fergusson College Road, Pune', lat: 18.5226, lng: 73.8412 },
    destination: { name: 'Koregaon Park Lane 5, Pune', lat: 18.5365, lng: 73.8936 },
    suggestedMin: 22
  },
  {
    id: 'route-shivaji-kothrud',
    name: 'Shivajinagar → Kothrud Stand',
    origin: { name: 'Shivajinagar Bus Stand, Pune', lat: 18.5314, lng: 73.8446 },
    destination: { name: 'Kothrud Depot, Pune', lat: 18.5065, lng: 73.8091 },
    suggestedMin: 25
  },
  {
    id: 'route-station-camp',
    name: 'Pune Junction → MG Road Camp',
    origin: { name: 'Pune Railway Station', lat: 18.5289, lng: 73.8744 },
    destination: { name: 'MG Road, Camp, Pune', lat: 18.5138, lng: 73.8794 },
    suggestedMin: 15
  }
];

function createSeedReports(now = Date.now()) {
  const hour = 3600 * 1000;
  return [
    {
      id: 'rep-1',
      category: 'Dark Street',
      title: 'Streetlights out along canal footpath',
      description: 'Three consecutive poles unlit near the bend after 8 PM; Apollo 24h Medical is 120m ahead on the main road.',
      lat: 18.5248,
      lng: 73.8511,
      severity: 'medium',
      status: 'verified',
      verifiedBy: 'Campus Safety Volunteer',
      sameHereCount: 7,
      clearVotes: 0,
      createdAt: now - 3 * hour,
      expiresAt: now + 36 * hour
    },
    {
      id: 'rep-2',
      category: 'Cab / Auto Concern',
      title: 'Refusal to use meter & detour attempt near junction',
      description: 'Multiple commuters reported drivers insisting on taking unlit back-lane shortcut instead of main arterial road.',
      lat: 18.5295,
      lng: 73.8682,
      severity: 'high',
      status: 'verified',
      verifiedBy: 'Community Liaison',
      sameHereCount: 11,
      clearVotes: 1,
      createdAt: now - 2 * hour,
      expiresAt: now + 24 * hour
    },
    {
      id: 'rep-3',
      category: 'Unsafe Area',
      title: 'Aggressive loitering outside closed plaza',
      description: 'Poor visibility around parked tempo trucks near late-night bus stop.',
      lat: 18.5326,
      lng: 73.8841,
      severity: 'high',
      status: 'unverified',
      verifiedBy: null,
      sameHereCount: 3,
      clearVotes: 0,
      createdAt: now - 1.5 * hour,
      expiresAt: now + 20 * hour
    },
    {
      id: 'rep-4',
      category: 'Infrastructure',
      title: 'Broken sidewalk & flooded underpass',
      description: 'Pedestrians forced onto main carriageway because of waterlogging.',
      lat: 18.5142,
      lng: 73.8295,
      severity: 'low',
      status: 'unverified',
      verifiedBy: null,
      sameHereCount: 2,
      clearVotes: 1,
      createdAt: now - 6 * hour,
      expiresAt: now + 30 * hour
    },
    {
      id: 'rep-5',
      category: 'Verified Safe Corridor',
      title: 'Well-lit evening corridor on JM Road',
      description: 'Open pharmacies, bright streetlights, and steady foot traffic confirmed by evening walkers.',
      lat: 18.5215,
      lng: 73.8479,
      severity: 'low',
      status: 'verified',
      verifiedBy: 'Local Civic Patrol',
      sameHereCount: 14,
      clearVotes: 4,
      createdAt: now - 5 * hour,
      expiresAt: now + 72 * hour
    },
    {
      id: 'rep-6',
      category: 'Dark Street',
      title: 'Dim lighting behind college back gate',
      description: 'Previously dark stretch; temporary LED floodlights installed last evening.',
      lat: 18.5188,
      lng: 73.8382,
      severity: 'low',
      status: 'cleared',
      verifiedBy: 'Municipal Crew',
      sameHereCount: 4,
      clearVotes: 6,
      createdAt: now - 14 * hour,
      expiresAt: now + 12 * hour
    }
  ];
}

module.exports = {
  DEMO_CENTER,
  VOICE_PHRASES,
  HELP_POINTS,
  PRESET_ROUTES,
  createSeedReports
};
