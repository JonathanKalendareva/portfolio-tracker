// Motion for the interface. Three levels, chosen in Settings: none (still), lively, bold (Boldest).
// The durations and easing curves are tokens in app.css (--d-*, --e-*), set per level, so CSS
// transitions and the script-driven animations here always agree. Whatever the level, the system's
// Reduce Motion setting switches everything off.
//
// Rules kept here: only transform, opacity and colour are animated; nothing delays a click; an
// entrance plays when a view is opened, never again each time the price refreshes; a number that
// changes is signalled once.

const root = document.documentElement;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const LEVELS = ['none', 'lively', 'bold'];

export const motion = {
  LEVELS,
  level: 'none', // what was asked for
  get reduced() { return reduced.matches; },
  get on() { return this.level !== 'none' && !reduced.matches; },
  set(level) {
    this.level = LEVELS.includes(level) ? level : 'none';
    root.dataset.motion = this.on ? this.level : 'none'; // sets the tokens in app.css
    root.classList.toggle('moving', this.on); // switches its motion rules on
  },
  // a token from app.css, as a number of milliseconds or as an easing
  ms(name) { return Number.parseFloat(getComputedStyle(root).getPropertyValue('--d-' + name)) || 0; },
  ease(name) { return getComputedStyle(root).getPropertyValue('--e-' + name).trim() || 'ease'; },
};
reduced.addEventListener('change', () => motion.set(motion.level));

// ---- rows that keep their identity across a re-render (FLIP: first, last, invert, play) --------
// `render` redraws `box`. Whatever carried the same data-key before and after slides from where it
// was to where it is now.
export function flip(box, render) {
  if (!motion.on) return render();
  const before = new Map([...box.querySelectorAll('[data-key]')].map((el) => [el.dataset.key, el.getBoundingClientRect().top]));
  render();
  const duration = motion.ms('move'), easing = motion.ease('standard');
  for (const el of box.querySelectorAll('[data-key]')) {
    const was = before.get(el.dataset.key);
    if (was == null) continue;
    const by = was - el.getBoundingClientRect().top;
    if (Math.abs(by) > 0.5) el.animate([{ transform: `translateY(${by}px)` }, { transform: 'none' }], { duration, easing });
  }
}

// ---- a number that changes ------------------------------------------------------------------------
// It counts from the old figure to the new one.
// The count is driven by an Animation (its clock), mirrored into the text once a frame.
const counts = new Set();
function mirror() {
  for (const c of counts) {
    const p = c.clock.effect.getComputedTiming().progress;
    c.el.textContent = c.fmt(p == null ? c.to : c.from + (c.to - c.from) * p);
  }
}
let looping = false;
function loop() {
  if (!counts.size) { looping = false; return; }
  mirror();
  requestAnimationFrame(loop);
}
export function changeNumber(el, from, to, fmt) {
  if (!el || !motion.on || !Number.isFinite(from) || !Number.isFinite(to) || Math.abs(from - to) < 0.005) return;
  const clock = el.animate([{ opacity: 1 }, { opacity: 1 }], { duration: motion.ms('data'), easing: motion.ease('standard') });
  const c = { clock, el, from, to, fmt };
  counts.add(c);
  const done = () => { counts.delete(c); el.textContent = fmt(to); };
  clock.finished.then(done, done);
  mirror();
  if (!looping) { looping = true; requestAnimationFrame(loop); }
}

// ---- the refresh icon -------------------------------------------------------------------------------
// It turns while a price is being fetched and always finishes the turn it is on, so a fetch that
// comes back at once still shows one whole turn.
export function spin(icon) {
  if (!icon || !motion.on) return { stop() {} };
  const turn = icon.animate([{ rotate: '0turn' }, { rotate: '1turn' }], { duration: motion.ms('spin'), easing: motion.ease('standard'), iterations: Infinity });
  return {
    stop() {
      const at = turn.effect.getComputedTiming().currentIteration;
      turn.effect.updateTiming({ iterations: (at ?? 0) + 1 });
    },
  };
}

// ---- something leaving: play it out, then let the caller hide it ---------------------------------
export function leave(el, frames, name = 'fast') {
  if (!el || !motion.on) return Promise.resolve();
  return el.animate(frames, { duration: motion.ms(name), easing: motion.ease('exit') }).finished.catch(() => {});
}

// ---- something gliding from where it was (a chart's marker after a new price) --------------------
export function glide(el, prop, from, to) {
  if (!el || !motion.on || from == null || from === to) return;
  el.animate([{ [prop]: from }, { [prop]: to }], { duration: motion.ms('data'), easing: motion.ease('standard') });
}

// ---- the filled pill behind the chosen tab ----------------------------------------------------------
// One element that moves between the tabs (app.css gives it a transition when motion is on).
export function movePill(nav) {
  const pill = nav.querySelector('.pill'), on = nav.querySelector('[aria-current="page"]');
  if (!pill) return;
  if (!on) { pill.style.opacity = '0'; return; }
  const first = !pill.dataset.placed;
  if (first) pill.style.transition = 'none'; // the first placement is not a move
  pill.style.opacity = '1';
  pill.style.width = on.offsetWidth + 'px';
  pill.style.transform = `translateX(${on.offsetLeft}px)`;
  if (first) { pill.dataset.placed = '1'; void pill.offsetWidth; pill.style.transition = ''; }
}

// ---- a view arriving: its blocks come in, once, then the class goes --------------------------------
let entering = null;
export function enter(view) {
  if (!motion.on) return;
  clearTimeout(entering);
  for (const v of document.querySelectorAll('.view-enter')) v.classList.remove('view-enter');
  view.classList.add('view-enter');
  entering = setTimeout(() => view.classList.remove('view-enter'), motion.ms('data') + 500);
}

// ---- colours changing together when the palette or the theme is switched --------------------------
let repainting = null;
export function repaint(change) {
  if (!motion.on) return change();
  clearTimeout(repainting);
  root.classList.add('repaint');
  change();
  repainting = setTimeout(() => root.classList.remove('repaint'), motion.ms('slow') + 80);
}
