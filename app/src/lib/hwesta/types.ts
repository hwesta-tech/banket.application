// HCP v1 — tipos do contrato. NÃO editar por app: o que muda por app é só o adapter.ts.
export type HwestaAccountStatus = 'active' | 'trial' | 'past_due' | 'suspended' | 'canceled';
export type HwestaUserStatus = 'active' | 'inactive' | 'pending';
export type HwestaCapabilityValue = string | number | boolean | null;

export interface HwestaCapabilities {
  accounts: boolean;
  users: boolean;
  plans_catalog: boolean;
  entitlements_push: boolean;
  kill_switch: boolean;
  users_status: boolean;
  users_reset_password: boolean;
  events: boolean;
  tickets: boolean;
  /** DELETE {prefix}/accounts/:id — remoção definitiva (22/12/2026). */
  account_delete?: boolean;
}

export interface HwestaPlan {
  id: string;
  slug: string;
  name: string;
  price: number;
  billing_cycle: 'monthly' | 'yearly' | 'lifetime';
  is_active: boolean;
  capabilities: Record<string, HwestaCapabilityValue>;
}

export interface HwestaAccount {
  id: string;
  name: string;
  legal_name: string | null;
  tax_id: string | null;
  email: string | null;
  owner_name: string | null;
  owner_email: string | null;
  owner_phone: string | null;
  status: HwestaAccountStatus;
  is_active: boolean;
  plan_slug: string | null;
  plan_name: string | null;
  user_count: number;
  created_at: string | null;
  updated_at: string | null;
  extra?: Record<string, unknown>;
}

export interface HwestaUser {
  id: string;
  name: string;
  email: string | null;
  role: string;
  status: HwestaUserStatus;
  last_login_at: string | null;
  created_at: string | null;
}

export interface HwestaEntitlements {
  plan_slug: string | null;
  plan_name: string | null;
  status: HwestaAccountStatus;
  capabilities: Record<string, HwestaCapabilityValue>;
  expires_at: string | null;
  source?: string;
  pushed_at?: string;
}

/** Pedido de remoção definitiva (DELETE {prefix}/accounts/:id). `confirm` já foi conferido pelo handler. */
export interface HwestaAccountDeleteRequest {
  requestedBy: string | null;
  reason: string | null;
}

/** Resposta 200 da remoção definitiva (campos extras do app podem vir junto). */
export interface HwestaAccountDeletion {
  removed_at: string;
  rows_deleted: Record<string, number>;
  files_deleted: number;
  copy: { path: string; bytes: number; expires_at: string };
  stripe: { canceled_subscription: string | null; [k: string]: unknown };
  [k: string]: unknown;
}

export interface HwestaEvent {
  id: string;
  type: string;
  occurred_at: string;
  data: Record<string, any>;
}

/**
 * Regra de negócio do app que impede a operação pedida pelo Manager (ex.: desativar o único proprietário).
 * Lançada pelo adapter; os handlers respondem { error: message } com o status informado, em vez de 500.
 */
export class HwestaError extends Error {
  constructor(
    message: string,
    readonly status = 409
  ) {
    super(message);
  }
}

/** Quem está logado no app, para abrir/consultar chamados. */
export interface HwestaRequester {
  userId: string;
  accountId: string;
  name: string | null;
  email: string | null;
  planSlug?: string | null;
}

export interface ListAccountsQuery {
  page: number;
  perPage: number;
  updatedSince?: string | null;
  q?: string | null;
}

/**
 * Único ponto que conhece o banco/modelo do app. Tudo o mais em src/lib/hwesta é genérico.
 * Métodos opcionais só precisam existir se a capability correspondente for true.
 */
export interface HwestaAdapter {
  appId: string;
  name: string;
  version: string;
  capabilities: HwestaCapabilities;

  listPlans(): Promise<HwestaPlan[]>;
  listAccounts(q: ListAccountsQuery): Promise<{ data: HwestaAccount[]; total: number }>;
  getAccount(id: string): Promise<HwestaAccount | null>;
  listUsers(accountId: string): Promise<HwestaUser[]>;

  /** Deve derrubar as sessões da conta (o middleware do app checa status a cada request). */
  setAccountStatus(id: string, status: 'active' | 'suspended' | 'canceled', reason: string | null): Promise<HwestaAccount | null>;

  applyEntitlements(accountId: string, ent: HwestaEntitlements): Promise<boolean>;
  getEntitlements(accountId: string): Promise<HwestaEntitlements | null>;

  /**
   * Remoção definitiva (capability account_delete). null = conta inexistente (404). Conta ativa → HwestaError('conta_ativa', 409);
   * falha no meio de pagamento → HwestaError(_, 502); falha na cópia → HwestaError(_, 500). Em qualquer erro nada é apagado.
   */
  deleteAccount?(id: string, req: HwestaAccountDeleteRequest): Promise<HwestaAccountDeletion | null>;

  setUserStatus?(accountId: string, userId: string, status: 'active' | 'inactive'): Promise<HwestaUser | null>;
  resetUserPassword?(accountId: string, userId: string): Promise<boolean>;

  /** Grava o evento recebido. Retorna false se o id já existia (entrega repetida). */
  recordEvent(event: HwestaEvent): Promise<boolean>;
  /** Reação do app ao evento (notificar usuário, invalidar cache...). Erros são logados, não propagados. */
  onEvent?(event: HwestaEvent): Promise<void>;

  /** Resolve usuário/conta da sessão atual (locals do middleware do app). null = não autenticado. */
  resolveRequester(context: { locals: any; cookies: any; request: Request }): Promise<HwestaRequester | null> | HwestaRequester | null;
}
