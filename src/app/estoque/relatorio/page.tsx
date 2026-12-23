import { FileDown, Search, Tags } from "lucide-react";
import Link from "next/link";

import { exigirEstoque } from "@/estoque/acesso";
import { diaBr, diaDe, filtrarPosicao, periodoDe, somarDias, valorDosProdutos } from "@/estoque/analise";
import { quantidadeLegivel } from "@/estoque/regras";
import { relatorioDeSaldo } from "@/estoque/relatorios";
import { formatarInstante } from "@/os/relogio";

import { Cabecalho, Vazio } from "../../_ui";
import { endereco, paginar, Paginacao } from "../../_ui/paginacao";

export const dynamic = "force-dynamic";

const q = (n: number) => (n === 0 ? "—" : quantidadeLegivel(n));
const dinheiro = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/**
 * O relatório de saldo: a posição do estoque em qualquer dia (ou período),
 * calculada do histórico de movimentos, para ver na tela e imprimir em PDF.
 */
export default async function RelatorioDeSaldo({
  searchParams,
}: {
  searchParams: Promise<{ de?: string; ate?: string; item?: string; q?: string; mexeu?: string; mov?: string; pagina?: string; mpagina?: string }>;
}) {
  const usuario = await exigirEstoque();
  const sp = await searchParams;
  const hoje = diaDe(new Date());
  const { de, ate } = periodoDe(sp.de, sp.ate, hoje);
  const relatorio = await relatorioDeSaldo(usuario.empresaId, de, ate);
  const item = relatorio.itens.find((i) => i.id === sp.item) ?? null;
  const busca = sp.q?.trim() ?? "";
  const soMexeu = sp.mexeu === "1";
  const linhas = filtrarPosicao(relatorio.linhas, { item: item?.id ?? null, q: busca, soMexeu });
  const mostrados = new Set(linhas.map((l) => l.item.id));
  const movimentos = relatorio.movimentos.filter((m) => mostrados.has(m.itemId)).reverse();
  const nomes = new Map(relatorio.itens.map((i) => [i.id, i]));
  const dias = item ? relatorio.porDia(item.id).reverse() : null;
  const pagina = paginar(linhas, sp.pagina, 50);
  const paginaMov = paginar(movimentos, sp.mpagina, 25);

  const atuais = { de, ate, item: item?.id, q: busca || undefined, mexeu: soMexeu ? "1" : undefined };
  const umDia = de === ate;
  const titulo = umDia ? (ate === hoje ? "hoje" : diaBr(ate)) : `${diaBr(de)} a ${diaBr(ate)}`;
  const { total, semValor } = valorDosProdutos(linhas);
  const atalhos = [
    { rotulo: "Hoje", de: hoje, ate: hoje },
    { rotulo: "Ontem", de: somarDias(hoje, -1), ate: somarDias(hoje, -1) },
    { rotulo: "Últimos 7 dias", de: somarDias(hoje, -6), ate: hoje },
    { rotulo: "Este mês", de: `${hoje.slice(0, 8)}01`, ate: hoje },
  ];

  return (
    <main>
      <Cabecalho
        trilha={[{ href: "/estoque", rotulo: "Estoque" }]}
        titulo="Relatório de saldo"
        meta="Quanto tinha de cada item em qualquer dia, e quanto vale: saldo antes, o que entrou, o que saiu, o saldo no fim e o valor."
        acoes={
          <>
            <Link href="/estoque/valores" className="botao secundario">
              <Tags size={15} aria-hidden /> Valores dos itens
            </Link>
            {/* Botão do próprio filtro: leva as datas que estão na tela, mesmo sem clicar em "Ver". */}
            <button type="submit" form="filtro-saldo" formAction="/estoque/relatorio/pdf" formTarget="_blank" name="mov" value="1" className="botao">
              <FileDown size={15} aria-hidden /> Baixar PDF
            </button>
          </>
        }
      />

      <div className="pagina-corpo pilha">
        <section className="lista" id="lista" aria-label="Saldo no período">
          <form id="filtro-saldo" className="lista-barra" method="get" action="/estoque/relatorio">
            <label className="rel-campo">
              <span className="lista-barra-rotulo">De</span>
              <input className="es-campo" type="date" name="de" defaultValue={de} max={hoje} />
            </label>
            <label className="rel-campo">
              <span className="lista-barra-rotulo">Até</span>
              <input className="es-campo" type="date" name="ate" defaultValue={ate} max={hoje} />
            </label>
            <select name="item" className="rel-escolha" defaultValue={item?.id ?? ""} aria-label="Item">
              <option value="">Todos os itens</option>
              {relatorio.itens.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.nome}
                </option>
              ))}
            </select>
            <span className="campo-busca">
              <Search size={15} aria-hidden />
              <input type="search" name="q" defaultValue={busca} placeholder="Nome ou código" aria-label="Procurar item" />
            </span>
            <label className="rel-marca">
              <input type="checkbox" name="mexeu" value="1" defaultChecked={soMexeu} /> só o que mexeu
            </label>
            <button type="submit" className="botao secundario">
              Ver
            </button>
          </form>
          <nav className="lista-barra filtros" aria-label="Períodos prontos">
            {atalhos.map((a) => (
              <Link
                key={a.rotulo}
                href={endereco("/estoque/relatorio", atuais, { de: a.de, ate: a.ate })}
                className={`filtro${de === a.de && ate === a.ate ? " ativo" : ""}`}
              >
                {a.rotulo}
              </Link>
            ))}
          </nav>

          {linhas.length === 0 ? (
            <Vazio titulo={soMexeu ? "Nada mexeu neste período" : "Nenhum item neste período"}>
              O histórico começa no primeiro lançamento no estoque. Antes dele não há saldo para mostrar.
            </Vazio>
          ) : (
            <>
              <div className="tabela-rolagem">
                <table className="tabela">
                  <thead>
                    <tr>
                      <th>Item ({titulo})</th>
                      <th className="num">{umDia ? "Antes" : `Em ${diaBr(somarDias(de, -1)).slice(0, 5)}`}</th>
                      <th className="num">Entrou</th>
                      <th className="num">Saiu</th>
                      <th className="num">Valor unitário</th>
                      <th className="num">Saldo</th>
                      <th className="num">Valor total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagina.itens.map((l) => (
                      <tr key={l.item.id}>
                        <td className="rel-nome">
                          <Link href={endereco("/estoque/relatorio", { de: somarDias(ate, -29), ate, item: l.item.id })} className="es-item-link">
                            {l.item.nome}
                          </Link>{" "}
                          <span className="fraco">{l.item.unidade}</span>
                          {l.ajuste !== 0 && (
                            <small className="rel-ajuste">
                              ajuste de {l.ajuste > 0 ? "+" : ""}
                              {quantidadeLegivel(l.ajuste)}
                            </small>
                          )}
                        </td>
                        <td className="num fraco">{quantidadeLegivel(l.anterior)}</td>
                        <td className="num">{q(l.entrou)}</td>
                        <td className="num">{q(l.saiu)}</td>
                        <td className="num fraco">{l.item.custo === null ? "—" : dinheiro(l.item.custo)}</td>
                        <td className={`num ${l.final < 0 ? "ruim" : "forte"}`}>{quantidadeLegivel(l.final)}</td>
                        <td className={`num ${l.final < 0 ? "ruim" : ""}`}>{l.valor === null ? "—" : dinheiro(l.valor)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Paginacao {...pagina} href={(n) => endereco("/estoque/relatorio", atuais, { pagina: n })} />
              <p className="rel-rodape">
                Valor total dos produtos: <strong>{dinheiro(total)}</strong>
                {semValor > 0 && (
                  <>
                    {" "}
                    · {semValor === 1 ? "1 item com saldo está" : `${semValor} itens com saldo estão`} sem valor e fora da soma.{" "}
                    <Link href="/estoque/valores">Preencher</Link>
                  </>
                )}
              </p>
            </>
          )}
        </section>

        {item && dias && (
          <section className="lista" id="dias" aria-label={`Dia a dia de ${item.nome}`}>
            <div className="lista-barra">
              <span className="lista-barra-rotulo">Dia a dia · {item.nome}</span>
            </div>
            <div className="tabela-rolagem">
              <table className="tabela">
                <thead>
                  <tr>
                    <th>Dia</th>
                    <th className="num">Entrou</th>
                    <th className="num">Saiu</th>
                    <th className="num">Ajuste</th>
                    <th className="num">Saldo no fim do dia</th>
                  </tr>
                </thead>
                <tbody>
                  {dias.map((d) => (
                    <tr key={d.dia}>
                      <td>{diaBr(d.dia)}</td>
                      <td className="num">{q(d.entrou)}</td>
                      <td className="num">{q(d.saiu)}</td>
                      <td className="num">{q(d.ajuste)}</td>
                      <td className={`num ${d.saldo < 0 ? "ruim" : "forte"}`}>
                        {quantidadeLegivel(d.saldo)} {item.unidade}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        <section className="lista" id="movimentos" aria-label="Movimentos do período">
          <div className="lista-barra">
            <span className="lista-barra-rotulo">{umDia ? "Movimentos do dia" : "Movimentos do período"}</span>
          </div>
          {movimentos.length === 0 ? (
            <Vazio titulo="Nenhum movimento" />
          ) : (
            <>
              <div className="tabela-rolagem">
                <table className="tabela">
                  <thead>
                    <tr>
                      <th>Quando</th>
                      <th>Item</th>
                      <th>O que foi</th>
                      <th>Quem</th>
                      <th className="num">Quantidade</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paginaMov.itens.map((m, i) => (
                      <tr key={i}>
                        <td className="fraco">{formatarInstante(m.criadoEm, false)}</td>
                        <td className="rel-nome">{nomes.get(m.itemId)?.nome}</td>
                        <td className="rel-nome">{[m.oQue, m.para].filter(Boolean).join(" · ")}</td>
                        <td className="fraco">{m.quem ?? "Selebi"}</td>
                        <td className={`num ${m.quantidade < 0 ? "" : "forte"}`}>
                          {m.quantidade > 0 ? "+" : ""}
                          {quantidadeLegivel(m.quantidade)} {nomes.get(m.itemId)?.unidade}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Paginacao
                {...paginaMov}
                rotulo="movimentos"
                ancora="movimentos"
                href={(n) => endereco("/estoque/relatorio", atuais, { mpagina: n })}
              />
            </>
          )}
        </section>
      </div>
    </main>
  );
}
