/**
 * Maquete da propriedade: quadros renderizados no Blender (Cycles), trocados conforme a rolagem.
 *
 * As imagens têm fundo transparente e são desenhadas num canvas 2D fixo, dentro do retângulo
 * que a página indicar (`viewRect`). Sobre o quadro, o canvas desenha o que precisa ser vivo:
 * a quantidade de módulos no telhado, os pulsos de energia nos cabos e o jato do kit autolimpante.
 * As posições na tela (âncoras, cabos, cantos dos módulos) vêm do manifesto exportado junto com os quadros.
 *
 * Sequências: 'h' abertura (amanhecer → telhado), 's' caminho da energia (etapas e voos entre elas),
 * 'c' chamada final (entardecer → noite).
 */

const BASE = new URL('../../assets/maquete/', import.meta.url).href;
const ASPECT = 3 / 2;
export const STEP_KEYS = ['panels', 'cleaning', 'stringbox', 'inverter', 'qdc', 'meter', 'grid', 'night'];
const TRANS = 5; // quadros de voo entre duas etapas
const COLORS = { cc: '#E2572B', ca: '#1F9D63', net: '#2F7BE8' };

/** Cabos que pulsam em cada etapa: [caminho, cor, invertido]. */
const FLOWS = {
  panels: [['cc', 'cc', false]],
  cleaning: [],
  stringbox: [['cc', 'cc', false]],
  inverter: [['cc', 'cc', false], ['ca', 'ca', false]],
  qdc: [['ca', 'ca', false], ['cargas', 'ca', false], ['saida', 'ca', false]],
  meter: [['saida', 'ca', false]],
  grid: [['saida', 'ca', false], ['rede', 'ca', false]],
  night: [['rede', 'net', true], ['saida', 'net', true], ['cargas', 'net', false]],
};
const FLOWS_NIGHT = [['rede', 'net', true], ['saida', 'net', true], ['cargas', 'net', false]];

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const mixHex = (a, b, t) => {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return `#${pa.map((v, i) => Math.round(lerp(v, pb[i], t)).toString(16).padStart(2, '0')).join('')}`;
};

/** Tenta o primeiro quadro em AVIF; se o navegador não abrir, a maquete usa WebP. */
function supportsAvif(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img.width > 1);
    img.onerror = () => resolve(false);
    img.src = url;
  });
}

/**
 * Cria o reprodutor. Devolve `null` se o manifesto não carregar (a página segue sem a maquete).
 */
export async function createMaquete(canvas, { reducedMotion = false } = {}) {
  let manifest;
  try {
    const res = await fetch(`${BASE}frames.json`);
    if (!res.ok) throw new Error(String(res.status));
    manifest = await res.json();
  } catch {
    return null;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  // Telas estreitas recebem os quadros menores; sem AVIF, só existe o conjunto menor em WebP
  let sizeKey = window.innerWidth < 700 ? 's' : 'l';
  const avif = await supportsAvif(`${BASE}${sizeKey}/h/00.avif`);
  if (!avif) sizeKey = 's';

  const meta = manifest.meta;
  const F = manifest.frames;
  const state = { active: false, seq: 'h', t: 0, pos: 0, night: false, modules: 32, viewRect: null, pointerX: 0, pointerY: 0 };
  const listeners = [];
  let dpr = 1;
  let raf = 0;
  let dirty = true;
  let running = false;
  let nightMix = 0; // 0 dia, 1 noite (transição do botão Dia/Noite)
  let shownModules = 32; // quantidade exibida, anima até state.modules
  let lastTime = 0;
  let current = null; // { a, b, mix, rect, rec, still }

  /* ------------------------------ imagens ------------------------------ */
  const images = new Map(); // nome → { img, ready }

  const frameUrl = (name) => `${BASE}${sizeKey}/${name}.${avif ? 'avif' : 'webp'}`;

  function load(name) {
    let entry = images.get(name);
    if (entry) return entry;
    const img = new Image();
    img.decoding = 'async';
    entry = { img, ready: false };
    images.set(name, entry);
    img.src = frameUrl(name);
    (img.decode ? img.decode() : new Promise((r) => (img.onload = r)))
      .then(() => {
        entry.ready = true;
        dirty = true;
        schedule();
      })
      .catch(() => {
        entry.failed = true;
      });
    return entry;
  }

  const seqNames = {
    h: [...Array.from({ length: meta.hero }, (_, i) => `h/${String(i).padStart(2, '0')}`), 'h/all', 'h/none'],
    c: Array.from({ length: meta.cta }, (_, i) => `c/${String(i).padStart(2, '0')}`),
    s: [],
  };
  STEP_KEYS.forEach((key, i) => {
    seqNames.s.push(`s/s${i}`);
    if (i < STEP_KEYS.length - 1) for (let j = 0; j < TRANS; j++) seqNames.s.push(`s/t${i}_${j}`);
  });

  const preloaded = new Set();
  /** Carrega a sequência inteira em segundo plano, poucos quadros por vez, a partir do quadro atual. */
  function preload(seq) {
    if (preloaded.has(seq)) return;
    preloaded.add(seq);
    const names = seqNames[seq].slice();
    let i = 0;
    const next = () => {
      if (i >= names.length) return;
      const entry = load(names[i++]);
      entry.img.addEventListener('load', next, { once: true });
      entry.img.addEventListener('error', next, { once: true });
      if (entry.ready || entry.failed) next();
    };
    for (let k = 0; k < 4; k++) next();
  }

  /* ------------------------------ quadro atual ------------------------------ */
  function resolve() {
    const s = state;
    if (s.seq === 'h' || s.seq === 'c') {
      const n = s.seq === 'h' ? meta.hero : meta.cta;
      const f = clamp(s.t) * (n - 1);
      const i = Math.min(n - 1, Math.floor(f));
      const j = Math.min(n - 1, i + 1);
      const name = (k) => `${s.seq}/${String(k).padStart(2, '0')}`;
      return { a: name(i), b: name(j), mix: f - i, still: null, roof: s.seq === 'h' && f > n - 1.5 ? clamp(f - (n - 2)) : 0 };
    }
    const max = STEP_KEYS.length - 1;
    const p = clamp(s.pos, 0, max);
    const k = Math.min(max - 1, Math.floor(p));
    const frac = p - k;
    if (frac < 0.004 || p >= max) {
      const idx = p >= max ? max : k;
      return { a: `s/s${idx}`, b: `s/s${idx}`, mix: 0, still: idx, roof: idx === 0 ? 1 : 0 };
    }
    // Entre duas etapas: [etapa k, 5 quadros de voo, etapa k+1]
    const chain = [`s/s${k}`, ...Array.from({ length: TRANS }, (_, j) => `s/t${k}_${j}`), `s/s${k + 1}`];
    const f = frac * (chain.length - 1);
    const i = Math.min(chain.length - 2, Math.floor(f));
    return { a: chain[i], b: chain[i + 1], mix: f - i, still: null, roof: k === 0 ? clamp(1 - frac * 6) : 0 };
  }

  /** Retângulo de destino (px CSS): o quadro 3:2 inteiro dentro do viewRect, com leve paralaxe. */
  function destRect() {
    const vr = state.viewRect || { x: 0, y: 0, width: canvas.clientWidth, height: canvas.clientHeight };
    let w = vr.width;
    let h = w / ASPECT;
    if (h > vr.height) {
      h = vr.height;
      w = h * ASPECT;
    }
    const par = reducedMotion ? 0 : 7;
    return { x: vr.x + (vr.width - w) / 2 - state.pointerX * par, y: vr.y + (vr.height - h) / 2 - state.pointerY * par * 0.6, w, h };
  }

  const best = (name, fallback) => {
    const e = images.get(name) || load(name);
    if (e.ready) return e.img;
    const f = fallback && images.get(fallback);
    return f && f.ready ? f.img : null;
  };

  /* ------------------------------ desenho ------------------------------ */
  function drawModules(rect, alpha) {
    // Telhado com a quantidade de módulos da estimativa: base sem módulos + recorte da versão com todos
    const none = best('h/none');
    const all = best('h/all');
    const rec = F['h/all'];
    if (!none || !all || !rec || !rec.quads) return false;
    ctx.globalAlpha = alpha;
    ctx.drawImage(none, rect.x, rect.y, rect.w, rect.h);
    const full = Math.floor(shownModules);
    const part = shownModules - full;
    const quads = rec.quads;
    const path = (i, grow = 1) => {
      const q = quads[i];
      const cx = (q[0] + q[2] + q[4] + q[6]) / 4;
      const cy = (q[1] + q[3] + q[5] + q[7]) / 4;
      for (let k = 0; k < 4; k++) {
        const x = rect.x + (cx + (q[k * 2] - cx) * grow) * rect.w;
        const y = rect.y + (cy + (q[k * 2 + 1] - cy) * grow) * rect.h;
        if (k === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    };
    const n = Math.min(quads.length, full);
    if (n > 0) {
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i < n; i++) path(i, 1.035);
      ctx.clip();
      ctx.drawImage(all, rect.x, rect.y, rect.w, rect.h);
      ctx.restore();
    }
    if (part > 0.01 && full < quads.length) {
      // o próximo módulo entra crescendo
      ctx.save();
      ctx.beginPath();
      path(full, 1.035 * (0.4 + 0.6 * part));
      ctx.clip();
      ctx.globalAlpha = alpha * part;
      ctx.drawImage(all, rect.x, rect.y, rect.w, rect.h);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
    return true;
  }

  function drawFlows(rect, rec, flows, time) {
    if (!rec || !rec.p) return;
    const k = rect.w / 900;
    for (const [pathName, color, reversed] of flows) {
      let pts = rec.p[pathName];
      if (!pts || pts.length < 2) continue;
      if (reversed) pts = pts.slice().reverse();
      // trechos visíveis (o cabo some atrás de paredes e telhados)
      let run = [];
      const runs = [];
      for (const p of pts) {
        if (p[2]) run.push([rect.x + p[0] * rect.w, rect.y + p[1] * rect.h]);
        else if (run.length) {
          if (run.length > 1) runs.push(run);
          run = [];
        }
      }
      if (run.length > 1) runs.push(run);
      let offset = 0;
      for (const r of runs) {
        let len = 0;
        for (let i = 1; i < r.length; i++) len += Math.hypot(r[i][0] - r[i - 1][0], r[i][1] - r[i - 1][1]);
        if (len < 6) continue;
        ctx.beginPath();
        r.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        // linha de base discreta e traços correndo no sentido da energia
        ctx.setLineDash([]);
        ctx.strokeStyle = color === 'net' ? 'rgba(47,123,232,0.28)' : color === 'cc' ? 'rgba(226,87,43,0.28)' : 'rgba(31,157,99,0.3)';
        ctx.lineWidth = Math.max(1.5, 2.2 * k);
        ctx.stroke();
        const dash = Math.max(8, 15 * k);
        const gap = Math.max(26, 54 * k);
        ctx.setLineDash([dash, gap]);
        ctx.lineDashOffset = -(reducedMotion ? 0 : time * 0.07 * Math.max(0.7, k)) + offset;
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = Math.max(3.6, 5.4 * k);
        ctx.stroke();
        ctx.strokeStyle = COLORS[color];
        ctx.lineWidth = Math.max(2.2, 3.4 * k);
        ctx.stroke();
        ctx.setLineDash([]);
        offset += len;
      }
    }
  }

  function drawSpray(rect, rec, time) {
    const a = rec && rec.p && rec.p.bicos;
    const b = rec && rec.p && rec.p.bicos_fim;
    if (!a || !b) return;
    const k = rect.w / 900;
    ctx.lineCap = 'round';
    for (let n = 0; n < a.length; n++) {
      const x0 = rect.x + a[n][0] * rect.w;
      const y0 = rect.y + a[n][1] * rect.h;
      const x1 = rect.x + b[n][0] * rect.w;
      const y1 = rect.y + b[n][1] * rect.h;
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len = Math.hypot(dx, dy);
      const nx = -dy / len;
      const ny = dx / len;
      for (let j = 0; j < 22; j++) {
        // cada gota percorre o telhado abrindo em leque; fase própria para o jato não pulsar em bloco
        const seed = (n * 31 + j * 17) % 97;
        const life = reducedMotion ? (j + 0.5) / 22 : (time * 0.00055 + seed / 97 + j / 22) % 1;
        const spread = ((seed % 13) / 6 - 1) * len * 0.2 * life;
        const along = life * (0.55 + (seed % 7) / 16);
        const px = x0 + dx * along + nx * spread;
        const py = y0 + dy * along + ny * spread;
        const tail = Math.max(5, 12 * k) * (0.5 + life);
        ctx.strokeStyle = `rgba(226,244,255,${(0.95 * (1 - life) ** 1.2).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.3, 2.1 * k);
        ctx.beginPath();
        ctx.moveTo(px - (dx / len) * tail, py - (dy / len) * tail);
        ctx.lineTo(px, py);
        ctx.stroke();
      }
    }
  }

  function draw(time) {
    const cssW = canvas.clientWidth;
    const cssH = canvas.clientHeight;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    if (!state.active) return;

    const r = resolve();
    const rect = destRect();
    // Quadros de perto ocupam o retângulo todo: cantos arredondados, como uma foto.
    // Nos quadros da propriedade inteira a margem é transparente e o recorte não aparece.
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(rect.x, rect.y, rect.w, rect.h, Math.max(8, rect.w * 0.014));
    ctx.clip();
    const nightStill = r.still !== null && r.still < STEP_KEYS.length - 1 ? `s/s${r.still}n` : null;
    const useNight = nightStill && nightMix > 0.002;
    if (useNight) load(nightStill);

    // quadro de base (ou o telhado com módulos ao vivo), o seguinte por cima e, se for o caso, a versão noturna
    const liveRoof = r.roof > 0.01 && nightMix < 0.5 && Math.abs(shownModules - 32) > 0.01;
    let drawn = false;
    const imgA = best(r.a, r.b);
    if (imgA) {
      ctx.drawImage(imgA, rect.x, rect.y, rect.w, rect.h);
      drawn = true;
    }
    if (r.mix > 0.004) {
      const imgB = best(r.b);
      if (imgB) {
        ctx.globalAlpha = r.mix;
        ctx.drawImage(imgB, rect.x, rect.y, rect.w, rect.h);
        ctx.globalAlpha = 1;
      }
    }
    if (liveRoof) drawModules(rect, r.roof);
    if (useNight) {
      const imgN = best(nightStill);
      if (imgN) {
        ctx.globalAlpha = nightMix;
        ctx.drawImage(imgN, rect.x, rect.y, rect.w, rect.h);
        ctx.globalAlpha = 1;
      }
    }

    const recName = useNight && nightMix > 0.5 ? nightStill : r.mix > 0.5 ? r.b : r.a;
    const rec = F[recName] || F[r.a];
    current = { ...r, rect, rec, drawn };

    // camadas vivas: só quando a câmera está parada numa etapa
    if (r.still !== null) {
      const key = STEP_KEYS[r.still];
      const stillRec = nightMix > 0.5 && nightStill ? F[nightStill] : F[`s/s${r.still}`];
      if (key === 'cleaning' && nightMix < 0.5) drawSpray(rect, stillRec, time);
      drawFlows(rect, stillRec, key === 'night' || nightMix > 0.5 ? (key === 'night' ? FLOWS.night : FLOWS_NIGHT) : FLOWS[key], time);
    }
    ctx.restore();
    listeners.forEach((fn) => fn());
  }

  /* ------------------------------ laço ------------------------------ */
  const animating = () => {
    if (!state.active) return false;
    if (Math.abs(nightTarget() - nightMix) > 0.002 || Math.abs(state.modules - shownModules) > 0.01) return true;
    if (reducedMotion) return false;
    const r = current;
    return Boolean(r && r.still !== null && state.seq === 's');
  };
  const nightTarget = () => (state.seq === 's' && state.night ? 1 : 0);

  function frame(time) {
    raf = 0;
    const dt = Math.min(64, time - (lastTime || time));
    lastTime = time;
    const nt = nightTarget();
    nightMix = reducedMotion ? nt : nightMix + clamp((nt - nightMix) * 1, -dt / 700, dt / 700);
    const target = clamp(state.modules, 0, meta.capacity);
    if (reducedMotion) shownModules = target;
    else {
      const diff = target - shownModules;
      const step = Math.sign(diff) * Math.max(0.6, Math.abs(diff) * 0.22) * (dt / 16);
      shownModules = Math.abs(diff) <= Math.abs(step) ? target : shownModules + step;
    }
    draw(time);
    dirty = false;
    if (running && animating()) schedule();
  }

  function schedule() {
    if (!raf && running) raf = requestAnimationFrame(frame);
  }

  function resize() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(canvas.clientWidth * dpr);
    const h = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    dirty = true;
    schedule();
  }

  /* ------------------------------ céu ------------------------------ */
  const SKY = {
    dawn: ['#F8DFC8', '#F6EEE2'],
    day: ['#E9F0F1', '#F4F1E8'],
    gold: ['#F5D7B0', '#F4E6D0'],
    night: ['#0C1530', '#1B2A4E'],
  };

  function palette() {
    const rec = current && current.rec;
    const day = rec ? rec.day : 0.3;
    let night = rec ? rec.night : 0;
    if (state.seq === 's' && current && current.still !== null && current.still < STEP_KEYS.length - 1) night = nightMix;
    let top;
    let bottom;
    if (day < 0.5) {
      const t = clamp((day - 0.27) / 0.07);
      top = mixHex(SKY.dawn[0], SKY.day[0], t);
      bottom = mixHex(SKY.dawn[1], SKY.day[1], t);
    } else {
      const t = clamp((day - 0.62) / 0.1);
      top = mixHex(SKY.day[0], SKY.gold[0], t);
      bottom = mixHex(SKY.day[1], SKY.gold[1], t);
    }
    top = mixHex(top, SKY.night[0], night);
    bottom = mixHex(bottom, SKY.night[1], night);
    const dark = night > 0.42;
    return { top, bottom, ink: dark ? '#F2F5EF' : '#0F1B15', ink2: dark ? '#C4CFDD' : '#46544C', night: dark };
  }

  /* ------------------------------ API ------------------------------ */
  const controller = {
    capacity: meta.capacity,
    state,
    set(partial) {
      let changed = false;
      for (const key in partial) {
        const v = partial[key];
        if (v === undefined) continue;
        if (key === 'viewRect') {
          const o = state.viewRect;
          if (!v || !o || Math.abs(o.x - v.x) > 0.25 || Math.abs(o.y - v.y) > 0.25 || Math.abs(o.width - v.width) > 0.25 || Math.abs(o.height - v.height) > 0.25) {
            state.viewRect = v ? { ...v } : null;
            changed = true;
          }
        } else if (state[key] !== v) {
          state[key] = v;
          changed = true;
        }
      }
      if (!changed) return;
      if (state.active) preload(state.seq);
      dirty = true;
      schedule();
    },
    /** Ponto da maquete na tela (px CSS relativos ao canvas). */
    anchor(key) {
      if (!current || !current.rec) return { x: 0, y: 0, visible: false };
      const rect = current.rect;
      const p = key === 'sun' ? current.rec.sun : current.rec.a[key];
      if (!p) return { x: 0, y: 0, visible: false };
      // Só conta como visível o que está dentro do quadro (o sol pode estar fora dele)
      const inside = key === 'sun' || (p[0] > 0.03 && p[0] < 0.97 && p[1] > 0.03 && p[1] < 0.97);
      return { x: rect.x + p[0] * rect.w, y: rect.y + p[1] * rect.h, visible: Boolean(p[2]) && inside && state.active };
    },
    /** Equipamento sob o ponteiro (só com a câmera parada numa etapa). */
    pick(clientX, clientY) {
      if (!current || !current.rec || state.seq !== 's') return null;
      const box = canvas.getBoundingClientRect();
      const x = clientX - box.left;
      const y = clientY - box.top;
      const rect = current.rect;
      let bestKey = null;
      let bestDist = Math.max(46, rect.w * 0.075);
      for (const key of STEP_KEYS) {
        if (key === 'night') continue;
        const p = current.rec.a[key];
        if (!p || !p[2] || p[0] < 0.03 || p[0] > 0.97 || p[1] < 0.03 || p[1] > 0.97) continue;
        const d = Math.hypot(rect.x + p[0] * rect.w - x, rect.y + p[1] * rect.h - y);
        if (d < bestDist) {
          bestDist = d;
          bestKey = key;
        }
      }
      return bestKey;
    },
    palette,
    onFrame(fn) {
      listeners.push(fn);
    },
    resize,
    start() {
      running = true;
      schedule();
    },
    stop() {
      running = false;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    },
    destroy() {
      controller.stop();
      images.clear();
    },
    info() {
      return { loaded: [...images.values()].filter((e) => e.ready).length, total: images.size, size: sizeKey, format: avif ? 'avif' : 'webp', frame: current ? current.a : null };
    },
  };

  // O primeiro quadro da abertura carrega já; o resto vem quando a sequência entra em cena
  load('h/00');
  resize();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) schedule();
  });
  return controller;
}
