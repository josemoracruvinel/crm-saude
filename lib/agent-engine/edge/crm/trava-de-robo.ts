/**
 * TRAVA DE ROBÔ — a IA não conversa em laço com outro robô.
 *
 * Medido em produção (02/12/2026): um número reaproveitado recebeu o atendimento
 * automático de uma operadora. A IA respondeu, o robô respondeu de volta em 2–7 s,
 * e o par trocou 31 mensagens em 12 minutos — cada turno da IA custa várias
 * chamadas ao modelo (turno, checkpoint, promessa, jailbreak, etapa). Nenhuma
 * pessoa lia aquilo.
 *
 * A régua é de TEMPO, não de texto: robô responde instantaneamente e sem parar;
 * gente lê, pensa e digita. A conversa trava quando, na janela recente, as DUAS
 * coisas acontecem:
 *
 *   • a IA já respondeu `MIN_RESPOSTAS_DA_IA` vezes; e
 *   • `MIN_RESPOSTAS_INSTANTANEAS` mensagens recebidas chegaram até
 *     `SEGUNDOS_INSTANTANEO` depois de uma resposta da IA.
 *
 * Exigir as duas evita travar quem só manda várias mensagens curtas seguidas
 * (rajada de gente, sem a IA no meio) e quem conversa rápido uma ou duas vezes.
 *
 * Ao travar, o drain passa a conversa para uma pessoa pelo MESMO caminho do
 * handoff (`performHumanHandoff`: força humano, silencia a IA, cancela follow-ups
 * e abre aviso na Central) e NÃO enfileira o turno — a decisão é tomada antes de
 * qualquer chamada ao modelo, então a trava em si não gasta nada. Quem decide
 * devolver à IA é a pessoa, pela tela, como em qualquer passagem.
 *
 * Falha de consulta NÃO trava (devolve `false`): um lead real pode estar
 * esperando, e o turno segue como antes.
 */
import type pg from 'pg';

import { performHumanHandoff } from '../../agent/human-handoff';
import type { Logger } from '../../obs/logger';

export const JANELA_DA_TRAVA_MIN = 10;
export const MIN_RESPOSTAS_DA_IA = 5;
export const MIN_RESPOSTAS_INSTANTANEAS = 4;
export const SEGUNDOS_INSTANTANEO = 8;

export const MOTIVO_TRAVA_DE_ROBO = 'robo_em_laco';

export interface MensagemDaJanela {
  direction: 'inbound' | 'outbound' | string;
  /** `messages.sent_via` — `'ai'` é resposta da IA. */
  sent_via: string | null;
  /** Momento da mensagem (`coalesce(sent_at, created_at)`). */
  em: Date;
}

export interface DecisaoDaTravaDeRobo {
  travar: boolean;
  respostasDaIa: number;
  respostasInstantaneas: number;
}

/**
 * Regra pura. `mensagens` em qualquer ordem; só as da janela contam.
 */
export function decidirTravaDeRobo(
  mensagens: readonly MensagemDaJanela[],
  agora: Date = new Date(),
): DecisaoDaTravaDeRobo {
  const inicio = agora.getTime() - JANELA_DA_TRAVA_MIN * 60_000;
  const ordenadas = mensagens
    .filter((m) => Number.isFinite(m.em.getTime()) && m.em.getTime() >= inicio)
    .slice()
    .sort((a, b) => a.em.getTime() - b.em.getTime());

  let respostasDaIa = 0;
  let respostasInstantaneas = 0;
  let ultimaDaIa: number | null = null;

  for (const m of ordenadas) {
    const t = m.em.getTime();
    if (m.direction === 'outbound') {
      if (m.sent_via === 'ai') {
        respostasDaIa += 1;
        ultimaDaIa = t;
      } else {
        // Uma pessoa da equipe (ou automação) falou no meio: o "pingue-pongue"
        // com a IA recomeça a contar a partir da próxima resposta dela.
        ultimaDaIa = null;
      }
      continue;
    }
    if (m.direction === 'inbound' && ultimaDaIa !== null) {
      const segundos = (t - ultimaDaIa) / 1000;
      if (segundos >= 0 && segundos <= SEGUNDOS_INSTANTANEO) respostasInstantaneas += 1;
      // Cada resposta da IA vale para UMA chegada: a segunda mensagem de uma
      // rajada não conta outra vez.
      ultimaDaIa = null;
    }
  }

  return {
    travar: respostasDaIa >= MIN_RESPOSTAS_DA_IA && respostasInstantaneas >= MIN_RESPOSTAS_INSTANTANEAS,
    respostasDaIa,
    respostasInstantaneas,
  };
}

/**
 * Lê a janela da conversa e, se for laço com robô, passa para uma pessoa.
 * Devolve `true` quando travou (o chamador NÃO deve enfileirar o turno).
 */
export async function aplicarTravaDeRobo(
  pool: pg.Pool,
  ids: { organizationId: string; conversationId: string; contactId: string },
  log: Logger,
): Promise<boolean> {
  let decisao: DecisaoDaTravaDeRobo;
  try {
    const { rows: conversa } = await pool.query<{ silenciada: boolean }>(
      `select (bot_silenced_until is not null and bot_silenced_until > now()) as silenciada
         from conversations where organization_id = $1 and id = $2`,
      [ids.organizationId, ids.conversationId],
    );
    // Já silenciada: o turno é barrado adiante; não há o que travar de novo.
    if (conversa[0] === undefined || conversa[0].silenciada) return false;

    const { rows } = await pool.query<{ direction: string; sent_via: string | null; em: Date }>(
      `select direction, sent_via, coalesce(sent_at, created_at) as em
         from messages
        where organization_id = $1 and conversation_id = $2
          and coalesce(sent_at, created_at) >= now() - ($3 * interval '1 minute')
        order by coalesce(sent_at, created_at) desc
        limit 80`,
      [ids.organizationId, ids.conversationId, JANELA_DA_TRAVA_MIN],
    );
    decisao = decidirTravaDeRobo(rows.map((r) => ({ direction: r.direction, sent_via: r.sent_via, em: new Date(r.em) })));
  } catch (err) {
    log.warn('trava de robô: consulta falhou — turno segue', {
      conversation_id: ids.conversationId,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 160),
    });
    return false;
  }

  if (!decisao.travar) return false;

  await performHumanHandoff(
    pool,
    { tenantId: ids.organizationId, leadId: ids.contactId, conversationId: ids.conversationId },
    {
      reason: MOTIVO_TRAVA_DE_ROBO,
      inboxTitle: 'Parece um robô: a IA parou nesta conversa',
      conversationSummary:
        `A IA respondeu ${decisao.respostasDaIa} vezes em ${JANELA_DA_TRAVA_MIN} minutos e ` +
        `${decisao.respostasInstantaneas} respostas chegaram em até ${SEGUNDOS_INSTANTANEO} segundos — ` +
        'ritmo de atendimento automático, não de uma pessoa. A IA foi tirada desta conversa para não gastar à toa. ' +
        'Se for uma pessoa de verdade, devolva a conversa para a IA.',
      log,
    },
  );
  log.info('trava de robô: conversa passada para uma pessoa (sem gasto de IA)', {
    conversation_id: ids.conversationId,
    respostas_da_ia: decisao.respostasDaIa,
    respostas_instantaneas: decisao.respostasInstantaneas,
  });
  return true;
}
