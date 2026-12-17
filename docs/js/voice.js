'use strict';

export class VoiceSosController {
  constructor({ onPhraseDetected, onStatus }) {
    this.onPhraseDetected = onPhraseDetected;
    this.onStatus = onStatus;
    this.recognition = null;
    this.listening = false;
    this.config = {
      speechLang: 'en-IN',
      targetPhrases: ['did i leave the stove on']
    };
  }

  setConfig({ speechLang, phraseText, romanized }) {
    const targets = [phraseText, romanized]
      .filter(Boolean)
      .map((s) => this.normalize(s));
    this.config = {
      speechLang: speechLang || 'en-IN',
      targetPhrases: targets
    };
  }

  normalize(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  matchesTarget(transcript) {
    const norm = this.normalize(transcript);
    if (!norm) return false;
    return this.config.targetPhrases.some((target) => {
      if (!target) return false;
      if (norm.includes(target)) return true;
      // Match at least 70% of words for noisy environments
      const words = target.split(' ').filter((w) => w.length > 2);
      if (words.length >= 3) {
        const hits = words.filter((w) => norm.includes(w)).length;
        return hits / words.length >= 0.7;
      }
      return false;
    });
  }

  isSupported() {
    return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  toggle() {
    if (this.listening) {
      this.stop();
      return false;
    }
    return this.start();
  }

  start() {
    const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Rec) {
      this.onStatus('Speech recognition unavailable in this browser — use "Simulate Phrase" for demo.');
      return false;
    }

    this.recognition = new Rec();
    this.recognition.lang = this.config.speechLang;
    this.recognition.continuous = true;
    this.recognition.interimResults = true;

    this.recognition.onstart = () => {
      this.listening = true;
      this.onStatus(`Listening (${this.config.speechLang})… speak your phrase naturally`);
    };

    this.recognition.onresult = (event) => {
      let latest = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        latest += ' ' + event.results[i][0].transcript;
      }
      const trimmed = latest.trim();
      if (trimmed) {
        this.onStatus(`Heard: "${trimmed}"`);
        if (this.matchesTarget(trimmed)) {
          this.stop();
          this.onPhraseDetected(trimmed);
        }
      }
    };

    this.recognition.onerror = (err) => {
      this.listening = false;
      this.onStatus(`Mic error (${err.error}) — you can still use "Simulate Phrase".`);
    };

    this.recognition.onend = () => {
      this.listening = false;
    };

    try {
      this.recognition.start();
      return true;
    } catch {
      this.listening = false;
      this.onStatus('Could not access microphone — check permissions.');
      return false;
    }
  }

  stop() {
    this.listening = false;
    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch {
        // ignore
      }
      this.recognition = null;
    }
    this.onStatus('Mic idle');
  }

  speakDemo(langCode, phraseText) {
    if (!('speechSynthesis' in window)) return false;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(phraseText);
    utter.lang = langCode;
    const voices = window.speechSynthesis.getVoices();
    const match = voices.find((v) => v.lang.toLowerCase().startsWith(langCode.slice(0, 2).toLowerCase()));
    if (match) utter.voice = match;
    utter.rate = 0.95;
    window.speechSynthesis.speak(utter);
    return true;
  }
}
