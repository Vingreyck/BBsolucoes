/**
 * Quem entra no app e o que cada um vê.
 *
 * O app nasceu para três papéis; o vendedor entrou porque as vistorias de julho
 * a setembro mostraram que 6 de 9 foram feitas pelo Luan, que é do comercial.
 * O estoque entrou em 21/12/2026, só para a contagem de inventário com o
 * leitor de código de barras: não recebe OS (ver `PAPEIS_OS`).
 *
 * O app não decide nada pelo nome do papel: recebe a lista de permissões no
 * login e mostra ou esconde telas por ela. Mudar o que um papel pode é mexer
 * só aqui, sem publicar versão nova do app.
 */

export const PAPEIS_APP = ["adm", "engenheiro", "tecnico", "vendedor", "estoque"] as const;

/** Quem recebe OS no app. O estoque entra no app só para contar a loja. */
export const PAPEIS_OS = ["adm", "engenheiro", "tecnico", "vendedor"] as const;
export type PapelApp = (typeof PAPEIS_APP)[number];

export function ehPapelApp(papel: string): papel is PapelApp {
  return (PAPEIS_APP as readonly string[]).includes(papel);
}

export type Permissao =
  /** Ver as OS da empresa inteira, e não só as que são suas. */
  | "os.ver_todas"
  /** Aprovar cadastros, trocar papel, desativar, redefinir senha. */
  | "equipe.gerir"
  /** Contar a loja (inventário) e gravar o código de barras do item. */
  | "estoque.contar";

const PERMISSOES: Record<PapelApp, readonly Permissao[]> = {
  adm: ["os.ver_todas", "equipe.gerir", "estoque.contar"],
  engenheiro: ["os.ver_todas"],
  tecnico: [],
  /** Faz vistoria: vê só as OS que são dele, como o técnico. */
  vendedor: [],
  /** Só a contagem do estoque: não vê nem recebe OS. */
  estoque: ["estoque.contar"],
};

export function permissoesDe(papel: PapelApp): readonly Permissao[] {
  return PERMISSOES[papel];
}

export function pode(usuario: { papel: PapelApp }, permissao: Permissao): boolean {
  return PERMISSOES[usuario.papel].includes(permissao);
}
