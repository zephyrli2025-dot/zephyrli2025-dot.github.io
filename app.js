const scenes = ['flight', 'home', 'research'];
const homeScene = scenes.indexOf('home');
const researchScene = scenes.indexOf('research');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const up = document.querySelector('#up');
const down = document.querySelector('#down');
const motion = document.querySelector('#motion');

let current = homeScene;
let previous = -1;
let transitionUntil = 0;
let paused = reduced.matches;
let touchY = null;
let wheelSum = 0;
let wheelDirection = 0;
let lastWheelAt = -Infinity;
let consumedWheelDirection = 0;
const wheelQuietTime = 180;
const siteStyles = getComputedStyle(document.documentElement);
const researchEnterMs = parseFloat(siteStyles.getPropertyValue('--research-enter'));
const researchReturnMs = parseFloat(siteStyles.getPropertyValue('--research-return'));

function canGo(next, now) {
  if (next < 0 || next >= scenes.length || next === current) return false;
  const reversesShore = next === previous && (next === researchScene || current === researchScene);
  return now >= transitionUntil || reversesShore;
}

function go(next, now = performance.now()) {
  if (!canGo(next, now)) return;

  previous = current;
  const name = scenes[next];
  document.body.dataset.previousScene = scenes[previous];
  const old = document.getElementById(scenes[previous]);
  if (old.contains(document.activeElement)) document.activeElement.blur();
  old.classList.remove('active');
  old.inert = true;
  const active = document.getElementById(name);
  active.classList.add('active');
  active.inert = false;
  current = next;
  document.body.dataset.scene = name;
  up.hidden = current === 0;
  down.hidden = current === researchScene;
  up.setAttribute('aria-label', current === researchScene ? '返回海岸封面' : '抬起镜头，进入模拟飞行');
  down.setAttribute('aria-label', current === 0 ? '俯下镜头，返回海岸' : '进入研究与技术');
  document.querySelector('#announce').textContent = {home: '海岸封面', flight: '模拟飞行', research: '研究与技术'}[name];
  window.oceanView?.setScene(name, reduced.matches);

  let duration = 2800;
  if (reduced.matches) duration = 180;
  else if (current === researchScene) duration = researchEnterMs;
  else if (previous === researchScene) duration = researchReturnMs;
  transitionUntil = now + duration;
  wheelSum = 0;

  // Keep the tail of the same wheel gesture from carrying the return past the coast.
  const shoreTransition = current === researchScene || previous === researchScene;
  if (shoreTransition && wheelDirection === Math.sign(current - previous) && now - lastWheelAt < wheelQuietTime) {
    consumedWheelDirection = wheelDirection;
  }
}

up.addEventListener('click', () => go(current - 1));
down.addEventListener('click', () => go(current + 1));

document.addEventListener('keydown', event => {
  if (event.target.closest('details') || /INPUT|TEXTAREA|SELECT/.test(event.target.tagName)) return;
  if (['ArrowUp', 'ArrowDown', 'Escape'].includes(event.key)) {
    event.preventDefault();
    go(event.key === 'Escape' ? homeScene : current + (event.key === 'ArrowUp' ? -1 : 1));
  }
});

document.addEventListener('wheel', event => {
  const direction = Math.sign(event.deltaY);
  if (!direction) return;
  const now = performance.now();
  const newGesture = now - lastWheelAt >= wheelQuietTime;
  if (newGesture) consumedWheelDirection = 0;
  if (newGesture || direction !== wheelDirection) wheelSum = 0;
  wheelDirection = direction;
  lastWheelAt = now;

  if (event.target.closest('.research-index')) {
    consumedWheelDirection = direction;
    wheelSum = 0;
    return;
  }
  const next = current + direction;
  if (direction === consumedWheelDirection || !canGo(next, now)) return;
  wheelSum += event.deltaY;
  if (Math.abs(wheelSum) > 90) go(next, now);
}, {passive: true});

document.addEventListener('touchstart', event => {
  touchY = event.target.closest('.research-index') ? null : event.touches[0].clientY;
}, {passive: true});
document.addEventListener('touchend', event => {
  if (touchY === null) return;
  const diff = touchY - event.changedTouches[0].clientY;
  touchY = null;
  if (Math.abs(diff) > 70) go(current + (diff > 0 ? 1 : -1));
}, {passive: true});
document.addEventListener('touchcancel', () => {
  touchY = null;
}, {passive: true});

function setMotion() {
  document.body.classList.toggle('paused', paused);
  motion.setAttribute('aria-pressed', String(paused));
  motion.setAttribute('aria-label', paused ? '播放海面动态' : '暂停海面动态');
  window.oceanView?.setPaused(paused);
}
setMotion();
motion.addEventListener('click', () => {
  paused = !paused;
  setMotion();
});
reduced.addEventListener('change', event => {
  paused = event.matches;
  setMotion();
});

if (new URLSearchParams(location.search).get('view') === 'research') {
  document.querySelector('#research-experience').open = true;
  go(researchScene);
}
