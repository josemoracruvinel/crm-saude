/**
 * O boletim da plataforma: números certos por organização, janela respeitada e
 * NENHUM dado pessoal na saída (só a equipe aparece, no repasse).
 */
import { describe, expect, it } from "vitest";

import { agregarMetricas, lerDias, type DadosBrutos } from "./metricas";

const AGORA = new Date("2026-12-01T10:00:00.000Z");
const JANELA = { desde: "2026-11-30T10:00:00.000Z", ate: "2026-12-01T10:00:00.000Z" };
const DENTRO = "2026-12-01T08:00:00.000Z";
const FORA = "2026-11-20T08:00:00.000Z";

function vazio(): DadosBrutos {
  return {
    organizacoes: [],
    assinaturas: [],
    pipelines: [],
    etapas: [],
    leadsDoPeriodo: [],
    leadsAbertos: [],
    consultas: [],
    pagamentos: [],
    comandas: [],
    comissoes: [],
    conversasNovas: [],
    conversasAguardando: [],
    canais: [],
    chamadasDeIa: [],
    execucoesDeAutomacao: [],
    lgpdAbertos: [],
    nomesDaEquipe: {},
  };
}

const A = "org-a";
const B = "org-b";

function exemplo(): DadosBrutos {
  const d = vazio();
  d.organizacoes = [
    { id: A, display_name: "Clínica A", slug: "a", status: "active", created_at: FORA },
    { id: B, display_name: "Clínica B", slug: "b", status: "active", created_at: FORA },
  ];
  d.assinaturas = [{ organization_id: A, estado: "ativa", proximo_vencimento: null, vencida_desde: null }];
  d.pipelines = [{ id: "p1", name: "Pacientes" }];
  d.etapas = [
    { id: "s1", name: "Escolhendo horário", pipeline_id: "p1" },
    { id: "s2", name: "Consulta agendada", pipeline_id: "p1" },
  ];
  d.leadsDoPeriodo = [
    { id: "l1", organization_id: A, status: "open", created_at: DENTRO, closed_at: null },
    { id: "l2", organization_id: A, status: "won", created_at: FORA, closed_at: DENTRO },
    { id: "l3", organization_id: A, status: "lost", created_at: DENTRO, closed_at: DENTRO },
  ];
  d.leadsAbertos = [
    { id: "l1", organization_id: A, stage_id: "s1" },
    { id: "l9", organization_id: A, stage_id: "s1" },
    { id: "l8", organization_id: A, stage_id: "s2" },
  ];
  d.consultas = [
    { id: "c1", organization_id: A, status: "confirmed", starts_at: DENTRO, created_at: FORA },
    { id: "c2", organization_id: A, status: "no_show", starts_at: DENTRO, created_at: DENTRO },
    { id: "c3", organization_id: A, status: "scheduled", starts_at: "2026-12-05T12:00:00.000Z", created_at: DENTRO },
  ];
  d.pagamentos = [
    { id: "g1", organization_id: A, situacao: "pago", valor_cents: 20000, pago_em: DENTRO, created_at: DENTRO },
    { id: "g2", organization_id: A, situacao: "pendente", valor_cents: 20000, pago_em: null, created_at: DENTRO },
  ];
  d.comandas = [
    { id: "v1", organization_id: A, status: "finalized", total_cents: 20000, finalized_at: DENTRO, cancelled_at: null },
    { id: "v2", organization_id: A, status: "cancelled", total_cents: 5000, finalized_at: null, cancelled_at: DENTRO },
  ];
  d.comissoes = [
    { id: "k1", organization_id: A, attendant_user_id: "u1", amount_cents: 12000, status: "pending" },
    { id: "k2", organization_id: A, attendant_user_id: "u1", amount_cents: 6000, status: "paid" },
    { id: "k3", organization_id: A, attendant_user_id: "u1", amount_cents: 3000, status: "reversed" },
  ];
  d.nomesDaEquipe = { u1: "Dra. Teste" };
  d.conversasNovas = [{ id: "cv1", organization_id: B }];
  d.conversasAguardando = [{ id: "cv1", organization_id: B }];
  d.canais = [
    { id: "w1", organization_id: A, status: "WORKING" },
    { id: "w2", organization_id: B, status: "FAILED" },
  ];
  d.chamadasDeIa = [
    { id: "i1", organization_id: A, input_tokens: 100_000, output_tokens: 1_000, cost_cents: 4.4 },
    { id: "i2", organization_id: A, input_tokens: 50_000, output_tokens: 1_000, cost_cents: null },
  ];
  d.execucoesDeAutomacao = [
    { id: "x1", organization_id: B, status: "success" },
    { id: "x2", organization_id: B, status: "failed" },
  ];
  d.lgpdAbertos = [
    { id: "r1", organization_id: B, due_at: "2026-12-03T00:00:00.000Z" },
    { id: "r2", organization_id: B, due_at: "2026-12-30T00:00:00.000Z" },
  ];
  return d;
}

describe("agregarMetricas", () => {
  const m = agregarMetricas(exemplo(), JANELA, AGORA);
  const a = m.organizacoes.find((o) => o.id === A)!;
  const b = m.organizacoes.find((o) => o.id === B)!;

  it("conta leads do período e abertos por etapa", () => {
    expect(a.leads).toMatchObject({ novos: 2, ganhos: 1, perdidos: 1, abertos_agora: 3 });
    expect(a.leads.abertos_por_etapa[0]).toEqual({ funil: "Pacientes", etapa: "Escolhendo horário", quantidade: 2 });
  });

  it("separa consultas marcadas no período das que acontecem no período", () => {
    expect(a.consultas.marcadas_no_periodo).toBe(2);
    expect(a.consultas.do_periodo_por_status).toEqual({ confirmed: 1, no_show: 1 });
  });

  it("soma pagamentos, comandas e o repasse por profissional (estorno à parte)", () => {
    expect(a.pagamentos_de_consulta).toMatchObject({ cobrancas_criadas: 2, pagas: 1, valor_pago_cents: 20000 });
    expect(a.comandas).toEqual({ finalizadas: 1, valor_finalizado_cents: 20000, canceladas: 1 });
    expect(a.repasse).toEqual([
      {
        profissional: "Dra. Teste",
        comissoes: 3,
        total_cents: 18000,
        pendente_cents: 12000,
        pago_cents: 6000,
        estornado_cents: 3000,
      },
    ]);
  });

  it("mede IA, conversas, WhatsApp, automações e LGPD", () => {
    expect(a.ia).toMatchObject({ chamadas: 2, tokens_medios_por_chamada: 76_000, custo_usd_cents: 4.4, chamadas_sem_preco: 1 });
    expect(b.conversas).toEqual({ novas: 1, aguardando_resposta_ha_10_min: 1 });
    expect(b.whatsapp.numeros_por_status).toEqual({ FAILED: 1 });
    expect(b.automacoes).toEqual({ execucoes: 2, falhas: 1 });
    expect(b.lgpd).toEqual({ pedidos_abertos: 2, vencendo_em_5_dias_ou_vencidos: 1 });
  });

  it("totaliza a plataforma e informa o período", () => {
    expect(m.periodo.dias).toBe(1);
    expect(m.plataforma.organizacoes).toBe(2);
    expect(m.plataforma.assinaturas_por_estado).toEqual({ ativa: 1 });
    expect(m.plataforma.totais).toMatchObject({ leads_novos: 2, conversas_aguardando_resposta: 1, falhas_de_automacao: 1 });
  });

  it("organização sem dados aparece zerada, sem quebrar", () => {
    const d = vazio();
    d.organizacoes = [{ id: "z", display_name: "Vazia", slug: "z", status: "active", created_at: FORA }];
    const z = agregarMetricas(d, JANELA, AGORA).organizacoes[0]!;
    expect(z.leads.novos).toBe(0);
    expect(z.ia.tokens_medios_por_chamada).toBe(0);
    expect(z.assinatura).toBeNull();
  });

  it("a saída não carrega ids de contato nem campos de pessoa", () => {
    const texto = JSON.stringify(m);
    for (const proibido of ["contact_id", "phone", "email", "telefone", "l1", "c1", "g1", "cv1"]) {
      expect(texto).not.toContain(`"${proibido}"`);
    }
  });
});

describe("lerDias", () => {
  it("aceita 1 a 90 e usa 1 quando vazio", () => {
    expect(lerDias(null)).toBe(1);
    expect(lerDias("")).toBe(1);
    expect(lerDias("7")).toBe(7);
    expect(lerDias("90")).toBe(90);
  });
  it("recusa o resto", () => {
    for (const v of ["0", "91", "-1", "7.5", "abc", "100"]) expect(lerDias(v)).toBeNull();
  });
});
