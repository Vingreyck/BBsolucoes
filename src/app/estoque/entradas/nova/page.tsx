import { Check, FileSpreadsheet, Files, PencilLine, ScanBarcode, ScanLine, Store } from "lucide-react";
import Link from "next/link";

import { driveConfigurado } from "@/documentos/drive";
import { exigirEstoque } from "@/estoque/acesso";
import { itensComSaldo } from "@/estoque/estoque";
import { leituraLigada } from "@/estoque/ler-documento";

import { Cabecalho } from "../../../_ui";
import { AdicionarAMao } from "../../a-mao";
import { EnvioDeDocumentos } from "../../envio";
import { importarNotasAction, importarPlanilhaAction } from "../../actions";

export const dynamic = "force-dynamic";

/**
 * Nova entrada, por dois caminhos lado a lado:
 *
 * - **Ler da nota ou do pedido**: o Selebi lê os itens e abre a conferência;
 *   nada entra no saldo antes de alguém conferir e lançar.
 * - **Adicionar à mão**: digitar os itens e dar entrada direto.
 */
export default async function NovaEntrada({ searchParams }: { searchParams: Promise<{ erro?: string }> }) {
  const usuario = await exigirEstoque();
  const { erro } = await searchParams;
  const groq = leituraLigada();
  const drive = driveConfigurado();
  const itens = (await itensComSaldo(usuario.empresaId)).filter((i) => i.ativo);

  return (
    <main>
      <Cabecalho
        trilha={[
          { href: "/estoque", rotulo: "Estoque" },
          { href: "/estoque/entradas", rotulo: "Entradas" },
        ]}
        titulo="Nova entrada"
        meta="Mande a nota fiscal ou o pedido do fornecedor para o Selebi ler os itens, ou adicione à mão."
      />
      {erro && (
        <p className="aviso erro" role="alert">
          {erro}
        </p>
      )}

      <div className="pagina-corpo pilha">
        <div className="es-caminhos">
          <section className="es-caminho" aria-labelledby="ler-titulo">
            <header className="es-caminho-topo">
              <span className="es-caminho-icone" aria-hidden>
                <ScanLine size={19} />
              </span>
              <div>
                <h2 id="ler-titulo">Ler da nota ou do pedido</h2>
                <p>O Selebi tira os itens do arquivo e mostra para você conferir antes de entrar no estoque.</p>
              </div>
            </header>

            <EnvioDeDocumentos groq={groq} />

            <ul className="es-dicas">
              <li>
                <Check size={14} aria-hidden /> O XML da NF-e é o mais exato: os itens saem sem leitura por IA.
              </li>
              <li>
                <Check size={14} aria-hidden /> Nota do kit (um item só e os componentes na observação): os componentes entram e o
                kit fica fora, para não contar duas vezes.
              </li>
              <li>
                <Check size={14} aria-hidden /> Nota e pedido juntos: o que se repete começa desmarcado.
              </li>
            </ul>

            {!groq && (
              <p className="es-desligado">
                A leitura de foto e PDF está desligada (falta GROQ_API_KEY no servidor). O XML é lido normalmente; foto e PDF abrem a
                conferência em branco.
              </p>
            )}
            {!drive && <p className="es-desligado">O Drive não está conectado: a entrada vale, mas o arquivo não fica guardado.</p>}
          </section>

          <section className="es-caminho" id="a-mao" aria-labelledby="mao-titulo">
            <header className="es-caminho-topo">
              <span className="es-caminho-icone" aria-hidden>
                <PencilLine size={19} />
              </span>
              <div>
                <h2 id="mao-titulo">Adicionar à mão</h2>
                <p>Sem arquivo: digite o item e a quantidade. Nome que já existe soma no mesmo item.</p>
              </div>
            </header>
            <AdicionarAMao itens={itens.map((i) => ({ nome: i.nome, unidade: i.unidade, saldo: i.saldo }))} />
          </section>
        </div>

        <section className="es-caminho" id="carga" aria-labelledby="carga-titulo">
          <header className="es-caminho-topo">
            <span className="es-caminho-icone" aria-hidden>
              <Store size={19} />
            </span>
            <div>
              <h2 id="carga-titulo">Carga inicial: o que já está na loja</h2>
              <p>
                Para começar o estoque com o que a loja já tem, sem digitar item por item. Os três caminhos se completam: as notas
                antigas cadastram os itens com código e custo, e a contagem (ou a planilha) dá a quantidade de verdade.
              </p>
            </div>
          </header>
          <div className="es-carga-grade">
            <form action={importarPlanilhaAction} className="es-carga">
              <h3>
                <FileSpreadsheet size={16} aria-hidden /> A planilha que vocês já usam
              </h3>
              <p className="nota">Excel (.xlsx) ou .csv. As colunas são reconhecidas pelo título: produto, quantidade, unidade, custo, código, código de barras.</p>
              <input className="es-campo" type="file" name="planilha" accept=".xlsx,.csv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" required />
              <fieldset className="es-opcoes">
                <legend>As quantidades da planilha são</legend>
                <label>
                  <input type="radio" name="modo" value="define" defaultChecked /> o que tem hoje na loja <small>(o saldo passa a ser esse número)</small>
                </label>
                <label>
                  <input type="radio" name="modo" value="soma" /> uma compra que chegou <small>(soma no saldo)</small>
                </label>
              </fieldset>
              <button type="submit" className="botao secundario">
                <FileSpreadsheet size={15} aria-hidden /> Ler a planilha
              </button>
            </form>

            <form action={importarNotasAction} className="es-carga">
              <h3>
                <Files size={16} aria-hidden /> Várias NF-e de uma vez
              </h3>
              <p className="nota">
                Os XML das compras antigas (o contador ou o portal da SEFAZ fornecem). Cadastra os itens com código, código de barras e o
                último custo; <strong>não mexe no saldo</strong>, para não somar o que já foi usado.
              </p>
              <input className="es-campo" type="file" name="notas" accept=".xml,text/xml,application/xml" multiple required />
              <button type="submit" className="botao secundario">
                <Files size={15} aria-hidden /> Ler as notas
              </button>
            </form>

            <div className="es-carga">
              <h3>
                <ScanBarcode size={16} aria-hidden /> Contar a loja
              </h3>
              <p className="nota">
                Passe pela loja com o leitor de código de barras (ou digitando) e lance o que tem. A diferença vira ajuste. Também dá
                para contar pelo app, com a câmera do celular.
              </p>
              <Link href="/estoque/contagem" className="botao secundario">
                <ScanBarcode size={15} aria-hidden /> Abrir a contagem
              </Link>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
