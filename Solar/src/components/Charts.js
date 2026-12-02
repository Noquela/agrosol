/**
 * Gráficos SVG responsivos e interativos (sem dependência externa):
 * 1. Consumo × Geração mês a mês (barras agrupadas)
 * 2. Curva de payback e saldo acumulado em 25 anos (linha + área)
 * 3. Economia anual × parcela do financiamento (linhas)
 *
 * Cada gráfico tem camada de hover (tooltip), legenda, rótulos diretos seletivos
 * e uma visão em tabela para leitores de tela / conferência dos números.
 */

import { PALETTE } from '../utils/theme.js';
import { escapeHtml, fmtInt, fmtMoney, fmtMoneyShort } from '../utils/dom.js';

const C_GEN = PALETTE.chartGeneration;
const C_CONS = PALETTE.chartConsumption;
const C_NEG = PALETTE.chartNegative;

/** Escolhe um passo "redondo" para a escala do eixo Y. */
function niceStep(max, ticks = 4) {
  const raw = max / ticks;
  const pow = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1e-9))));
  const n = raw / pow;
  const nice = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
  return nice * pow;
}

/** Barra com as pontas de cima arredondadas e base reta (ancorada no eixo). */
function barPath(x, y, w, h, r = 3) {
  const rr = Math.min(r, w / 2, Math.max(0, h));
  if (h <= 0) return '';
  return `M${x},${y + h} V${y + rr} Q${x},${y} ${x + rr},${y} H${x + w - rr} Q${x + w},${y} ${x + w},${y + rr} V${y + h} Z`;
}

/**
 * Liga o tooltip a um conjunto de alvos (um por coluna/ponto).
 * `describe(index)` devolve o HTML do tooltip; `anchor(index)` devolve {x, y} no viewBox.
 */
function attachHover(container, { viewW, viewH, describe, anchor, onEnter, onLeave }) {
  const wrap = container.querySelector('.chart-wrap');
  const svg = container.querySelector('.chart-svg');
  const tip = container.querySelector('.chart-tip');
  if (!wrap || !svg || !tip) return;

  const show = (idx) => {
    const { x, y } = anchor(idx);
    const rect = svg.getBoundingClientRect();
    const px = (x / viewW) * rect.width;
    const py = (y / viewH) * rect.height;
    tip.innerHTML = describe(idx);
    // Mantém o tooltip dentro do cartão
    const half = Math.min(110, rect.width / 2);
    tip.style.left = `${Math.min(rect.width - half, Math.max(half, px))}px`;
    tip.style.top = `${py}px`;
    tip.classList.add('show');
    onEnter?.(idx);
  };
  const hide = () => {
    tip.classList.remove('show');
    onLeave?.();
  };

  svg.querySelectorAll('[data-idx]').forEach((el) => {
    const idx = Number(el.dataset.idx);
    el.addEventListener('pointerenter', () => show(idx));
    el.addEventListener('pointerdown', () => show(idx));
    el.addEventListener('focus', () => show(idx));
    el.addEventListener('blur', hide);
  });
  svg.addEventListener('pointerleave', hide);
}

function tableHtml(caption, headers, rows) {
  return `
    <details class="chart-table">
      <summary>Ver dados em tabela</summary>
      <div class="table-scroll">
        <table class="data-table">
          <caption class="sr-only">${escapeHtml(caption)}</caption>
          <thead><tr>${headers.map((h) => `<th scope="col">${escapeHtml(h)}</th>`).join('')}</tr></thead>
          <tbody>
            ${rows.map((r) => `<tr>${r.map((c, i) => (i === 0 ? `<th scope="row">${escapeHtml(c)}</th>` : `<td>${escapeHtml(c)}</td>`)).join('')}</tr>`).join('')}
          </tbody>
        </table>
      </div>
    </details>
  `;
}

/**
 * Consumo × Geração mês a mês (Jan–Dez)
 */
export function renderGenerationChart(container, calc) {
  if (!container) return;
  const data = calc.generation.monthlyData;
  const W = 600;
  const H = 270;
  const pad = { top: 18, right: 12, bottom: 30, left: 50 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const rawMax = Math.max(...data.map((d) => Math.max(d.consumption, d.generation)), 100);
  const step = niceStep(rawMax * 1.08);
  const maxVal = Math.ceil((rawMax * 1.08) / step) * step;
  const yOf = (v) => pad.top + plotH - (v / maxVal) * plotH;

  let grid = '';
  for (let v = 0; v <= maxVal + 1e-6; v += step) {
    const y = yOf(v).toFixed(1);
    grid += `
      <line class="${v === 0 ? 'axis-line' : 'grid-line'}" x1="${pad.left}" y1="${y}" x2="${W - pad.right}" y2="${y}"/>
      <text x="${pad.left - 8}" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end">${fmtInt(v)}</text>
    `;
  }

  const slotW = plotW / data.length;
  const barW = Math.min(15, slotW * 0.32);
  const gap = 2; // respiro de superfície entre as duas barras do mês

  const cols = data
    .map((d, i) => {
      const x0 = pad.left + i * slotW;
      const cx = x0 + slotW / 2;
      const yC = yOf(d.consumption);
      const yG = yOf(d.generation);
      return `
        <g data-idx="${i}" tabindex="0" role="img" aria-label="${d.month}: consumo ${fmtInt(d.consumption)} kWh, geração ${fmtInt(d.generation)} kWh">
          <rect class="band" x="${x0.toFixed(1)}" y="${pad.top}" width="${slotW.toFixed(1)}" height="${plotH}" rx="6"/>
          <path d="${barPath(cx - barW - gap / 2, yC, barW, pad.top + plotH - yC)}" fill="${C_CONS}"/>
          <path d="${barPath(cx + gap / 2, yG, barW, pad.top + plotH - yG)}" fill="${C_GEN}"/>
          <text x="${cx.toFixed(1)}" y="${H - 10}" text-anchor="middle">${d.month}</text>
          <rect class="hit" x="${x0.toFixed(1)}" y="${pad.top}" width="${slotW.toFixed(1)}" height="${plotH + 24}"/>
        </g>
      `;
    })
    .join('');

  const best = data.reduce((a, b) => (b.generation > a.generation ? b : a));
  const worst = data.reduce((a, b) => (b.generation < a.generation ? b : a));

  container.innerHTML = `
    <div class="chart-card-head">
      <div>
        <h4>Consumo × geração mensal (kWh)</h4>
        <p>Sazonalidade solar em ${escapeHtml(calc.inputs.location.label)} — pico em ${best.month.toLowerCase()}, mínimo em ${worst.month.toLowerCase()}</p>
      </div>
      <div class="chart-legend">
        <span><i class="swatch" style="background:${C_CONS}"></i>Consumo</span>
        <span><i class="swatch" style="background:${C_GEN}"></i>Geração solar</span>
      </div>
    </div>
    <div class="chart-wrap">
      <svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="group" aria-label="Gráfico de consumo e geração mensal em kWh">
        ${grid}
        ${cols}
      </svg>
      <div class="chart-tip" role="tooltip"></div>
    </div>
    ${tableHtml(
      'Consumo e geração por mês',
      ['Mês', 'Consumo (kWh)', 'Geração (kWh)', 'Saldo (kWh)'],
      data.map((d) => [d.month, fmtInt(d.consumption), fmtInt(d.generation), fmtInt(d.generation - d.consumption)])
    )}
  `;

  attachHover(container, {
    viewW: W,
    viewH: H,
    anchor: (i) => ({
      x: pad.left + i * slotW + slotW / 2,
      y: Math.min(yOf(data[i].consumption), yOf(data[i].generation)),
    }),
    describe: (i) => {
      const d = data[i];
      const diff = d.generation - d.consumption;
      return `
        <b>${d.month}</b>
        <span><span><i style="background:${C_CONS}"></i>Consumo</span><em>${fmtInt(d.consumption)} kWh</em></span>
        <span><span><i style="background:${C_GEN}"></i>Geração</span><em>${fmtInt(d.generation)} kWh</em></span>
        <span><span>${diff >= 0 ? 'Excedente' : 'Da rede'}</span><em>${fmtInt(Math.abs(diff))} kWh</em></span>
      `;
    },
    onEnter: (i) => {
      container.querySelectorAll('g[data-idx]').forEach((g) => g.classList.toggle('is-hover', Number(g.dataset.idx) === i));
    },
    onLeave: () => {
      container.querySelectorAll('g.is-hover').forEach((g) => g.classList.remove('is-hover'));
    },
  });
}

/**
 * Curva de payback e saldo acumulado (25 anos)
 */
export function renderPaybackChart(container, calc) {
  if (!container) return;
  const pts = calc.financial.projection25Years;
  const years = pts.length - 1;
  const W = 600;
  const H = 270;
  const pad = { top: 22, right: 16, bottom: 30, left: 62 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const minVal = Math.min(...pts.map((p) => p.cumulativeNet), 0);
  const maxVal = Math.max(...pts.map((p) => p.cumulativeNet), 1000);
  const step = niceStep(maxVal - minVal, 4);
  const yMin = Math.floor(minVal / step) * step;
  const yMax = Math.ceil(maxVal / step) * step;
  const range = yMax - yMin || 1;

  const xOf = (yr) => pad.left + (yr / years) * plotW;
  const yOf = (v) => pad.top + plotH - ((v - yMin) / range) * plotH;
  const zeroY = yOf(0);

  let grid = '';
  for (let v = yMin; v <= yMax + 1e-6; v += step) {
    const y = yOf(v).toFixed(1);
    const isZero = Math.abs(v) < 1e-6;
    grid += `
      <line class="${isZero ? 'axis-line' : 'grid-line'}" x1="${pad.left}" y1="${y}" x2="${W - pad.right}" y2="${y}"/>
      <text x="${pad.left - 8}" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end">${fmtMoneyShort(v)}</text>
    `;
  }

  let xLabels = '';
  for (let yr = 0; yr <= years; yr += 5) {
    xLabels += `<text x="${xOf(yr).toFixed(1)}" y="${H - 10}" text-anchor="middle">Ano ${yr}</text>`;
  }

  const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(p.year).toFixed(1)},${yOf(p.cumulativeNet).toFixed(1)}`).join(' ');
  const area = `${line} L${xOf(years).toFixed(1)},${zeroY.toFixed(1)} L${xOf(0).toFixed(1)},${zeroY.toFixed(1)} Z`;

  const reached = calc.financial.paybackReached !== false;
  const pbYr = Math.min(years, calc.financial.paybackTotalMonths / 12);
  const pbX = xOf(pbYr);
  const uid = `pb${Math.random().toString(36).slice(2, 8)}`;
  const last = pts[years];

  const hits = pts
    .map((p, i) => {
      const half = plotW / years / 2;
      return `<rect class="hit" data-idx="${i}" tabindex="0" role="img" aria-label="Ano ${p.year}: saldo acumulado ${fmtMoney(p.cumulativeNet)}" x="${(xOf(p.year) - half).toFixed(1)}" y="${pad.top}" width="${(half * 2).toFixed(1)}" height="${plotH + 24}"/>`;
    })
    .join('');

  // Rótulo do marco de retorno: fica dentro da área útil mesmo perto das bordas
  const pbLabelW = 96;
  const pbLabelX = Math.min(W - pad.right - pbLabelW, Math.max(pad.left, pbX - pbLabelW / 2));

  container.innerHTML = `
    <div class="chart-card-head">
      <div>
        <h4>Payback e saldo acumulado em ${years} anos</h4>
        <p>Inflação tarifária de ${String(calc.financial.assumptions.tariffInflationPct).replace('.', ',')}% a.a. e degradação de ${String(calc.financial.assumptions.annualDegradationPct).replace('.', ',')}% a.a.</p>
      </div>
      <div class="chart-pill-payback">Payback: ${escapeHtml(calc.financial.paybackFormatted)}</div>
    </div>
    <div class="chart-wrap">
      <svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="group" aria-label="Gráfico do saldo acumulado em ${years} anos">
        <defs>
          <clipPath id="${uid}-pos"><rect x="0" y="0" width="${W}" height="${zeroY.toFixed(1)}"/></clipPath>
          <clipPath id="${uid}-neg"><rect x="0" y="${zeroY.toFixed(1)}" width="${W}" height="${(H - zeroY).toFixed(1)}"/></clipPath>
        </defs>
        ${grid}
        ${xLabels}
        <path d="${area}" fill="${C_CONS}" opacity="0.14" clip-path="url(#${uid}-pos)"/>
        <path d="${area}" fill="${C_NEG}" opacity="0.16" clip-path="url(#${uid}-neg)"/>
        <path d="${line}" fill="none" stroke="${C_CONS}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" clip-path="url(#${uid}-pos)"/>
        <path d="${line}" fill="none" stroke="${C_NEG}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" clip-path="url(#${uid}-neg)"/>
        ${
          reached
            ? `
              <line x1="${pbX.toFixed(1)}" y1="${pad.top + 16}" x2="${pbX.toFixed(1)}" y2="${zeroY.toFixed(1)}" stroke="${PALETTE.sunDeep}" stroke-width="1.2" stroke-dasharray="3 3"/>
              <circle cx="${pbX.toFixed(1)}" cy="${zeroY.toFixed(1)}" r="5" fill="${PALETTE.sunDeep}" stroke="${PALETTE.card}" stroke-width="2"/>
              <rect x="${pbLabelX.toFixed(1)}" y="${pad.top - 4}" width="${pbLabelW}" height="20" rx="10" fill="${PALETTE.ink}"/>
              <text x="${(pbLabelX + pbLabelW / 2).toFixed(1)}" y="${pad.top + 9.5}" text-anchor="middle" style="fill:${PALETTE.sunSoft};font-weight:600">Retorno ~${pbYr.toFixed(1).replace('.', ',')} a</text>
            `
            : ''
        }
        <circle cx="${xOf(years).toFixed(1)}" cy="${yOf(last.cumulativeNet).toFixed(1)}" r="4.5" fill="${last.cumulativeNet >= 0 ? C_CONS : C_NEG}" stroke="${PALETTE.card}" stroke-width="2"/>
        <text class="direct-label" x="${(xOf(years) - 8).toFixed(1)}" y="${(yOf(last.cumulativeNet) - 9).toFixed(1)}" text-anchor="end">${fmtMoneyShort(last.cumulativeNet)}</text>
        <line class="crosshair" x1="0" y1="${pad.top}" x2="0" y2="${pad.top + plotH}"/>
        <circle class="hover-dot" r="5" fill="${PALETTE.card}" stroke="${PALETTE.ink}" stroke-width="2" opacity="0"/>
        ${hits}
      </svg>
      <div class="chart-tip" role="tooltip"></div>
    </div>
    ${tableHtml(
      'Saldo acumulado por ano',
      ['Ano', 'Economia no ano', 'Saldo acumulado'],
      pts.filter((p) => p.year > 0).map((p) => [`Ano ${p.year}`, fmtMoney(p.annualSavings), fmtMoney(p.cumulativeNet)])
    )}
  `;

  const cross = container.querySelector('.crosshair');
  const dot = container.querySelector('.hover-dot');
  attachHover(container, {
    viewW: W,
    viewH: H,
    anchor: (i) => ({ x: xOf(pts[i].year), y: yOf(pts[i].cumulativeNet) }),
    describe: (i) => {
      const p = pts[i];
      return `
        <b>Ano ${p.year}</b>
        ${p.year > 0 ? `<span><span>Economia no ano</span><em>${fmtMoney(p.annualSavings)}</em></span>` : '<span><span>Investimento inicial</span><em></em></span>'}
        <span><span><i style="background:${p.cumulativeNet >= 0 ? C_CONS : C_NEG}"></i>Saldo</span><em>${fmtMoney(p.cumulativeNet)}</em></span>
      `;
    },
    onEnter: (i) => {
      const x = xOf(pts[i].year).toFixed(1);
      cross.setAttribute('x1', x);
      cross.setAttribute('x2', x);
      cross.style.opacity = 1;
      dot.setAttribute('cx', x);
      dot.setAttribute('cy', yOf(pts[i].cumulativeNet).toFixed(1));
      dot.setAttribute('opacity', 1);
    },
    onLeave: () => {
      cross.style.opacity = 0;
      dot.setAttribute('opacity', 0);
    },
  });
}

/**
 * Economia anual × parcela anual do financiamento (mesma unidade, um único eixo).
 */
export function renderFinanceChart(container, calc) {
  if (!container) return;
  const { projection25Years, finance } = calc.financial;
  const rows = projection25Years
    .filter((p) => p.year > 0)
    .map((p) => ({
      year: p.year,
      savings: p.annualSavings,
      installment: p.year <= finance.years ? finance.monthlyInstallment * 12 : 0,
    }));
  const years = rows.length;
  const W = 720;
  const H = 300;
  const pad = { top: 22, right: 76, bottom: 30, left: 62 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const rawMax = Math.max(...rows.map((r) => Math.max(r.savings, r.installment)), 1000);
  const step = niceStep(rawMax * 1.06);
  const maxVal = Math.ceil((rawMax * 1.06) / step) * step;
  const xOf = (yr) => pad.left + ((yr - 1) / (years - 1)) * plotW;
  const yOf = (v) => pad.top + plotH - (v / maxVal) * plotH;

  let grid = '';
  for (let v = 0; v <= maxVal + 1e-6; v += step) {
    const y = yOf(v).toFixed(1);
    grid += `
      <line class="${v === 0 ? 'axis-line' : 'grid-line'}" x1="${pad.left}" y1="${y}" x2="${W - pad.right}" y2="${y}"/>
      <text x="${pad.left - 8}" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end">${fmtMoneyShort(v)}</text>
    `;
  }
  let xLabels = '';
  [1, 5, 10, 15, 20, 25].filter((y) => y <= years).forEach((yr) => {
    xLabels += `<text x="${xOf(yr).toFixed(1)}" y="${H - 10}" text-anchor="middle">Ano ${yr}</text>`;
  });

  const savingsLine = rows.map((r, i) => `${i === 0 ? 'M' : 'L'}${xOf(r.year).toFixed(1)},${yOf(r.savings).toFixed(1)}`).join(' ');
  // A parcela é um degrau: constante durante o prazo e zero depois
  const termEnd = Math.min(finance.years, years);
  const yInst = yOf(finance.monthlyInstallment * 12).toFixed(1);
  const hasFinance = finance.financedAmount > 0;
  const instLine = hasFinance
    ? `M${xOf(1).toFixed(1)},${yInst} L${xOf(termEnd).toFixed(1)},${yInst}${termEnd < years ? ` L${xOf(termEnd).toFixed(1)},${yOf(0).toFixed(1)} L${xOf(years).toFixed(1)},${yOf(0).toFixed(1)}` : ''}`
    : '';

  const lastRow = rows[years - 1];
  const half = plotW / (years - 1) / 2;
  const hits = rows
    .map(
      (r, i) =>
        `<rect class="hit" data-idx="${i}" tabindex="0" role="img" aria-label="Ano ${r.year}: economia ${fmtMoney(r.savings)}, parcelas ${fmtMoney(r.installment)}" x="${(xOf(r.year) - half).toFixed(1)}" y="${pad.top}" width="${(half * 2).toFixed(1)}" height="${plotH + 24}"/>`
    )
    .join('');

  const firstYearNet = rows[0].savings - rows[0].installment;

  container.innerHTML = `
    <div class="chart-card-head">
      <div>
        <h4>Economia anual × parcelas do financiamento</h4>
        <p>${
          !hasFinance
            ? 'Sem financiamento: toda a economia fica no caixa desde o primeiro ano.'
            : firstYearNet >= 0
            ? `A economia cobre as parcelas desde o ano 1 (sobra de ${fmtMoney(firstYearNet)} no primeiro ano).`
            : `No ano 1 as parcelas superam a economia em ${fmtMoney(-firstYearNet)}; após o prazo a economia fica integral.`
        }</p>
      </div>
      <div class="chart-legend">
        <span><i class="swatch swatch-line" style="background:${C_CONS}"></i>Economia no ano</span>
        ${hasFinance ? `<span><i class="swatch swatch-line" style="background:${C_GEN}"></i>Parcelas no ano</span>` : ''}
      </div>
    </div>
    <div class="chart-wrap">
      <svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="group" aria-label="Gráfico de economia anual e parcelas do financiamento">
        ${grid}
        ${xLabels}
        <path d="${savingsLine} L${xOf(years).toFixed(1)},${yOf(0).toFixed(1)} L${xOf(1).toFixed(1)},${yOf(0).toFixed(1)} Z" fill="${C_CONS}" opacity="0.1"/>
        <path d="${savingsLine}" fill="none" stroke="${C_CONS}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
        ${hasFinance ? `<path d="${instLine}" fill="none" stroke="${C_GEN}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>` : ''}
        <circle cx="${xOf(years).toFixed(1)}" cy="${yOf(lastRow.savings).toFixed(1)}" r="4.5" fill="${C_CONS}" stroke="${PALETTE.card}" stroke-width="2"/>
        <text class="direct-label" x="${(xOf(years) + 9).toFixed(1)}" y="${(yOf(lastRow.savings) + 4).toFixed(1)}">${fmtMoneyShort(lastRow.savings)}</text>
        ${
          hasFinance
            ? `<circle cx="${xOf(termEnd).toFixed(1)}" cy="${yInst}" r="4.5" fill="${C_GEN}" stroke="${PALETTE.card}" stroke-width="2"/>
               <text class="direct-label" x="${(xOf(termEnd) + 9).toFixed(1)}" y="${(Number(yInst) - 8).toFixed(1)}">${fmtMoneyShort(finance.monthlyInstallment * 12)}/ano</text>`
            : ''
        }
        <line class="crosshair" x1="0" y1="${pad.top}" x2="0" y2="${pad.top + plotH}"/>
        ${hits}
      </svg>
      <div class="chart-tip" role="tooltip"></div>
    </div>
  `;

  const cross = container.querySelector('.crosshair');
  attachHover(container, {
    viewW: W,
    viewH: H,
    anchor: (i) => ({ x: xOf(rows[i].year), y: yOf(Math.max(rows[i].savings, rows[i].installment)) }),
    describe: (i) => {
      const r = rows[i];
      const net = r.savings - r.installment;
      return `
        <b>Ano ${r.year}</b>
        <span><span><i style="background:${C_CONS}"></i>Economia</span><em>${fmtMoney(r.savings)}</em></span>
        ${hasFinance ? `<span><span><i style="background:${C_GEN}"></i>Parcelas</span><em>${fmtMoney(r.installment)}</em></span>` : ''}
        <span><span>Sobra no caixa</span><em>${fmtMoney(net)}</em></span>
      `;
    },
    onEnter: (i) => {
      const x = xOf(rows[i].year).toFixed(1);
      cross.setAttribute('x1', x);
      cross.setAttribute('x2', x);
      cross.style.opacity = 1;
    },
    onLeave: () => {
      cross.style.opacity = 0;
    },
  });
}
