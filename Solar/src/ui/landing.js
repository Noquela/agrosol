/**
 * Efeitos e interações da página inicial:
 * - Campo solar animado no topo (canvas 2D, pausa fora da tela, respeita "reduzir movimento")
 * - Demonstração do kit autolimpante e gráficos que animam uma vez ao entrar na tela
 * - Radar de atendimento desenhado a partir das coordenadas reais dos polos
 * - Comportamento da navegação (fundo sólido ao rolar, menu no celular, seção atual)
 */

import { LOCATIONS } from '../data/hspData.js';
import { animateNumber, escapeHtml, prefersReducedMotion } from '../utils/dom.js';

/** Preenche a trilha do controle deslizante até a posição atual (variável CSS --p). */
export function setRangeFill(input) {
  if (!input) return;
  const min = Number(input.min) || 0;
  const max = Number(input.max) || 100;
  const pct = ((Number(input.value) - min) / (max - min)) * 100;
  input.style.setProperty('--p', `${Math.min(100, Math.max(0, pct)).toFixed(1)}%`);
}

/* ------------------------------------------------------------------ */
/* Campo solar animado                                                 */
/* ------------------------------------------------------------------ */
function initHeroCanvas(canvas) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const reduce = prefersReducedMotion();
  let W = 0;
  let H = 0;
  let dpr = 1;
  let raf = 0;
  let visible = true;
  let pointerX = 0;
  let easedX = 0;
  let startTime = performance.now();
  // O sol nasce por trás da ficha de pré-dimensionamento: a posição acompanha o layout
  const sheet = document.getElementById('quick-calc');
  let anchor = null;

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    W = Math.max(1, Math.round(rect.width));
    H = Math.max(1, Math.round(rect.height));
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (sheet) {
      const s = sheet.getBoundingClientRect();
      anchor = s.width > 0 ? { x: s.left + s.width / 2 - rect.left, y: s.top - rect.top } : null;
    }
    if (reduce) draw(0);
  };

  const mix = (a, b, t) => a + (b - a) * t;

  function draw(now) {
    const t = reduce ? 0 : (now - startTime) / 1000;
    easedX += (pointerX - easedX) * 0.05;

    const narrow = W < 980;
    const sunR = Math.min(W, H) * (narrow ? 0.11 : 0.1);
    const sunX = (anchor ? anchor.x : W * 0.72) + easedX * 10;
    const sunY = anchor ? anchor.y + sunR * 0.12 : H * 0.3;
    const horizon = Math.max(H * 0.57, sunY + sunR * 0.7);
    const vx = sunX - easedX * 30;

    // Céu
    const sky = ctx.createLinearGradient(0, 0, 0, horizon);
    sky.addColorStop(0, '#040A07');
    sky.addColorStop(0.55, '#0A1D15');
    sky.addColorStop(1, '#1C3A26');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, horizon + 1);

    // Brilho do sol
    const glow = ctx.createRadialGradient(sunX, sunY, 0, sunX, sunY, sunR * 7.5);
    glow.addColorStop(0, 'rgba(255, 196, 70, 0.9)');
    glow.addColorStop(0.12, 'rgba(255, 160, 30, 0.5)');
    glow.addColorStop(0.4, 'rgba(255, 120, 20, 0.14)');
    glow.addColorStop(1, 'rgba(255, 120, 20, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, horizon + 1);

    // Feixes de luz (fixos)
    ctx.save();
    ctx.translate(sunX, sunY);
    ctx.rotate(0.2);
    for (let i = 0; i < 16; i++) {
      ctx.rotate((Math.PI * 2) / 16);
      const beam = ctx.createLinearGradient(0, 0, sunR * 7, 0);
      beam.addColorStop(0, 'rgba(255, 210, 110, 0.07)');
      beam.addColorStop(1, 'rgba(255, 210, 110, 0)');
      ctx.fillStyle = beam;
      ctx.beginPath();
      ctx.moveTo(sunR * 1.1, -sunR * 0.05);
      ctx.lineTo(sunR * 7, -sunR * (i % 2 ? 0.5 : 0.9));
      ctx.lineTo(sunR * 7, sunR * (i % 2 ? 0.5 : 0.9));
      ctx.lineTo(sunR * 1.1, sunR * 0.05);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // Disco do sol
    const disc = ctx.createRadialGradient(sunX, sunY - sunR * 0.2, sunR * 0.1, sunX, sunY, sunR);
    disc.addColorStop(0, '#FFF3C4');
    disc.addColorStop(0.55, '#FFC53D');
    disc.addColorStop(1, '#FF9A1F');
    ctx.fillStyle = disc;
    ctx.beginPath();
    ctx.arc(sunX, sunY, sunR, 0, Math.PI * 2);
    ctx.fill();

    // Serras ao fundo
    ctx.fillStyle = '#0B2016';
    ctx.beginPath();
    ctx.moveTo(0, horizon + 1);
    for (let x = 0; x <= W; x += 24) {
      const y = horizon - 10 - Math.sin(x * 0.006 + 1.3) * 9 - Math.sin(x * 0.017) * 5 - Math.sin(x * 0.041 + 2) * 2;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(W, horizon + 1);
    ctx.closePath();
    ctx.fill();

    // Solo
    const ground = ctx.createLinearGradient(0, horizon, 0, H);
    ground.addColorStop(0, '#0C2218');
    ground.addColorStop(1, '#040A07');
    ctx.fillStyle = ground;
    ctx.fillRect(0, horizon, W, H - horizon);

    // Fileiras de módulos em perspectiva, avançando lentamente em direção à câmera
    const fy = H - horizon; // em z = 1 a fileira toca a base da tela
    const fx = W * (narrow ? 1.5 : 0.92);
    const pitchZ = 0.62;
    const depthZ = 0.44;
    const pitchX = 0.26;
    const panelX = 0.23;
    const phase = (t * 0.07) % pitchZ;
    const rows = 26;
    const sigma = W * 0.2;

    for (let i = rows; i >= 0; i--) {
      const zNear = 0.72 + i * pitchZ - phase;
      const zFar = zNear + depthZ;
      if (zNear <= 0.3) continue;
      const yNear = horizon + fy / zNear;
      const yFar = horizon + fy / zFar;
      if (yFar > H + 4) continue;

      const fog = Math.min(1, Math.max(0, (zNear - 1) / 13)); // 0 = perto, 1 = longe
      const base = [mix(13, 28, fog), mix(44, 62, fog), mix(72, 56, fog)];
      const shimmer = 0.5 + 0.5 * Math.sin(t * 1.3 - zNear * 1.7);

      const xLeft = ((0 - vx) * zNear) / fx;
      const xRight = ((W - vx) * zNear) / fx;
      const jStart = Math.floor(xLeft / pitchX) - 1;
      const jEnd = Math.ceil(xRight / pitchX) + 1;
      const detailed = zNear < 7.5;
      const stepJ = detailed ? 1 : Math.max(1, Math.round((jEnd - jStart) / 18));

      for (let j = jStart; j <= jEnd; j += stepJ) {
        const x0 = j * pitchX;
        const x1 = x0 + (detailed ? panelX : pitchX * stepJ - 0.03);
        const ax = vx + (fx * x0) / zNear;
        const bx = vx + (fx * x1) / zNear;
        const cx = vx + (fx * x1) / zFar;
        const dx = vx + (fx * x0) / zFar;
        if (bx < -40 || ax > W + 40) continue;

        const mid = (ax + bx) / 2;
        const spec = Math.exp(-Math.pow((mid - sunX) / sigma, 2)) * (0.16 + 0.5 * fog) * (0.7 + 0.3 * shimmer);
        const r = Math.round(mix(base[0], 255, spec));
        const g = Math.round(mix(base[1], 190, spec));
        const b = Math.round(mix(base[2], 80, spec));

        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.beginPath();
        ctx.moveTo(ax, yNear);
        ctx.lineTo(bx, yNear);
        ctx.lineTo(cx, yFar);
        ctx.lineTo(dx, yFar);
        ctx.closePath();
        ctx.fill();

        if (detailed && zNear < 4.5) {
          // Linha de células no meio do módulo e borda clara
          ctx.strokeStyle = `rgba(255,255,255,${0.1 - fog * 0.08})`;
          ctx.lineWidth = 1;
          ctx.stroke();
          const zMid = (zNear + zFar) / 2;
          const yMid = horizon + fy / zMid;
          ctx.beginPath();
          ctx.moveTo(vx + (fx * x0) / zMid, yMid);
          ctx.lineTo(vx + (fx * x1) / zMid, yMid);
          ctx.stroke();
        }
      }
    }

    // Neblina quente no horizonte
    const haze = ctx.createLinearGradient(0, horizon - 30, 0, horizon + H * 0.16);
    haze.addColorStop(0, 'rgba(255, 170, 60, 0)');
    haze.addColorStop(0.35, 'rgba(255, 170, 60, 0.2)');
    haze.addColorStop(1, 'rgba(255, 170, 60, 0)');
    ctx.fillStyle = haze;
    ctx.fillRect(0, horizon - 30, W, H * 0.16 + 30);
  }

  const loop = (now) => {
    if (!visible || document.hidden) {
      raf = 0;
      return;
    }
    draw(now);
    raf = requestAnimationFrame(loop);
  };
  const start = () => {
    if (!raf && !reduce) raf = requestAnimationFrame(loop);
  };

  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  if (sheet) ro.observe(sheet);
  // As fontes mudam a altura do texto e, com ela, a posição da ficha
  document.fonts?.ready.then(resize);
  resize();

  new IntersectionObserver(
    ([entry]) => {
      visible = entry.isIntersecting;
      if (visible) start();
    },
    { threshold: 0 }
  ).observe(canvas);
  document.addEventListener('visibilitychange', start);

  canvas.parentElement.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse') pointerX = e.clientX / Math.max(1, W) - 0.5;
  });

  start();
}

/* ------------------------------------------------------------------ */
/* Gráficos que animam uma única vez ao entrar na tela (.reveal)       */
/* ------------------------------------------------------------------ */
function initReveal() {
  const items = Array.from(document.querySelectorAll('.reveal'));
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
    { threshold: 0.3 }
  );
  items.forEach((el) => io.observe(el));
}

/* ------------------------------------------------------------------ */
/* Demonstração do kit autolimpante                                    */
/* ------------------------------------------------------------------ */
function initDustDemo() {
  const demo = document.getElementById('dust-demo');
  const btn = document.getElementById('dust-btn');
  const meter = document.getElementById('dust-meter-value');
  if (!demo || !btn || !meter) return;

  let clean = false;
  meter._numValue = 93;

  btn.addEventListener('click', () => {
    clean = !clean;
    if (clean) {
      demo.classList.add('is-washing', 'is-clean');
      animateNumber(meter, 100, (v) => `${Math.round(v)}%`, 1600);
      btn.lastChild.textContent = ' Simular poeira de novo';
      setTimeout(() => demo.classList.remove('is-washing'), 1800);
    } else {
      demo.classList.remove('is-clean', 'is-washing');
      animateNumber(meter, 93, (v) => `${Math.round(v)}%`, 900);
      btn.lastChild.textContent = ' Acionar kit autolimpante';
    }
  });
}

/* ------------------------------------------------------------------ */
/* Radar de atendimento (posições reais a partir de Campinas)          */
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

  const cities = LOCATIONS.filter((l) => RADAR_NAMES[l.id]).map((l) => {
    const dx = (l.lon - home.lon) * kmPerDegLon;
    const dy = (l.lat - home.lat) * kmPerDegLat;
    return {
      name: RADAR_NAMES[l.id],
      km: Math.round(Math.hypot(dx, dy)),
      x: cx + dx * scale,
      y: cy - dy * scale,
      left: dx < 8,
    };
  });

  const rings = [50, 100, 150, 200, 250]
    .map(
      (km) => `
        <circle class="radar-ring" cx="${cx}" cy="${cy}" r="${(km * scale).toFixed(1)}"/>
        <text class="radar-ring-label" x="${cx + 5}" y="${(cy - km * scale - 4).toFixed(1)}">${km} km</text>`
    )
    .join('');

  const links = cities.map((c) => `<line class="radar-link" x1="${cx}" y1="${cy}" x2="${c.x.toFixed(1)}" y2="${c.y.toFixed(1)}"/>`).join('');

  const dots = cities
    .map((c) => {
      const tx = c.left ? c.x - 10 : c.x + 10;
      const anchor = c.left ? 'end' : 'start';
      return `
        <g class="radar-city">
          <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="3.5"/>
          <text x="${tx.toFixed(1)}" y="${(c.y - 1).toFixed(1)}" text-anchor="${anchor}">${escapeHtml(c.name)}</text>
          <text class="dist" x="${tx.toFixed(1)}" y="${(c.y + 11).toFixed(1)}" text-anchor="${anchor}">${c.km} km</text>
        </g>`;
    })
    .join('');

  el.innerHTML = `
    <svg viewBox="0 12 500 316" role="img" aria-label="Diagrama dos polos atendidos a partir de Campinas: ${cities.map((c) => `${c.name} a ${c.km} km`).join(', ')}">
      ${rings}
      <line class="radar-ring" x1="20" y1="${cy}" x2="480" y2="${cy}"/>
      <line class="radar-ring" x1="${cx}" y1="20" x2="${cx}" y2="330"/>
      ${links}
      ${dots}
      <g class="radar-home">
        <rect x="${cx - 5.5}" y="${cy - 5.5}" width="11" height="11"/>
        <text x="${cx}" y="${cy + 27}" text-anchor="middle">Campinas</text>
      </g>
    </svg>
  `;
}

/* ------------------------------------------------------------------ */
/* Navegação                                                           */
/* ------------------------------------------------------------------ */
function initNavChrome({ setNavCurrent }) {
  const nav = document.getElementById('site-nav');
  const burger = document.getElementById('nav-burger');
  const menu = document.getElementById('mobile-menu');

  const syncSolid = () => {
    const isHome = document.body.dataset.view === 'home';
    nav.classList.toggle('is-solid', !isHome || window.scrollY > 24 || !menu.hidden);
  };
  window.addEventListener('scroll', syncSolid, { passive: true });
  new MutationObserver(syncSolid).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });

  const setMenu = (open) => {
    menu.hidden = !open;
    burger.setAttribute('aria-expanded', String(open));
    burger.setAttribute('aria-label', open ? 'Fechar menu' : 'Abrir menu');
    burger.querySelector('use').setAttribute('href', open ? '#i-x' : '#i-menu');
    document.documentElement.style.overflow = open ? 'hidden' : '';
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
  if ('IntersectionObserver' in window) {
    const visible = new Map();
    const io = new IntersectionObserver(
      (entries) => {
        if (document.body.dataset.view !== 'home') return;
        entries.forEach((en) => visible.set(en.target.id, en.isIntersecting ? en.intersectionRatio : 0));
        let best = null;
        let bestRatio = 0;
        visible.forEach((ratio, id) => {
          if (ratio > bestRatio) {
            bestRatio = ratio;
            best = id;
          }
        });
        setNavCurrent(best ? spy[best] || null : null);
      },
      { rootMargin: '-35% 0px -45% 0px', threshold: [0, 0.2, 0.6, 1] }
    );
    Object.keys(spy).forEach((id) => {
      const el = document.getElementById(id);
      if (el) io.observe(el);
    });
    ['sec-hero', 'sec-ferramentas', 'sec-faq', 'sec-cta'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) io.observe(el);
    });
  }

  syncSolid();
}

export function initLanding({ setNavCurrent }) {
  initHeroCanvas(document.getElementById('hero-canvas'));
  initReveal();
  initDustDemo();
  renderCoverageRadar(document.getElementById('coverage-radar'));
  initNavChrome({ setNavCurrent });
  document.querySelectorAll('input[type="range"].range').forEach((input) => {
    setRangeFill(input);
    input.addEventListener('input', () => setRangeFill(input));
  });
}
