import { exigirApp } from "@/app-movel/autenticacao";
import { json } from "@/app-movel/http";
import { itensComSaldo } from "@/estoque/estoque";

export const dynamic = "force-dynamic";

/**
 * Os itens do estoque: para o técnico escolher o material usado na OS e para
 * a contagem de inventário. O app guarda a lista no celular (funciona sem
 * sinal) e busca de novo a cada atualização das OS, então item cadastrado no
 * site aparece no app na próxima sincronização.
 *
 *   GET → { itens: [{ id, nome, unidade, saldo, codigo, ean }], geradoEm }
 *
 * Só os ativos. O saldo vai junto para o app mostrar "restam 12", mas não
 * trava: material usado é fato, e o estoque pode ficar negativo até a nota ser
 * lançada (a tela do estoque marca em vermelho). `ean` é o código de barras,
 * para o leitor do app achar o item.
 */
export async function GET(req: Request) {
  const usuario = await exigirApp(req);
  if (usuario instanceof Response) return usuario;
  const itens = await itensComSaldo(usuario.empresaId);
  return json({
    itens: itens
      .filter((i) => i.ativo)
      .map((i) => ({ id: i.id, nome: i.nome, unidade: i.unidade, saldo: i.saldo, codigo: i.codigo, ean: i.ean })),
    geradoEm: new Date().toISOString(),
  });
}
