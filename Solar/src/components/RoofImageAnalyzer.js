/**
 * Analisador Avançado de Telhados por Foto de Drone / Ortofoto
 * Recursos de precisão para casas com formatos irregulares (L, U, T) e desníveis:
 * 1. Detecção Côncava Real (Moore-Neighbor + Barreira Sobel + Douglas-Peucker) — preserva cantos em L/U/T
 * 2. Varinha Mágica por Água/Desnível: clique dentro de cada nível do telhado para segmentar separadamente
 * 3. Múltiplas superfícies na mesma foto (cada uma com sua área, cota em metros e inclinação)
 * 4. Arraste de vértices no canvas (mouse, toque ou caneta) + Voltar (Ctrl+Z) + Linhas auxiliares
 */

import { escapeHtml, fmtNum } from '../utils/dom.js';
import { PALETTE } from '../utils/theme.js';

const MAX_WORK_SIDE = 4096; // lado máximo do canvas de trabalho (protege a memória em celulares)
const HISTORY_LIMIT = 60;
const DEFAULT_METHOD = 'Contorno côncavo multi-superfície';
const ROOF_FILL_ACTIVE = 'rgba(31, 122, 82, 0.34)';
const ROOF_FILL_IDLE = 'rgba(31, 122, 82, 0.16)';
const CANVAS_FONT = '"DM Sans", system-ui, -apple-system, "Segoe UI", sans-serif';
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif|tiff?)$/i;

const CARDINALS = [
  [0, 'Norte (N)'],
  [45, 'Nordeste (NE)'],
  [90, 'Leste (L)'],
  [135, 'Sudeste (SE)'],
  [180, 'Sul (S)'],
  [225, 'Sudoeste (SO)'],
  [270, 'Oeste (O)'],
  [315, 'Noroeste (NO)'],
  [360, 'Norte (N)'],
];

function cardinalLabel(azDeg) {
  return CARDINALS.reduce((best, d) => (Math.abs(d[0] - azDeg) < Math.abs(best[0] - azDeg) ? d : best))[1];
}

function newSurface(n) {
  return { name: `Água / Nível ${n}`, polygon: [], tiltDeg: 20 };
}

function computeSobelAndLabGrid(imgData, w, h) {
  const n = w * h;
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const d = i * 4;
    lum[i] = 0.299 * imgData[d] + 0.587 * imgData[d + 1] + 0.114 * imgData[d + 2];
  }

  const grad = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx =
        -lum[i - w - 1] + lum[i - w + 1] -
        2 * lum[i - 1] + 2 * lum[i + 1] -
        lum[i + w - 1] + lum[i + w + 1];
      const gy =
        -lum[i - w - 1] - 2 * lum[i - w] - lum[i - w + 1] +
        lum[i + w - 1] + 2 * lum[i + w] + lum[i + w + 1];
      grad[i] = Math.hypot(gx, gy);
    }
  }
  return { lum, grad };
}

function morphClose(mask, w, h) {
  const dil = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (
        mask[i] || mask[i - 1] || mask[i + 1] ||
        mask[i - w] || mask[i + w] ||
        mask[i - w - 1] || mask[i - w + 1] || mask[i + w - 1] || mask[i + w + 1]
      ) {
        dil[i] = 1;
      }
    }
  }
  const ero = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (
        dil[i] && dil[i - 1] && dil[i + 1] &&
        dil[i - w] && dil[i + w]
      ) {
        ero[i] = 1;
      }
    }
  }
  return ero;
}

/**
 * Moore-Neighbor Contour Tracing — extrai o contorno CÔNCAVO exato (preserva formatos em L, U, T e recortes).
 */
function traceConcaveContour(mask, w, h) {
  let startX = -1;
  let startY = -1;
  outer: for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      if (mask[y * w + x]) {
        startX = x;
        startY = y;
        break outer;
      }
    }
  }
  if (startX === -1) return null;

  // Direções horárias: E, SE, S, SW, W, NW, N, NE
  const dx = [1, 1, 0, -1, -1, -1, 0, 1];
  const dy = [0, 1, 1, 1, 0, -1, -1, -1];

  const contour = [{ x: startX, y: startY }];
  let cx = startX;
  let cy = startY;
  let dir = 0; // entra pela esquerda (W -> E)
  const maxSteps = w * h * 2;

  for (let step = 0; step < maxSteps; step++) {
    let found = false;
    const startSearch = (dir + 5) % 8; // gira para trás-esquerda
    for (let k = 0; k < 8; k++) {
      const nd = (startSearch + k) % 8;
      const nx = cx + dx[nd];
      const ny = cy + dy[nd];
      if (nx >= 1 && nx < w - 1 && ny >= 1 && ny < h - 1 && mask[ny * w + nx]) {
        cx = nx;
        cy = ny;
        dir = nd;
        found = true;
        break;
      }
    }
    if (!found) break;
    if (cx === startX && cy === startY && contour.length > 4) break;
    contour.push({ x: cx, y: cy });
  }

  return contour.length >= 8 ? contour : null;
}

/** Distância de p ao segmento a–b tratado como reta (ou ao ponto a, se o segmento for degenerado). */
function distToChord(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const segLen = Math.hypot(dx, dy);
  if (segLen < 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
  return Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / segLen;
}

/** Douglas-Peucker iterativo (sem recursão profunda) para uma polilinha ABERTA. */
function simplifyDouglasPeucker(pts, eps) {
  const n = pts.length;
  if (n <= 2) return pts.slice();
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack = [0, n - 1];
  while (stack.length > 0) {
    const hi = stack.pop();
    const lo = stack.pop();
    if (hi - lo < 2) continue;
    let maxD = 0;
    let idx = -1;
    for (let i = lo + 1; i < hi; i++) {
      const d = distToChord(pts[i], pts[lo], pts[hi]);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (idx !== -1 && maxD > eps) {
      keep[idx] = 1;
      stack.push(lo, idx, idx, hi);
    }
  }
  return pts.filter((_, i) => keep[i] === 1);
}

/**
 * Simplifica um contorno FECHADO preservando cantos côncavos.
 * Um anel não pode ser simplificado como polilinha aberta com início = fim (a corda teria comprimento
 * zero e todos os pontos colapsariam): divide-se o anel no ponto mais distante do início e
 * simplifica-se cada metade separadamente.
 */
function simplifyClosedContour(contour, eps) {
  const n = contour.length;
  if (n < 4) return contour.slice();
  const start = contour[0];
  let far = 1;
  let farD = -1;
  for (let i = 1; i < n; i++) {
    const d = Math.hypot(contour[i].x - start.x, contour[i].y - start.y);
    if (d > farD) {
      farD = d;
      far = i;
    }
  }
  const firstHalf = simplifyDouglasPeucker(contour.slice(0, far + 1), eps);
  const secondHalf = simplifyDouglasPeucker(contour.slice(far).concat([start]), eps);
  let ring = firstHalf.slice(0, -1).concat(secondHalf.slice(0, -1));

  // Remove vértices praticamente colineares com os vizinhos (ex.: ponto inicial no meio de uma aresta)
  let changed = true;
  while (changed && ring.length > 3) {
    changed = false;
    for (let i = 0; i < ring.length; i++) {
      const prev = ring[(i - 1 + ring.length) % ring.length];
      const next = ring[(i + 1) % ring.length];
      if (distToChord(ring[i], prev, next) < eps * 0.6) {
        ring = ring.filter((_, k) => k !== i);
        changed = true;
        break;
      }
    }
  }
  return ring;
}

/** Extensões do polígono no referencial alinhado à direção (bdx, bdy) — retângulo orientado. */
function orientedExtents(pts, bdx, bdy) {
  const ang = Math.atan2(bdy, bdx);
  const c = Math.cos(-ang);
  const s = Math.sin(-ang);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    const rx = p.x * c - p.y * s;
    const ry = p.x * s + p.y * c;
    if (rx < minX) minX = rx;
    if (rx > maxX) maxX = rx;
    if (ry < minY) minY = ry;
    if (ry > maxY) maxY = ry;
  }
  return { a: maxX - minX, b: maxY - minY };
}

function fillRoundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
  ctx.fill();
}

/** Etiqueta de texto centralizada em (cx, cy) com fundo arredondado. */
function drawTag(ctx, text, cx, cy, fontPx, bg, fg) {
  ctx.font = `700 ${fontPx}px ${CANVAS_FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const tw = ctx.measureText(text).width;
  const padX = fontPx * 0.45;
  const h = fontPx * 1.5;
  ctx.fillStyle = bg;
  fillRoundRect(ctx, cx - tw / 2 - padX, cy - h / 2, tw + padX * 2, h, h * 0.3);
  ctx.fillStyle = fg;
  ctx.fillText(text, cx, cy + fontPx * 0.05);
}

export class RoofImageAnalyzer {
  constructor({ containerEl, getContext, onResult }) {
    this.containerEl = containerEl;
    this.getContext = getContext;
    this.onResult = onResult;

    this.imageEl = null;      // <img> original carregado
    this.sourceEl = null;     // fonte de desenho (a própria imagem ou um canvas reduzido)
    this.imageBase64 = null;  // URL/data URL da imagem ativa (mantido por compatibilidade)
    this._objectUrl = null;
    this.imageWidth = 0;      // dimensões de TRABALHO (podem ser menores que as naturais)
    this.imageHeight = 0;
    this.sourceScale = 1;     // largura de trabalho / largura natural (≤ 1)
    this.notice = '';

    this.scaleMode = 'drone'; // 'drone' | 'gmaps' | 'reference'
    this.zoom = 19;
    this.altitudeMeters = 40;
    this.fovDeg = 82;
    this.knownMeters = 10;

    // Suporte a múltiplas águas / níveis (desníveis) na mesma foto
    this.toolMode = 'magic'; // 'magic' | 'polygon' | 'line' | 'scale'
    this.surfaces = [newSurface(1)];
    this.activeSurfaceIdx = 0;
    this.lines = [];
    this.pendingLineStart = null;
    this.scalePts = [];
    this.history = [];
    this.lastResult = null;
    this.lastMethodLabel = DEFAULT_METHOD;
    this.tolerance = 46; // Sensibilidade da varinha mágica (desníveis / bordas)

    // Arraste fino de vértices no canvas
    this.draggingVertex = null; // { surfaceIdx, vertexIdx }
    this._dragSnapshot = null;
    this._dragStart = null;
    this._dragMoved = false;
    this._activePointerId = null;
    this._drawRaf = 0;

    this._onKeyDown = (e) => {
      if (!this.hasImage || this.draggingVertex) return;
      // Só age quando o analisador está realmente visível (evita desfazer junto com o mapa satélite)
      if (!this.containerEl.isConnected || this.containerEl.offsetParent === null) return;
      const tag = e.target?.tagName?.toLowerCase() || '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      const key = (e.key || '').toLowerCase();
      if ((e.ctrlKey || e.metaKey) && key === 'z' && !e.shiftKey && !e.altKey) {
        if (this.history.length > 0) {
          e.preventDefault();
          this.undo();
        }
      } else if (key === 'escape' && this.pendingLineStart) {
        this.pendingLineStart = null;
        this.refreshChrome();
      }
    };
    document.addEventListener('keydown', this._onKeyDown);

    this.render();
  }

  get hasImage() {
    return Boolean(this.sourceEl);
  }

  get activeSurface() {
    return this.surfaces[this.activeSurfaceIdx] || this.surfaces[0];
  }

  // ==================== RENDERIZAÇÃO ====================

  render() {
    this.containerEl.innerHTML = `
      <div class="roof-analyzer-card">
        <div class="roof-head">
          <div>
            <span class="geo-badge-internal">DRONE / ORTOFOTO • CONTORNO CÔNCAVO E DESNÍVEIS</span>
            <h3>Medição inteligente para telhados irregulares e com desnível</h3>
            <p class="roof-sub">Use a <strong>Varinha Mágica</strong> para clicar dentro de cada água ou nível do telhado (preserva formatos em L, U, T e separa desníveis por borda/sombra). Arraste qualquer vértice para ajuste fino.</p>
          </div>
          <button type="button" class="btn btn-primary btn-sm upload-label" id="roof-upload-btn">
            ${this.hasImage ? 'Trocar foto' : 'Enviar foto de drone / imagem'}
          </button>
          <input type="file" id="roof-file-input" accept="image/*" hidden />
        </div>

        <!-- Calibração de Escala -->
        <div class="roof-controls-bar">
          <div class="scale-tabs" role="group" aria-label="Tipo de imagem e escala">
            ${this.renderScaleTab('drone', 'Foto de drone')}
            ${this.renderScaleTab('gmaps', 'Ortofoto / Satélite')}
            ${this.renderScaleTab('reference', 'Medida de referência')}
          </div>

          <div class="scale-params" id="roof-scale-params">
            ${this.renderScaleParamsHtml()}
          </div>
        </div>

        ${this.notice ? `<div class="roof-error" role="alert">${escapeHtml(this.notice)}</div>` : ''}

        <!-- Área do Canvas / Upload -->
        <div class="roof-stage" id="roof-stage">
          ${
            this.hasImage
              ? `
                <!-- Barra de Múltiplas Águas / Desníveis -->
                <div class="multi-roof-bar">
                  <div class="roof-pills" id="drone-surface-pills" role="group" aria-label="Águas / níveis do telhado">
                    ${this.renderPillsHtml()}
                  </div>
                  <div class="roof-multi-actions">
                    <button type="button" class="btn btn-secondary btn-sm" id="btn-drone-add-surface">+ Nova água / desnível</button>
                    <button type="button" class="btn btn-ghost btn-sm" id="btn-drone-rem-surface">Remover atual</button>
                  </div>
                </div>

                <div class="roof-canvas-toolbar">
                  <div class="roof-tool-hints">
                    <span id="roof-instruction-text" aria-live="polite">${escapeHtml(this.getInstructionText())}</span>
                  </div>
                  <div class="roof-tool-actions" role="group" aria-label="Ferramentas de medição">
                    ${this.renderToolButton('btn-tool-magic', 'magic', 'Varinha Mágica')}
                    ${this.renderToolButton('btn-tool-poly', 'polygon', 'Desenhar cantos')}
                    ${this.renderToolButton('btn-add-line', 'line', 'Medir linhas')}
                    ${this.scaleMode === 'reference' ? this.renderToolButton('btn-mark-scale', 'scale', this.getScaleButtonLabel()) : ''}
                    <button type="button" class="btn btn-ghost btn-sm" id="btn-undo-roof" title="Desfazer a última ação (Ctrl+Z)" ${this.history.length === 0 ? 'disabled' : ''}>Voltar (Ctrl+Z)</button>
                    <button type="button" class="btn btn-ghost btn-sm" id="btn-clear-poly">Limpar</button>
                  </div>
                </div>
                <div class="roof-canvas-wrap">
                  <canvas id="roof-canvas" role="img" aria-label="Foto do telhado com os contornos medidos"></canvas>
                </div>
              `
              : `
                <div class="roof-dropzone" id="roof-dropzone" role="button" tabindex="0" aria-label="Enviar foto de drone ou ortofoto do telhado">
                  <div class="drop-icon" aria-hidden="true">
                    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                      <polyline points="17 8 12 3 7 8"/>
                      <line x1="12" y1="3" x2="12" y2="15"/>
                    </svg>
                  </div>
                  <strong>Arraste uma foto de drone ou ortofoto aqui</strong>
                  <span>Ou clique para escolher o arquivo. Suporta telhados em L, U, T e múltiplos desníveis, com clique inteligente e arraste de vértices.</span>
                </div>
              `
          }
        </div>

        <div id="roof-result-box">
          ${this.renderResultHtml()}
        </div>
      </div>
    `;

    this.bindEvents();
    if (this.hasImage) {
      this.syncCanvasCursor();
      this.drawCanvas();
    }
  }

  renderScaleTab(mode, label) {
    const active = this.scaleMode === mode;
    return `<button type="button" class="scale-tab ${active ? 'active' : ''}" data-scale-mode="${mode}" aria-pressed="${active}">${label}</button>`;
  }

  renderToolButton(id, mode, label) {
    const active = this.toolMode === mode;
    return `<button type="button" class="btn btn-ghost btn-sm ${active ? 'btn-tool-active' : ''}" id="${id}" data-roof-tool="${mode}" aria-pressed="${active}">${escapeHtml(label)}</button>`;
  }

  getScaleButtonLabel() {
    if (this.toolMode === 'scale') return `Marcando escala (${Math.min(this.scalePts.length, 2)}/2)`;
    return this.scalePts.length >= 2 ? 'Remarcar escala' : 'Marcar 2 pontos';
  }

  renderPillsHtml() {
    return this.surfaces
      .map((s, idx) => {
        const active = idx === this.activeSurfaceIdx;
        return `
          <button type="button" class="roof-pill ${active ? 'active' : ''}" data-drone-surface="${idx}" aria-pressed="${active}">
            ${escapeHtml(s.name)} (${s.polygon.length} pts)
          </button>
        `;
      })
      .join('');
  }

  renderScaleParamsHtml() {
    const tolHtml = `
      <label class="inline-param">
        <span>Sensib. borda:</span>
        <select id="roof-tol-select" class="select-mini">
          <option value="32" ${this.tolerance === 32 ? 'selected' : ''}>Alta (separa desníveis)</option>
          <option value="46" ${this.tolerance === 46 ? 'selected' : ''}>Média (padrão)</option>
          <option value="64" ${this.tolerance === 64 ? 'selected' : ''}>Ampla (telha variada)</option>
        </select>
      </label>
    `;

    if (this.scaleMode === 'gmaps') {
      return `
        <label class="inline-param">
          <span>Zoom:</span>
          <select id="roof-zoom-select" class="select-mini">
            <option value="18" ${this.zoom === 18 ? 'selected' : ''}>Zoom 18</option>
            <option value="19" ${this.zoom === 19 ? 'selected' : ''}>Zoom 19</option>
            <option value="20" ${this.zoom === 20 ? 'selected' : ''}>Zoom 20</option>
            <option value="21" ${this.zoom === 21 ? 'selected' : ''}>Zoom 21</option>
          </select>
        </label>
        ${tolHtml}
      `;
    }
    if (this.scaleMode === 'drone') {
      return `
        <label class="inline-param">
          <span>Altura do voo (m):</span>
          <input type="number" id="roof-drone-alt" class="input-mini" value="${Number(this.altitudeMeters) || 40}" min="5" max="300" step="1" inputmode="decimal"/>
        </label>
        <label class="inline-param">
          <span>FOV (°):</span>
          <input type="number" id="roof-drone-fov" class="input-mini" value="${Number(this.fovDeg) || 82}" min="40" max="120" step="1" inputmode="decimal"/>
        </label>
        ${tolHtml}
      `;
    }
    return `
      <label class="inline-param">
        <span>Medida conhecida (m):</span>
        <input type="number" id="roof-known-m" class="input-mini" value="${Number(this.knownMeters) || 10}" min="1" max="500" step="0.5" inputmode="decimal"/>
      </label>
      ${tolHtml}
    `;
  }

  renderResultHtml() {
    if (!this.lastResult) return '';
    const r = this.lastResult;
    const cableNote = r.totalCableDistanceM > 0 ? ` • Linhas medidas: ${fmtNum(r.totalCableDistanceM, 1)} m` : '';
    return `
      <div class="roof-result-panel">
        <div class="roof-result-grid">
          <div class="roof-stat">
            <span>Área total (${r.roofCount || 1} ${(r.roofCount || 1) > 1 ? 'águas' : 'água'})</span>
            <strong>${fmtNum(r.totalRoofAreaM2, 1)} m²</strong>
            <small>~${fmtNum(r.dimensionsM.width, 1)} m × ${fmtNum(r.dimensionsM.length, 1)} m (${escapeHtml(r.scaleLabel)})</small>
          </div>
          <div class="roof-stat">
            <span>Área útil p/ placas</span>
            <strong>${fmtNum(r.usableAreaM2, 1)} m²</strong>
            <small>−15% de recuos de segurança (NBR 17193)</small>
          </div>
          <div class="roof-stat">
            <span>Orientação principal</span>
            <strong>${escapeHtml(r.detectedOrientationLabel)}</strong>
            <small>Aplicada automaticamente no cálculo</small>
          </div>
          <div class="roof-stat">
            <span>Perímetro total</span>
            <strong>${fmtNum(r.perimeterM, 1)} m</strong>
            <small>Compatibilidade exibida na Etapa 5</small>
          </div>
        </div>
        <div class="roof-engine-foot">
          Motor: <strong>${escapeHtml(r.engine)}</strong> • ${escapeHtml(r.detectionMethod)} • Escala: ${fmtNum(r.metersPerPixel * 100, 2)} cm/pixel${cableNote}
        </div>
      </div>
    `;
  }

  /**
   * Atualização enxuta: redesenha o canvas e sincroniza apenas pílulas, instrução, botões e resultado,
   * sem recriar o DOM (mantém foco, rolagem e o próprio canvas estáveis a cada clique).
   */
  refreshChrome() {
    const root = this.containerEl;

    const pills = root.querySelector('#drone-surface-pills');
    if (pills) pills.innerHTML = this.renderPillsHtml();

    this.updateInstruction();

    const undoBtn = root.querySelector('#btn-undo-roof');
    if (undoBtn) undoBtn.disabled = this.history.length === 0;

    root.querySelectorAll('[data-roof-tool]').forEach((btn) => {
      const active = btn.dataset.roofTool === this.toolMode;
      btn.classList.toggle('btn-tool-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    const scaleBtn = root.querySelector('#btn-mark-scale');
    if (scaleBtn) scaleBtn.textContent = this.getScaleButtonLabel();

    const box = root.querySelector('#roof-result-box');
    if (box) box.innerHTML = this.renderResultHtml();

    this.syncCanvasCursor();
    this.requestDraw();
  }

  syncCanvasCursor() {
    const canvas = this.containerEl.querySelector('#roof-canvas');
    if (canvas && !this.draggingVertex) canvas.style.cursor = 'crosshair';
  }

  // ==================== EVENTOS ====================

  bindEvents() {
    const root = this.containerEl;
    const fileInput = root.querySelector('#roof-file-input');
    if (fileInput) {
      fileInput.addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        if (file) this.loadImageFile(file);
        e.target.value = ''; // permite reenviar o mesmo arquivo
      });
    }
    root.querySelector('#roof-upload-btn')?.addEventListener('click', () => fileInput?.click());

    const dropzone = root.querySelector('#roof-dropzone');
    if (dropzone) {
      dropzone.addEventListener('click', () => fileInput?.click());
      dropzone.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          fileInput?.click();
        }
      });
    }

    // Arrastar e soltar funciona tanto na área vazia quanto sobre uma foto já carregada
    const stage = root.querySelector('#roof-stage');
    if (stage) {
      const dropTarget = dropzone || stage;
      stage.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropTarget.classList.add('dragover');
      });
      stage.addEventListener('dragleave', () => dropTarget.classList.remove('dragover'));
      stage.addEventListener('drop', (e) => {
        e.preventDefault();
        dropTarget.classList.remove('dragover');
        const file = e.dataTransfer?.files?.[0];
        if (file) this.loadImageFile(file);
      });
    }

    root.querySelectorAll('[data-scale-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.scaleMode = btn.dataset.scaleMode;
        this.toolMode = this.scaleMode === 'reference' && this.scalePts.length < 2 ? 'scale' : 'magic';
        this.pendingLineStart = null;
        if (this.hasImage) this.recomputeAllSurfaces();
        this.render();
      });
    });

    root.querySelector('#roof-tol-select')?.addEventListener('change', (e) => {
      this.tolerance = Number(e.target.value) || 46;
    });

    root.querySelector('#roof-zoom-select')?.addEventListener('change', (e) => {
      this.zoom = Number(e.target.value) || 19;
      this.recomputeAllSurfaces();
      this.requestDraw();
    });
    root.querySelector('#roof-drone-alt')?.addEventListener('input', (e) => {
      this.altitudeMeters = Number(e.target.value) || 40;
      this.recomputeAllSurfaces();
      this.requestDraw();
    });
    root.querySelector('#roof-drone-fov')?.addEventListener('input', (e) => {
      this.fovDeg = Number(e.target.value) || 82;
      this.recomputeAllSurfaces();
      this.requestDraw();
    });
    root.querySelector('#roof-known-m')?.addEventListener('input', (e) => {
      this.knownMeters = Number(e.target.value) || 10;
      this.recomputeAllSurfaces();
      this.updateInstruction();
      this.requestDraw();
    });

    // Pílulas de superfícies: delegação (o conteúdo é reescrito em refreshChrome)
    root.querySelector('#drone-surface-pills')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-drone-surface]');
      if (!btn) return;
      const idx = Number(btn.dataset.droneSurface);
      if (idx >= 0 && idx < this.surfaces.length) {
        this.activeSurfaceIdx = idx;
        this.refreshChrome();
      }
    });

    root.querySelector('#btn-drone-add-surface')?.addEventListener('click', () => {
      this.pushHistory();
      this.surfaces.push(newSurface(this.surfaces.length + 1));
      this.activeSurfaceIdx = this.surfaces.length - 1;
      if (this.toolMode === 'scale' || this.toolMode === 'line') this.toolMode = 'magic';
      this.refreshChrome();
    });

    root.querySelector('#btn-drone-rem-surface')?.addEventListener('click', () => {
      this.pushHistory();
      if (this.surfaces.length <= 1) {
        this.surfaces[0].polygon = [];
      } else {
        this.surfaces.splice(this.activeSurfaceIdx, 1);
        this.surfaces.forEach((s, i) => {
          s.name = `Água / Nível ${i + 1}`;
        });
        this.activeSurfaceIdx = Math.min(this.activeSurfaceIdx, this.surfaces.length - 1);
      }
      this.recomputeAllSurfaces();
      this.refreshChrome();
    });

    root.querySelector('#btn-tool-magic')?.addEventListener('click', () => this.setTool('magic'));
    root.querySelector('#btn-tool-poly')?.addEventListener('click', () => this.setTool('polygon'));
    root.querySelector('#btn-add-line')?.addEventListener('click', () => {
      this.setTool(this.toolMode === 'line' ? 'magic' : 'line');
    });
    root.querySelector('#btn-mark-scale')?.addEventListener('click', () => {
      if (this.toolMode === 'scale') {
        this.setTool('magic');
        return;
      }
      if (this.scalePts.length > 0) {
        this.pushHistory();
        this.scalePts = [];
        this.recomputeAllSurfaces();
      }
      this.setTool('scale');
    });
    root.querySelector('#btn-undo-roof')?.addEventListener('click', () => this.undo());
    root.querySelector('#btn-clear-poly')?.addEventListener('click', () => {
      const hasDrawing =
        this.surfaces.some((s) => s.polygon.length > 0) || this.lines.length > 0 || this.pendingLineStart;
      if (!hasDrawing) return;
      this.pushHistory();
      this.surfaces = [newSurface(1)];
      this.activeSurfaceIdx = 0;
      this.lines = [];
      this.pendingLineStart = null;
      this.lastResult = null;
      this.onResult(null);
      this.refreshChrome();
    });

    const canvas = root.querySelector('#roof-canvas');
    if (canvas) {
      canvas.style.touchAction = 'none'; // o gesto de toque desenha/arrasta em vez de rolar a página
      canvas.addEventListener('pointerdown', (e) => this.handlePointerDown(e, canvas));
      canvas.addEventListener('pointermove', (e) => this.handlePointerMove(e, canvas));
      canvas.addEventListener('pointerup', (e) => this.handlePointerUp(e, canvas));
      canvas.addEventListener('pointercancel', (e) => this.handlePointerUp(e, canvas));
      canvas.addEventListener('lostpointercapture', (e) => this.handlePointerUp(e, canvas));
      canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    }
  }

  setTool(mode) {
    this.toolMode = mode;
    if (mode !== 'line') this.pendingLineStart = null;
    this.refreshChrome();
  }

  getCanvasCoords(e, canvas) {
    const rect = canvas.getBoundingClientRect();
    const rw = rect.width || 1;
    const rh = rect.height || 1;
    const x = Math.round(((e.clientX - rect.left) * this.imageWidth) / rw);
    const y = Math.round(((e.clientY - rect.top) * this.imageHeight) / rh);
    return {
      x: Math.min(this.imageWidth - 1, Math.max(0, x)),
      y: Math.min(this.imageHeight - 1, Math.max(0, y)),
    };
  }

  /** Raio de captura de vértice em pixels da imagem (alvo maior para toque). */
  getHitRadius(e, canvas) {
    const rect = canvas.getBoundingClientRect();
    const ratio = this.imageWidth / (rect.width || this.imageWidth || 1);
    const cssRadius = e.pointerType === 'touch' ? 26 : e.pointerType === 'pen' ? 18 : 12;
    const drawnRadius = Math.max(6, this.imageWidth / 130);
    return Math.max(cssRadius * ratio, drawnRadius * 1.5);
  }

  findVertexNear(x, y, hitR = Math.max(14, this.imageWidth / 45)) {
    let best = null;
    let bestDist = hitR;
    // Prioriza a superfície ativa quando há vértices sobrepostos
    const order = this.surfaces.map((_, i) => i).sort((a, b) => (a === this.activeSurfaceIdx ? -1 : b === this.activeSurfaceIdx ? 1 : a - b));
    for (const sIdx of order) {
      const pts = this.surfaces[sIdx].polygon;
      for (let vIdx = 0; vIdx < pts.length; vIdx++) {
        const d = Math.hypot(pts[vIdx].x - x, pts[vIdx].y - y);
        if (d < bestDist) {
          bestDist = d;
          best = { surfaceIdx: sIdx, vertexIdx: vIdx };
        }
      }
    }
    return best;
  }

  handlePointerDown(e, canvas) {
    if (!this.hasImage || this.draggingVertex) return;
    if (e.isPrimary === false) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();

    const { x, y } = this.getCanvasCoords(e, canvas);

    // Arrastar vértice existente em qualquer modo (exceto escala)
    if (this.toolMode !== 'scale') {
      const hit = this.findVertexNear(x, y, this.getHitRadius(e, canvas));
      if (hit) {
        // O histórico só recebe o snapshot se o vértice realmente se mover (evita "desfazer" vazio)
        this._dragSnapshot = this.snapshot();
        this._dragStart = { clientX: e.clientX, clientY: e.clientY };
        this._dragMoved = false;
        this._activePointerId = e.pointerId;
        this.draggingVertex = hit;
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          // Navegador sem captura de ponteiro: o arraste segue funcionando dentro do canvas
        }
        canvas.style.cursor = 'grabbing';
        if (this.activeSurfaceIdx !== hit.surfaceIdx) {
          this.activeSurfaceIdx = hit.surfaceIdx;
          this.refreshChrome();
          canvas.style.cursor = 'grabbing';
        }
        return;
      }
    }

    this.pushHistory();

    if (this.toolMode === 'scale') {
      if (this.scalePts.length >= 2) this.scalePts = [];
      this.scalePts.push({ x, y });
      if (this.scalePts.length >= 2) this.toolMode = 'magic';
      this.recomputeAllSurfaces();
      this.refreshChrome();
      return;
    }

    if (this.toolMode === 'line') {
      if (!this.pendingLineStart) {
        this.pendingLineStart = { x, y };
      } else {
        this.lines.push({ p1: this.pendingLineStart, p2: { x, y } });
        this.pendingLineStart = null;
        // As linhas medidas entram no resultado (totalCableDistanceM) quando já há telhado medido
        if (this.lastResult) this.recomputeAllSurfaces();
      }
      this.refreshChrome();
      return;
    }

    if (this.toolMode === 'magic') {
      const detected = this.detectConcaveRoofAtSeed(x, y);
      if (detected && detected.length >= 3) {
        this.activeSurface.polygon = detected;
        this.recomputeAllSurfaces('Varinha Mágica Côncava (Barreira Sobel + Moore-Neighbor)');
      } else {
        // Se não segmentou, adiciona ponto manual
        this.activeSurface.polygon.push({ x, y });
        this.recomputeAllSurfaces();
      }
      this.refreshChrome();
      return;
    }

    // Modo 'polygon' manual
    this.activeSurface.polygon.push({ x, y });
    this.recomputeAllSurfaces('Cantos demarcados manualmente');
    this.refreshChrome();
  }

  handlePointerMove(e, canvas) {
    if (!this.hasImage) return;

    if (!this.draggingVertex) {
      // Realce de cursor ao passar sobre um vértice arrastável (mouse/caneta)
      if (e.pointerType !== 'touch' && this.toolMode !== 'scale') {
        const { x, y } = this.getCanvasCoords(e, canvas);
        canvas.style.cursor = this.findVertexNear(x, y, this.getHitRadius(e, canvas)) ? 'grab' : 'crosshair';
      }
      return;
    }
    if (e.pointerId !== this._activePointerId) return;
    e.preventDefault();

    if (!this._dragMoved) {
      const dist = Math.hypot(e.clientX - this._dragStart.clientX, e.clientY - this._dragStart.clientY);
      if (dist < 3) return; // tolera pequenos tremores de toque/clique
      this._dragMoved = true;
      this.history.push(this._dragSnapshot);
      if (this.history.length > HISTORY_LIMIT) this.history.shift();
    }

    const { x, y } = this.getCanvasCoords(e, canvas);
    const { surfaceIdx, vertexIdx } = this.draggingVertex;
    const poly = this.surfaces[surfaceIdx]?.polygon;
    if (!poly || !poly[vertexIdx]) return;
    poly[vertexIdx] = { x, y };
    this.requestDraw();
  }

  handlePointerUp(e, canvas) {
    if (!this.draggingVertex) return;
    if (e && e.pointerId !== undefined && e.pointerId !== this._activePointerId) return;

    const moved = this._dragMoved;
    const pointerId = this._activePointerId;
    this.draggingVertex = null;
    this._dragSnapshot = null;
    this._dragStart = null;
    this._dragMoved = false;
    this._activePointerId = null;

    try {
      if (canvas && pointerId !== null && canvas.hasPointerCapture?.(pointerId)) {
        canvas.releasePointerCapture(pointerId);
      }
    } catch {
      // captura já liberada
    }

    if (moved) this.recomputeAllSurfaces('Contorno ajustado manualmente (vértices)');
    this.refreshChrome();
  }

  // ==================== IMAGEM ====================

  loadImageFile(file) {
    const isImage = (file.type && file.type.startsWith('image/')) || (!file.type && IMAGE_EXT_RE.test(file.name || ''));
    if (!isImage) {
      this.notice = `"${file.name || 'Arquivo'}" não é uma imagem. Envie uma foto em JPG, PNG ou WebP (foto de drone, ortofoto ou captura de satélite).`;
      this.render();
      return;
    }
    const url = URL.createObjectURL(file);
    this.loadImageSource(url, { isObjectUrl: true });
  }

  loadImageDataUrl(dataUrl, presetZoom = null) {
    this.loadImageSource(dataUrl, { presetZoom });
  }

  loadImageSource(src, { isObjectUrl = false, presetZoom = null } = {}) {
    const img = new Image();
    img.onload = () => {
      const nw = img.naturalWidth;
      const nh = img.naturalHeight;
      if (!nw || !nh) {
        if (isObjectUrl) URL.revokeObjectURL(src);
        this.notice = 'Não foi possível ler as dimensões desta imagem. Tente outro arquivo (JPG, PNG ou WebP).';
        this.render();
        return;
      }

      const hadResult = Boolean(this.lastResult);
      const prevUrl = this._objectUrl;
      this._objectUrl = isObjectUrl ? src : null;
      if (prevUrl && prevUrl !== src) URL.revokeObjectURL(prevUrl);

      this.imageEl = img;
      this.imageBase64 = src;

      // Fotos de drone muito grandes (ex.: 20 MP) são reduzidas para um canvas de trabalho de até 4096 px
      const maxSide = Math.max(nw, nh);
      if (maxSide > MAX_WORK_SIDE) {
        const k = MAX_WORK_SIDE / maxSide;
        const work = document.createElement('canvas');
        work.width = Math.max(1, Math.round(nw * k));
        work.height = Math.max(1, Math.round(nh * k));
        const wctx = work.getContext('2d');
        wctx.imageSmoothingQuality = 'high';
        wctx.drawImage(img, 0, 0, work.width, work.height);
        this.sourceEl = work;
        this.imageWidth = work.width;
        this.imageHeight = work.height;
        this.sourceScale = work.width / nw;
      } else {
        this.sourceEl = img;
        this.imageWidth = nw;
        this.imageHeight = nh;
        this.sourceScale = 1;
      }

      this.surfaces = [newSurface(1)];
      this.activeSurfaceIdx = 0;
      this.lines = [];
      this.pendingLineStart = null;
      this.scalePts = [];
      this.history = [];
      this.lastResult = null;
      this.lastMethodLabel = DEFAULT_METHOD;
      this.notice = '';
      if (presetZoom !== null) {
        this.scaleMode = 'gmaps';
        this.zoom = Number(presetZoom) || 19;
      }
      this.toolMode = this.scaleMode === 'reference' ? 'scale' : 'magic';
      if (hadResult) this.onResult(null); // a medição da foto anterior deixa de valer
      this.render();
    };
    img.onerror = () => {
      if (isObjectUrl) URL.revokeObjectURL(src);
      this.notice = 'Não foi possível abrir esta imagem. Verifique se o arquivo não está corrompido e tente novamente (JPG, PNG ou WebP).';
      this.render();
    };
    img.src = src;
  }

  releaseImage() {
    if (this._objectUrl) {
      URL.revokeObjectURL(this._objectUrl);
      this._objectUrl = null;
    }
    this.imageEl = null;
    this.sourceEl = null;
    this.imageBase64 = null;
    this.imageWidth = 0;
    this.imageHeight = 0;
    this.sourceScale = 1;
  }

  // ==================== HISTÓRICO ====================

  snapshot() {
    return {
      surfaces: this.surfaces.map((s) => ({
        name: s.name,
        tiltDeg: s.tiltDeg,
        polygon: s.polygon.map((p) => ({ ...p })),
      })),
      activeSurfaceIdx: this.activeSurfaceIdx,
      lines: this.lines.map((l) => ({ p1: { ...l.p1 }, p2: { ...l.p2 } })),
      pendingLineStart: this.pendingLineStart ? { ...this.pendingLineStart } : null,
      scalePts: this.scalePts.map((p) => ({ ...p })),
    };
  }

  pushHistory() {
    this.history.push(this.snapshot());
    if (this.history.length > HISTORY_LIMIT) this.history.shift();
  }

  undo() {
    if (this.history.length === 0 || this.draggingVertex) return;
    const prev = this.history.pop();
    this.surfaces = prev.surfaces;
    this.activeSurfaceIdx = Math.min(prev.activeSurfaceIdx, this.surfaces.length - 1);
    this.lines = prev.lines;
    this.pendingLineStart = prev.pendingLineStart;
    this.scalePts = prev.scalePts;
    if (this.toolMode === 'scale' && this.scalePts.length >= 2) this.toolMode = 'magic';
    this.recomputeAllSurfaces();
    this.refreshChrome();
  }

  // ==================== ESCALA E MEDIÇÃO ====================

  getCurrentMetersPerPixel() {
    const ctx = this.getContext() || {};
    if (this.scaleMode === 'reference' && this.scalePts.length >= 2) {
      const dist = Math.hypot(this.scalePts[1].x - this.scalePts[0].x, this.scalePts[1].y - this.scalePts[0].y);
      if (dist > 2) return (this.knownMeters || 10) / dist;
    }
    if (this.scaleMode === 'drone' && this.imageWidth > 0) {
      // Largura do solo coberta pela foto ÷ largura (de trabalho) em pixels
      return (2 * (this.altitudeMeters || 40) * Math.tan((((this.fovDeg || 82) / 2) * Math.PI) / 180)) / Math.max(100, this.imageWidth);
    }
    // Ortofoto / satélite: resolução Web Mercator por pixel NATURAL, corrigida pela redução de trabalho
    const perNaturalPx = (156543.03392 * Math.cos(((ctx.lat || -22.9) * Math.PI) / 180)) / Math.pow(2, this.zoom || 19);
    return perNaturalPx / (this.sourceScale || 1);
  }

  getTotalLinesMeters(mpp = this.getCurrentMetersPerPixel()) {
    let sum = 0;
    for (const seg of this.lines) {
      sum += Math.hypot(seg.p2.x - seg.p1.x, seg.p2.y - seg.p1.y) * mpp;
    }
    return Number(sum.toFixed(1));
  }

  getInstructionText() {
    if (this.toolMode === 'scale') {
      return `Clique no ponto ${Math.min(this.scalePts.length + 1, 2)} de 2 da medida de referência (${fmtNum(this.knownMeters, 1)} m).`;
    }
    if (this.toolMode === 'magic') {
      return `Varinha Mágica (${this.activeSurface.name}): clique DENTRO do telhado/desnível para detectar o contorno côncavo. Arraste os pontos brancos para refinar.`;
    }
    if (this.toolMode === 'line') {
      return this.pendingLineStart
        ? 'Clique no ponto final da linha (Esc ou Ctrl+Z cancelam).'
        : `Modo Linhas: clique em dois pontos para medir distâncias (${this.lines.length} linha(s) • ${fmtNum(this.getTotalLinesMeters(), 1)} m).`;
    }
    return `Desenho manual (${this.activeSurface.name}): clique nos cantos (${this.activeSurface.polygon.length} pts) ou arraste qualquer vértice.`;
  }

  updateInstruction() {
    const el = this.containerEl.querySelector('#roof-instruction-text');
    if (el) el.textContent = this.getInstructionText();
  }

  /**
   * Segmentação Côncava com Barreira de Gradiente Sobel a partir do clique do usuário (seedX, seedY):
   * - Para exatamente em cumeeiras, desníveis, calhas e sombras fortes
   * - Preserva formatos em L, U, T e recortes via Moore-Neighbor Contour Tracing
   */
  detectConcaveRoofAtSeed(seedImgX, seedImgY) {
    if (!this.sourceEl || this.imageWidth < 20 || this.imageHeight < 20) return null;
    const targetW = Math.min(260, this.imageWidth);
    const scale = targetW / this.imageWidth;
    const targetH = Math.max(20, Math.round(this.imageHeight * scale));

    const off = document.createElement('canvas');
    off.width = targetW;
    off.height = targetH;
    const octx = off.getContext('2d', { willReadFrequently: true });
    octx.drawImage(this.sourceEl, 0, 0, targetW, targetH);
    let imgData;
    try {
      imgData = octx.getImageData(0, 0, targetW, targetH).data;
    } catch {
      return null; // imagem de outra origem sem CORS: segue no modo manual
    }
    const { grad } = computeSobelAndLabGrid(imgData, targetW, targetH);

    const sx = Math.min(targetW - 3, Math.max(2, Math.round(seedImgX * scale)));
    const sy = Math.min(targetH - 3, Math.max(2, Math.round(seedImgY * scale)));

    // Média de cor em uma pequena vizinhança 5x5 no ponto clicado
    let sr = 0, sg = 0, sb = 0, cnt = 0;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const dIdx = ((sy + dy) * targetW + (sx + dx)) * 4;
        sr += imgData[dIdx];
        sg += imgData[dIdx + 1];
        sb += imgData[dIdx + 2];
        cnt++;
      }
    }
    const mr = sr / cnt;
    const mg = sg / cnt;
    const mb = sb / cnt;

    // Limiar de barreira Sobel: impede atravessar desníveis/cumeeiras/bordas nítidas
    const sobelBarrier = this.tolerance <= 35 ? 65 : this.tolerance <= 50 ? 92 : 130;

    const visited = new Uint8Array(targetW * targetH);
    const mask = new Uint8Array(targetW * targetH);
    const queue = [sx, sy];
    visited[sy * targetW + sx] = 1;
    let qHead = 0;
    let pixels = 0;

    while (qHead < queue.length) {
      const x = queue[qHead++];
      const y = queue[qHead++];
      const pIdx = y * targetW + x;
      const dIdx = pIdx * 4;
      const colorDist = Math.hypot(imgData[dIdx] - mr, imgData[dIdx + 1] - mg, imgData[dIdx + 2] - mb);

      if (colorDist <= this.tolerance) {
        mask[pIdx] = 1;
        pixels++;
        // Se for uma borda forte (desnível/cumeeira), inclui o pixel mas não expande além dela
        if (grad[pIdx] > sobelBarrier && pixels > 15) continue;

        const neighbors = [
          [x - 1, y],
          [x + 1, y],
          [x, y - 1],
          [x, y + 1],
        ];
        for (const [nx, ny] of neighbors) {
          if (nx >= 2 && nx < targetW - 2 && ny >= 2 && ny < targetH - 2) {
            const nIdx = ny * targetW + nx;
            if (!visited[nIdx]) {
              visited[nIdx] = 1;
              queue.push(nx, ny);
            }
          }
        }
      }
    }

    if (pixels < 35) return null;

    const cleanMask = morphClose(mask, targetW, targetH);
    const contour = traceConcaveContour(cleanMask, targetW, targetH);
    if (!contour) return null;

    // Simplifica preservando cantos côncavos (L, U, T)
    const eps = Math.max(2.2, targetW * 0.016);
    const simplified = simplifyClosedContour(contour, eps);
    if (simplified.length < 3) return null;

    return simplified.map((p) => ({
      x: Math.round(p.x / scale),
      y: Math.round(p.y / scale),
    }));
  }

  recomputeAllSurfaces(methodLabel = null) {
    if (methodLabel) this.lastMethodLabel = methodLabel;
    const ctx = this.getContext() || {};
    const mpp = this.getCurrentMetersPerPixel();
    const valid = this.surfaces.filter((s) => s.polygon.length >= 3);

    if (valid.length === 0) {
      this.lastResult = null;
      const box = this.containerEl.querySelector('#roof-result-box');
      if (box) box.innerHTML = '';
      this.onResult(null);
      return;
    }

    let totalArea = 0;
    let totalPerim = 0;
    let primaryDims = { width: 0, length: 0 };
    let primaryAz = 0;

    valid.forEach((surf, idx) => {
      const pts = surf.polygon;
      let area2 = 0;
      let perim = 0;
      let bestLen = -1;
      let bdx = 1;
      let bdy = 0;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        area2 += a.x * b.y - b.x * a.y;
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        perim += len;
        if (len > bestLen) {
          bestLen = len;
          bdx = b.x - a.x;
          bdy = b.y - a.y;
        }
      }
      totalArea += Math.abs(area2) * 0.5 * mpp * mpp;
      totalPerim += perim * mpp;

      if (idx === 0) {
        // Dimensões pelo retângulo orientado à maior aresta (telhados girados na foto não inflam a medida)
        const ext = orientedExtents(pts, bdx, bdy);
        const dimA = Number((ext.a * mpp).toFixed(1));
        const dimB = Number((ext.b * mpp).toFixed(1));
        primaryDims = { width: Math.min(dimA, dimB), length: Math.max(dimA, dimB) };

        const normals = [[-bdy, bdx], [bdy, -bdx]];
        const idealAz = (ctx.lat || -22.9) < 0 ? 0 : 180;
        const cands = normals.map(([nx, ny]) => ((Math.atan2(nx, -ny) * 180) / Math.PI + 360) % 360);
        const angDist = (a, b) => {
          const d = Math.abs(a - b) % 360;
          return Math.min(d, 360 - d);
        };
        primaryAz = Math.round(cands.reduce((best, c) => (angDist(c, idealAz) < angDist(best, idealAz) ? c : best))) % 360;
      }
    });

    const totalRoofAreaM2 = Number(totalArea.toFixed(1));
    const usableAreaM2 = Number((totalRoofAreaM2 * 0.85).toFixed(1));
    const dirLabel = cardinalLabel(primaryAz);

    const scaleLabel =
      this.scaleMode === 'drone'
        ? `Drone (${fmtNum(this.altitudeMeters, 0)} m, FOV ${fmtNum(this.fovDeg, 0)}°)`
        : this.scaleMode === 'reference'
        ? `Referência (${fmtNum(this.knownMeters, 1)} m)`
        : `Ortofoto (Zoom ${this.zoom})`;

    const moduleFit = Math.max(0, Math.floor(usableAreaM2 / Math.max(1, ctx.moduleAreaM2 || 2.58)));

    this.lastResult = {
      ok: true,
      engine: 'Visão Computacional Côncava (Browser)',
      detectionMethod: this.lastMethodLabel,
      scaleLabel,
      metersPerPixel: Number(mpp.toFixed(5)),
      roofCount: valid.length,
      totalRoofAreaM2,
      usableAreaM2,
      perimeterM: Number(totalPerim.toFixed(1)),
      dimensionsM: primaryDims,
      detectedAzimuthDeg: primaryAz,
      detectedOrientationLabel:
        valid.length > 1 ? `${primaryAz}° — ${dirLabel} (+${valid.length - 1} água)` : `${primaryAz}° — ${dirLabel}`,
      recommendedTiltDeg: Math.max(10, Math.min(35, Math.round(Math.abs(ctx.lat || -22.9)))),
      maxModulesFit: moduleFit,
      packedModulesCount: moduleFit,
      totalCableDistanceM: this.getTotalLinesMeters(mpp),
    };

    const box = this.containerEl.querySelector('#roof-result-box');
    if (box) box.innerHTML = this.renderResultHtml();
    this.onResult(this.lastResult);
  }

  // ==================== DESENHO ====================

  requestDraw() {
    if (this._drawRaf) return;
    this._drawRaf = requestAnimationFrame(() => {
      this._drawRaf = 0;
      this.drawCanvas();
    });
  }

  drawCanvas() {
    const canvas = this.containerEl.querySelector('#roof-canvas');
    if (!canvas || !this.sourceEl) return;
    if (canvas.width !== this.imageWidth) canvas.width = this.imageWidth;
    if (canvas.height !== this.imageHeight) canvas.height = this.imageHeight;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(this.sourceEl, 0, 0, this.imageWidth, this.imageHeight);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const W = this.imageWidth;
    const mpp = this.getCurrentMetersPerPixel();

    // Linha de escala (medida de referência)
    if (this.scaleMode === 'reference' && this.scalePts.length > 0) {
      const [s0, s1] = this.scalePts;
      const dotR = Math.max(5, W / 170);
      ctx.strokeStyle = PALETTE.mint;
      ctx.lineWidth = Math.max(3, W / 250);
      if (s1) {
        ctx.beginPath();
        ctx.moveTo(s0.x, s0.y);
        ctx.lineTo(s1.x, s1.y);
        ctx.stroke();
      }
      [s0, s1].filter(Boolean).forEach((pt) => {
        ctx.fillStyle = PALETTE.mint;
        ctx.strokeStyle = PALETTE.ink;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, dotR, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      });
      if (s1) {
        drawTag(
          ctx,
          `ref. ${fmtNum(this.knownMeters, 1)} m`,
          (s0.x + s1.x) / 2,
          (s0.y + s1.y) / 2,
          Math.max(11, Math.round(W / 58)),
          PALETTE.mint,
          PALETTE.ink
        );
      }
    }

    // Desenha todas as águas / níveis do telhado com cotas automáticas
    this.surfaces.forEach((surf, sIdx) => {
      const pts = surf.polygon;
      if (pts.length === 0) return;
      const isActive = sIdx === this.activeSurfaceIdx;

      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      if (pts.length >= 3) {
        ctx.closePath();
        ctx.fillStyle = isActive ? ROOF_FILL_ACTIVE : ROOF_FILL_IDLE;
        ctx.fill();
      }
      ctx.strokeStyle = isActive ? PALETTE.sun : PALETTE.line;
      ctx.lineWidth = Math.max(3, W / 220);
      ctx.stroke();

      // Cotas em metros nas arestas
      const edgeFont = Math.max(11, Math.round(W / 58));
      const edgeCount = pts.length >= 3 ? pts.length : pts.length - 1;
      for (let i = 0; i < edgeCount; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        const distPx = Math.hypot(b.x - a.x, b.y - a.y);
        if (distPx < edgeFont * 3.2) continue;
        drawTag(
          ctx,
          `${fmtNum(distPx * mpp, 1)} m`,
          (a.x + b.x) / 2,
          (a.y + b.y) / 2,
          edgeFont,
          isActive ? PALETTE.sun : PALETTE.ink,
          isActive ? PALETTE.ink : PALETTE.white
        );
      }

      // Vértices arrastáveis
      const r = Math.max(6, W / 130);
      const dragging = this.draggingVertex && this.draggingVertex.surfaceIdx === sIdx ? this.draggingVertex.vertexIdx : -1;
      pts.forEach((pt, idx) => {
        const rr = idx === dragging ? r * 1.35 : r;
        ctx.fillStyle = idx === dragging ? PALETTE.sun : PALETTE.white;
        ctx.strokeStyle = PALETTE.ink;
        ctx.lineWidth = Math.max(2, W / 600);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, rr, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = PALETTE.ink;
        ctx.font = `700 ${Math.max(10, Math.round(r * 1.1))}px ${CANVAS_FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(idx + 1), pt.x, pt.y + r * 0.06);
      });
    });

    // Linhas auxiliares (medição de distâncias / cabeamento)
    const lineFont = Math.max(12, Math.round(W / 54));
    const lineDotR = Math.max(4, W / 220);
    this.lines.forEach((seg) => {
      ctx.strokeStyle = PALETTE.sunDeep;
      ctx.lineWidth = Math.max(3, W / 250);
      ctx.beginPath();
      ctx.moveTo(seg.p1.x, seg.p1.y);
      ctx.lineTo(seg.p2.x, seg.p2.y);
      ctx.stroke();
      [seg.p1, seg.p2].forEach((pt) => {
        ctx.fillStyle = PALETTE.sunDeep;
        ctx.strokeStyle = PALETTE.ink;
        ctx.lineWidth = Math.max(1.5, W / 800);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, lineDotR, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      });
      const distM = Math.hypot(seg.p2.x - seg.p1.x, seg.p2.y - seg.p1.y) * mpp;
      drawTag(
        ctx,
        `${fmtNum(distM, 1)} m`,
        (seg.p1.x + seg.p2.x) / 2,
        (seg.p1.y + seg.p2.y) / 2 - lineFont * 1.1,
        lineFont,
        PALETTE.ink,
        PALETTE.white
      );
    });

    // Ponto inicial de uma linha ainda em aberto
    if (this.pendingLineStart) {
      ctx.fillStyle = PALETTE.sunDeep;
      ctx.strokeStyle = PALETTE.white;
      ctx.lineWidth = Math.max(2, W / 500);
      ctx.beginPath();
      ctx.arc(this.pendingLineStart.x, this.pendingLineStart.y, lineDotR * 1.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  // ==================== API PÚBLICA ====================

  refreshComparison() {
    if (!this.lastResult) return;
    const box = this.containerEl.querySelector('#roof-result-box');
    if (box) box.innerHTML = this.renderResultHtml();
  }

  /** Limpa imagem, superfícies, linhas, histórico e resultado (usado em "Reiniciar simulação"). */
  reset() {
    if (this._drawRaf) {
      cancelAnimationFrame(this._drawRaf);
      this._drawRaf = 0;
    }
    this.releaseImage();
    this.notice = '';
    // Calibração volta ao padrão
    this.scaleMode = 'drone';
    this.zoom = 19;
    this.altitudeMeters = 40;
    this.fovDeg = 82;
    this.knownMeters = 10;
    this.tolerance = 46;
    this.toolMode = 'magic';
    this.surfaces = [newSurface(1)];
    this.activeSurfaceIdx = 0;
    this.lines = [];
    this.pendingLineStart = null;
    this.scalePts = [];
    this.history = [];
    this.lastResult = null;
    this.lastMethodLabel = DEFAULT_METHOD;
    this.draggingVertex = null;
    this._dragSnapshot = null;
    this._dragStart = null;
    this._dragMoved = false;
    this._activePointerId = null;
    this.render();
    this.onResult(null);
  }

  /** Remove listeners globais e libera a imagem (para desmontar o componente). */
  destroy() {
    document.removeEventListener('keydown', this._onKeyDown);
    if (this._drawRaf) cancelAnimationFrame(this._drawRaf);
    this._drawRaf = 0;
    this.releaseImage();
    this.containerEl.innerHTML = '';
  }
}
