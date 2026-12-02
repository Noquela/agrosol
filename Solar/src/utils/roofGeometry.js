/**
 * Geometria de telhados em coordenadas geográficas (sem dependências, roda em Node para testes).
 * Para as distâncias de um telhado, a projeção plana local em metros é suficiente:
 * o erro em 200 m é de centímetros.
 */

const DEG_TO_RAD = Math.PI / 180;
const EARTH_RADIUS_M = 6378137;

export function distanceMeters(p1, p2) {
  const dLat = (p2.lat - p1.lat) * DEG_TO_RAD;
  const dLon = (p2.lon - p1.lon) * DEG_TO_RAD;
  const lat1 = p1.lat * DEG_TO_RAD;
  const lat2 = p2.lat * DEG_TO_RAD;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function projectToLocalMeters(pts, refLat, refLon) {
  const cosLat = Math.cos(refLat * DEG_TO_RAD);
  return pts.map((p) => ({
    x: (p.lon - refLon) * DEG_TO_RAD * EARTH_RADIUS_M * cosLat,
    y: (p.lat - refLat) * DEG_TO_RAD * EARTH_RADIUS_M,
  }));
}

export function localMetersToLatLng(x, y, refLat, refLon) {
  const cosLat = Math.cos(refLat * DEG_TO_RAD);
  return [
    refLat + y / (DEG_TO_RAD * EARTH_RADIUS_M),
    refLon + x / (DEG_TO_RAD * EARTH_RADIUS_M * cosLat),
  ];
}

const round6 = (v) => Number(v.toFixed(6));

/**
 * Retângulo girado a partir de três pontos: `a` e `b` são dois cantos de um mesmo lado;
 * `p` é qualquer ponto do lado oposto (só a distância dele até a reta a–b importa).
 * Devolve os quatro cantos em ordem (a, b, c, d), as medidas dos lados e a área.
 * Retorna null quando a e b coincidem.
 */
export function rectFromThreePoints(a, b, p) {
  const [la, lb, lp] = projectToLocalMeters([a, b, p], a.lat, a.lon);
  const dx = lb.x - la.x;
  const dy = lb.y - la.y;
  const sideM = Math.hypot(dx, dy);
  if (sideM < 1e-6) return null;

  const nx = -dy / sideM;
  const ny = dx / sideM;
  const signedWidth = (lp.x - la.x) * nx + (lp.y - la.y) * ny;
  const toPoint = (x, y) => {
    const [lat, lon] = localMetersToLatLng(x, y, a.lat, a.lon);
    return { lat: round6(lat), lon: round6(lon) };
  };

  return {
    points: [
      { lat: a.lat, lon: a.lon },
      { lat: b.lat, lon: b.lon },
      toPoint(lb.x + nx * signedWidth, lb.y + ny * signedWidth),
      toPoint(la.x + nx * signedWidth, la.y + ny * signedWidth),
    ],
    sideM,
    widthM: Math.abs(signedWidth),
    areaM2: sideM * Math.abs(signedWidth),
  };
}

/** Comprimento de cada lado de um polígono fechado e o ponto médio do lado (para os rótulos). */
export function polygonEdges(points) {
  if (!Array.isArray(points) || points.length < 2) return [];
  const closed = points.length >= 3;
  const count = closed ? points.length : points.length - 1;
  const edges = [];
  for (let i = 0; i < count; i++) {
    const p1 = points[i];
    const p2 = points[(i + 1) % points.length];
    edges.push({
      lengthM: distanceMeters(p1, p2),
      mid: { lat: (p1.lat + p2.lat) / 2, lon: (p1.lon + p2.lon) / 2 },
    });
  }
  return edges;
}
