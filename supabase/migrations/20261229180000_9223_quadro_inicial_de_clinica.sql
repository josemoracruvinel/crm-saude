-- manifest: **Empresa nova nasce com o quadro de clínica (1.111.0):** `fn_seed_default_pipeline_for_org` deixa de semear o funil de loja ("Pedidos": Carrinho abandonado, Enviado…) e passa a semear "Agendamentos", o pacote `clinica` do onboarding, com `agent_stage_hint` nas sete etapas. Só vale para organização criada daqui em diante; nenhum dado existente é alterado. Idempotente; espelho no fim do apêndice do `supabase/baseline.sql`.
-- ============================================================================
-- O quadro com que TODA empresa nova nasce. O do projeto original era de loja
-- ("Carrinho abandonado", "Enviado"), e só saía se a pessoa concluísse o passo do
-- quadro no wizard. Este produto é para clínicas: nasce o pacote "clinica" de
-- lib/onboarding/pacotes-de-funil.ts, já com o passo da IA em cada etapa. As duas
-- listas têm de ser iguais: tests/unit/quadro-inicial-de-clinica.test.ts cobra.
--
-- NÃO escreve em dado existente: empresa que já existe fica com o quadro que tem.
-- `fn_ligar_funil_pulado` (0621) continua valendo para quem nasceu com o de loja;
-- no quadro novo ela não acha nada a ligar, porque ele já nasce ligado.
create or replace function public.fn_seed_default_pipeline_for_org() returns trigger
  language plpgsql
  set search_path to 'public', 'pg_temp'
as $$
declare
  v_pipeline_id uuid;
begin
  insert into public.crm_pipelines (organization_id, name, slug, is_default, position)
  values (new.id, 'Agendamentos', 'agendamentos', true, 1000)
  returning id into v_pipeline_id;

  insert into public.crm_stages
    (organization_id, pipeline_id, name, slug, position, is_won, is_lost, agent_stage_hint)
  select new.id, v_pipeline_id, t.nome, t.slug, t.posicao, t.passo = 'won', t.passo = 'lost', t.passo
    from (values
      ('Novo contato',       'novo-contato',       1000, 'new'),
      ('Já respondi',        'ja-respondi',        2000, 'contacted'),
      ('Entendendo o caso',  'entendendo-o-caso',  3000, 'qualifying'),
      ('Quer agendar',       'quer-agendar',       4000, 'qualified'),
      ('Escolhendo horário', 'escolhendo-horario', 5000, 'negotiating'),
      ('Consulta marcada',   'consulta-marcada',   6000, 'won'),
      ('Não vai marcar',     'nao-vai-marcar',     7000, 'lost')
    ) as t(nome, slug, posicao, passo);

  return new;
end$$;

notify pgrst, 'reload schema';
