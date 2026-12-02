/**
 * Página inicial: a página é um dia de sol.
 * - Cenário WebGL fixo atrás da abertura (amanhecer) e da chamada final (pôr do sol)
 * - Abertura presa à rolagem: o título sai, a ficha de pré-dimensionamento entra, o sol sobe
 * - Projeção de 25 anos: a rolagem avança o tempo sobre a curva de saldo acumulado
 * - Diagnóstico em trilho horizontal, cartões empilhados, etapas do sistema e demais cenas
 * - Navegação: some ao descer, volta ao subir e mostra a posição na página como hora do dia
 *
 * Tudo que é preso à rolagem depende de `html.motion` (sem "reduzir movimento").
 */

import { LOCATIONS } from '../data/hspData.js';
import { getComponentInfo } from '../components/HouseSimulator.js';
import { animateNumber, escapeHtml, fmtInt, fmtMoney, fmtMoneyShort, fmtNum, prefersReducedMotion } from '../utils/dom.js';
import {
  addScene,
  clamp,
  easeInOut,
  easeOut,
  initReveal,
  initScenes,
  initSplitHeadings,
  lerp,
  magnetic,
  onScrollFrame,
  requestSceneUpdate,
  scroller,
  setSmoothScroll,
  span,
  splitLines,
  tween,
} from './motion.js';

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const motionOk = () => root.classList.contains('motion');
const isHome = () => document.body.dataset.view === 'home';
const pad2 = (n) => String(n).padStart(2, '0');

/** Preenche a trilha do controle deslizante até a posição atual (variável CSS --p). */
export function setRangeFill(input) {
  if (!input) return;
  const min = Number(input.min) || 0;
  const max = Number(input.max) || 100;
  const pct = ((Number(input.value) - min) / (max - min)) * 100;
  input.style.setProperty('--p', `${Math.min(100, Math.max(0, pct)).toFixed(1)}%`);
}

/* ------------------------------------------------------------------ */
/* Sol de hoje em Campinas (nascer e pôr calculados, não inventados)   */
/* ------------------------------------------------------------------ */
function sunTimes(date, lat, lon, tzHours) {
  const start = Date.UTC(date.getFullYear(), 0, 0);
  const n = Math.floor((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - start) / 86400000);
  const rad = Math.PI / 180;
  const b = ((2 * Math.PI) / 365) * (n - 81);
  const eot = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b); // equação do tempo, em minutos
  const decl = 23.44 * rad * Math.sin(((2 * Math.PI) / 365) * (n + 284));
  const phi = lat * rad;
  // −0,833°: refração atmosférica e raio aparente do disco solar
  const cosW = (Math.sin(-0.833 * rad) - Math.sin(phi) * Math.sin(decl)) / (Math.cos(phi) * Math.cos(decl));
  const w = Math.acos(clamp(cosW, -1, 1)) / rad;
  const noon = 720 - 4 * (lon - 15 * tzHours) - eot;
  return { rise: noon - 4 * w, set: noon + 4 * w };
}

const clock = (minutes) => {
  const m = Math.round(((minutes % 1440) + 1440) % 1440);
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
};

const campinas = LOCATIONS.find((l) => l.id === 'sp-campinas') || { lat: -22.9056, lon: -47.0608 };
const sunToday = sunTimes(new Date(), campinas.lat, campinas.lon, -3);

/* ------------------------------------------------------------------ */
/* Cenário do dia                                                      */
/* ------------------------------------------------------------------ */
const sky = {
  ctrl: null,
  canvas: null,
  intro: 0, // 0 = antes da primeira luz, 1 = abertura concluída
  heroP: 0, // progresso da rolagem na abertura
  ctaP: 0, // progresso da rolagem na chamada final
  heroOn: true,
  ctaOn: false,
  running: false,
};

function applySky() {
  const { ctrl, canvas } = sky;
  if (!canvas) return;
  const on = isHome() && (sky.heroOn || sky.ctaOn);
  canvas.classList.toggle('is-off', !on);
  if (!ctrl) return;

  if (on !== sky.running) {
    sky.running = on;
    if (on) ctrl.start();
    else ctrl.stop();
  }
  if (!on) return;

  if (sky.ctaOn && !sky.heroOn) {
    // Fim do dia: da hora dourada ao crepúsculo
    const q = sky.ctaP;
    ctrl.set({ day: lerp(0.69, 0.84, q), sunX: 0.71, vanishX: 0.71, sunY: null, horizon: 0.58, camera: 0.2 + q * 0.4, glint: 0.5 });
  } else {
    // Começo do dia: a abertura traz a primeira luz, a rolagem faz o sol subir
    const p = sky.heroP;
    ctrl.set({
      day: lerp(0.165, 0.222, sky.intro) + p * 0.078,
      sunX: 0.71,
      vanishX: 0.71,
      sunY: null,
      horizon: 0.6,
      camera: easeInOut(p) * 0.8,
      glint: 0.45,
    });
  }
}

async function initSky(canvas) {
  if (!canvas) return;
  sky.canvas = canvas;
  let mod = null;
  try {
    mod = await import('./landscape.js');
  } catch {
    mod = null;
  }
  const ctrl = mod?.createLandscape?.(canvas, { maxDpr: 1.5 }) ?? null;
  if (!ctrl) {
    canvas.classList.add('is-fallback');
    applySky();
    return;
  }
  sky.ctrl = ctrl;
  sky.running = false;
  applySky();

  window.addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerType !== 'mouse' || !sky.running) return;
      ctrl.set({
        pointerX: (e.clientX / window.innerWidth) * 2 - 1,
        pointerY: (e.clientY / window.innerHeight) * 2 - 1,
      });
    },
    { passive: true }
  );
}

/* ------------------------------------------------------------------ */
/* Abertura                                                            */
/* ------------------------------------------------------------------ */
const heroPinnedMq = window.matchMedia('(min-width: 1000px) and (min-height: 640px)');
const heroPinned = () => motionOk() && heroPinnedMq.matches;

/** Cortina de abertura: a linha do horizonte se desenha e a tela se abre sobre o cenário. */
function runIntro() {
  const intro = $('intro');
  const title = document.querySelector('.hero-title');
  const fonts = document.fonts?.ready ?? Promise.resolve();
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const reveal = (skyMs) => {
    if (title && !title.classList.contains('is-split')) splitLines(title);
    // Um quadro de respiro para o navegador registrar o estado inicial antes da transição
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        root.classList.add('hero-in');
        title?.classList.add('is-in');
        tween({
          from: sky.intro,
          to: 1,
          duration: skyMs,
          ease: easeOut,
          onUpdate: (v) => {
            sky.intro = v;
            applySky();
          },
        });
        // Depois da entrada, o título passa a obedecer à rolagem (sem transição)
        setTimeout(() => {
          root.classList.add('hero-live');
          requestSceneUpdate();
        }, prefersReducedMotion() ? 0 : 2300);
      })
    );
  };

  const fontsOrTimeout = Promise.race([fonts, wait(1600)]);

  if (!intro) {
    fontsOrTimeout.then(() => reveal(1800));
    return;
  }

  // A linha e a marca levam cerca de 1 s para se desenhar (CSS); só então a tela se abre
  const elapsed = performance.now();
  Promise.all([fontsOrTimeout, wait(Math.max(0, 1150 - elapsed))]).then(() => {
    intro.classList.add('is-open');
    root.classList.remove('has-intro');
    reveal(2800);
    try {
      sessionStorage.setItem('agrosol_intro', '1');
    } catch {
      /* sem armazenamento de sessão: a abertura só volta a aparecer */
    }
    setTimeout(() => intro.remove(), 1500);
  });
}

function initHero() {
  const hero = $('sec-hero');
  const stage = $('hero-stage');
  const pin = hero?.querySelector('.hero-pin');
  const title = hero?.querySelector('.hero-title');
  if (!hero || !stage || !pin) return;

  const clearScrub = () => {
    ['--b1', '--b2', '--b2o'].forEach((v) => stage.style.removeProperty(v));
    stage.classList.remove('is-b1-off', 'is-b2', 'is-b2-live');
    title?.querySelectorAll('.line-in').forEach((line) => {
      line.style.transform = '';
    });
  };

  addScene(pin, (m) => {
    sky.heroOn = m.rect.bottom > 0;

    if (!heroPinned()) {
      // Em fluxo (celular ou "reduzir movimento"): o sol sobe enquanto a abertura passa
      sky.heroP = motionOk() ? clamp(-m.rect.top / Math.max(m.vh * 0.9, m.rect.height - m.vh)) : 0.45;
      clearScrub();
      applySky();
      return;
    }

    const p = m.track;
    sky.heroP = p;
    applySky();

    // Batida 1 → 2: o título sai por cima, a ficha sobe e assenta
    const b1 = span(p, 0.05, 0.37);
    const b2raw = span(p, 0.3, 0.66);
    stage.style.setProperty('--b1', b1.toFixed(4));
    stage.style.setProperty('--b2', easeOut(b2raw).toFixed(4));
    stage.style.setProperty('--b2o', span(p, 0.38, 0.58).toFixed(4));
    stage.classList.toggle('is-b1-off', b1 >= 1);
    stage.classList.toggle('is-b2', b2raw > 0);
    stage.classList.toggle('is-b2-live', b2raw > 0.72);

    if (root.classList.contains('hero-live') && title) {
      title.querySelectorAll('.line-in').forEach((line, i) => {
        const t = easeInOut(span(b1, i * 0.13, 0.6 + i * 0.13));
        line.style.transform = t > 0 ? `translate3d(0, ${(-t * 122).toFixed(2)}%, 0)` : '';
      });
    }
  });

  // Foco por teclado em algo que a rolagem ainda não trouxe: leva a rolagem até lá
  stage.addEventListener('focusin', (e) => {
    if (!heroPinned()) return;
    const inBeat2 = Boolean(e.target.closest('.hero-beat-2'));
    const inBeat1 = Boolean(e.target.closest('.hero-beat-1'));
    const target = e.target;
    // No quadro seguinte, depois que o navegador terminou a própria rolagem até o elemento focado
    requestAnimationFrame(() => {
      if (document.activeElement !== target) return;
      const top = pin.getBoundingClientRect().top + window.scrollY;
      const dist = pin.offsetHeight - window.innerHeight;
      if (inBeat2 && !stage.classList.contains('is-b2-live')) {
        scroller.to(top + dist * 0.72, { immediate: true });
      } else if (inBeat1 && stage.classList.contains('is-b1-off')) {
        scroller.to(top, { immediate: true });
      }
    });
  });

  const sunEl = $('sun-today');
  if (sunEl) {
    const light = Math.round(sunToday.set - sunToday.rise);
    sunEl.textContent = `Sol hoje: ${clock(sunToday.rise)} → ${clock(sunToday.set)} · ${Math.floor(light / 60)} h ${pad2(light % 60)} de luz`;
  }
}

function initCta() {
  const cta = $('sec-cta');
  if (!cta) return;
  addScene(cta, (m) => {
    sky.ctaOn = m.rect.top < m.vh && m.rect.bottom > 0;
    sky.ctaP = motionOk() ? easeInOut(m.enter) : 0.6;
    applySky();
  });
}

/* ------------------------------------------------------------------ */
/* Projeção de 25 anos                                                 */
/* ------------------------------------------------------------------ */
const proj = { calc: null, key: '', geom: null, yearF: 0, chartKey: '' };

function niceStep(range, target = 4) {
  const raw = range / target;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  return [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= raw) || raw;
}

function renderProjChart() {
  const el = $('proj-chart');
  const calc = proj.calc;
  if (!el || !calc) return;
  const W = Math.round(el.clientWidth);
  const H = Math.round(el.clientHeight);
  if (W < 120 || H < 120) return;

  const rows = calc.financial.projection25Years;
  const key = `${W}x${H}:${proj.key}`;
  if (key === proj.chartKey) return;
  proj.chartKey = key;

  const L = 4;
  const R = W - 14;
  const T = 26;
  const B = H - 26;
  const values = rows.map((r) => r.cumulativeNet);
  const lo = Math.min(0, ...values);
  const hi = Math.max(0, ...values);
  const padV = (hi - lo) * 0.06 || 1;
  const min = lo - padV;
  const max = hi + padV;
  const last = rows.length - 1;
  const xs = (year) => L + (year / last) * (R - L);
  const ys = (v) => B - ((v - min) / (max - min)) * (B - T);
  const y0 = ys(0);

  const step = niceStep(max - min);
  let grid = '';
  for (let v = Math.ceil(min / step) * step; v <= max; v += step) {
    if (Math.abs(v) < step / 1000) continue;
    const y = ys(v).toFixed(1);
    grid += `<line class="pj-grid" x1="${L}" x2="${R}" y1="${y}" y2="${y}"/><text class="pj-label" x="${L}" y="${(ys(v) - 6).toFixed(1)}">${escapeHtml(fmtMoneyShort(v))}</text>`;
  }
  let ticks = '';
  for (let year = 0; year <= last; year += 5) {
    const anchor = year === 0 ? 'start' : year === last ? 'end' : 'middle';
    ticks += `<text class="pj-label" x="${xs(year).toFixed(1)}" y="${H - 6}" text-anchor="${anchor}">${year === 0 ? 'Hoje' : `Ano ${year}`}</text>`;
  }

  const pts = rows.map((r) => `${xs(r.year).toFixed(1)} ${ys(r.cumulativeNet).toFixed(1)}`);
  const line = `M${pts.join(' L')}`;
  const area = `${line} L${xs(last).toFixed(1)} ${y0.toFixed(1)} L${xs(0).toFixed(1)} ${y0.toFixed(1)} Z`;

  const fin = calc.financial;
  const paybackYear = fin.paybackReached ? fin.paybackTotalMonths / 12 : null;
  const pbX = paybackYear === null ? 0 : xs(paybackYear);
  const pbLabelLeft = pbX > W * 0.7;
  const payback =
    paybackYear === null
      ? ''
      : `<g class="pj-payback" id="pj-payback">
          <line class="pj-payback-line" x1="${pbX.toFixed(1)}" x2="${pbX.toFixed(1)}" y1="${(y0 - 10).toFixed(1)}" y2="${(y0 + 30).toFixed(1)}"/>
          <text class="pj-payback-label" x="${(pbX + (pbLabelLeft ? -9 : 9)).toFixed(1)}" y="${(y0 + 27).toFixed(1)}" text-anchor="${pbLabelLeft ? 'end' : 'start'}">PAYBACK · ${escapeHtml(fin.paybackFormatted)}</text>
        </g>`;

  el.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Saldo acumulado da usina em 25 anos: parte de ${escapeHtml(fmtMoney(rows[0].cumulativeNet))} e chega a ${escapeHtml(fmtMoney(rows[last].cumulativeNet))}${paybackYear === null ? '' : `, com payback em ${escapeHtml(fin.paybackFormatted)}`}">
      <defs>
        <clipPath id="pj-above"><rect x="0" y="0" width="${W}" height="${y0.toFixed(1)}"/></clipPath>
        <clipPath id="pj-below"><rect x="0" y="${y0.toFixed(1)}" width="${W}" height="${(H - y0).toFixed(1)}"/></clipPath>
        <clipPath id="pj-reveal"><rect id="pj-reveal-rect" x="0" y="0" width="${W}" height="${H}"/></clipPath>
      </defs>
      ${grid}
      <line class="pj-zero" x1="${L}" x2="${R}" y1="${y0.toFixed(1)}" y2="${y0.toFixed(1)}"/>
      ${ticks}
      <path class="pj-ghost" d="${line}"/>
      <g clip-path="url(#pj-reveal)">
        <path class="pj-area-neg" d="${area}" clip-path="url(#pj-below)"/>
        <path class="pj-area-pos" d="${area}" clip-path="url(#pj-above)"/>
        <path class="pj-line" d="${line}"/>
      </g>
      ${payback}
      <line class="pj-cursor-line" id="pj-cursor-line" x1="0" x2="0" y1="${T - 10}" y2="${B}"/>
      <circle class="pj-cursor-dot" id="pj-cursor-dot" r="6.5" cx="0" cy="0"/>
    </svg>`;

  proj.geom = { xs, ys, paybackYear, W };
  setProjYear(proj.yearF, true);
}

function setProjYear(yearF, force = false) {
  const calc = proj.calc;
  if (!calc) return;
  const rows = calc.financial.projection25Years;
  const last = rows.length - 1;
  const y = clamp(yearF, 0, last);
  if (!force && Math.abs(y - proj.yearF) < 0.002) return;
  proj.yearF = y;

  const i0 = Math.floor(y);
  const i1 = Math.min(last, i0 + 1);
  const balance = lerp(rows[i0].cumulativeNet, rows[i1].cumulativeNet, y - i0);
  const fin = calc.financial;
  const yearRow = rows[clamp(Math.ceil(y), 1, last)];
  const positive = balance >= 0;

  $('proj-year').textContent = pad2(Math.floor(y + 0.0005));
  $('proj-balance').textContent = fmtMoney(Math.round(balance / 10) * 10).replace('-', '−');
  $('proj-balance').parentElement.classList.toggle('is-pos', positive);
  $('proj-status').textContent =
    y >= last - 0.01
      ? 'Lucro líquido estimado ao fim de 25 anos'
      : positive
      ? `Investimento recuperado em ${fin.paybackFormatted}`
      : 'Investimento ainda não recuperado';
  $('proj-savings').textContent = fmtMoney(yearRow.annualSavings);
  $('proj-gen').textContent = `${fmtInt(yearRow.generationKwh)} kWh`;

  const g = proj.geom;
  if (!g) return;
  const x = g.xs(y);
  const cy = g.ys(balance);
  $('pj-reveal-rect')?.setAttribute('width', x.toFixed(1));
  const cursorLine = $('pj-cursor-line');
  cursorLine?.setAttribute('x1', x.toFixed(1));
  cursorLine?.setAttribute('x2', x.toFixed(1));
  const dot = $('pj-cursor-dot');
  dot?.setAttribute('cx', x.toFixed(1));
  dot?.setAttribute('cy', cy.toFixed(1));
  if (g.paybackYear !== null) $('pj-payback')?.classList.toggle('is-on', y >= g.paybackYear);
}

function updateProjection(calc, ctx) {
  const fin = calc.financial;
  proj.calc = calc;
  proj.key = `${fin.investment.mid}:${fin.netProfit25y}:${fin.paybackTotalMonths}`;
  $('proj-context').textContent = `Conta de ${fmtMoney(ctx.monthlyBill)}/mês · ${ctx.locationLabel}`;
  $('proj-invest').textContent = fmtMoney(fin.investment.mid);
  $('proj-assumptions').textContent = `Estimativa preliminar com as premissas do simulador: reajuste tarifário de ${fmtNum(fin.assumptions.tariffInflationPct, 1)}% ao ano, degradação dos módulos de ${fmtNum(fin.assumptions.annualDegradationPct, 2)}% ao ano e Fio B de ${fin.assumptions.fioBSharePct}% sobre a energia injetada.`;
  renderProjChart();
  setProjYear(proj.yearF, true);
}

function initProjection() {
  const pin = document.querySelector('.proj-pin');
  const chart = $('proj-chart');
  if (!pin || !chart) return;

  new ResizeObserver(() => renderProjChart()).observe(chart);

  if (!motionOk()) {
    proj.yearF = 25;
    return;
  }
  addScene(pin, (m) => {
    setProjYear(span(m.track, 0.05, 0.9) * 25);
  });
}

/* ------------------------------------------------------------------ */
/* 01 Diagnóstico: trilho horizontal e gráficos que acompanham a rolagem */
/* ------------------------------------------------------------------ */
const dust = { clean: false, level: 1 };

function initDustDemo() {
  const demo = $('dust-demo');
  const btn = $('dust-btn');
  const meter = $('dust-meter-value');
  if (!demo || !btn || !meter) return;
  meter._numValue = 93;

  btn.addEventListener('click', () => {
    dust.clean = !dust.clean;
    if (dust.clean) {
      demo.style.setProperty('--dust', '1');
      demo.classList.add('is-washing', 'is-clean');
      animateNumber(meter, 100, (v) => `${Math.round(v)}%`, 1600);
      btn.lastChild.textContent = ' Simular poeira de novo';
      setTimeout(() => demo.classList.remove('is-washing'), 1800);
    } else {
      demo.classList.remove('is-clean', 'is-washing');
      animateNumber(meter, 100 - 7 * dust.level, (v) => `${Math.round(v)}%`, 900);
      btn.lastChild.textContent = ' Acionar kit autolimpante';
    }
  });
}

function initDiagnostic() {
  const pin = $('diag-pin');
  const track = $('diag-track');
  if (!pin || !track || !motionOk()) return;

  const boards = Array.from(track.querySelectorAll('[data-board]'));
  const bars = Array.from(track.querySelectorAll('.fiob-bar'));
  const guards = Array.from(track.querySelectorAll('.guard-list li'));
  const demo = $('dust-demo');
  const meter = $('dust-meter-value');
  const count = $('diag-count');
  const bar = $('diag-bar');
  const mq = window.matchMedia('(min-width: 1000px) and (min-height: 640px)');
  let maxX = 0;

  const layout = () => {
    if (mq.matches) {
      maxX = Math.max(0, track.offsetWidth - window.innerWidth);
      pin.style.setProperty('--diag-h', `${Math.round(window.innerHeight + maxX)}px`);
    } else {
      maxX = 0;
      pin.style.removeProperty('--diag-h');
      track.style.removeProperty('--x');
    }
    requestSceneUpdate();
  };
  layout();
  window.addEventListener('resize', layout);
  document.fonts?.ready.then(layout);
  document.addEventListener('agrosol:view', layout);

  addScene(pin, (m) => {
    const horizontal = maxX > 0;
    if (horizontal) {
      track.style.setProperty('--x', (m.track * maxX).toFixed(1));
      bar?.style.setProperty('--p', m.track.toFixed(4));
    }

    let best = 0;
    let bestDist = Infinity;
    boards.forEach((board, i) => {
      const r = board.getBoundingClientRect();
      const local = horizontal ? span(m.vw - r.left, m.vw * 0.1, m.vw * 0.72) : span(m.vh - r.top, m.vh * 0.08, m.vh * 0.7);
      const dist = horizontal ? Math.abs(r.left + r.width / 2 - m.vw / 2) : Math.abs(r.top + r.height / 2 - m.vh / 2);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }

      if (i === 0) {
        bars.forEach((b, j) => b.style.setProperty('--g', easeOut(span(local, j * 0.09, 0.46 + j * 0.09)).toFixed(3)));
      } else if (i === 1 && demo && meter) {
        dust.level = span(local, 0.15, 0.95);
        if (!dust.clean) {
          demo.style.setProperty('--dust', dust.level.toFixed(3));
          if (!meter._numRaf || dust.level !== meter._lastLevel) {
            cancelAnimationFrame(meter._numRaf);
            meter._numValue = 100 - 7 * dust.level;
            meter.textContent = `${Math.round(meter._numValue)}%`;
            meter._lastLevel = dust.level;
          }
        }
      } else if (i === 2) {
        guards.forEach((li, j) => li.style.setProperty('--r', easeOut(span(local, 0.2 + j * 0.1, 0.56 + j * 0.1)).toFixed(3)));
      }
    });

    boards.forEach((board, i) => board.classList.toggle('is-active', i === best && (horizontal ? m.track > 0.12 : true)));
    if (count) count.textContent = `${pad2(best + 1)} / ${pad2(boards.length)}`;
  });
}

/* ------------------------------------------------------------------ */
/* 02 Escopo: cartões que se empilham                                  */
/* ------------------------------------------------------------------ */
function initSpecStack() {
  const stack = $('spec-stack');
  if (!stack || !motionOk()) return;
  const cards = Array.from(stack.querySelectorAll('.spec-block'));
  const mq = window.matchMedia('(min-width: 901px) and (min-height: 640px)');

  addScene(stack, () => {
    cards.forEach((card, i) => {
      const next = cards[i + 1];
      if (!next || !mq.matches) {
        card.style.removeProperty('--s');
        card.style.removeProperty('--d');
        return;
      }
      const a = card.getBoundingClientRect();
      const b = next.getBoundingClientRect();
      const cover = span(a.bottom - b.top, 0, a.height * 0.86);
      card.style.setProperty('--s', (1 - cover * 0.05).toFixed(4));
      card.style.setProperty('--d', (cover * 0.08).toFixed(3));
    });
  });
}

/* ------------------------------------------------------------------ */
/* 03 Comparativo: a coluna da AgroSol se preenche com a rolagem       */
/* ------------------------------------------------------------------ */
function initCompare() {
  const wrap = $('compare-wrap');
  const th = wrap?.querySelector('thead .col-highlight');
  if (!wrap || !th) return;
  const measure = () => {
    wrap.style.setProperty('--hl-x', `${th.offsetLeft}px`);
    wrap.style.setProperty('--hl-w', `${th.offsetWidth}px`);
  };
  new ResizeObserver(measure).observe(wrap);
  measure();
  if (!motionOk()) return;
  addScene(wrap, (m) => {
    wrap.style.setProperty('--hl', easeOut(span(m.view, 0.14, 0.5)).toFixed(4));
  });
}

/* ------------------------------------------------------------------ */
/* 04 Como funciona: a rolagem percorre o caminho da energia           */
/* ------------------------------------------------------------------ */
const system = { keys: [], active: null, key: '', house: null, manualUntil: 0 };
const systemPinnedMq = window.matchMedia('(min-width: 1100px) and (min-height: 740px)');
const systemPinned = () => motionOk() && systemPinnedMq.matches;

function syncHouseHighlight() {
  const house = $('landing-house-root');
  if (!house) return;
  const key = system.active === 'night' ? 'grid' : system.active;
  house.querySelectorAll('[data-component]').forEach((el) => {
    el.classList.toggle('is-active', el.dataset.component === key);
  });
}

function setSystemStep(key) {
  if (!key || system.active === key) return;
  system.active = key;
  $('system-steps')
    ?.querySelectorAll('.system-step')
    .forEach((li) => {
      const on = li.dataset.step === key;
      li.classList.toggle('is-active', on);
      li.querySelector('button')?.setAttribute('aria-expanded', String(on));
    });
  const mode = key === 'night' ? 'night' : 'day';
  if (system.house && system.house.getMode() !== mode) system.house.setMode(mode);
  syncHouseHighlight();
}

function renderSystemSteps(calc) {
  const list = $('system-steps');
  if (!list) return;
  const info = getComponentInfo(calc);
  const steps = [
    'panels',
    ...(calc.inputs.includeSelfCleaning ? ['cleaning'] : []),
    'stringbox',
    'inverter',
    'qdc',
    'meter',
    'grid',
  ].map((key) => ({ key, ...info[key] }));
  steps.push({
    key: 'night',
    title: 'Operação à noite',
    badge: 'Créditos da rede',
    summary: 'Placas em repouso: a propriedade opera com os créditos acumulados na rede.',
    tech: info.meter.tech,
  });

  const signature = JSON.stringify(steps);
  if (signature === system.key) return;
  system.key = signature;
  system.keys = steps.map((s) => s.key);

  list.innerHTML = steps
    .map(
      (s, i) => `
      <li class="system-step" data-step="${escapeHtml(s.key)}">
        <button type="button" aria-expanded="false">
          <span class="step-i">${pad2(i + 1)}</span>
          <span class="step-t">${escapeHtml(s.title)}</span>
        </button>
        <div class="step-body"><div>
          <p class="step-badge">${escapeHtml(s.badge)}</p>
          <p>${escapeHtml(s.summary)}</p>
          <p class="step-tech">${escapeHtml(s.tech)}</p>
        </div></div>
      </li>`
    )
    .join('');

  const keep = system.keys.includes(system.active) ? system.active : system.keys[0];
  system.active = null;
  setSystemStep(keep);
}

function initSystem({ house }) {
  const pin = $('system-pin');
  const list = $('system-steps');
  const houseRoot = $('landing-house-root');
  if (!pin || !list || !houseRoot) return;
  system.house = house || null;

  const stepScrollTop = (i) => {
    const top = pin.getBoundingClientRect().top + window.scrollY;
    const dist = pin.offsetHeight - window.innerHeight;
    return top + dist * lerp(0.02, 0.98, (i + 0.5) / system.keys.length);
  };

  list.addEventListener('click', (e) => {
    const li = e.target.closest('.system-step');
    if (!li) return;
    const i = system.keys.indexOf(li.dataset.step);
    if (systemPinned() && i >= 0) scroller.to(stepScrollTop(i));
    else setSystemStep(li.dataset.step);
  });

  // Passar o mouse ou tocar num equipamento da ilustração destaca a etapa correspondente
  const fromHouse = (e) => {
    const comp = e.target.closest?.('[data-component]');
    if (!comp || !system.keys.includes(comp.dataset.component)) return;
    system.manualUntil = performance.now() + 2600;
    setSystemStep(comp.dataset.component);
  };
  houseRoot.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'mouse') fromHouse(e);
  });
  houseRoot.addEventListener('click', fromHouse);
  // A ilustração é redesenhada quando o cálculo muda: reaplica o destaque
  new MutationObserver(syncHouseHighlight).observe(houseRoot, { childList: true });

  if (!motionOk()) return;
  addScene(pin, (m) => {
    if (!systemPinned() || !system.keys.length) {
      list.querySelectorAll('.system-step').forEach((li) => li.style.removeProperty('--sp'));
      return;
    }
    const n = system.keys.length;
    const f = span(m.track, 0.02, 0.98) * n;
    const idx = Math.min(n - 1, Math.floor(f));
    if (performance.now() > system.manualUntil) setSystemStep(system.keys[idx]);
    list.querySelectorAll('.system-step').forEach((li, i) => {
      li.style.setProperty('--sp', (i < idx ? 1 : i === idx ? clamp(f - idx) : 0).toFixed(3));
    });
  });
}

/* ------------------------------------------------------------------ */
/* 05 Ferramentas: desenhos que se traçam ao entrar na tela            */
/* ------------------------------------------------------------------ */
function artGrid(w, h, stepPx = 40) {
  let d = '';
  for (let x = stepPx; x < w; x += stepPx) d += `M${x} 0V${h}`;
  for (let y = stepPx; y < h; y += stepPx) d += `M0 ${y}H${w}`;
  return `<path class="art-grid" d="${d}"/>`;
}

function roofArt() {
  const W = 480;
  const H = 282;
  const A = [112, 82];
  const B = [348, 50];
  const C = [392, 188];
  const D = [156, 220];
  // Interpolação bilinear dentro do quadrilátero do telhado
  const at = (u, v) => [
    (1 - u) * (1 - v) * A[0] + u * (1 - v) * B[0] + u * v * C[0] + (1 - u) * v * D[0],
    (1 - u) * (1 - v) * A[1] + u * (1 - v) * B[1] + u * v * C[1] + (1 - u) * v * D[1],
  ];
  const cols = 8;
  const rowsN = 3;
  let cells = '';
  for (let r = 0; r < rowsN; r++) {
    for (let c = 0; c < cols; c++) {
      const u0 = 0.06 + (c / cols) * 0.88 + 0.006;
      const u1 = 0.06 + ((c + 1) / cols) * 0.88 - 0.006;
      const v0 = 0.1 + (r / rowsN) * 0.8 + 0.014;
      const v1 = 0.1 + ((r + 1) / rowsN) * 0.8 - 0.014;
      const pts = [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)].map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ');
      cells += `<polygon class="art-cell" points="${pts}" style="--d:${((c + r) * 0.045).toFixed(3)}"/>`;
    }
  }
  const outline = `M${A} L${B} L${C} L${D} Z`.replace(/,/g, ' ');
  const nodes = [A, B, C, D]
    .map((p, i) => `<rect class="art-node" x="${p[0] - 4.5}" y="${p[1] - 4.5}" width="9" height="9" style="--d:${(0.15 + i * 0.22).toFixed(2)}"/>`)
    .join('');
  const labels = [
    [A, -24, -8],
    [B, 10, -8],
    [C, 12, 14],
    [D, -26, 16],
  ]
    .map(([p, dx, dy], i) => `<text class="art-label" x="${p[0] + dx}" y="${p[1] + dy}">P${i + 1}</text>`)
    .join('');

  return `
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice">
      ${artGrid(W, H)}
      <polygon class="art-fill" points="${[A, B, C, D].map((p) => p.join(',')).join(' ')}"/>
      ${cells}
      <path class="art-stroke" pathLength="1" d="${outline}"/>
      ${nodes}
      ${labels}
      <path class="art-stroke art-stroke-soft" pathLength="1" style="--d:0.5" d="M438 64V28M438 28l-6 9M438 28l6 9"/>
      <text class="art-label" x="434" y="78">N</text>
      <text class="art-label" x="24" y="${H - 20}">SATÉLITE · ÁREA ÚTIL DO TELHADO</text>
    </svg>`;
}

function chartArt() {
  const W = 480;
  const H = 282;
  const season = [0.88, 0.84, 0.8, 0.7, 0.6, 0.54, 0.58, 0.68, 0.74, 0.82, 0.86, 0.9];
  const base = 250;
  let bars = '';
  season.forEach((s, i) => {
    const x = 60 + i * 30.5;
    const hA = 30;
    const hB = s * 44;
    bars += `<rect class="art-bar" x="${x.toFixed(1)}" y="${base - hA}" width="9" height="${hA}" style="--d:${(i * 0.04).toFixed(2)}"/>`;
    bars += `<rect class="art-bar art-bar-b" x="${(x + 11).toFixed(1)}" y="${(base - hB).toFixed(1)}" width="9" height="${hB.toFixed(1)}" style="--d:${(0.05 + i * 0.04).toFixed(2)}"/>`;
  });

  return `
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice">
      ${artGrid(W, H)}
      <path class="art-stroke art-stroke-soft" pathLength="1" d="M60 118H426" style="--d:0.1"/>
      <path class="art-stroke" pathLength="1" d="M60 160C150 152 250 122 300 96S390 52 426 34" style="--d:0.25"/>
      <circle class="art-node" cx="232" cy="118" r="5.5" style="--d:1"/>
      <text class="art-label" x="244" y="136">PAYBACK</text>
      <text class="art-label" x="388" y="24">25 ANOS</text>
      <path class="art-stroke art-stroke-soft" pathLength="1" d="M60 ${base}H426" style="--d:0.1"/>
      ${bars}
      <text class="art-label" x="60" y="${H - 12}">CONSUMO × GERAÇÃO · 12 MESES</text>
    </svg>`;
}

function initToolArt() {
  document.querySelectorAll('.tool-art[data-art]').forEach((el) => {
    el.innerHTML = el.dataset.art === 'roof' ? roofArt() : chartArt();
  });
}

/* ------------------------------------------------------------------ */
/* 07 Atendimento: radar com as posições reais a partir de Campinas    */
/* ------------------------------------------------------------------ */
const RADAR_NAMES = {
  'sp-holambra': 'Holambra',
  'sp-amparo': 'Amparo',
  'sp-saocarlos': 'São Carlos',
  'sp-mogiana': 'Ribeirão Preto',
  'mg-sul': 'Pouso Alegre',
  'mg-guaxupe': 'Guaxupé',
};

function renderCoverageRadar(el) {
  if (!el) return;
  const home = LOCATIONS.find((l) => l.id === 'sp-campinas');
  if (!home) return;

  const cx = 250;
  const cy = 250;
  const scale = 0.86; // px por km
  const kmPerDegLon = 111.32 * Math.cos((home.lat * Math.PI) / 180);
  const kmPerDegLat = 110.57;

  const cities = LOCATIONS.filter((l) => RADAR_NAMES[l.id])
    .map((l) => {
      const dx = (l.lon - home.lon) * kmPerDegLon;
      const dy = (l.lat - home.lat) * kmPerDegLat;
      return {
        name: RADAR_NAMES[l.id],
        km: Math.round(Math.hypot(dx, dy)),
        x: cx + dx * scale,
        y: cy - dy * scale,
        left: dx < 8,
      };
    })
    .sort((a, b) => a.km - b.km);

  const rings = [50, 100, 150, 200, 250]
    .map(
      (km, i) => `
        <circle class="radar-ring" pathLength="1" style="--d:${i}" cx="${cx}" cy="${cy}" r="${(km * scale).toFixed(1)}" transform="rotate(-90 ${cx} ${cy})"/>
        <text class="radar-ring-label" x="${cx + 5}" y="${(cy - km * scale - 4).toFixed(1)}">${km} km</text>`
    )
    .join('');

  const links = cities
    .map((c, i) => `<line class="radar-link" pathLength="1" style="--d:${i}" x1="${cx}" y1="${cy}" x2="${c.x.toFixed(1)}" y2="${c.y.toFixed(1)}"/>`)
    .join('');

  const dots = cities
    .map((c, i) => {
      const tx = c.left ? c.x - 10 : c.x + 10;
      const anchor = c.left ? 'end' : 'start';
      return `
        <g class="radar-city" style="--d:${i}">
          <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="3.5"/>
          <text x="${tx.toFixed(1)}" y="${(c.y - 1).toFixed(1)}" text-anchor="${anchor}">${escapeHtml(c.name)}</text>
          <text class="dist" x="${tx.toFixed(1)}" y="${(c.y + 11).toFixed(1)}" text-anchor="${anchor}">${c.km} km</text>
        </g>`;
    })
    .join('');

  el.innerHTML = `
    <svg viewBox="0 12 500 316" role="img" aria-label="Diagrama dos polos atendidos a partir de Campinas: ${cities.map((c) => `${c.name} a ${c.km} km`).join(', ')}">
      ${rings}
      <line class="radar-ring" pathLength="1" x1="20" y1="${cy}" x2="480" y2="${cy}"/>
      <line class="radar-ring" pathLength="1" x1="${cx}" y1="20" x2="${cx}" y2="330"/>
      ${links}
      ${dots}
      <g class="radar-home">
        <rect x="${cx - 5.5}" y="${cy - 5.5}" width="11" height="11"/>
        <text x="${cx}" y="${cy + 27}" text-anchor="middle">Campinas</text>
      </g>
    </svg>
  `;
}

/** A faixa de cidades acelera com a rolagem e para de animar fora da tela. */
function initMarquee() {
  const wrap = $('coverage-marquee');
  const track = wrap?.querySelector('.marquee-track');
  if (!wrap || !track || prefersReducedMotion()) {
    if (track) track.style.animationPlayState = 'paused';
    return;
  }
  const anim = track.getAnimations?.()[0];
  let visible = false;
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    track.style.animationPlayState = visible ? 'running' : 'paused';
  }).observe(wrap);

  if (!anim) return;
  let rate = 1;
  let boost = 0;
  let raf = 0;
  const loop = () => {
    boost *= 0.92;
    rate += (1 + boost - rate) * 0.14;
    anim.playbackRate = rate;
    raf = boost > 0.02 || Math.abs(rate - 1) > 0.02 ? requestAnimationFrame(loop) : 0;
  };
  onScrollFrame(({ velocity }) => {
    if (!visible) return;
    boost = Math.min(7, Math.max(boost, Math.abs(velocity) / 9));
    if (!raf) raf = requestAnimationFrame(loop);
  });
}

/* ------------------------------------------------------------------ */
/* Navegação                                                           */
/* ------------------------------------------------------------------ */
function initNavChrome({ setNavCurrent }) {
  const nav = $('site-nav');
  const burger = $('nav-burger');
  const menu = $('mobile-menu');
  const dayTime = $('nav-day-time');
  const daySun = $('nav-day-sun');
  const dayDone = $('nav-day-done');

  const syncSolid = () => {
    nav.classList.toggle('is-solid', !isHome() || window.scrollY > 24 || !menu.hidden);
  };

  // Posição na página como hora do dia: do amanhecer ao anoitecer em Campinas, hoje
  const dayStart = sunToday.rise - 35;
  const dayEnd = sunToday.set + 30;
  const syncDay = (y) => {
    if (!dayTime) return;
    const max = root.scrollHeight - window.innerHeight;
    const p = max > 0 ? clamp(y / max) : 0;
    const minutes = lerp(dayStart, dayEnd, p);
    const arc = clamp((minutes - sunToday.rise) / (sunToday.set - sunToday.rise));
    dayTime.textContent = clock(minutes);
    daySun?.setAttribute('cx', (23 - 20 * Math.cos(Math.PI * arc)).toFixed(2));
    daySun?.setAttribute('cy', (21 - 20 * Math.sin(Math.PI * arc)).toFixed(2));
    dayDone?.style.setProperty('stroke-dashoffset', (1 - arc).toFixed(4));
  };

  onScrollFrame(({ y, velocity }) => {
    syncSolid();
    if (!isHome()) {
      nav.classList.remove('is-hidden');
      return;
    }
    syncDay(y);
    if (y < 90 || velocity < -2 || !menu.hidden) nav.classList.remove('is-hidden');
    else if (velocity > 2) nav.classList.add('is-hidden');
  });
  nav.addEventListener('focusin', () => nav.classList.remove('is-hidden'));
  new MutationObserver(() => {
    nav.classList.remove('is-hidden');
    syncSolid();
  }).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });

  const setMenu = (open) => {
    menu.hidden = !open;
    burger.setAttribute('aria-expanded', String(open));
    burger.setAttribute('aria-label', open ? 'Fechar menu' : 'Abrir menu');
    burger.querySelector('use').setAttribute('href', open ? '#i-x' : '#i-menu');
    root.style.overflow = open ? 'hidden' : '';
    scroller.lock(open);
    syncSolid();
  };
  burger.addEventListener('click', () => setMenu(menu.hidden));
  document.addEventListener('agrosol:navigate', () => setMenu(false));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !menu.hidden) {
      setMenu(false);
      burger.focus();
    }
  });
  window.matchMedia('(min-width: 1081px)').addEventListener('change', (e) => {
    if (e.matches) setMenu(false);
  });

  // Destaca no menu a seção da página inicial que está na tela
  const spy = {
    'sec-diagnostico': 'diagnostico',
    'sec-engenharia': 'engenharia',
    'sec-comparativo': 'engenharia',
    'sec-sistema': 'sistema',
    'sec-normas': 'normas',
    'sec-atendimento': 'atendimento',
  };
  const spyIds = ['sec-hero', 'sec-projecao', ...Object.keys(spy), 'sec-ferramentas', 'sec-faq', 'sec-cta'];
  onScrollFrame(({ vh }) => {
    if (!isHome()) return;
    const mid = vh * 0.45;
    let current = null;
    for (const id of spyIds) {
      const r = $(id)?.getBoundingClientRect();
      if (r && r.top <= mid && r.bottom > mid) current = id;
    }
    setNavCurrent(current ? spy[current] || null : null);
  });

  syncSolid();
  syncDay(window.scrollY);
}

/* ------------------------------------------------------------------ */
/* Rodapé: o nome sobe conforme o rodapé entra                         */
/* ------------------------------------------------------------------ */
function initFooterWord() {
  const word = document.querySelector('.footer-word span');
  if (!word || !motionOk()) return;
  addScene(word.parentElement, (m) => {
    word.style.transform = `translate3d(0, ${(lerp(46, 14, easeOut(m.enter * 1.6 > 1 ? 1 : m.enter * 1.6))).toFixed(2)}%, 0)`;
  });
}

/* ------------------------------------------------------------------ */
/* Chamadas pela aplicação                                             */
/* ------------------------------------------------------------------ */
/** Recebe o cálculo atual sempre que a estimativa do topo muda. */
export function updateLandingCalc(calc, ctx) {
  updateProjection(calc, ctx);
  renderSystemSteps(calc);
  syncHouseHighlight();
}

export function initLanding({ setNavCurrent, house }) {
  initScenes();
  setSmoothScroll(isHome());
  document.addEventListener('agrosol:view', (e) => {
    setSmoothScroll(e.detail?.view === 'home');
    applySky();
    requestSceneUpdate();
  });

  // Diálogo aberto: a rolagem da página fica travada
  const modal = $('lead-modal');
  if (modal) {
    new MutationObserver(() => scroller.lock(modal.open)).observe(modal, { attributes: true, attributeFilter: ['open'] });
  }

  initSplitHeadings();
  initReveal();
  initSky($('sky'));
  initHero();
  initProjection();
  initDustDemo();
  initDiagnostic();
  initSpecStack();
  initCompare();
  initSystem({ house });
  initToolArt();
  renderCoverageRadar($('coverage-radar'));
  initMarquee();
  initCta();
  initFooterWord();
  initNavChrome({ setNavCurrent });
  document.querySelectorAll('[data-magnetic]').forEach((el) => magnetic(el));

  document.querySelectorAll('input[type="range"].range').forEach((input) => {
    setRangeFill(input);
    input.addEventListener('input', () => setRangeFill(input));
  });

  runIntro();
  window.__agrosolReady = true;
}
