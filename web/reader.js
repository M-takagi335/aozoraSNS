import { canTurn } from './model.js';
export function installReader({surface, active, vertical, turn, toggle, menuOpen, update, blocked}) {
  let drag;
  let wheelTime = -Infinity;
  let wheelMode = '';
  let wheelSum = 0;
  const offset = () => Math.max(0, vertical() ? -surface.scrollLeft : surface.scrollTop);
  const end = () => vertical() ? surface.scrollWidth - surface.clientWidth : surface.scrollHeight - surface.clientHeight;
  const scroll = value => {
    if (vertical()) surface.scrollLeft = -value;
    else surface.scrollTop = value;
  };
  const available = () => active() && !blocked();
  surface.addEventListener('pointerdown', event => {
    if (!available() || event.button !== 0 || !event.isPrimary) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, offset: offset(), axis: '' };
    surface.setPointerCapture(event.pointerId);
  });
  const move = event => {
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.axis && Math.max(Math.abs(dx), Math.abs(dy)) >= 9) drag.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    if (vertical() && drag.axis === 'x') scroll(drag.offset + dx);
    if (!vertical() && drag.axis === 'y' && !canTurn(drag.offset, end(), dy < 0 ? 1 : -1)) scroll(drag.offset - dy);
    return dy;
  };
  surface.addEventListener('pointermove', event => {
    if (drag?.id === event.pointerId && available()) move(event);
  });
  surface.addEventListener('pointercancel', () => { drag = undefined; });
  surface.addEventListener('pointerup', event => {
    if (drag?.id !== event.pointerId) return;
    if (available()) {
      const dy = move(event);
      const direction = dy < 0 ? 1 : -1;
      if (!drag.axis) toggle();
      else if (drag.axis === 'y' && Math.abs(dy) >= 50 && canTurn(drag.offset, end(), direction)) turn(direction);
    }
    drag = undefined;
  });
  surface.addEventListener('wheel', event => {
    if (!available() || event.ctrlKey) return;
    event.preventDefault();
    const now = performance.now();
    const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? surface.clientHeight : 1;
    const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
    const delta = scale * (horizontal ? event.deltaX : event.deltaY);
    if (!delta) return;
    if (now - wheelTime > 280) {
      wheelMode = horizontal ? 'scroll' : canTurn(offset(), end(), Math.sign(delta)) ? 'turn' : 'scroll';
      wheelSum = 0;
    }
    wheelTime = now;
    if (wheelMode === 'scroll') scroll(offset() + delta);
    if (wheelMode === 'turn' && Math.abs(wheelSum += delta) >= 40) {
      wheelMode = 'done';
      turn(Math.sign(wheelSum));
    }
  }, {passive:false});
  document.addEventListener('keydown', event => {
    if (!available() || event.target.closest('input,button,select,a,textarea,dialog')) return;
    if (['Enter', ' ', 'Escape'].includes(event.key)) {
      if (event.key !== 'Escape' || menuOpen()) { event.preventDefault(); if (!event.repeat) toggle(); }
      return;
    }
    const direction = { ArrowDown:1, ArrowUp:-1, ArrowLeft:1, ArrowRight:-1 }[event.key];
    if (!direction || (!vertical() && ['ArrowLeft','ArrowRight'].includes(event.key))) return;
    event.preventDefault();
    if (!canTurn(offset(),end(),direction)) scroll(offset()+direction*surface.clientHeight*.5);
    else if (!event.repeat && ['ArrowDown','ArrowUp'].includes(event.key)) turn(direction);
  });
  surface.addEventListener('scroll', () => { if (active()) update(Math.round(offset())); }, {passive:true});
  return {offset, end, scroll, advance(direction) {
    if (canTurn(offset(), end(), direction)) turn(direction);
    else scroll(offset() + direction*(vertical() ? surface.clientWidth : surface.clientHeight)*.65);
  }};
}
