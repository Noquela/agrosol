// Baixa modelos (glTF) e texturas PBR da Poly Haven (licença CC0) para uso no Blender.
// node fetch-assets.mjs models <res> id...   |   node fetch-assets.mjs tex <res> id...
import { mkdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

const [kind, res, ...ids] = process.argv.slice(2);
const UA = { 'User-Agent': 'asset-download-script' };
const base = new URL('./', import.meta.url);

async function save(url, rel) {
  const file = new URL(rel, base);
  if (existsSync(file) && statSync(file).size > 0) return 0;
  mkdirSync(dirname(file.pathname.replace(/^\/([A-Za-z]:)/, '$1')), { recursive: true });
  const r = await fetch(url, { headers: UA });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  const buf = Buffer.from(await r.arrayBuffer());
  writeFileSync(file, buf);
  return buf.length;
}

for (const id of ids) {
  const info = await (await fetch(`https://api.polyhaven.com/files/${id}`, { headers: UA })).json();
  let bytes = 0;
  try {
    if (kind === 'models') {
      const pack = info.gltf?.[res]?.gltf || info.gltf?.['1k']?.gltf;
      if (!pack) throw new Error('sem glTF');
      bytes += await save(pack.url, `models/${id}/${id}.gltf`);
      for (const [rel, f] of Object.entries(pack.include || {})) bytes += await save(f.url, `models/${id}/${rel}`);
    } else {
      const maps = { Diffuse: 'diff', nor_gl: 'nor', Rough: 'rough', Displacement: 'disp', AO: 'ao' };
      for (const [key, short] of Object.entries(maps)) {
        const f = info[key]?.[res]?.jpg || info[key]?.[res]?.png;
        if (!f) continue;
        const ext = f.url.split('.').pop();
        bytes += await save(f.url, `tex/${id}/${short}.${ext}`);
      }
    }
    console.log('ok', id, (bytes / 1e6).toFixed(1) + ' MB');
  } catch (err) {
    console.log('ERRO', id, err.message);
  }
}
