// Testes da lógica pura do simulador (sem navegador): node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';

import { rectFromThreePoints, distanceMeters, localMetersToLatLng, polygonEdges } from '../Solar/src/utils/roofGeometry.js';
import {
  hourlyGenerationShape,
  loadShape,
  simultaneityFromShapes,
  clampSimultaneity,
  maskFromHours,
  hoursFromMask,
  sanitizeUsageMask,
  sanitizeUsageShare,
  describeMask,
  USAGE_EXAMPLES,
} from '../Solar/src/utils/usageProfile.js';
import { photonFeatureToItem, nominatimResultToItem, ufFromStateName } from '../Solar/src/utils/geocode.js';
import { calculateSolarSystem } from '../Solar/src/engine/solarEngine.js';

const CAMPINAS = { lat: -22.9056, lon: -47.0608 };
const at = (xM, yM) => {
  const [lat, lon] = localMetersToLatLng(xM, yM, CAMPINAS.lat, CAMPINAS.lon);
  return { lat, lon };
};
const near = (actual, expected, tol, msg) => assert.ok(Math.abs(actual - expected) <= tol, `${msg || ''} esperado ${expected} ± ${tol}, veio ${actual}`);

/* ---------- Telhado em 3 cliques ---------- */
test('retângulo: lado de 20 m, largura de 8 m, área de 160 m²', () => {
  const rect = rectFromThreePoints(at(0, 0), at(20, 0), at(13, 8));
  near(rect.sideM, 20, 0.02);
  near(rect.widthM, 8, 0.02);
  near(rect.areaM2, 160, 0.4);
  assert.equal(rect.points.length, 4);
  // lados opostos iguais e diagonais iguais (ângulos retos)
  const [a, b, c, d] = rect.points;
  near(distanceMeters(b, c), 8, 0.15);
  near(distanceMeters(d, a), 8, 0.15);
  near(distanceMeters(c, d), 20, 0.15);
  near(distanceMeters(a, c), distanceMeters(b, d), 0.2, 'diagonais');
});

test('retângulo: girado 30° mantém as medidas', () => {
  const ang = (30 * Math.PI) / 180;
  const a = at(0, 0);
  const b = at(24 * Math.cos(ang), 24 * Math.sin(ang));
  // ponto a 10 m da reta a–b, do lado esquerdo
  const p = at(-10 * Math.sin(ang) + 5 * Math.cos(ang), 10 * Math.cos(ang) + 5 * Math.sin(ang));
  const rect = rectFromThreePoints(a, b, p);
  near(rect.sideM, 24, 0.02);
  near(rect.widthM, 10, 0.02);
  near(rect.areaM2, 240, 0.6);
});

test('retângulo: o terceiro ponto decide o lado e pontos iguais são recusados', () => {
  const up = rectFromThreePoints(at(0, 0), at(10, 0), at(5, 6));
  const down = rectFromThreePoints(at(0, 0), at(10, 0), at(5, -6));
  assert.ok(up.points[2].lat > CAMPINAS.lat);
  assert.ok(down.points[2].lat < CAMPINAS.lat);
  near(up.areaM2, down.areaM2, 0.01);
  assert.equal(rectFromThreePoints(at(0, 0), at(0, 0), at(5, 5)), null);
});

test('lados do polígono: comprimentos e quantidade', () => {
  const rect = rectFromThreePoints(at(0, 0), at(12, 0), at(0, 5));
  const edges = polygonEdges(rect.points);
  assert.equal(edges.length, 4);
  near(edges[0].lengthM, 12, 0.05);
  near(edges[1].lengthM, 5, 0.1);
  assert.equal(polygonEdges(rect.points.slice(0, 2)).length, 1);
});

/* ---------- O que liga e quando ---------- */
const calc = calculateSolarSystem({ inputMode: 'bill', monthlyBill: 2455, ...CAMPINAS, tiltDeg: 23, azimuthDeg: 0 });
const monthlyGhi = calc.generation.monthlyData.map((d) => d.ghi);
const monthlyWeights = calc.generation.monthlyData.map((d) => d.generation);
const shapeFor = (azimuthDeg, tiltDeg = 23) => hourlyGenerationShape({ ...CAMPINAS, tiltDeg, azimuthDeg, monthlyGhi, monthlyWeights });
const centroid = (shape) => shape.reduce((s, v, h) => s + v * (h + 0.5), 0);

test('curva de geração: soma 1, zero à noite, pico perto do meio-dia', () => {
  const shape = shapeFor(0);
  near(shape.reduce((s, v) => s + v, 0), 1, 1e-9);
  for (const h of [0, 1, 2, 3, 4, 20, 21, 22, 23]) assert.equal(shape[h], 0, `hora ${h}`);
  const peak = shape.indexOf(Math.max(...shape));
  assert.ok(peak === 11 || peak === 12, `pico às ${peak}h`);
  near(centroid(shape), 12.1, 0.35, 'centro da curva');
});

test('curva de geração: telhado a leste rende mais de manhã, a oeste mais à tarde', () => {
  const east = centroid(shapeFor(90));
  const north = centroid(shapeFor(0));
  const west = centroid(shapeFor(270));
  assert.ok(east < north - 0.2, `leste ${east} < norte ${north}`);
  assert.ok(west > north + 0.2, `oeste ${west} > norte ${north}`);
});

test('perfil de consumo: soma 1 e respeita a parcela dos horários marcados', () => {
  const mask = maskFromHours([8, 9, 10, 11]);
  const shape = loadShape(mask, 70);
  near(shape.reduce((s, v) => s + v, 0), 1, 1e-9);
  near(shape[8] + shape[9] + shape[10] + shape[11], 0.7 + (0.3 * 4) / 24, 1e-9);
  near(shape[0], 0.3 / 24, 1e-9);
  // todas as horas marcadas = consumo uniforme
  const flat = loadShape(maskFromHours(Array.from({ length: 24 }, (_, h) => h)), 90);
  near(flat[3], 1 / 24, 1e-9);
});

test('simultaneidade: definição do motor e ordem esperada entre rotinas', () => {
  const genShape = shapeFor(0);
  const dailyGenKwh = (calc.generation.monthlyGenerationAvg * 12) / 365;
  const dailyLoadKwh = (calc.inputs.effectiveMonthlyKwh * 12) / 365;
  const ratioOf = (id, share = 70) => {
    const ex = USAGE_EXAMPLES.find((e) => e.id === id);
    return simultaneityFromShapes({ genShape, loadShape: loadShape(maskFromHours(ex.hours), share), dailyGenKwh, dailyLoadKwh });
  };

  const comercial = ratioOf('comercial');
  const ordenha = ratioOf('ordenha');
  const irrigacao = ratioOf('irrigacao');
  const continuo = ratioOf('continuo');

  // usado na hora nunca passa da geração nem do consumo de cada hora
  comercial.selfKwh.forEach((v, h) => {
    assert.ok(v <= comercial.genKwh[h] + 1e-9 && v <= comercial.loadKwh[h] + 1e-9);
  });
  near(comercial.ratio, comercial.selfKwh.reduce((s, v) => s + v, 0) / comercial.genKwh.reduce((s, v) => s + v, 0), 1e-9);

  assert.ok(comercial.ratio > continuo.ratio, 'comercial > contínuo');
  assert.ok(continuo.ratio > ordenha.ratio, 'contínuo > ordenha');
  assert.ok(ordenha.ratio > irrigacao.ratio, 'ordenha > irrigação');
  assert.ok(irrigacao.ratio < 0.2, `irrigação noturna usa pouco na hora (${irrigacao.ratio})`);
  assert.ok(comercial.ratio > 0.6 && comercial.ratio <= 1, `comercial ${comercial.ratio}`);

  // concentrar mais consumo à noite reduz o fator
  assert.ok(ratioOf('irrigacao', 90).ratio < ratioOf('irrigacao', 50).ratio);
});

test('simultaneidade: faixa aceita pelo simulador', () => {
  assert.equal(clampSimultaneity(0.03), 0.2);
  assert.equal(clampSimultaneity(0.97), 0.85);
  assert.equal(clampSimultaneity(0.4349), 0.43);
});

test('horários: máscara, validação e descrição', () => {
  const mask = maskFromHours([5, 6, 7, 15, 16, 17]);
  assert.deepEqual(hoursFromMask(mask).map((v, h) => (v ? h : -1)).filter((h) => h >= 0), [5, 6, 7, 15, 16, 17]);
  assert.equal(describeMask(mask), '5h–8h e 15h–18h');
  assert.equal(describeMask(maskFromHours([21, 22, 23, 0, 1, 2, 3, 4])), '21h–5h');
  assert.equal(describeMask(maskFromHours([18, 19, 20, 21, 22, 23])), '18h–24h');
  assert.equal(describeMask(0xffffff), 'o dia todo');
  assert.equal(sanitizeUsageMask(null), null);
  assert.equal(sanitizeUsageMask('abc'), null);
  assert.equal(sanitizeUsageMask(0), null);
  assert.equal(sanitizeUsageMask(mask), mask);
  assert.equal(sanitizeUsageMask(2 ** 30 + 1), 1);
  assert.equal(sanitizeUsageShare(72), 70);
  assert.equal(sanitizeUsageShare('x'), 70);
  assert.equal(sanitizeUsageShare(100), 90);
});

/* ---------- Busca de endereço ---------- */
test('endereço: resultado do Photon vira item da lista', () => {
  const city = photonFeatureToItem({
    properties: { name: 'Holambra', state: 'São Paulo', country: 'Brasil', countrycode: 'BR', type: 'city' },
    geometry: { coordinates: [-47.054531, -22.633203] },
  });
  assert.deepEqual(city, { lat: -22.633203, lon: -47.054531, title: 'Holambra', subtitle: 'SP', fullLabel: 'Holambra, SP' });

  const street = photonFeatureToItem({
    properties: { street: 'Rua Dória Vasconcelos', housenumber: '120', district: 'Centro', city: 'Holambra', state: 'São Paulo', countrycode: 'BR' },
    geometry: { coordinates: [-47.05, -22.63] },
  });
  assert.equal(street.title, 'Rua Dória Vasconcelos, 120');
  assert.equal(street.subtitle, 'Centro, Holambra, SP');
  assert.equal(street.fullLabel, 'Rua Dória Vasconcelos, 120, Holambra, SP');

  assert.equal(photonFeatureToItem({ properties: { name: 'Asunción', countrycode: 'PY' }, geometry: { coordinates: [-57.6, -25.3] } }), null);
  assert.equal(photonFeatureToItem({ properties: { name: 'Sem coordenada' } }), null);
  assert.equal(ufFromStateName('Paraná'), 'PR');
  assert.equal(ufFromStateName('Minas Gerais'), 'MG');
});

test('endereço: resultado do Nominatim vira item da lista', () => {
  const item = nominatimResultToItem({ lat: '-22.6332', lon: '-47.0545', display_name: 'Holambra, Região Imediata de Campinas, São Paulo, Região Sudeste, Brasil' });
  assert.equal(item.title, 'Holambra, Região Imediata de Campinas');
  assert.equal(item.fullLabel, 'Holambra, Região Imediata de Campinas, São Paulo');
  assert.equal(nominatimResultToItem({ lat: 'x', lon: '1', display_name: 'a' }), null);
});
