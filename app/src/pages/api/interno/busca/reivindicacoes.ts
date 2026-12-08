// Pedido de assumir ou remover um perfil do Banket Busca, enviado pela página pública de reivindicação, que roda
// no app da vitrine (../busca). A vitrine valida o formulário e limita por IP; aqui ficam a gravação em
// busca_reivindicacoes, os e-mails e o aviso ao Manager (server/busca/reivindicacao.ts), que não saem do SaaS.
import type { APIRoute } from 'astro';
import { exigirInterno, respostaInterna } from '../../../../lib/interno';
import { UserError, userMessage } from '../../../../lib/forms';
import { registrarPedido } from '../../../../server/busca/reivindicacao';

const texto = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export const POST: APIRoute = async ({ request }) => {
  const negado = exigirInterno(request);
  if (negado) return negado;
  let corpo: Record<string, unknown>;
  try {
    corpo = (await request.json()) as Record<string, unknown>;
  } catch {
    return respostaInterna({ erro: 'Corpo inválido.' }, 400);
  }
  const perfil = texto(corpo.perfil, 200);
  const acao = corpo.acao === 'remover' ? 'remover' : 'assumir';
  const nome = texto(corpo.nome, 160);
  const email = texto(corpo.email, 255);
  const telefone = texto(corpo.telefone, 13).replace(/\D/g, '');
  if (!perfil || nome.length < 3 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || telefone.length < 10) {
    return respostaInterna({ erro: 'Confira os dados do pedido.' }, 400);
  }
  try {
    await registrarPedido(perfil, acao, {
      nome, cargo: texto(corpo.cargo, 80) || null, email, telefone, mensagem: texto(corpo.mensagem, 1000) || null,
    }, texto(corpo.ip, 64) || 'desconhecido');
    return respostaInterna({ ok: true }, 200);
  } catch (e) {
    if (!(e instanceof UserError)) console.error('[interno] reivindicação:', e);
    return respostaInterna({ erro: userMessage(e) }, e instanceof UserError ? 400 : 500);
  }
};
