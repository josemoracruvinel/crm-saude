/**
 * Fluxo Care — para onde a porta "Prontuário" do menu leva.
 *
 * Só endereço https completo vira destino; vazio ou qualquer outra coisa é
 * "não ligado" (a página mostra o aviso em vez de redirecionar para o nada).
 */
export function destinoDoProntuario(valor: string | null | undefined): string | null {
  const texto = (valor ?? "").trim();
  if (!texto) return null;
  try {
    const url = new URL(texto);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Botão "Abrir prontuário" (Agenda, Inbox): leva ao paciente ligado ao contato.
 * O prontuário decide o resto — abre a ficha, ou "Novo paciente" com o contato
 * já escolhido, e só para profissional cadastrado. Aqui só vai o id do contato
 * (uuid), nunca nome ou telefone.
 */
export function destinoDoContatoNoProntuario(
  valor: string | null | undefined,
  contatoId: string | null | undefined,
): string | null {
  const base = destinoDoProntuario(valor);
  if (!base) return null;
  if (!contatoId || !UUID.test(contatoId)) return base;
  return new URL(`pacientes/do-contato/${contatoId}`, base.endsWith("/") ? base : `${base}/`).toString();
}
