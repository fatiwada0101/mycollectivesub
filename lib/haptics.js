const patterns = { tap: 12, success: [18, 50, 22], error: [28, 35, 28] };

export function haptic(kind = 'tap') {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function'
    || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  navigator.vibrate(patterns[kind]);
}
