/**
 * Global Mouse Tracker
 * Provides smoothed mouse coordinates for both DOM and WebGL consumers.
 */

export const mouse = {
  x: 0,
  y: 0,
  targetX: 0,
  targetY: 0,
  normX: 0,
  normY: 0,
};

const lerpFactor = 0.08;

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function onMouseMove(e) {
  mouse.targetX = e.clientX;
  mouse.targetY = e.clientY;
  mouse.normX = e.clientX / window.innerWidth;
  mouse.normY = 1.0 - e.clientY / window.innerHeight;
}

function onTouchMove(e) {
  if (e.touches.length > 0) {
    const t = e.touches[0];
    mouse.targetX = t.clientX;
    mouse.targetY = t.clientY;
    mouse.normX = t.clientX / window.innerWidth;
    mouse.normY = 1.0 - t.clientY / window.innerHeight;
  }
}

function update() {
  mouse.x = lerp(mouse.x, mouse.targetX, lerpFactor);
  mouse.y = lerp(mouse.y, mouse.targetY, lerpFactor);
  requestAnimationFrame(update);
}

export function initMouseTracker() {
  window.addEventListener('mousemove', onMouseMove, { passive: true });
  window.addEventListener('touchmove', onTouchMove, { passive: true });
  update();
}
