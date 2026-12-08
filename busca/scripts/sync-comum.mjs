// Copia para public/ os estáticos que a vitrine divide com o SaaS (fontes, logos, favicon, imagem padrão dos buffets
// e as de demonstração). A origem é ../app/public; essas cópias ficam fora do git (.gitignore da raiz). O que é só da
// vitrine (public/busca: imagens da home e og:image) mora aqui e é versionado.
// Roda antes do dev e do build (package.json) e dentro da imagem (Dockerfile).
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const origem = path.resolve(aqui, '../../app/public');
const destino = path.resolve(aqui, '../public');
const ITENS = ['fonts', 'busca-demo', 'favicon.svg', 'logo-dark.png', 'logo-light.png', 'logo-mark.png', 'thumb-buffet.webp'];

if (!existsSync(origem)) {
  console.error(`[sync-comum] não achei ${origem}`);
  process.exit(1);
}
mkdirSync(destino, { recursive: true });
for (const item of ITENS) {
  const de = path.join(origem, item);
  if (!existsSync(de)) {
    console.error(`[sync-comum] falta ${de}`);
    process.exit(1);
  }
  rmSync(path.join(destino, item), { recursive: true, force: true });
  cpSync(de, path.join(destino, item), { recursive: true });
}
console.log(`[sync-comum] ${ITENS.length} itens copiados de app/public`);
