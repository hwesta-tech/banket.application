// Tipos do Banket Busca usados pelos dois apps: a vitrine pública (../../../busca) e a área do buffet do SaaS
// (o card da etapa de revisão é o mesmo BuffetCard dos resultados).
import type { CandidatoBusca } from './matching';
import type { Rankeavel } from './ranking';

export interface Cidade {
  id: number;
  nome: string;
  uf: string;
  slug: string;
  lat: number;
  lng: number;
}

export interface ItemResultado extends CandidatoBusca, Rankeavel {
  raioKm: number | null;
  tenantId: string;
  slug: string;
  bairro: string | null;
  cidade: string | null;
  uf: string | null;
  foto: string | null;
  selo: boolean;
  disponibilidade: 'disponivel' | 'indisponivel' | 'consultar' | null;
  /** Vaga de destaque no topo da primeira página (pagante relevante) */
  destaque: boolean;
}
