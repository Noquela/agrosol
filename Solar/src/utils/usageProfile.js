/**
 * "O que liga e quando": transforma os horários de uso marcados pelo produtor
 * no fator de simultaneidade que o motor de cálculo já usa
 * (fração da geração solar consumida na hora em que é gerada).
 *
 * Sem dependências e sem DOM: roda em Node para os testes.
 *
 * Referência da distribuição horária: Duffie & Beckman, "Solar Engineering of Thermal Processes"
 * (razões horárias de Collares-Pereira & Rabl, difusa de Liu-Jordan, fração difusa de Erbs) —
 * as mesmas bases do modelo mensal em src/engine/solarGeometry.js.
 */

const DEG2RAD = Math.PI / 180;
// Dia médio representativo de cada mês (Klein, 1977) — igual ao do motor
const REP_DAY_OF_YEAR = [17, 47, 75, 105, 135, 162, 198, 228, 258, 288, 318, 344];

export const HOURS_IN_DAY = 24;
const FULL_MASK = 0xffffff;

/** Parcela do consumo atribuída aos horários marcados; o restante é distribuído pelas 24 horas. */
export const USAGE_SHARES = [50, 70, 90];
export const DEFAULT_USAGE_SHARE = 70;

/** Faixa de simultaneidade aceita pelo simulador (a mesma do campo manual). */
export const SIMULT_MIN = 0.2;
export const SIMULT_MAX = 0.85;

const range = (from, to) => Array.from({ length: to - from }, (_, i) => from + i);

/** Pontos de partida editáveis. São exemplos de rotina, não medições. */
export const USAGE_EXAMPLES = [
  { id: 'ordenha', label: 'Ordenha de manhã e à tarde', hours: [...range(5, 8), ...range(15, 18)] },
  { id: 'comercial', label: 'Horário comercial (8h às 18h)', hours: range(8, 18) },
  { id: 'irrigacao', label: 'Irrigação noturna', hours: [...range(21, 24), ...range(0, 5)] },
  { id: 'continuo', label: 'Ligado o dia todo', hours: range(0, 24) },
];

export function maskFromHours(hours) {
  return hours.reduce((mask, h) => (h >= 0 && h < HOURS_IN_DAY ? mask | (1 << h) : mask), 0) >>> 0;
}

export function hoursFromMask(mask) {
  const m = Number(mask) >>> 0;
  return Array.from({ length: HOURS_IN_DAY }, (_, h) => Boolean(m & (1 << h)));
}

/** Aceita só inteiros de 24 bits; qualquer outra coisa (ou nenhum horário) vira null. */
export function sanitizeUsageMask(value) {
  const num = Number(value);
  if (value === null || value === undefined || !Number.isFinite(num)) return null;
  const mask = (Math.round(num) & FULL_MASK) >>> 0;
  return mask === 0 ? null : mask;
}

export function sanitizeUsageShare(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return DEFAULT_USAGE_SHARE;
  return USAGE_SHARES.reduce((best, s) => (Math.abs(s - num) < Math.abs(best - num) ? s : best));
}

/** Texto curto dos intervalos marcados: "5h–8h e 15h–18h". */
export function describeMask(mask) {
  const on = hoursFromMask(mask);
  if (on.every(Boolean)) return 'o dia todo';
  if (!on.some(Boolean)) return 'nenhum horário';
  // Começa a leitura numa hora desligada para juntar o intervalo que atravessa a meia-noite
  const start = on.findIndex((v) => !v);
  const spans = [];
  let open = null;
  for (let i = 1; i <= HOURS_IN_DAY; i++) {
    const h = (start + i) % HOURS_IN_DAY;
    if (on[h] && open === null) open = h;
    if (!on[h] && open !== null) {
      spans.push([open, h]);
      open = null;
    }
  }
  spans.sort((a, b) => a[0] - b[0]);
  const parts = spans.map(([a, b]) => `${a}h–${b === 0 ? 24 : b}h`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} e ${parts[parts.length - 1]}` : parts[0];
}

/**
 * Perfil de consumo em 24 frações que somam 1.
 * `sharePct` do consumo fica nos horários marcados; o restante é a carga de base, igual em todas as horas.
 */
export function loadShape(mask, sharePct = DEFAULT_USAGE_SHARE) {
  const on = hoursFromMask(mask);
  const count = on.filter(Boolean).length;
  if (count === 0 || count === HOURS_IN_DAY) return on.map(() => 1 / HOURS_IN_DAY);
  const share = Math.min(1, Math.max(0, Number(sharePct) / 100));
  const base = (1 - share) / HOURS_IN_DAY;
  return on.map((v) => base + (v ? share / count : 0));
}

/**
 * Perfil horário da geração (24 frações que somam 1, em hora de relógio) para um dia médio do ano.
 * Distribui a irradiação diária de cada mês pelas horas e a leva para o plano do telhado.
 *
 * @param {object} p
 * @param {number} p.lat, p.lon                Coordenadas do local
 * @param {number} p.tiltDeg                   Inclinação do telhado
 * @param {number} p.azimuthDeg                Azimute de bússola (0 = Norte, 90 = Leste)
 * @param {number[]} p.monthlyGhi              GHI médio diário de cada mês (kWh/m²·dia)
 * @param {number[]} [p.monthlyWeights]        Peso de cada mês (ex.: geração mensal). Padrão: iguais
 */
export function hourlyGenerationShape({ lat, lon = -45, tiltDeg = 20, azimuthDeg = 0, monthlyGhi, monthlyWeights, albedo = 0.2 }) {
  const phi = lat * DEG2RAD;
  const beta = Math.max(0, Math.min(60, Number(tiltDeg) || 0)) * DEG2RAD;
  // Convenção Duffie-Beckman: 0 = voltado para o Sul, Leste negativo, Oeste positivo
  const gamma = ((((Number(azimuthDeg) || 0) - 180) % 360) + 540) % 360 - 180;
  const gammaRad = gamma * DEG2RAD;
  // Diferença entre a hora solar e a do relógio pelo fuso nominal da longitude
  const solarOffsetH = (lon - 15 * Math.round(lon / 15)) / 15;

  const samplesPerHour = 4;
  const shape = new Array(HOURS_IN_DAY).fill(0);

  for (let m = 0; m < 12; m++) {
    const H = Number(monthlyGhi?.[m]);
    if (!(H > 0)) continue;
    const weight = Number(monthlyWeights?.[m] ?? 1);
    if (!(weight > 0)) continue;

    const n = REP_DAY_OF_YEAR[m];
    const delta = 23.45 * Math.sin(((360 * (284 + n)) / 365) * DEG2RAD) * DEG2RAD;
    const ws = Math.acos(Math.max(-1, Math.min(1, -Math.tan(phi) * Math.tan(delta))));
    if (ws < 0.05) continue;

    // Irradiação extraterrestre diária e fração difusa (Erbs), como no modelo mensal
    const dr = 1 + 0.033 * Math.cos(((360 * n) / 365) * DEG2RAD);
    const H0 = (24 / Math.PI) * 1.367 * dr * (ws * Math.sin(phi) * Math.sin(delta) + Math.cos(phi) * Math.cos(delta) * Math.sin(ws));
    const Kt = Math.max(0.15, Math.min(0.85, H / Math.max(H0, 0.5)));
    let Kd;
    if (Kt <= 0.22) Kd = 1 - 0.09 * Kt;
    else if (Kt <= 0.8) Kd = 0.9511 - 0.1604 * Kt + 4.388 * Kt ** 2 - 16.638 * Kt ** 3 + 12.336 * Kt ** 4;
    else Kd = 0.165;
    Kd = Math.max(0.12, Math.min(0.95, Kd));

    const a = 0.409 + 0.5016 * Math.sin(ws - 60 * DEG2RAD);
    const b = 0.6609 - 0.4767 * Math.sin(ws - 60 * DEG2RAD);
    const denom = Math.sin(ws) - ws * Math.cos(ws);

    const monthShape = new Array(HOURS_IN_DAY).fill(0);
    let monthTotal = 0;
    for (let s = 0; s < HOURS_IN_DAY * samplesPerHour; s++) {
      const clockH = (s + 0.5) / samplesPerHour;
      const w = (clockH + solarOffsetH - 12) * 15 * DEG2RAD;
      if (Math.abs(w) >= ws) continue;

      const cosThetaZ = Math.sin(phi) * Math.sin(delta) + Math.cos(phi) * Math.cos(delta) * Math.cos(w);
      if (cosThetaZ <= 0.02) continue;

      // Razões horárias: global (Collares-Pereira & Rabl) e difusa (Liu-Jordan)
      const rd = ((Math.PI / 24) * (Math.cos(w) - Math.cos(ws))) / denom;
      const rt = (a + b * Math.cos(w)) * rd;
      const global = Math.max(0, rt * H);
      const diffuse = Math.min(global, Math.max(0, rd * Kd * H));
      const beam = global - diffuse;

      const cosTheta =
        Math.sin(delta) * Math.sin(phi) * Math.cos(beta) -
        Math.sin(delta) * Math.cos(phi) * Math.sin(beta) * Math.cos(gammaRad) +
        Math.cos(delta) * Math.cos(phi) * Math.cos(beta) * Math.cos(w) +
        Math.cos(delta) * Math.sin(phi) * Math.sin(beta) * Math.cos(gammaRad) * Math.cos(w) +
        Math.cos(delta) * Math.sin(beta) * Math.sin(gammaRad) * Math.sin(w);
      const rb = Math.min(5, Math.max(0, cosTheta) / cosThetaZ);

      const poa = beam * rb + diffuse * ((1 + Math.cos(beta)) / 2) + global * albedo * ((1 - Math.cos(beta)) / 2);
      monthShape[Math.floor(clockH)] += poa;
      monthTotal += poa;
    }
    if (monthTotal <= 0) continue;
    for (let h = 0; h < HOURS_IN_DAY; h++) shape[h] += (monthShape[h] / monthTotal) * weight;
  }

  const total = shape.reduce((s, v) => s + v, 0);
  if (total <= 0) return null;
  return shape.map((v) => v / total);
}

/**
 * Cruza geração e consumo hora a hora em um dia médio.
 * O fator devolvido tem a mesma definição do motor: energia usada na hora ÷ geração.
 */
export function simultaneityFromShapes({ genShape, loadShape: load, dailyGenKwh, dailyLoadKwh }) {
  const genKwh = genShape.map((v) => v * dailyGenKwh);
  const loadKwh = load.map((v) => v * dailyLoadKwh);
  const selfKwh = genKwh.map((g, h) => Math.min(g, loadKwh[h]));
  const totalGen = genKwh.reduce((s, v) => s + v, 0);
  const totalSelf = selfKwh.reduce((s, v) => s + v, 0);
  const ratio = totalGen > 0 ? totalSelf / totalGen : 0;
  return { ratio, genKwh, loadKwh, selfKwh };
}

/** Leva o fator calculado para a faixa aceita pelo simulador, com duas casas. */
export function clampSimultaneity(ratio) {
  const rounded = Math.round(ratio * 100) / 100;
  return Math.min(SIMULT_MAX, Math.max(SIMULT_MIN, rounded));
}
