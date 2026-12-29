/**
 * O quadro que o BANCO semeia em toda empresa nova tem de ser o pacote de clínica
 * do onboarding. São duas listas em duas linguagens (SQL e TypeScript); sem esta
 * cerca, mudar uma deixaria a outra para trás em silêncio, que foi como o quadro
 * de loja sobreviveu à adaptação do produto para clínicas.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { slugDeNome } from "@/lib/leads/stage-editing";
import { PACOTES } from "@/lib/onboarding/pacotes-de-funil";
import { etapasParaGravar } from "@/lib/onboarding/proposta-de-funil";

/** A ÚLTIMA definição do arquivo: é a que vale depois de aplicá-lo inteiro. */
function semente(arquivo: string): string {
  const sql = readFileSync(arquivo, "utf8");
  const marca = "function public.fn_seed_default_pipeline_for_org()";
  const inicio = sql.lastIndexOf(marca);
  expect(inicio, arquivo).toBeGreaterThan(-1);
  return sql.slice(inicio, sql.indexOf("end$$;", inicio));
}

const ARQUIVOS = [
  "supabase/baseline.sql",
  "supabase/migrations/20261229180000_9223_quadro_inicial_de_clinica.sql",
];

describe("empresa nova nasce com o quadro de clínica", () => {
  const clinica = PACOTES.find((p) => p.id === "clinica")!;

  it.each(ARQUIVOS)("%s semeia as mesmas etapas do pacote", (arquivo) => {
    const corpo = semente(arquivo);
    const linhas = [...corpo.matchAll(/\('([^']+)',\s*'([^']+)',\s*(\d+),\s*'([^']+)'\)/g)].map(
      ([, nome, slug, position, passo]) => ({ nome, slug, position: Number(position), passo }),
    );
    expect(linhas).toEqual(
      etapasParaGravar(clinica.proposta, slugDeNome).map((e) => ({
        nome: e.nome,
        slug: e.slug,
        position: e.position,
        passo: e.agent_stage_hint,
      })),
    );
    expect(corpo).toContain(`'${clinica.proposta.nome}'`);
    expect(corpo).not.toContain("Carrinho");
  });
});
