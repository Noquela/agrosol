/**
 * "O que liga e quando" — régua de 24 horas + gráfico que cruza a geração solar de um dia médio
 * com o consumo nos horários marcados. O resultado é o fator de simultaneidade usado pelo motor.
 *
 * A estrutura é montada uma vez; `update(model)` só troca o que mudou, para não perder
 * o foco do teclado nem interromper um arraste em andamento.
 */

import { PALETTE } from '../utils/theme.js';
import { escapeHtml, fmtNum } from '../utils/dom.js';
import { HOURS_IN_DAY, USAGE_EXAMPLES, USAGE_SHARES, hoursFromMask, maskFromHours, describeMask } from '../utils/usageProfile.js';

const C_GEN = PALETTE.chartGeneration;
const C_CONS = PALETTE.chartConsumption;

const SHARE_LABELS = { 50: 'Metade', 70: 'A maior parte', 90: 'Quase tudo' };
const hourRange = (h) => `${h}h às ${h + 1}h`;
const kwh = (v) => `${fmtNum(v, v < 10 ? 1 : 0)} kWh`;
const pctText = (ratio) => `${Math.round(ratio * 100)}%`;

function niceStep(max, ticks = 3) {
  const raw = max / ticks;
  const pow = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1e-9))));
  const n = raw / pow;
  const nice = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
  return nice * pow;
}

/** Barra com o topo arredondado e a base reta, ancorada no eixo. */
function barPath(x, yTop, w, yBase, r = 3) {
  const h = yBase - yTop;
  if (h <= 0.2) return '';
  const rr = Math.min(r, w / 2, h);
  return `M${x},${yBase} V${yTop + rr} Q${x},${yTop} ${x + rr},${yTop} H${x + w - rr} Q${x + w},${yTop} ${x + w},${yTop + rr} V${yBase} Z`;
}

export function createUsageHours(root, handlers = {}) {
  if (!root) return { update() {} };

  root.innerHTML = `
    <div class="usage-head">
      <div>
        <h4 class="usage-title">O que liga e quando</h4>
        <p class="usage-help">Marque os horários em que os equipamentos que mais gastam energia ficam ligados. Clique em uma hora ou arraste para marcar várias.</p>
      </div>
      <div class="chart-legend usage-legend" aria-hidden="true">
        <span><i class="swatch" style="background:${C_CONS}"></i>Consumo coberto pelo sol na hora</span>
        <span><i class="swatch usage-swatch-grid"></i>Consumo que vem da rede</span>
        <span><i class="swatch swatch-line" style="background:${C_GEN}"></i>Geração solar</span>
      </div>
    </div>

    <div class="usage-examples" role="group" aria-label="Exemplos de rotina">
      <span class="usage-examples-label">Exemplos para começar:</span>
      ${USAGE_EXAMPLES.map((ex) => `<button type="button" class="preset-chip usage-chip" data-usage-example="${ex.id}">${escapeHtml(ex.label)}</button>`).join('')}
      <button type="button" class="btn btn-quiet usage-clear" data-usage-clear>Limpar horários</button>
    </div>

    <div class="usage-plot">
      <div class="chart-wrap usage-chart-wrap">
        <svg class="chart-svg usage-svg" role="img" aria-label="Geração solar e consumo por hora em um dia médio"></svg>
        <div class="chart-tip" role="tooltip"></div>
      </div>
      <div class="usage-ruler" role="group" aria-label="Horas do dia: marque quando os equipamentos ficam ligados">
        ${Array.from({ length: HOURS_IN_DAY }, (_, h) => `<button type="button" class="usage-hour" data-hour="${h}" aria-pressed="false" aria-label="${hourRange(h)}" tabindex="${h === 0 ? 0 : -1}"><span>${h}</span></button>`).join('')}
      </div>
      <div class="usage-ruler-caption" aria-hidden="true"><span>meia-noite</span><span>meio-dia</span><span>meia-noite</span></div>
    </div>

    <div class="usage-foot">
      <div class="usage-share">
        <span class="usage-share-label" id="usage-share-label">Quanto do consumo vem desses equipamentos?</span>
        <div class="segmented usage-share-options" role="group" aria-labelledby="usage-share-label">
          ${USAGE_SHARES.map((s) => `<button type="button" data-usage-share="${s}" aria-pressed="false">${SHARE_LABELS[s]} <small>${s}%</small></button>`).join('')}
        </div>
      </div>
      <div class="usage-result" aria-live="polite"></div>
    </div>

    <details class="chart-table usage-table">
      <summary>Ver dados em tabela</summary>
      <div class="table-scroll"><table class="data-table"></table></div>
    </details>
  `;

  const svg = root.querySelector('.usage-svg');
  const wrap = root.querySelector('.usage-chart-wrap');
  const tip = root.querySelector('.chart-tip');
  const ruler = root.querySelector('.usage-ruler');
  const hourBtns = Array.from(ruler.querySelectorAll('.usage-hour'));
  const resultEl = root.querySelector('.usage-result');
  const tableEl = root.querySelector('.data-table');
  const shareWrap = root.querySelector('.usage-share');

  let model = null;
  let hoursOn = new Array(HOURS_IN_DAY).fill(false);
  let geometry = null; // medidas do último desenho, para o tooltip
  let lastWidth = 0;

  const emitMask = () => handlers.onChange?.(maskFromHours(hoursOn.map((v, h) => (v ? h : -1)).filter((h) => h >= 0)));

  const paintHours = () => {
    hourBtns.forEach((btn, h) => {
      btn.classList.toggle('is-on', hoursOn[h]);
      btn.setAttribute('aria-pressed', String(hoursOn[h]));
    });
  };

  const setHour = (h, value) => {
    if (h < 0 || h >= HOURS_IN_DAY || hoursOn[h] === value) return false;
    hoursOn[h] = value;
    return true;
  };

  /* ---------- Marcar com mouse ou toque (clique e arraste) ---------- */
  let drag = null;
  const hourAt = (x, y) => {
    const el = document.elementFromPoint(x, y)?.closest?.('.usage-hour');
    return el && ruler.contains(el) ? Number(el.dataset.hour) : -1;
  };

  ruler.addEventListener('pointerdown', (e) => {
    const btn = e.target.closest('.usage-hour');
    if (!btn || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const h = Number(btn.dataset.hour);
    drag = { value: !hoursOn[h], last: h, pointerId: e.pointerId };
    setHour(h, drag.value);
    paintHours();
    emitMask();
  });

  window.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const h = hourAt(e.clientX, e.clientY);
    if (h < 0 || h === drag.last) return;
    // Preenche também as horas puladas quando o ponteiro anda rápido (saltos curtos, na mesma linha)
    const from = Math.min(drag.last, h);
    const to = Math.max(drag.last, h);
    let changed = false;
    if (to - from <= 4) {
      for (let i = from; i <= to; i++) changed = setHour(i, drag.value) || changed;
    } else {
      changed = setHour(h, drag.value);
    }
    drag.last = h;
    if (changed) {
      paintHours();
      emitMask();
    }
  });

  const endDrag = (e) => {
    if (drag && (!e || e.pointerId === drag.pointerId)) drag = null;
  };
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);

  // Clique vindo do teclado ou de leitor de tela (o do ponteiro já foi tratado no pointerdown)
  ruler.addEventListener('click', (e) => {
    const btn = e.target.closest('.usage-hour');
    if (!btn || e.detail !== 0) return;
    const h = Number(btn.dataset.hour);
    setHour(h, !hoursOn[h]);
    paintHours();
    emitMask();
  });

  /* ---------- Teclado: setas andam, Espaço marca, Shift+seta estende ---------- */
  const focusHour = (h) => {
    hourBtns.forEach((btn, i) => btn.setAttribute('tabindex', i === h ? '0' : '-1'));
    hourBtns[h].focus();
  };
  ruler.addEventListener('keydown', (e) => {
    const btn = e.target.closest('.usage-hour');
    if (!btn) return;
    const h = Number(btn.dataset.hour);
    let next = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (h + 1) % HOURS_IN_DAY;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (h + HOURS_IN_DAY - 1) % HOURS_IN_DAY;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = HOURS_IN_DAY - 1;
    if (next === null) return;
    e.preventDefault();
    if (e.shiftKey && setHour(next, hoursOn[h])) {
      paintHours();
      emitMask();
    }
    focusHour(next);
  });
  ruler.addEventListener('focusin', (e) => {
    const btn = e.target.closest('.usage-hour');
    if (btn) hourBtns.forEach((b) => b.setAttribute('tabindex', b === btn ? '0' : '-1'));
  });

  /* ---------- Exemplos, limpar, parcela ---------- */
  root.addEventListener('click', (e) => {
    const example = e.target.closest('[data-usage-example]');
    if (example) {
      const ex = USAGE_EXAMPLES.find((x) => x.id === example.dataset.usageExample);
      if (ex) handlers.onChange?.(maskFromHours(ex.hours));
      return;
    }
    if (e.target.closest('[data-usage-clear]')) {
      handlers.onChange?.(null);
      return;
    }
    const share = e.target.closest('[data-usage-share]');
    if (share) {
      handlers.onShare?.(Number(share.dataset.usageShare));
      return;
    }
    if (e.target.closest('[data-usage-use-hours]')) handlers.onUseHours?.();
  });

  /* ---------- Gráfico ---------- */
  function drawChart() {
    if (!model) return;
    const W = Math.round(wrap.clientWidth);
    if (W < 200) return; // etapa oculta: desenha quando aparecer
    lastWidth = W;
    const narrow = W < 560;
    const H = narrow ? 150 : 176;
    const pad = { top: 18, right: 8, bottom: 6, left: narrow ? 30 : 38 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;
    const slotW = plotW / HOURS_IN_DAY;
    const baseY = pad.top + plotH;

    const { genKwh, loadKwh, selfKwh, hasHours } = model;
    const rawMax = Math.max(...genKwh, ...(hasHours ? loadKwh : [0]), 0.5);
    const step = niceStep(rawMax * 1.12);
    const maxVal = Math.ceil((rawMax * 1.12) / step) * step;
    const yOf = (v) => baseY - (v / maxVal) * plotH;
    const xOf = (h) => pad.left + h * slotW;

    let grid = '';
    for (let v = 0; v <= maxVal + 1e-6; v += step) {
      const y = yOf(v).toFixed(1);
      grid += `<line class="${v === 0 ? 'axis-line' : 'grid-line'}" x1="${pad.left}" y1="${y}" x2="${W - pad.right}" y2="${y}"/>`;
      grid += `<text x="${pad.left - 6}" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end">${fmtNum(v, step < 1 ? 1 : 0)}</text>`;
    }
    grid += `<text class="usage-unit" x="${pad.left}" y="9">kWh por hora, em um dia médio</text>`;

    // Geração: área + linha pelos centros das horas (zero à noite)
    const pts = genKwh.map((v, h) => [xOf(h) + slotW / 2, yOf(v)]);
    const first = genKwh.findIndex((v) => v > 0);
    const last = HOURS_IN_DAY - 1 - [...genKwh].reverse().findIndex((v) => v > 0);
    let genLine = '';
    let genArea = '';
    if (first >= 0) {
      const seg = [[xOf(first), baseY], ...pts.slice(first, last + 1), [xOf(last + 1), baseY]];
      genLine = seg.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
      genArea = `${genLine} Z`;
    }

    const gap = 2; // respiro de superfície entre barras vizinhas
    const barW = Math.max(3, slotW - gap);
    let bars = '';
    let hits = '';
    for (let h = 0; h < HOURS_IN_DAY; h++) {
      const x = xOf(h) + gap / 2;
      if (hasHours) {
        const yLoad = yOf(loadKwh[h]);
        const ySelf = yOf(selfKwh[h]);
        // Parte de cima: vem da rede. Parte de baixo: coberta pela geração daquela hora.
        if (loadKwh[h] - selfKwh[h] > 1e-6) bars += `<path class="usage-bar-grid" d="${barPath(x, yLoad, barW, selfKwh[h] > 1e-6 ? ySelf : baseY)}"/>`;
        if (selfKwh[h] > 1e-6) bars += `<path class="usage-bar-self" d="${barPath(x, ySelf, barW, baseY, loadKwh[h] - selfKwh[h] > 1e-6 ? 0 : 3)}" fill="${C_CONS}"/>`;
      }
      hits += `<g data-idx="${h}"><rect class="band" x="${xOf(h).toFixed(1)}" y="${pad.top}" width="${slotW.toFixed(1)}" height="${plotH}"/><rect class="hit" x="${xOf(h).toFixed(1)}" y="${pad.top}" width="${slotW.toFixed(1)}" height="${plotH}"/></g>`;
    }

    // Rótulo direto da curva de geração, acima do pico
    let label = '';
    if (first >= 0) {
      const peak = genKwh.indexOf(Math.max(...genKwh));
      const lx = Math.min(W - pad.right - 44, Math.max(pad.left + 44, xOf(peak) + slotW / 2));
      label = `<text class="direct-label" x="${lx.toFixed(1)}" y="${Math.max(pad.top + 2, yOf(genKwh[peak]) - 7).toFixed(1)}" text-anchor="middle">Geração solar</text>`;
    }

    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('width', W);
    svg.setAttribute('height', H);
    svg.innerHTML = `
      ${grid}
      ${genArea ? `<path d="${genArea}" fill="${C_GEN}" opacity="0.16"/>` : ''}
      ${bars}
      ${genLine ? `<path d="${genLine}" fill="none" stroke="${C_GEN}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>` : ''}
      ${label}
      ${hits}
    `;

    // A régua fica alinhada às colunas do gráfico quando cabe em uma linha
    ruler.style.setProperty('--usage-pad-left', `${pad.left}px`);
    ruler.style.setProperty('--usage-pad-right', `${pad.right}px`);
    geometry = { W, H, pad, slotW, yOf };
  }

  const showTip = (h) => {
    if (!model || !geometry) return;
    const { genKwh, loadKwh, selfKwh, hasHours } = model;
    const rect = svg.getBoundingClientRect();
    const px = geometry.pad.left + h * geometry.slotW + geometry.slotW / 2;
    const top = geometry.yOf(Math.max(genKwh[h], hasHours ? loadKwh[h] : 0));
    tip.innerHTML = `
      <b>${hourRange(h)}</b>
      <span><span><i style="background:${C_GEN}"></i>Geração solar</span><em>${kwh(genKwh[h])}</em></span>
      ${
        hasHours
          ? `<span><span><i style="background:${C_CONS}"></i>Consumo</span><em>${kwh(loadKwh[h])}</em></span>
             <span><span>Usado na hora</span><em>${kwh(selfKwh[h])}</em></span>`
          : ''
      }
    `;
    const half = Math.min(110, rect.width / 2);
    tip.style.left = `${Math.min(rect.width - half, Math.max(half, px))}px`;
    tip.style.top = `${Math.max(46, top)}px`;
    tip.classList.add('show');
    svg.querySelectorAll('g[data-idx]').forEach((g) => g.classList.toggle('is-hover', Number(g.dataset.idx) === h));
  };
  const hideTip = () => {
    tip.classList.remove('show');
    svg.querySelectorAll('g.is-hover').forEach((g) => g.classList.remove('is-hover'));
  };
  const tipFromEvent = (e) => {
    const g = e.target.closest?.('g[data-idx]');
    if (g) showTip(Number(g.dataset.idx));
  };
  svg.addEventListener('pointermove', tipFromEvent);
  svg.addEventListener('pointerdown', tipFromEvent);
  svg.addEventListener('pointerleave', hideTip);
  // Passar o foco pela régua mostra os valores daquela hora
  ruler.addEventListener('focusin', (e) => {
    const btn = e.target.closest('.usage-hour');
    if (btn && btn.matches(':focus-visible')) showTip(Number(btn.dataset.hour));
  });
  ruler.addEventListener('focusout', hideTip);

  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => {
      if (Math.round(wrap.clientWidth) !== lastWidth) drawChart();
    }).observe(wrap);
  }

  function renderResult() {
    const { hasHours, source, appliedRatio, rawRatio, mask } = model;
    if (source === 'manual') {
      resultEl.innerHTML = `
        <strong class="usage-result-value">${pctText(appliedRatio)}</strong>
        <p>Valor definido manualmente em Ajustes técnicos. ${hasHours ? `Pelos horários marcados seria ${pctText(rawRatio)}.` : ''}</p>
        ${hasHours ? '<button type="button" class="btn btn-secondary btn-sm" data-usage-use-hours>Usar o cálculo pelos horários</button>' : ''}
      `;
      return;
    }
    if (!hasHours) {
      resultEl.innerHTML = `
        <strong class="usage-result-value">${pctText(appliedRatio)}</strong>
        <p>Nenhum horário marcado: o cálculo considera que ${pctText(appliedRatio)} da energia solar é usada na hora em que é gerada, o valor de referência do simulador.</p>
      `;
      return;
    }
    const clamped = Math.abs(rawRatio - appliedRatio) > 0.005;
    resultEl.innerHTML = `
      <strong class="usage-result-value">${pctText(appliedRatio)}</strong>
      <p>da energia solar é usada na hora em que é gerada (${escapeHtml(describeMask(mask))}). O restante vai para a rede e volta como crédito, com a cobrança do Fio B.</p>
      ${clamped ? `<p class="usage-result-note">Pelos horários o valor seria ${pctText(rawRatio)}; o simulador trabalha entre 20% e 85%.</p>` : ''}
    `;
  }

  function renderTable() {
    const { genKwh, loadKwh, selfKwh, hasHours } = model;
    tableEl.innerHTML = `
      <caption class="sr-only">Geração solar e consumo por hora em um dia médio</caption>
      <thead><tr><th scope="col">Hora</th><th scope="col">Geração (kWh)</th>${hasHours ? '<th scope="col">Consumo (kWh)</th><th scope="col">Usado na hora (kWh)</th>' : ''}</tr></thead>
      <tbody>
        ${genKwh
          .map(
            (g, h) => `<tr><th scope="row">${hourRange(h)}</th><td>${fmtNum(g, 1)}</td>${hasHours ? `<td>${fmtNum(loadKwh[h], 1)}</td><td>${fmtNum(selfKwh[h], 1)}</td>` : ''}</tr>`
          )
          .join('')}
      </tbody>
    `;
  }

  return {
    /**
     * @param {object} next
     * @param {number|null} next.mask           Horários marcados (24 bits) ou null
     * @param {number} next.sharePct            Parcela do consumo nos horários marcados
     * @param {number[]} next.genKwh, next.loadKwh, next.selfKwh  kWh por hora em um dia médio
     * @param {number} next.rawRatio            Fator calculado pelos horários
     * @param {number} next.appliedRatio        Fator que o cálculo está usando
     * @param {'hours'|'manual'|'default'} next.source
     */
    update(next) {
      model = { ...next, hasHours: next.mask !== null && next.mask !== undefined };
      if (!drag) hoursOn = hoursFromMask(model.mask || 0);
      paintHours();

      root.querySelectorAll('[data-usage-share]').forEach((btn) => {
        const active = Number(btn.dataset.usageShare) === model.sharePct;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
      const count = hoursOn.filter(Boolean).length;
      shareWrap.hidden = count === 0 || count === HOURS_IN_DAY;
      // Fica no layout mesmo sem uso: se aparecesse só depois da primeira hora marcada,
      // empurraria a régua para baixo no meio do arraste (no celular ele ocupa uma linha)
      const clear = root.querySelector('[data-usage-clear]');
      clear.style.visibility = count === 0 ? 'hidden' : '';
      clear.disabled = count === 0;
      root.querySelectorAll('[data-usage-example]').forEach((btn) => {
        const ex = USAGE_EXAMPLES.find((x) => x.id === btn.dataset.usageExample);
        const active = model.hasHours && maskFromHours(ex.hours) === model.mask;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
      root.classList.toggle('is-manual', model.source === 'manual');

      drawChart();
      renderResult();
      renderTable();
    },
  };
}
