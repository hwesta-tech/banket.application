// Fotos e logos públicos dos perfis: lidos do volume de uploads do SaaS, montado aqui somente leitura
// ({UPLOAD_DIR}/{tenantId}/busca/{uuid}.{ext}). A rota /busca-media só deixa passar a pasta busca/ de cada empresa.
import fs from 'node:fs/promises';
import path from 'node:path';

const TIPOS: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
const raiz = () => path.resolve(process.env.UPLOAD_DIR ?? '../app/uploads');

export const contentTypeFor = (key: string): string => TIPOS[path.extname(key).toLowerCase()] ?? 'application/octet-stream';

export async function readFile(tenantId: string, key: string): Promise<Buffer | null> {
  const base = path.join(raiz(), tenantId);
  const arquivo = path.resolve(base, key);
  if (!arquivo.startsWith(base + path.sep)) return null;
  try {
    return await fs.readFile(arquivo);
  } catch {
    return null;
  }
}
