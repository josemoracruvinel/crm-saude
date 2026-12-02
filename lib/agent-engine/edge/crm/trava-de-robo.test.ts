import { describe, expect, it } from 'vitest';

import { decidirTravaDeRobo, type MensagemDaJanela } from './trava-de-robo';

const base = Date.parse('2026-12-02T10:00:00Z');
const em = (seg: number) => new Date(base + seg * 1000);
const ia = (seg: number): MensagemDaJanela => ({ direction: 'outbound', sent_via: 'ai', em: em(seg) });
const chega = (seg: number): MensagemDaJanela => ({ direction: 'inbound', sent_via: 'external_device', em: em(seg) });
const equipe = (seg: number): MensagemDaJanela => ({ direction: 'outbound', sent_via: 'user', em: em(seg) });

describe('decidirTravaDeRobo', () => {
  it('trava o laço medido com o robô da operadora (horários reais, 02/12)', () => {
    // 07:00:38 chega · 07:01:09 IA · :16 chega · :18 chega · :36 IA · :39 chega
    // 07:02:05 IA · :09 chega · :10 chega · :27 IA · :30 chega · :58 IA · 07:03:00 chega
    const msgs = [
      chega(38), ia(69), chega(76), chega(78), ia(96), chega(99),
      ia(125), chega(129), chega(130), ia(147), chega(150), ia(178), chega(180),
    ];
    const d = decidirTravaDeRobo(msgs, em(181));
    expect(d.respostasDaIa).toBe(5);
    expect(d.respostasInstantaneas).toBe(5);
    expect(d.travar).toBe(true);
  });

  it('não trava antes da quinta resposta da IA', () => {
    const msgs = [chega(0), ia(10), chega(12), ia(20), chega(22), ia(30), chega(32), ia(40), chega(42)];
    expect(decidirTravaDeRobo(msgs, em(43)).travar).toBe(false);
  });

  it('não trava uma pessoa que leva o tempo de ler e digitar', () => {
    const msgs: MensagemDaJanela[] = [];
    for (let i = 0; i < 8; i += 1) {
      msgs.push(ia(i * 60), chega(i * 60 + 25));
    }
    const d = decidirTravaDeRobo(msgs, em(500));
    expect(d.respostasDaIa).toBe(8);
    expect(d.respostasInstantaneas).toBe(0);
    expect(d.travar).toBe(false);
  });

  it('uma pessoa rápida de vez em quando não trava', () => {
    const msgs = [ia(0), chega(5), ia(30), chega(60), ia(90), chega(95), ia(120), chega(150), ia(180), chega(185)];
    const d = decidirTravaDeRobo(msgs, em(190));
    expect(d.respostasInstantaneas).toBe(3);
    expect(d.travar).toBe(false);
  });

  it('rajada de mensagens da pessoa conta uma vez por resposta da IA', () => {
    const msgs = [ia(0), chega(2), chega(3), chega(4), chega(5), chega(6)];
    expect(decidirTravaDeRobo(msgs, em(7)).respostasInstantaneas).toBe(1);
  });

  it('mensagem da equipe no meio zera o pingue-pongue', () => {
    const msgs = [ia(0), equipe(1), chega(3)];
    expect(decidirTravaDeRobo(msgs, em(4)).respostasInstantaneas).toBe(0);
  });

  it('só conta o que está nos últimos 10 minutos', () => {
    const antigos: MensagemDaJanela[] = [];
    for (let i = 0; i < 6; i += 1) antigos.push(ia(i * 10), chega(i * 10 + 2));
    expect(decidirTravaDeRobo(antigos, em(60 + 11 * 60)).travar).toBe(false);
    expect(decidirTravaDeRobo(antigos, em(62)).travar).toBe(true);
  });
});
