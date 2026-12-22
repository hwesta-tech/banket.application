import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TarGz } from './tarGz';

let pasta: string;
afterEach(async () => {
  if (pasta) await fs.rm(pasta, { recursive: true, force: true });
});

describe('TarGz', () => {
  it('grava um .tar.gz legível pelo tar do sistema, com permissão 600 e caminhos longos', async () => {
    pasta = await fs.mkdtemp(path.join(os.tmpdir(), 'targz-'));
    const destino = path.join(pasta, 'copia.tar.gz');
    const tar = await TarGz.criar(destino);
    const longo = `arquivos/${'a'.repeat(60)}/${'b'.repeat(60)}/foto-ção.jpg`;
    const binario = Buffer.from(Array.from({ length: 2000 }, (_, i) => i % 256));
    await tar.adicionar('manifesto.json', '{"ok":true}');
    await tar.adicionar('banco/tenants.json', '[]\n');
    await tar.adicionar(longo, binario);
    const bytes = await tar.fechar();

    const stat = await fs.stat(destino);
    expect(stat.size).toBe(bytes);
    expect(stat.mode & 0o777).toBe(0o600);
    await expect(fs.stat(`${destino}.parcial`)).rejects.toThrow();

    const lista = execFileSync('tar', ['-tzf', destino], { encoding: 'utf8' }).trim().split('\n');
    expect(lista).toEqual(['manifesto.json', 'banco/tenants.json', longo]);
    const saida = path.join(pasta, 'x');
    await fs.mkdir(saida);
    execFileSync('tar', ['-xzf', destino, '-C', saida]);
    expect(await fs.readFile(path.join(saida, 'manifesto.json'), 'utf8')).toBe('{"ok":true}');
    expect((await fs.readFile(path.join(saida, longo))).equals(binario)).toBe(true);
  });

  it('descartar apaga o parcial e não deixa destino', async () => {
    pasta = await fs.mkdtemp(path.join(os.tmpdir(), 'targz-'));
    const destino = path.join(pasta, 'c.tar.gz');
    const tar = await TarGz.criar(destino);
    await tar.adicionar('a.txt', 'x');
    await tar.descartar();
    expect(await fs.readdir(pasta)).toEqual([]);
  });

  it('recusa caminho com ..', async () => {
    pasta = await fs.mkdtemp(path.join(os.tmpdir(), 'targz-'));
    const tar = await TarGz.criar(path.join(pasta, 'c.tar.gz'));
    await expect(tar.adicionar('arquivos/../../etc/passwd', 'x')).rejects.toThrow(/inválido/);
    await tar.descartar();
  });
});
