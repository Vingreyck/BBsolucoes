import { Check, Search } from "lucide-react";
import Link from "next/link";

import { exigirEstoque } from "@/estoque/acesso";
import { itensComSaldo } from "@/estoque/estoque";
import { chaveDoNome, quantidadeLegivel } from "@/estoque/regras";

import { Cabecalho, Vazio } from "../../_ui";
import { endereco, paginar, Paginacao } from "../../_ui/paginacao";
import { salvarValoresAction } from "../actions";

export const dynamic = "force-dynamic";

const dinheiro = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const noCampo = (n: number | null) =>
  n === null ? "" : n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * O valor unitário de todos os itens, para preencher de uma vez: é o que o
 * relatório de saldo multiplica pelo estoque.
 *
 * A ordem é a da conferência: primeiro o que tem saldo e está sem valor, depois
 * do maior valor total para o menor, porque valor digitado errado aparece no
 * alto da lista.
 */
export default async function ValoresDosItens({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; filtro?: string; pagina?: string; ok?: string; erro?: string }>;
}) {
  const usuario = await exigirEstoque();
  const sp = await searchParams;
  const q = sp.q?.trim() ?? "";
  const soSem = sp.filtro === "sem";

  const itens = (await itensComSaldo(usuario.empresaId))
    .filter((i) => i.ativo || i.saldo !== 0)
    .map((i) => ({ ...i, total: i.custo === null ? null : Math.round(i.saldo * i.custo * 100) / 100 }));
  const falta = (i: (typeof itens)[number]) => i.custo === null && i.saldo !== 0;
  itens.sort((a, b) => Number(falta(b)) - Number(falta(a)) || (b.total ?? -Infinity) - (a.total ?? -Infinity) || a.nome.localeCompare(b.nome, "pt-BR"));

  const semValor = itens.filter((i) => i.custo === null);
  const busca = chaveDoNome(q);
  const filtrados = (soSem ? semValor : itens).filter(
    (i) => !busca || chaveDoNome(i.nome).includes(busca) || Boolean(i.codigo && chaveDoNome(i.codigo).includes(busca)),
  );
  const pagina = paginar(filtrados, sp.pagina, 50);
  const atuais = { q: q || undefined, filtro: soSem ? "sem" : undefined };
  const total = itens.reduce((t, i) => t + (i.total ?? 0), 0);

  return (
    <main>
      <Cabecalho
        trilha={[
          { href: "/estoque", rotulo: "Estoque" },
          { href: "/estoque/relatorio", rotulo: "Relatório de saldo" },
        ]}
        titulo="Valores dos itens"
        meta="Quanto custa cada unidade. A nota fiscal preenche sozinha; aqui você completa o que falta e corrige o que veio errado."
      />

      {sp.ok && (
        <p className="aviso ok" role="status">
          {sp.ok}
        </p>
      )}
      {sp.erro && (
        <p className="aviso erro" role="alert">
          {sp.erro}
        </p>
      )}

      <div className="pagina-corpo pilha">
        <section className="lista" id="lista" aria-label="Valor unitário por item">
          <div className="lista-barra">
            <form method="get" action="/estoque/valores" className="campo-busca">
              <Search size={15} aria-hidden />
              {soSem && <input type="hidden" name="filtro" value="sem" />}
              <input type="search" name="q" defaultValue={q} placeholder="Procurar item ou código" aria-label="Procurar item" />
            </form>
            <nav className="filtros" aria-label="Filtrar itens">
              <Link href={endereco("/estoque/valores", { q: q || undefined })} className={`filtro${soSem ? "" : " ativo"}`} aria-current={soSem ? undefined : "page"}>
                Todos <span className="filtro-n">{itens.length}</span>
              </Link>
              <Link
                href={endereco("/estoque/valores", { q: q || undefined, filtro: "sem" })}
                className={`filtro${soSem ? " ativo" : ""}`}
                aria-current={soSem ? "page" : undefined}
              >
                Sem valor <span className="filtro-n">{semValor.length}</span>
              </Link>
            </nav>
          </div>

          {filtrados.length === 0 ? (
            <Vazio titulo={q ? `Nada com “${q}”` : soSem ? "Todos os itens têm valor" : "O estoque ainda não tem itens"}>
              {soSem && !q ? "O valor total do relatório está completo." : null}
            </Vazio>
          ) : (
            <form action={salvarValoresAction}>
              <input type="hidden" name="volta" value={endereco("/estoque/valores", atuais, { pagina: pagina.pagina })} />
              <div className="tabela-rolagem">
                <table className="tabela tabela-valores">
                  <thead>
                    <tr>
                      <th>Item</th>
                      <th className="num">Saldo</th>
                      <th className="num">Valor unitário (R$)</th>
                      <th className="num">Valor total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagina.itens.map((i) => (
                      <tr key={i.id}>
                        <td>
                          {i.nome}
                          {i.codigo && <small className="fraco"> cód. {i.codigo}</small>}
                        </td>
                        <td className={`num${i.saldo < 0 ? " ruim" : ""}`}>
                          {quantidadeLegivel(i.saldo)} <span className="fraco">{i.unidade}</span>
                        </td>
                        <td className="num">
                          <input type="hidden" name={`antes_${i.id}`} value={noCampo(i.custo)} />
                          <input
                            className="es-campo num"
                            name={`valor_${i.id}`}
                            inputMode="decimal"
                            // Um valor novo do servidor troca o que está no campo.
                            key={noCampo(i.custo)}
                            defaultValue={noCampo(i.custo)}
                            placeholder="sem valor"
                            maxLength={20}
                            autoComplete="off"
                            aria-label={`Valor unitário de ${i.nome}, em reais por ${i.unidade}`}
                          />
                        </td>
                        <td className={`num${i.saldo < 0 ? " ruim" : ""}`}>{i.total === null ? "—" : dinheiro(i.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="valores-rodape">
                <span>
                  Valor total dos produtos: <strong>{dinheiro(total)}</strong>
                </span>
                <button type="submit" className="botao">
                  <Check size={15} aria-hidden /> Salvar valores
                </button>
              </div>
            </form>
          )}
          <Paginacao {...pagina} href={(n) => endereco("/estoque/valores", atuais, { pagina: n })} rotulo="itens" />
        </section>
      </div>
    </main>
  );
}
