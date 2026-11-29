import { describe, expect, it } from "vitest";

import { destinoDoContatoNoProntuario, destinoDoProntuario } from "./destino";

describe("destinoDoProntuario", () => {
  it("aceita endereço https completo", () => {
    expect(destinoDoProntuario(" https://prontuario.exemplo.com.br ")).toBe(
      "https://prontuario.exemplo.com.br/",
    );
  });

  it("recusa vazio, http e texto que não é endereço", () => {
    expect(destinoDoProntuario("")).toBeNull();
    expect(destinoDoProntuario(null)).toBeNull();
    expect(destinoDoProntuario("http://prontuario.exemplo.com.br")).toBeNull();
    expect(destinoDoProntuario("javascript:alert(1)")).toBeNull();
    expect(destinoDoProntuario("prontuario.exemplo.com.br")).toBeNull();
  });
});

describe("destinoDoContatoNoProntuario", () => {
  const id = "2eb7b8b9-6c5b-4342-9258-9eb7d2bd54d7";

  it("leva ao paciente do contato", () => {
    expect(destinoDoContatoNoProntuario("https://prontuario.exemplo.com.br", id)).toBe(
      `https://prontuario.exemplo.com.br/pacientes/do-contato/${id}`,
    );
  });

  it("sem contato válido, abre o início do prontuário", () => {
    expect(destinoDoContatoNoProntuario("https://prontuario.exemplo.com.br", "abc")).toBe(
      "https://prontuario.exemplo.com.br/",
    );
    expect(destinoDoContatoNoProntuario("https://prontuario.exemplo.com.br", null)).toBe(
      "https://prontuario.exemplo.com.br/",
    );
  });

  it("prontuário não ligado continua não ligado", () => {
    expect(destinoDoContatoNoProntuario("", id)).toBeNull();
  });
});
