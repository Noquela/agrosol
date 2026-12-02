/**
 * Seletor Geográfico + Modelagem Multi-Telhado + Grade Real de Módulos no Mapa Satélite
 * - Múltiplos telhados no mesmo projeto (Telhado 1, Telhado 2, ...)
 * - Encaixe geométrico real dos retângulos dos módulos dentro de cada polígono
 * - Linhas auxiliares para medição de distância de cabeamento (m)
 * - Histórico completo de desfazer (Voltar / Ctrl+Z)
 * - Exportação/importação de estado para salvamento em localStorage
 * - Vértices arrastáveis (clique duplo remove) e grade de módulos em uma única camada
 * - Camada de satélite reserva (Esri) quando a principal falha
 * - Retângulo em 3 cliques (dois cantos de um lado + o lado oposto), com medidas ao vivo
 */

import { parseGoogleMapsInput } from '../engine/solarGeometry.js';
import { PALETTE } from '../utils/theme.js';
import { distanceMeters, projectToLocalMeters, localMetersToLatLng, rectFromThreePoints, polygonEdges } from '../utils/roofGeometry.js';
import { suggestAddresses, searchAddress } from '../utils/geocode.js';

// Menor lado aceito ao desenhar um retângulo (evita retângulos acidentais por clique duplo)
const MIN_RECT_SIDE_M = 1;
const fmtMeters = (m) => `${m.toFixed(1).replace('.', ',')} m`;
const fmtArea = (m2) => `${m2.toFixed(1).replace('.', ',')} m²`;

function pointInPolygon(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointToSegmentDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Encaixa retângulos reais dos módulos dentro do polígono do telhado,
 * respeitando recuo de borda (0,50 m), corredores de manutenção NBR 17193 (0,80 m a cada 10 módulos)
 * e alinhamento à maior aresta.
 * Separa a contagem matemática exata (sem limite de 450!) da renderização visual (agrupada em
 * mesas/fileiras quando passa de 500 placas para manter 60 FPS em galpões industriais).
 */
function packModulesInPolygon(localPts, edgeAngle, refLat, refLon, moduleAreaM2 = 2.58) {
  if (!localPts || localPts.length < 3) return { count: 0, visualPolys: [] };

  const scale = Math.sqrt(Math.max(1, moduleAreaM2) / 2.58);
  const modW = 1.134 * scale;
  const modH = 2.278 * scale;
  const gap = 0.03;
  const setback = 0.50;
  const walkwayWidth = 0.80;
  const blockCols = 10; // Corredor de manutenção NBR 17193 a cada 10 colunas
  const blockRows = 4;  // Corredor longitudinal a cada 4 fileiras

  const cosA = Math.cos(-edgeAngle);
  const sinA = Math.sin(-edgeAngle);
  const rotPoly = localPts.map((p) => ({
    x: p.x * cosA - p.y * sinA,
    y: p.x * sinA + p.y * cosA,
  }));

  const minX = Math.min(...rotPoly.map((p) => p.x));
  const maxX = Math.max(...rotPoly.map((p) => p.x));
  const minY = Math.min(...rotPoly.map((p) => p.y));
  const maxY = Math.max(...rotPoly.map((p) => p.y));

  const isCellValid = (x, y, w, h) => {
    const corners = [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ];
    for (const c of corners) {
      if (!pointInPolygon(c.x, c.y, rotPoly)) return false;
      for (let i = 0; i < rotPoly.length; i++) {
        const a = rotPoly[i];
        const b = rotPoly[(i + 1) % rotPoly.length];
        if (pointToSegmentDist(c.x, c.y, a.x, a.y, b.x, b.y) < setback * 0.65) {
          return false;
        }
      }
    }
    return true;
  };

  const evaluateLayout = (w, h) => {
    const rows = [];
    let totalCount = 0;
    let rIdx = 0;

    for (let y = minY + setback; y + h <= maxY - setback; ) {
      const rowCells = [];
      let cIdx = 0;
      for (let x = minX + setback; x + w <= maxX - setback; ) {
        if (isCellValid(x, y, w, h)) {
          rowCells.push({ x, y, w, h });
          totalCount++;
        }
        cIdx++;
        x += w + gap + (cIdx % blockCols === 0 ? walkwayWidth : 0);
      }
      if (rowCells.length > 0) rows.push(rowCells);
      rIdx++;
      y += h + gap + (rIdx % blockRows === 0 ? walkwayWidth : 0);
    }

    return { totalCount, rows, w, h };
  };

  const portrait = evaluateLayout(modW, modH);
  const landscape = evaluateLayout(modH, modW);
  const chosen = portrait.totalCount >= landscape.totalCount ? portrait : landscape;

  if (chosen.totalCount === 0) return { count: 0, visualPolys: [] };

  const cosB = Math.cos(edgeAngle);
  const sinB = Math.sin(edgeAngle);
  const rectToLatLng = (x, y, w, h) =>
    [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ].map((c) => {
      const lx = c.x * cosB - c.y * sinB;
      const ly = c.x * sinB + c.y * cosB;
      return localMetersToLatLng(lx, ly, refLat, refLon);
    });

  const visualPolys = [];
  if (chosen.totalCount <= 1500) {
    // Até 1.500 placas: desenha cada placa individualmente (todas em uma única camada)
    chosen.rows.forEach((rowCells) => {
      rowCells.forEach((c) => {
        visualPolys.push(rectToLatLng(c.x, c.y, c.w, c.h));
      });
    });
  } else {
    // Acima de 1.500 placas (galpões industriais): agrupa blocos contínuos por fileira (mesas)
    // cobrindo 100% do telhado com corredores NBR visíveis e altíssima performance
    chosen.rows.forEach((rowCells) => {
      let runStart = rowCells[0];
      let runEnd = rowCells[0];
      for (let i = 1; i < rowCells.length; i++) {
        const cur = rowCells[i];
        const expectedNextX = runEnd.x + runEnd.w + gap;
        if (Math.abs(cur.x - expectedNextX) < 0.12) {
          runEnd = cur;
        } else {
          visualPolys.push(rectToLatLng(runStart.x, runStart.y, runEnd.x + runEnd.w - runStart.x, runStart.h));
          runStart = cur;
          runEnd = cur;
        }
      }
      visualPolys.push(rectToLatLng(runStart.x, runStart.y, runEnd.x + runEnd.w - runStart.x, runStart.h));
    });
  }

  return { count: chosen.totalCount, visualPolys };
}

function computeRoofMetricsFromLatLngs(pts, moduleAreaM2 = 2.58) {
  if (!pts || pts.length < 3) return null;

  const refLat = pts.reduce((s, p) => s + p.lat, 0) / pts.length;
  const refLon = pts.reduce((s, p) => s + p.lon, 0) / pts.length;
  const local = projectToLocalMeters(pts, refLat, refLon);

  let area2 = 0;
  let perimM = 0;
  let bestLen = -1;
  let bdx = 1;
  let bdy = 0;

  for (let i = 0; i < local.length; i++) {
    const p1 = local[i];
    const p2 = local[(i + 1) % local.length];
    area2 += p1.x * p2.y - p2.x * p1.y;
    const len = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    perimM += len;
    if (len > bestLen) {
      bestLen = len;
      bdx = p2.x - p1.x;
      bdy = p2.y - p1.y;
    }
  }

  const totalRoofAreaM2 = Number((Math.abs(area2) * 0.5).toFixed(1));
  const usableAreaM2 = Number((totalRoofAreaM2 * 0.85).toFixed(1));

  const edgeAngle = Math.atan2(bdy, bdx);
  const cosA = Math.cos(-edgeAngle);
  const sinA = Math.sin(-edgeAngle);
  const rotXs = local.map((p) => p.x * cosA - p.y * sinA);
  const rotYs = local.map((p) => p.x * sinA + p.y * cosA);
  const dimA = Number((Math.max(...rotXs) - Math.min(...rotXs)).toFixed(1));
  const dimB = Number((Math.max(...rotYs) - Math.min(...rotYs)).toFixed(1));

  const packedResult = packModulesInPolygon(local, edgeAngle, refLat, refLon, moduleAreaM2);
  const packedPanelLatLngs = packedResult.visualPolys;
  const packedModulesCount = packedResult.count;

  const normals = [
    [-bdy, bdx],
    [bdy, -bdx],
  ];
  const idealAz = refLat < 0 ? 0 : 180;
  const candidates = normals.map(([nx, ny]) => ((Math.atan2(nx, ny) * 180) / Math.PI + 360) % 360);
  const angDist = (a, b) => {
    const d = Math.abs(a - b) % 360;
    return Math.min(d, 360 - d);
  };
  const az = Math.round(
    candidates.reduce((best, c) => (angDist(c, idealAz) < angDist(best, idealAz) ? c : best))
  ) % 360;

  const dirs = [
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
  const dirLabel = dirs.reduce((best, d) => (Math.abs(d[0] - az) < Math.abs(best[0] - az) ? d : best))[1];

  const areaBasedFit = Math.max(0, Math.floor(usableAreaM2 / Math.max(1, moduleAreaM2)));
  const maxModulesFit = packedModulesCount > 0 ? packedModulesCount : areaBasedFit;

  return {
    ok: true,
    totalRoofAreaM2,
    usableAreaM2,
    perimeterM: Number(perimM.toFixed(1)),
    dimensionsM: { width: Math.min(dimA, dimB), length: Math.max(dimA, dimB) },
    detectedAzimuthDeg: az,
    detectedOrientationLabel: `${az}° — ${dirLabel}`,
    recommendedTiltDeg: Math.max(10, Math.min(35, Math.round(Math.abs(refLat)))),
    maxModulesFit,
    packedModulesCount,
    packedPanelLatLngs,
    vertexCount: pts.length,
    centerLat: Number(refLat.toFixed(6)),
    centerLon: Number(refLon.toFixed(6)),
  };
}

export class MapPicker {
  constructor({
    mapContainerId,
    initialLat,
    initialLon,
    onSelectCoords,
    onRoofChange,
    onToolStateChange,
    getModuleAreaM2,
    onLayerChange,
  }) {
    this.mapContainerId = mapContainerId;
    this.lat = initialLat;
    this.lon = initialLon;
    this.onSelectCoords = onSelectCoords;
    this.onRoofChange = onRoofChange || (() => {});
    this.onToolStateChange = onToolStateChange || (() => {});
    this.getModuleAreaM2 = getModuleAreaM2 || (() => 2.58);
    this.onLayerChange = onLayerChange || (() => {});
    this.searchSeq = 0;
    this.tileErrorCount = 0;

    this.map = null;
    this.marker = null;
    this.tileLayer = null;
    this.currentLayerType = 'hybrid';

    // Suporte a múltiplos telhados no mesmo projeto
    this.toolMode = 'pin'; // 'pin' | 'rect' | 'roof' | 'line'
    this.roofs = [{ name: 'Telhado 1', points: [] }];
    this.activeRoofIndex = 0;
    this.auxLines = [];
    this.pendingLineStart = null;
    // Retângulo em andamento: { a } depois do 1º clique, { a, b } depois do 2º
    this.pendingRect = null;
    this.rectNotice = null;
    this.rectCursor = null;
    this.previewRaf = 0;
    this.history = [];
    this.drawLayer = null;
    this.previewLayer = null;

    this.initMap();
  }

  get activeRoof() {
    return this.roofs[this.activeRoofIndex] || this.roofs[0];
  }

  initMap() {
    const el = document.getElementById(this.mapContainerId);
    if (!el) return;

    if (typeof window.L === 'undefined') {
      el.innerHTML = `
        <div class="map-offline-fallback">
          <strong>Mapa interativo indisponível offline.</strong><br/>
          Você ainda pode colar um link do Google Maps ou informar Latitude/Longitude manualmente acima.
        </div>
      `;
      return;
    }

    const L = window.L;
    this.map = L.map(this.mapContainerId, {
      center: [this.lat, this.lon],
      zoom: 16,
      zoomControl: true,
    });

    this.setLayer('hybrid');
    L.control.scale({ imperial: false, position: 'bottomright' }).addTo(this.map);
    this.drawLayer = L.layerGroup().addTo(this.map);
    this.previewLayer = L.layerGroup().addTo(this.map);

    const pinIcon = L.divIcon({
      className: 'agrosol-map-pin',
      html: `<div class="pin-pulse"></div><div class="pin-core"></div>`,
      iconSize: [24, 24],
      iconAnchor: [12, 12],
    });

    this.marker = L.marker([this.lat, this.lon], {
      draggable: true,
      icon: pinIcon,
    }).addTo(this.map);

    this.map.on('click', (e) => {
      const lat = Number(e.latlng.lat.toFixed(6));
      const lon = Number(e.latlng.lng.toFixed(6));

      if (this.toolMode === 'rect') {
        this.handleRectClick({ lat, lon });
        return;
      }

      if (this.toolMode === 'roof') {
        this.pushHistory();
        this.activeRoof.points.push({ lat, lon });
        this.redrawOverlays();
        this.emitRoofMetrics();
        this.emitToolState();
        return;
      }

      if (this.toolMode === 'line') {
        this.pushHistory();
        if (!this.pendingLineStart) {
          this.pendingLineStart = { lat, lon };
        } else {
          this.auxLines.push({ p1: this.pendingLineStart, p2: { lat, lon } });
          this.pendingLineStart = null;
        }
        this.redrawOverlays();
        this.emitRoofMetrics();
        this.emitToolState();
        return;
      }

      this.moveTo(lat, lon, true, Math.max(this.map.getZoom(), 18));
      this.onSelectCoords(lat, lon, 'Ponto selecionado no mapa');
    });

    this.marker.on('dragend', () => {
      const pos = this.marker.getLatLng();
      const lat = Number(pos.lat.toFixed(6));
      const lon = Number(pos.lng.toFixed(6));
      this.lat = lat;
      this.lon = lon;
      this.onSelectCoords(lat, lon, 'Marcador ajustado no telhado');
    });

    // Prévia do retângulo acompanhando o ponteiro (no toque não há ponteiro: vale só o clique)
    this.map.on('mousemove', (e) => {
      if (this.toolMode !== 'rect' || !this.pendingRect) return;
      this.rectCursor = { lat: e.latlng.lat, lon: e.latlng.lng };
      if (this.previewRaf) return;
      this.previewRaf = requestAnimationFrame(() => {
        this.previewRaf = 0;
        this.renderRectPreview();
      });
    });

    // Os rótulos de medida dependem do tamanho dos lados na tela
    this.map.on('zoomend', () => {
      if (this.toolMode === 'pin') return;
      this.redrawOverlays();
      this.renderRectPreview();
    });

    this.emitToolState();
  }

  /** Retângulo em 3 cliques: canto, segundo canto do mesmo lado, lado oposto. */
  handleRectClick(pt) {
    const pending = this.pendingRect;
    this.rectNotice = null;

    if (!pending) {
      this.pushHistory();
      this.pendingRect = { a: pt };
    } else if (!pending.b) {
      if (distanceMeters(pending.a, pt) < MIN_RECT_SIDE_M) {
        this.rectNotice = 'side';
      } else {
        this.pushHistory();
        this.pendingRect = { a: pending.a, b: pt };
      }
    } else {
      const rect = rectFromThreePoints(pending.a, pending.b, pt);
      if (!rect || rect.widthM < MIN_RECT_SIDE_M) {
        this.rectNotice = 'width';
      } else {
        this.pushHistory();
        if (this.activeRoof.points.length === 0) {
          this.activeRoof.points = rect.points;
        } else {
          // O telhado atual já está desenhado: o novo retângulo vira outro telhado
          this.roofs.push({ name: `Telhado ${this.roofs.length + 1}`, points: rect.points });
          this.activeRoofIndex = this.roofs.length - 1;
        }
        this.pendingRect = null;
      }
    }

    this.rectCursor = null;
    this.redrawOverlays();
    this.renderRectPreview();
    this.emitRoofMetrics();
    this.emitToolState();
  }

  /** Cancela um retângulo ou uma linha começados e ainda não concluídos. */
  cancelPending() {
    if (!this.pendingRect && !this.pendingLineStart) return false;
    this.pushHistory();
    this.pendingRect = null;
    this.pendingLineStart = null;
    this.rectNotice = null;
    this.redrawOverlays();
    this.renderRectPreview();
    this.emitToolState();
    return true;
  }

  measureLabel(latlng, text, extraClass = '') {
    const L = window.L;
    return L.marker(latlng, {
      icon: L.divIcon({
        className: `roof-line-label ${extraClass}`.trim(),
        html: `<span>${text}</span>`,
        iconSize: [84, 20],
        iconAnchor: [42, 10],
      }),
      interactive: false,
      keyboard: false,
    });
  }

  /** Desenha o retângulo em andamento: pontos já clicados, lado, largura e área. */
  renderRectPreview() {
    if (!this.previewLayer || typeof window.L === 'undefined') return;
    const L = window.L;
    this.previewLayer.clearLayers();
    const pending = this.toolMode === 'rect' ? this.pendingRect : null;
    if (!pending) return;

    const cursor = this.rectCursor;
    const dot = (p) =>
      L.circleMarker([p.lat, p.lon], {
        radius: 6,
        color: PALETTE.ink,
        weight: 2,
        fillColor: PALETTE.sun,
        fillOpacity: 1,
        interactive: false,
      }).addTo(this.previewLayer);
    const mid = (p, q) => [(p.lat + q.lat) / 2, (p.lon + q.lon) / 2];

    if (!pending.b) {
      dot(pending.a);
      if (cursor) {
        L.polyline([[pending.a.lat, pending.a.lon], [cursor.lat, cursor.lon]], {
          color: PALETTE.sun,
          weight: 3,
          dashArray: '6, 6',
          interactive: false,
        }).addTo(this.previewLayer);
        const len = distanceMeters(pending.a, cursor);
        if (len >= MIN_RECT_SIDE_M) this.measureLabel(mid(pending.a, cursor), fmtMeters(len)).addTo(this.previewLayer);
      }
      return;
    }

    const rect = cursor ? rectFromThreePoints(pending.a, pending.b, cursor) : null;
    if (rect && rect.widthM >= MIN_RECT_SIDE_M) {
      const [a, b, c] = rect.points;
      L.polygon(
        rect.points.map((p) => [p.lat, p.lon]),
        { color: PALETTE.sun, weight: 3, dashArray: '6, 6', fillColor: PALETTE.leaf, fillOpacity: 0.22, interactive: false }
      ).addTo(this.previewLayer);
      this.measureLabel(mid(a, b), fmtMeters(rect.sideM)).addTo(this.previewLayer);
      this.measureLabel(mid(b, c), fmtMeters(rect.widthM)).addTo(this.previewLayer);
      this.measureLabel(mid(a, c), fmtArea(rect.areaM2), 'is-area').addTo(this.previewLayer);
    } else {
      L.polyline([[pending.a.lat, pending.a.lon], [pending.b.lat, pending.b.lon]], {
        color: PALETTE.sun,
        weight: 3,
        interactive: false,
      }).addTo(this.previewLayer);
      this.measureLabel(mid(pending.a, pending.b), fmtMeters(distanceMeters(pending.a, pending.b))).addTo(this.previewLayer);
    }
    dot(pending.a);
    dot(pending.b);
  }

  addNewRoof() {
    this.pushHistory();
    const nextNum = this.roofs.length + 1;
    this.roofs.push({ name: `Telhado ${nextNum}`, points: [] });
    this.activeRoofIndex = this.roofs.length - 1;
    this.pendingRect = null;
    // Mantém a ferramenta de desenho em uso; fora dela, começa pelo retângulo
    this.setToolMode(this.toolMode === 'roof' ? 'roof' : 'rect');
    this.emitRoofMetrics();
    this.emitToolState();
  }

  selectRoof(index) {
    if (index < 0 || index >= this.roofs.length) return;
    this.activeRoofIndex = index;
    this.redrawOverlays();
    this.emitToolState();
  }

  removeRoof(index) {
    this.pendingRect = null;
    if (this.roofs.length <= 1) {
      this.pushHistory();
      this.roofs[0].points = [];
    } else {
      this.pushHistory();
      this.roofs.splice(index, 1);
      this.roofs.forEach((r, idx) => {
        r.name = `Telhado ${idx + 1}`;
      });
      this.activeRoofIndex = Math.min(this.activeRoofIndex, this.roofs.length - 1);
    }
    this.redrawOverlays();
    this.emitRoofMetrics();
    this.emitToolState();
  }

  setToolMode(mode) {
    this.toolMode = mode;
    if (mode !== 'line') {
      this.pendingLineStart = null;
    }
    if (mode !== 'rect') {
      this.pendingRect = null;
    }
    this.rectNotice = null;
    this.rectCursor = null;
    const container = this.map?.getContainer();
    if (container) {
      container.style.cursor = mode === 'pin' ? '' : 'crosshair';
    }
    if (this.map) {
      if (mode === 'pin') this.map.doubleClickZoom.enable();
      else this.map.doubleClickZoom.disable();
    }
    this.redrawOverlays();
    this.renderRectPreview();
    this.emitToolState();
  }

  pushHistory() {
    this.history.push({
      roofs: this.roofs.map((r) => ({
        name: r.name,
        points: r.points.map((p) => ({ ...p })),
      })),
      activeRoofIndex: this.activeRoofIndex,
      auxLines: this.auxLines.map((l) => ({ p1: { ...l.p1 }, p2: { ...l.p2 } })),
      pendingLineStart: this.pendingLineStart ? { ...this.pendingLineStart } : null,
      pendingRect: this.pendingRect ? { a: { ...this.pendingRect.a }, b: this.pendingRect.b ? { ...this.pendingRect.b } : undefined } : null,
    });
    if (this.history.length > 60) {
      this.history.shift();
    }
  }

  undo() {
    if (this.history.length === 0) return false;
    const prev = this.history.pop();
    this.roofs = prev.roofs;
    this.activeRoofIndex = prev.activeRoofIndex;
    this.auxLines = prev.auxLines;
    this.pendingLineStart = prev.pendingLineStart;
    // Um retângulo em andamento só faz sentido com a ferramenta de retângulo ativa
    this.pendingRect = this.toolMode === 'rect' ? prev.pendingRect || null : null;
    this.rectNotice = null;
    this.rectCursor = null;
    this.redrawOverlays();
    this.renderRectPreview();
    this.emitRoofMetrics();
    this.emitToolState();
    return true;
  }

  clearDrawing() {
    const hasPoints = this.roofs.some((r) => r.points.length > 0);
    if (!hasPoints && this.auxLines.length === 0 && !this.pendingLineStart && !this.pendingRect) {
      return;
    }
    this.pushHistory();
    this.roofs = [{ name: 'Telhado 1', points: [] }];
    this.activeRoofIndex = 0;
    this.auxLines = [];
    this.pendingLineStart = null;
    this.pendingRect = null;
    this.rectNotice = null;
    this.redrawOverlays();
    this.renderRectPreview();
    this.emitRoofMetrics();
    this.emitToolState();
  }

  /** Métricas de um telhado, recalculadas só quando os pontos ou o módulo mudam. */
  getRoofMetrics(roof, modArea) {
    const key = `${modArea}|${roof.points.map((p) => `${p.lat},${p.lon}`).join(';')}`;
    if (!roof._memo || roof._memo.key !== key) {
      roof._memo = { key, metrics: computeRoofMetricsFromLatLngs(roof.points, modArea) };
    }
    return roof._memo.metrics;
  }

  getTotalCableDistanceM() {
    const sum = this.auxLines.reduce((acc, seg) => acc + distanceMeters(seg.p1, seg.p2), 0);
    return Number(sum.toFixed(1));
  }

  recalculateRoofMetrics() {
    this.redrawOverlays();
    this.emitRoofMetrics();
  }

  emitRoofMetrics() {
    const modArea = this.getModuleAreaM2();
    const validRoofs = [];
    this.roofs.forEach((roof, idx) => {
      const m = this.getRoofMetrics(roof, modArea);
      if (m) {
        validRoofs.push({ ...m, name: roof.name, index: idx });
      }
    });

    const totalCableDistanceM = this.getTotalCableDistanceM();

    if (validRoofs.length === 0) {
      this.onRoofChange(null, {
        vertexCount: this.activeRoof.points.length,
        lineCount: this.auxLines.length,
        totalCableDistanceM,
      });
      return;
    }

    const totalRoofAreaM2 = Number(validRoofs.reduce((s, r) => s + r.totalRoofAreaM2, 0).toFixed(1));
    const usableAreaM2 = Number(validRoofs.reduce((s, r) => s + r.usableAreaM2, 0).toFixed(1));
    const perimeterM = Number(validRoofs.reduce((s, r) => s + r.perimeterM, 0).toFixed(1));
    const maxModulesFit = validRoofs.reduce((s, r) => s + r.maxModulesFit, 0);
    const packedModulesCount = validRoofs.reduce((s, r) => s + r.packedModulesCount, 0);
    const primary = validRoofs[0];

    this.onRoofChange(
      {
        ok: true,
        roofCount: validRoofs.length,
        roofsSummary: validRoofs.map((r) => ({
          name: r.name,
          totalRoofAreaM2: r.totalRoofAreaM2,
          usableAreaM2: r.usableAreaM2,
          maxModulesFit: r.maxModulesFit,
          orientation: r.detectedOrientationLabel,
        })),
        totalRoofAreaM2,
        usableAreaM2,
        perimeterM,
        dimensionsM: primary.dimensionsM,
        detectedAzimuthDeg: primary.detectedAzimuthDeg,
        detectedOrientationLabel:
          validRoofs.length > 1
            ? `${primary.detectedOrientationLabel} (+${validRoofs.length - 1} telhado)`
            : primary.detectedOrientationLabel,
        recommendedTiltDeg: primary.recommendedTiltDeg,
        maxModulesFit,
        packedModulesCount,
        totalCableDistanceM,
      },
      {
        vertexCount: this.activeRoof.points.length,
        lineCount: this.auxLines.length,
        totalCableDistanceM,
      }
    );
  }

  emitToolState() {
    this.onToolStateChange({
      toolMode: this.toolMode,
      canUndo: this.history.length > 0,
      vertexCount: this.activeRoof.points.length,
      lineCount: this.auxLines.length,
      hasPendingLine: Boolean(this.pendingLineStart),
      // Retângulo em andamento: 0 = nada clicado, 1 = um canto, 2 = um lado definido
      rectStage: this.pendingRect ? (this.pendingRect.b ? 2 : 1) : 0,
      rectSideM: this.pendingRect?.b ? distanceMeters(this.pendingRect.a, this.pendingRect.b) : 0,
      rectNotice: this.rectNotice,
      totalCableDistanceM: this.getTotalCableDistanceM(),
      roofs: this.roofs.map((r, idx) => ({
        index: idx,
        name: r.name,
        pointCount: r.points.length,
        isActive: idx === this.activeRoofIndex,
      })),
      activeRoofIndex: this.activeRoofIndex,
    });
  }

  redrawOverlays() {
    if (!this.drawLayer || typeof window.L === 'undefined') return;
    const L = window.L;
    this.drawLayer.clearLayers();
    const modArea = this.getModuleAreaM2();
    const editable = this.toolMode === 'roof' || this.toolMode === 'rect';

    // 1. Telhados + grade real de módulos dentro de cada um
    this.roofs.forEach((roof, rIdx) => {
      const pts = roof.points;
      const isActive = rIdx === this.activeRoofIndex;
      const strokeColor = isActive ? PALETTE.sun : PALETTE.white;
      let outline = null;
      let panelsLayer = null;
      let edgeLabels = null;

      if (pts.length >= 2) {
        const latlngs = pts.map((p) => [p.lat, p.lon]);
        if (pts.length >= 3) {
          outline = L.polygon(latlngs, {
            color: strokeColor,
            weight: isActive ? 3 : 2,
            fillColor: PALETTE.leaf,
            fillOpacity: isActive ? 0.24 : 0.14,
            interactive: false,
          }).addTo(this.drawLayer);

          // Todos os módulos em UMA camada (multipolígono): centenas de placas sem travar o mapa
          const metrics = this.getRoofMetrics(roof, modArea);
          if (metrics && metrics.packedPanelLatLngs.length > 0) {
            panelsLayer = L.polygon(
              metrics.packedPanelLatLngs.map((ring) => [ring]),
              {
                color: PALETTE.panelStroke,
                weight: 0.8,
                fillColor: PALETTE.panelFill,
                fillOpacity: 0.8,
                interactive: false,
              }
            ).addTo(this.drawLayer);
          }
        } else {
          outline = L.polyline(latlngs, {
            color: strokeColor,
            weight: 3,
            dashArray: '5, 5',
            interactive: false,
          }).addTo(this.drawLayer);
        }
      }

      // Medida de cada lado do telhado em edição (acompanha o arraste dos cantos)
      if (isActive && editable) edgeLabels = this.drawEdgeLabels(pts);

      pts.forEach((p, idx) => {
        const icon = L.divIcon({
          className: `roof-vertex-pin ${isActive ? '' : 'is-secondary'}`,
          html: `<span>${idx + 1}</span>`,
          iconSize: [22, 22],
          iconAnchor: [11, 11],
        });
        const marker = L.marker([p.lat, p.lon], {
          icon,
          interactive: editable,
          draggable: editable,
          keyboard: false,
          title: editable ? 'Arraste para ajustar • clique duplo remove' : '',
        }).addTo(this.drawLayer);

        if (!editable) return;

        marker.on('dragstart', () => {
          this.pushHistory();
          this.activeRoofIndex = rIdx;
          if (panelsLayer) this.drawLayer.removeLayer(panelsLayer);
        });
        marker.on('drag', () => {
          const pos = marker.getLatLng();
          pts[idx] = { lat: Number(pos.lat.toFixed(6)), lon: Number(pos.lng.toFixed(6)) };
          if (outline) outline.setLatLngs(pts.map((q) => [q.lat, q.lon]));
          edgeLabels?.update(pts);
        });
        marker.on('dragend', () => {
          this.redrawOverlays();
          this.emitRoofMetrics();
          this.emitToolState();
        });
        marker.on('dblclick', (ev) => {
          L.DomEvent.stop(ev);
          this.pushHistory();
          pts.splice(idx, 1);
          this.activeRoofIndex = rIdx;
          this.redrawOverlays();
          this.emitRoofMetrics();
          this.emitToolState();
        });
      });
    });

    // 2. Linhas auxiliares (distância de cabeamento)
    this.auxLines.forEach((seg) => {
      L.polyline(
        [
          [seg.p1.lat, seg.p1.lon],
          [seg.p2.lat, seg.p2.lon],
        ],
        {
          color: PALETTE.sun,
          weight: 3,
          dashArray: '8, 6',
          interactive: false,
        }
      ).addTo(this.drawLayer);

      [seg.p1, seg.p2].forEach((pt) => {
        L.circleMarker([pt.lat, pt.lon], {
          radius: 4.5,
          color: PALETTE.ink,
          weight: 1.5,
          fillColor: PALETTE.sun,
          fillOpacity: 1,
          interactive: false,
        }).addTo(this.drawLayer);
      });

      const distM = distanceMeters(seg.p1, seg.p2).toFixed(1).replace('.', ',');
      const midLat = (seg.p1.lat + seg.p2.lat) / 2;
      const midLon = (seg.p1.lon + seg.p2.lon) / 2;
      const labelIcon = L.divIcon({
        className: 'roof-line-label',
        html: `<span>${distM} m</span>`,
        iconSize: [64, 20],
        iconAnchor: [32, 10],
      });
      L.marker([midLat, midLon], { icon: labelIcon, interactive: false }).addTo(this.drawLayer);
    });

    if (this.pendingLineStart) {
      L.circleMarker([this.pendingLineStart.lat, this.pendingLineStart.lon], {
        radius: 6,
        color: PALETTE.white,
        weight: 2,
        fillColor: PALETTE.sun,
        fillOpacity: 1,
        interactive: false,
      }).addTo(this.drawLayer);
    }
  }

  /**
   * Rótulos com o comprimento de cada lado. Lados curtos demais na tela ficam sem rótulo,
   * para não cobrir os cantos. Devolve `update(pts)` para acompanhar o arraste.
   */
  drawEdgeLabels(pts) {
    const MAX_LABELED_EDGES = 8;
    const MIN_EDGE_PX = 58;
    if (!this.map || pts.length < 2 || pts.length > MAX_LABELED_EDGES) return null;

    const markers = [];
    const place = (points) => {
      const edges = polygonEdges(points);
      edges.forEach((edge, i) => {
        const p1 = points[i];
        const p2 = points[(i + 1) % points.length];
        const px = this.map.latLngToContainerPoint([p1.lat, p1.lon]).distanceTo(this.map.latLngToContainerPoint([p2.lat, p2.lon]));
        const visible = px >= MIN_EDGE_PX;
        const latlng = [edge.mid.lat, edge.mid.lon];
        if (!markers[i]) {
          markers[i] = this.measureLabel(latlng, fmtMeters(edge.lengthM)).addTo(this.drawLayer);
        } else {
          markers[i].setLatLng(latlng);
          const span = markers[i].getElement()?.querySelector('span');
          if (span) span.textContent = fmtMeters(edge.lengthM);
        }
        markers[i].setOpacity(visible ? 1 : 0);
      });
    };
    place(pts);
    return { update: place };
  }

  exportState() {
    return {
      roofs: this.roofs.map((r) => ({
        name: r.name,
        points: r.points.map((p) => ({ ...p })),
      })),
      activeRoofIndex: this.activeRoofIndex,
      auxLines: this.auxLines.map((l) => ({ p1: { ...l.p1 }, p2: { ...l.p2 } })),
    };
  }

  importState(saved) {
    if (!saved || !Array.isArray(saved.roofs) || saved.roofs.length === 0) return;
    // O desenho pode vir de um link compartilhado: só entram coordenadas numéricas válidas
    const cleanPoint = (p) => {
      const lat = Number(p?.lat);
      const lon = Number(p?.lon);
      return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
        ? { lat, lon }
        : null;
    };
    this.roofs = saved.roofs.slice(0, 30).map((r, idx) => ({
      name: `Telhado ${idx + 1}`,
      points: Array.isArray(r?.points) ? r.points.slice(0, 200).map(cleanPoint).filter(Boolean) : [],
    }));
    this.activeRoofIndex = Math.max(0, Math.min(Number(saved.activeRoofIndex) || 0, this.roofs.length - 1));
    this.auxLines = Array.isArray(saved.auxLines)
      ? saved.auxLines
          .slice(0, 100)
          .map((l) => ({ p1: cleanPoint(l?.p1), p2: cleanPoint(l?.p2) }))
          .filter((l) => l.p1 && l.p2)
      : [];
    this.pendingLineStart = null;
    this.pendingRect = null;
    this.redrawOverlays();
    this.renderRectPreview();
    this.emitRoofMetrics();
    this.emitToolState();
  }

  setLayer(type) {
    if (!this.map || typeof window.L === 'undefined') return;
    const L = window.L;
    this.currentLayerType = type;

    if (this.tileLayer) {
      this.tileLayer.off();
      this.map.removeLayer(this.tileLayer);
    }

    if (type === 'hybrid') {
      this.tileLayer = L.tileLayer('https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', {
        subdomains: ['0', '1', '2', '3'],
        maxZoom: 21,
        attribution: 'Imagens © Google',
      });
      // Se o satélite principal falhar repetidamente, troca sozinho para a camada reserva
      this.tileErrorCount = 0;
      this.tileLayer.on('tileerror', () => {
        this.tileErrorCount += 1;
        if (this.tileErrorCount === 6 && this.currentLayerType === 'hybrid') {
          this.setLayer('esri');
          this.onLayerChange('esri', { automatic: true });
        }
      });
    } else if (type === 'esri') {
      this.tileLayer = L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        {
          maxZoom: 21,
          maxNativeZoom: 19,
          attribution: 'Imagens © Esri, Maxar, Earthstar Geographics',
        }
      );
    } else {
      this.tileLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 21,
        maxNativeZoom: 19,
        attribution: '© OpenStreetMap',
      });
    }

    this.tileLayer.addTo(this.map);
  }

  /** Centraliza o mapa na posição atual do dispositivo (pede permissão ao navegador). */
  locate() {
    return new Promise((resolve) => {
      if (!navigator.geolocation) {
        resolve({ ok: false, message: 'Este navegador não informa a localização. Busque pelo endereço.' });
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const lat = Number(pos.coords.latitude.toFixed(6));
          const lon = Number(pos.coords.longitude.toFixed(6));
          this.moveTo(lat, lon, true, 18);
          this.onSelectCoords(lat, lon, 'Minha localização');
          resolve({ ok: true, lat, lon });
        },
        () => {
          resolve({ ok: false, message: 'Não foi possível obter a localização. Verifique a permissão do navegador ou busque pelo endereço.' });
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
      );
    });
  }

  invalidateSize() {
    if (!this.map) return;
    setTimeout(() => {
      this.map.invalidateSize();
      this.map.panTo([this.lat, this.lon], { animate: false });
    }, 60);
  }

  moveTo(lat, lon, pan = true, zoom = null) {
    this.lat = Number(lat);
    this.lon = Number(lon);
    if (!this.map || !this.marker) return;
    this.marker.setLatLng([this.lat, this.lon]);
    if (pan) {
      if (zoom !== null) {
        this.map.setView([this.lat, this.lon], zoom, { animate: true });
      } else {
        this.map.panTo([this.lat, this.lon], { animate: true });
      }
    }
  }

  /** Item da lista para coordenadas ou link do Google Maps digitados no campo de endereço. */
  coordsItem(query) {
    const parsed = parseGoogleMapsInput(query);
    if (!parsed) return null;
    return {
      lat: parsed.lat,
      lon: parsed.lon,
      title: `Coordenadas (${parsed.lat.toFixed(5)}, ${parsed.lon.toFixed(5)})`,
      subtitle: 'Centralizar o satélite neste ponto',
      isCoords: true,
    };
  }

  /**
   * Endereços para o texto informado.
   * `explicit: false` → sugestões enquanto a pessoa digita (Photon).
   * `explicit: true`  → busca pedida com Enter ou pelo botão (Nominatim, 1 requisição por segundo).
   * Devolve `{ items }`, `{ stale: true }` (já existe uma busca mais nova) ou `{ error: true }`.
   */
  async findAddresses(query, { explicit = false } = {}) {
    const cleaned = (query || '').trim();
    if (cleaned.length < 3) return { items: [] };

    const coords = this.coordsItem(cleaned);
    if (coords) return { items: [coords] };

    const seq = ++this.searchSeq;
    const res = explicit ? await searchAddress(cleaned) : await suggestAddresses(cleaned, { lat: this.lat, lon: this.lon });
    if (seq !== this.searchSeq || res.aborted) return { stale: true };
    if (res.error) return { error: true };
    return { items: res.items };
  }

  async searchOrParse(query) {
    const cleaned = (query || '').trim();
    if (!cleaned) return { ok: false, message: 'Digite um endereço ou cole um link do Google Maps.' };

    const parsed = parseGoogleMapsInput(cleaned);
    if (parsed) {
      this.moveTo(parsed.lat, parsed.lon, true, 19);
      this.onSelectCoords(parsed.lat, parsed.lon, 'Coordenadas / Link Google Maps');
      return { ok: true, lat: parsed.lat, lon: parsed.lon, label: 'Coordenadas Google Maps' };
    }

    // Texto livre no campo de link: busca explícita (envio do formulário)
    ++this.searchSeq;
    const res = await searchAddress(cleaned, { limit: 1 });
    if (res.aborted) return { ok: false, message: '' };
    if (res.error) {
      return { ok: false, message: 'Erro ao buscar endereço. Cole as coordenadas (lat, lon) ou clique no mapa.' };
    }
    if (res.items.length === 0) {
      return { ok: false, message: 'Local não encontrado. Tente incluir a cidade/estado ou cole o link do Google Maps.' };
    }

    const { lat, lon, fullLabel } = res.items[0];
    this.moveTo(lat, lon, true, 19);
    this.onSelectCoords(lat, lon, fullLabel);
    return { ok: true, lat, lon, label: fullLabel };
  }
}
