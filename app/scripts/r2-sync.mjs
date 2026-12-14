#!/usr/bin/env node
// scripts/r2-sync.mjs — manda ao bucket R2 do Banket os arquivos do volume de uploads que ainda não estão lá.
//
// 14/12/2026: migração dos arquivos existentes para o Cloudflare R2 e conserto de envio que falhou no bucket
// (src/lib/storage.ts grava no disco e no bucket; se o bucket falha, o arquivo fica só no disco). Idempotente:
// compara pela chave e pelo tamanho e só envia o que falta ou difere. Nunca apaga nada, nem no disco nem no bucket.
//
//   make r2-sync          envia
//   make r2-sync-dry      só lista o que enviaria
//
// Roda no host, como root (lê /var/lib/docker/volumes), a partir de app/. Credenciais e bucket vêm do .env de
// app/ (R2_*), sem imprimir valores. Chave = caminho dentro do volume ({tenantId}/{pasta}/{arquivo}), a mesma
// que src/lib/storage.ts usa. Ficam de fora os arquivos provisórios do cache (.r2-…).
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(APP, 'package.json'));
const { S3Client, ListObjectsV2Command, PutObjectCommand } = require('@aws-sdk/client-s3');

const SECO = process.argv.includes('--dry-run');
const VOLUME = 'banket_uploads_data';
const TIPO = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.gif': 'image/gif', '.pdf': 'application/pdf',
};

function lerEnv() {
  const env = {};
  for (const linha of readFileSync(path.join(APP, '.env'), 'utf8').split('\n')) {
    const m = /^\s*(R2_[A-Z_]+)\s*=\s*(.*?)\s*$/.exec(linha);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  for (const nome of ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET']) {
    if (!env[nome]) throw new Error(`${nome} ausente no .env`);
  }
  if (!env.R2_ENDPOINT && !env.R2_ACCOUNT_ID) throw new Error('R2_ENDPOINT ou R2_ACCOUNT_ID ausente no .env');
  return env;
}

function arquivos(raiz) {
  const saida = [];
  const andar = (dir) => {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const completo = path.join(dir, item.name);
      if (item.isDirectory()) andar(completo);
      else if (item.isFile() && !item.name.includes('.r2-')) {
        saida.push({ chave: path.relative(raiz, completo).split(path.sep).join('/'), completo, tamanho: statSync(completo).size });
      }
    }
  };
  andar(raiz);
  return saida;
}

const env = lerEnv();
const s3 = new S3Client({
  region: 'auto',
  endpoint: env.R2_ENDPOINT ? new URL(env.R2_ENDPOINT).origin : `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  forcePathStyle: true,
  credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY },
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
});

// O que já está no bucket (chave → tamanho)
const noBucket = new Map();
let token;
do {
  const pagina = await s3.send(new ListObjectsV2Command({ Bucket: env.R2_BUCKET, ContinuationToken: token }));
  for (const o of pagina.Contents ?? []) noBucket.set(o.Key, o.Size);
  token = pagina.IsTruncated ? pagina.NextContinuationToken : undefined;
} while (token);

const raiz = execFileSync('docker', ['volume', 'inspect', '-f', '{{.Mountpoint}}', VOLUME], { encoding: 'utf8' }).trim();
const totais = { locais: 0, jaNoBucket: 0, enviados: 0, falhas: 0, bytes: 0 };
for (const arq of arquivos(raiz)) {
  totais.locais++;
  if (noBucket.get(arq.chave) === arq.tamanho) { totais.jaNoBucket++; continue; }
  if (SECO) {
    console.log(`enviaria ${arq.chave} (${arq.tamanho} bytes)`);
    totais.enviados++;
    totais.bytes += arq.tamanho;
    continue;
  }
  try {
    const tipo = TIPO[path.extname(arq.chave).toLowerCase()] ?? 'application/octet-stream';
    await s3.send(new PutObjectCommand({ Bucket: env.R2_BUCKET, Key: arq.chave, Body: readFileSync(arq.completo), ContentType: tipo }));
    totais.enviados++;
    totais.bytes += arq.tamanho;
  } catch (err) {
    totais.falhas++;
    console.error(`falhou ${arq.chave}: ${err.name ?? ''} ${err.message}`);
  }
}

console.log(JSON.stringify({ bucket: env.R2_BUCKET, seco: SECO, ...totais, objetosNoBucketAntes: noBucket.size }));
process.exit(totais.falhas ? 1 : 0);
