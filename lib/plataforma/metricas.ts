/**
 * Métricas da plataforma inteira — o "boletim" que o dono da instalação recebe
 * (via `GET /api/v1/plataforma/metricas`, lido pelo agente Analista do Paperclip).
 *
 * Princípio de LGPD que este arquivo segue À RISCA: só sai NÚMERO por
 * organização. Nenhum nome, telefone, e-mail, texto de mensagem ou id de
 * contato/paciente entra nas leituras nem na resposta. As únicas pessoas
 * nomeadas são membros da EQUIPE (profissionais), no bloco de repasse — é o
 * que o dono precisa para pagar cada um.
 *
 * Duas metades:
 * - `lerDadosBrutos` busca as linhas (colunas mínimas, paginadas);
 * - `agregarMetricas` é pura: recebe as linhas e devolve o boletim. É ela que os
 *   testes exercitam.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { lerPaginasDeUso } from "@/lib/admin/usage-pages";

export interface Janela {
  desde: string; // ISO, inclusivo
  ate: string; // ISO, exclusivo
}

export interface DadosBrutos {
  organizacoes: Array<{ id: string; display_name: string; slug: string; status: string; created_at: string }>;
  assinaturas: Array<{
    organization_id: string;
    estado: string;
    proximo_vencimento: string | null;
    vencida_desde: string | null;
  }>;
  pipelines: Array<{ id: string; name: string }>;
  etapas: Array<{ id: string; name: string; pipeline_id: string }>;
  leadsDoPeriodo: Array<{ id: string; organization_id: string; status: string; created_at: string; closed_at: string | null }>;
  leadsAbertos: Array<{ id: string; organization_id: string; stage_id: string | null }>;
  consultas: Array<{ id: string; organization_id: string; status: string; starts_at: string; created_at: string }>;
  pagamentos: Array<{
    id: string;
    organization_id: string;
    situacao: string;
    valor_cents: number | null;
    pago_em: string | null;
    created_at: string;
  }>;
  comandas: Array<{
    id: string;
    organization_id: string;
    status: string;
    total_cents: number | null;
    finalized_at: string | null;
    cancelled_at: string | null;
  }>;
  comissoes: Array<{
    id: string;
    organization_id: string;
    attendant_user_id: string | null;
    amount_cents: number | null;
    status: string;
  }>;
  conversasNovas: Array<{ id: string; organization_id: string }>;
  conversasAguardando: Array<{ id: string; organization_id: string }>;
  canais: Array<{ id: string; organization_id: string; status: string }>;
  chamadasDeIa: Array<{
    id: string;
    organization_id: string;
    input_tokens: number | null;
    output_tokens: number | null;
    cost_cents: number | null;
  }>;
  execucoesDeAutomacao: Array<{ id: string; organization_id: string; status: string }>;
  lgpdAbertos: Array<{ id: string; organization_id: string; due_at: string | null }>;
  /** Nome de exibição dos membros da equipe que aparecem nas comissões. */
  nomesDaEquipe: Record<string, string | null>;
}

export interface RepasseDoProfissional {
  profissional: string;
  comissoes: number;
  total_cents: number;
  pendente_cents: number;
  pago_cents: number;
  estornado_cents: number;
}

export interface MetricasDaOrganizacao {
  id: string;
  nome: string;
  slug: string;
  status: string;
  criada_em: string;
  assinatura: { estado: string; proximo_vencimento: string | null; vencida_desde: string | null } | null;
  leads: {
    novos: number;
    ganhos: number;
    perdidos: number;
    abertos_agora: number;
    abertos_por_etapa: Array<{ funil: string; etapa: string; quantidade: number }>;
  };
  consultas: {
    marcadas_no_periodo: number;
    do_periodo_por_status: Record<string, number>;
  };
  pagamentos_de_consulta: {
    cobrancas_criadas: number;
    pagas: number;
    valor_pago_cents: number;
    por_situacao: Record<string, number>;
  };
  comandas: { finalizadas: number; valor_finalizado_cents: number; canceladas: number };
  repasse: RepasseDoProfissional[];
  conversas: { novas: number; aguardando_resposta_ha_10_min: number };
  whatsapp: { numeros_por_status: Record<string, number> };
  ia: {
    chamadas: number;
    tokens_entrada: number;
    tokens_saida: number;
    tokens_medios_por_chamada: number;
    custo_usd_cents: number;
    chamadas_sem_preco: number;
  };
  automacoes: { execucoes: number; falhas: number };
  lgpd: { pedidos_abertos: number; vencendo_em_5_dias_ou_vencidos: number };
}

export interface MetricasDaPlataforma {
  gerado_em: string;
  periodo: { dias: number; desde: string; ate: string };
  observacoes: string[];
  plataforma: {
    organizacoes: number;
    organizacoes_por_status: Record<string, number>;
    assinaturas_por_estado: Record<string, number>;
    totais: {
      leads_novos: number;
      leads_ganhos: number;
      consultas_marcadas: number;
      valor_pago_em_consultas_cents: number;
      valor_de_comandas_finalizadas_cents: number;
      conversas_novas: number;
      conversas_aguardando_resposta: number;
      chamadas_de_ia: number;
      custo_de_ia_usd_cents: number;
      falhas_de_automacao: number;
      lgpd_vencendo: number;
    };
  };
  organizacoes: MetricasDaOrganizacao[];
}

const DIA_MS = 24 * 60 * 60 * 1000;

/** `?dias=` inteiro de 1 a 90 (vazio = 1); qualquer outra coisa é erro, não um padrão silencioso. */
export function lerDias(valor: string | null): number | null {
  if (valor === null || valor === "") return 1;
  if (!/^\d{1,2}$/.test(valor)) return null;
  const dias = Number(valor);
  return dias >= 1 && dias <= 90 ? dias : null;
}

function contarPor<T>(linhas: T[], chave: (l: T) => string): Record<string, number> {
  const mapa: Record<string, number> = {};
  for (const l of linhas) {
    const k = chave(l);
    mapa[k] = (mapa[k] ?? 0) + 1;
  }
  return mapa;
}

function agruparPorOrg<T extends { organization_id: string }>(linhas: T[]): Map<string, T[]> {
  const mapa = new Map<string, T[]>();
  for (const l of linhas) {
    const lista = mapa.get(l.organization_id);
    if (lista) lista.push(l);
    else mapa.set(l.organization_id, [l]);
  }
  return mapa;
}

const dentro = (iso: string | null | undefined, j: Janela) => !!iso && iso >= j.desde && iso < j.ate;
const soma = (valores: Array<number | null | undefined>) => valores.reduce<number>((t, v) => t + (v ?? 0), 0);

/** Pura: linhas brutas → boletim. `agora` entra de fora para o teste fixar o relógio. */
export function agregarMetricas(dados: DadosBrutos, janela: Janela, agora: Date): MetricasDaPlataforma {
  const nomeDaEtapa = new Map(dados.etapas.map((e) => [e.id, e]));
  const nomeDoFunil = new Map(dados.pipelines.map((p) => [p.id, p.name]));
  const assinaturaDa = new Map(dados.assinaturas.map((a) => [a.organization_id, a]));
  const limiteLgpd = new Date(agora.getTime() + 5 * DIA_MS).toISOString();

  const leadsPeriodo = agruparPorOrg(dados.leadsDoPeriodo);
  const leadsAbertos = agruparPorOrg(dados.leadsAbertos);
  const consultas = agruparPorOrg(dados.consultas);
  const pagamentos = agruparPorOrg(dados.pagamentos);
  const comandas = agruparPorOrg(dados.comandas);
  const comissoes = agruparPorOrg(dados.comissoes);
  const conversasNovas = agruparPorOrg(dados.conversasNovas);
  const aguardando = agruparPorOrg(dados.conversasAguardando);
  const canais = agruparPorOrg(dados.canais);
  const ia = agruparPorOrg(dados.chamadasDeIa);
  const automacoes = agruparPorOrg(dados.execucoesDeAutomacao);
  const lgpd = agruparPorOrg(dados.lgpdAbertos);

  const organizacoes: MetricasDaOrganizacao[] = dados.organizacoes.map((org) => {
    const lp = leadsPeriodo.get(org.id) ?? [];
    const la = leadsAbertos.get(org.id) ?? [];
    const cs = consultas.get(org.id) ?? [];
    const pg = pagamentos.get(org.id) ?? [];
    const cm = comandas.get(org.id) ?? [];
    const co = comissoes.get(org.id) ?? [];
    const chamadas = ia.get(org.id) ?? [];
    const ass = assinaturaDa.get(org.id);

    const porEtapa = contarPor(la, (l) => l.stage_id ?? "");
    const abertosPorEtapa = Object.entries(porEtapa)
      .map(([stageId, quantidade]) => {
        const etapa = nomeDaEtapa.get(stageId);
        return {
          funil: etapa ? (nomeDoFunil.get(etapa.pipeline_id) ?? "—") : "—",
          etapa: etapa?.name ?? "(sem etapa)",
          quantidade,
        };
      })
      .sort((a, b) => b.quantidade - a.quantidade);

    const repassePorPessoa = new Map<string, RepasseDoProfissional>();
    for (const c of co) {
      const chave = c.attendant_user_id ?? "";
      const atual =
        repassePorPessoa.get(chave) ??
        ({
          profissional: (c.attendant_user_id && dados.nomesDaEquipe[c.attendant_user_id]) || "(sem nome)",
          comissoes: 0,
          total_cents: 0,
          pendente_cents: 0,
          pago_cents: 0,
          estornado_cents: 0,
        } satisfies RepasseDoProfissional);
      const valor = c.amount_cents ?? 0;
      atual.comissoes += 1;
      if (c.status === "reversed") atual.estornado_cents += valor;
      else {
        atual.total_cents += valor;
        if (c.status === "paid") atual.pago_cents += valor;
        else atual.pendente_cents += valor;
      }
      repassePorPessoa.set(chave, atual);
    }

    const entrada = soma(chamadas.map((c) => c.input_tokens));
    const saida = soma(chamadas.map((c) => c.output_tokens));
    const finalizadas = cm.filter((c) => dentro(c.finalized_at, janela) && !c.cancelled_at);
    const pagas = pg.filter((p) => dentro(p.pago_em, janela));
    const lg = lgpd.get(org.id) ?? [];

    return {
      id: org.id,
      nome: org.display_name,
      slug: org.slug,
      status: org.status,
      criada_em: org.created_at,
      assinatura: ass
        ? { estado: ass.estado, proximo_vencimento: ass.proximo_vencimento, vencida_desde: ass.vencida_desde }
        : null,
      leads: {
        novos: lp.filter((l) => dentro(l.created_at, janela)).length,
        ganhos: lp.filter((l) => l.status === "won" && dentro(l.closed_at, janela)).length,
        perdidos: lp.filter((l) => l.status === "lost" && dentro(l.closed_at, janela)).length,
        abertos_agora: la.length,
        abertos_por_etapa: abertosPorEtapa,
      },
      consultas: {
        marcadas_no_periodo: cs.filter((c) => dentro(c.created_at, janela)).length,
        do_periodo_por_status: contarPor(
          cs.filter((c) => dentro(c.starts_at, janela)),
          (c) => c.status,
        ),
      },
      pagamentos_de_consulta: {
        cobrancas_criadas: pg.filter((p) => dentro(p.created_at, janela)).length,
        pagas: pagas.length,
        valor_pago_cents: soma(pagas.map((p) => p.valor_cents)),
        por_situacao: contarPor(
          pg.filter((p) => dentro(p.created_at, janela)),
          (p) => p.situacao,
        ),
      },
      comandas: {
        finalizadas: finalizadas.length,
        valor_finalizado_cents: soma(finalizadas.map((c) => c.total_cents)),
        canceladas: cm.filter((c) => dentro(c.cancelled_at, janela)).length,
      },
      repasse: [...repassePorPessoa.values()].sort((a, b) => b.total_cents - a.total_cents),
      conversas: {
        novas: (conversasNovas.get(org.id) ?? []).length,
        aguardando_resposta_ha_10_min: (aguardando.get(org.id) ?? []).length,
      },
      whatsapp: { numeros_por_status: contarPor(canais.get(org.id) ?? [], (c) => c.status) },
      ia: {
        chamadas: chamadas.length,
        tokens_entrada: entrada,
        tokens_saida: saida,
        tokens_medios_por_chamada: chamadas.length ? Math.round((entrada + saida) / chamadas.length) : 0,
        custo_usd_cents: Math.round(soma(chamadas.map((c) => c.cost_cents)) * 100) / 100,
        chamadas_sem_preco: chamadas.filter((c) => c.cost_cents == null).length,
      },
      automacoes: {
        execucoes: (automacoes.get(org.id) ?? []).length,
        falhas: (automacoes.get(org.id) ?? []).filter((a) => a.status === "failed").length,
      },
      lgpd: {
        pedidos_abertos: lg.length,
        vencendo_em_5_dias_ou_vencidos: lg.filter((p) => !!p.due_at && p.due_at < limiteLgpd).length,
      },
    };
  });

  const somar = (f: (o: MetricasDaOrganizacao) => number) => organizacoes.reduce((t, o) => t + f(o), 0);
  const dias = Math.round((Date.parse(janela.ate) - Date.parse(janela.desde)) / DIA_MS);

  return {
    gerado_em: agora.toISOString(),
    periodo: { dias, desde: janela.desde, ate: janela.ate },
    observacoes: [
      "Valores em _cents: dividir por 100. Consultas e comandas em reais (BRL); custo de IA em dólar (USD).",
      "Somente números agregados: nenhum dado de paciente ou contato sai daqui.",
      "Leads abertos, conversas aguardando, WhatsApp e LGPD são o retrato de AGORA; o resto é do período.",
    ],
    plataforma: {
      organizacoes: organizacoes.length,
      organizacoes_por_status: contarPor(organizacoes, (o) => o.status),
      assinaturas_por_estado: contarPor(dados.assinaturas, (a) => a.estado),
      totais: {
        leads_novos: somar((o) => o.leads.novos),
        leads_ganhos: somar((o) => o.leads.ganhos),
        consultas_marcadas: somar((o) => o.consultas.marcadas_no_periodo),
        valor_pago_em_consultas_cents: somar((o) => o.pagamentos_de_consulta.valor_pago_cents),
        valor_de_comandas_finalizadas_cents: somar((o) => o.comandas.valor_finalizado_cents),
        conversas_novas: somar((o) => o.conversas.novas),
        conversas_aguardando_resposta: somar((o) => o.conversas.aguardando_resposta_ha_10_min),
        chamadas_de_ia: somar((o) => o.ia.chamadas),
        custo_de_ia_usd_cents: Math.round(somar((o) => o.ia.custo_usd_cents) * 100) / 100,
        falhas_de_automacao: somar((o) => o.automacoes.falhas),
        lgpd_vencendo: somar((o) => o.lgpd.vencendo_em_5_dias_ou_vencidos),
      },
    },
    organizacoes,
  };
}

type Consulta = PromiseLike<{ data: unknown[] | null; error: unknown }>;

/**
 * Lê tudo o que o boletim precisa. Cada leitura pede SÓ as colunas que o
 * agregado usa — nenhuma coluna com dado pessoal é pedida.
 */
export async function lerDadosBrutos(
  admin: SupabaseClient,
  janela: Janela,
  agora: Date,
): Promise<DadosBrutos> {
  // Leitura paginada por id (ordem estável); `filtro` acrescenta os where.
  const ler = <T extends { id: string }>(
    tabela: string,
    colunas: string,
    filtro: (q: any) => any = (q) => q, // eslint-disable-line @typescript-eslint/no-explicit-any
  ) =>
    lerPaginasDeUso<T>((depois, tamanho) => {
      let q = filtro(admin.from(tabela).select(colunas));
      if (depois !== null) q = q.gt("id", depois);
      return q.order("id", { ascending: true }).limit(tamanho) as Consulta as PromiseLike<{
        data: T[] | null;
        error: unknown;
      }>;
    });

  const noPeriodo = (coluna: string) => (q: any) => q.gte(coluna, janela.desde).lt(coluna, janela.ate); // eslint-disable-line @typescript-eslint/no-explicit-any
  const ha10min = new Date(agora.getTime() - 10 * 60 * 1000).toISOString();

  const [
    organizacoes,
    assinaturas,
    pipelines,
    etapas,
    leadsCriados,
    leadsFechados,
    leadsAbertos,
    consultasPorInicio,
    consultasPorCriacao,
    pagamentosCriados,
    pagamentosPagos,
    comandasFinalizadas,
    comandasCanceladas,
    comissoes,
    conversasNovas,
    conversasAguardando,
    canais,
    chamadasDeIa,
    execucoesDeAutomacao,
    lgpdAbertos,
  ] = await Promise.all([
    ler<DadosBrutos["organizacoes"][number]>("organizations", "id, display_name, slug, status, created_at"),
    // Uma linha por organização (a chave é organization_id, não há `id`):
    // leitura única, sem paginação. Erro vira lista vazia — o módulo de
    // cobrança é opcional numa instalação.
    Promise.resolve(
      admin
        .from("cobranca_assinaturas")
        .select("organization_id, estado, proximo_vencimento, vencida_desde")
        .limit(10_000),
    ).then(({ data, error }) => (error ? [] : ((data ?? []) as DadosBrutos["assinaturas"]))),
    ler<DadosBrutos["pipelines"][number]>("crm_pipelines", "id, name"),
    ler<DadosBrutos["etapas"][number]>("crm_stages", "id, name, pipeline_id"),
    ler<DadosBrutos["leadsDoPeriodo"][number]>(
      "crm_leads",
      "id, organization_id, status, created_at, closed_at",
      noPeriodo("created_at"),
    ),
    ler<DadosBrutos["leadsDoPeriodo"][number]>(
      "crm_leads",
      "id, organization_id, status, created_at, closed_at",
      noPeriodo("closed_at"),
    ),
    ler<DadosBrutos["leadsAbertos"][number]>("crm_leads", "id, organization_id, stage_id", (q) =>
      q.eq("status", "open"),
    ),
    ler<DadosBrutos["consultas"][number]>(
      "calendar_appointments",
      "id, organization_id, status, starts_at, created_at",
      noPeriodo("starts_at"),
    ),
    ler<DadosBrutos["consultas"][number]>(
      "calendar_appointments",
      "id, organization_id, status, starts_at, created_at",
      noPeriodo("created_at"),
    ),
    ler<DadosBrutos["pagamentos"][number]>(
      "consulta_pagamentos",
      "id, organization_id, situacao, valor_cents, pago_em, created_at",
      noPeriodo("created_at"),
    ).catch(() => []),
    ler<DadosBrutos["pagamentos"][number]>(
      "consulta_pagamentos",
      "id, organization_id, situacao, valor_cents, pago_em, created_at",
      noPeriodo("pago_em"),
    ).catch(() => []),
    ler<DadosBrutos["comandas"][number]>(
      "sales",
      "id, organization_id, status, total_cents, finalized_at, cancelled_at",
      noPeriodo("finalized_at"),
    ),
    ler<DadosBrutos["comandas"][number]>(
      "sales",
      "id, organization_id, status, total_cents, finalized_at, cancelled_at",
      noPeriodo("cancelled_at"),
    ),
    ler<DadosBrutos["comissoes"][number]>(
      "commissions",
      "id, organization_id, attendant_user_id, amount_cents, status",
      noPeriodo("created_at"),
    ),
    ler<DadosBrutos["conversasNovas"][number]>("conversations", "id, organization_id", noPeriodo("created_at")),
    // Mesmo critério do painel do admin (`/api/v1/admin/dashboard/kpis`).
    ler<DadosBrutos["conversasAguardando"][number]>("conversations", "id, organization_id", (q) =>
      q.eq("status", "pending").lt("last_inbound_at", ha10min),
    ),
    ler<DadosBrutos["canais"][number]>("channel_sessions", "id, organization_id, status"),
    ler<DadosBrutos["chamadasDeIa"][number]>(
      "llm_calls",
      "id, organization_id, input_tokens, output_tokens, cost_cents",
      noPeriodo("created_at"),
    ),
    ler<DadosBrutos["execucoesDeAutomacao"][number]>(
      "automation_rule_runs",
      "id, organization_id, status",
      noPeriodo("created_at"),
    ),
    ler<DadosBrutos["lgpdAbertos"][number]>("lgpd_requests", "id, organization_id, due_at", (q) =>
      q.is("completed_at", null),
    ),
  ]);

  // Um lead criado E fechado no período aparece nas duas leituras: une por id.
  const unir = <T extends { id: string }>(...listas: T[][]) => [
    ...new Map(listas.flat().map((l) => [l.id, l])).values(),
  ];

  const nomesDaEquipe: Record<string, string | null> = {};
  const pessoas = [...new Set(comissoes.map((c) => c.attendant_user_id).filter((p): p is string => !!p))];
  await Promise.all(
    pessoas.map(async (id) => {
      try {
        const { data } = await admin.auth.admin.getUserById(id);
        const meta = data?.user?.user_metadata as { full_name?: string } | undefined;
        nomesDaEquipe[id] = meta?.full_name ?? null;
      } catch {
        nomesDaEquipe[id] = null;
      }
    }),
  );

  return {
    organizacoes,
    assinaturas,
    pipelines,
    etapas,
    leadsDoPeriodo: unir(leadsCriados, leadsFechados),
    leadsAbertos,
    consultas: unir(consultasPorInicio, consultasPorCriacao),
    pagamentos: unir(pagamentosCriados, pagamentosPagos),
    comandas: unir(comandasFinalizadas, comandasCanceladas),
    comissoes,
    conversasNovas,
    conversasAguardando,
    canais,
    chamadasDeIa,
    execucoesDeAutomacao,
    lgpdAbertos,
    nomesDaEquipe,
  };
}
