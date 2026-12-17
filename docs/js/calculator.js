'use strict';

export class CalculatorDisguise {
  constructor({ overlayEl, onVerifyPin, onUnlock, onDuressWipe }) {
    this.overlayEl = overlayEl;
    this.displayEl = overlayEl.querySelector('#calc-display');
    this.exprEl = overlayEl.querySelector('#calc-expression');
    this.decoyBanner = overlayEl.querySelector('#calc-decoy-banner');
    this.hintText = overlayEl.querySelector('#calc-hint-text');

    this.onVerifyPin = onVerifyPin;
    this.onUnlock = onUnlock;
    this.onDuressWipe = onDuressWipe;

    this.current = '0';
    this.prev = null;
    this.op = null;
    this.justEvaluated = false;

    this.bindEvents();
  }

  bindEvents() {
    this.overlayEl.querySelectorAll('.calc-key').forEach((btn) => {
      btn.addEventListener('click', () => this.handleKey(btn.dataset.key));
    });
    const hintBtn = this.overlayEl.querySelector('#btn-calc-hint');
    if (hintBtn) {
      hintBtn.addEventListener('click', () => {
        this.hintText.classList.toggle('hidden');
      });
    }
  }

  open() {
    this.reset();
    this.decoyBanner.classList.add('hidden');
    this.overlayEl.classList.remove('hidden');
  }

  close() {
    this.overlayEl.classList.add('hidden');
  }

  reset() {
    this.current = '0';
    this.prev = null;
    this.op = null;
    this.justEvaluated = false;
    this.render();
  }

  render() {
    this.displayEl.textContent = this.current;
    this.exprEl.textContent = this.prev !== null && this.op ? `${this.prev} ${this.op}` : '';
  }

  async handleKey(key) {
    if (key === 'AC') {
      this.reset();
      return;
    }

    if (key === '+/-') {
      if (this.current !== '0') {
        this.current = this.current.startsWith('-') ? this.current.slice(1) : `-${this.current}`;
        this.render();
      }
      return;
    }

    if (key === '%') {
      this.current = String(Number(this.current) / 100);
      this.render();
      return;
    }

    if (['+', '-', '*', '/'].includes(key)) {
      if (this.prev !== null && this.op && !this.justEvaluated) {
        this.current = String(this.compute(Number(this.prev), Number(this.current), this.op));
      }
      this.prev = this.current;
      this.op = key;
      this.justEvaluated = true;
      this.render();
      return;
    }

    if (key === '=') {
      // Check if user entered a standalone 4-6 digit PIN
      if (this.op === null && /^\d{4,6}$/.test(this.current)) {
        const result = await this.onVerifyPin(this.current);
        if (result?.matched === 'normal') {
          this.close();
          this.onUnlock();
          return;
        }
        if (result?.matched === 'duress') {
          // Silent duress: reset display, show harmless decoy note, clear trip UI
          this.reset();
          this.decoyBanner.classList.remove('hidden');
          this.onDuressWipe();
          return;
        }
      }

      if (this.prev !== null && this.op) {
        const result = this.compute(Number(this.prev), Number(this.current), this.op);
        this.exprEl.textContent = `${this.prev} ${this.op} ${this.current} =`;
        this.current = Number.isFinite(result) ? String(Number(result.toFixed(8))) : 'Error';
        this.prev = null;
        this.op = null;
        this.justEvaluated = true;
        this.displayEl.textContent = this.current;
      }
      return;
    }

    if (key === '.') {
      if (this.justEvaluated) {
        this.current = '0.';
        this.justEvaluated = false;
      } else if (!this.current.includes('.')) {
        this.current += '.';
      }
      this.render();
      return;
    }

    // Digit
    if (/^\d$/.test(key)) {
      if (this.current === '0' || this.justEvaluated) {
        this.current = key;
        this.justEvaluated = false;
      } else if (this.current.length < 12) {
        this.current += key;
      }
      this.render();
    }
  }

  compute(a, b, op) {
    if (op === '+') return a + b;
    if (op === '-') return a - b;
    if (op === '*') return a * b;
    if (op === '/') return b === 0 ? NaN : a / b;
    return b;
  }
}
