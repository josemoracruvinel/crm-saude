/**
 * O pagamento do link do programa libera o início — e SÓ ele, SÓ uma vez, e só
 * para quem dá para achar com segurança.
 */
import { describe, expect, it, vi } from "vitest";

import type { CobrancaLida, ClienteLido } from "./asaas";
import { idDoLink, lerConfigDoPrograma, processarPagamentoDoPrograma, type ProgramaDeps } from "./programa";

const ORG = "11111111-1111-4111-8111-111111111111";
const ETAPA = "22222222-2222-4222-8222-222222222222";
const PIPE = "33333333-3333-4333-8333-333333333333";
const LINK = "wz59zc9g23uq68nr";

function cobranca(extra: Partial<CobrancaLida> = {}): CobrancaLida {
  return {
    id: "pay_1", situacao: "pago", link: null, vencimento: null, referencia: null, valorCents: 4990,
    linkDePagamento: LINK, assinatura: "sub_1", cliente: "cus_1", ...extra,
  };
}

function montar(o: {
  cobranca?: CobrancaLida;
  cliente?: ClienteLido;
  config?: { link_id: string; etapa_id: string } | null;
  porTelefone?: Record<string, string>;
  porEmail?: Record<string, string>;
  card?: { id: string; stage_position: number } | null;
} = {}) {
  const deps: ProgramaDeps = {
    config: vi.fn(async () => (o.config === undefined ? { link_id: LINK, etapa_id: ETAPA } : o.config)),
    etapa: vi.fn(async () => ({ pipeline_id: PIPE, position: 3000 })),
    contatoPorTelefone: vi.fn(async (_org, tel) => o.porTelefone?.[tel] ?? null),
    contatoPorEmail: vi.fn(async (_org, email) => o.porEmail?.[email] ?? null),
    cardAberto: vi.fn(async () => (o.card === undefined ? { id: "lead_1", stage_position: 1000 } : o.card)),
    moverCard: vi.fn(async () => {}),
    avisaEquipe: vi.fn(async () => {}),
  };
  const asaas = {
    lerCobranca: vi.fn(async () => o.cobranca ?? cobranca()),
    lerCliente: vi.fn(async () => o.cliente ?? { email: null, celular: "61983379437", telefone: null }),
  };
  return { deps, asaas };
}

const rodar = (m: ReturnType<typeof montar>) =>
  processarPagamentoDoPrograma(m.deps, m.asaas, { organizationId: ORG, providerPaymentId: "pay_1" });

describe("processarPagamentoDoPrograma", () => {
  it("pagamento do link, contato achado pelo celular e card antes do início: move para a etapa", async () => {
    const m = montar({ porTelefone: { "61983379437": "contato_1" } });
    expect(await rodar(m)).toBe("programa_iniciado");
    expect(m.deps.moverCard).toHaveBeenCalledWith(ORG, "lead_1", ETAPA);
  });

  it("sem configuração, não lê nada no Asaas", async () => {
    const m = montar({ config: null });
    expect(await rodar(m)).toBe("nao_e_do_programa");
    expect(m.asaas.lerCobranca).not.toHaveBeenCalled();
  });

  it("cobrança de outro link ou avulsa: não é do programa", async () => {
    expect(await rodar(montar({ cobranca: cobranca({ linkDePagamento: "outro" }) }))).toBe("nao_e_do_programa");
    expect(await rodar(montar({ cobranca: cobranca({ linkDePagamento: null }) }))).toBe("nao_e_do_programa");
  });

  it("ainda não pago (vencido, pendente, estornado): não move", async () => {
    for (const situacao of ["pendente", "vencido", "estornado", "cancelado"] as const) {
      const m = montar({ cobranca: cobranca({ situacao }), porTelefone: { "61983379437": "c" } });
      expect(await rodar(m)).toBe("programa_aguardando_pagamento");
      expect(m.deps.moverCard).not.toHaveBeenCalled();
    }
  });

  it("mensalidade seguinte (card já na etapa ou depois): não move de novo", async () => {
    for (const pos of [3000, 4000, 12000]) {
      const m = montar({ porTelefone: { "61983379437": "c" }, card: { id: "lead_1", stage_position: pos } });
      expect(await rodar(m)).toBe("programa_ja_iniciado");
      expect(m.deps.moverCard).not.toHaveBeenCalled();
    }
  });

  it("acha pelo telefone fixo quando o celular não bate, e pelo e-mail por último", async () => {
    const m1 = montar({ cliente: { email: null, celular: "61900000000", telefone: "6133334444" }, porTelefone: { "6133334444": "c" } });
    expect(await rodar(m1)).toBe("programa_iniciado");
    const m2 = montar({ cliente: { email: "ana@x.com", celular: "61900000000", telefone: null }, porEmail: { "ana@x.com": "c" } });
    expect(await rodar(m2)).toBe("programa_iniciado");
  });

  it("ninguém bate: avisa a equipe e não move nada", async () => {
    const m = montar({ cliente: { email: "x@y.com", celular: "61900000000", telefone: null } });
    expect(await rodar(m)).toBe("programa_sem_contato");
    expect(m.deps.avisaEquipe).toHaveBeenCalledWith(ORG, "programa_sem_contato", null);
    expect(m.deps.moverCard).not.toHaveBeenCalled();
  });

  it("contato sem card aberto no funil: avisa a equipe", async () => {
    const m = montar({ porTelefone: { "61983379437": "c" }, card: null });
    expect(await rodar(m)).toBe("programa_sem_card");
    expect(m.deps.avisaEquipe).toHaveBeenCalledWith(ORG, "programa_sem_card", "c");
  });
});

describe("idDoLink e lerConfigDoPrograma", () => {
  it("aceita o link inteiro ou só o id", () => {
    expect(idDoLink("https://www.asaas.com/000/c/wz59zc9g23uq68nr")).toBe(LINK);
    expect(idDoLink("https://www.asaas.com/c/wz59zc9g23uq68nr/")).toBe(LINK);
    expect(idDoLink(LINK)).toBe(LINK);
    expect(idDoLink("https://x.com/<script>")).toBeNull();
  });

  it("configuração torta vale como desligada", () => {
    expect(lerConfigDoPrograma({ programa_por_assinatura: { link_id: LINK, etapa_id: ETAPA } })).toEqual({ link_id: LINK, etapa_id: ETAPA });
    expect(lerConfigDoPrograma({ programa_por_assinatura: { link_id: LINK } })).toBeNull();
    expect(lerConfigDoPrograma(null)).toBeNull();
    expect(lerConfigDoPrograma({})).toBeNull();
  });
});
