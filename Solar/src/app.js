import { LOCATIONS } from './data/hspData.js';
import { calculateSolarSystem } from './engine/solarEngine.js';
import { fetchNasaPowerClimatology, getOptimalTilt, getAzimuthLabel } from './engine/solarGeometry.js';
import { MapPicker } from './components/MapPicker.js';
import { RoofImageAnalyzer } from './components/RoofImageAnalyzer.js';
import { CadRoofReader } from './components/CadRoofReader.js';
import { renderHouseSimulator } from './components/HouseSimulator.js';
import { renderGenerationChart, renderPaybackChart, renderFinanceChart } from './components/Charts.js';
import { createUsageHours } from './components/UsageHours.js';
import { lookupStateCode } from './utils/geocode.js';
import {
  DEFAULT_USAGE_SHARE,
  hourlyGenerationShape,
  loadShape,
  simultaneityFromShapes,
  clampSimultaneity,
  sanitizeUsageMask,
  sanitizeUsageShare,
  describeMask,
} from './utils/usageProfile.js';
import { downloadSimulationPdf } from './utils/pdfGenerator.js';
import { $, escapeHtml, fmtInt, fmtNum, fmtMoney, fmtMoneyShort, animateNumber } from './utils/dom.js';
import { IS_OFFICIAL_HOST, LEADS_WEBHOOK_URL, STORAGE_KEYS } from './config.js';
import { initRouter } from './ui/router.js';
import { initLanding, setRangeFill, updateLandingCalc } from './ui/landing.js';

document.documentElement.classList.add('js');

/* ========================================================================== */
/* Cache das consultas NASA POWER (memória + localStorage)                    */
/* ========================================================================== */
const nasaCache = new Map();

try {
  const rawCache = localStorage.getItem(STORAGE_KEYS.nasaCache);
  if (rawCache) {
    Object.entries(JSON.parse(rawCache)).forEach(([k, v]) => nasaCache.set(k, v));
  }
} catch {
  // Sem acesso ao localStorage (modo privado): segue só com o cache em memória
}

function persistNasaCache() {
  try {
    const entries = Array.from(nasaCache.entries()).slice(-25);
    localStorage.setItem(STORAGE_KEYS.nasaCache, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Cota cheia: ignora
  }
}

/* ========================================================================== */
/* Estado central                                                             */
/* ========================================================================== */
const DEFAULT_SURFACE = { name: 'Superfície 1', length: 24, width: 8, azimuthDeg: 0, tiltDeg: 20 };

const state = {
  inputMode: 'bill',
  monthlyKwh: 2500,
  monthlyBill: 2455,
  tariff: 0.982,
  tariffManual: false,
  detectedUf: 'SP',
  tariffAutoLabel: 'Automática — SP',
  locationId: 'sp-campinas',
  lat: -22.9056,
  lon: -47.0608,
  locationLabel: 'Campinas / Região (SP)',
  // Orientação: calculada pela latitude ou pelo telhado medido; pode ser sobrescrita manualmente
  tiltDeg: 23,
  azimuthDeg: 0,
  azimuthOverride: null,
  tiltOverride: null,
  orientationSource: 'Automática pela latitude (Hemisfério Sul → Norte 0°)',
  roofImageResult: null,
  nasaData: null,
  nasaStatus: 'loading', // 'loading' | 'live' | 'fallback'
  hspOverride: 5.18,
  phase: 'trifasico',
  modulePowerW: 585,
  performanceRatio: 0.8,
  includeSelfCleaning: true,
  simultaneousRatio: 0.55,
  // "O que liga e quando": horários marcados (24 bits) e parcela do consumo neles.
  // Com horários marcados, o fator acima passa a ser calculado; o campo manual sobrepõe.
  usageHours: null,
  usageSharePct: DEFAULT_USAGE_SHARE,
  simultManual: false,
  // Precisão da estimativa: o que a pessoa já informou de fato
  billTouched: false,
  paramsReviewed: false,
  tariffGroup: 'B',
  peakTariff: 1.65,
  offPeakTariff: 0.62,
  peakSharePct: 20,
  contractedDemandKw: 45,
  demandTariffKw: 32,
  customCostPerWp: null,
  shadingEnabled: false,
  shadingLossPct: 7,
  cableDistanceM: 0,
  roofType: 'metalico',
  // Quando o telhado medido não comporta o sistema ideal, o usuário pode limitar o projeto a ele
  limitToRoof: false,
  // Financiamento e projeção
  financeAnnualRatePct: 8,
  financeYears: 8,
  financedSharePct: 100,
  tariffInflationPct: 6.5,
  // Interface
  activeView: 'home', // 'home' | 'simulator' | 'reports'
  wizardStep: 1, // 1: Local | 2: Fonte | 3: Modelar | 4: Parâmetros | 5: Resultados
  roofSource: 'satellite', // 'satellite' | 'drone' | 'cad' | 'manual'
  satRoofMetrics: null,
  droneRoofMetrics: null,
  cadRoofMetrics: null,
  manualRoofMetrics: null,
  manualApplied: false,
  manualSurfaces: [{ ...DEFAULT_SURFACE }],
  locInputMode: 'address', // 'address' | 'gmaps'
  activePreset: 'medium',
  // Ilustração da casa: uma instância na página inicial e outra nos resultados
  house: {
    landing: { mode: 'day', activeTooltip: null },
    results: { mode: 'day', activeTooltip: null },
  },
};

let latestCalc = null;
let latestUsage = null;
let mapPicker = null;
let roofAnalyzer = null;
let cadReader = null;
let usageHoursView = null;
let router = null;
let nasaFetchSeq = 0;
let reverseGeoSeq = 0;
let acTimer = null;

// Cenários de referência (baixo / médio / alto)
const PRESETS = {
  low: { inputMode: 'bill', monthlyKwh: 400, monthlyBill: 393, phase: 'bifasico', simultaneousRatio: 0.4 },
  medium: { inputMode: 'bill', monthlyKwh: 2500, monthlyBill: 2455, phase: 'trifasico', simultaneousRatio: 0.55 },
  high: { inputMode: 'bill', monthlyKwh: 6800, monthlyBill: 6678, phase: 'trifasico', simultaneousRatio: 0.65 },
};

const SOURCE_LABELS = {
  satellite: 'Satélite',
  drone: 'Foto de drone / ortofoto',
  cad: 'Arquivo CAD (DXF)',
  manual: 'Dimensionais',
};

const pct = (v, digits = 0) => `${fmtNum(v, digits)}%`;

/* ========================================================================== */
/* Localização, tarifa e clima                                                */
/* ========================================================================== */
function findNearestLocation(lat, lon) {
  let best = LOCATIONS[0];
  let bestDist = Infinity;
  for (const loc of LOCATIONS) {
    const d2 = (loc.lat - lat) ** 2 + (loc.lon - lon) ** 2;
    if (d2 < bestDist) {
      bestDist = d2;
      best = loc;
    }
  }
  return best;
}

function applyLocationTariff(loc) {
  state.locationId = loc.id;
  state.detectedUf = loc.uf;
  state.tariff = loc.defaultTariff;
  state.tariffManual = false;
  state.tariffAutoLabel = `Automática — ${loc.uf}`;
  const sel = $('select-location');
  if (sel) sel.value = loc.id;
}

/** Detecta o estado (UF) pela coordenada e aplica a tarifa média estadual. */
function syncTariffFromCoords(lat, lon) {
  applyLocationTariff(findNearestLocation(lat, lon));

  // A consulta passa pela fila do Nominatim (1 por segundo) e só a mais recente é enviada
  const reqId = ++reverseGeoSeq;
  lookupStateCode(lat, lon).then((uf) => {
    // Ignora respostas antigas e não sobrescreve uma tarifa que o usuário já digitou.
    // Sem resposta, fica a tarifa do polo mais próximo já aplicada acima.
    if (reqId !== reverseGeoSeq || state.tariffManual || !uf) return;
    const stateLoc = LOCATIONS.find((l) => l.uf === uf && !l.priority) || LOCATIONS.find((l) => l.uf === uf);
    if (!stateLoc || (state.detectedUf === uf && state.tariff === stateLoc.defaultTariff)) return;
    applyLocationTariff(stateLoc);
    updateApp();
  });
}

function populateLocations() {
  const sel = $('select-location');
  if (!sel) return;
  const priorityGroup = document.createElement('optgroup');
  priorityGroup.label = 'Polos prioritários AgroSol (SP e Sul de Minas)';
  const statesGroup = document.createElement('optgroup');
  statesGroup.label = 'Demais estados do Brasil (média estadual)';

  LOCATIONS.forEach((loc) => {
    const opt = document.createElement('option');
    opt.value = loc.id;
    opt.textContent = `${loc.label} — HSP ${fmtNum(loc.hsp, 2)}`;
    (loc.priority ? priorityGroup : statesGroup).appendChild(opt);
  });

  sel.append(priorityGroup, statesGroup);
  sel.value = state.locationId;
}

function applyAutoOrientationFromLocation(lat) {
  state.tiltDeg = getOptimalTilt(lat);
  state.azimuthDeg = lat < 0 ? 0 : 180;
  state.orientationSource = `Automática pela latitude (${fmtNum(lat, 2)}°): face ${lat < 0 ? 'Norte (0°)' : 'Sul (180°)'}, inclinação ${state.tiltDeg}°`;
}

function setLocation(lat, lon, label) {
  state.lat = lat;
  state.lon = lon;
  state.locationLabel = label;
  syncActiveRoofFromSource();
  syncTariffFromCoords(lat, lon);
  loadNasaClimatologyForCoords(lat, lon);
  updateApp();
}

async function loadNasaClimatologyForCoords(lat, lon) {
  const reqId = ++nasaFetchSeq;
  const cacheKey = `${lat.toFixed(2)},${lon.toFixed(2)}`;

  if (nasaCache.has(cacheKey)) {
    const cached = nasaCache.get(cacheKey);
    state.nasaData = cached;
    state.hspOverride = cached.annualGhi;
    state.nasaStatus = 'live';
    updateApp();
    return;
  }

  state.nasaStatus = 'loading';
  renderNasaStatus();

  try {
    const data = await fetchNasaPowerClimatology(lat, lon);
    if (reqId !== nasaFetchSeq) return;
    nasaCache.set(cacheKey, data);
    persistNasaCache();
    state.nasaData = data;
    state.hspOverride = data.annualGhi;
    state.nasaStatus = 'live';
  } catch {
    if (reqId !== nasaFetchSeq) return;
    state.nasaData = null;
    state.nasaStatus = 'fallback';
  }
  updateApp();
}

function renderNasaStatus() {
  const bar = $('nasa-status-bar');
  const txt = $('nasa-status-text');
  if (!bar || !txt) return;
  const coords = `${state.lat.toFixed(4)}, ${state.lon.toFixed(4)}`;

  bar.classList.remove('loading', 'fallback');
  if (state.nasaStatus === 'loading') {
    bar.classList.add('loading');
    txt.textContent = `Consultando climatologia NASA POWER (${coords})…`;
  } else if (state.nasaStatus === 'live' && state.nasaData) {
    txt.textContent = `NASA POWER — climatologia real de 20 anos • ${coords}`;
  } else {
    bar.classList.add('fallback');
    txt.textContent = `Base regional (Atlas Solar) • ${coords}`;
  }
}

/* ========================================================================== */
/* Telhado medido                                                             */
/* ========================================================================== */
function getActiveRoofMetrics() {
  if (state.roofSource === 'satellite') return state.satRoofMetrics;
  if (state.roofSource === 'drone') return state.droneRoofMetrics;
  if (state.roofSource === 'cad') return state.cadRoofMetrics;
  if (state.roofSource === 'manual') return state.manualRoofMetrics;
  return null;
}

function syncActiveRoofFromSource() {
  const active = getActiveRoofMetrics();
  state.roofImageResult = active;
  if (active) {
    state.azimuthDeg = active.detectedAzimuthDeg;
    state.tiltDeg = active.recommendedTiltDeg;
    state.orientationSource = `${SOURCE_LABELS[state.roofSource]} (${fmtNum(active.totalRoofAreaM2)} m² totais / ${fmtNum(active.usableAreaM2)} m² úteis)`;
  } else {
    applyAutoOrientationFromLocation(state.lat);
  }
}

/** Quantos módulos cabem no telhado medido (menor valor entre área útil e encaixe geométrico). */
function roofCapacity(roof, moduleAreaM2) {
  if (!roof) return null;
  const areaFit = Math.max(0, Math.floor(roof.usableAreaM2 / Math.max(1, moduleAreaM2)));
  return roof.packedModulesCount > 0 ? Math.min(areaFit, roof.packedModulesCount) : areaFit;
}

/* ========================================================================== */
/* Cálculo                                                                    */
/* ========================================================================== */
function computeCalc() {
  const params = {
    ...state,
    azimuthDeg: state.azimuthOverride ?? state.azimuthDeg,
    tiltDeg: state.tiltOverride ?? state.tiltDeg,
    maxModules: null,
  };
  let calc = calculateSolarSystem(params);

  const roof = getActiveRoofMetrics();
  if (state.limitToRoof && roof) {
    const cap = roofCapacity(roof, calc.inputs.moduleSpec.areaM2);
    if (cap > 0 && cap < calc.sizing.moduleCount) {
      calc = calculateSolarSystem({ ...params, maxModules: cap });
    }
  }
  return calc;
}

let updateDebounceTimer = null;
function scheduleUpdateApp(delayMs = 150) {
  clearTimeout(updateDebounceTimer);
  updateDebounceTimer = setTimeout(updateApp, delayMs);
}

let rafUpdate = 0;
function updateAppNextFrame() {
  if (rafUpdate) return;
  rafUpdate = requestAnimationFrame(() => {
    rafUpdate = 0;
    updateApp();
  });
}

/* ---------- "O que liga e quando": horários de uso → fator de simultaneidade ---------- */
let genShapeMemo = { key: '', shape: null };

/** Curva horária de geração de um dia médio; refeita só quando local, plano do telhado ou clima mudam. */
function generationShapeFor(calc) {
  const { inputs, generation } = calc;
  const monthlyGhi = generation.monthlyData.map((d) => d.ghi);
  const key = [inputs.lat.toFixed(3), inputs.lon.toFixed(2), inputs.tiltDeg, inputs.azimuthDeg, monthlyGhi.join(',')].join('|');
  if (genShapeMemo.key !== key) {
    genShapeMemo = {
      key,
      shape: hourlyGenerationShape({
        lat: inputs.lat,
        lon: inputs.lon,
        tiltDeg: inputs.tiltDeg,
        azimuthDeg: inputs.azimuthDeg,
        monthlyGhi,
        monthlyWeights: generation.monthlyData.map((d) => d.generation),
      }),
    };
  }
  return genShapeMemo.shape;
}

/** Cruza, hora a hora, a geração do dia médio com o consumo nos horários marcados. Não altera o estado. */
function computeUsage(calc) {
  const genShape = generationShapeFor(calc);
  if (!genShape) return null;
  const cross = simultaneityFromShapes({
    genShape,
    loadShape: loadShape(state.usageHours || 0, state.usageSharePct),
    dailyGenKwh: (calc.generation.monthlyGenerationAvg * 12) / 365,
    dailyLoadKwh: (calc.inputs.effectiveMonthlyKwh * 12) / 365,
  });
  return { ...cross, hasHours: state.usageHours !== null, fromHours: clampSimultaneity(cross.ratio) };
}

/** Valor de referência da simultaneidade quando não há horários marcados nem ajuste manual. */
const referenceSimultaneity = () => PRESETS[state.activePreset]?.simultaneousRatio ?? 0.55;

function updateApp() {
  let calc = computeCalc();
  const usage = computeUsage(calc);
  // Com horários marcados (e sem valor manual), o fator sai do cruzamento hora a hora.
  // Ele não muda o dimensionamento nem a geração: só a divisão entre uso na hora e injeção.
  if (usage?.hasHours && !state.simultManual && Math.abs(usage.fromHours - state.simultaneousRatio) > 1e-6) {
    state.simultaneousRatio = usage.fromHours;
    calc = computeCalc();
  }
  latestCalc = calc;
  latestUsage = usage;

  if (state.inputMode === 'kwh') {
    state.monthlyBill = Math.round(state.monthlyKwh * latestCalc.inputs.tariff);
  } else {
    state.monthlyKwh = latestCalc.inputs.effectiveMonthlyKwh;
  }

  syncFormLabels();
  renderNasaStatus();
  renderActiveView();
  saveSimulationDraft();
}

/** Desenha só o que está na tela; as outras telas são desenhadas quando forem abertas. */
function renderActiveView() {
  const calc = latestCalc;
  if (!calc) return;

  if (state.activeView === 'home') {
    renderHero(calc);
    renderHouse('landing', calc);
    updateLandingCalc(calc, { monthlyBill: state.monthlyBill, locationLabel: state.locationLabel });
  } else if (state.activeView === 'simulator') {
    renderGeoTelemetry(calc);
    renderWizardPanels(calc);
    renderLiveStrip(calc);
    if (state.wizardStep === 4) renderParamsStep(calc);
    if (state.wizardStep === 5) renderResults(calc);
  } else if (state.activeView === 'reports') {
    renderReports(calc);
  }
}

/* ========================================================================== */
/* Página inicial                                                             */
/* ========================================================================== */
function paybackShort(financial) {
  if (!financial.paybackReached) return '> 25 anos';
  const months = financial.paybackTotalMonths;
  if (months < 12) return `${months} ${months === 1 ? 'mês' : 'meses'}`;
  if (months % 12 === 0) return `${months / 12} ${months === 12 ? 'ano' : 'anos'}`;
  return `${fmtNum(months / 12, 1)} anos`;
}

function renderHero(calc) {
  const { financial, sizing, inputs, solarGeo } = calc;
  animateNumber($('hero-savings'), financial.monthlySavings, (v) => fmtMoney(v));
  $('hero-savings-sub').textContent = `−${financial.savingsPercent}% na fatura • ${fmtMoney(financial.annualSavings)}/ano`;
  $('hero-kwp').textContent = `${fmtNum(sizing.installedKwp, 2)} kWp`;
  $('hero-modules').textContent = `${sizing.moduleCount} módulos · ${inputs.moduleSpec.powerW} Wp`;
  $('hero-payback').textContent = paybackShort(financial);
  $('hero-profit').textContent = fmtMoneyShort(financial.netProfit25y);
  $('hero-bill-value').textContent = `${fmtMoney(state.monthlyBill)}/mês`;
  $('hero-loc').textContent = state.locationLabel;
  $('hero-source').textContent = solarGeo.isLiveNasa ? 'Dados NASA POWER' : 'Base regional';

  const range = $('hero-bill-range');
  if (range && document.activeElement !== range) {
    range.value = Math.min(Number(range.max), Math.max(Number(range.min), state.monthlyBill));
    setRangeFill(range);
  }
}

/* ========================================================================== */
/* Ilustração interativa (casa)                                               */
/* ========================================================================== */
const houseKeys = {};

function renderHouse(slot, calc) {
  const container = $(slot === 'landing' ? 'landing-house-root' : 'house-simulator-root');
  if (!container) return;
  const ui = state.house[slot];
  const { sizing, inputs, generation, financial } = calc;

  // Só redesenha quando algo visível mudou: assim as animações não reiniciam a cada tecla
  const key = JSON.stringify([
    ui.mode, ui.activeTooltip, sizing.moduleCount, sizing.installedKwp, sizing.inverter.nominalKw,
    sizing.inverter.fdiPercent, sizing.roofAreaM2, sizing.totalWeightKg, inputs.includeSelfCleaning,
    inputs.phaseSpec.id, inputs.simultaneousRatio, generation.monthlyGenerationAvg,
    financial.savingsPercent, financial.dustLossAvoidedAnnualR,
  ]);
  if (houseKeys[slot] === key && container.childElementCount > 0) return;
  houseKeys[slot] = key;

  renderHouseSimulator(
    container,
    calc,
    { mode: ui.mode, activeTooltip: ui.activeTooltip, uid: `house-${slot}` },
    {
      onModeChange: (mode) => {
        ui.mode = mode;
        renderHouse(slot, latestCalc);
      },
      onSelectTooltip: (compKey) => {
        ui.activeTooltip = compKey && ui.activeTooltip !== compKey ? compKey : null;
        houseKeys[slot] = null;
        renderHouse(slot, latestCalc);
      },
      onHoverTooltip: (compKey) => {
        // Memoriza a dica exibida sem redesenhar a cena
        ui.activeTooltip = compKey;
        houseKeys[slot] = null;
      },
    }
  );
}

/* ========================================================================== */
/* Simulador — telemetria do local                                            */
/* ========================================================================== */
function renderGeoTelemetry(calc) {
  const { solarGeo, inputs } = calc;
  const gain = solarGeo.transpositionGainPct;

  const desc = $('auto-orient-desc');
  if (desc) {
    const manual = state.azimuthOverride !== null || state.tiltOverride !== null;
    desc.innerHTML = `
      <strong>${escapeHtml(getAzimuthLabel(inputs.azimuthDeg))}</strong> • inclinação <strong>${inputs.tiltDeg}°</strong>.<br/>
      ${manual ? 'Ajustada manualmente nas configurações avançadas (Etapa 4).' : escapeHtml(state.orientationSource)}
    `;
  }

  $('geo-telemetry-grid').innerHTML = `
    <div class="geo-metric">
      <span>Irradiação horizontal</span>
      <strong>${fmtNum(solarGeo.annualGhi, 2)} kWh/m²·d</strong>
      <small>${solarGeo.isLiveNasa ? 'Satélite NASA POWER' : 'Base regional'}</small>
    </div>
    <div class="geo-metric">
      <span>No plano do telhado</span>
      <strong>${fmtNum(solarGeo.annualPoa, 2)} kWh/m²·d</strong>
      <small class="${gain < -5 ? 'warn' : ''}">${gain >= 0 ? '+' : ''}${fmtNum(gain)}% pela orientação</small>
    </div>
    <div class="geo-metric">
      <span>Temperatura média</span>
      <strong>${fmtNum(solarGeo.avgTempC)} °C</strong>
      <small>Perda térmica: −${fmtNum(solarGeo.avgThermalLossPct)}%</small>
    </div>
    <div class="geo-metric">
      <span>Produtividade</span>
      <strong>${fmtInt(solarGeo.annualSpecificYield)} kWh/kWp·a</strong>
      <small>PR efetivo: ${fmtNum(solarGeo.avgEffectivePrPct)}%</small>
    </div>
  `;

  const badge = $('map-coords-badge');
  if (badge) badge.textContent = `${state.locationLabel} • ${state.lat.toFixed(5)}, ${state.lon.toFixed(5)}`;
  const gmapsLink = $('open-gmaps-link');
  if (gmapsLink) gmapsLink.href = `https://www.google.com/maps/@${state.lat.toFixed(6)},${state.lon.toFixed(6)},18z`;
}

/* ========================================================================== */
/* Simulador — estimativa ao vivo e precisão                                  */
/* ========================================================================== */
const DEFAULT_COORDS = { lat: state.lat, lon: state.lon };
const PRECISION_CHECKS = [
  ['bill', 'Sua conta'],
  ['roof', 'Telhado medido'],
  ['params', 'Parâmetros conferidos'],
];

/** O que a pessoa já informou de fato: é isso que define a precisão mostrada. */
function precisionState() {
  const checks = {
    bill: state.billTouched,
    roof: Boolean(getActiveRoofMetrics()),
    params: state.paramsReviewed,
  };
  return { checks, level: Object.values(checks).filter(Boolean).length };
}

/** Próximo passo para a estimativa ficar mais precisa (ou um aviso que muda o resultado). */
function nextPrecisionStep(calc, { forResults = false } = {}) {
  const { checks } = precisionState();
  if (!checks.bill) return { text: 'Informe o valor da sua conta de luz', action: 'bill' };
  if (!checks.roof) {
    const locationChosen = state.lat !== DEFAULT_COORDS.lat || state.lon !== DEFAULT_COORDS.lon;
    return locationChosen ? { text: 'Falta medir o telhado', step: 3 } : { text: 'Falta marcar o local e medir o telhado', step: 1 };
  }
  const roof = getActiveRoofMetrics();
  const capacity = roofCapacity(roof, calc.inputs.moduleSpec.areaM2);
  if (!forResults && !calc.sizing.limitedByRoof && capacity < calc.sizing.requiredModuleCount) {
    return { text: `O telhado medido comporta ${capacity} dos ${calc.sizing.requiredModuleCount} módulos: veja as opções`, step: 5, warn: true };
  }
  if (!checks.params) return { text: 'Falta conferir o consumo e os ajustes', step: 4 };
  return forResults ? null : { text: 'Ver o resultado completo', step: 5 };
}

const precisionChecksHtml = (checks) =>
  PRECISION_CHECKS.map(
    ([key, label]) => `<li class="${checks[key] ? 'is-done' : ''}"><i aria-hidden="true"></i>${label}<span class="sr-only">: ${checks[key] ? 'feito' : 'pendente'}</span></li>`
  ).join('');

let liveAnnounceTimer = null;

function renderLiveStrip(calc) {
  const strip = $('live-strip');
  if (!strip) return;
  const { financial, sizing, inputs } = calc;
  const onResults = state.wizardStep === 5;
  strip.hidden = onResults;

  const navLive = $('wizard-nav-live');
  const { checks, level } = precisionState();
  if (navLive) {
    navLive.hidden = onResults;
    navLive.innerHTML = `<span>Economia estimada <strong>${fmtMoney(financial.monthlySavings)}/mês</strong></span><span>precisão ${level} de 3</span>`;
  }
  if (onResults) return;

  const setText = (id, text) => {
    const el = $(id);
    if (el) el.textContent = text;
  };

  // Campo da conta: o mesmo dado da Etapa 4, à mão desde a primeira tela
  const kwhMode = state.inputMode === 'kwh';
  setText('live-bill-label', kwhMode ? 'Seu consumo' : 'Sua conta de luz');
  setText('live-bill-suffix', kwhMode ? 'kWh/mês' : '/mês');
  const prefix = $('live-bill-prefix');
  if (prefix) prefix.hidden = kwhMode;
  const billInput = $('live-bill-input');
  if (billInput && document.activeElement !== billInput) billInput.value = kwhMode ? state.monthlyKwh : state.monthlyBill;
  setText(
    'live-bill-note',
    !state.billTouched
      ? 'Valor de exemplo: digite o seu'
      : kwhMode
        ? `cerca de ${fmtMoney(state.monthlyBill)}/mês`
        : `cerca de ${fmtInt(inputs.effectiveMonthlyKwh)} kWh/mês`
  );

  animateNumber($('live-savings'), financial.monthlySavings, (v) => fmtMoney(v));
  setText('live-savings-note', `−${financial.savingsPercent}% na fatura`);
  setText('live-system', `${fmtNum(sizing.installedKwp, 2)} kWp`);
  setText('live-modules', `${sizing.moduleCount} módulos${sizing.limitedByRoof ? ' (limite do telhado)' : ''}`);
  setText('live-payback', financial.paybackFormatted);
  setText('live-invest', `investimento de ${fmtMoney(financial.investment.mid)}`);

  setText('live-precision-level', `${level} de 3`);
  const checksEl = $('live-checks');
  if (checksEl) checksEl.innerHTML = precisionChecksHtml(checks);

  const next = nextPrecisionStep(calc);
  const nextBtn = $('live-next');
  if (nextBtn) {
    // Já na etapa indicada, o texto vira só um lembrete (não há para onde ir)
    const isHere = next.step === state.wizardStep;
    nextBtn.textContent = next.text;
    nextBtn.dataset.step = next.step ? String(next.step) : '';
    nextBtn.dataset.action = next.action || '';
    nextBtn.disabled = isHere;
    nextBtn.classList.toggle('is-warn', Boolean(next.warn));
    nextBtn.classList.toggle('is-here', isHere);
  }

  // Leitores de tela: anuncia o resultado depois que a pessoa para de mexer
  clearTimeout(liveAnnounceTimer);
  liveAnnounceTimer = setTimeout(() => {
    const text = `Estimativa atual: economia de ${fmtMoney(financial.monthlySavings)} por mês, sistema de ${fmtNum(sizing.installedKwp, 2)} kWp, retorno em ${financial.paybackFormatted}. Precisão ${level} de 3.`;
    const el = $('live-announce');
    if (el && el.textContent !== text) el.textContent = text;
  }, 900);
}

/* ========================================================================== */
/* Simulador — Etapa 4: horários de uso e valores automáticos                 */
/* ========================================================================== */
function renderParamsStep(calc) {
  const { inputs, solarGeo, sizing, financial } = calc;
  const usage = latestUsage;
  const setText = (id, text) => {
    const el = $(id);
    if (el) el.textContent = text;
  };

  if (usage && usageHoursView) {
    usageHoursView.update({
      mask: state.usageHours,
      sharePct: state.usageSharePct,
      genKwh: usage.genKwh,
      loadKwh: usage.loadKwh,
      selfKwh: usage.selfKwh,
      rawRatio: usage.ratio,
      appliedRatio: state.simultaneousRatio,
      source: state.simultManual ? 'manual' : usage.hasHours ? 'hours' : 'default',
    });
  }

  // Cada ajuste técnico mostra o valor em uso e de onde ele veio
  const stateTariff = LOCATIONS.find((l) => l.id === state.locationId)?.defaultTariff;
  setText(
    'auto-tariff',
    state.tariffManual
      ? `Editada manualmente.${stateTariff ? ` Média de ${state.detectedUf}: R$ ${fmtNum(stateTariff, 3)}/kWh.` : ''}`
      : `Automática: média de ${state.detectedUf}, definida pelo local escolhido.`
  );
  setText('auto-module', state.modulePowerW === 585 ? 'Padrão do simulador: 585 Wp.' : 'Alterada por você. Padrão do simulador: 585 Wp.');

  const manualOrientation = state.azimuthOverride !== null || state.tiltOverride !== null;
  setText(
    'auto-orientation',
    `Em uso: ${inputs.azimuthLabel}, inclinação de ${inputs.tiltDeg}°. ${manualOrientation ? 'Ajustada manualmente.' : `Origem: ${state.orientationSource}.`}`
  );
  setText(
    'auto-climate',
    `Em uso: ${fmtNum(solarGeo.annualGhi, 2)} h de sol pleno por dia — ${solarGeo.isLiveNasa ? 'NASA POWER, climatologia de 20 anos para o ponto escolhido' : 'base regional (Atlas Solar)'}. Performance Ratio padrão: 80%.`
  );
  setText(
    'auto-simult',
    state.simultManual
      ? `Definida manualmente.${usage?.hasHours ? ` Pelos horários marcados seria ${Math.round(usage.fromHours * 100)}%.` : ''}`
      : usage?.hasHours
        ? `Calculada pelos horários marcados (${describeMask(state.usageHours)}).`
        : 'Valor de referência do simulador. Marque os horários em “O que liga e quando” para calcular.'
  );
  setText(
    'auto-install',
    `Em uso: rota de ~${fmtInt(sizing.cabling.caCableRunM)} m (${sizing.cabling.isMeasuredOnMap ? 'informada ou medida no mapa' : 'estimada pela área do arranjo'}) e R$ ${fmtNum(financial.investment.basePerWp, 2)}/Wp (${financial.investment.isCustomCost ? 'valor informado' : 'curva de mercado por porte'}).`
  );

  const edited = [
    state.tariffManual && 'tarifa',
    state.modulePowerW !== 585 && 'módulo',
    manualOrientation && 'orientação',
    state.simultManual && 'simultaneidade',
    state.customCostPerWp && 'custo',
  ].filter(Boolean);
  const tariffNote = inputs.tariffGroup === 'A' ? 'Grupo A' : state.tariffManual ? 'manual' : `média de ${state.detectedUf}`;
  setText(
    'tech-summary',
    `Tarifa R$ ${fmtNum(inputs.tariff, 3)}/kWh (${tariffNote}) · módulo de ${inputs.moduleSpec.powerW} Wp · ${inputs.azimuthLabel}, ${inputs.tiltDeg}° · ${fmtNum(solarGeo.annualGhi, 2)} h de sol/dia · PR ${Math.round(inputs.basePr * 100)}% · ${Math.round(state.simultaneousRatio * 100)}% usado na hora${edited.length ? `. Editado por você: ${edited.join(', ')}.` : '. Tudo automático.'}`
  );
}

/* ========================================================================== */
/* Resultados (Etapa 5) e análise financeira                                  */
/* ========================================================================== */
function kpiCardsHtml(calc) {
  const { sizing, financial, inputs } = calc;
  return `
    <div class="kpi-card highlight-emerald">
      <div class="kpi-label">Economia mensal estimada</div>
      <div class="kpi-value">${fmtMoney(financial.monthlySavings)}</div>
      <div class="kpi-sub"><strong>${fmtMoney(financial.annualSavings)}/ano</strong> • −${financial.savingsPercent}% na fatura</div>
    </div>

    <div class="kpi-card highlight-amber">
      <div class="kpi-label">${sizing.limitedByRoof ? 'Sistema limitado ao telhado' : 'Sistema recomendado'}</div>
      <div class="kpi-value">${fmtNum(sizing.installedKwp, 2)} kWp</div>
      <div class="kpi-sub"><strong>${sizing.moduleCount} módulos</strong> de ${inputs.moduleSpec.powerW} Wp${
        sizing.limitedByRoof ? ` (ideal: ${sizing.requiredModuleCount})` : ` • necessário: ${fmtNum(sizing.requiredKwp, 2)} kWp`
      }</div>
    </div>

    <div class="kpi-card">
      <div class="kpi-label">Investimento estimado (turnkey)</div>
      <div class="kpi-value">${fmtMoney(financial.investment.mid)}</div>
      <div class="kpi-sub">Faixa: ${fmtMoney(financial.investment.min)} a ${fmtMoney(financial.investment.max)}</div>
    </div>

    <div class="kpi-card">
      <div class="kpi-label">Retorno do investimento</div>
      <div class="kpi-value">${escapeHtml(financial.paybackFormatted)}</div>
      <div class="kpi-sub">Lucro líquido em 25 anos: <strong class="kpi-pos">${fmtMoney(financial.netProfit25y)}</strong></div>
    </div>
  `;
}

function insightsHtml(calc) {
  const { generation, financial, inputs } = calc;
  const total = Math.max(1, generation.selfConsumedKwh + generation.injectedKwh + generation.gridKwh);
  const share = (v) => Math.max(0.5, (v / total) * 100).toFixed(1);

  return `
    <div class="insight balance">
      <span class="insight-label">De onde vem a energia consumida em um mês médio</span>
      <div class="balance-bar" role="img" aria-label="Solar usada na hora ${fmtInt(generation.selfConsumedKwh)} kWh, créditos da energia injetada ${fmtInt(generation.injectedKwh)} kWh, comprada da rede ${fmtInt(generation.gridKwh)} kWh">
        <i class="c-self" style="flex-grow:${share(generation.selfConsumedKwh)}"></i>
        <i class="c-inject" style="flex-grow:${share(generation.injectedKwh)}"></i>
        <i class="c-grid" style="flex-grow:${share(generation.gridKwh)}"></i>
      </div>
      <div class="balance-legend">
        <span><i class="c-self"></i>Solar usada na hora <b>${fmtInt(generation.selfConsumedKwh)} kWh</b></span>
        <span><i class="c-inject"></i>Créditos (injetada) <b>${fmtInt(generation.injectedKwh)} kWh</b></span>
        <span><i class="c-grid"></i>Comprada da rede <b>${fmtInt(generation.gridKwh)} kWh</b></span>
      </div>
    </div>
    <div class="insight">
      <span class="insight-label">Fatura mensal</span>
      <strong class="insight-value">${fmtMoney(financial.currentMonthlyBill)} → ${fmtMoney(financial.newEstimatedBill)}</strong>
      <p class="insight-note">Antes e depois da usina, com o custo mínimo${inputs.tariffGroup === 'A' ? ' de demanda' : ' de disponibilidade'}.</p>
    </div>
    <div class="insight">
      <span class="insight-label">Retorno anual (TIR)</span>
      <strong class="insight-value">${financial.irrPct === null ? '—' : `${pct(financial.irrPct, 1)} a.a.`}</strong>
      <p class="insight-note">Taxa interna de retorno do projeto no horizonte de 25 anos.</p>
    </div>
    <div class="insight">
      <span class="insight-label">Custo da energia solar</span>
      <strong class="insight-value">${financial.lcoe === null ? '—' : `R$ ${fmtNum(financial.lcoe, 2)}/kWh`}</strong>
      <p class="insight-note">Investimento ÷ geração em 25 anos. Tarifa atual: R$ ${fmtNum(inputs.tariff, 3)}/kWh.</p>
    </div>
    <div class="insight">
      <span class="insight-label">Cobertura do consumo</span>
      <strong class="insight-value">${generation.coveragePct}%</strong>
      <p class="insight-note">${fmtInt(generation.monthlyGenerationAvg)} kWh gerados por mês para ${fmtInt(inputs.effectiveMonthlyKwh)} kWh consumidos.</p>
    </div>
    <div class="insight">
      <span class="insight-label">Parcela Pronamp × economia</span>
      <strong class="insight-value">${fmtMoney(financial.finance.monthlyInstallment)} × ${fmtMoney(financial.monthlySavings)}</strong>
      <p class="insight-note">${pct(financial.finance.annualRatePct, 1)} a.a. em ${financial.finance.years} anos, ${financial.finance.financedSharePct}% financiado.</p>
    </div>
    <div class="insight">
      <span class="insight-label">CO₂ evitado em 25 anos</span>
      <strong class="insight-value">${fmtNum(financial.co2AvoidedTons25y)} t</strong>
      <p class="insight-note">${
        inputs.includeSelfCleaning
          ? `Kit autolimpante evita cerca de ${fmtMoney(financial.dustLossAvoidedAnnualR)}/ano em perdas por poeira.`
          : 'Sem kit autolimpante: a projeção desconta 7% de geração por poeira.'
      }</p>
    </div>
  `;
}

function locStripHtml(calc) {
  const { inputs, solarGeo } = calc;
  const roof = state.roofImageResult;
  return `
    <div>
      Local: <strong>${escapeHtml(inputs.location.label)}</strong> (${inputs.lat.toFixed(4)}, ${inputs.lon.toFixed(4)}) •
      no plano do telhado: <strong>${fmtNum(solarGeo.annualPoa, 2)} kWh/m²·d</strong> •
      orientação: <strong>${escapeHtml(inputs.azimuthLabel)}</strong>, ${inputs.tiltDeg}°
      ${roof ? ` • telhado medido: <strong>${fmtNum(roof.usableAreaM2)} m² úteis</strong>` : ''}
    </div>
    <span class="source-badge">${solarGeo.isLiveNasa ? 'NASA POWER' : 'Base regional'}</span>
  `;
}

function renderResults(calc) {
  const { sizing, generation, financial, inputs, solarGeo } = calc;
  const roof = state.roofImageResult;

  $('active-loc-strip').innerHTML = locStripHtml(calc);
  $('kpi-dashboard').innerHTML = kpiCardsHtml(calc);
  $('results-insights').innerHTML = insightsHtml(calc);

  // Quanto desta estimativa vem de dados informados pela pessoa
  const precisionEl = $('results-precision');
  if (precisionEl) {
    const { checks, level } = precisionState();
    const next = nextPrecisionStep(calc, { forResults: true });
    precisionEl.innerHTML = `
      <span class="results-precision-level">Precisão desta estimativa: <strong>${level} de 3</strong></span>
      <ul class="live-checks">${precisionChecksHtml(checks)}</ul>
      ${
        next
          ? `<button type="button" class="live-next" data-step="${next.step || ''}" data-action="${next.action || ''}">${escapeHtml(next.text)}</button>`
          : '<span class="results-precision-note">Os valores finais são confirmados na visita técnica.</span>'
      }
    `;
  }

  $('eng-strip').innerHTML = `
    <div class="eng-item">
      <span>Inversor sugerido</span>
      <strong>${fmtNum(sizing.inverter.nominalKw, sizing.inverter.nominalKw % 1 ? 1 : 0)} kW on-grid</strong>
      <small>FDI (oversizing): ${fmtNum(sizing.inverter.fdiPercent)}% ${sizing.inverter.withinIdealRange ? '— faixa ideal de 115 a 130%' : '— calibrado'}</small>
    </div>
    <div class="eng-item">
      <span>Área mínima de telhado</span>
      <strong>${fmtNum(sizing.roofAreaM2)} m²</strong>
      <small>${
        roof
          ? `Medido: ${fmtNum(roof.usableAreaM2)} m² úteis (${roof.packedModulesCount || roof.maxModulesFit} módulos)`
          : `Área dos módulos: ${fmtNum(sizing.netPanelAreaM2)} m² (+15% de vãos)`
      }</small>
    </div>
    <div class="eng-item">
      <span>Peso total (${escapeHtml(sizing.roofTypeSpec.label)})</span>
      <strong>${fmtInt(sizing.totalWeightKg)} kg</strong>
      <small>Carga: ${fmtNum(sizing.weightPerM2)} kg/m² (inclui ${fmtNum(sizing.roofTypeSpec.structureKgPerMod)} kg/módulo de estrutura)</small>
    </div>
    <div class="eng-item">
      <span>Geração média</span>
      <strong>${fmtInt(generation.monthlyGenerationAvg)} kWh/mês</strong>
      <small>${fmtInt(generation.annualGeneration)} kWh/ano • ${fmtInt(solarGeo.annualSpecificYield)} kWh/kWp·ano</small>
    </div>
    <div class="eng-item">
      <span>Cabo solar CC (${sizing.cabling.cableSectionMm2} mm² XLPE)</span>
      <strong>~${fmtInt(sizing.cabling.totalCcCableM)} m</strong>
      <small>${sizing.cabling.numStrings} string(s) • queda CC: ${fmtNum(sizing.cabling.ccVoltageDropPct, 2)}% ${sizing.cabling.nbr16690Ok ? '(dentro da NBR 16690)' : '(revisar bitola)'}</small>
    </div>
    <div class="eng-item">
      <span>Rota do cabo CA até o padrão</span>
      <strong>~${fmtInt(sizing.cabling.caCableRunM)} m</strong>
      <small>${sizing.cabling.isMeasuredOnMap ? 'Medido pelas linhas desenhadas' : 'Estimado pela área do arranjo'}</small>
    </div>
    <div class="eng-item">
      <span>Sombreamento aplicado</span>
      <strong>${inputs.shadingEnabled ? `−${inputs.shadingLossPct}%` : 'Sem sombra'}</strong>
      <small>${inputs.shadingEnabled ? 'Descontado do desempenho do sistema' : 'Ative na Etapa 4 se houver obstáculos'}</small>
    </div>
    <div class="eng-item">
      <span>Custo base turnkey</span>
      <strong>R$ ${fmtNum(financial.investment.basePerWp, 2)}/Wp</strong>
      <small>${financial.investment.isCustomCost ? 'Valor personalizado informado' : 'Curva de mercado por porte'}</small>
    </div>
  `;

  renderHouse('results', calc);
  renderGenerationChart($('wizard-chart-generation'), calc);
  renderPaybackChart($('wizard-chart-payback'), calc);

  const wa = $('wizard-whatsapp-btn');
  if (wa) {
    const text = `Simulação AgroSol: ${fmtNum(sizing.installedKwp, 2)} kWp (${sizing.moduleCount} módulos), economia de ${fmtMoney(financial.monthlySavings)}/mês e payback de ${financial.paybackFormatted}. ${buildShareableSimUrl()}`;
    wa.href = `https://wa.me/?text=${encodeURIComponent(text)}`;
  }
}

function renderReports(calc) {
  const { financial } = calc;
  const { finance } = financial;

  $('reports-loc-strip').innerHTML = locStripHtml(calc);
  $('reports-kpi-summary').innerHTML = kpiCardsHtml(calc);
  $('reports-insights').innerHTML = insightsHtml(calc);

  $('label-fin-rate').textContent = `${fmtNum(state.financeAnnualRatePct, 1)}%`;
  $('label-fin-years').textContent = `${state.financeYears} ${state.financeYears === 1 ? 'ano' : 'anos'}`;
  $('label-fin-share').textContent = `${state.financedSharePct}%`;
  $('label-inflation').textContent = `${fmtNum(state.tariffInflationPct, 1)}%`;

  const monthlyNet = financial.monthlySavings - finance.monthlyInstallment;
  $('finance-summary').innerHTML = `
    <div><span>Valor financiado</span><strong>${fmtMoney(finance.financedAmount)}</strong></div>
    <div><span>Parcela estimada</span><strong>${fmtMoney(finance.monthlyInstallment)}/mês</strong></div>
    <div><span>Economia na fatura</span><strong>${fmtMoney(financial.monthlySavings)}/mês</strong></div>
    <div class="${monthlyNet >= 0 ? 'is-good' : 'is-bad'}"><span>${monthlyNet >= 0 ? 'Sobra mensal no 1º ano' : 'Complemento mensal no 1º ano'}</span><strong>${fmtMoney(Math.abs(monthlyNet))}</strong></div>
  `;

  renderFinanceChart($('chart-finance'), calc);
  renderGenerationChart($('chart-generation'), calc);
  renderPaybackChart($('chart-payback'), calc);

  $('pronamp-banner').innerHTML = `
    <div>
      <h4>Pronamp: parcela estimada de ${fmtMoney(finance.monthlyInstallment)}/mês para uma economia de ${fmtMoney(financial.monthlySavings)}/mês</h4>
      <p>
        ${
          monthlyNet >= 0
            ? 'A economia mensal estimada na fatura supera o valor da parcela desde o início da operação.'
            : 'Entregamos o dossiê técnico completo (ART e NBR 17193:2025) para análise em banco ou cooperativa.'
        }
        ${calc.inputs.includeSelfCleaning ? ` Kit autolimpante incluso (evita cerca de ${fmtMoney(financial.dustLossAvoidedAnnualR)}/ano em perdas por poeira).` : ''}
      </p>
    </div>
    <button type="button" class="btn btn-sun" data-open-lead>Baixar resumo em PDF</button>
  `;

  $('cashflow-table').innerHTML = cashflowTableHtml(calc);
}

function cashflowRows(calc) {
  const { projection25Years, finance } = calc.financial;
  return projection25Years
    .filter((p) => p.year > 0)
    .map((p) => {
      const installments = p.year <= finance.years ? finance.monthlyInstallment * 12 : 0;
      return {
        year: p.year,
        generationKwh: p.generationKwh,
        savings: p.annualSavings,
        installments,
        net: p.annualSavings - installments,
        cumulative: p.cumulativeNet,
      };
    });
}

function cashflowTableHtml(calc) {
  const rows = cashflowRows(calc);
  const paybackYear = calc.financial.paybackReached ? Math.ceil(calc.financial.paybackTotalMonths / 12) : -1;
  return `
    <caption class="sr-only">Fluxo de caixa anual do projeto em 25 anos</caption>
    <thead>
      <tr>
        <th scope="col">Ano</th>
        <th scope="col">Geração (kWh)</th>
        <th scope="col">Economia</th>
        <th scope="col">Parcelas</th>
        <th scope="col">Sobra no ano</th>
        <th scope="col">Saldo acumulado (à vista)</th>
      </tr>
    </thead>
    <tbody>
      ${rows
        .map(
          (r) => `
          <tr class="${r.year === paybackYear ? 'is-payback' : ''}">
            <th scope="row">Ano ${r.year}${r.year === paybackYear ? ' • payback' : ''}</th>
            <td>${fmtInt(r.generationKwh)}</td>
            <td>${fmtMoney(r.savings)}</td>
            <td>${r.installments ? fmtMoney(r.installments) : '—'}</td>
            <td class="${r.net >= 0 ? 'pos' : 'neg'}">${fmtMoney(r.net)}</td>
            <td class="${r.cumulative >= 0 ? 'pos' : 'neg'}">${fmtMoney(r.cumulative)}</td>
          </tr>`
        )
        .join('')}
    </tbody>
  `;
}

function exportCashflowCsv() {
  if (!latestCalc) return;
  const head = ['Ano', 'Geracao (kWh)', 'Economia (R$)', 'Parcelas (R$)', 'Sobra no ano (R$)', 'Saldo acumulado a vista (R$)'];
  const lines = cashflowRows(latestCalc).map((r) => [r.year, r.generationKwh, r.savings, r.installments, r.net, r.cumulative].join(';'));
  // Ponto e vírgula + BOM: abre direto no Excel em português
  const blob = new Blob(['﻿' + [head.join(';'), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'fluxo-de-caixa-agrosol.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  showToast('Planilha exportada.');
}

/* ========================================================================== */
/* Formulário (Etapa 4) — espelha o estado nos campos                         */
/* ========================================================================== */
function syncFormLabels() {
  const setText = (id, text) => {
    const el = $(id);
    if (el) el.textContent = text;
  };
  const setIfIdle = (id, val) => {
    const el = $(id);
    if (el && document.activeElement !== el) el.value = val;
  };
  const show = (id, visible) => {
    const el = $(id);
    if (el) el.style.display = visible ? '' : 'none';
  };

  setText('label-kwh', `${fmtInt(state.monthlyKwh)} kWh/mês`);
  setText('label-bill', `${fmtMoney(state.monthlyBill)}/mês`);
  setText('label-hsp-badge', `${fmtNum(state.hspOverride, 2)} h/dia`);
  setText('label-pr', `${Math.round(state.performanceRatio * 100)}%`);
  setText('label-simult', `${Math.round(state.simultaneousRatio * 100)}%`);
  setText('label-tariff-state', state.tariffAutoLabel);
  setText('label-module-power', `${state.modulePowerW} Wp`);
  setText('label-shading', `${state.shadingLossPct}%`);

  setIfIdle('input-module-power', state.modulePowerW);
  setIfIdle('input-kwh', state.monthlyKwh);
  setIfIdle('input-bill', state.monthlyBill);
  setIfIdle('input-tariff', state.tariff);
  setIfIdle('input-hsp', Number(state.hspOverride.toFixed(2)));
  setIfIdle('input-pr', Math.round(state.performanceRatio * 100));
  setIfIdle('input-simult', Math.round(state.simultaneousRatio * 100));
  setIfIdle('input-peak-tariff', state.peakTariff);
  setIfIdle('input-offpeak-tariff', state.offPeakTariff);
  setIfIdle('input-peak-share', state.peakSharePct);
  setIfIdle('input-demand-kw', state.contractedDemandKw);
  setIfIdle('input-demand-tariff', state.demandTariffKw);
  setIfIdle('input-shading', state.shadingLossPct);
  setIfIdle('input-cable-dist', state.cableDistanceM);
  setIfIdle('input-custom-wp', state.customCostPerWp ? state.customCostPerWp : '');
  setIfIdle('input-tilt', state.tiltOverride ?? '');
  setIfIdle('select-azimuth', state.azimuthOverride === null ? 'auto' : String(state.azimuthOverride));
  setIfIdle('select-roof-type', state.roofType || 'metalico');
  setIfIdle('input-fin-rate', state.financeAnnualRatePct);
  setIfIdle('input-fin-years', state.financeYears);
  setIfIdle('input-fin-share', state.financedSharePct);
  setIfIdle('input-inflation', state.tariffInflationPct);
  ['input-fin-rate', 'input-fin-years', 'input-fin-share', 'input-inflation'].forEach((id) => setRangeFill($(id)));

  if (latestCalc) {
    setText('label-azimuth', state.azimuthOverride === null ? `Automática: ${Math.round(latestCalc.inputs.azimuthDeg)}°` : 'Manual');
    setText('label-tilt', state.tiltOverride === null ? `Automática: ${latestCalc.inputs.tiltDeg}°` : 'Manual');
  }

  const cleaning = $('toggle-cleaning');
  if (cleaning) cleaning.checked = state.includeSelfCleaning;
  const shading = $('toggle-shading');
  if (shading) shading.checked = Boolean(state.shadingEnabled);

  const isGroupA = state.tariffGroup === 'A';
  $('group-tariff-b')?.classList.toggle('active', !isGroupA);
  $('group-tariff-a')?.classList.toggle('active', isGroupA);
  show('group-b-tariff-wrap', !isGroupA);
  show('group-a-tariff-wrap', isGroupA);
  show('shading-options-wrap', state.shadingEnabled);
  show('group-kwh', state.inputMode === 'kwh');
  show('group-bill', state.inputMode === 'bill');
  $('mode-kwh')?.classList.toggle('active', state.inputMode === 'kwh');
  $('mode-bill')?.classList.toggle('active', state.inputMode === 'bill');
  show('panel-loc-address', state.locInputMode === 'address');
  show('panel-loc-gmaps', state.locInputMode === 'gmaps');

  const toggleActive = (selector, isActive) => {
    document.querySelectorAll(selector).forEach((b) => {
      const active = isActive(b);
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
  };
  toggleActive('[data-loc-mode]', (b) => b.dataset.locMode === state.locInputMode);
  toggleActive('[data-phase]', (b) => b.dataset.phase === state.phase);
  toggleActive('[data-preset]', (b) => b.dataset.preset === state.activePreset);
}

/* ========================================================================== */
/* Rascunho local e link compartilhável                                       */
/* ========================================================================== */
// Cada campo persistido declara seu tipo/intervalo: nada do link ou do rascunho entra sem validação.
const DRAFT_SCHEMA = {
  inputMode: ['bill', 'kwh'],
  monthlyKwh: [80, 500000],
  monthlyBill: [50, 1000000],
  tariff: [0.3, 3],
  tariffManual: 'bool',
  detectedUf: 'str',
  tariffAutoLabel: 'str',
  locationId: 'str',
  lat: [-90, 90],
  lon: [-180, 180],
  locationLabel: 'str',
  phase: ['monofasico', 'bifasico', 'trifasico'],
  modulePowerW: [250, 900],
  performanceRatio: [0.6, 0.92],
  includeSelfCleaning: 'bool',
  simultaneousRatio: [0.2, 0.85],
  usageHours: [1, 0xffffff, 'nullable'],
  usageSharePct: [50, 90],
  simultManual: 'bool',
  billTouched: 'bool',
  paramsReviewed: 'bool',
  tariffGroup: ['A', 'B'],
  peakTariff: [0.4, 4],
  offPeakTariff: [0.25, 2.5],
  peakSharePct: [5, 60],
  contractedDemandKw: [0, 500],
  demandTariffKw: [0, 150],
  customCostPerWp: [0.5, 15, 'nullable'],
  shadingEnabled: 'bool',
  shadingLossPct: [0, 35],
  cableDistanceM: [0, 500],
  roofType: ['metalico', 'fibrocimento', 'ceramico', 'laje_solo'],
  roofSource: ['satellite', 'drone', 'cad', 'manual'],
  limitToRoof: 'bool',
  azimuthOverride: [0, 359, 'nullable'],
  tiltOverride: [0, 60, 'nullable'],
  financeAnnualRatePct: [0, 20],
  financeYears: [1, 15],
  financedSharePct: [0, 100],
  tariffInflationPct: [0, 12],
  manualApplied: 'bool',
};

function sanitizeDraftValue(rule, value) {
  if (rule === 'bool') return typeof value === 'boolean' ? value : undefined;
  if (rule === 'str') return typeof value === 'string' ? value.slice(0, 160) : undefined;
  if (typeof rule[0] === 'string') return rule.includes(value) ? value : undefined;
  if (value === null) return rule[2] === 'nullable' ? null : undefined;
  const num = Number(value);
  if (!Number.isFinite(num)) return undefined;
  return Math.min(rule[1], Math.max(rule[0], num));
}

function sanitizeSurfaces(list) {
  if (!Array.isArray(list)) return null;
  const clean = list.slice(0, 20).map((s, idx) => ({
    name: typeof s?.name === 'string' ? s.name.slice(0, 40) : `Superfície ${idx + 1}`,
    length: Math.min(500, Math.max(0, Number(s?.length) || 0)),
    width: Math.min(200, Math.max(0, Number(s?.width) || 0)),
    azimuthDeg: Math.min(359, Math.max(0, Number(s?.azimuthDeg) || 0)),
    tiltDeg: Math.min(45, Math.max(3, Number(s?.tiltDeg) || 20)),
  }));
  return clean.length ? clean : null;
}

function buildDraft() {
  const draft = {};
  Object.keys(DRAFT_SCHEMA).forEach((k) => {
    draft[k] = state[k];
  });
  draft.manualSurfaces = state.manualSurfaces;
  draft.mapDrawing = mapPicker ? mapPicker.exportState() : null;
  return draft;
}

function saveSimulationDraft() {
  try {
    localStorage.setItem(STORAGE_KEYS.draft, JSON.stringify(buildDraft()));
  } catch {
    // Sem localStorage: a simulação continua funcionando, só não é lembrada
  }
}

const encodeShare = (obj) => {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = '';
  bytes.forEach((b) => {
    bin += String.fromCharCode(b);
  });
  return btoa(bin);
};

const decodeShare = (b64) => {
  const bin = atob(b64);
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
};

function restoreSimulationDraft() {
  let draft = null;
  let fromLink = false;
  try {
    const shared = new URLSearchParams(window.location.search).get('sim');
    if (shared) {
      draft = decodeShare(shared);
      fromLink = true;
    } else {
      const raw = localStorage.getItem(STORAGE_KEYS.draft);
      draft = raw ? JSON.parse(raw) : null;
    }
  } catch {
    draft = null;
  }
  if (!draft || typeof draft !== 'object') return { restored: false, fromLink };

  Object.entries(DRAFT_SCHEMA).forEach(([key, rule]) => {
    if (draft[key] === undefined) return;
    const clean = sanitizeDraftValue(rule, draft[key]);
    if (clean !== undefined) state[key] = clean;
  });

  // Horários de uso: só entram como inteiro de 24 bits e parcela conhecida
  state.usageHours = sanitizeUsageMask(state.usageHours);
  state.usageSharePct = sanitizeUsageShare(state.usageSharePct);
  // Rascunhos e links anteriores a esse campo: a conta conta como "sua" se não for um dos cenários de referência
  if (typeof draft.billTouched !== 'boolean') {
    state.billTouched = !Object.values(PRESETS).some((p) => p.monthlyBill === state.monthlyBill || p.monthlyKwh === state.monthlyKwh);
  }

  const surfaces = sanitizeSurfaces(draft.manualSurfaces);
  if (surfaces) state.manualSurfaces = surfaces;

  if (mapPicker) {
    mapPicker.moveTo(state.lat, state.lon, true, 18);
    if (draft.mapDrawing) mapPicker.importState(draft.mapDrawing);
  }

  // O link já foi aplicado: tira o parâmetro da URL para não sobrescrever edições ao recarregar
  if (fromLink) {
    const url = new URL(window.location.href);
    url.searchParams.delete('sim');
    window.history.replaceState(null, '', url);
  }
  return { restored: true, fromLink };
}

function buildShareableSimUrl() {
  const base = `${window.location.origin}${window.location.pathname}`;
  return `${base}?sim=${encodeURIComponent(encodeShare(buildDraft()))}#/simulador`;
}

/* ========================================================================== */
/* Assistente (5 etapas)                                                      */
/* ========================================================================== */
function buildRoofLimitAlertHtml(roof, calc) {
  if (!roof || !calc) return '';
  const { sizing, inputs, generation } = calc;
  const required = sizing.requiredModuleCount;
  const capacity = roofCapacity(roof, inputs.moduleSpec.areaM2);
  const deficit = Math.max(0, required - capacity);
  const usable = fmtNum(roof.usableAreaM2);

  if (sizing.limitedByRoof) {
    return `
      <div class="roof-limit-alert" role="status">
        <div class="roof-limit-alert-head">
          <span class="roof-limit-badge">Limitado ao telhado</span>
          <strong>Resultado calculado para os ${sizing.moduleCount} módulos que cabem no telhado</strong>
        </div>
        <p>O consumo pediria <strong>${required} módulos</strong>, mas a área útil medida (${usable} m²) comporta <strong>${sizing.moduleCount}</strong>. O sistema cobre <strong>${generation.coveragePct}% do consumo</strong>; o restante continua vindo da rede.</p>
        <div class="roof-limit-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-limit-roof="off">Voltar ao sistema ideal (${required} módulos)</button>
        </div>
      </div>
    `;
  }

  if (capacity >= required) {
    return `
      <div class="roof-limit-alert is-ok" role="status">
        <div class="roof-limit-alert-head">
          <span class="roof-limit-badge">Capacidade compatível</span>
          <strong>O telhado comporta os ${required} módulos dimensionados</strong>
        </div>
        <p>Área útil medida de <strong>${usable} m²</strong>, com capacidade para até <strong>${capacity} módulos</strong> (folga de ${capacity - required}).</p>
      </div>
    `;
  }

  return `
    <div class="roof-limit-alert" role="alert">
      <div class="roof-limit-alert-head">
        <span class="roof-limit-badge">Fator limitante</span>
        <strong>Área útil insuficiente: faltam ${deficit} módulos</strong>
      </div>
      <p>O telhado medido tem <strong>${usable} m² úteis</strong> (máximo de <strong>${capacity} módulos</strong>), e o consumo atual pede <strong>${required} módulos</strong> (${fmtNum(sizing.roofAreaM2)} m²). Inclua um telhado anexo ou estrutura de solo — ou veja o resultado só com o que cabe.</p>
      ${
        capacity > 0
          ? `<div class="roof-limit-actions">
               <button type="button" class="btn btn-primary btn-sm" data-limit-roof="on">Calcular com os ${capacity} módulos que cabem</button>
             </div>`
          : ''
      }
    </div>
  `;
}

function buildRoofGeometryHtml(r) {
  if (!r) return '';
  const roofTag = r.roofCount > 1 ? ` (${r.roofCount} superfícies)` : '';
  const cableNote = r.totalCableDistanceM > 0 ? ` • cabo medido: ${fmtNum(r.totalCableDistanceM)} m` : '';
  return `
    <div class="roof-result-panel">
      <div class="roof-result-grid">
        <div class="roof-stat">
          <span>Área total${roofTag}</span>
          <strong>${fmtNum(r.totalRoofAreaM2)} m²</strong>
          <small>~${fmtNum(r.dimensionsM.width)} m × ${fmtNum(r.dimensionsM.length)} m${cableNote}</small>
        </div>
        <div class="roof-stat">
          <span>Área útil para módulos</span>
          <strong>${fmtNum(r.usableAreaM2)} m²</strong>
          <small>−15% de recuos de segurança (NBR 17193)</small>
        </div>
        <div class="roof-stat">
          <span>Encaixe no telhado</span>
          <strong>${r.packedModulesCount || r.maxModulesFit} módulos</strong>
          <small>${state.roofSource === 'satellite' ? 'Grade geométrica com corredores de manutenção' : 'Estimado pela área útil'}</small>
        </div>
        <div class="roof-stat">
          <span>Orientação</span>
          <strong>${escapeHtml(r.detectedOrientationLabel)}</strong>
          <small>Aplicada automaticamente no cálculo</small>
        </div>
      </div>
    </div>
  `;
}

const STEP3_META = {
  satellite: {
    title: 'Modelar o telhado no mapa satélite',
    desc: 'Telhado retangular: clique em dois cantos de um mesmo lado e depois no lado oposto. Telhado irregular: use “Canto a canto”. O sistema encaixa os módulos reais, soma vários telhados e mede cabos com linhas. Arraste um canto para ajustar; clique duplo remove.',
  },
  drone: {
    title: 'Medição por foto de drone ou ortofoto',
    desc: 'Envie a imagem aérea e clique dentro do telhado para detectar o contorno e as cotas em metros. Arraste os cantos para refinar.',
  },
  cad: {
    title: 'Importar planta de cobertura (DXF)',
    desc: 'Para projetos novos em CAD: importe o arquivo .DXF e selecione quais superfícies compõem o telhado.',
  },
  manual: {
    title: 'Informar as medidas das superfícies do telhado',
    desc: 'Cadastre uma ou mais águas ou telhados com comprimento, largura, orientação e inclinação.',
  },
};

function renderWizardPanels(calc) {
  const fmtStatus = (m, emptyText, countLabel) =>
    m ? `${fmtNum(m.totalRoofAreaM2)} m² ${countLabel ? `(${m.roofCount || 1} ${countLabel})` : `(${fmtNum(m.usableAreaM2)} m² úteis)`}` : emptyText;

  const setText = (id, text) => {
    const el = $(id);
    if (el) el.textContent = text;
  };
  setText('source-sat-status', fmtStatus(state.satRoofMetrics, 'Nenhum contorno desenhado'));
  setText('source-drone-status', fmtStatus(state.droneRoofMetrics, 'Nenhuma imagem medida'));
  setText('source-cad-status', fmtStatus(state.cadRoofMetrics, 'Nenhum arquivo importado', 'superfície(s)'));
  setText('source-manual-status', fmtStatus(state.manualRoofMetrics, 'Nenhuma superfície informada', 'superfície(s)'));

  document.querySelectorAll('.source-option').forEach((label) => {
    const inp = label.querySelector('input[name="roof-source"]');
    const selected = Boolean(inp && inp.value === state.roofSource);
    label.classList.toggle('is-selected', selected);
    if (inp) inp.checked = selected;
  });

  document.querySelectorAll('[data-source-detail]').forEach((el) => {
    el.hidden = el.dataset.sourceDetail !== state.roofSource;
  });

  const meta = STEP3_META[state.roofSource];
  if (meta) {
    setText('step3-title', meta.title);
    setText('step3-desc', meta.desc);
  }

  const active = getActiveRoofMetrics();
  const onStep3 = state.wizardStep === 3;
  const satBox = $('sat-roof-result-box');
  if (satBox) satBox.innerHTML = onStep3 && state.roofSource === 'satellite' && active ? buildRoofGeometryHtml(active) : '';
  const sourceSummary = $('roof-source-summary');
  if (sourceSummary) sourceSummary.innerHTML = onStep3 && state.roofSource !== 'satellite' && active ? buildRoofGeometryHtml(active) : '';

  const resultsAlert = $('results-limit-alert');
  if (resultsAlert) resultsAlert.innerHTML = active ? buildRoofLimitAlertHtml(active, calc) : '';

  syncWizardStepperAndNav();
}

const NEXT_LABELS = {
  1: 'Avançar: fonte das medidas',
  2: 'Avançar: modelar o telhado',
  3: 'Avançar: consumo e parâmetros',
  4: 'Ver resultados',
};

function syncWizardStepperAndNav() {
  const step = state.wizardStep;

  document.querySelectorAll('.wizard-panel[data-step]').forEach((panel) => {
    panel.hidden = Number(panel.dataset.step) !== step;
  });

  // Mapa visível na Etapa 1 (local) e na Etapa 3 quando a fonte é o satélite
  const mapStage = $('wizard-map-stage');
  if (mapStage) mapStage.hidden = !(step === 1 || (step === 3 && state.roofSource === 'satellite'));

  document.querySelectorAll('.wizard-step-btn[data-step-target]').forEach((btn) => {
    const num = Number(btn.dataset.stepTarget);
    btn.classList.toggle('is-active', num === step);
    btn.classList.toggle('is-done', num < step);
    if (num === step) btn.setAttribute('aria-current', 'step');
    else btn.removeAttribute('aria-current');
  });

  const prevBtn = $('wizard-prev-btn');
  if (prevBtn) {
    prevBtn.disabled = step <= 1;
    prevBtn.style.visibility = step <= 1 ? 'hidden' : 'visible';
  }
  const nextBtn = $('wizard-next-btn');
  if (nextBtn) {
    nextBtn.hidden = step >= 5;
    nextBtn.textContent = `${NEXT_LABELS[step] || 'Avançar'} →`;
  }

  const statusEl = $('wizard-nav-status');
  if (statusEl) {
    const roof = getActiveRoofMetrics();
    statusEl.textContent = `Etapa ${step} de 5 • ${state.locationLabel}${roof ? ` • telhado: ${fmtNum(roof.usableAreaM2)} m² úteis` : ''}`;
  }
}

function goToWizardStep(step, { scroll = true } = {}) {
  const target = Math.min(5, Math.max(1, Number(step) || 1));
  const changed = target !== state.wizardStep;
  // Quem passa pela Etapa 4 e segue para os resultados conferiu os parâmetros
  if (state.wizardStep === 4 && target === 5) state.paramsReviewed = true;
  state.wizardStep = target;

  syncWizardStepperAndNav();

  if (mapPicker) {
    if (target === 1) {
      mapPicker.setToolMode('pin');
      mapPicker.invalidateSize();
    } else if (target === 3 && state.roofSource === 'satellite') {
      // Mantém a ferramenta de desenho em uso; na chegada, começa pelo retângulo em 3 cliques
      mapPicker.setToolMode(['rect', 'roof', 'line'].includes(mapPicker.toolMode) ? mapPicker.toolMode : 'rect');
      mapPicker.moveTo(state.lat, state.lon, true, 19);
      mapPicker.invalidateSize();
    }
  }

  renderActiveView();
  if (scroll && changed) {
    $('wizard-stepper')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function updateMapToolUI({
  toolMode,
  canUndo,
  vertexCount,
  lineCount,
  hasPendingLine,
  rectStage = 0,
  rectSideM = 0,
  rectNotice = null,
  totalCableDistanceM = 0,
  roofs = [],
  activeRoofIndex = 0,
}) {
  document.querySelectorAll('[data-map-tool]').forEach((btn) => {
    const active = btn.dataset.mapTool === toolMode;
    btn.classList.toggle('btn-tool-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });

  const undoBtn = $('btn-map-undo');
  if (undoBtn) undoBtn.disabled = !canUndo;

  const pillsEl = $('roof-pills');
  if (pillsEl) {
    pillsEl.innerHTML = roofs
      .map(
        (r) => `
          <button type="button" class="roof-pill ${r.isActive ? 'active' : ''}" data-select-roof="${r.index}" aria-pressed="${r.isActive}">
            ${escapeHtml(r.name)} (${r.pointCount} pts)
          </button>`
      )
      .join('');
  }

  const hint = $('map-tool-hint');
  if (!hint) return;
  const activeName = roofs[activeRoofIndex]?.name || 'Telhado 1';

  if (state.wizardStep === 1) {
    hint.textContent = 'Clique sobre a propriedade no mapa (ou arraste o marcador) e depois avance para a próxima etapa.';
  } else if (toolMode === 'rect') {
    if (rectNotice === 'side') {
      hint.textContent = 'Os dois cantos ficaram no mesmo ponto. Clique no outro canto do mesmo lado do telhado.';
    } else if (rectNotice === 'width') {
      hint.textContent = 'Clique mais longe do lado marcado para dar a largura do telhado.';
    } else if (rectStage === 1) {
      hint.textContent = 'Clique 2 de 3: agora o outro canto do mesmo lado do telhado. Esc cancela.';
    } else if (rectStage === 2) {
      hint.textContent = `Clique 3 de 3: lado de ${fmtNum(rectSideM)} m marcado. Clique em qualquer ponto do lado oposto para fechar o retângulo.`;
    } else if (vertexCount >= 3) {
      hint.textContent = `${activeName} desenhado. Arraste um canto para ajustar. Para outro telhado, clique no primeiro canto dele.`;
    } else {
      hint.textContent = `${activeName}, clique 1 de 3: clique em um canto do telhado. Depois, o outro canto do mesmo lado e, por fim, o lado oposto.`;
    }
  } else if (toolMode === 'roof') {
    hint.textContent =
      vertexCount < 3
        ? `Desenhando ${activeName}: clique nos cantos do telhado (${vertexCount} de no mínimo 3 pontos). Ctrl+Z desfaz.`
        : `${activeName} modelado com ${vertexCount} pontos. Arraste um canto para ajustar, adicione outro telhado ou meça o cabeamento.`;
  } else if (toolMode === 'line') {
    hint.textContent = hasPendingLine
      ? 'Clique no ponto final da linha de cabeamento (Ctrl+Z cancela).'
      : `Medição de cabos: clique no ponto inicial e no final (${lineCount} linha(s) • total: ${fmtNum(totalCableDistanceM)} m).`;
  } else {
    hint.textContent = 'Clique sobre a propriedade no mapa para posicionar o marcador.';
  }
}

/* ========================================================================== */
/* Busca de endereço                                                          */
/* ========================================================================== */
let acItems = [];
let acFocus = -1;

function closeAddressDropdown() {
  const dd = $('address-dropdown');
  dd?.classList.remove('open');
  $('address-autocomplete-input')?.setAttribute('aria-expanded', 'false');
  acFocus = -1;
}

function chooseAddress(item) {
  if (!item) return;
  closeAddressDropdown();
  $('address-autocomplete-input').value = item.fullLabel || item.title;
  const msg = $('geo-search-msg');
  msg.classList.remove('is-error');
  msg.textContent = `Local selecionado: ${item.title}`;
  mapPicker.moveTo(item.lat, item.lon, true, 18);
  setLocation(item.lat, item.lon, item.fullLabel || item.title);
}

function renderAddressDropdown(items, { emptyText } = {}) {
  const dd = $('address-dropdown');
  if (!dd) return;
  acItems = items || [];
  acFocus = -1;

  dd.innerHTML =
    acItems.length === 0
      ? `<div class="ac-empty">${escapeHtml(emptyText || 'Nenhum endereço encontrado. Tente incluir a cidade e o estado (ex.: Holambra, SP).')}</div>`
      : acItems
          .map(
            (item, idx) => `
              <button type="button" class="ac-item" data-ac-idx="${idx}" role="option" id="ac-opt-${idx}">
                <div class="ac-item-title">${escapeHtml(item.title)}</div>
                ${item.subtitle ? `<div class="ac-item-sub">${escapeHtml(item.subtitle)}</div>` : ''}
              </button>`
          )
          .join('') + '<div class="ac-foot">Endereços: Photon e Nominatim · dados © OpenStreetMap</div>';

  dd.classList.add('open');
  $('address-autocomplete-input')?.setAttribute('aria-expanded', 'true');
}

function moveAddressFocus(delta) {
  const dd = $('address-dropdown');
  if (!dd?.classList.contains('open') || acItems.length === 0) return;
  acFocus = (acFocus + delta + acItems.length) % acItems.length;
  dd.querySelectorAll('.ac-item').forEach((el, idx) => {
    el.classList.toggle('is-focused', idx === acFocus);
    if (idx === acFocus) el.scrollIntoView({ block: 'nearest' });
  });
  $('address-autocomplete-input').setAttribute('aria-activedescendant', `ac-opt-${acFocus}`);
}

/* ========================================================================== */
/* Leads + PDF                                                                */
/* ========================================================================== */
function sendLeadToGoogleSheets(calc, lead) {
  // Cópias de demonstração não gravam na planilha oficial de leads
  if (!IS_OFFICIAL_HOST || !LEADS_WEBHOOK_URL || !calc) return Promise.resolve(false);
  const { inputs, sizing, financial } = calc;
  const roof = getActiveRoofMetrics();

  const payload = {
    name: lead.name,
    whatsapp: lead.whatsapp,
    email: lead.email || '',
    locationLabel: inputs.location.label,
    uf: state.detectedUf || inputs.location.uf || '',
    coords: `${inputs.lat.toFixed(5)}, ${inputs.lon.toFixed(5)}`,
    monthlyBill: Math.round(inputs.currentMonthlyBill),
    monthlyKwh: inputs.effectiveMonthlyKwh,
    installedKwp: Number(sizing.installedKwp.toFixed(2)),
    moduleCount: sizing.moduleCount,
    modulePowerW: inputs.moduleSpec.powerW,
    roofAreaM2: roof ? roof.usableAreaM2 : sizing.roofAreaM2,
    investmentMid: financial.investment.mid,
    monthlySavings: Math.round(financial.monthlySavings),
    payback: financial.paybackFormatted,
  };

  // text/plain + no-cors evita o preflight OPTIONS no Google Apps Script
  return fetch(LEADS_WEBHOOK_URL, {
    method: 'POST',
    mode: 'no-cors',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
    keepalive: true,
  })
    .then(() => true)
    .catch(() => false); // offline: o PDF é gerado mesmo assim
}

function openLeadModal() {
  const modal = $('lead-modal');
  if (!modal || !latestCalc) return;
  $('modal-calc-summary').innerHTML = `
    Sistema dimensionado: <strong>${fmtNum(latestCalc.sizing.installedKwp, 2)} kWp (${latestCalc.sizing.moduleCount} módulos)</strong> •
    economia: <strong>${fmtMoney(latestCalc.financial.monthlySavings)}/mês</strong> •
    payback: <strong>${escapeHtml(latestCalc.financial.paybackFormatted)}</strong>
  `;
  $('form-feedback').classList.remove('show');
  $('form-error').hidden = true;
  if (typeof modal.showModal === 'function') {
    if (!modal.open) modal.showModal();
  } else {
    modal.setAttribute('open', '');
  }
  $('lead-name')?.focus();
}

function closeLeadModal() {
  const modal = $('lead-modal');
  if (!modal) return;
  if (typeof modal.close === 'function') modal.close();
  else modal.removeAttribute('open');
}

function maskPhone(raw) {
  const d = raw.replace(/\D/g, '').slice(0, 11);
  if (d.length <= 2) return d.length ? `(${d}` : '';
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

function handleLeadSubmit(e) {
  e.preventDefault();
  const nameEl = $('lead-name');
  const phoneEl = $('lead-whatsapp');
  const emailEl = $('lead-email');
  const errorEl = $('form-error');
  const lead = {
    name: nameEl.value.trim(),
    whatsapp: phoneEl.value.trim(),
    email: emailEl.value.trim(),
  };

  const problems = [];
  const digits = lead.whatsapp.replace(/\D/g, '');
  if (lead.name.length < 2) problems.push([nameEl, 'Informe seu nome ou o nome da propriedade.']);
  if (digits.length < 10) problems.push([phoneEl, 'Informe o WhatsApp com DDD (10 ou 11 dígitos).']);
  if (lead.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email)) problems.push([emailEl, 'Confira o e-mail informado.']);

  [nameEl, phoneEl, emailEl].forEach((el) => el.classList.remove('is-invalid'));
  if (problems.length) {
    problems.forEach(([el]) => el.classList.add('is-invalid'));
    errorEl.textContent = problems[0][1];
    errorEl.hidden = false;
    problems[0][0].focus();
    return;
  }
  errorEl.hidden = true;

  sendLeadToGoogleSheets(latestCalc, lead);
  downloadSimulationPdf(latestCalc, lead);

  const feedback = $('form-feedback');
  feedback.textContent = IS_OFFICIAL_HOST
    ? 'PDF gerado — o download começou. A equipe AgroSol recebeu sua simulação e entrará em contato.'
    : 'PDF gerado — o download começou. (Cópia de demonstração: seus dados de contato não foram enviados.)';
  feedback.classList.add('show');
}

let toastTimer = null;
function showToast(message) {
  const toast = $('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2600);
}

/* ========================================================================== */
/* Medidas manuais do telhado                                                 */
/* ========================================================================== */
const DIRECTIONS = [
  [0, 'Norte (N)'],
  [45, 'Nordeste (NE)'],
  [90, 'Leste (L)'],
  [135, 'Sudeste (SE)'],
  [180, 'Sul (S)'],
  [225, 'Sudoeste (SO)'],
  [270, 'Oeste (O)'],
  [315, 'Noroeste (NO)'],
];

function renderManualSurfacesList() {
  const container = $('manual-surfaces-list');
  if (!container) return;
  container.innerHTML = state.manualSurfaces
    .map(
      (s, idx) => `
        <div class="surface-row-card" data-surface-idx="${idx}">
          <div class="field">
            <label for="sf-name-${idx}"><span>Nome</span></label>
            <input type="text" id="sf-name-${idx}" class="input" data-sf-field="name" maxlength="40" value="${escapeHtml(s.name)}" />
          </div>
          <div class="field">
            <label for="sf-len-${idx}"><span>Comprimento (m)</span></label>
            <input type="number" id="sf-len-${idx}" class="input" data-sf-field="length" min="1" max="500" step="0.1" value="${s.length}" />
          </div>
          <div class="field">
            <label for="sf-wid-${idx}"><span>Largura (m)</span></label>
            <input type="number" id="sf-wid-${idx}" class="input" data-sf-field="width" min="1" max="200" step="0.1" value="${s.width}" />
          </div>
          <div class="field">
            <label for="sf-az-${idx}"><span>Orientação</span></label>
            <select id="sf-az-${idx}" class="select" data-sf-field="azimuthDeg">
              ${DIRECTIONS.map(([deg, lbl]) => `<option value="${deg}" ${Number(s.azimuthDeg) === deg ? 'selected' : ''}>${lbl}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="sf-tilt-${idx}"><span>Inclinação (°)</span></label>
            <input type="number" id="sf-tilt-${idx}" class="input" data-sf-field="tiltDeg" min="3" max="45" step="1" value="${s.tiltDeg}" />
          </div>
          <button type="button" class="btn btn-ghost btn-sm" data-remove-surface="${idx}" ${state.manualSurfaces.length <= 1 ? 'disabled' : ''}>Remover</button>
        </div>`
    )
    .join('');
}

function applyManualMeasures({ silent = false } = {}) {
  const msgEl = $('manual-msg');
  const valid = state.manualSurfaces.filter((s) => Number(s.length) >= 1 && Number(s.width) >= 1);
  if (valid.length === 0) {
    if (msgEl) msgEl.textContent = 'Informe ao menos uma superfície com comprimento e largura válidos.';
    return;
  }

  const totalRoofAreaM2 = Number(valid.reduce((acc, s) => acc + s.length * s.width, 0).toFixed(1));
  const usableAreaM2 = Number((totalRoofAreaM2 * 0.85).toFixed(1));
  const perimeterM = Number(valid.reduce((acc, s) => acc + 2 * (s.length + s.width), 0).toFixed(1));
  const modArea = latestCalc ? latestCalc.inputs.moduleSpec.areaM2 : 2.58;
  // A superfície de maior área define a orientação e a inclinação usadas no cálculo
  const primary = valid.reduce((a, b) => (b.length * b.width > a.length * a.width ? b : a));
  const azDeg = Number(primary.azimuthDeg) || 0;
  const fit = Math.max(0, Math.floor(usableAreaM2 / Math.max(1, modArea)));

  state.manualRoofMetrics = {
    ok: true,
    roofCount: valid.length,
    totalRoofAreaM2,
    usableAreaM2,
    perimeterM,
    dimensionsM: { width: Math.min(primary.length, primary.width), length: Math.max(primary.length, primary.width) },
    detectedAzimuthDeg: azDeg,
    detectedOrientationLabel: valid.length > 1 ? `${getAzimuthLabel(azDeg)} (+${valid.length - 1} superf.)` : getAzimuthLabel(azDeg),
    recommendedTiltDeg: Math.min(45, Math.max(3, Number(primary.tiltDeg) || getOptimalTilt(state.lat))),
    maxModulesFit: fit,
    packedModulesCount: fit,
  };
  state.manualApplied = true;
  state.roofSource = 'manual';
  syncActiveRoofFromSource();
  if (msgEl && !silent) {
    msgEl.textContent = `${valid.length} superfície(s) aplicada(s): ${fmtNum(totalRoofAreaM2)} m² totais (${fmtNum(usableAreaM2)} m² úteis).`;
  }
  if (!silent) updateApp();
}

function restartSimulation() {
  mapPicker?.clearDrawing();
  roofAnalyzer?.reset?.();
  cadReader?.reset?.();
  Object.assign(state, {
    satRoofMetrics: null,
    droneRoofMetrics: null,
    cadRoofMetrics: null,
    manualRoofMetrics: null,
    manualApplied: false,
    manualSurfaces: [{ ...DEFAULT_SURFACE }],
    roofSource: 'satellite',
    cableDistanceM: 0,
    limitToRoof: false,
    azimuthOverride: null,
    tiltOverride: null,
  });
  renderManualSurfacesList();
  const manualMsg = $('manual-msg');
  if (manualMsg) manualMsg.textContent = '';
  syncActiveRoofFromSource();
  updateApp();
  goToWizardStep(1);
  showToast('Simulação reiniciada.');
}

/* ========================================================================== */
/* Eventos                                                                    */
/* ========================================================================== */
function bindEvents() {
  const on = (id, event, handler) => $(id)?.addEventListener(event, handler);

  // --- Mapa satélite + modelagem do telhado ---
  mapPicker = new MapPicker({
    mapContainerId: 'solar-map',
    initialLat: state.lat,
    initialLon: state.lon,
    getModuleAreaM2: () => (latestCalc ? latestCalc.inputs.moduleSpec.areaM2 : 2.58),
    onSelectCoords: (lat, lon, label) => setLocation(lat, lon, label),
    onRoofChange: (metrics, extra) => {
      state.satRoofMetrics = metrics;
      if (extra && typeof extra.totalCableDistanceM === 'number' && extra.lineCount > 0) {
        state.cableDistanceM = Math.round(extra.totalCableDistanceM);
      }
      if (metrics) state.roofSource = 'satellite';
      syncActiveRoofFromSource();
      updateApp();
    },
    onToolStateChange: updateMapToolUI,
    onLayerChange: (type, info) => {
      document.querySelectorAll('[data-map-layer]').forEach((b) => b.classList.toggle('active', b.dataset.mapLayer === type));
      if (info?.automatic) showToast('Satélite principal indisponível: usando a camada reserva (Esri).');
    },
  });

  on('btn-add-roof', 'click', () => mapPicker.addNewRoof());
  on('btn-remove-roof', 'click', () => mapPicker.removeRoof(mapPicker.activeRoofIndex));
  on('roof-pills', 'click', (e) => {
    const btn = e.target.closest('[data-select-roof]');
    if (btn) mapPicker.selectRoof(Number(btn.dataset.selectRoof));
  });

  document.querySelectorAll('[data-map-tool]').forEach((btn) => {
    btn.addEventListener('click', () => mapPicker.setToolMode(btn.dataset.mapTool));
  });
  on('btn-map-undo', 'click', () => mapPicker.undo());
  on('btn-map-clear', 'click', () => mapPicker.clearDrawing());

  document.querySelectorAll('[data-map-layer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-map-layer]').forEach((b) => b.classList.toggle('active', b === btn));
      mapPicker.setLayer(btn.dataset.mapLayer);
    });
  });

  // Ctrl+Z / Cmd+Z desfaz pontos e linhas no mapa (Etapa 3, fonte satélite)
  document.addEventListener('keydown', (e) => {
    if (state.activeView !== 'simulator' || state.wizardStep !== 3 || state.roofSource !== 'satellite') return;
    const tag = e.target?.tagName?.toLowerCase() || '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey && mapPicker.undo()) {
      e.preventDefault();
    } else if (e.key === 'Escape' && mapPicker.cancelPending()) {
      // Esc desiste do retângulo ou da linha começados
      e.preventDefault();
    }
  });

  // --- Assistente ---
  document.querySelectorAll('.wizard-step-btn[data-step-target]').forEach((btn) => {
    btn.addEventListener('click', () => goToWizardStep(Number(btn.dataset.stepTarget)));
  });
  on('wizard-prev-btn', 'click', () => goToWizardStep(state.wizardStep - 1));
  on('wizard-next-btn', 'click', () => goToWizardStep(state.wizardStep + 1));
  on('wizard-restart-btn', 'click', restartSimulation);

  on('wizard-share-btn', 'click', async () => {
    const shareUrl = buildShareableSimUrl();
    const msgEl = $('wizard-share-msg');
    try {
      await navigator.clipboard.writeText(shareUrl);
      if (msgEl) msgEl.textContent = '';
      showToast('Link copiado para a área de transferência.');
    } catch {
      if (msgEl) msgEl.textContent = shareUrl;
    }
  });

  on('results-limit-alert', 'click', (e) => {
    const btn = e.target.closest('[data-limit-roof]');
    if (!btn) return;
    state.limitToRoof = btn.dataset.limitRoof === 'on';
    updateApp();
  });

  document.querySelectorAll('input[name="roof-source"]').forEach((inp) => {
    inp.addEventListener('change', () => {
      state.roofSource = inp.value;
      syncActiveRoofFromSource();
      updateApp();
    });
  });

  // --- Medidas manuais ---
  renderManualSurfacesList();
  on('manual-surfaces-list', 'input', (e) => {
    const field = e.target.dataset?.sfField;
    const row = e.target.closest('[data-surface-idx]');
    if (!field || !row) return;
    const surface = state.manualSurfaces[Number(row.dataset.surfaceIdx)];
    surface[field] = field === 'name' ? e.target.value.slice(0, 40) : Number(e.target.value) || 0;
  });
  on('manual-surfaces-list', 'click', (e) => {
    const btn = e.target.closest('[data-remove-surface]');
    if (!btn || state.manualSurfaces.length <= 1) return;
    state.manualSurfaces.splice(Number(btn.dataset.removeSurface), 1);
    renderManualSurfacesList();
    applyManualMeasures();
  });
  on('btn-add-surface', 'click', () => {
    state.manualSurfaces.push({ name: `Superfície ${state.manualSurfaces.length + 1}`, length: 12, width: 6, azimuthDeg: 0, tiltDeg: 20 });
    renderManualSurfacesList();
  });
  on('manual-apply-btn', 'click', () => applyManualMeasures());

  // --- Foto de drone / ortofoto ---
  roofAnalyzer = new RoofImageAnalyzer({
    containerEl: $('roof-analyzer-root'),
    getContext: () => ({
      lat: state.lat,
      moduleAreaM2: latestCalc ? latestCalc.inputs.moduleSpec.areaM2 : 2.58,
      requiredModules: latestCalc ? latestCalc.sizing.moduleCount : 30,
      requiredRoofAreaM2: latestCalc ? latestCalc.sizing.roofAreaM2 : 77.4,
    }),
    onResult: (data) => {
      state.droneRoofMetrics = data;
      if (data) {
        state.roofSource = 'drone';
        if (data.totalCableDistanceM > 0) state.cableDistanceM = Math.round(data.totalCableDistanceM);
      }
      syncActiveRoofFromSource();
      updateApp();
    },
  });

  // --- Arquivo CAD (DXF) ---
  cadReader = new CadRoofReader({
    containerEl: $('cad-roof-root'),
    getContext: () => ({
      lat: state.lat,
      moduleAreaM2: latestCalc ? latestCalc.inputs.moduleSpec.areaM2 : 2.58,
    }),
    onResult: (data) => {
      state.cadRoofMetrics = data;
      if (data) state.roofSource = 'cad';
      syncActiveRoofFromSource();
      updateApp();
    },
  });

  // --- Local ---
  document.querySelectorAll('[data-loc-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.locInputMode = btn.dataset.locMode;
      syncFormLabels();
    });
  });

  on('btn-geolocate', 'click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const res = await mapPicker.locate();
    btn.disabled = false;
    const msg = $('geo-search-msg');
    if (msg) {
      msg.classList.toggle('is-error', !res.ok);
      msg.textContent = res.ok ? 'Mapa centralizado na sua localização.' : res.message;
    }
  });

  const addrInput = $('address-autocomplete-input');
  addrInput.setAttribute('role', 'combobox');
  addrInput.setAttribute('aria-autocomplete', 'list');
  addrInput.setAttribute('aria-controls', 'address-dropdown');
  addrInput.setAttribute('aria-expanded', 'false');
  addrInput.setAttribute('aria-label', 'Endereço, município ou propriedade');

  /**
   * `explicit: false` → sugestões enquanto a pessoa digita (Photon).
   * `explicit: true`  → Enter ou botão Buscar (Nominatim, que não aceita busca a cada tecla).
   */
  const runAddressSearch = async ({ explicit }) => {
    const q = addrInput.value.trim();
    const msg = $('geo-search-msg');
    if (q.length < 3) {
      closeAddressDropdown();
      if (explicit && msg) {
        msg.classList.add('is-error');
        msg.textContent = 'Digite ao menos 3 letras do endereço ou da cidade.';
      }
      return;
    }
    if (explicit && msg) {
      msg.classList.remove('is-error');
      msg.textContent = 'Buscando…';
    }

    const res = await mapPicker.findAddresses(q, { explicit });
    // Resposta obsoleta: já existe uma busca mais nova ou o texto mudou
    if (res.stale || addrInput.value.trim() !== q) return;

    if (res.error) {
      if (explicit) {
        closeAddressDropdown();
        msg.classList.add('is-error');
        msg.textContent = 'Não foi possível buscar agora. Tente de novo em instantes ou clique direto no mapa.';
      } else {
        renderAddressDropdown([], { emptyText: 'Sugestões indisponíveis no momento. Pressione Enter para buscar.' });
      }
      return;
    }

    if (explicit) {
      msg.textContent = '';
      if (res.items.length === 1) {
        chooseAddress(res.items[0]);
        return;
      }
    }
    renderAddressDropdown(res.items, explicit ? {} : { emptyText: 'Nenhuma sugestão. Pressione Enter para buscar o endereço completo.' });
    // Depois de uma busca pedida, um segundo Enter já escolhe o primeiro resultado
    if (explicit && res.items.length > 1) moveAddressFocus(1);
  };

  addrInput.addEventListener('input', () => {
    clearTimeout(acTimer);
    acTimer = setTimeout(() => runAddressSearch({ explicit: false }), 320);
  });
  addrInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveAddressFocus(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveAddressFocus(-1);
    } else if (e.key === 'Escape') {
      closeAddressDropdown();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(acTimer);
      if (acFocus >= 0) chooseAddress(acItems[acFocus]);
      else runAddressSearch({ explicit: true });
    }
  });
  on('address-search-btn', 'click', () => {
    clearTimeout(acTimer);
    runAddressSearch({ explicit: true });
  });
  on('address-dropdown', 'click', (e) => {
    const btn = e.target.closest('[data-ac-idx]');
    if (btn) chooseAddress(acItems[Number(btn.dataset.acIdx)]);
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.autocomplete-box')) closeAddressDropdown();
  });

  on('geo-gmaps-form', 'submit', async (e) => {
    e.preventDefault();
    const res = await mapPicker.searchOrParse($('gmaps-link-input').value);
    const msg = $('geo-search-msg');
    if (msg) {
      msg.classList.toggle('is-error', !res.ok);
      msg.textContent = res.ok ? `Mapa centralizado em ${res.label}.` : res.message;
    }
  });

  // --- Consumo e parâmetros ---
  const setInputMode = (mode) => {
    state.inputMode = mode;
    updateApp();
  };
  on('mode-kwh', 'click', () => setInputMode('kwh'));
  on('mode-bill', 'click', () => setInputMode('bill'));

  on('input-kwh', 'input', (e) => {
    state.monthlyKwh = Math.max(80, Number(e.target.value) || 100);
    state.activePreset = null;
    state.billTouched = true;
    scheduleUpdateApp();
  });
  on('input-bill', 'input', (e) => {
    state.monthlyBill = Math.max(100, Number(e.target.value) || 100);
    state.activePreset = null;
    state.billTouched = true;
    scheduleUpdateApp();
  });

  // Estimativa instantânea no topo da página inicial
  on('hero-bill-range', 'input', (e) => {
    state.inputMode = 'bill';
    state.monthlyBill = Number(e.target.value);
    state.activePreset = null;
    state.billTouched = true;
    updateAppNextFrame();
  });

  // --- Estimativa ao vivo (faixa do simulador) ---
  // A conta pode ser informada já na primeira tela. Valores incompletos enquanto a pessoa digita não recalculam.
  on('live-bill-input', 'input', (e) => {
    const val = Number(e.target.value);
    const kwhMode = state.inputMode === 'kwh';
    if (!Number.isFinite(val) || val < (kwhMode ? 80 : 100)) return;
    if (kwhMode) state.monthlyKwh = Math.min(500000, val);
    else state.monthlyBill = Math.min(1000000, val);
    state.activePreset = null;
    state.billTouched = true;
    scheduleUpdateApp();
  });
  on('live-bill-input', 'blur', (e) => {
    e.target.value = state.inputMode === 'kwh' ? state.monthlyKwh : state.monthlyBill;
  });

  // Atalho da faixa (e da linha de precisão nos resultados) para o que falta informar
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.live-next');
    if (!btn || btn.disabled) return;
    if (btn.dataset.action === 'bill') {
      if (state.wizardStep === 5) goToWizardStep(4);
      const field = state.wizardStep === 4 ? $(state.inputMode === 'kwh' ? 'input-kwh' : 'input-bill') : $('live-bill-input');
      field?.focus();
      field?.select?.();
    } else if (btn.dataset.step) {
      goToWizardStep(Number(btn.dataset.step));
    }
  });

  // --- Etapa 4: qualquer ajuste feito ali conta como parâmetros conferidos ---
  const paramsPanel = document.querySelector('.wizard-panel[data-step="4"]');
  const markParamsReviewed = (e) => {
    if (state.paramsReviewed || e.target.closest('summary')) return;
    state.paramsReviewed = true;
  };
  paramsPanel?.addEventListener('input', markParamsReviewed);
  paramsPanel?.addEventListener('change', markParamsReviewed);
  paramsPanel?.addEventListener('click', (e) => {
    if (e.target.closest('button')) markParamsReviewed(e);
  });

  // --- "O que liga e quando" ---
  usageHoursView = createUsageHours($('usage-hours-root'), {
    onChange: (mask) => {
      state.usageHours = sanitizeUsageMask(mask);
      // Mexer nos horários devolve o cálculo a eles; sem horário nenhum, volta o valor de referência
      state.simultManual = false;
      if (state.usageHours === null) state.simultaneousRatio = referenceSimultaneity();
      state.paramsReviewed = true;
      updateApp();
    },
    onShare: (pct) => {
      state.usageSharePct = sanitizeUsageShare(pct);
      state.simultManual = false;
      updateApp();
    },
    onUseHours: () => {
      state.simultManual = false;
      updateApp();
    },
  });

  on('group-tariff-b', 'click', () => {
    state.tariffGroup = 'B';
    updateApp();
  });
  on('group-tariff-a', 'click', () => {
    state.tariffGroup = 'A';
    updateApp();
  });

  const bindNumInput = (id, key, min, max, { nullable = false, transform = (v) => v } = {}) => {
    on(id, 'input', (e) => {
      const raw = e.target.value.trim();
      if (raw === '') {
        if (nullable) {
          state[key] = null;
          scheduleUpdateApp();
        }
        return;
      }
      const num = Number(raw);
      if (Number.isFinite(num)) {
        state[key] = transform(Math.min(max, Math.max(min, num)));
        scheduleUpdateApp();
      }
    });
  };

  bindNumInput('input-peak-tariff', 'peakTariff', 0.4, 4.0);
  bindNumInput('input-offpeak-tariff', 'offPeakTariff', 0.25, 2.5);
  bindNumInput('input-peak-share', 'peakSharePct', 5, 60, { transform: Math.round });
  bindNumInput('input-demand-kw', 'contractedDemandKw', 0, 500);
  bindNumInput('input-demand-tariff', 'demandTariffKw', 0, 150);
  bindNumInput('input-shading', 'shadingLossPct', 0, 35, { transform: Math.round });
  bindNumInput('input-cable-dist', 'cableDistanceM', 0, 500, { transform: Math.round });
  bindNumInput('input-custom-wp', 'customCostPerWp', 0.5, 15, { nullable: true });
  bindNumInput('input-tilt', 'tiltOverride', 0, 60, { nullable: true, transform: Math.round });
  bindNumInput('input-hsp', 'hspOverride', 3.0, 7.5);
  bindNumInput('input-pr', 'performanceRatio', 70, 88, { transform: (v) => v / 100 });
  bindNumInput('input-simult', 'simultaneousRatio', 20, 85, { transform: (v) => v / 100 });
  // O valor digitado aqui passa a valer no lugar do cálculo pelos horários
  on('input-simult', 'input', (e) => {
    if (Number.isFinite(Number(e.target.value)) && e.target.value.trim() !== '') state.simultManual = true;
  });

  on('select-azimuth', 'change', (e) => {
    state.azimuthOverride = e.target.value === 'auto' ? null : Number(e.target.value);
    updateApp();
  });

  on('select-location', 'change', (e) => {
    const loc = LOCATIONS.find((l) => l.id === e.target.value);
    if (!loc) return;
    state.lat = loc.lat;
    state.lon = loc.lon;
    state.locationLabel = loc.label;
    state.hspOverride = loc.hsp;
    applyLocationTariff(loc);
    syncActiveRoofFromSource();
    mapPicker.moveTo(loc.lat, loc.lon, true, 12);
    loadNasaClimatologyForCoords(loc.lat, loc.lon);
    updateApp();
  });

  on('input-tariff', 'input', (e) => {
    const val = Number(e.target.value);
    if (!Number.isFinite(val) || val <= 0) return;
    state.tariff = Math.min(3, Math.max(0.3, val));
    state.tariffManual = true;
    state.tariffAutoLabel = 'Editada manualmente';
    scheduleUpdateApp();
  });

  document.querySelectorAll('[data-phase]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.phase = btn.dataset.phase;
      state.activePreset = null;
      updateApp();
    });
  });

  on('input-module-power', 'input', (e) => {
    const val = Number(e.target.value);
    if (Number.isFinite(val) && val >= 250 && val <= 900) {
      state.modulePowerW = Math.round(val);
      state.activePreset = null;
      scheduleUpdateApp();
      // O encaixe no telhado depende do tamanho do módulo: recalcula depois que o cálculo atualizar
      setTimeout(() => mapPicker.recalculateRoofMetrics(), 200);
    }
  });

  on('toggle-cleaning', 'change', (e) => {
    state.includeSelfCleaning = e.target.checked;
    updateApp();
  });
  on('select-roof-type', 'change', (e) => {
    state.roofType = e.target.value;
    updateApp();
  });
  on('toggle-shading', 'change', (e) => {
    state.shadingEnabled = e.target.checked;
    updateApp();
  });
  on('select-shading-profile', 'change', (e) => {
    if (e.target.value !== 'custom') {
      state.shadingLossPct = Number(e.target.value);
      updateApp();
    }
  });

  document.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.preset;
      // Cenário de referência: não é a conta da pessoa, e traz o seu próprio fator de simultaneidade
      Object.assign(state, PRESETS[key], { activePreset: key, billTouched: false, simultManual: false });
      updateApp();
    });
  });

  // --- Financiamento (análise financeira) ---
  const bindRange = (id, key) => {
    on(id, 'input', (e) => {
      state[key] = Number(e.target.value);
      updateAppNextFrame();
    });
  };
  bindRange('input-fin-rate', 'financeAnnualRatePct');
  bindRange('input-fin-years', 'financeYears');
  bindRange('input-fin-share', 'financedSharePct');
  bindRange('input-inflation', 'tariffInflationPct');

  on('export-csv-btn', 'click', exportCashflowCsv);

  // --- Resumo em PDF (lead) ---
  on('top-pdf-btn', 'click', openLeadModal);
  on('wizard-pdf-btn', 'click', openLeadModal);
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-open-lead]')) openLeadModal();
  });
  on('modal-close-btn', 'click', closeLeadModal);
  on('lead-modal', 'click', (e) => {
    // Clique fora do cartão (no fundo escurecido) fecha o diálogo
    if (e.target === e.currentTarget) closeLeadModal();
  });
  on('lead-whatsapp', 'input', (e) => {
    e.target.value = maskPhone(e.target.value);
  });
  on('lead-form', 'submit', handleLeadSubmit);
}

/* ========================================================================== */
/* Inicialização                                                              */
/* ========================================================================== */
populateLocations();
applyAutoOrientationFromLocation(state.lat);
bindEvents();

const { fromLink } = restoreSimulationDraft();
renderManualSurfacesList();
if (state.manualApplied) applyManualMeasures({ silent: true });
syncActiveRoofFromSource();

router = initRouter({
  initialView: fromLink ? 'simulator' : null,
  onViewChange: (view) => {
    state.activeView = view;
    if (view === 'simulator') mapPicker.invalidateSize();
    renderActiveView();
  },
});

initLanding({
  setNavCurrent: router.setNavCurrent,
  // A rolagem da seção "Como funciona" alterna a ilustração entre dia e noite
  house: {
    getMode: () => state.house.landing.mode,
    setMode: (mode) => {
      state.house.landing.mode = mode;
      if (latestCalc) renderHouse('landing', latestCalc);
    },
  },
});

// No celular a ficha técnica começa recolhida para encurtar a tela de resultados
if (window.matchMedia('(max-width: 700px)').matches) {
  document.querySelector('.eng-details')?.removeAttribute('open');
}
updateApp();
loadNasaClimatologyForCoords(state.lat, state.lon);
