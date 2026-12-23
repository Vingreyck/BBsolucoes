/**
 * Ler os erros do banco sem se enganar nem vazar dado.
 *
 * O Drizzle embrulha o erro do Postgres: o código e o nome do índice ficam no
 * `cause`, e a mensagem de fora traz a consulta **com os valores**.
 */

/** O banco recusou por índice único? Com `indice`, só se foi aquele. */
export function violouUnico(erro: unknown, indice?: string): boolean {
  let atual: unknown = erro;
  for (let i = 0; i < 4 && atual; i++) {
    const e = atual as { code?: string; constraint_name?: string; message?: string; cause?: unknown };
    if (e.code === "23505" && (!indice || e.constraint_name === indice || e.message?.includes(indice))) return true;
    atual = e.cause;
  }
  return false;
}

/**
 * O erro pronto para sair do servidor (Sentry): sem os valores da consulta.
 *
 * Um cadastro que falhasse ao gravar levava CPF, telefone e hash de senha na
 * mensagem do erro. Ficam o motivo que o Postgres deu e a consulta, que só tem
 * `$1, $2`; da pilha, só as linhas de código.
 */
export function semValoresDoBanco(erro: Error): { mensagem: string; pilha: string | undefined } {
  const e = erro as Error & { query?: unknown; params?: unknown };
  if (typeof e.query !== "string" || !("params" in e)) return { mensagem: erro.message, pilha: erro.stack };
  const causa = e.cause instanceof Error ? e.cause.message : "falha no banco";
  return {
    mensagem: `${causa} — ${e.query.replace(/\s+/g, " ").slice(0, 500)}`,
    pilha: erro.stack
      ?.split("\n")
      .filter((l) => /^\s+at /.test(l))
      .join("\n"),
  };
}
