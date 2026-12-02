/**
 * Leitor Nativo de Arquivos CAD (DXF / DWG) para Projetos de Casas e Galpões Novos
 * - Faz parse direto de entidades LWPOLYLINE e POLYLINE em arquivos DXF (ASCII) no navegador
 * - Suporta unidades em Metros (m), Centímetros (cm) ou Milímetros (mm)
 * - Permite selecionar (por chips ou clicando no desenho) quais polígonos fechados compõem o telhado
 * - Orienta conversão rápida quando um arquivo .dwg binário é enviado
 */

import { escapeHtml, fmtNum } from '../utils/dom.js';
import { PALETTE } from '../utils/theme.js';

const MAX_CHIPS = 40;
const MIN_CHIP_AREA_M2 = 2;
const MAX_FILE_BYTES = 80 * 1024 * 1024;
const CANVAS_FONT = '"DM Sans", system-ui, -apple-system, "Segoe UI", sans-serif';
const SELECTED_FILL = 'rgba(31, 122, 82, 0.55)';
const HOVER_FILL = 'rgba(31, 122, 82, 0.28)';

const AZIMUTH_OPTIONS = [
  [0, 'Norte', 'Norte (N)'],
  [45, 'Nordeste', 'Nordeste (NE)'],
  [90, 'Leste', 'Leste (L)'],
  [135, 'Sudeste', 'Sudeste (SE)'],
  [180, 'Sul', 'Sul (S)'],
  [225, 'Sudoeste', 'Sudoeste (SO)'],
  [270, 'Oeste', 'Oeste (O)'],
  [315, 'Noroeste', 'Noroeste (NO)'],
];

/** Maior extensão (em X ou Y) de uma lista de pontos, sem usar spread (seguro para DXF enorme). */
function pointsSpan(pts) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, maxX, minY, maxY, span: Math.max(maxX - minX, maxY - minY) };
}

/**
 * Registra a polilinha como polígono apenas se estiver fechada:
 * pelo flag do DXF (código 70, bit 1) ou por ter primeiro e último pontos coincidentes.
 */
function pushClosedPolygon(polygons, layer, pts, closedFlag) {
  if (pts.length < 3) return;
  const first = pts[0];
  const last = pts[pts.length - 1];
  const { span } = pointsSpan(pts);
  const gap = Math.hypot(first.x - last.x, first.y - last.y);
  const coincident = gap <= Math.max(0.05, span * 0.002);
  if (!closedFlag && !coincident) return; // polilinha aberta: não delimita área

  // Remove o vértice de fechamento duplicado
  const points = coincident && pts.length > 3 ? pts.slice(0, -1) : pts;
  if (points.length < 3) return;
  polygons.push({ layer, points });
}

function parseEntityRange(lines, from, to) {
  const polygons = [];
  let i = from;

  while (i < to - 1) {
    const code = lines[i];
    const value = lines[i + 1];

    if (code === '0' && value === 'LWPOLYLINE') {
      i += 2;
      let layer = '0';
      let isClosed = false;
      const pts = [];
      let curX = null;

      while (i < to - 1) {
        const c = lines[i];
        const v = lines[i + 1];
        if (c === '0') break;
        if (c === '8') layer = v;
        else if (c === '70') isClosed = (parseInt(v, 10) & 1) === 1;
        else if (c === '10') curX = parseFloat(v);
        else if (c === '20' && curX !== null) {
          const curY = parseFloat(v);
          if (Number.isFinite(curX) && Number.isFinite(curY)) {
            pts.push({ x: curX, y: curY });
          }
          curX = null;
        }
        i += 2;
      }

      pushClosedPolygon(polygons, layer, pts, isClosed);
      continue;
    }

    if (code === '0' && value === 'POLYLINE') {
      i += 2;
      let layer = '0';
      let flags = 0;
      const pts = [];

      while (i < to - 1) {
        const c = lines[i];
        const v = lines[i + 1];
        if (c === '0' && v === 'SEQEND') {
          i += 2;
          break;
        }
        if (c === '0' && v === 'VERTEX') {
          i += 2;
          let vx = null;
          let vy = null;
          while (i < to - 1 && lines[i] !== '0') {
            if (lines[i] === '10') vx = parseFloat(lines[i + 1]);
            else if (lines[i] === '20') vy = parseFloat(lines[i + 1]);
            i += 2;
          }
          if (Number.isFinite(vx) && Number.isFinite(vy)) {
            pts.push({ x: vx, y: vy });
          }
          continue;
        }
        if (c === '0') break; // outra entidade começou sem SEQEND: encerra esta polilinha
        if (c === '8') layer = v;
        else if (c === '70') flags = parseInt(v, 10) || 0; // flags do cabeçalho (os dos VERTEX são consumidos acima)
        i += 2;
      }

      // Ignora malhas 3D (bit 16) e polyface meshes (bit 64): não são contornos de telhado
      if ((flags & 80) === 0) {
        pushClosedPolygon(polygons, layer, pts, (flags & 1) === 1);
      }
      continue;
    }

    i += 2;
  }

  return polygons;
}

/**
 * Extrai polígonos fechados (LWPOLYLINE / POLYLINE) de um DXF ASCII.
 * Lê a seção ENTITIES quando ela existe (evita geometrias internas de blocos);
 * se não houver seção ou ela não trouxer polígonos, varre o arquivo inteiro.
 */
export function parseDxfPolygons(text) {
  const lines = String(text || '')
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .map((l) => l.trim());

  // Alinha a leitura em pares (código, valor) a partir da primeira seção
  let start = 0;
  for (let k = 0; k < lines.length - 1; k++) {
    if (lines[k] === '0' && lines[k + 1] === 'SECTION') {
      start = k;
      break;
    }
  }

  let entFrom = -1;
  let entTo = lines.length;
  for (let k = start; k < lines.length - 3; k += 2) {
    if (lines[k] === '0' && lines[k + 1] === 'SECTION' && lines[k + 2] === '2' && lines[k + 3] === 'ENTITIES') {
      entFrom = k + 4;
      for (let j = entFrom; j < lines.length - 1; j += 2) {
        if (lines[j] === '0' && lines[j + 1] === 'ENDSEC') {
          entTo = j;
          break;
        }
      }
      break;
    }
  }

  if (entFrom >= 0) {
    const fromEntities = parseEntityRange(lines, entFrom, entTo);
    if (fromEntities.length > 0) return fromEntities;
  }
  return parseEntityRange(lines, start, lines.length);
}

/**
 * Área, perímetro e dimensões (retângulo orientado pela maior aresta) de um polígono, já em metros.
 */
export function polygonAreaAndPerim(pts, unitScale) {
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

  const ang = Math.atan2(bdy, bdx);
  const cosA = Math.cos(-ang);
  const sinA = Math.sin(-ang);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    const rx = p.x * cosA - p.y * sinA;
    const ry = p.x * sinA + p.y * cosA;
    if (rx < minX) minX = rx;
    if (rx > maxX) maxX = rx;
    if (ry < minY) minY = ry;
    if (ry > maxY) maxY = ry;
  }
  const dimA = (maxX - minX) * unitScale;
  const dimB = (maxY - minY) * unitScale;

  return {
    areaM2: Number((Math.abs(area2) * 0.5 * unitScale * unitScale).toFixed(1)),
    perimM: Number((perim * unitScale).toFixed(1)),
    widthM: Number(Math.min(dimA, dimB).toFixed(1)),
    lengthM: Number(Math.max(dimA, dimB).toFixed(1)),
  };
}

function polygonCentroid(pts) {
  let area2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const cross = a.x * b.y - b.x * a.y;
    area2 += cross;
    cx += (a.x + b.x) * cross;
    cy += (a.y + b.y) * cross;
  }
  if (Math.abs(area2) < 1e-9) {
    let sx = 0;
    let sy = 0;
    for (const p of pts) {
      sx += p.x;
      sy += p.y;
    }
    return { x: sx / pts.length, y: sy / pts.length };
  }
  return { x: cx / (3 * area2), y: cy / (3 * area2) };
}

function pointInPolygon(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function rawArea(pts) {
  let area2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area2 += a.x * b.y - b.x * a.y;
  }
  return Math.abs(area2) * 0.5;
}

export class CadRoofReader {
  constructor({ containerEl, getContext, onResult }) {
    this.containerEl = containerEl;
    this.getContext = getContext;
    this.onResult = onResult;

    this.fileName = null;
    this.unit = 'm'; // 'm' | 'cm' | 'mm'
    this.rawPolygons = [];
    this.selectedIndices = new Set();
    this.notice = '';
    this.noticeIsError = false;
    this.azimuthDeg = 0;

    this.hoverIdx = -1;
    this._view = null; // transformação desenho → canvas (para o teste de clique)
    this._lastCssW = 0;
    this._resizeObserver = null;

    this.render();
  }

  getUnitScale() {
    if (this.unit === 'mm') return 0.001;
    if (this.unit === 'cm') return 0.01;
    return 1;
  }

  setNotice(text, isError = false) {
    this.notice = text;
    this.noticeIsError = isError;
  }

  render() {
    const scale = this.getUnitScale();
    const enriched = this.rawPolygons.map((poly, idx) => ({
      layer: poly.layer,
      idx,
      ...polygonAreaAndPerim(poly.points, scale),
    }));

    // Chips: todas as superfícies ≥ 2 m²; acima de 40, mostra as 40 maiores
    const eligible = enriched.filter((p) => p.areaM2 >= MIN_CHIP_AREA_M2);
    let chips = eligible;
    let hiddenCount = 0;
    if (eligible.length > MAX_CHIPS) {
      chips = [...eligible]
        .sort((a, b) => b.areaM2 - a.areaM2)
        .slice(0, MAX_CHIPS)
        .sort((a, b) => a.idx - b.idx);
      hiddenCount = eligible.length - MAX_CHIPS;
    }

    this.containerEl.innerHTML = `
      <div class="cad-card">
        <div class="cad-head">
          <div>
            <h4>Importar planta de cobertura (DXF / DWG)</h4>
            <p>Envie o arquivo <strong>.DXF</strong> do projeto arquitetônico (AutoCAD, Revit, SketchUp, LibreCAD) para extrair automaticamente os polígonos e as áreas exatas das águas do telhado.</p>
          </div>
          <button type="button" class="btn btn-primary btn-sm upload-label" id="cad-upload-btn">
            ${this.rawPolygons.length > 0 ? 'Trocar arquivo' : 'Importar arquivo DXF / DWG'}
          </button>
          <input type="file" id="cad-file-input" accept=".dxf,.dwg" hidden />
        </div>

        <div class="cad-toolbar">
          <div class="cad-toolbar-group">
            <label class="inline-param">
              <span>Unidade do desenho:</span>
              <select id="cad-unit-select" class="select-mini">
                <option value="m" ${this.unit === 'm' ? 'selected' : ''}>Metros (m)</option>
                <option value="cm" ${this.unit === 'cm' ? 'selected' : ''}>Centímetros (cm)</option>
                <option value="mm" ${this.unit === 'mm' ? 'selected' : ''}>Milímetros (mm)</option>
              </select>
            </label>
            <label class="inline-param">
              <span>Orientação predominante:</span>
              <select id="cad-az-select" class="select-mini">
                ${AZIMUTH_OPTIONS.map(
                  ([deg, name]) => `<option value="${deg}" ${this.azimuthDeg === deg ? 'selected' : ''}>${name} (${deg}°)</option>`
                ).join('')}
              </select>
            </label>
          </div>
          ${this.fileName ? `<span class="cad-file-name">Arquivo: <strong>${escapeHtml(this.fileName)}</strong></span>` : ''}
        </div>

        ${
          this.rawPolygons.length > 0
            ? `
              <div class="cad-canvas-wrap">
                <canvas id="cad-canvas" role="img" aria-label="Planta do arquivo CAD. Clique em uma superfície para marcar ou desmarcar como telhado."></canvas>
              </div>
              <div class="cad-poly-list" role="group" aria-label="Superfícies do telhado">
                ${chips
                  .map((p) => {
                    const selected = this.selectedIndices.has(p.idx);
                    return `
                      <button type="button" class="cad-poly-chip ${selected ? 'selected' : ''}" data-cad-poly="${p.idx}" aria-pressed="${selected}">
                        ${p.layer !== '0' ? `[${escapeHtml(p.layer)}] ` : ''}Superfície ${p.idx + 1} — ${fmtNum(p.areaM2, 1)} m²
                      </button>
                    `;
                  })
                  .join('')}
                ${hiddenCount > 0 ? `<span class="cad-poly-more">+${hiddenCount} menores ocultos (clique no desenho para selecioná-los)</span>` : ''}
              </div>
            `
            : `
              <div class="roof-dropzone" id="cad-dropzone" role="button" tabindex="0" aria-label="Importar arquivo DXF ou DWG da planta de cobertura">
                <div class="drop-icon" aria-hidden="true">
                  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                    <polyline points="14 2 14 8 20 8"/>
                    <line x1="16" y1="13" x2="8" y2="13"/>
                    <line x1="16" y1="17" x2="8" y2="17"/>
                  </svg>
                </div>
                <strong>Arraste um arquivo .DXF (ou .DWG) da planta de cobertura aqui</strong>
                <span>Ou clique para escolher o arquivo. Para arquivos .DWG binários, exporte como DXF no AutoCAD/LibreCAD para a leitura geométrica automática.</span>
              </div>
            `
        }

        ${
          this.notice
            ? `<div class="cad-notice ${this.noticeIsError ? 'is-error' : ''}" role="${this.noticeIsError ? 'alert' : 'status'}">${escapeHtml(this.notice)}</div>`
            : ''
        }
      </div>
    `;

    this.bindEvents();
    if (this.rawPolygons.length > 0) {
      this.drawCadCanvas();
    }
  }

  bindEvents() {
    const root = this.containerEl;
    const fileInp = root.querySelector('#cad-file-input');
    if (fileInp) {
      fileInp.addEventListener('change', (e) => {
        const f = e.target.files?.[0];
        if (f) this.handleFile(f);
        e.target.value = ''; // permite reenviar o mesmo arquivo
      });
    }
    root.querySelector('#cad-upload-btn')?.addEventListener('click', () => fileInp?.click());

    const dropzone = root.querySelector('#cad-dropzone');
    if (dropzone) {
      dropzone.addEventListener('click', () => fileInp?.click());
      dropzone.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          fileInp?.click();
        }
      });
    }

    // Arrastar e soltar: na área vazia ou sobre o desenho já carregado
    const dropTarget = dropzone || root.querySelector('.cad-canvas-wrap');
    if (dropTarget) {
      dropTarget.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropTarget.classList.add('dragover');
      });
      dropTarget.addEventListener('dragleave', () => dropTarget.classList.remove('dragover'));
      dropTarget.addEventListener('drop', (e) => {
        e.preventDefault();
        dropTarget.classList.remove('dragover');
        const f = e.dataTransfer?.files?.[0];
        if (f) this.handleFile(f);
      });
    }

    root.querySelector('#cad-unit-select')?.addEventListener('change', (e) => {
      this.unit = e.target.value;
      this.emitResult();
      this.render();
    });

    root.querySelector('#cad-az-select')?.addEventListener('change', (e) => {
      this.azimuthDeg = Number(e.target.value) || 0;
      this.emitResult();
    });

    root.querySelectorAll('[data-cad-poly]').forEach((btn) => {
      btn.addEventListener('click', () => this.togglePolygon(Number(btn.dataset.cadPoly)));
    });

    // Canvas: clique/toque alterna a superfície sob o ponteiro
    const canvas = root.querySelector('#cad-canvas');
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    if (canvas) {
      canvas.addEventListener('click', (e) => {
        const idx = this.hitTest(e, canvas);
        if (idx >= 0) this.togglePolygon(idx);
      });
      canvas.addEventListener('pointermove', (e) => {
        if (e.pointerType === 'touch') return;
        const idx = this.hitTest(e, canvas);
        canvas.style.cursor = idx >= 0 ? 'pointer' : 'default';
        if (idx !== this.hoverIdx) {
          this.hoverIdx = idx;
          this.drawCadCanvas();
        }
      });
      canvas.addEventListener('pointerleave', () => {
        if (this.hoverIdx !== -1) {
          this.hoverIdx = -1;
          this.drawCadCanvas();
        }
      });

      if (typeof ResizeObserver !== 'undefined') {
        this._resizeObserver = new ResizeObserver((entries) => {
          const w = Math.round(entries[0]?.contentRect?.width || 0);
          if (w > 0 && w !== this._lastCssW) this.drawCadCanvas();
        });
        this._resizeObserver.observe(canvas.parentElement || canvas);
      }
    }
  }

  /** Alterna a seleção sem recriar o DOM: atualiza chips, redesenha o canvas e emite o resultado. */
  togglePolygon(idx) {
    if (!this.rawPolygons[idx]) return;
    if (this.selectedIndices.has(idx)) this.selectedIndices.delete(idx);
    else this.selectedIndices.add(idx);

    this.containerEl.querySelectorAll('[data-cad-poly]').forEach((btn) => {
      const selected = this.selectedIndices.has(Number(btn.dataset.cadPoly));
      btn.classList.toggle('selected', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });
    this.drawCadCanvas();
    this.emitResult();
  }

  /** Índice do polígono sob o ponteiro (o de menor área quando há sobreposição) ou -1. */
  hitTest(e, canvas) {
    const v = this._view;
    if (!v) return -1;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return -1;
    const cx = ((e.clientX - rect.left) * v.cssW) / rect.width;
    const cy = ((e.clientY - rect.top) * v.cssH) / rect.height;
    const x = (cx - v.offsetX) / v.scale + v.minX;
    const y = (v.cssH - cy - v.offsetY) / v.scale + v.minY;

    let best = -1;
    let bestArea = Infinity;
    for (let i = 0; i < this.rawPolygons.length; i++) {
      const pts = this.rawPolygons[i].points;
      if (!pointInPolygon(x, y, pts)) continue;
      const area = rawArea(pts);
      if (area < bestArea) {
        bestArea = area;
        best = i;
      }
    }
    return best;
  }

  handleFile(file) {
    const name = file.name || 'arquivo';
    const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';

    if (ext !== 'dxf' && ext !== 'dwg') {
      this.setNotice(
        `"${name}" não é um arquivo CAD suportado. Envie a planta de cobertura em .DXF (ou .DWG para receber as instruções de conversão).`,
        true
      );
      this.render();
      return;
    }

    this.fileName = name;

    if (ext === 'dwg') {
      this.rawPolygons = [];
      this.selectedIndices.clear();
      this.setNotice(
        'Arquivo .DWG detectado (formato binário proprietário do AutoCAD). Para a extração automática dos polígonos direto no navegador, abra o arquivo no AutoCAD, LibreCAD ou QCAD e salve como "AutoCAD DXF (.dxf)", depois importe aqui — ou use a opção "Dimensionais (várias superfícies)" na Etapa 2.'
      );
      this.emitResult();
      this.render();
      return;
    }

    if (file.size > MAX_FILE_BYTES) {
      this.rawPolygons = [];
      this.selectedIndices.clear();
      this.setNotice(
        `O arquivo tem ${fmtNum(file.size / (1024 * 1024), 0)} MB — grande demais para leitura no navegador. Exporte apenas a planta de cobertura (layers do telhado) em um DXF menor.`,
        true
      );
      this.emitResult();
      this.render();
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => {
      this.rawPolygons = [];
      this.selectedIndices.clear();
      this.setNotice('Não foi possível ler o arquivo. Tente exportá-lo novamente como DXF (ASCII).', true);
      this.emitResult();
      this.render();
    };
    reader.onload = (ev) => {
      const text = String(ev.target.result || '');

      if (text.startsWith('AutoCAD Binary DXF')) {
        this.rawPolygons = [];
        this.selectedIndices.clear();
        this.setNotice(
          'Este é um DXF binário. Salve novamente como DXF em texto (ASCII) — no AutoCAD: "Salvar como → AutoCAD DXF" com a opção ASCII — e importe aqui.',
          true
        );
        this.emitResult();
        this.render();
        return;
      }

      const polys = parseDxfPolygons(text);
      if (polys.length === 0) {
        this.rawPolygons = [];
        this.selectedIndices.clear();
        this.setNotice(
          'Nenhuma polilinha fechada (LWPOLYLINE/POLYLINE) foi encontrada neste DXF. Verifique se as águas do telhado estão desenhadas como polilinhas fechadas (comando PEDIT / BOUNDARY).',
          true
        );
        this.emitResult();
        this.render();
        return;
      }

      // Heurística de unidade automática baseada no tamanho do maior polígono
      let maxSpan = 0;
      for (const p of polys) {
        const { span } = pointsSpan(p.points);
        if (span > maxSpan) maxSpan = span;
      }
      if (maxSpan > 1500) this.unit = 'mm';
      else if (maxSpan > 200) this.unit = 'cm';
      else this.unit = 'm';

      this.rawPolygons = polys;
      this.selectedIndices.clear();
      this.hoverIdx = -1;
      const scale = this.getUnitScale();
      polys.forEach((p, idx) => {
        const { areaM2 } = polygonAreaAndPerim(p.points, scale);
        if (areaM2 >= 8) this.selectedIndices.add(idx);
      });
      if (this.selectedIndices.size === 0) this.selectedIndices.add(0);

      this.setNotice(
        `${polys.length} superfície(s) fechada(s) lida(s) do DXF (unidade detectada: ${this.unit}). Clique nos chips ou diretamente no desenho para marcar/desmarcar quais superfícies compõem o telhado.`
      );
      this.emitResult();
      this.render();
    };
    reader.readAsText(file);
  }

  drawCadCanvas() {
    const canvas = this.containerEl.querySelector('#cad-canvas');
    if (!canvas || this.rawPolygons.length === 0) return;

    // Tamanho responsivo e nítido: largura do contêiner × devicePixelRatio
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    const measured = Math.round(canvas.getBoundingClientRect().width);
    const cssW = Math.max(240, measured || 760);
    const cssH = Math.min(420, Math.max(180, Math.round(cssW * 0.45)));
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    canvas.style.height = `${cssH}px`;
    const pxW = Math.round(cssW * dpr);
    const pxH = Math.round(cssH * dpr);
    if (canvas.width !== pxW) canvas.width = pxW;
    if (canvas.height !== pxH) canvas.height = pxH;
    this._lastCssW = measured;

    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.fillStyle = PALETTE.ink;
    ctx.fillRect(0, 0, cssW, cssH);
    ctx.lineJoin = 'round';

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const poly of this.rawPolygons) {
      for (const p of poly.points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
    }

    const pad = 28;
    const scale = Math.min(
      (cssW - pad * 2) / Math.max(1e-6, maxX - minX),
      (cssH - pad * 2) / Math.max(1e-6, maxY - minY)
    );
    const offsetX = (cssW - (maxX - minX) * scale) / 2;
    const offsetY = (cssH - (maxY - minY) * scale) / 2;
    this._view = { minX, minY, scale, offsetX, offsetY, cssW, cssH };

    const toCanvas = (p) => ({
      x: offsetX + (p.x - minX) * scale,
      y: cssH - (offsetY + (p.y - minY) * scale),
    });

    const tracePath = (poly) => {
      ctx.beginPath();
      poly.points.forEach((pt, i) => {
        const c = toCanvas(pt);
        if (i === 0) ctx.moveTo(c.x, c.y);
        else ctx.lineTo(c.x, c.y);
      });
      ctx.closePath();
    };

    // 1. Não selecionados primeiro, selecionados por cima
    this.rawPolygons.forEach((poly, idx) => {
      if (this.selectedIndices.has(idx)) return;
      const isHover = idx === this.hoverIdx;
      tracePath(poly);
      ctx.fillStyle = isHover ? HOVER_FILL : 'rgba(255, 255, 255, 0.06)';
      ctx.fill();
      ctx.strokeStyle = isHover ? PALETTE.sunSoft : 'rgba(255, 255, 255, 0.38)';
      ctx.lineWidth = isHover ? 1.8 : 1;
      ctx.stroke();
    });
    this.rawPolygons.forEach((poly, idx) => {
      if (!this.selectedIndices.has(idx)) return;
      tracePath(poly);
      ctx.fillStyle = SELECTED_FILL;
      ctx.fill();
      ctx.strokeStyle = idx === this.hoverIdx ? PALETTE.sunSoft : PALETTE.sun;
      ctx.lineWidth = 2.4;
      ctx.stroke();
    });

    // 2. Rótulos "S<n> · área" dos selecionados
    const unitScale = this.getUnitScale();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    this.rawPolygons.forEach((poly, idx) => {
      if (!this.selectedIndices.has(idx)) return;
      const { minX: bx0, maxX: bx1, minY: by0, maxY: by1 } = pointsSpan(poly.points);
      const boxW = (bx1 - bx0) * scale;
      const boxH = (by1 - by0) * scale;
      if (boxW < 22 || boxH < 14) return; // pequeno demais para rotular

      const { areaM2 } = polygonAreaAndPerim(poly.points, unitScale);
      const short = `S${idx + 1}`;
      const full = `${short} · ${fmtNum(areaM2, 1)} m²`;
      const fontPx = 11.5;
      ctx.font = `700 ${fontPx}px ${CANVAS_FONT}`;
      const text = ctx.measureText(full).width + 14 <= boxW ? full : short;
      const tw = ctx.measureText(text).width;
      const c = toCanvas(polygonCentroid(poly.points));
      const h = fontPx * 1.55;

      ctx.fillStyle = PALETTE.sun;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') ctx.roundRect(c.x - tw / 2 - 6, c.y - h / 2, tw + 12, h, 5);
      else ctx.rect(c.x - tw / 2 - 6, c.y - h / 2, tw + 12, h);
      ctx.fill();
      ctx.fillStyle = PALETTE.ink;
      ctx.fillText(text, c.x, c.y + 0.5);
    });
  }

  emitResult() {
    const scale = this.getUnitScale();
    const ctx = this.getContext() || {};
    const chosen = Array.from(this.selectedIndices)
      .sort((a, b) => a - b)
      .map((idx) => this.rawPolygons[idx])
      .filter(Boolean)
      .map((p) => polygonAreaAndPerim(p.points, scale));

    if (chosen.length === 0) {
      this.onResult(null);
      return;
    }

    const totalRoofAreaM2 = Number(chosen.reduce((s, c) => s + c.areaM2, 0).toFixed(1));
    const usableAreaM2 = Number((totalRoofAreaM2 * 0.85).toFixed(1));
    const perimeterM = Number(chosen.reduce((s, c) => s + c.perimM, 0).toFixed(1));
    const dirLabel = (AZIMUTH_OPTIONS.find(([deg]) => deg === this.azimuthDeg) || AZIMUTH_OPTIONS[0])[2];
    const moduleFit = Math.max(0, Math.floor(usableAreaM2 / Math.max(1, ctx.moduleAreaM2 || 2.58)));

    this.onResult({
      ok: true,
      roofCount: chosen.length,
      totalRoofAreaM2,
      usableAreaM2,
      perimeterM,
      dimensionsM: { width: chosen[0].widthM, length: chosen[0].lengthM },
      detectedAzimuthDeg: this.azimuthDeg,
      detectedOrientationLabel: `${this.azimuthDeg}° — ${dirLabel}`,
      recommendedTiltDeg: Math.max(10, Math.min(35, Math.round(Math.abs(ctx.lat || -22.9)))),
      maxModulesFit: moduleFit,
      packedModulesCount: moduleFit,
    });
  }

  /** Limpa arquivo, polígonos, seleção e avisos (usado em "Reiniciar simulação"). */
  reset() {
    this.fileName = null;
    this.unit = 'm';
    this.rawPolygons = [];
    this.selectedIndices.clear();
    this.notice = '';
    this.noticeIsError = false;
    this.azimuthDeg = 0;
    this.hoverIdx = -1;
    this._view = null;
    this._lastCssW = 0;
    this.render();
    this.onResult(null);
  }

  /** Desconecta observadores (para desmontar o componente). */
  destroy() {
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    this.containerEl.innerHTML = '';
  }
}
