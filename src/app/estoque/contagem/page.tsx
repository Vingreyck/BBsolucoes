import { ScanBarcode } from "lucide-react";

import { exigirEstoque } from "@/estoque/acesso";
import { contagensFechadas, itensComSaldo } from "@/estoque/estoque";
import { materialComEquipes } from "@/estoque/relatorios";
import { numeroOs } from "@/os/tipos";

import { Cabecalho, Cartao } from "../../_ui";
import { Contagem } from "./contagem";

export const dynamic = "force-dynamic";

/**
 * Contagem de inventário: percorrer a loja e lançar o que tem. Serve para a
 * carga inicial (depois das notas antigas, que cadastram os itens) e para a
 * conferência de fim de mês. Também dá para contar pelo app, com a câmera.
 */
export default async function ContagemPagina({ searchParams }: { searchParams: Promise<{ erro?: string }> }) {
  const usuario = await exigirEstoque();
  const { erro } = await searchParams;
  const [todos, fechadas, emCampo] = await Promise.all([
    itensComSaldo(usuario.empresaId),
    contagensFechadas(usuario.empresaId, usuario.id),
    materialComEquipes(usuario.empresaId),
  ]);
  const itens = todos.filter((i) => i.ativo);

  return (
    <main>
      <Cabecalho
        trilha={[{ href: "/estoque", rotulo: "Estoque" }]}
        titulo="Contagem de inventário"
        meta="Passe pela loja lendo o código de barras (ou digitando) e lance o que tem. Ao fechar, o saldo de cada item contado passa a ser o número contado."
      />
      {erro && (
        <p className="aviso erro" role="alert">
          {erro}
        </p>
      )}
      <div className="pagina-corpo pilha">
        <Cartao
          titulo="Contar"
          icone={<ScanBarcode size={16} />}
          ajuda="Funciona com o leitor de código de barras de mão (USB ou Bluetooth): ele digita o código e dá Enter. O item que ainda não tem código ganha o lido. O que não for contado fica como está — dá para contar a loja por partes."
        >
          {itens.length === 0 ? (
            <p className="nota">O estoque ainda não tem itens. Cadastre pela planilha ou pelas notas antigas (Nova entrada → Carga inicial).</p>
          ) : (
            <Contagem
              usuarioId={usuario.id}
              fechadas={fechadas}
              osEmCampo={emCampo.ordens.map(numeroOs)}
              itens={itens.map((i) => ({
                id: i.id,
                nome: i.nome,
                unidade: i.unidade,
                saldo: i.saldo,
                codigo: i.codigo,
                ean: i.ean,
                emCampo: emCampo.porItem.get(i.id) ?? 0,
              }))}
            />
          )}
        </Cartao>
      </div>
    </main>
  );
}
