/**
 * Roteador por hash (#/simulador, #/graficos, #/normas...).
 * Funciona em qualquer hospedagem estática, sem configuração de servidor, e mantém
 * os endereços antigos do site (/engenharia e /normas viraram seções da página inicial).
 * A troca de tela abre em círculo a partir do ponto clicado, como um sol se expandindo.
 */

import { SITE_TITLE } from '../config.js';
import { prefersReducedMotion } from '../utils/dom.js';
import { scroller } from './motion.js';

const ROUTES = {
  '/': { view: 'home' },
  '/inicio': { view: 'home' },
  '/projecao': { view: 'home', section: 'sec-projecao' },
  '/diagnostico': { view: 'home', section: 'sec-diagnostico', nav: 'diagnostico' },
  '/engenharia': { view: 'home', section: 'sec-engenharia', nav: 'engenharia' },
  '/comparativo': { view: 'home', section: 'sec-comparativo', nav: 'engenharia' },
  '/sistema': { view: 'home', section: 'sec-sistema', nav: 'sistema' },
  '/ferramentas': { view: 'home', section: 'sec-ferramentas' },
  '/normas': { view: 'home', section: 'sec-normas', nav: 'normas' },
  '/atendimento': { view: 'home', section: 'sec-atendimento', nav: 'atendimento' },
  '/faq': { view: 'home', section: 'sec-faq' },
  '/simulador': { view: 'simulator', nav: 'simulator', title: 'Simulador fotovoltaico' },
  '/localizacao': { view: 'simulator', nav: 'simulator', title: 'Simulador fotovoltaico' },
  '/graficos': { view: 'reports', nav: 'reports', title: 'Análise financeira em 25 anos' },
};

function parseHash() {
  const raw = (window.location.hash || '').replace(/^#/, '').replace(/\/+$/, '');
  const path = raw ? (raw.startsWith('/') ? raw : `/${raw}`) : '/';
  return ROUTES[path.toLowerCase()] || ROUTES['/'];
}

function scrollToSection(id, smooth) {
  const el = id ? document.getElementById(id) : null;
  scroller.to(el || 0, { immediate: !smooth });
}

export function initRouter({ onViewChange, initialView = null }) {
  let currentView = null;
  // Ponto do último clique em um link de rota: de onde a nova tela se abre
  let origin = null;

  const setNavCurrent = (navKey) => {
    document.querySelectorAll('.nav-links a[data-nav]').forEach((a) => {
      const isCurrent = a.dataset.nav === navKey;
      if (a.classList.contains('is-current') === isCurrent) return;
      a.classList.toggle('is-current', isCurrent);
      if (isCurrent) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
  };

  const showView = (view) => {
    document.querySelectorAll('.view').forEach((el) => {
      const active = el.dataset.view === view;
      el.classList.toggle('is-active', active);
      el.hidden = !active;
    });
    document.body.dataset.view = view;
    document.dispatchEvent(new CustomEvent('agrosol:view', { detail: { view } }));
  };

  const apply = (route, { initial = false } = {}) => {
    const viewChanged = route.view !== currentView;

    if (viewChanged) {
      const swap = () => {
        showView(route.view);
        currentView = route.view;
        onViewChange?.(route.view);
        scrollToSection(route.section, false);
      };

      if (!initial && document.startViewTransition && !prefersReducedMotion()) {
        const x = origin?.x ?? window.innerWidth / 2;
        const y = origin?.y ?? 0;
        const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
        const transition = document.startViewTransition(swap);
        transition.ready
          ?.then(() => {
            document.documentElement.animate(
              { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
              { duration: 820, easing: 'cubic-bezier(0.76, 0, 0.24, 1)', pseudoElement: '::view-transition-new(root)' }
            );
          })
          // Se o navegador abortar a animação (ex.: janela redimensionada), a troca de tela já aconteceu
          .catch(() => {});
        transition.finished?.catch(() => {});
      } else {
        swap();
      }
    } else {
      scrollToSection(route.section, true);
    }
    origin = null;

    document.title = route.title ? `${route.title} — ${SITE_TITLE}` : `${SITE_TITLE} — Energia solar para o agronegócio`;
    setNavCurrent(route.nav || null);
  };

  window.addEventListener('hashchange', () => apply(parseHash()));

  document.addEventListener('click', (e) => {
    const link = e.target.closest?.('a[href^="#/"]');
    if (!link) return;
    origin = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : null;
    document.dispatchEvent(new CustomEvent('agrosol:navigate'));
    // Clicar de novo no link da rota atual não dispara hashchange: rola até a seção mesmo assim
    if (link.getAttribute('href') === window.location.hash) {
      e.preventDefault();
      apply(parseHash());
    }
  });

  const first = initialView ? { view: initialView, ...(Object.values(ROUTES).find((r) => r.view === initialView) || {}) } : parseHash();
  apply(first, { initial: true });

  return {
    get view() {
      return currentView;
    },
    setNavCurrent,
  };
}
