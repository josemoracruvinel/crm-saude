import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * PROGRAMA POR ASSINATURA (Configurações › Financeiro): o link de pagamento do
 * Asaas cujo pagamento libera o início de um programa, e a etapa do funil para
 * onde o card vai. Regra em `lib/pagamento-de-consulta/programa.ts`.
 *
 *   GET — a configuração atual (`null` = desligado). Manager.
 *   PUT — grava `{ link, etapa_id }` (o link inteiro ou só o id) ou desliga com
 *         `{ link: null }`. Admin. A etapa precisa ser desta organização.
 *
 * Mora em `organizations.settings.programa_por_assinatura`: é configuração da
 * organização, sem dado de paciente.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { idDoLink, lerConfigDoPrograma } from "@/lib/pagamento-de-consulta/programa";
import { createAdminClient } from "@/lib/supabase/admin";

const putSchema = z.union([
  z.object({ link: z.string().trim().min(4).max(300), etapa_id: z.string().uuid() }).strict(),
  z.object({ link: z.null() }).strict(),
]);

async function settingsDa(organizationId: string): Promise<Record<string, unknown>> {
  const { data, error } = await createAdminClient()
    .from("organizations")
    .select("settings")
    .eq("id", organizationId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const s = (data as { settings?: unknown } | null)?.settings;
  return s && typeof s === "object" ? { ...(s as Record<string, unknown>) } : {};
}

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "consulta_pagamento" });
  if (!authz.ok) return authz.response;
  try {
    return ok({ programa: lerConfigDoPrograma(await settingsDa(authz.org.orgId)) }, { requestId });
  } catch {
    return fail("internal_error", traduzir("Não consegui ler a configuração do programa.", authz.user.idioma), 500, { requestId });
  }
}

export async function PUT(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "consulta_pagamento" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const organizationId = authz.org.orgId;

  let bruto: unknown;
  try {
    bruto = await req.json();
  } catch {
    return fail("invalid_request", t("Body JSON inválido."), 400, { requestId });
  }
  const parsed = putSchema.safeParse(bruto);
  if (!parsed.success) {
    return fail("validation_failed", t("Informe o link de pagamento do Asaas e a etapa de início."), 422, { requestId });
  }

  const admin = createAdminClient();
  let novo: { link_id: string; etapa_id: string } | null = null;
  if (parsed.data.link !== null) {
    const linkId = idDoLink(parsed.data.link);
    if (!linkId) return fail("validation_failed", t("Esse não parece um link de pagamento do Asaas."), 422, { requestId });
    const { data: etapa, error: erroDaEtapa } = await admin
      .from("crm_stages")
      .select("id, is_archived")
      .eq("organization_id", organizationId)
      .eq("id", parsed.data.etapa_id)
      .maybeSingle();
    if (erroDaEtapa) return fail("internal_error", t("Não consegui conferir a etapa."), 500, { requestId });
    if (!etapa || (etapa as { is_archived: boolean }).is_archived) {
      return fail("validation_failed", t("Essa etapa não existe neste funil."), 422, { requestId });
    }
    novo = { link_id: linkId, etapa_id: parsed.data.etapa_id };
  }

  try {
    const settings = await settingsDa(organizationId);
    if (novo) settings.programa_por_assinatura = novo;
    else delete settings.programa_por_assinatura;
    const { error } = await admin.from("organizations").update({ settings }).eq("id", organizationId);
    if (error) throw new Error(error.message);
  } catch {
    return fail("internal_error", t("Não consegui gravar a configuração do programa."), 500, { requestId });
  }

  await audit({
    action: "consulta_pagamento.programa_configurado",
    actorUserId: authz.user.id,
    organizationId,
    resourceType: "organization",
    resourceId: organizationId,
    requestId,
    metadata: { ligado: novo !== null, etapa_id: novo?.etapa_id ?? null },
  });
  return ok({ programa: novo }, { requestId });
}
