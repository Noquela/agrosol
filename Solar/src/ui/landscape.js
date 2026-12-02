/**
 * Cenário do "dia de sol": um único fragment shader em tela cheia (WebGL, sem bibliotecas).
 * Céu, sol, nuvens, serras, fazenda, rede elétrica e usina solar em perspectiva, em estilo de cartaz.
 * A cor depende só de `day` (0 = noite, 0.25 = nascer, 0.5 = meio do dia, 0.75 = pôr, 1 = noite);
 * a paleta é calculada aqui em JavaScript e enviada ao shader, por isso `paletteAt` devolve as mesmas cores.
 * O antialias usa derivadas analíticas da projeção do chão (sem depender de fwidth), então funciona igual
 * em WebGL2 e WebGL1 e não gera moiré perto do horizonte.
 */

/* ------------------------------------------------------------------ */
/* Paleta ao longo do dia                                              */
/* ------------------------------------------------------------------ */
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

// Campos de cor: zen (alto do céu), mid (meio do céu), hor (horizonte), glow (clarão em volta do sol),
// ember (faixa colada no horizonte), sun (disco), land (silhuetas), soil (solo), panel (vidro dos módulos),
// cloudA (corpo da nuvem), cloudB (base iluminada da nuvem).
// Números: glowAmt, emberAmt, light (0 = noite, 1 = dia claro), stars.
const KEY_COLORS = ['zen', 'mid', 'hor', 'glow', 'ember', 'sun', 'land', 'soil', 'panel', 'cloudA', 'cloudB'];
const KEY_NUMBERS = ['glowAmt', 'emberAmt', 'light', 'stars'];

const NIGHT = {
  zen: '#040A07', mid: '#06110C', hor: '#0B1D15', glow: '#0B1D15', ember: '#0B1D15', sun: '#FFB81F',
  land: '#030806', soil: '#040A07', panel: '#050E0A', cloudA: '#0A1912', cloudB: '#0D2018',
  glowAmt: 0, emberAmt: 0, light: 0, stars: 1,
};

const KEYS = [
  { d: 0.0, ...NIGHT },
  {
    d: 0.14, zen: '#040B08', mid: '#08160F', hor: '#2B2412', glow: '#6B3C10', ember: '#7A3A12', sun: '#FFA51F',
    land: '#030806', soil: '#040A07', panel: '#050E0A', cloudA: '#0A1912', cloudB: '#4A2A10',
    glowAmt: 0.45, emberAmt: 0.5, light: 0.06, stars: 0.75,
  },
  {
    d: 0.2, zen: '#06130D', mid: '#0F3023', hor: '#B0600C', glow: '#E58A0C', ember: '#C8452A', sun: '#FFA51F',
    land: '#040D09', soil: '#050F0A', panel: '#06120D', cloudA: '#0A2018', cloudB: '#D8701A',
    glowAmt: 0.85, emberAmt: 0.7, light: 0.2, stars: 0.2,
  },
  {
    d: 0.25, zen: '#0A2018', mid: '#1B4F3B', hor: '#EE9C16', glow: '#FFB81F', ember: '#D4601A', sun: '#FFBE2E',
    land: '#061610', soil: '#07130D', panel: '#07160F', cloudA: '#0F2F23', cloudB: '#FFB03A',
    glowAmt: 1, emberAmt: 0.6, light: 0.38, stars: 0,
  },
  {
    d: 0.3, zen: '#0E3023', mid: '#34745A', hor: '#F6C258', glow: '#FFD27A', ember: '#F0A030', sun: '#FFC843',
    land: '#0A2118', soil: '#0A1A12', panel: '#081A12', cloudA: '#1C4A38', cloudB: '#FFD592',
    glowAmt: 0.8, emberAmt: 0.3, light: 0.55, stars: 0,
  },
  {
    d: 0.36, zen: '#113D2D', mid: '#4C876B', hor: '#F5DA9C', glow: '#FFE6AE', ember: '#F5DA9C', sun: '#FFD86B',
    land: '#0E2F23', soil: '#0E2218', panel: '#0A2018', cloudA: '#DCE6D2', cloudB: '#FFF0C8',
    glowAmt: 0.6, emberAmt: 0, light: 0.72, stars: 0,
  },
  {
    d: 0.43, zen: '#5A917C', mid: '#A7C5B3', hor: '#F4E8C8', glow: '#FFF3D2', ember: '#F4E8C8', sun: '#FFEAAE',
    land: '#1A533B', soil: '#2C3F2A', panel: '#0C261C', cloudA: '#F4F1E8', cloudB: '#FFFAEA',
    glowAmt: 0.4, emberAmt: 0, light: 0.92, stars: 0,
  },
  {
    d: 0.5, zen: '#A6C4B4', mid: '#D2DFD1', hor: '#F4F1E8', glow: '#FFFDF4', ember: '#F4F1E8', sun: '#FFF6DA',
    land: '#1F6B49', soil: '#3D4A2C', panel: '#0D2A1E', cloudA: '#FBF9F2', cloudB: '#FFFFFF',
    glowAmt: 0.3, emberAmt: 0, light: 1, stars: 0,
  },
  {
    d: 0.58, zen: '#5F9781', mid: '#AFC9B4', hor: '#F5E6BE', glow: '#FFEFC4', ember: '#F5E6BE', sun: '#FFE49A',
    land: '#1A533B', soil: '#2F412A', panel: '#0C261C', cloudA: '#F4F1E8', cloudB: '#FFF4D6',
    glowAmt: 0.45, emberAmt: 0, light: 0.9, stars: 0,
  },
  {
    d: 0.66, zen: '#134431', mid: '#5E9477', hor: '#F7CC70', glow: '#FFC450', ember: '#F2A93A', sun: '#FFC53D',
    land: '#0E2F23', soil: '#0E2218', panel: '#0A2018', cloudA: '#E9DEB2', cloudB: '#FFDC96',
    glowAmt: 0.8, emberAmt: 0.25, light: 0.7, stars: 0,
  },
  {
    d: 0.72, zen: '#0E3526', mid: '#2C6C51', hor: '#F4A522', glow: '#FFB422', ember: '#E0701C', sun: '#FFB21F',
    land: '#091F17', soil: '#0A1911', panel: '#081A12', cloudA: '#2A5440', cloudB: '#FFB648',
    glowAmt: 1, emberAmt: 0.5, light: 0.5, stars: 0,
  },
  {
    d: 0.75, zen: '#0A2018', mid: '#1A4C39', hor: '#EA8C12', glow: '#FF9C14', ember: '#C8452A', sun: '#FF9F1A',
    land: '#061610', soil: '#07130D', panel: '#07160F', cloudA: '#0F2F23', cloudB: '#F58A2A',
    glowAmt: 1, emberAmt: 0.75, light: 0.36, stars: 0,
  },
  {
    d: 0.82, zen: '#06130D', mid: '#10311F', hor: '#BE5E0E', glow: '#D85A18', ember: '#C8452A', sun: '#F07A16',
    land: '#040D09', soil: '#050F0A', panel: '#06120D', cloudA: '#0A2018', cloudB: '#C8502A',
    glowAmt: 0.85, emberAmt: 0.85, light: 0.18, stars: 0.15,
  },
  {
    d: 0.88, zen: '#040D09', mid: '#0A1F16', hor: '#5C3010', glow: '#8A3C14', ember: '#8A3418', sun: '#F07A16',
    land: '#030806', soil: '#040A07', panel: '#050E0A', cloudA: '#0A1912', cloudB: '#5A2A14',
    glowAmt: 0.5, emberAmt: 0.6, light: 0.06, stars: 0.6,
  },
  { d: 0.95, ...NIGHT, hor: '#0F2118', glow: '#1C2414', ember: '#1C2414', glowAmt: 0.2, stars: 0.95 },
  { d: 1.0, ...NIGHT },
].map((k) => {
  const out = { d: k.d };
  KEY_COLORS.forEach((name) => { out[name] = hex(k[name]); });
  KEY_NUMBERS.forEach((name) => { out[name] = k[name]; });
  return out;
});

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const lerp = (a, b, t) => a + (b - a) * t;

/** Interpola a paleta para um instante do dia (0..1). */
function sampleDay(day) {
  const d = clamp01(Number.isFinite(day) ? day : 0);
  let i = 0;
  while (i < KEYS.length - 2 && d > KEYS[i + 1].d) i += 1;
  const a = KEYS[i];
  const b = KEYS[i + 1];
  const t = clamp01((d - a.d) / (b.d - a.d || 1));
  const out = {};
  KEY_COLORS.forEach((name) => { out[name] = a[name].map((v, c) => lerp(v, b[name][c], t)); });
  KEY_NUMBERS.forEach((name) => { out[name] = lerp(a[name], b[name], t); });
  return out;
}

const toCss = (c) => `rgb(${c.map((v) => Math.round(clamp01(v) * 255)).join(' ')})`;

/** Cores principais do cenário num instante do dia, para o restante da página acompanhar o céu. */
export function paletteAt(day) {
  const p = sampleDay(day);
  return { zenith: toCss(p.zen), horizon: toCss(p.hor), ground: toCss(p.soil) };
}

/** Altura do sol derivada do dia: no horizonte em 0.25 e 0.75, pico (0.1 da altura) em 0.5. */
function sunYFromDay(day, horizon) {
  const elev = Math.sin((clamp01(day) - 0.25) * Math.PI * 2);
  return elev >= 0 ? horizon - elev * (horizon - 0.1) : horizon - elev * 0.35;
}

/* ------------------------------------------------------------------ */
/* Shaders                                                             */
/* ------------------------------------------------------------------ */
const VERT = `
ATTR vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`;

const FRAG = `
uniform vec2 uRes;
uniform float uTime;
uniform vec3 uSun;      // x (em alturas de tela, centrado), y (fração a partir do topo), raio
uniform float uHor;     // linha do horizonte (fração a partir do topo)
uniform float uCam;     // avanço de câmera 0..1
uniform vec2 uPtr;      // ponteiro suavizado -1..1
uniform float uVanish;  // x do ponto de fuga do chão
uniform vec2 uFarm;     // x e escala da fazenda
uniform vec3 uZen;
uniform vec3 uMid;
uniform vec3 uHorC;
uniform vec3 uGlow;
uniform vec3 uEmber;
uniform vec3 uSunC;
uniform vec3 uLand;
uniform vec3 uSoil;
uniform vec3 uPanel;
uniform vec3 uCloudA;
uniform vec3 uCloudB;
uniform vec4 uAmt;      // clarão, brasa, luz, estrelas
uniform float uGlint;   // intensidade do reflexo do sol nos módulos

const float F = 1.15;        // distância focal, em alturas de tela
const float CAM_H = 5.4;     // altura da câmera (m)
const float PANEL_H = 1.8;   // altura das mesas de módulos (m)
const float PITCH = 6.6;     // distância entre fileiras (m)
const float TA = 0.15;       // início da mesa dentro do passo
const float TB = 0.83;       // fim da mesa dentro do passo
const float TC = 0.49;       // divisão central da mesa
const float MOD_LEN = 1.3;   // comprimento de um módulo ao longo da fileira (m)
const float X_EDGE = -9.4;   // onde a usina começa (m, à esquerda do ponto de fuga)
const float Z_END = 560.0;   // onde a usina termina (m)
const float DOLLY = 60.0;    // metros percorridos com uCam de 0 a 1
const float POLE_H = 11.0;   // altura dos postes (m)

float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash21(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float vnoise(float x) {
  float i = floor(x);
  float f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(hash11(i), hash11(i + 1.0), f);
}
float fbm(float x) { return vnoise(x) * 0.58 + vnoise(x * 2.07 + 13.7) * 0.29 + vnoise(x * 4.3 + 5.1) * 0.13; }

// Pulso periódico [a, b] filtrado por uma caixa de largura w (integral exata):
// antialias perfeito de perto e, de longe, converge sozinho para a cobertura média, sem moiré.
float ipulse(float x, float a, float b) { float fl = floor(x); return fl * (b - a) + clamp(x - fl - a, 0.0, b - a); }
float pulse(float x, float a, float b, float w) {
  w = max(w, 1e-5);
  return (ipulse(x + 0.5 * w, a, b) - ipulse(x - 0.5 * w, a, b)) / w;
}
float sdSeg(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0));
}

// Céu: três tintas na vertical, clarão em volta do sol e faixa de brasa colada no horizonte.
vec3 sky(vec2 p, float hor) {
  float t = clamp(p.y / hor, 0.0, 1.0);
  float dx = p.x - uSun.x;
  float nearSun = exp(-dx * dx * 1.6);
  vec3 c = mix(uZen, uMid, smoothstep(0.1, 0.78, t));
  vec3 h = mix(mix(uMid, uHorC, 0.42 + 0.5 * uAmt.z), uHorC, nearSun);
  c = mix(c, h, pow(smoothstep(0.46, 1.0, t), 1.6));
  vec2 d = vec2(dx * 0.6, p.y - min(uSun.y, hor));
  c = mix(c, uGlow, exp(-dot(d, d) * 15.0) * uAmt.x);
  c = mix(c, uEmber, smoothstep(0.8, 1.0, t) * uAmt.y * (0.3 + 0.7 * nearSun));
  return c;
}

// Silhueta da fazenda (distância com sinal; q.y cresce para cima a partir do horizonte).
float farm(vec2 q) {
  // galpão de duas águas
  float wall = max(abs(q.x) - 0.040, max(-q.y - 0.01, q.y - 0.021));
  float roof = max(max(q.y - (0.0345 - abs(q.x) * 0.33), 0.020 - q.y), abs(q.x) - 0.0445);
  float d = min(wall, roof);
  // dois silos com cúpula
  vec2 s1 = q - vec2(-0.066, 0.0);
  d = min(d, max(abs(s1.x) - 0.0090, max(-s1.y - 0.01, s1.y - 0.040)));
  d = min(d, length((s1 - vec2(0.0, 0.040)) * vec2(1.0, 1.7)) - 0.0090);
  vec2 s2 = q - vec2(-0.088, 0.0);
  d = min(d, max(abs(s2.x) - 0.0078, max(-s2.y - 0.01, s2.y - 0.031)));
  d = min(d, length((s2 - vec2(0.0, 0.031)) * vec2(1.0, 1.7)) - 0.0078);
  // elevador de grãos ligando os silos ao galpão
  d = min(d, sdSeg(q, vec2(-0.066, 0.046), vec2(-0.030, 0.026)) - 0.0011);
  return d;
}

// Linha de árvores: copas pequenas repetidas, com falhas e tamanhos sorteados.
float trees(vec2 q, float sp, float seed) {
  float d = 1.0;
  float id = floor(q.x / sp);
  for (int j = -1; j <= 1; j++) {
    float c = id + float(j);
    float h1 = hash11(c * 1.37 + seed);
    float h2 = hash11(c * 2.11 + seed + 5.0);
    float tall = step(0.7, h2);
    float ry = sp * mix(0.75 + 0.95 * h1, 2.0 + 0.8 * h1, tall);
    float rx = sp * mix(0.95 + 0.5 * h2, 0.45, tall);
    vec2 o = vec2((c + 0.5 + (h1 - 0.5) * 0.6) * sp, ry * mix(0.7, 0.9, tall));
    vec2 e = q - o;
    vec2 r = vec2(rx, ry);
    float k0 = length(e / r);
    d = min(d, k0 * (k0 - 1.0) / max(length(e / (r * r)), 1e-4));
  }
  return d;
}

void main() {
  vec2 frag = gl_FragCoord.xy;
  float px = 1.0 / uRes.y;
  vec2 p = vec2((frag.x - 0.5 * uRes.x) * px, 1.0 - frag.y * px);
  float hor = uHor + uPtr.y * 0.004;
  float light = uAmt.z;
  vec3 hazeC = sky(vec2(p.x, hor), hor);
  vec3 farC = mix(hazeC, uLand, 0.9);
  vec3 col;

  if (p.y <= hor) {
    /* ---------- céu ---------- */
    vec2 ps = p + uPtr * vec2(0.002, 0.0015);
    col = sky(ps, hor);

    // estrelas: poucas, só à noite, apagando perto do horizonte
    if (uAmt.w > 0.01) {
      vec2 g = ps * 64.0;
      vec2 id = floor(g);
      float h = hash21(id);
      if (h > 0.972) {
        vec2 o = vec2(hash21(id + 7.1), hash21(id + 3.7)) * 0.6 + 0.2;
        float d = length(fract(g) - o) / 64.0;
        float tw = 0.7 + 0.3 * sin(uTime * (0.6 + h * 2.0) + h * 40.0);
        float s = (1.0 - smoothstep(0.0, px * (0.9 + 1.4 * hash21(id + 1.3)), d)) * tw;
        col += vec3(0.85, 0.9, 0.82) * s * uAmt.w * smoothstep(1.0, 0.55, ps.y / hor) * 0.75;
      }
    }

    // sol: halo suave e disco de borda nítida
    float ds = length(ps - uSun.xy);
    col = mix(col, uSunC, exp(-max(ds - uSun.z, 0.0) * 24.0) * 0.42 * min(1.0, 0.25 + light * 1.6));
    col = mix(col, uSunC, 1.0 - smoothstep(uSun.z - px, uSun.z + px, ds));

    // nuvens estratiformes: faixas longas e finas, com a base acesa pelo sol baixo
    for (int i = 0; i < 6; i++) {
      float fi = float(i);
      float band = floor(fi * 0.5);                 // três faixas, duas camadas cada
      float strand = fi - band * 2.0;
      float yc = hor * (0.27 + 0.2 * band + 0.05 * strand);
      if (abs(ps.y - yc) > 0.062) continue;
      float x = ps.x * (1.25 + 0.45 * band) + fi * 31.7 + 2.4 + uTime * 0.0032 * (1.0 + 0.5 * band);
      float n = vnoise(x) * 0.64 + vnoise(x * 2.7 + 4.2) * 0.36;
      float th = (0.040 - 0.009 * band) * (1.0 - 0.45 * strand) * smoothstep(0.5, 0.82, n);
      float yy = ps.y - yc - (vnoise(x * 0.5 + 9.0) - 0.5) * 0.03;
      // topo levemente ondulado, base reta
      float e = yy > 0.0 ? yy / 0.3 : -yy / (0.65 + 0.35 * vnoise(x * 7.0 + 1.0));
      float m = clamp((th - e) / px + 0.5, 0.0, 1.0) * step(0.0006, th);
      float under = clamp(0.5 + yy / max(th, 1e-4), 0.0, 1.0);
      float lit = exp(-pow((ps.x - uSun.x) * 0.9, 2.0));
      vec3 cc = mix(uCloudA, uCloudB, smoothstep(0.25, 0.75, under) * (0.3 + 0.7 * lit));
      col = mix(col, cc, m * 0.94);
    }

    /* ---------- serras e fazenda: só na faixa acima do horizonte onde aparecem ---------- */
    if (p.y > hor - 0.2) {
      for (int i = 0; i < 4; i++) {
        float fi = float(i);
        float k = fi / 3.0;
        float x = p.x + uPtr.x * 0.004 * (0.3 + k);
        float h = mix(0.040, 0.004, k) + mix(0.125, 0.024, k) * fbm(x * mix(1.25, 3.6, k) + fi * 19.7 + 3.1);
        h *= mix(0.34, 1.0, smoothstep(0.02, 0.34, abs(x - uVanish)));   // vale no ponto de fuga
        h *= 1.0 + 0.14 * k * uCam;
        if (i == 3) {
          // capões e quebra-ventos na serra mais próxima
          h += max(vnoise(x * 86.0) - 0.42, 0.0) * 0.011 * smoothstep(0.42, 0.6, vnoise(x * 4.1 + 2.0));
        }
        float top = hor - h;
        float m = clamp((p.y - top) / px + 0.5, 0.0, 1.0);
        vec3 lc = mix(hazeC, uLand, mix(0.3, 0.9, k));
        float mist = clamp((p.y - top) / max(h, 1e-3), 0.0, 1.0);
        lc = mix(lc, hazeC, mist * mist * 0.55 * (1.0 - k * 0.8));
        col = mix(col, lc, m);
      }

      // fazenda
      float fs = uFarm.y * (1.0 + 0.09 * uCam);
      vec2 q = vec2(p.x - uFarm.x + uPtr.x * 0.006, hor - p.y) / fs;
      if (abs(q.x) < 0.2 && q.y < 0.07) {
        float d = farm(q);
        if (q.x > 0.052) d = min(d, trees(q - vec2(0.052, 0.0), 0.012, 3.0) + step(0.135, q.x));
        if (q.x < -0.104) d = min(d, trees(q + vec2(0.104, 0.0), 0.011, 11.0) + step(q.x, -0.16));
        col = mix(col, uLand * 0.82, clamp(0.5 - d * fs / px, 0.0, 1.0));
      }
    }
  } else {
    /* ---------- chão: lavoura, estrada e usina ---------- */
    float dy = max(p.y - hor, 1e-4);
    float gx = p.x - (uVanish - uPtr.x * 0.012);
    float zOff = uCam * DOLLY;

    // plano do solo
    float Xg = gx * CAM_H / dy;
    float Zg = F * CAM_H / dy;
    float ug = (Xg - X_EDGE) / PITCH;
    float wug = px * (CAM_H / dy + abs(gx) * CAM_H / (dy * dy)) / PITCH;
    float wzg = px * F * CAM_H / (dy * dy);

    // plano dos módulos
    float Hc = CAM_H - PANEL_H;
    float Zp = F * Hc / dy;
    float u = (gx * Hc / dy - X_EDGE) / PITCH;
    float wu = px * (Hc / dy + abs(gx) * Hc / (dy * dy)) / PITCH;
    float v = (Zp + zOff) / MOD_LEN;
    float wv = px * F * Hc / (dy * dy) / MOD_LEN;

    // solo: sulcos discretos ao longo das fileiras e manchas largas
    float blotch = vnoise(Xg * 0.11 + 4.0) * vnoise((Zg + zOff) * 0.035 + 9.0);
    vec3 soil = uSoil * (0.9 + 0.3 * blotch);
    soil *= 1.0 - 0.16 * pulse(Xg / 0.55, 0.0, 0.45, wug * PITCH / 0.55);

    // lavoura à esquerda da estrada: linhas de plantio com falhas
    float cropRow = pulse(Xg / 1.1, 0.0, 0.56, wug * PITCH / 1.1);
    float clump = 0.72 + 0.28 * vnoise((Zg + zOff) * 0.9 + floor(Xg / 1.1) * 7.3);
    clump = mix(1.0, clump, 1.0 - smoothstep(0.1, 0.6, wzg * 0.9));
    vec3 cropC = mix(soil, mix(uSoil, uLand, 0.55) * (1.15 + 0.3 * light), cropRow * clump);
    cropC = mix(cropC, uGlow, pulse(Xg / 1.1, 0.5, 0.56, wug * PITCH / 1.1) * uAmt.x * 0.2 * (1.0 - light * 0.6));
    float isCrop = clamp(-(ug + 0.62) / wug + 0.5, 0.0, 1.0);

    // estrada de terra entre a lavoura e a usina
    vec3 roadC = mix(uSoil, mix(uEmber, uHorC, 0.5), 0.07 + 0.1 * light) * (1.25 + 0.5 * light);
    float isRoad = clamp((ug + 0.62) / wug + 0.5, 0.0, 1.0) * clamp(-(ug + 0.06) / wug + 0.5, 0.0, 1.0);

    // sombra das mesas no solo
    float inFieldG = clamp(ug / wug + 0.5, 0.0, 1.0);
    soil *= 1.0 - 0.5 * pulse(ug - 0.05, TA, TB, wug) * inFieldG;

    vec3 g = mix(mix(soil, cropC, isCrop), roadC, isRoad);

    // módulos: refletem o céu espelhado e ganham um brilho nítido onde o sol se reflete
    float inField = clamp(u / wu + 0.5, 0.0, 1.0) * smoothstep(Z_END, Z_END * 0.7, Zp);
    float cov = pulse(u, TA, TB, wu) * inField;
    if (cov > 0.001) {
      float detail = 1.0 - smoothstep(0.2, 0.9, max(wv, wu * 5.0));
      float halfId = step(TC, fract(u));
      vec2 cell = vec2(floor(u) * 2.0 + halfId, floor(v));
      float rnd = hash21(cell);

      vec3 refl = sky(vec2(p.x, hor - dy * 0.85), hor);
      float fres = pow(1.0 - clamp(dy / 0.44, 0.0, 1.0), 2.4);
      vec3 pc = mix(uPanel, refl * 0.9, 0.09 + 0.7 * fres);
      pc *= 1.0 + (rnd - 0.5) * 0.22 * detail;

      // reflexo do sol: de perto, módulo a módulo; de longe, contínuo
      if (uSun.y < hor && uGlint > 0.0) {
        vec2 ms = vec2(uSun.x, 2.0 * hor - uSun.y);
        vec2 sc = vec2(uSun.z * 1.5, uSun.z * 3.6);
        vec2 g0 = (p - ms) / sc;
        float soft = exp(-dot(g0, g0));
        float Zc = max((floor(v) + 0.5) * MOD_LEN - zOff, 1.0);
        float dyc = F * Hc / Zc;
        float Xc = X_EDGE + (floor(u) + mix((TA + TC) * 0.5, (TC + TB) * 0.5, halfId)) * PITCH;
        vec2 g1 = (vec2(uVanish - uPtr.x * 0.012 + Xc * dyc / Hc, hor + dyc) - ms) / sc;
        float hard = smoothstep(0.32, 0.5, exp(-dot(g1, g1)) * (0.62 + 0.8 * rnd));
        float glint = mix(soft, hard, detail);
        pc = mix(pc, uSunC, glint * min(1.0, 0.3 + light * 1.5) * uGlint);
      }

      // juntas entre módulos e divisão central
      float gaps = max(pulse(v, 0.0, 0.07, wv), pulse(u, TC - 0.007, TC + 0.007, wu) / max(cov, 0.2));
      pc = mix(pc, uPanel * 0.55, clamp(gaps, 0.0, 1.0) * 0.85);
      // moldura clara na borda voltada para o sol
      pc = mix(pc, refl, pulse(u, TB - 0.012, TB, wu) * 0.5 * detail);

      g = mix(g, pc, cov);
    }

    // perspectiva aérea: o chão distante se funde à cor da serra próxima
    col = mix(g, farC, exp(-dy * 30.0) * 0.9);
  }

  /* ---------- rede de distribuição: postes e fios ---------- */
  float Z0 = 120.0;
  float reach = F * (POLE_H - CAM_H + 0.6) / (Z0 - uCam * DOLLY) + 2.0 * px;
  if (abs(p.y - hor) < reach && p.x > uFarm.x) {
    float aspect = uRes.x / uRes.y;
    float vpx = uVanish - uPtr.x * 0.012;
    float X0 = (0.47 * aspect - uVanish) * Z0 / F;
    float slope = (uFarm.x + 0.05 * uFarm.y - uVanish) / F;
    float cov = 0.0;
    vec2 prev = vec2(0.0);
    float sPrev = 0.0;
    for (int i = 0; i < 9; i++) {
      float Zw = Z0 + float(i) * 72.0;
      float Z = Zw - uCam * DOLLY;
      float s = F / Z;
      float bx = vpx + (X0 + slope * (Zw - Z0)) * s;
      vec2 base = vec2(bx, hor + CAM_H * s);
      vec2 top = vec2(bx, hor + (CAM_H - POLE_H) * s);
      float arm = 1.25 * s;
      float d = sdSeg(p, base, top) - max(0.14 * s, 0.6 * px);
      d = min(d, sdSeg(p, top + vec2(-arm, 0.9 * s), top + vec2(arm, 0.9 * s)) - max(0.07 * s, 0.45 * px));
      cov = max(cov, clamp(0.5 - d / px, 0.0, 1.0));
      if (i > 0) {
        for (int w = 0; w < 2; w++) {
          float side = float(w) * 2.0 - 1.0;
          vec2 a = prev + vec2(side * 1.25 * sPrev, 0.9 * sPrev);
          vec2 b = top + vec2(side * arm, 0.9 * s);
          float t = (p.x - a.x) / (b.x - a.x);
          if (t > 0.0 && t < 1.0) {
            float yw = mix(a.y, b.y, t) + 1.5 * mix(sPrev, s, t) * 4.0 * t * (1.0 - t);
            float hw = max(0.035 * mix(sPrev, s, t), 0.38 * px);
            cov = max(cov, clamp(0.5 - (abs(p.y - yw) - hw) / px, 0.0, 1.0) * 0.8);
          }
        }
      }
      prev = top;
      sPrev = s;
    }
    col = mix(col, uLand * 0.7, cov);
  }

  /* ---------- acabamento: vinheta à noite, grão e dither ---------- */
  vec2 uv = frag / uRes - 0.5;
  col *= 1.0 - (1.0 - light) * 0.3 * smoothstep(0.35, 0.95, length(uv * vec2(1.0, 0.8)) * 1.5);
  float gr = hash21(frag + mod(floor(uTime * 12.0), 64.0) * 17.13) - 0.5;   // grão troca 12 vezes por segundo
  col += gr * (0.022 + 0.02 * light);
  FRAG_OUT = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

const UNIFORMS = [
  'uRes', 'uTime', 'uSun', 'uHor', 'uCam', 'uPtr', 'uVanish', 'uFarm',
  'uZen', 'uMid', 'uHorC', 'uGlow', 'uEmber', 'uSunC', 'uLand', 'uSoil', 'uPanel', 'uCloudA', 'uCloudB', 'uAmt', 'uGlint',
];

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(log || 'falha ao compilar shader');
  }
  return shader;
}

/** Monta programa, triângulo de tela cheia e localizações. Lança se algo falhar. */
function buildProgram(gl, isGl2) {
  const precision = '#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n';
  const vsHead = isGl2 ? '#version 300 es\n#define ATTR in\n' : '#define ATTR attribute\n';
  const fsHead = isGl2
    ? `#version 300 es\n${precision}out vec4 fragOut;\n#define FRAG_OUT fragOut\n`
    : `${precision}#define FRAG_OUT gl_FragColor\n`;

  const vs = compile(gl, gl.VERTEX_SHADER, vsHead + VERT);
  const fs = compile(gl, gl.FRAGMENT_SHADER, fsHead + FRAG);
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.bindAttribLocation(program, 0, 'aPos');
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(log || 'falha ao ligar programa');
  }

  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.useProgram(program);
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.BLEND);

  const loc = {};
  UNIFORMS.forEach((name) => { loc[name] = gl.getUniformLocation(program, name); });
  return { program, buffer, loc };
}

/* ------------------------------------------------------------------ */
/* Controlador                                                         */
/* ------------------------------------------------------------------ */
const STATE_KEYS = ['day', 'sunX', 'sunY', 'horizon', 'camera', 'pointerX', 'pointerY', 'vanishX', 'glint'];
const NULLABLE = ['sunY', 'vanishX'];

/**
 * Cria o cenário num <canvas>. Devolve null se o WebGL não estiver disponível ou o shader falhar.
 * options: { maxDpr = 1.5, maxPixels = 2.4e6, fixedTime } — fixedTime (s) congela a animação temporal (capturas).
 * Estado: day, sunX, sunY (null = derivado do dia), horizon, camera, pointerX, pointerY e, a mais do contrato,
 * vanishX (x do ponto de fuga das fileiras; null = 0.68, independente de sunX) e
 * glint (0..1, intensidade do reflexo do sol nos módulos; útil para baixar sob texto).
 */
export function createLandscape(canvas, options = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  const { maxDpr = 1.5, maxPixels = 2.4e6, fixedTime = null } = options;
  const attrs = { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance' };

  let gl = null;
  let isGl2 = false;
  let res = null;
  try {
    gl = canvas.getContext('webgl2', attrs);
    isGl2 = !!gl;
    if (!gl) gl = canvas.getContext('webgl', attrs) || canvas.getContext('experimental-webgl', attrs);
    if (!gl) return null;
    res = buildProgram(gl, isGl2);
  } catch (err) {
    console.warn('[landscape] WebGL indisponível:', err && err.message ? err.message : err);
    return null;
  }

  const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const state = { day: 0.25, sunX: 0.68, sunY: null, horizon: 0.6, camera: 0, pointerX: 0, pointerY: 0, vanishX: null, glint: 1 };
  const eased = { x: 0, y: 0 };
  const startTime = performance.now();
  let running = false;
  let raf = 0;
  let dirty = true;
  let lost = false;
  let destroyed = false;
  let lastIdleDraw = 0;
  let quality = 1; // multiplicador de resolução; cai (no máximo duas vezes) se os quadros atrasarem
  let lastFrame = 0;
  let slowFrames = 0;
  let chained = false; // o quadro anterior pediu este em seguida (só assim o intervalo mede desempenho)

  function resize() {
    if (destroyed) return;
    const w = Math.max(1, canvas.clientWidth || canvas.width || 1);
    const h = Math.max(1, canvas.clientHeight || canvas.height || 1);
    const scale = Math.max(0.5, Math.min(window.devicePixelRatio || 1, maxDpr, Math.sqrt(maxPixels / (w * h))) * quality);
    const bw = Math.max(1, Math.round(w * scale));
    const bh = Math.max(1, Math.round(h * scale));
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    dirty = true;
    schedule();
  }

  function draw(now) {
    if (lost || destroyed || !res) return;
    const { loc } = res;
    const w = canvas.width;
    const h = canvas.height;
    const aspect = w / h;
    const pal = sampleDay(state.day);
    const horizon = Math.min(0.9, Math.max(0.2, state.horizon));
    const sunY = state.sunY == null ? sunYFromDay(state.day, horizon) : state.sunY;
    // quanto mais baixo o sol, maior o disco
    const low = 1 - clamp01(((horizon - sunY) / Math.max(horizon, 0.01)) * 1.9);
    const sunR = lerp(0.045, 0.078, low);
    const vanish = state.vanishX == null ? 0.68 : state.vanishX;
    // em telas estreitas a fazenda encolhe e se aproxima do centro para caber ao lado do sol
    const narrow = clamp01((1.25 - aspect) / 0.6);
    const farmFrac = lerp(0.25, 0.28, narrow);
    const farmScale = lerp(1.32, 0.98, narrow);
    const time = fixedTime != null ? fixedTime : reduce ? 0 : (now - startTime) / 1000;

    gl.viewport(0, 0, w, h);
    gl.uniform2f(loc.uRes, w, h);
    gl.uniform1f(loc.uTime, time);
    gl.uniform3f(loc.uSun, (state.sunX - 0.5) * aspect, sunY, sunR);
    gl.uniform1f(loc.uHor, horizon);
    gl.uniform1f(loc.uCam, clamp01(state.camera));
    gl.uniform2f(loc.uPtr, eased.x, eased.y);
    gl.uniform1f(loc.uVanish, (vanish - 0.5) * aspect);
    gl.uniform2f(loc.uFarm, (farmFrac - 0.5) * aspect, farmScale);
    gl.uniform3fv(loc.uZen, pal.zen);
    gl.uniform3fv(loc.uMid, pal.mid);
    gl.uniform3fv(loc.uHorC, pal.hor);
    gl.uniform3fv(loc.uGlow, pal.glow);
    gl.uniform3fv(loc.uEmber, pal.ember);
    gl.uniform3fv(loc.uSunC, pal.sun);
    gl.uniform3fv(loc.uLand, pal.land);
    gl.uniform3fv(loc.uSoil, pal.soil);
    gl.uniform3fv(loc.uPanel, pal.panel);
    gl.uniform3fv(loc.uCloudA, pal.cloudA);
    gl.uniform3fv(loc.uCloudB, pal.cloudB);
    gl.uniform4f(loc.uAmt, pal.glowAmt, pal.emberAmt, pal.light, pal.stars);
    gl.uniform1f(loc.uGlint, clamp01(state.glint));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Aproxima o ponteiro suavizado do alvo; devolve true enquanto ainda falta caminho. */
  function easePointer() {
    if (reduce) {
      eased.x = 0;
      eased.y = 0;
      return false;
    }
    const dx = state.pointerX - eased.x;
    const dy = state.pointerY - eased.y;
    if (Math.abs(dx) < 0.002 && Math.abs(dy) < 0.002) return false;
    eased.x += dx * 0.08;
    eased.y += dy * 0.08;
    return true;
  }

  function frame(now) {
    raf = 0;
    if (destroyed || lost) return;
    const moving = easePointer();
    const animate = running && !reduce && !document.hidden;
    if (chained) watchPace(now);
    else lastFrame = now;
    // sem mudança de estado, a animação temporal (nuvens, grão) roda a ~30 quadros por segundo
    if (dirty || moving || (animate && now - lastIdleDraw > 30)) {
      draw(now);
      lastIdleDraw = now;
      dirty = false;
    }
    chained = animate || moving;
    if (chained) raf = requestAnimationFrame(frame);
  }

  /** Mede o intervalo entre quadros seguidos do laço; 24 atrasos em sequência reduzem a resolução. */
  function watchPace(now) {
    const dt = now - lastFrame;
    lastFrame = now;
    if (dt > 250 || quality < 0.6 || document.hidden) {
      slowFrames = 0;
      return;
    }
    slowFrames = dt > 40 ? slowFrames + 1 : 0;
    if (slowFrames >= 24) {
      slowFrames = 0;
      quality *= 0.75;
      resize();
    }
  }

  function schedule() {
    if (!raf && !destroyed && !lost) raf = requestAnimationFrame(frame);
  }

  const onVisibility = () => { if (!document.hidden) schedule(); };
  const onLost = (ev) => {
    ev.preventDefault();
    lost = true;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };
  const onRestored = () => {
    try {
      res = buildProgram(gl, isGl2);
      lost = false;
      dirty = true;
      schedule();
    } catch (err) {
      console.warn('[landscape] não foi possível restaurar o contexto:', err && err.message ? err.message : err);
    }
  };

  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);
  document.addEventListener('visibilitychange', onVisibility);
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
  if (observer) observer.observe(canvas);
  resize();

  return {
    get state() {
      return { ...state };
    },
    set(partial) {
      if (!partial) return;
      let changed = false;
      STATE_KEYS.forEach((key) => {
        if (!(key in partial)) return;
        const value = partial[key];
        if (value == null && !NULLABLE.includes(key)) return;
        const next = value == null ? null : Number(value);
        if (next !== null && !Number.isFinite(next)) return;
        if (state[key] !== next) {
          state[key] = next;
          changed = true;
        }
      });
      if (changed) {
        dirty = true;
        schedule();
      }
    },
    start() {
      running = true;
      schedule();
    },
    stop() {
      running = false;
    },
    renderOnce() {
      if (reduce) easePointer();
      draw(performance.now());
      dirty = false;
    },
    resize,
    destroy() {
      destroyed = true;
      running = false;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      if (observer) observer.disconnect();
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      document.removeEventListener('visibilitychange', onVisibility);
      if (res && !lost) {
        gl.deleteProgram(res.program);
        gl.deleteBuffer(res.buffer);
      }
      res = null;
    },
  };
}
