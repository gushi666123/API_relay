/**
 * UI Animation Utilities
 * Scramble text effect, stagger reveals, and entrance sequences.
 */

/* ── Scramble Text Effect ────────────────────────────────── */

const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*';
const CN_CHARS = '的一是不了在人有我他这个们中来上大为和国地到以说时要就出会可也你对生能而子那得于着下自之年过发后作里如进着';
const ALL_CHARS = CHARS + CN_CHARS;

export class ScrambleText {
  constructor(el, options = {}) {
    this.el = el;
    this.finalText = el.textContent;
    this.chars = options.chars || ALL_CHARS;
    this.frame = 0;
    this.queue = [];
    this.isAnimating = false;
    this.onComplete = options.onComplete || null;

    this.setText(this.finalText);
  }

  setText(text) {
    const oldText = this.finalText;
    this.finalText = text;
    const len = Math.max(oldText.length, text.length);
    const promise = new Promise((resolve) => (this.resolve = resolve));
    this.queue = [];

    for (let i = 0; i < len; i++) {
      const from = oldText[i] || '';
      const to = text[i] || '';
      const start = Math.floor(Math.random() * 20);
      const end = start + Math.floor(Math.random() * 20) + 15;
      this.queue.push({ from, to, start, end });
    }

    cancelAnimationFrame(this.frameRequest);
    this.frame = 0;
    this.isAnimating = true;
    this.update();
    return promise;
  }

  update() {
    let output = '';
    let complete = 0;

    for (let i = 0, n = this.queue.length; i < n; i++) {
      const { from, to, start, end } = this.queue[i];
      let char = '';

      if (this.frame >= end) {
        complete++;
        char = to;
      } else if (this.frame >= start) {
        if (!to || to.trim() === '') {
          char = '';
        } else {
          char = this.chars[Math.floor(Math.random() * this.chars.length)];
        }
      } else {
        char = from;
      }

      output += char;
    }

    this.el.textContent = output;

    if (complete === this.queue.length) {
      this.isAnimating = false;
      if (this.resolve) this.resolve();
      if (this.onComplete) this.onComplete();
    } else {
      this.frame++;
      this.frameRequest = requestAnimationFrame(() => this.update());
    }
  }
}

/* ── Stagger Reveal ──────────────────────────────────────── */

export function staggerReveal(elements, options = {}) {
  const defaults = {
    delay: 0,
    stagger: 0.1,
    duration: 0.3,
    y: 30,
  };
  const opts = { ...defaults, ...options };
  const easing = 'cubic-bezier(0.22,1,0.36,1)';

  elements.forEach((el, i) => {
    if (!el) return;
    const delay = (opts.delay + i * opts.stagger) * 1000;
    const keyframes = [
      { opacity: 0, transform: `translate3d(0, ${opts.y}px, 0)` },
      { opacity: 1, transform: 'translate3d(0, 0, 0)' }
    ];
    if (el.animate) {
      el.animate(keyframes, {
        duration: opts.duration * 1000,
        delay,
        easing,
        fill: 'forwards',
      });
    } else {
      el.classList.add('anim-ready');
      window.setTimeout(() => {
        el.classList.add('anim-in');
      }, delay);
    }
  });
}

/* ── Fade In Element ─────────────────────────────────────── */

export function fadeIn(el, duration = 0.5, delay = 0) {
  if (!el) return;
  const keyframes = [
    { opacity: 0 },
    { opacity: 1 }
  ];
  if (el.animate) {
    el.animate(keyframes, {
      duration: duration * 1000,
      delay: delay * 1000,
      easing: 'cubic-bezier(0.22,1,0.36,1)',
      fill: 'forwards',
    });
  } else {
    el.classList.add('anim-ready');
    window.setTimeout(() => {
      el.classList.add('anim-in');
    }, delay * 1000);
  }
}

/* ── Slide Down Element ──────────────────────────────────── */

export function slideDown(el, duration = 0.6, delay = 0) {
  if (!el) return;
  const keyframes = [
    { opacity: 0, transform: 'translate3d(0, -100%, 0)' },
    { opacity: 1, transform: 'translate3d(0, 0, 0)' }
  ];
  if (el.animate) {
    el.animate(keyframes, {
      duration: duration * 1000,
      delay: delay * 1000,
      easing: 'cubic-bezier(0.22,1,0.36,1)',
      fill: 'forwards',
    });
  } else {
    el.classList.add('anim-ready');
    window.setTimeout(() => {
      el.classList.add('anim-in-nav');
    }, delay * 1000);
  }
}
