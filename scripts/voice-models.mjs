// Télécharge une fois les modèles de parole que les téléphones garderont (environ 300 Mo) : npm run voice:get
// Chaque fichier est vérifié (taille et empreinte SHA-256) avant d'être mis en place.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const root = resolve(process.env.VOICE_DIR ?? 'voice-models');
const packs = JSON.parse(await readFile('voice-packs.json', 'utf8'));

async function sha256(path) {
  const h = createHash('sha256');
  await pipeline(createReadStream(path), h);
  return h.digest('hex');
}
async function ok(path, f) {
  try {
    return (await stat(path)).size === f.size && (await sha256(path)) === f.sha256;
  } catch {
    return false;
  }
}
async function download(url, to) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} : HTTP ${r.status}`);
  await pipeline(Readable.fromWeb(r.body), createWriteStream(to));
}

for (const p of packs) {
  const dir = join(root, p.id);
  await mkdir(dir, { recursive: true });
  const missing = [];
  for (const f of p.files) if (!(await ok(join(dir, f.name), f))) missing.push(f);
  if (!missing.length) {
    console.log(`${p.id} : déjà là`);
    continue;
  }
  const tmp = await mkdtemp(join(root, 'tmp-'));
  try {
    let from = tmp;
    if (p.archive) {
      console.log(`${p.id} : téléchargement…`);
      await download(p.archive, join(tmp, 'archive.tar.bz2'));
      execFileSync('tar', ['-xjf', 'archive.tar.bz2'], { cwd: tmp });
      from = join(tmp, (await readdir(tmp, { withFileTypes: true })).find((d) => d.isDirectory()).name);
    } else {
      for (const f of missing) {
        console.log(`${p.id} : téléchargement de ${f.name} (${Math.ceil(f.size / 1e6)} Mo)…`);
        await download(`${p.base}/${f.name}`, join(tmp, f.name));
      }
    }
    for (const f of missing) {
      if (!(await ok(join(from, f.name), f))) throw new Error(`${p.id}/${f.name} : le fichier reçu n'est pas celui attendu`);
      await rename(join(from, f.name), join(dir, f.name));
    }
    console.log(`${p.id} : prêt`);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
