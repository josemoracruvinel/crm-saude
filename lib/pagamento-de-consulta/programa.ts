/**
 * PROGRAMA POR ASSINATURA — o pagamento que chega por um LINK DE PAGAMENTO do
 * Asaas (criado no painel da clínica, não pelo CRM) libera o início de um
 * programa: o card do contato vai para a etapa configurada, e é a regra de
 * automação dessa etapa que começa o fluxo.
 *
 * Usado pela AlôClin Hábitos: link de assinatura mensal → etapa "Semana 1".
 *
 * Por que aqui e não num webhook novo: o aviso de pagamento da conta Asaas da
 * clínica já chega pela rota `webhooks/pagamento-de-consulta/asaas/[conexao]` e
 * vira `consulta_pagamento.sinal`. Cobrança que não é de consulta era descartada
 * como "desconhecida"; agora ela passa por aqui antes de ser descartada.
 *
 * Regras (todas conferidas na RELEITURA da API, nunca no corpo do aviso):
 *  - só age se a cobrança veio do link configurado e está paga;
 *  - acha o contato pelo celular, telefone (com e sem o nono dígito) ou e-mail
 *    do cliente do Asaas — esses dados não são gravados nem registrados em log;
 *  - só move o card se ele está ANTES da etapa de início: as mensalidades
 *    seguintes (mesma assinatura) e o aviso repetido não mexem em nada;
 *  - sem contato ou sem card aberto, avisa a equipe em vez de adivinhar.
 *
 * Configuração: `organizations.settings.programa_por_assinatura` =
 * `{ link_id, etapa_id }` (tela/rota `financeiro/pagamento-de-consulta/programa`).
 */
import { z } from "zod";

import type { AsaasDaClinica } from "./asaas";

export const configDoProgramaSchema = z
  .object({
    /** Id do link de pagamento do Asaas (o trecho final da URL do link). */
    link_id: z.string().trim().min(4).max(100).regex(/^[A-Za-z0-9_-]+$/),
    /** Etapa do funil que começa o programa. */
    etapa_id: z.string().uuid(),
  })
  .strict();
export type ConfigDoPrograma = z.infer<typeof configDoProgramaSchema>;

/** Lê a configuração gravada; qualquer forma torta vale como "não configurado". */
export function lerConfigDoPrograma(settings: unknown): ConfigDoPrograma | null {
  if (!settings || typeof settings !== "object") return null;
  const bruto = (settings as Record<string, unknown>).programa_por_assinatura;
  const lido = configDoProgramaSchema.safeParse(bruto);
  return lido.success ? lido.data : null;
}

/** Aceita o link inteiro (https://www.asaas.com/c/abc123) ou só o id. */
export function idDoLink(entrada: string): string | null {
  const t = entrada.trim();
  const m = t.match(/\/c\/([A-Za-z0-9_-]+)\/?(?:[?#].*)?$/);
  const id = m ? m[1]! : t;
  return /^[A-Za-z0-9_-]{4,100}$/.test(id) ? id : null;
}

export type DesfechoDoPrograma =
  | "nao_e_do_programa"
  | "programa_aguardando_pagamento"
  | "programa_sem_contato"
  | "programa_sem_card"
  | "programa_ja_iniciado"
  | "programa_iniciado";

export interface EtapaDoPrograma {
  pipeline_id: string;
  position: number;
}

export interface CardDoContato {
  id: string;
  stage_position: number;
}

export interface ProgramaDeps {
  config(orgId: string): Promise<ConfigDoPrograma | null>;
  etapa(orgId: string, etapaId: string): Promise<EtapaDoPrograma | null>;
  contatoPorTelefone(orgId: string, telefone: string): Promise<string | null>;
  contatoPorEmail(orgId: string, email: string): Promise<string | null>;
  /** O card ABERTO do contato no funil da etapa de início, com a posição da etapa atual. */
  cardAberto(orgId: string, contactId: string, pipelineId: string): Promise<CardDoContato | null>;
  /** Move pelo caminho do produto (emite `lead.stage_changed`, que dispara a regra da etapa). */
  moverCard(orgId: string, leadId: string, etapaId: string): Promise<void>;
  avisaEquipe(orgId: string, motivo: "programa_sem_contato" | "programa_sem_card", contactId: string | null): Promise<void>;
}

export async function processarPagamentoDoPrograma(
  deps: ProgramaDeps,
  asaas: Pick<AsaasDaClinica, "lerCobranca" | "lerCliente">,
  input: { organizationId: string; providerPaymentId: string },
): Promise<DesfechoDoPrograma> {
  const org = input.organizationId;
  const config = await deps.config(org);
  if (!config) return "nao_e_do_programa";

  const cobranca = await asaas.lerCobranca(input.providerPaymentId);
  if (!cobranca.linkDePagamento || cobranca.linkDePagamento !== config.link_id) return "nao_e_do_programa";
  if (cobranca.situacao !== "pago") return "programa_aguardando_pagamento";

  const etapa = await deps.etapa(org, config.etapa_id);
  if (!etapa) return "nao_e_do_programa";

  let contactId: string | null = null;
  if (cobranca.cliente) {
    const cliente = await asaas.lerCliente(cobranca.cliente);
    for (const tel of [cliente.celular, cliente.telefone]) {
      if (contactId || !tel) continue;
      contactId = await deps.contatoPorTelefone(org, tel);
    }
    if (!contactId && cliente.email) contactId = await deps.contatoPorEmail(org, cliente.email);
  }
  if (!contactId) {
    await deps.avisaEquipe(org, "programa_sem_contato", null);
    return "programa_sem_contato";
  }

  const card = await deps.cardAberto(org, contactId, etapa.pipeline_id);
  if (!card) {
    await deps.avisaEquipe(org, "programa_sem_card", contactId);
    return "programa_sem_card";
  }
  // Mensalidade seguinte, aviso repetido ou equipe que já moveu: nada a fazer.
  if (card.stage_position >= etapa.position) return "programa_ja_iniciado";

  await deps.moverCard(org, card.id, config.etapa_id);
  return "programa_iniciado";
}
