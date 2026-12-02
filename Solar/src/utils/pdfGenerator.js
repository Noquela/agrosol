/**
 * Gerador nativo de PDF (PDF 1.4 montado à mão em JavaScript puro, sem dependências).
 *
 * Produz o "Estudo preliminar de dimensionamento on-grid" em duas páginas A4:
 *   Página 1 — cabeçalho, 4 indicadores, dados do produtor, dimensionamento técnico e projeção financeira.
 *   Página 2 — gráfico vetorial Consumo × Geração, fluxo de caixa em 25 anos, padrão de engenharia e nota técnica.
 *
 * Texto com acentos de verdade: as fontes padrão Helvetica / Helvetica-Bold são declaradas com
 * /WinAnsiEncoding e todo o conteúdo é escrito em bytes CP1252. O documento é montado como uma
 * "string binária" (um caractere = um byte), então /Length e os offsets do xref saem em bytes.
 */

import { PALETTE } from './theme.js';

// ───────────────────────── Página e identidade ─────────────────────────

const PAGE_W = 595;
const PAGE_H = 842;
const MARGIN = 40;
const CONTENT_W = PAGE_W - MARGIN * 2; // 515 pt úteis
const RIGHT = PAGE_W - MARGIN;
const TABLE_W = 322; // largura da tabela de fluxo de caixa (o cartão-resumo ocupa o restante)
const CONTENT_FLOOR = 62; // nada de conteúdo abaixo desta linha (reservada ao rodapé)

const COLOR = {
  ink: PALETTE.ink,
  ink2: PALETTE.ink2,
  forest: PALETTE.forest,
  forest2: PALETTE.forest2,
  mint: PALETTE.mint,
  sun: PALETTE.sun,
  sunDeep: PALETTE.sunDeep,
  paper: PALETTE.paper,
  text: PALETTE.text,
  text2: PALETTE.text2,
  text3: PALETTE.text3,
  line: PALETTE.line,
  white: PALETTE.white,
  consumption: PALETTE.chartConsumption,
  generation: PALETTE.chartGeneration,
  negative: PALETTE.chartNegative,
  mutedOnDark: '#A9B9AE',
  sunTint: '#FFEFC9', // sol bem diluído (PDF 1.4 não tem transparência sem ExtGState)
  paperSoft: '#FAF8F2',
};

// ───────────────────────── Codificação CP1252 ─────────────────────────

/** Caracteres acima de U+00FF que existem no CP1252 (faixa 0x80–0x9F). */
const CP1252_EXTRA = {
  '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86,
  '‡': 0x87, 'ˆ': 0x88, '‰': 0x89, 'Š': 0x8a, '‹': 0x8b, 'Œ': 0x8c,
  'Ž': 0x8e, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95,
  '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b,
  'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f,
};

/** Caracteres sem equivalente no CP1252, trocados por uma grafia ASCII próxima. */
const REPLACEMENTS = {
  '→': '->', '←': '<-', '≤': '<=', '≥': '>=', '≈': '~', '−': '-',
  '₂': '2', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', '\t': ' ', '\n': ' ',
};

/**
 * Converte texto Unicode em uma string cujos códigos de caractere são bytes CP1252 (0x20–0xFF).
 * Qualquer caractere fora do CP1252 vira espaço.
 */
function toCp1252(value) {
  let out = '';
  for (const ch of String(value ?? '').normalize('NFC')) {
    if (REPLACEMENTS[ch] !== undefined) {
      out += REPLACEMENTS[ch];
      continue;
    }
    const code = ch.codePointAt(0);
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa1 && code <= 0xff)) out += ch;
    else if (CP1252_EXTRA[ch] !== undefined) out += String.fromCharCode(CP1252_EXTRA[ch]);
    else out += ' ';
  }
  return out;
}

/** Escapa os três caracteres especiais de uma string literal PDF. */
function escapeLiteral(encoded) {
  return encoded.replace(/[\\()]/g, (ch) => `\\${ch}`);
}

// ───────────────────────── Métricas da Helvetica (AFM, unidades de 1/1000) ─────────────────────────

// Larguras dos caracteres 32..126 (espaço até til)
const WIDTHS_REGULAR = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
  278, 278, 584, 584, 584, 556, 1015,
  667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611,
  278, 278, 278, 469, 556, 333,
  556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500,
  334, 260, 334, 584,
];

const WIDTHS_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
  333, 333, 584, 584, 584, 611, 975,
  722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611,
  333, 278, 333, 584, 556, 333,
  556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500,
  389, 280, 389, 584,
];

// Símbolos do CP1252 fora da faixa ASCII (valem para as duas fontes, com folga)
const SPECIAL_WIDTHS = {
  0x80: 556, 0x85: 1000, 0x91: 278, 0x92: 278, 0x93: 500, 0x94: 500, 0x95: 350, 0x96: 556, 0x97: 1000,
  0xaa: 370, 0xb0: 400, 0xb2: 333, 0xb3: 333, 0xb7: 278, 0xba: 365, 0xd7: 584, 0xf7: 584,
};

function charWidth(code, bold) {
  const table = bold ? WIDTHS_BOLD : WIDTHS_REGULAR;
  if (code >= 32 && code <= 126) return table[code - 32];
  if (SPECIAL_WIDTHS[code] !== undefined) return SPECIAL_WIDTHS[code];
  if (code >= 0xc0) {
    // Letra acentuada: mesma largura da letra base (á → a, Ç → C)
    const base = String.fromCharCode(code).normalize('NFD').charCodeAt(0);
    if (base >= 32 && base <= 126) return table[base - 32];
  }
  return 556;
}

function encodedWidth(encoded, size, bold, tracking = 0) {
  let units = 0;
  for (let i = 0; i < encoded.length; i++) units += charWidth(encoded.charCodeAt(i), bold);
  return (units / 1000) * size + tracking * encoded.length;
}

/** Largura (pt) de um texto Unicode na Helvetica. */
function measureText(str, size, bold = false, tracking = 0) {
  return encodedWidth(toCp1252(str), size, bold, tracking);
}

/** Quebra o texto em linhas que cabem em `maxWidth` (palavras longas demais são partidas). */
function wrapText(str, maxWidth, size, bold = false) {
  const words = String(str ?? '').split(/\s+/).filter(Boolean);
  const lines = [];
  let current = '';

  const pushLongWord = (word) => {
    let chunk = '';
    for (const ch of word) {
      if (chunk && measureText(chunk + ch, size, bold) > maxWidth) {
        lines.push(chunk);
        chunk = ch;
      } else {
        chunk += ch;
      }
    }
    return chunk;
  };

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (measureText(candidate, size, bold) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (current) lines.push(current);
    current = measureText(word, size, bold) <= maxWidth ? word : pushLongWord(word);
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [''];
}

/** Corta o texto com reticências para caber em `maxWidth`. */
function truncateText(str, maxWidth, size, bold = false, tracking = 0) {
  let out = String(str ?? '');
  while (out.length > 1 && measureText(`${out}…`, size, bold, tracking) > maxWidth) {
    out = out.slice(0, -1).trimEnd();
  }
  return `${out}…`;
}

// ───────────────────────── Primitivas de desenho ─────────────────────────

const n = (v) => String(Number(Number(v).toFixed(2)));

function rgb(hex) {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((c) => n(c / 255)).join(' ');
}

function roundRectPath(x, y, w, h, r) {
  const k = 0.5523 * r;
  return [
    `${n(x + r)} ${n(y)} m`,
    `${n(x + w - r)} ${n(y)} l`,
    `${n(x + w - r + k)} ${n(y)} ${n(x + w)} ${n(y + r - k)} ${n(x + w)} ${n(y + r)} c`,
    `${n(x + w)} ${n(y + h - r)} l`,
    `${n(x + w)} ${n(y + h - r + k)} ${n(x + w - r + k)} ${n(y + h)} ${n(x + w - r)} ${n(y + h)} c`,
    `${n(x + r)} ${n(y + h)} l`,
    `${n(x + r - k)} ${n(y + h)} ${n(x)} ${n(y + h - r + k)} ${n(x)} ${n(y + h - r)} c`,
    `${n(x)} ${n(y + r)} l`,
    `${n(x)} ${n(y + r - k)} ${n(x + r - k)} ${n(y)} ${n(x + r)} ${n(y)} c`,
    'h',
  ].join(' ');
}

/** Uma página: acumula operadores gráficos (coordenadas PDF: origem no canto inferior esquerdo). */
class PdfPage {
  constructor() {
    this.ops = [];
  }

  rect(x, y, w, h, { fill = null, stroke = null, lineWidth = 0.7, radius = 0 } = {}) {
    const r = Math.min(radius, w / 2, h / 2);
    const path = r > 0 ? roundRectPath(x, y, w, h, r) : `${n(x)} ${n(y)} ${n(w)} ${n(h)} re`;
    if (fill) this.ops.push(`${rgb(fill)} rg`);
    if (stroke) this.ops.push(`${rgb(stroke)} RG ${n(lineWidth)} w`);
    this.ops.push(`${path} ${fill && stroke ? 'B' : fill ? 'f' : 'S'}`);
  }

  circle(cx, cy, r, fill) {
    this.rect(cx - r, cy - r, r * 2, r * 2, { fill, radius: r });
  }

  /** Polígono (fechado, com preenchimento) ou polilinha (aberta, só traço) a partir de pontos [x, y]. */
  path(points, { fill = null, stroke = null, lineWidth = 1 } = {}) {
    if (points.length < 2) return;
    const d = points.map(([px, py], i) => `${n(px)} ${n(py)} ${i === 0 ? 'm' : 'l'}`).join(' ');
    if (fill) this.ops.push(`${rgb(fill)} rg ${d} h f`);
    if (stroke) this.ops.push(`${rgb(stroke)} RG ${n(lineWidth)} w 1 j 1 J [] 0 d ${d} S`);
  }

  line(x1, y1, x2, y2, { color = COLOR.line, width = 0.6, dash = null } = {}) {
    this.ops.push(
      `${rgb(color)} RG ${n(width)} w [${dash ? dash.join(' ') : ''}] 0 d ${n(x1)} ${n(y1)} m ${n(x2)} ${n(y2)} l S`
    );
    if (dash) this.ops.push('[] 0 d');
  }

  /**
   * Escreve uma linha de texto. `y` é a linha de base. Com `maxWidth`, reduz a fonte até `minSize`
   * e, se ainda não couber, corta com reticências. Retorna a largura desenhada.
   */
  text(str, x, y, { size = 9.5, bold = false, color = COLOR.text, align = 'left', tracking = 0, maxWidth = null, minSize = 6 } = {}) {
    let content = String(str ?? '');
    let fontSize = size;
    if (maxWidth) {
      while (fontSize > minSize && measureText(content, fontSize, bold, tracking) > maxWidth) fontSize -= 0.25;
      if (measureText(content, fontSize, bold, tracking) > maxWidth) {
        content = truncateText(content, maxWidth, fontSize, bold, tracking);
      }
    }
    const encoded = toCp1252(content);
    const width = encodedWidth(encoded, fontSize, bold, tracking);
    const tx = align === 'right' ? x - width : align === 'center' ? x - width / 2 : x;
    this.ops.push(
      `BT /${bold ? 'F2' : 'F1'} ${n(fontSize)} Tf ${rgb(color)} rg ${n(tracking)} Tc ${n(tx)} ${n(y)} Td (${escapeLiteral(encoded)}) Tj ET`
    );
    return width;
  }

  /** Parágrafo com quebra automática. Retorna a linha de base seguinte (abaixo da última linha). */
  paragraph(str, x, y, maxWidth, { size = 9, bold = false, color = COLOR.text2, leading = size * 1.32 } = {}) {
    const lines = wrapText(str, maxWidth, size, bold);
    lines.forEach((ln, i) => this.text(ln, x, y - i * leading, { size, bold, color }));
    return y - lines.length * leading;
  }

  toStream() {
    return this.ops.join('\n');
  }
}

// ───────────────────────── Formatação ─────────────────────────

function money(val) {
  return `R$ ${Math.round(Number(val) || 0).toLocaleString('pt-BR')}`;
}

function int(val) {
  return Math.round(Number(val) || 0).toLocaleString('pt-BR');
}

function num(val, digits = 1) {
  return (Number(val) || 0).toLocaleString('pt-BR', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function sanitizeFileName(name) {
  const base = String(name || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return base || 'cliente';
}

// ───────────────────────── Modelo de dados do relatório ─────────────────────────

/** Reúne tudo o que o relatório mostra, com fallback para campos que o motor pode não enviar. */
function buildReportModel(calc, lead) {
  const { inputs, sizing, generation, financial } = calc;
  const solarGeo = calc.solarGeo ?? {};
  const cabling = sizing.cabling ?? {};
  const investment = financial.investment ?? {};
  const assumptions = financial.assumptions ?? {};
  const finance = financial.finance ?? {};
  const projection = Array.isArray(financial.projection25Years) ? financial.projection25Years : [];

  const isGroupA = inputs.tariffGroup === 'A';
  const phase = inputs.phaseSpec ?? { label: 'Trifásico', minKwh: 100 };
  const roofSpec = sizing.roofTypeSpec ?? inputs.roofTypeSpec ?? { label: 'Não informada' };

  const tariffInflationPct = assumptions.tariffInflationPct ?? 6.5;
  const annualDegradationPct = assumptions.annualDegradationPct ?? 0.55;
  const soilingLossPct = assumptions.soilingLossPct ?? 7;
  const fioBSharePct = assumptions.fioBSharePct ?? 60;

  const rate = finance.annualRatePct ?? 8;
  const years = finance.years ?? 8;
  const share = finance.financedSharePct ?? 100;
  const installment = finance.monthlyInstallment ?? financial.pronampMonthlyInstallment ?? 0;

  const paybackReached = financial.paybackReached ?? (financial.paybackTotalMonths ?? 300) < 300;
  const paybackLabel = financial.paybackFormatted || (paybackReached ? '' : 'acima de 25 anos');
  const paybackYear = projection.find((p) => p.year > 0 && p.cumulativeNet >= 0)?.year ?? null;

  const annualConsumption = (generation.monthlyData ?? []).reduce((s, d) => s + (d.consumption || 0), 0);
  const coveragePct =
    generation.coveragePct ??
    (annualConsumption > 0 ? Math.round((generation.annualGeneration / annualConsumption) * 100) : null);

  const leadName = (lead?.name || '').trim() || 'Não informado';
  const locationLabel = inputs.location?.label || 'Local não informado';

  // 1. Dados do produtor e localidade
  const clientItems = [
    { label: 'Produtor / contato', value: leadName, strong: true },
    { label: 'WhatsApp', value: (lead?.whatsapp || '').trim() || 'Não informado' },
    { label: 'E-mail', value: (lead?.email || '').trim() || 'Não informado' },
    { label: 'Localidade', value: locationLabel },
    { label: 'Coordenadas', value: `${Number(inputs.lat).toFixed(5)}, ${Number(inputs.lon).toFixed(5)}` },
    { label: 'Consumo médio', value: `${int(inputs.effectiveMonthlyKwh)} kWh/mês` },
    {
      label: 'Grupo tarifário',
      value: isGroupA ? `Grupo A · demanda de ${num(inputs.contractedDemandKw, 0)} kW` : `Grupo B · padrão ${phase.label.toLowerCase()}`,
    },
    {
      label: 'Tarifa',
      value: isGroupA
        ? `Ponta R$ ${num(inputs.peakTariff, 2)} · fora ponta R$ ${num(inputs.offPeakTariff, 2)}`
        : `R$ ${num(inputs.tariff, 3)}/kWh`,
    },
    { label: 'Fatura atual estimada', value: `${money(inputs.currentMonthlyBill)}/mês` },
  ];

  // 2. Dimensionamento técnico
  const sizingItems = [
    { label: 'Potência instalada', value: `${num(sizing.installedKwp, 2)} kWp`, strong: true },
    { label: 'Módulos fotovoltaicos', value: `${int(sizing.moduleCount)} × ${inputs.moduleSpec?.powerW ?? '—'} Wp`, strong: true },
    {
      label: 'Inversor sugerido',
      value: `${num(sizing.inverter?.nominalKw, sizing.inverter?.nominalKw % 1 ? 1 : 0)} kW (FDI ${num(sizing.inverter?.fdiPercent, 1)}%)`,
      strong: true,
    },
    { label: 'Área mínima de telhado', value: `${num(sizing.roofAreaM2, 1)} m²` },
    { label: 'Peso sobre a estrutura', value: `${int(sizing.totalWeightKg)} kg (${num(sizing.weightPerM2, 1)} kg/m²)` },
    { label: 'Estrutura', value: roofSpec.label },
    { label: 'Geração média mensal', value: `${int(generation.monthlyGenerationAvg)} kWh/mês` },
    { label: 'Geração anual', value: `${int(generation.annualGeneration)} kWh/ano` },
    {
      label: 'Produtividade',
      value: solarGeo.annualSpecificYield ? `${int(solarGeo.annualSpecificYield)} kWh/kWp·ano` : '—',
    },
    {
      label: `Cabo solar CC (${cabling.cableSectionMm2 ?? 6} mm²)`,
      value: `~${int(cabling.totalCcCableM)} m · ${int(cabling.numStrings)} string(s) · queda ${num(cabling.ccVoltageDropPct, 2)}%`,
    },
    {
      label: 'Rota de cabo CA',
      value: `~${int(cabling.caCableRunM)} m (${cabling.isMeasuredOnMap ? 'medida no mapa' : 'estimada pela área'})`,
    },
    {
      label: 'Sombreamento',
      value: inputs.shadingEnabled ? `−${num(inputs.shadingLossPct, 0)}% aplicado ao rendimento` : 'Sem sombreamento (0%)',
    },
    { label: 'Fonte climática', value: solarGeo.dataSource || '—' },
    { label: 'Irradiação no plano (POA)', value: solarGeo.annualPoa ? `${num(solarGeo.annualPoa, 2)} kWh/m²·dia` : '—' },
    {
      label: 'Orientação / inclinação',
      value: `${inputs.azimuthLabel ?? `${inputs.azimuthDeg}°`} · inclinação ${num(inputs.tiltDeg, 0)}°`,
    },
  ];

  const roofLimitNote = sizing.limitedByRoof
    ? `Sistema limitado pela área do telhado: ${int(sizing.moduleCount)} de ${int(sizing.requiredModuleCount ?? sizing.moduleCount)} módulos necessários${
        coveragePct !== null ? ` (cobre cerca de ${coveragePct}% do consumo)` : ''
      }.`
    : null;

  // 3. Projeção financeira e crédito rural
  const financeItems = [
    { label: 'Economia mensal estimada', value: `${money(financial.monthlySavings)}/mês`, strong: true },
    { label: 'Economia anual (ano 1)', value: `${money(financial.annualSavings)}/ano`, strong: true },
    { label: 'Redução na fatura', value: `${num(financial.savingsPercent, 0)}%`, strong: true },
    { label: 'Investimento turnkey estimado', value: `${money(investment.mid)} (faixa de ${money(investment.min)} a ${money(investment.max)})` },
    { label: 'Retorno (payback)', value: paybackLabel || '—' },
    { label: 'Lucro líquido em 25 anos', value: money(financial.netProfit25y) },
    { label: 'Parcela Pronamp estimada', value: `${money(installment)}/mês`, strong: true },
    { label: 'Condições simuladas', value: `${num(rate, rate % 1 ? 1 : 0)}% a.a. · ${num(years, 0)} anos · ${num(share, 0)}% financiado` },
    { label: 'Nova fatura estimada', value: `${money(financial.newEstimatedBill)}/mês` },
  ];
  if (Number.isFinite(financial.irrPct) && financial.irrPct !== null) {
    financeItems.push({ label: 'TIR do projeto', value: `${num(financial.irrPct, 1)}% a.a.` });
  }
  if (Number.isFinite(financial.lcoe) && financial.lcoe > 0) {
    financeItems.push({ label: 'Custo da energia solar (LCOE)', value: `R$ ${num(financial.lcoe, 2)}/kWh` });
  }
  financeItems.push({
    label: isGroupA ? 'Demanda contratada (custo fixo)' : 'Custo de disponibilidade',
    value: isGroupA
      ? `${money(financial.availabilityCost)}/mês`
      : `${int(financial.availabilityKwh)} kWh (${money(financial.availabilityCost)}/mês)`,
  });

  const financeCallout =
    financial.monthlySavings >= installment
      ? `A economia mensal estimada (${money(financial.monthlySavings)}) supera a parcela simulada do financiamento (${money(installment)}) desde o início da operação.`
      : `Parcela simulada de ${money(installment)}/mês frente a uma economia de ${money(financial.monthlySavings)}/mês. O dossiê técnico (ART e NBR 17193:2025) acompanha a análise em banco ou cooperativa.`;

  // Fluxo de caixa: anos-chave + o ano do payback
  const yearSet = new Set([1, 2, 3, 4, 5, 10, 15, 20, 25]);
  if (paybackYear) yearSet.add(paybackYear);
  const cashflowRows = [...yearSet]
    .sort((a, b) => a - b)
    .map((year) => projection.find((p) => p.year === year))
    .filter(Boolean)
    .map((p) => ({
      year: p.year,
      generationKwh:
        p.generationKwh ?? Math.round(generation.annualGeneration * Math.pow(1 - annualDegradationPct / 100, p.year - 1)),
      annualSavings: p.annualSavings,
      cumulativeNet: p.cumulativeNet,
      isPayback: p.year === paybackYear,
    }));

  const summaryItems = [
    { label: 'Economia bruta acumulada', value: money(financial.totalGrossSavings25y) },
    { label: 'Lucro líquido', value: money(financial.netProfit25y) },
  ];
  if (Number.isFinite(financial.irrPct) && financial.irrPct !== null) {
    summaryItems.push({ label: 'TIR do projeto', value: `${num(financial.irrPct, 1)}% a.a.` });
  }
  if (Number.isFinite(financial.lcoe) && financial.lcoe > 0) {
    summaryItems.push({
      label: 'Custo da energia solar (LCOE)',
      value: `R$ ${num(financial.lcoe, 2)}/kWh (tarifa R$ ${num(inputs.tariff, 2)})`,
    });
  }
  if (Number.isFinite(financial.co2AvoidedTons25y)) {
    summaryItems.push({ label: 'CO2 evitado', value: `${num(financial.co2AvoidedTons25y, 1)} t` });
  }

  const bullets = [
    'Conformidade rigorosa com a ABNT NBR 16690 (lado CC), NBR 16612 (cabos XLPE UV/LSZH) e NBR 17193:2025 (AFCI + RSD).',
    'Emissão de ART por Engenheiro Eletricista habilitado: preserva a validade de seguros rurais e libera crédito.',
    'Dossiê técnico completo para aprovação de financiamento de até 100% via Pronamp (Sicredi, Banco do Brasil).',
    inputs.includeSelfCleaning
      ? `Kit Autolimpante Integrado INCLUÍDO: evita até ${money(financial.dustLossAvoidedAnnualR)}/ano de perda por poeira rural.`
      : 'Kit Autolimpante opcional disponível para manter a geração máxima sob poeira intensa no campo.',
    'Monitoramento remoto da geração pelo inversor para acompanhamento de desempenho.',
  ];

  const prPct = Math.round((inputs.basePr ?? inputs.performanceRatio ?? 0.8) * 100);
  const availabilityText = isGroupA
    ? `demanda contratada de ${num(inputs.contractedDemandKw, 0)} kW (Grupo A)`
    : `custo de disponibilidade de ${int(phase.minKwh)} kWh (padrão ${phase.label.toLowerCase()})`;
  const techNote =
    `Estimativa preliminar baseada em Performance Ratio de ${prPct}%, compensação de energia com cobrança do Fio B ` +
    `(Lei 14.300/2022, ${num(fioBSharePct, 0)}% sobre a energia injetada) e ${availabilityText}. ` +
    `A projeção de 25 anos considera inflação tarifária de ${num(tariffInflationPct, 1)}% a.a. e degradação dos módulos de ${num(annualDegradationPct, 2)}% a.a.` +
    (inputs.includeSelfCleaning ? ' ' : ` Sem o kit autolimpante, aplica-se perda de ${num(soilingLossPct, 0)}% por sujidade. `) +
    `O financiamento Pronamp é simulado a ${num(rate, rate % 1 ? 1 : 0)}% a.a. em ${num(years, 0)} anos; taxas e prazos reais dependem da instituição financeira. ` +
    'Valores finais confirmados após visita técnica presencial no raio de até 6h de Campinas-SP.';

  return {
    dateStr: new Date().toLocaleDateString('pt-BR'),
    leadName,
    locationLabel,
    kpis: [
      {
        label: 'Sistema recomendado',
        value: `${num(sizing.installedKwp, 2)} kWp`,
        sub: [`${int(sizing.moduleCount)} módulos de ${inputs.moduleSpec?.powerW ?? '—'} Wp`, `Inversor de ${num(sizing.inverter?.nominalKw, sizing.inverter?.nominalKw % 1 ? 1 : 0)} kW`],
        theme: 'ink',
      },
      {
        label: 'Economia mensal',
        value: `${money(financial.monthlySavings)}/mês`,
        sub: [`${money(financial.annualSavings)}/ano`, `−${num(financial.savingsPercent, 0)}% na fatura de energia`],
        theme: 'forest',
      },
      {
        label: 'Investimento estimado',
        value: money(investment.mid),
        sub: ['Faixa estimada (turnkey):', `${money(investment.min)} a ${money(investment.max)}`],
        theme: 'paper',
      },
      {
        label: 'Retorno (payback)',
        value: paybackLabel || '—',
        sub: ['Lucro líquido em 25 anos:', money(financial.netProfit25y)],
        theme: 'paper',
      },
    ],
    clientItems,
    sizingItems,
    roofLimitNote,
    financeItems,
    financeCallout,
    projection: projection.filter((p) => Number.isFinite(p.year) && Number.isFinite(p.cumulativeNet)),
    paybackLabel,
    monthlyData: generation.monthlyData ?? [],
    annualGeneration: generation.annualGeneration,
    annualConsumption,
    coveragePct,
    cashflowRows,
    summaryItems,
    bullets,
    techNote,
  };
}

// ───────────────────────── Blocos de layout ─────────────────────────

/** Sol estilizado da marca (disco + 8 raios). */
function drawSunMark(page, cx, cy, r) {
  page.circle(cx, cy, r, COLOR.sun);
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    page.line(cx + Math.cos(a) * (r + 2.2), cy + Math.sin(a) * (r + 2.2), cx + Math.cos(a) * (r + 5), cy + Math.sin(a) * (r + 5), {
      color: COLOR.sun,
      width: 1.3,
    });
  }
}

/** Cabeçalho principal (página 1): ocupa de y=718 até o topo. */
function drawMainHeader(page, m) {
  page.rect(0, 722, PAGE_W, 120, { fill: COLOR.ink });
  page.rect(0, 718, PAGE_W, 4, { fill: COLOR.sun });

  drawSunMark(page, 51, 797, 6.5);
  page.text('AgroSol Engenharia', 68, 790.5, { size: 19, bold: true, color: COLOR.white });
  page.text('Engenharia fotovoltaica turnkey para o agronegócio · SP e Sul de Minas', 68, 775.5, {
    size: 8.8,
    color: COLOR.mutedOnDark,
  });

  page.text('ESTUDO PRELIMINAR', RIGHT, 801, { size: 7.2, bold: true, color: COLOR.sun, align: 'right', tracking: 0.9 });
  page.text('Dimensionamento on-grid', RIGHT, 788, { size: 10, bold: true, color: COLOR.white, align: 'right' });
  page.text(`Emitido em ${m.dateStr}`, RIGHT, 775.5, { size: 8.5, color: COLOR.mutedOnDark, align: 'right' });

  page.line(MARGIN, 763, RIGHT, 763, { color: '#21382B', width: 0.6 });
  page.text('Estudo preliminar de dimensionamento fotovoltaico on-grid', MARGIN, 746, {
    size: 12.5,
    bold: true,
    color: COLOR.white,
  });
  page.text(`Preparado para ${m.leadName} · ${m.locationLabel}`, MARGIN, 732, {
    size: 8.8,
    color: COLOR.mutedOnDark,
    maxWidth: CONTENT_W,
    minSize: 7.5,
  });
}

/** Cabeçalho compacto (página 2). */
function drawCompactHeader(page, m) {
  page.rect(0, 804, PAGE_W, 38, { fill: COLOR.ink });
  page.rect(0, 801, PAGE_W, 3, { fill: COLOR.sun });
  drawSunMark(page, 48.5, 823, 4.2);
  page.text('AgroSol Engenharia', 61, 819.5, { size: 11, bold: true, color: COLOR.white });
  page.text(`Estudo preliminar · ${m.leadName}`, RIGHT, 819.5, {
    size: 8.5,
    color: COLOR.mutedOnDark,
    align: 'right',
    maxWidth: 320,
    minSize: 7.5,
  });
}

function drawFooter(page, pageNumber, pageCount) {
  page.line(MARGIN, 50, RIGHT, 50, { color: COLOR.line, width: 0.6 });
  page.text('AgroSol Engenharia · Engenharia fotovoltaica aplicada ao agronegócio', MARGIN, 38, { size: 7.5, color: COLOR.text3 });
  page.text('Estudo preliminar — valores sujeitos a confirmação em visita técnica presencial.', MARGIN, 28, {
    size: 7,
    color: COLOR.text3,
  });
  page.text(`Página ${pageNumber} de ${pageCount}`, RIGHT, 38, { size: 7.5, bold: true, color: COLOR.text2, align: 'right' });
}

/** Quatro cartões de indicadores. `top` é a borda superior; retorna a borda inferior. */
function drawKpiCards(page, kpis, top) {
  const gap = 9;
  const cardW = (CONTENT_W - gap * (kpis.length - 1)) / kpis.length;
  const cardH = 64;
  const themes = {
    ink: { fill: COLOR.ink, label: COLOR.mutedOnDark, value: COLOR.sun, sub: '#D5DED7' },
    forest: { fill: COLOR.forest, label: '#B9D3C4', value: COLOR.white, sub: '#D9E8DF' },
    paper: { fill: COLOR.paper, label: COLOR.text3, value: COLOR.text, sub: COLOR.text2 },
  };

  kpis.forEach((kpi, i) => {
    const t = themes[kpi.theme] || themes.paper;
    const x = MARGIN + i * (cardW + gap);
    const innerW = cardW - 20;
    page.rect(x, top - cardH, cardW, cardH, { fill: t.fill, radius: 6 });
    page.text(kpi.label.toUpperCase(), x + 10, top - 15, { size: 6.4, bold: true, color: t.label, tracking: 0.5, maxWidth: innerW });
    page.text(kpi.value, x + 10, top - 34, { size: 15, bold: true, color: t.value, maxWidth: innerW, minSize: 9 });
    kpi.sub
      .slice(0, 2)
      .forEach((ln, li) => page.text(ln, x + 10, top - 47 - li * 9, { size: 7.4, color: t.sub, maxWidth: innerW, minSize: 6.2 }));
  });
  return top - cardH;
}

/** Título de seção numerado. `y` é a linha de base do título; retorna o y inicial do conteúdo. */
function drawSectionHeading(page, number, title, y) {
  page.rect(MARGIN, y - 3.5, 14, 14, { fill: COLOR.sun, radius: 3 });
  page.text(String(number), MARGIN + 7, y + 0.6, { size: 8.5, bold: true, color: COLOR.ink, align: 'center' });
  page.text(title, MARGIN + 21, y, { size: 11.5, bold: true, color: COLOR.ink });
  page.line(MARGIN, y - 10, RIGHT, y - 10, { color: COLOR.line, width: 0.6 });
  return y - 25;
}

/**
 * Grade de pares rótulo/valor em colunas. `y` é a linha de base do primeiro rótulo.
 * Valores longos quebram dentro da coluna. Retorna o y do próximo bloco.
 */
function drawKeyValueGrid(page, items, y, columns = 3, { x = MARGIN, width = CONTENT_W, gap = 14, rowGap = 7, maxCellLines = 2 } = {}) {
  const colW = (width - gap * (columns - 1)) / columns;
  const valueSize = 9.4;
  const lineH = 11;
  let cursor = y;

  // Limita cada célula a `maxCellLines` linhas; o excedente é cortado com reticências
  const fitCell = (it) => {
    const bold = Boolean(it.strong);
    const lines = wrapText(it.value, colW, valueSize, bold);
    if (lines.length <= maxCellLines) return lines;
    const kept = lines.slice(0, maxCellLines - 1);
    kept.push(truncateText(lines.slice(maxCellLines - 1).join(' '), colW, valueSize, bold));
    return kept;
  };

  for (let i = 0; i < items.length; i += columns) {
    const row = items.slice(i, i + columns);
    const wrapped = row.map(fitCell);
    const maxLines = Math.max(...wrapped.map((lines) => lines.length));

    row.forEach((it, c) => {
      const cx = x + c * (colW + gap);
      page.text(it.label.toUpperCase(), cx, cursor, { size: 6.3, bold: true, color: COLOR.text3, tracking: 0.45, maxWidth: colW });
      wrapped[c].forEach((ln, li) =>
        page.text(ln, cx, cursor - 11 - li * lineH, { size: valueSize, bold: Boolean(it.strong), color: COLOR.text })
      );
    });
    cursor -= 11 + maxLines * lineH + rowGap;
  }
  return cursor;
}

function calloutHeight(message) {
  return wrapText(message, CONTENT_W - 28, 9).length * 12 + 13;
}

/** Caixa de destaque com barra lateral. `top` é a borda superior; retorna a borda inferior. */
function drawCallout(page, message, top) {
  const size = 9;
  const leading = 12;
  const lines = wrapText(message, CONTENT_W - 28, size);
  const h = calloutHeight(message);
  page.rect(MARGIN, top - h, CONTENT_W, h, { fill: COLOR.sunTint, radius: 4 });
  page.rect(MARGIN, top - h, 3.5, h, { fill: COLOR.sunDeep });
  lines.forEach((ln, i) => page.text(ln, MARGIN + 14, top - 15.5 - i * leading, { size, color: COLOR.text }));
  return top - h;
}

/** Escala "redonda" para o eixo Y (0, passo, 2×passo…). */
function niceScale(maxValue, targetTicks = 4) {
  const rough = Math.max(1, maxValue) / targetTicks;
  const pow = Math.pow(10, Math.floor(Math.log10(rough)));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * pow).find((s) => s >= rough) || 10 * pow;
  return { step, max: Math.ceil(Math.max(1, maxValue) / step) * step };
}

/** Legenda do gráfico alinhada à direita, na linha do título da seção. */
function drawChartLegend(page, y) {
  const entries = [
    { label: 'Geração solar', color: COLOR.generation },
    { label: 'Consumo', color: COLOR.consumption },
  ];
  let xRight = RIGHT;
  entries.forEach((e) => {
    const w = page.text(e.label, xRight, y, { size: 8, color: COLOR.text2, align: 'right' });
    page.rect(xRight - w - 11, y - 0.6, 7, 7, { fill: e.color, radius: 1.5 });
    xRight -= w + 25;
  });
}

/**
 * Gráfico de barras agrupadas Consumo × Geração (Jan–Dez).
 * `top` é o topo da área de plotagem; retorna a linha de base do texto de resumo abaixo do gráfico.
 */
function drawGenerationChart(page, m, top) {
  const data = m.monthlyData;
  const plotH = 128;
  const bottom = top - plotH;
  const x0 = MARGIN + 42;
  const plotW = RIGHT - x0;
  if (data.length === 0) return bottom;

  const dataMax = Math.max(...data.map((d) => Math.max(d.consumption || 0, d.generation || 0)));
  const { step, max } = niceScale(dataMax * 1.04);
  const yOf = (v) => bottom + (v / max) * plotH;

  // Grade horizontal e rótulos do eixo
  for (let v = 0; v <= max + 1e-6; v += step) {
    const y = yOf(v);
    const isBase = v === 0;
    page.line(x0, y, RIGHT, y, { color: isBase ? COLOR.text3 : COLOR.line, width: isBase ? 0.8 : 0.5 });
    page.text(int(v), x0 - 6, y - 2.6, { size: 7.4, color: COLOR.text3, align: 'right' });
  }

  // Barras: consumo à esquerda, geração à direita, com 2 pt de respiro entre elas
  const slotW = plotW / data.length;
  const barW = 11;
  const drawBar = (x, value, color) => {
    const h = Math.max(0, (value / max) * plotH);
    if (h <= 0.5) return;
    page.rect(x, bottom, barW, h, { fill: color, radius: Math.min(2, h / 2) });
    if (h > 4) page.rect(x, bottom, barW, h - 2, { fill: color }); // base reta, topo arredondado
  };

  data.forEach((d, i) => {
    const cx = x0 + i * slotW + slotW / 2;
    drawBar(cx - barW - 1, d.consumption || 0, COLOR.consumption);
    drawBar(cx + 1, d.generation || 0, COLOR.generation);
    page.text(d.month, cx, bottom - 11.5, { size: 7.6, color: COLOR.text2, align: 'center' });
  });

  const summary =
    `Geração anual estimada: ${int(m.annualGeneration)} kWh · Consumo anual: ${int(m.annualConsumption)} kWh` +
    (m.coveragePct !== null ? ` · Cobertura do consumo: ${num(m.coveragePct, 0)}%` : '');
  page.text(summary, MARGIN, bottom - 28, { size: 8.2, color: COLOR.text2, maxWidth: CONTENT_W });
  return bottom - 28;
}

/** Tabela de fluxo de caixa. `top` é a borda superior; retorna a borda inferior. */
function drawCashflowTable(page, rows, top, { x = MARGIN, width = TABLE_W } = {}) {
  const headH = 17;
  const rowH = 14.5;
  // Colunas numéricas alinhadas à direita, com folga para os títulos não se tocarem
  const colYear = x + 9;
  const colGen = x + 140;
  const colSav = x + 226;
  const colNet = x + width - 9;

  page.rect(x, top - headH, width, headH, { fill: COLOR.ink, radius: 3 });
  page.rect(x, top - headH, width, headH - 3, { fill: COLOR.ink });
  const headY = top - headH + 5.6;
  const headStyle = { size: 6.6, bold: true, color: COLOR.white, tracking: 0.35 };
  page.text('ANO', colYear, headY, headStyle);
  page.text('GERAÇÃO (KWH)', colGen, headY, { ...headStyle, align: 'right' });
  page.text('ECONOMIA NO ANO', colSav, headY, { ...headStyle, align: 'right' });
  page.text('SALDO ACUMULADO', colNet, headY, { ...headStyle, align: 'right' });

  rows.forEach((row, i) => {
    const rowTop = top - headH - i * rowH;
    const baseY = rowTop - rowH + 4.4;
    if (row.isPayback) page.rect(x, rowTop - rowH, width, rowH, { fill: COLOR.sunTint });
    else if (i % 2 === 1) page.rect(x, rowTop - rowH, width, rowH, { fill: COLOR.paperSoft });

    const yearW = page.text(`Ano ${row.year}`, colYear, baseY, { size: 8.4, bold: row.isPayback, color: COLOR.text });
    if (row.isPayback) {
      page.text('payback', colYear + yearW + 5, baseY, { size: 7, bold: true, color: COLOR.sunDeep });
    }
    page.text(int(row.generationKwh), colGen, baseY, { size: 8.4, color: COLOR.text2, align: 'right' });
    page.text(money(row.annualSavings), colSav, baseY, { size: 8.4, color: COLOR.text2, align: 'right' });
    page.text(
      row.cumulativeNet < 0 ? `−${money(Math.abs(row.cumulativeNet))}` : money(row.cumulativeNet),
      colNet,
      baseY,
      { size: 8.4, bold: true, color: row.cumulativeNet < 0 ? COLOR.negative : COLOR.forest2, align: 'right' }
    );
  });

  const bottom = top - headH - rows.length * rowH;
  page.line(x, bottom, x + width, bottom, { color: COLOR.line, width: 0.6 });
  return bottom;
}

/** Cartão-resumo "Resultado em 25 anos" ao lado da tabela. */
function drawSummaryCard(page, items, top, bottom, { x = MARGIN + TABLE_W + 13, width = CONTENT_W - TABLE_W - 13 } = {}) {
  page.rect(x, bottom, width, top - bottom, { fill: COLOR.paper, radius: 6 });
  page.text('Resultado em 25 anos', x + 12, top - 17, { size: 10, bold: true, color: COLOR.ink });
  const innerW = width - 24;
  const available = top - 30 - bottom - 6;
  const advance = Math.min(27, available / Math.max(1, items.length));

  items.forEach((it, i) => {
    const y = top - 36 - i * advance;
    page.text(it.label.toUpperCase(), x + 12, y, { size: 6.2, bold: true, color: COLOR.text3, tracking: 0.4, maxWidth: innerW });
    page.text(it.value, x + 12, y - 11.5, { size: 10.5, bold: true, color: COLOR.text, maxWidth: innerW, minSize: 7.5 });
  });
}

function moneyShort(val) {
  const abs = Math.abs(val);
  const sign = val < 0 ? '−' : '';
  if (abs >= 1_000_000) return `${sign}R$ ${num(abs / 1_000_000, 1)} mi`;
  if (abs >= 1_000) return `${sign}R$ ${Math.round(abs / 1_000)} mil`;
  return `${sign}R$ ${Math.round(abs)}`;
}

/**
 * Curva do saldo acumulado em 25 anos (área negativa em tom quente, positiva em verde, marco do payback).
 * `top` é a linha de base da legenda; `plotH` é a altura da área de plotagem. Retorna o y abaixo do gráfico.
 */
function drawPaybackCurve(page, m, top, plotH) {
  const pts = m.projection;
  const plotTop = top - 10;
  const bottom = plotTop - plotH;
  const x0 = MARGIN + 46;
  const plotW = RIGHT - x0;

  const values = pts.map((p) => p.cumulativeNet);
  const minV = Math.min(0, ...values);
  const maxV = Math.max(0, ...values);
  const range = maxV - minV || 1;
  const lastYear = pts[pts.length - 1].year || 25;
  const xOf = (year) => x0 + (year / lastYear) * plotW;
  const yOf = (v) => bottom + ((v - minV) / range) * plotH;
  const zeroY = yOf(0);

  page.text('Saldo acumulado do investimento (R$)', MARGIN, top, { size: 8.2, bold: true, color: COLOR.text2 });

  // Áreas: divide a curva no ponto em que o saldo cruza o zero
  const curve = pts.map((p) => [xOf(p.year), yOf(p.cumulativeNet)]);
  const crossIdx = pts.findIndex((p, i) => i > 0 && pts[i - 1].cumulativeNet < 0 && p.cumulativeNet >= 0);
  let crossX = null;
  if (crossIdx > 0) {
    const a = pts[crossIdx - 1];
    const b = pts[crossIdx];
    const t = -a.cumulativeNet / (b.cumulativeNet - a.cumulativeNet || 1);
    crossX = xOf(a.year + t * (b.year - a.year));
    page.path([[curve[0][0], zeroY], ...curve.slice(0, crossIdx), [crossX, zeroY]], { fill: '#F8E1DA' });
    page.path([[crossX, zeroY], ...curve.slice(crossIdx), [curve[curve.length - 1][0], zeroY]], { fill: '#DDEFE5' });
  } else {
    const allNegative = values.every((v) => v <= 0);
    page.path([[curve[0][0], zeroY], ...curve, [curve[curve.length - 1][0], zeroY]], { fill: allNegative ? '#F8E1DA' : '#DDEFE5' });
  }

  // Eixo: mínimo, zero e máximo (omite o rótulo do mínimo se colar no zero)
  [minV, 0, maxV].forEach((v) => {
    const y = yOf(v);
    const isZero = v === 0;
    if (!isZero && Math.abs(y - zeroY) < 9) return;
    page.line(x0, y, RIGHT, y, isZero ? { color: COLOR.sunDeep, width: 0.8, dash: [3, 2] } : { color: COLOR.line, width: 0.5 });
    page.text(moneyShort(v), x0 - 6, y - 2.6, { size: 7.2, color: isZero ? COLOR.sunDeep : COLOR.text3, align: 'right' });
  });

  page.path(curve, { stroke: COLOR.forest2, lineWidth: 1.5 });

  for (let year = 0; year <= lastYear; year += 5) {
    page.text(`Ano ${year}`, xOf(year), bottom - 11, {
      size: 7.4,
      color: COLOR.text2,
      align: year === 0 ? 'left' : year === lastYear ? 'right' : 'center',
    });
  }

  if (crossX !== null) {
    page.circle(crossX, zeroY, 3.6, COLOR.white);
    page.circle(crossX, zeroY, 2.5, COLOR.sunDeep);

    // Rótulo do payback: flutua logo acima da curva (que só sobe depois do cruzamento), sem ser riscado por ela
    const curveYAt = (x) => {
      for (let i = 1; i < curve.length; i++) {
        if (x <= curve[i][0]) {
          const [ax, ay] = curve[i - 1];
          const [bx, by] = curve[i];
          return ay + ((x - ax) / (bx - ax || 1)) * (by - ay);
        }
      }
      return curve[curve.length - 1][1];
    };
    const label = `Payback: ${m.paybackLabel}`;
    const labelW = measureText(label, 7.6, true);
    const labelX = Math.min(crossX + 7, RIGHT - labelW);
    const labelY = Math.min(plotTop - 7, Math.max(zeroY + 6, curveYAt(labelX + labelW) + 5));
    page.text(label, labelX, labelY, { size: 7.6, bold: true, color: COLOR.sunDeep });
  }
  return bottom - 11;
}

const BULLET_SIZE = 9;
const BULLET_LEADING = 12;
const BULLET_GAP = 4.5;

function bulletsHeight(bullets) {
  return bullets.reduce((h, item) => h + wrapText(item, CONTENT_W - 14, BULLET_SIZE).length * BULLET_LEADING + BULLET_GAP, 0);
}

/** Lista com marcadores. `y` é a linha de base do primeiro item; retorna o y seguinte. */
function drawBullets(page, bullets, y) {
  let cursor = y;
  bullets.forEach((item) => {
    page.circle(MARGIN + 3.5, cursor + 3, 1.7, COLOR.sunDeep);
    const lines = wrapText(item, CONTENT_W - 14, BULLET_SIZE);
    lines.forEach((ln, i) => page.text(ln, MARGIN + 13, cursor - i * BULLET_LEADING, { size: BULLET_SIZE, color: COLOR.text }));
    cursor -= lines.length * BULLET_LEADING + BULLET_GAP;
  });
  return cursor;
}

function techNoteHeight(note) {
  return 28 + wrapText(note, CONTENT_W - 24, 8).length * 10.6 + 4;
}

/** Caixa da nota técnica. `top` é a borda superior; retorna a borda inferior. */
function drawTechNote(page, note, top) {
  const size = 8;
  const leading = 10.6;
  const lines = wrapText(note, CONTENT_W - 24, size);
  const h = techNoteHeight(note);
  page.rect(MARGIN, top - h, CONTENT_W, h, { fill: COLOR.paper, radius: 5 });
  page.text('NOTA TÉCNICA', MARGIN + 12, top - 15, { size: 6.5, bold: true, color: COLOR.sunDeep, tracking: 0.7 });
  lines.forEach((ln, i) => page.text(ln, MARGIN + 12, top - 28.5 - i * leading, { size, color: COLOR.text2 }));
  return top - h;
}

// ───────────────────────── Páginas ─────────────────────────

/**
 * Monta a página 1 com um espaçamento dado e informa onde o conteúdo terminou (`endY`),
 * para que `renderPage1` possa redistribuir o espaço que sobrar.
 */
function composePage1(m, spacing) {
  const page = new PdfPage();
  drawMainHeader(page, m);

  let y = drawKpiCards(page, m.kpis, 702);
  const grid = { rowGap: spacing.row };

  y = drawSectionHeading(page, 1, 'Dados do produtor e localidade', y - 24);
  y = drawKeyValueGrid(page, m.clientItems, y, 3, grid);

  y = drawSectionHeading(page, 2, 'Dimensionamento técnico do sistema', y - spacing.section);
  y = drawKeyValueGrid(page, m.sizingItems, y, 3, grid);
  if (m.roofLimitNote) {
    y = page.paragraph(m.roofLimitNote, MARGIN, y + 4, CONTENT_W, { size: 8.6, bold: true, color: COLOR.sunDeep }) - 6;
  }

  y = drawSectionHeading(page, 3, 'Projeção financeira e crédito rural (Pronamp)', y - spacing.section);
  y = drawKeyValueGrid(page, m.financeItems, y, 3, grid);

  // O destaque final só entra se couber acima do rodapé
  let endY = y + spacing.row + 11;
  const calloutTop = y + 6 - (spacing.section - 9) * 0.3;
  if (calloutTop - calloutHeight(m.financeCallout) >= CONTENT_FLOOR) {
    endY = drawCallout(page, m.financeCallout, calloutTop);
  }

  drawFooter(page, 1, 2);
  return { page, endY };
}

function renderPage1(m) {
  const compact = composePage1(m, { row: 7, section: 9 });
  const extra = compact.endY - (CONTENT_FLOOR + 12);
  if (extra <= 6) return compact.page;

  // Sobrou espaço: distribui entre as linhas das grades e os intervalos entre seções
  const rowCount = [m.clientItems, m.sizingItems, m.financeItems].reduce((sum, items) => sum + Math.ceil(items.length / 3), 0);
  const row = 7 + Math.min(4.5, (extra * 0.55) / rowCount);
  const section = 9 + Math.min(14, (extra * 0.45) / 2.3);
  return composePage1(m, { row, section }).page;
}

function renderPage2(m) {
  const page = new PdfPage();
  drawCompactHeader(page, m);

  let y = drawSectionHeading(page, 4, 'Consumo × geração mensal (kWh)', 774);
  drawChartLegend(page, 774);
  y = drawGenerationChart(page, m, y + 8);

  y = drawSectionHeading(page, 5, 'Fluxo de caixa em 25 anos', y - 27);
  const tableTop = y + 9;
  const tableBottom = drawCashflowTable(page, m.cashflowRows, tableTop);
  drawSummaryCard(page, m.summaryItems, tableTop, tableBottom);
  y = tableBottom;

  // Curva do saldo acumulado: usa a altura que sobrar depois de reservar bullets + nota técnica
  const reservedBelow = 27 + 23 + bulletsHeight(m.bullets) + techNoteHeight(m.techNote) + 6;
  const curveTop = y - 20;
  const plotH = Math.min(92, curveTop - 10 - 11 - 6 - CONTENT_FLOOR - reservedBelow);
  if (m.projection.length > 2 && plotH >= 46) {
    y = drawPaybackCurve(page, m, curveTop, plotH);
  }

  y = drawSectionHeading(page, 6, 'Padrão de engenharia e segurança AgroSol', y - 27);
  y = drawBullets(page, m.bullets, y + 2);

  drawTechNote(page, m.techNote, y + 2);

  drawFooter(page, 2, 2);
  return page;
}

// ───────────────────────── Montagem do arquivo PDF ─────────────────────────

/** Data no formato PDF: D:AAAAMMDDHHmmSS */
function pdfDate(date) {
  const p = (v) => String(v).padStart(2, '0');
  return `D:${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

/** Texto para o dicionário /Info: só Latin-1 "puro" (PDFDocEncoding difere do CP1252 na faixa 0x80–0x9F). */
function infoString(str) {
  const safe = toCp1252(str).replace(/[\x80-\x9f]/g, '-');
  return escapeLiteral(safe);
}

/**
 * Junta os fluxos de conteúdo em um PDF 1.4 válido e devolve os bytes.
 * Objetos: 1 Catálogo, 2 Páginas, 3 F1, 4 F2, depois (Página, Conteúdo) por página e, por fim, Info.
 */
function assemblePdf(streams, title) {
  const pageCount = streams.length;
  const pageObjId = (i) => 5 + i * 2;
  const contentObjId = (i) => 6 + i * 2;
  const infoObjId = 5 + pageCount * 2;

  const bodies = [];
  bodies[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  bodies[2] = `<< /Type /Pages /Kids [${streams.map((_, i) => `${pageObjId(i)} 0 R`).join(' ')}] /Count ${pageCount} >>`;
  bodies[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  bodies[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  streams.forEach((stream, i) => {
    bodies[pageObjId(i)] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
      `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjId(i)} 0 R >>`;
    // Cada caractere do fluxo é um byte (0..255), então .length já é o tamanho em bytes
    bodies[contentObjId(i)] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  bodies[infoObjId] =
    `<< /Title (${infoString(title)}) /Author (AgroSol Engenharia) /Creator (Simulador AgroSol) ` +
    `/Producer (AgroSol PDF) /CreationDate (${pdfDate(new Date())}) >>`;

  // Cabeçalho + comentário binário (sinaliza aos leitores que o arquivo contém bytes > 127)
  let pdf = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets = [];
  for (let id = 1; id <= infoObjId; id++) {
    offsets[id] = pdf.length;
    pdf += `${id} 0 obj\n${bodies[id]}\nendobj\n`;
  }

  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${infoObjId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= infoObjId; id++) {
    pdf += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${infoObjId + 1} /Root 1 0 R /Info ${infoObjId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  const bytes = new Uint8Array(pdf.length);
  for (let i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i) & 0xff;
  return bytes;
}

// ───────────────────────── API pública ─────────────────────────

/**
 * Gera o PDF do estudo preliminar e devolve os bytes (não usa DOM — pode rodar em Node para testes).
 */
export function buildSimulationPdfBytes(calc, lead) {
  const model = buildReportModel(calc, lead || {});
  const streams = [renderPage1(model), renderPage2(model)].map((page) => page.toStream());
  return assemblePdf(streams, `Estudo preliminar AgroSol - ${model.leadName}`);
}

/**
 * Gera o PDF e inicia o download no navegador.
 */
export function downloadSimulationPdf(calc, lead) {
  const bytes = buildSimulationPdfBytes(calc, lead);
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `simulacao-agrosol-${sanitizeFileName(lead?.name)}.pdf`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
