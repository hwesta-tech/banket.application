// Gravador mínimo de .tar.gz (formato ustar, com cabeçalho PAX para caminhos longos), sem dependência nova: usado na
// cópia da remoção definitiva de conta (server/remocaoConta.ts). Grava em `<destino>.parcial` (permissão 600) e só
// renomeia para o destino no fechar(): quem lê a pasta nunca vê uma cópia pela metade.
import { once } from 'node:events';
import { createWriteStream, type WriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import { createGzip, type Gzip } from 'node:zlib';

const BLOCO = 512;

function octal(valor: number, tamanho: number): string {
  return valor.toString(8).padStart(tamanho - 1, '0') + '\0';
}

function cabecalho(nome: string, tamanho: number, mtime: Date, tipo: '0' | 'x', modo: number): Buffer {
  const h = Buffer.alloc(BLOCO, 0);
  h.write(nome, 0, 100, 'utf8');
  h.write(octal(modo, 8), 100, 8, 'ascii');
  h.write(octal(0, 8), 108, 8, 'ascii');
  h.write(octal(0, 8), 116, 8, 'ascii');
  h.write(octal(tamanho, 12), 124, 12, 'ascii');
  h.write(octal(Math.floor(mtime.getTime() / 1000), 12), 136, 12, 'ascii');
  h.fill(' ', 148, 156);
  h.write(tipo, 156, 1, 'ascii');
  h.write('ustar\0', 257, 6, 'ascii');
  h.write('00', 263, 2, 'ascii');
  h.write('root', 265, 32, 'ascii');
  h.write('root', 297, 32, 'ascii');
  let soma = 0;
  for (const b of h) soma += b;
  h.write(soma.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return h;
}

/** Registro PAX "<tamanho> path=<valor>\n" (o tamanho conta a si mesmo). */
function registroPax(chave: string, valor: string): Buffer {
  const corpo = ` ${chave}=${valor}\n`;
  let n = Buffer.byteLength(corpo) + 1;
  while (String(n).length + Buffer.byteLength(corpo) !== n) n = String(n).length + Buffer.byteLength(corpo);
  return Buffer.from(`${n}${corpo}`, 'utf8');
}

const preenchimento = (tamanho: number): Buffer => Buffer.alloc((BLOCO - (tamanho % BLOCO)) % BLOCO, 0);

export class TarGz {
  /** Primeiro erro dos streams: sem ouvinte, um 'error' derrubaria o processo. */
  private erro: Error | null = null;

  private constructor(
    readonly destino: string,
    private readonly parcial: string,
    private readonly gzip: Gzip,
    private readonly arquivo: WriteStream
  ) {
    const guardar = (e: Error) => {
      this.erro ??= e;
    };
    gzip.on('error', guardar);
    arquivo.on('error', guardar);
  }

  static async criar(destino: string): Promise<TarGz> {
    const parcial = `${destino}.parcial`;
    const arquivo = createWriteStream(parcial, { flags: 'wx', mode: 0o600 });
    await once(arquivo, 'open');
    const gzip = createGzip({ level: 6 });
    gzip.pipe(arquivo);
    return new TarGz(destino, parcial, gzip, arquivo);
  }

  private async escrever(b: Buffer): Promise<void> {
    if (this.erro) throw this.erro;
    if (!b.length) return;
    if (!this.gzip.write(b)) await once(this.gzip, 'drain');
  }

  /** Acrescenta um arquivo. `nome` é o caminho dentro do pacote (com barras). */
  async adicionar(nome: string, conteudo: Buffer | string, mtime = new Date()): Promise<void> {
    const dados = typeof conteudo === 'string' ? Buffer.from(conteudo, 'utf8') : conteudo;
    const nomeLimpo = nome.replace(/^\/+/, '');
    if (!nomeLimpo || nomeLimpo.split('/').includes('..')) throw new Error(`nome inválido no pacote: ${nome}`);
    if (Buffer.byteLength(nomeLimpo) > 100 || /[^\x20-\x7e]/.test(nomeLimpo)) {
      const pax = registroPax('path', nomeLimpo);
      await this.escrever(cabecalho('PaxHeader', pax.length, mtime, 'x', 0o644));
      await this.escrever(pax);
      await this.escrever(preenchimento(pax.length));
    }
    await this.escrever(cabecalho(nomeLimpo.replace(/[^\x20-\x7e]/g, '_').slice(0, 100), dados.length, mtime, '0', 0o600));
    await this.escrever(dados);
    await this.escrever(preenchimento(dados.length));
  }

  /** Fecha o pacote e o move para o destino. Devolve o tamanho em bytes. */
  async fechar(): Promise<number> {
    await this.escrever(Buffer.alloc(BLOCO * 2, 0));
    this.gzip.end();
    if (!this.arquivo.closed) await once(this.arquivo, 'close');
    if (this.erro) throw this.erro;
    await fs.chmod(this.parcial, 0o600);
    await fs.rename(this.parcial, this.destino);
    return (await fs.stat(this.destino)).size;
  }

  /** Desiste do pacote (erro no meio): apaga o arquivo parcial. */
  async descartar(): Promise<void> {
    this.gzip.unpipe(this.arquivo);
    this.gzip.destroy();
    if (!this.arquivo.closed) {
      const fechado = once(this.arquivo, 'close').catch(() => undefined);
      this.arquivo.destroy();
      await fechado;
    }
    await fs.rm(this.parcial, { force: true });
  }
}
