/**
 * O boletim da plataforma nasce FECHADO, como o provisionamento: sem
 * `PLATFORM_METRICS_SECRET` a rota não existe. Depois, a ordem das guardas:
 * limite antes do segredo, segredo antes de ler o banco.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as MetricasModule from "@/lib/plataforma/metricas";

const h = vi.hoisted(() => ({
  env: { PLATFORM_METRICS_SECRET: "" },
  limite: vi.fn(),
  espiar: vi.fn(),
  ler: vi.fn(),
}));

vi.mock("@/lib/env", () => ({ env: h.env }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: h.limite, peekRateLimit: h.espiar }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/plataforma/metricas", async (original) => {
  const real = await original<typeof MetricasModule>();
  return { ...real, lerDadosBrutos: h.ler };
});

const { GET } = await import("./route");

const SEGREDO = "m".repeat(40);

function pedido(bearer: string | null, consulta = ""): NextRequest {
  return new NextRequest(`http://localhost/api/v1/plataforma/metricas${consulta}`, {
    headers: {
      "x-forwarded-for": "203.0.113.9",
      ...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }),
    },
  });
}

const DADOS = {
  organizacoes: [{ id: "o1", display_name: "Clínica", slug: "c", status: "active", created_at: "2026-11-01T00:00:00Z" }],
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

beforeEach(() => {
  h.env.PLATFORM_METRICS_SECRET = SEGREDO;
  h.limite.mockReset().mockResolvedValue(undefined);
  h.espiar.mockReset().mockResolvedValue(0);
  h.ler.mockReset().mockResolvedValue(DADOS);
});

describe("GET /api/v1/plataforma/metricas", () => {
  it("sem segredo configurado, a rota não existe (404) para ninguém", async () => {
    h.env.PLATFORM_METRICS_SECRET = "";
    expect((await GET(pedido(SEGREDO))).status).toBe(404);
    expect((await GET(pedido(null))).status).toBe(404);
    expect(h.ler).not.toHaveBeenCalled();
  });

  it("segredo curto demais também deixa a rota desligada", async () => {
    h.env.PLATFORM_METRICS_SECRET = "curto";
    expect((await GET(pedido("curto"))).status).toBe(404);
  });

  it("bearer errado ou ausente: 401, conta a falha e não lê o banco", async () => {
    expect((await GET(pedido("errado"))).status).toBe(401);
    expect((await GET(pedido(null))).status).toBe(401);
    expect(h.limite).toHaveBeenCalledTimes(2);
    expect(h.ler).not.toHaveBeenCalled();
  });

  it("excesso de falhas: 429 antes de conferir o segredo", async () => {
    h.espiar.mockResolvedValue(10);
    const res = await GET(pedido(SEGREDO));
    expect(res.status).toBe(429);
    expect(h.ler).not.toHaveBeenCalled();
  });

  it("`dias` inválido: 400", async () => {
    expect((await GET(pedido(SEGREDO, "?dias=500"))).status).toBe(400);
  });

  it("segredo certo: 200 com o boletim e sem cache", async () => {
    const res = await GET(pedido(SEGREDO, "?dias=7"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const corpo = (await res.json()) as { data: { periodo: { dias: number }; organizacoes: unknown[] } };
    expect(corpo.data.periodo.dias).toBe(7);
    expect(corpo.data.organizacoes).toHaveLength(1);
  });

  it("falha ao ler o banco vira 500 sem detalhe interno", async () => {
    h.ler.mockRejectedValue(new Error("boom interno"));
    const res = await GET(pedido(SEGREDO));
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("boom interno");
  });
});
