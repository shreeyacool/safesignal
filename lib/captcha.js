'use strict';

const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TTL_MS = 5 * 60 * 1000;

class CaptchaService {
  constructor() {
    this.challenges = new Map();
  }

  cleanup() {
    const now = Date.now();
    for (const [id, entry] of this.challenges.entries()) {
      if (entry.expiresAt <= now) this.challenges.delete(id);
    }
  }

  createChallenge() {
    this.cleanup();
    let code = '';
    for (let i = 0; i < 5; i++) {
      code += ALPHABET[crypto.randomInt(0, ALPHABET.length)];
    }
    const id = crypto.randomUUID();
    const answerHash = crypto.createHash('sha256').update(code).digest('hex');
    this.challenges.set(id, {
      answerHash,
      expiresAt: Date.now() + TTL_MS
    });

    return {
      id,
      svg: this.renderSvg(code),
      expiresAt: Date.now() + TTL_MS
    };
  }

  verify(id, answer) {
    this.cleanup();
    if (!id || !answer) return false;
    const entry = this.challenges.get(id);
    if (!entry) return false;
    // Consume immediately (one-time use)
    this.challenges.delete(id);
    if (entry.expiresAt < Date.now()) return false;
    const normalized = String(answer).trim().toUpperCase().replace(/\s+/g, '');
    const hash = crypto.createHash('sha256').update(normalized).digest('hex');
    return crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(entry.answerHash));
  }

  renderSvg(code) {
    const width = 188;
    const height = 56;
    const lines = [];
    for (let i = 0; i < 5; i++) {
      const x1 = crypto.randomInt(0, 40);
      const y1 = crypto.randomInt(6, height - 6);
      const cx = crypto.randomInt(60, 130);
      const cy = crypto.randomInt(4, height - 4);
      const x2 = crypto.randomInt(width - 40, width);
      const y2 = crypto.randomInt(6, height - 6);
      const stroke = i % 2 === 0 ? '#8CA894' : '#B7C9BC';
      lines.push(`<path d="M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}" fill="none" stroke="${stroke}" stroke-width="1.4" opacity="0.75"/>`);
    }

    const dots = [];
    for (let i = 0; i < 24; i++) {
      const cx = crypto.randomInt(6, width - 6);
      const cy = crypto.randomInt(6, height - 6);
      const r = crypto.randomInt(1, 3);
      dots.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="#5F7E68" opacity="0.35"/>`);
    }

    const chars = code.split('').map((ch, idx) => {
      const x = 22 + idx * 32 + crypto.randomInt(-3, 4);
      const y = 36 + crypto.randomInt(-4, 5);
      const rot = crypto.randomInt(-18, 19);
      const palette = ['#1E3327', '#2D4A39', '#3D5A47', '#243C2E'];
      const fill = palette[idx % palette.length];
      return `<text x="${x}" y="${y}" transform="rotate(${rot} ${x} ${y})" font-family="monospace" font-size="26" font-weight="700" fill="${fill}" letter-spacing="1">${ch}</text>`;
    });

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Security verification challenge">
      <rect width="${width}" height="${height}" rx="10" fill="#EBF2EC"/>
      ${lines.join('')}
      ${dots.join('')}
      ${chars.join('')}
    </svg>`;
  }
}

module.exports = { CaptchaService };
