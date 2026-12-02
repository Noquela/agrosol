/**
 * Motor de movimento da página inicial.
 * - Rolagem suave (Lenis) só na página inicial, em telas com mouse e sem "reduzir movimento"
 * - Cenas ligadas à rolagem: cada cena recebe o próprio progresso e desenha o que quiser
 * - Títulos divididos em linhas, para entrarem uma a uma por trás de uma máscara
 * - Botões magnéticos e utilitários de interpolação
 */

import Lenis from '../../vendor/lenis/lenis.mjs';
import { prefersReducedMotion } from '../utils/dom.js';

export const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
/** Progresso de `v` dentro do intervalo [a, b], limitado a 0..1 */
export const span = (v, a, b) => clamp((v - a) / (b - a));
export const easeOut = (t) => 1 - Math.pow(1 - t, 3);
export const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const easeOutExpo = (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));

export const finePointer = () => window.matchMedia?.('(hover: hover) and (pointer: fine)').matches ?? false;

/* ------------------------------------------------------------------ */
/* Rolagem suave                                                       */
/* ------------------------------------------------------------------ */
let lenis = null;

/** Liga ou desliga a rolagem suave. Nas telas do simulador ela fica desligada (mapa, zoom, painéis roláveis). */
export function setSmoothScroll(enabled) {
  const want = Boolean(enabled) && finePointer() && !prefersReducedMotion();
  if (want && !lenis) {
    lenis = new Lenis({
      lerp: 0.105,
      wheelMultiplier: 1,
      autoRaf: true,
      prevent: (node) => node.tagName === 'DIALOG',
    });
  } else if (!want && lenis) {
    lenis.destroy();
    lenis = null;
  }
}

export const scroller = {
  /** Rola até um elemento ou posição. `immediate` pula a animação. */
  to(target, { immediate = false, offset = 0 } = {}) {
    if (lenis) {
      lenis.scrollTo(target, { immediate, offset, force: true });
      return;
    }
    const behavior = immediate || prefersReducedMotion() ? 'auto' : 'smooth';
    if (typeof target === 'number') {
      window.scrollTo({ top: target + offset, behavior });
    } else if (target) {
      const top = target.getBoundingClientRect().top + window.scrollY + offset;
      window.scrollTo({ top, behavior });
    }
  },
  /** Trava a rolagem enquanto um diálogo ou o menu do celular está aberto */
  lock(locked) {
    if (!lenis) return;
    if (locked) lenis.stop();
    else lenis.start();
  },
};

/* ------------------------------------------------------------------ */
/* Cenas ligadas à rolagem                                             */
/* ------------------------------------------------------------------ */
const scenes = [];
const frameCallbacks = [];
let ticking = false;
let lastY = 0;
let velocity = 0;

function measure(el, vh) {
  const rect = el.getBoundingClientRect();
  const h = rect.height;
  return {
    rect,
    vh,
    vw: window.innerWidth,
    /** Cena presa: 0 quando o topo encosta no topo da janela, 1 quando o fim encosta no fim da janela */
    track: clamp(-rect.top / Math.max(1, h - vh)),
    /** 0 quando começa a entrar por baixo, 1 quando termina de sair por cima */
    view: clamp((vh - rect.top) / (vh + h)),
    /** 0 quando o topo aparece embaixo, 1 quando o topo chega ao topo da janela */
    enter: clamp((vh - rect.top) / vh),
    /** 0 quando o fim ainda está no fim da janela, 1 quando o fim sai por cima */
    exit: clamp(1 - rect.bottom / vh),
    visible: rect.bottom > -vh * 0.25 && rect.top < vh * 1.25 && h > 0,
    velocity,
  };
}

function tick() {
  ticking = false;
  const y = window.scrollY;
  velocity = y - lastY;
  lastY = y;
  const vh = window.innerHeight;
  for (const scene of scenes) {
    const m = measure(scene.el, vh);
    // Uma última atualização ao sair da tela deixa a cena no estado final correto
    if (m.visible || scene.wasVisible) scene.update(m);
    scene.wasVisible = m.visible;
  }
  for (const fn of frameCallbacks) fn({ y, velocity, vh });
}

export function requestSceneUpdate() {
  if (ticking) return;
  ticking = true;
  requestAnimationFrame(tick);
}

/** Registra uma cena: `update(m)` é chamada a cada quadro em que a rolagem muda e a cena está perto da tela. */
export function addScene(el, update) {
  if (!el) return null;
  const scene = { el, update, wasVisible: true };
  scenes.push(scene);
  requestSceneUpdate();
  return scene;
}

/** Chamada a cada quadro em que a rolagem muda, com a posição e a velocidade atuais. */
export function onScrollFrame(fn) {
  frameCallbacks.push(fn);
  requestSceneUpdate();
}

export function initScenes() {
  window.addEventListener('scroll', requestSceneUpdate, { passive: true });
  window.addEventListener('resize', requestSceneUpdate);
  document.fonts?.ready.then(requestSceneUpdate);
}

/* ------------------------------------------------------------------ */
/* Títulos em linhas                                                   */
/* ------------------------------------------------------------------ */
/**
 * Divide o texto de um título em linhas, cada uma dentro de uma máscara (.line > .line-in).
 * Só aceita texto simples; ao redimensionar, refaz a divisão.
 */
export function splitLines(el) {
  if (!el) return [];
  if (el._splitSource === undefined) el._splitSource = el.textContent.replace(/\s+/g, ' ').trim();
  const words = el._splitSource.split(' ');

  el.textContent = '';
  const probes = words.map((word) => {
    const s = document.createElement('span');
    s.style.display = 'inline-block';
    s.textContent = word;
    el.append(s, ' ');
    return s;
  });

  const lines = [];
  let lastTop = null;
  probes.forEach((probe, i) => {
    const top = probe.offsetTop;
    if (lastTop === null || Math.abs(top - lastTop) > 4) lines.push([]);
    lines[lines.length - 1].push(words[i]);
    lastTop = top;
  });

  el.textContent = '';
  const inners = lines.map((lineWords, i) => {
    const line = document.createElement('span');
    line.className = 'line';
    const inner = document.createElement('span');
    inner.className = 'line-in';
    inner.style.setProperty('--i', i);
    inner.textContent = lineWords.join(' ');
    line.append(inner);
    // O espaço entre linhas mantém o texto legível para leitores de tela e para copiar/colar
    el.append(line, ' ');
    return inner;
  });
  el.classList.add('is-split');
  el._splitWidth = el.clientWidth;
  return inners;
}

/** Divide todos os [data-split] e refaz quando a largura muda. Revela com .is-in ao entrar na tela. */
export function initSplitHeadings(root = document) {
  const items = Array.from(root.querySelectorAll('[data-split]'));
  if (!items.length) return;
  const run = () => items.forEach((el) => {
    if (el.offsetParent === null && !el.closest('.hero')) return;
    if (el._splitWidth !== el.clientWidth) splitLines(el);
  });
  const ready = document.fonts?.ready ?? Promise.resolve();
  ready.then(run);
  let timer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(timer);
    timer = setTimeout(run, 160);
  });
  document.addEventListener('agrosol:view', run);
}

/* ------------------------------------------------------------------ */
/* Entrada ao aparecer na tela                                         */
/* ------------------------------------------------------------------ */
/** Marca com .is-in os elementos [data-reveal] e [data-split] quando entram na tela (uma única vez). */
export function initReveal(root = document) {
  const items = Array.from(root.querySelectorAll('[data-reveal], [data-split]:not([data-split="manual"])'));
  if (!('IntersectionObserver' in window) || prefersReducedMotion()) {
    items.forEach((el) => el.classList.add('is-in'));
    return;
  }
  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-in');
        io.unobserve(entry.target);
      });
    },
    { rootMargin: '0px 0px -12% 0px', threshold: 0.12 }
  );
  items.forEach((el) => io.observe(el));
}

/* ------------------------------------------------------------------ */
/* Botão magnético                                                     */
/* ------------------------------------------------------------------ */
/** O botão se desloca levemente em direção ao cursor e volta ao sair. Só com mouse. */
export function magnetic(el, strength = 0.28) {
  if (!el || !finePointer() || prefersReducedMotion()) return;
  const reset = () => {
    el.style.setProperty('--mx', '0px');
    el.style.setProperty('--my', '0px');
  };
  el.classList.add('is-magnetic');
  el.addEventListener('pointermove', (e) => {
    const r = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${((e.clientX - (r.left + r.width / 2)) * strength).toFixed(1)}px`);
    el.style.setProperty('--my', `${((e.clientY - (r.top + r.height / 2)) * strength).toFixed(1)}px`);
  });
  el.addEventListener('pointerleave', reset);
  reset();
}

/* ------------------------------------------------------------------ */
/* Interpolação no tempo                                               */
/* ------------------------------------------------------------------ */
/** Anima um valor de `from` a `to`; devolve uma função para cancelar. */
export function tween({ from = 0, to = 1, duration = 600, delay = 0, ease = easeOut, onUpdate, onDone }) {
  if (prefersReducedMotion()) {
    onUpdate?.(to);
    onDone?.();
    return () => {};
  }
  let raf = 0;
  let cancelled = false;
  const startAt = performance.now() + delay;
  const step = (now) => {
    if (cancelled) return;
    const t = clamp((now - startAt) / duration);
    if (now >= startAt) onUpdate?.(lerp(from, to, ease(t)));
    if (t < 1) raf = requestAnimationFrame(step);
    else onDone?.();
  };
  raf = requestAnimationFrame(step);
  return () => {
    cancelled = true;
    cancelAnimationFrame(raf);
  };
}
