// Converte os quadros renderizados (PNG com transparência) para AVIF/WebP e monta o manifesto da página.
// node convert-frames.mjs <pasta_render> <pasta_site/assets/maquete> [filtro]
import { mkdirSync, readFileSync, writeFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import sharp from 'sharp';

const [src, dst, filter = ''] = process.argv.slice(2);
const raw = JSON.parse(readFileSync(join(src, 'frames.json'), 'utf8'));
const names = Object.keys(raw).filter((n) => !filter || n.startsWith(filter));

const SIZES = { l: 1296, s: 720 };
let bytes = { l: 0, s: 0, sw: 0 };
let done = 0;

async function one(name) {
  const file = join(src, `${name}.png`);
  if (!existsSync(file)) {
    console.log('falta', name);
    return;
  }
  for (const [key, width] of Object.entries(SIZES)) {
    const out = join(dst, key, `${name}.avif`);
    mkdirSync(dirname(out), { recursive: true });
    const img = sharp(file).resize({ width, withoutEnlargement: true });
    await img.clone().avif({ quality: key === 'l' ? 52 : 50, effort: 5 }).toFile(out);
    bytes[key] += statSync(out).size;
    if (key === 's') {
      const outW = join(dst, key, `${name}.webp`);
      await img.clone().webp({ quality: 72, alphaQuality: 80, effort: 5 }).toFile(outW);
      bytes.sw += statSync(outW).size;
    }
  }
  done++;
}

// alguns em paralelo
const queue = names.slice();
await Promise.all(
  Array.from({ length: 6 }, async () => {
    while (queue.length) await one(queue.shift());
  })
);

// manifesto enxuto para a página
const hero = Object.keys(raw).filter((n) => /^h\/\d+$/.test(n)).length;
const cta = Object.keys(raw).filter((n) => /^c\/\d+$/.test(n)).length;
const capacity = raw['h/all']?.quads?.length || 0;
const frames = {};
for (const [name, rec] of Object.entries(raw)) {
  const r = { day: rec.day, night: rec.night, sun: rec.sun, a: rec.a };
  if (rec.p) r.p = rec.p;
  if (rec.quads && name === 'h/all') r.quads = rec.quads;
  frames[name] = r;
}
writeFileSync(join(dst, 'frames.json'), JSON.stringify({ meta: { hero, cta, capacity, width: SIZES.l }, frames }));
const mb = (n) => (n / 1e6).toFixed(2) + ' MB';
console.log(`convertidos ${done}/${names.length} · avif l ${mb(bytes.l)} · avif s ${mb(bytes.s)} · webp s ${mb(bytes.sw)} · manifesto ${mb(statSync(join(dst, 'frames.json')).size)} · hero ${hero} cta ${cta} cap ${capacity}`);
