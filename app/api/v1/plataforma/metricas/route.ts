/**
 * GET /api/v1/plataforma/metricas — o boletim de números da instalação
 * inteira, para o agente Analista do Paperclip (ou qualquer leitor do dono).
 *
 * Mesmo desenho de `POST /api/v1/tenants/provision`: a chave é do DONO DA
 * INSTALAÇÃO (`PLATFORM_METRICS_SECRET` no `.env`, 32+ caracteres), nunca uma
 * chave de organização, e a rota nasce DESLIGADA — sem o segredo ela responde
 * 404. O limite conta FALHAS por IP (quem tenta adivinhar o segredo).
 *
 * Só leitura e só números por organização (ver `lib/plataforma/metricas.ts`):
 * nenhum dado de paciente ou contato sai daqui. O `organization_id` não vem do
 * cliente: a rota percorre todas as organizações por definição, e cada número
 * é agrupado pelo organization_id da própria linha.
 *
 * `?dias=` escolhe a janela (1 a 90, padrão 1 = últimas 24 horas).
 */
import { randomUUID, timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";

import { checkRateLimit, peekRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { fail, ok } from "@/lib/api/wrappers";
import { env } from "@/lib/env";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { logger } from "@/lib/logger";
import { extractBearer } from "@/lib/mcp/auth";
import { agregarMetricas, lerDadosBrutos, lerDias } from "@/lib/plataforma/metricas";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const TAMANHO_MINIMO_DO_SEGREDO = 32;
const FALHAS_POR_MINUTO = 10;
const DIA_MS = 24 * 60 * 60 * 1000;

function segredoDaInstalacao(): string | null {
  const segredo = (env.PLATFORM_METRICS_SECRET ?? "").trim();
  return segredo.length >= TAMANHO_MINIMO_DO_SEGREDO ? segredo : null;
}

function bearerConfere(req: NextRequest, esperado: string): boolean {
  const recebido = extractBearer(req.headers.get("authorization")) ?? "";
  const a = Buffer.from(recebido);
  const b = Buffer.from(esperado);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  const esperado = segredoDaInstalacao();
  if (!esperado) return fail("not_found", "Not found.", 404, { requestId });

  const ip = ipDoCliente(req.headers);
  const balde = ip === null ? null : `plataforma_metricas:falha:ip:${ip}`;
  const falhas = balde === null ? 0 : await peekRateLimit(balde, 60);
  if (balde !== null && falhas >= FALHAS_POR_MINUTO) {
    return fail("rate_limited", "Too many requests.", 429, {
      requestId,
      headers: { "Retry-After": "60" },
    });
  }

  if (!bearerConfere(req, esperado)) {
    if (balde !== null) await checkRateLimit(balde, FALHAS_POR_MINUTO, 60);
    return fail("unauthenticated", "Credencial inválida.", 401, { requestId });
  }

  const dias = lerDias(req.nextUrl.searchParams.get("dias"));
  if (dias === null) {
    return fail("validation_error", "`dias` deve ser um número inteiro de 1 a 90.", 400, { requestId });
  }

  const agora = new Date();
  const janela = {
    desde: new Date(agora.getTime() - dias * DIA_MS).toISOString(),
    ate: agora.toISOString(),
  };

  try {
    const dados = await lerDadosBrutos(createAdminClient(), janela, agora);
    const metricas = agregarMetricas(dados, janela, agora);
    // Registro de quem leu (sem o conteúdo): leitura da instalação inteira.
    logger.info("plataforma_metricas_lidas", {
      requestId,
      ip,
      dias,
      organization_id: "todas",
      organizacoes: metricas.organizacoes.length,
    });
    return ok(metricas, { requestId, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    logger.error("plataforma_metricas_falhou", {
      requestId,
      err: err instanceof Error ? err.message : String(err),
    });
    return fail("db_error", "Não foi possível montar as métricas.", 500, { requestId });
  }
}
