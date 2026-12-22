// Armazenamento de arquivos, sempre particionado por tenant:
//   {UPLOAD_DIR}/{tenantId}/{pasta}/{arquivo}
//
// 14/12/2026: Cloudflare R2. Com STORAGE_DRIVER=r2 (e as variáveis R2_*), grava no disco e no bucket
// (banket-prod; o token só alcança esse bucket) e lê do disco; o que não está no disco vem do bucket e
// volta para o disco (o disco vira cache). A chave no bucket é o caminho dentro de UPLOAD_DIR
// ({tenantId}/{pasta}/{arquivo}), então nada muda no banco. Sem a variável, só o disco, como antes.
// Falha no bucket ao gravar não derruba a operação: o arquivo fica no disco e `make r2-sync`
// (scripts/r2-sync.mjs) manda o que faltar.
//
// O Banket Busca (busca/src/lib/midia.ts) lê as fotos {tenant}/busca/ direto do volume, montado só para
// leitura: por isso o disco continua recebendo tudo e nenhuma limpeza de cache pode tirar a pasta busca/.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client, S3ServiceException,
} from '@aws-sdk/client-s3';

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
};

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];

function baseDir(): string {
  return path.resolve(process.env.UPLOAD_DIR ?? './uploads');
}

/** Resolve a chave para um caminho absoluto, impedindo sair do diretório do tenant. */
function resolveKey(tenantId: string, key: string): string {
  const tenantDir = path.join(baseDir(), tenantId);
  const full = path.resolve(tenantDir, key);
  if (!full.startsWith(tenantDir + path.sep)) throw new Error('Caminho de arquivo inválido');
  return full;
}

export function r2Ligado(): boolean {
  const env = process.env;
  return env.STORAGE_DRIVER === 'r2'
    && Boolean(env.R2_BUCKET && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY && (env.R2_ENDPOINT || env.R2_ACCOUNT_ID));
}

let cliente: S3Client | undefined;
function s3(): S3Client {
  if (cliente) return cliente;
  // R2_ENDPOINT pode vir com o bucket no caminho (como o painel da Cloudflare mostra): vale só a origem
  const endpoint = process.env.R2_ENDPOINT
    ? new URL(process.env.R2_ENDPOINT).origin
    : `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`;
  cliente = new S3Client({
    region: 'auto',
    endpoint,
    forcePathStyle: true,
    credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! },
    // o R2 não aceita os checksums que o SDK passou a mandar por padrão (recomendação da Cloudflare)
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return cliente;
}

const bucket = (): string => process.env.R2_BUCKET!;

/** Chave no bucket: o caminho (já validado por resolveKey) relativo a UPLOAD_DIR, com barras. */
function objectKey(full: string): string {
  const rel = path.relative(baseDir(), full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Caminho de arquivo inválido');
  return rel.split(path.sep).join('/');
}

function aviso(evento: string, chave: string, err: unknown): void {
  console.warn(JSON.stringify({ level: 'warn', event: evento, key: chave, error: err instanceof Error ? err.message : String(err) }));
}

function naoExiste(err: unknown): boolean {
  return err instanceof S3ServiceException
    && (err.name === 'NoSuchKey' || err.name === 'NotFound' || err.$metadata?.httpStatusCode === 404);
}

export function contentTypeFor(key: string): string {
  return MIME[path.extname(key).toLowerCase()] ?? 'application/octet-stream';
}

/** URL pública (autenticada) de um arquivo do tenant. */
export function fileUrl(tenantId: string, key: string): string {
  return `/uploads/${tenantId}/${key}`;
}

export async function saveFile(tenantId: string, key: string, content: Uint8Array): Promise<string> {
  const full = resolveKey(tenantId, key);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, content);
  if (r2Ligado()) {
    const chave = objectKey(full);
    try {
      await s3().send(new PutObjectCommand({ Bucket: bucket(), Key: chave, Body: content, ContentType: contentTypeFor(key) }));
    } catch (err) {
      aviso('r2_put_falhou', chave, err);
    }
  }
  return key;
}

/** Salva um upload de formulário com nome único na pasta indicada. */
export async function saveUpload(
  tenantId: string,
  folder: string,
  file: File,
  opts: { allowedTypes?: string[]; maxBytes?: number } = {}
): Promise<string> {
  const { allowedTypes = IMAGE_TYPES, maxBytes = 5 * 1024 * 1024 } = opts;
  if (!allowedTypes.includes(file.type)) throw new Error('Tipo de arquivo não permitido.');
  if (file.size > maxBytes) throw new Error(`Arquivo maior que ${Math.round(maxBytes / 1024 / 1024)} MB.`);
  const ext = Object.entries(MIME).find(([, type]) => type === file.type)?.[0] ?? '';
  const key = `${folder}/${crypto.randomUUID()}${ext}`;
  await saveFile(tenantId, key, new Uint8Array(await file.arrayBuffer()));
  return key;
}

export async function readFile(tenantId: string, key: string): Promise<Buffer | null> {
  let full: string;
  try {
    full = resolveKey(tenantId, key);
  } catch {
    return null;
  }
  try {
    return await fs.readFile(full);
  } catch {
    /* fora do disco: tenta o bucket */
  }
  if (!r2Ligado()) return null;
  const chave = objectKey(full);
  let conteudo: Buffer;
  try {
    const out = await s3().send(new GetObjectCommand({ Bucket: bucket(), Key: chave }));
    if (!out.Body) return null;
    conteudo = Buffer.from(await out.Body.transformToByteArray());
  } catch (err) {
    if (!naoExiste(err)) aviso('r2_get_falhou', chave, err);
    return null;
  }
  // a próxima leitura sai do disco (arquivo provisório e rename: leitura concorrente nunca vê arquivo pela metade)
  try {
    await fs.mkdir(path.dirname(full), { recursive: true });
    const tmp = `${full}.r2-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmp, conteudo);
    await fs.rename(tmp, full);
  } catch (err) {
    aviso('r2_cache_falhou', chave, err);
  }
  return conteudo;
}

export async function removeFile(tenantId: string, key: string): Promise<void> {
  const full = resolveKey(tenantId, key);
  await fs.rm(full, { force: true });
  if (!r2Ligado()) return;
  const chave = objectKey(full);
  try {
    await s3().send(new DeleteObjectCommand({ Bucket: bucket(), Key: chave }));
  } catch (err) {
    aviso('r2_delete_falhou', chave, err);
  }
}

/** Remove uma pasta inteira do tenant (ex.: PDFs das versões de um evento excluído). */
export async function removeDir(tenantId: string, key: string): Promise<void> {
  const full = resolveKey(tenantId, key);
  await fs.rm(full, { force: true, recursive: true });
  if (!r2Ligado()) return;
  const prefixo = `${objectKey(full)}/`;
  try {
    let token: string | undefined;
    do {
      const pagina = await s3().send(new ListObjectsV2Command({ Bucket: bucket(), Prefix: prefixo, ContinuationToken: token }));
      for (const item of pagina.Contents ?? []) {
        if (item.Key) await s3().send(new DeleteObjectCommand({ Bucket: bucket(), Key: item.Key }));
      }
      token = pagina.IsTruncated ? pagina.NextContinuationToken : undefined;
    } while (token);
  } catch (err) {
    aviso('r2_delete_falhou', prefixo, err);
  }
}

/** Copia um arquivo do tenant para outra pasta com nome novo (ex.: logo do cadastro → perfil do Busca). */
export async function copiarArquivo(tenantId: string, key: string, folder: string): Promise<string> {
  const conteudo = await readFile(tenantId, key);
  if (!conteudo) throw new Error('Arquivo não encontrado.');
  const novo = `${folder}/${crypto.randomUUID()}${path.extname(key).toLowerCase()}`;
  return saveFile(tenantId, novo, conteudo);
}

// ---------------------------------------------------------------------------
// Empresa inteira (remoção definitiva da conta, server/remocaoConta.ts)
// ---------------------------------------------------------------------------

/** Pasta de uploads da empresa no disco ({UPLOAD_DIR}/{tenantId}). */
export function pastaDaEmpresa(tenantId: string): string {
  if (!/^[0-9a-f-]{36}$/i.test(tenantId)) throw new Error('Empresa inválida');
  return path.join(baseDir(), tenantId);
}

/** Operações por chave do bucket ({tenantId}/{pasta}/{arquivo}); null quando o R2 não está ligado. */
export interface BucketEmpresa {
  listar(prefixo: string): Promise<string[]>;
  ler(chave: string): Promise<Buffer>;
  gravar(chave: string, conteudo: Uint8Array): Promise<void>;
  apagar(chave: string): Promise<void>;
}

export function bucketDaEmpresa(): BucketEmpresa | null {
  if (!r2Ligado()) return null;
  return {
    async listar(prefixo) {
      const chaves: string[] = [];
      let token: string | undefined;
      do {
        const pagina = await s3().send(new ListObjectsV2Command({ Bucket: bucket(), Prefix: prefixo, ContinuationToken: token }));
        for (const item of pagina.Contents ?? []) if (item.Key) chaves.push(item.Key);
        token = pagina.IsTruncated ? pagina.NextContinuationToken : undefined;
      } while (token);
      return chaves;
    },
    async ler(chave) {
      const out = await s3().send(new GetObjectCommand({ Bucket: bucket(), Key: chave }));
      if (!out.Body) throw new Error(`objeto vazio: ${chave}`);
      return Buffer.from(await out.Body.transformToByteArray());
    },
    async gravar(chave, conteudo) {
      await s3().send(new PutObjectCommand({ Bucket: bucket(), Key: chave, Body: conteudo, ContentType: contentTypeFor(chave) }));
    },
    async apagar(chave) {
      await s3().send(new DeleteObjectCommand({ Bucket: bucket(), Key: chave }));
    },
  };
}
