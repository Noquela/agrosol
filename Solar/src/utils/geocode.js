/**
 * Busca de endereços.
 *
 * - Sugestões enquanto a pessoa digita: Photon (komoot), que permite esse uso em projetos,
 *   pedindo uso moderado ("please be fair"). Sem garantia de disponibilidade: se falhar,
 *   a busca explícita continua funcionando.
 * - Busca explícita (Enter ou botão) e identificação do estado: Nominatim (OpenStreetMap).
 *   A política de uso dele proíbe autocompletar e limita a 1 requisição por segundo;
 *   por isso todas as chamadas passam pela mesma fila com intervalo mínimo.
 *
 * Os dois serviços usam dados © OpenStreetMap.
 */

const PHOTON_URL = 'https://photon.komoot.io/api/';
const NOMINATIM_URL = 'https://nominatim.openstreetmap.org';
// Caixa do território brasileiro (oeste, sul, leste, norte)
const BRAZIL_BBOX = '-74.1,-33.9,-32.3,5.4';
const NOMINATIM_MIN_INTERVAL_MS = 1100;

const UF_BY_STATE = {
  acre: 'AC', alagoas: 'AL', amapa: 'AP', amazonas: 'AM', bahia: 'BA', ceara: 'CE',
  'distrito federal': 'DF', 'espirito santo': 'ES', goias: 'GO', maranhao: 'MA',
  'mato grosso': 'MT', 'mato grosso do sul': 'MS', 'minas gerais': 'MG', para: 'PA',
  paraiba: 'PB', parana: 'PR', pernambuco: 'PE', piaui: 'PI', 'rio de janeiro': 'RJ',
  'rio grande do norte': 'RN', 'rio grande do sul': 'RS', rondonia: 'RO', roraima: 'RR',
  'santa catarina': 'SC', 'sao paulo': 'SP', sergipe: 'SE', tocantins: 'TO',
};

const plain = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();

export const ufFromStateName = (name) => UF_BY_STATE[plain(name)] || '';

const round6 = (v) => Number(Number(v).toFixed(6));
const uniqueParts = (parts) => parts.filter((p, i) => p && parts.findIndex((q) => plain(q) === plain(p)) === i);

/** Converte um resultado do Photon no item usado pela lista de sugestões. */
export function photonFeatureToItem(feature) {
  const p = feature?.properties || {};
  const coords = feature?.geometry?.coordinates;
  const lon = Number(coords?.[0]);
  const lat = Number(coords?.[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (p.countrycode && String(p.countrycode).toUpperCase() !== 'BR') return null;

  const street = [p.street, p.housenumber].filter(Boolean).join(', ');
  const title = p.name || street || p.city || p.county || '';
  if (!title) return null;

  const uf = ufFromStateName(p.state) || p.state || '';
  const city = p.city || p.county || '';
  const subtitle = uniqueParts([p.name && street ? street : '', p.district, city, uf]).filter((s) => plain(s) !== plain(title));
  const fullLabel = uniqueParts([title, city, uf]).join(', ');

  return {
    lat: round6(lat),
    lon: round6(lon),
    title: String(title),
    subtitle: subtitle.join(', '),
    fullLabel,
  };
}

/** Converte um resultado do Nominatim no mesmo formato. */
export function nominatimResultToItem(item) {
  const lat = Number(item?.lat);
  const lon = Number(item?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const parts = String(item.display_name || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) return null;
  return {
    lat: round6(lat),
    lon: round6(lon),
    title: parts.slice(0, 2).join(', '),
    subtitle: parts.slice(2, 5).join(', '),
    fullLabel: parts.slice(0, 3).join(', '),
  };
}

function dedupe(items) {
  const seen = new Set();
  return items.filter((it) => {
    if (!it) return false;
    const key = `${plain(it.title)}|${plain(it.subtitle)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/* ---------- Photon: sugestões enquanto digita ---------- */
const photonCache = new Map();
let photonAbort = null;

/**
 * Sugestões para o texto digitado. Cancela a consulta anterior ainda em andamento.
 * Devolve `{ items }`, `{ aborted: true }` ou `{ error: true }`.
 */
export async function suggestAddresses(query, { lat, lon } = {}) {
  const q = String(query || '').trim();
  if (q.length < 3) return { items: [] };

  const key = plain(q);
  if (photonCache.has(key)) return { items: photonCache.get(key) };

  photonAbort?.abort();
  const controller = new AbortController();
  photonAbort = controller;

  const params = new URLSearchParams({ q, limit: '7', bbox: BRAZIL_BBOX });
  // Dá preferência a resultados perto de onde o mapa está, sem excluir o resto do país
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    params.set('lat', lat.toFixed(3));
    params.set('lon', lon.toFixed(3));
    params.set('zoom', '9');
    params.set('location_bias_scale', '0.4');
  }

  try {
    const res = await fetch(`${PHOTON_URL}?${params}`, { signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) return { error: true };
    const data = await res.json();
    const items = dedupe((data?.features || []).map(photonFeatureToItem)).slice(0, 6);
    photonCache.set(key, items);
    if (photonCache.size > 60) photonCache.delete(photonCache.keys().next().value);
    return { items };
  } catch (err) {
    return err?.name === 'AbortError' ? { aborted: true } : { error: true };
  } finally {
    if (photonAbort === controller) photonAbort = null;
  }
}

/* ---------- Nominatim: só ações explícitas, 1 requisição por segundo ---------- */
let nominatimQueue = Promise.resolve();
let nominatimLastAt = 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function nominatimFetch(path, signal) {
  const run = async () => {
    const wait = nominatimLastAt + NOMINATIM_MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await sleep(wait);
    // Pedido substituído enquanto esperava na fila: não gasta a vez
    if (signal?.aborted) throw new DOMException('Substituído', 'AbortError');
    nominatimLastAt = Date.now();
    const res = await fetch(`${NOMINATIM_URL}${path}`, { headers: { Accept: 'application/json' }, signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };
  const task = nominatimQueue.then(run, run);
  nominatimQueue = task.catch(() => {});
  return task;
}

const searchCache = new Map();
let searchAbort = null;

/** Busca explícita por endereço (Enter ou botão). Devolve `{ items }`, `{ aborted }` ou `{ error }`. */
export async function searchAddress(query, { limit = 6 } = {}) {
  const q = String(query || '').trim();
  if (!q) return { items: [] };
  const key = `${limit}|${plain(q)}`;
  if (searchCache.has(key)) return { items: searchCache.get(key) };

  searchAbort?.abort();
  const controller = new AbortController();
  searchAbort = controller;

  const params = new URLSearchParams({
    format: 'json',
    addressdetails: '1',
    limit: String(limit),
    countrycodes: 'br',
    'accept-language': 'pt-BR',
    q,
  });
  try {
    const data = await nominatimFetch(`/search?${params}`, controller.signal);
    const items = dedupe((Array.isArray(data) ? data : []).map(nominatimResultToItem));
    searchCache.set(key, items);
    if (searchCache.size > 40) searchCache.delete(searchCache.keys().next().value);
    return { items };
  } catch (err) {
    return err?.name === 'AbortError' ? { aborted: true } : { error: true };
  } finally {
    if (searchAbort === controller) searchAbort = null;
  }
}

const stateCache = new Map();
let reverseAbort = null;

/** Sigla do estado (UF) de uma coordenada, ou null. Só a consulta mais recente é enviada. */
export async function lookupStateCode(lat, lon) {
  const key = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  if (stateCache.has(key)) return stateCache.get(key);

  reverseAbort?.abort();
  const controller = new AbortController();
  reverseAbort = controller;

  try {
    const data = await nominatimFetch(`/reverse?format=json&lat=${lat}&lon=${lon}&zoom=5`, controller.signal);
    const match = String(data?.address?.['ISO3166-2-lvl4'] || '').match(/^BR-([A-Z]{2})$/i);
    const uf = match ? match[1].toUpperCase() : null;
    stateCache.set(key, uf);
    if (stateCache.size > 80) stateCache.delete(stateCache.keys().next().value);
    return uf;
  } catch {
    return null;
  } finally {
    if (reverseAbort === controller) reverseAbort = null;
  }
}
