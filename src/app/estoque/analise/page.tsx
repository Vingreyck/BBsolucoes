import Link from "next/link";

import { exigirEstoque } from "@/estoque/acesso";
import {
  AMOSTRA_MINIMA,
  consumoPorTecnico,
  diaBr,
  diaDe,
  foraDoPadrao,
  perdasPorMaterial,
  periodoDe,
  PRAZO_DO_FORNECEDOR,
  preverFalta,
  type ConsumoDaOs,
} from "@/estoque/analise";
import { quantidadeLegivel } from "@/estoque/regras";
import { consumoDasOs, demandaDasOsAbertas, perdasNoPeriodo } from "@/estoque/relatorios";
import { temOs } from "@/os/acesso";
import { numeroOs, TIPO_ROTULO } from "@/os/tipos";

import { Cabecalho, Vazio } from "../../_ui";
import { endereco, paginar, Paginacao } from "../../_ui/paginacao";

export const dynamic = "force-dynamic";

const dinheiro = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const comSinal = (n: number) => `${n > 0 ? "+" : ""}${dinheiro(n)}`;
const curto = (dia: string | null) => (dia ? diaBr(dia).slice(0, 5) : "sem data");

const VISOES = { consumo: "Consumo por OS e técnico", compras: "O que vai faltar", alertas: "Fora do padrão" } as const;
type Visao = keyof typeof VISOES;

/**
 * A análise do estoque: quanto material foi para cada serviço e técnico, o que
 * as OS abertas vão pedir (e quando comprar) e o consumo fora do padrão.
 */
export default async function Analise({
  searchParams,
}: {
  searchParams: Promise<{ ver?: string; de?: string; ate?: string; prazo?: string; pagina?: string }>;
}) {
  const usuario = await exigirEstoque();
  const sp = await searchParams;
  const ver: Visao = sp.ver && sp.ver in VISOES ? (sp.ver as Visao) : "consumo";
  const hoje = diaDe(new Date());
  const { de, ate } = periodoDe(sp.de, sp.ate, hoje, 90);
  const prazo = Math.min(90, Math.max(0, Number.parseInt(sp.prazo ?? "", 10) || (sp.prazo === "0" ? 0 : PRAZO_DO_FORNECEDOR)));
  const abreOs = temOs(usuario.papel);
  const osLink = (id: string, numero: number) =>
    abreOs ? <Link href={`/os/${id}`}>OS {numeroOs(numero)}</Link> : <span>OS {numeroOs(numero)}</span>;

  return (
    <main>
      <Cabecalho
        trilha={[{ href: "/estoque", rotulo: "Estoque" }]}
        titulo="Consumo e compras"
        meta="Sai do que os técnicos registram nas OS, das saídas avulsas e das contagens. Quanto mais registrado, mais certo fica."
      />
      <div className="pagina-corpo pilha">
        <nav className="filtros" aria-label="O que ver">
          {(Object.keys(VISOES) as Visao[]).map((v) => (
            <Link key={v} href={endereco("/estoque/analise", { ver: v, de: sp.de, ate: sp.ate })} className={`filtro${ver === v ? " ativo" : ""}`}>
              {VISOES[v]}
            </Link>
          ))}
        </nav>

        {ver !== "compras" && (
          <form className="lista-barra rel-barra" method="get" action="/estoque/analise">
            <input type="hidden" name="ver" value={ver} />
            <label className="rel-campo">
              <span className="lista-barra-rotulo">De</span>
              <input className="es-campo" type="date" name="de" defaultValue={de} max={hoje} />
            </label>
            <label className="rel-campo">
              <span className="lista-barra-rotulo">Até</span>
              <input className="es-campo" type="date" name="ate" defaultValue={ate} max={hoje} />
            </label>
            <button type="submit" className="botao secundario">
              Ver
            </button>
          </form>
        )}

        {ver === "consumo" && <Consumo empresaId={usuario.empresaId} de={de} ate={ate} pagina={sp.pagina} osLink={osLink} />}
        {ver === "compras" && <Compras empresaId={usuario.empresaId} hoje={hoje} prazo={prazo} pagina={sp.pagina} />}
        {ver === "alertas" && <Alertas empresaId={usuario.empresaId} de={de} ate={ate} osLink={osLink} />}
      </div>
    </main>
  );
}

type LinkDaOs = (id: string, numero: number) => React.ReactNode;

async function Consumo({ empresaId, de, ate, pagina: pedida, osLink }: { empresaId: string; de: string; ate: string; pagina?: string; osLink: LinkDaOs }) {
  const { consumos } = await consumoDasOs(empresaId);
  const noPeriodo = consumos.filter((c) => c.os.dia >= de && c.os.dia <= ate);
  if (!noPeriodo.length) {
    return (
      <section className="lista">
        <Vazio titulo="Nenhum material registrado em OS neste período">
          Aparece aqui quando o técnico registra o material usado na OS, no app ou no site.
        </Vazio>
      </section>
    );
  }
  const tecnicos = consumoPorTecnico(noPeriodo);
  const pagina = paginar(noPeriodo, pedida);
  const total = noPeriodo.reduce((t, c) => t + c.custoUsado, 0);
  const semCusto = noPeriodo.reduce((t, c) => t + c.semCusto, 0);
  return (
    <>
      <section className="lista" aria-label="Consumo por técnico">
        <div className="lista-barra">
          <span className="lista-barra-rotulo">Por técnico</span>
          <span className="fraco">
            {noPeriodo.length} OS · {dinheiro(total)} em material
            {semCusto ? ` · ${semCusto} ${semCusto === 1 ? "linha sem custo" : "linhas sem custo"} no cadastro` : ""}
          </span>
        </div>
        <div className="tabela-rolagem">
          <table className="tabela">
            <thead>
              <tr>
                <th>Técnico</th>
                <th className="num">OS</th>
                <th className="num">Material</th>
                <th className="num">Média por OS</th>
                <th className="num">Contra o previsto</th>
              </tr>
            </thead>
            <tbody>
              {tecnicos.map((t) => (
                <tr key={t.tecnicoId ?? "sem"}>
                  <td>{t.tecnico}</td>
                  <td className="num">{t.ordens}</td>
                  <td className="num forte">{dinheiro(t.custoUsado)}</td>
                  <td className="num">{dinheiro(t.custoPorOs)}</td>
                  <td className={`num ${t.diferenca > 0 ? "ruim" : ""}`}>{t.diferenca === 0 ? "—" : comSinal(t.diferenca)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="lista" id="lista" aria-label="Consumo por OS">
        <div className="lista-barra">
          <span className="lista-barra-rotulo">Por serviço</span>
          <span className="fraco">“Contra o previsto” compara só o que estava no kit, nas OS concluídas.</span>
        </div>
        <div className="tabela-rolagem">
          <table className="tabela">
            <thead>
              <tr>
                <th>OS</th>
                <th>Material usado</th>
                <th className="num">Custo</th>
                <th className="num">Contra o previsto</th>
              </tr>
            </thead>
            <tbody>
              {pagina.itens.map((c) => (
                <tr key={c.os.id}>
                  <td>
                    <div className="es-item">
                      <strong>{osLink(c.os.id, c.os.numero)}</strong>
                      <span className="es-item-meta">
                        <span>{TIPO_ROTULO[c.os.tipo] ?? c.os.tipo}</span>
                        <span>{c.os.cliente}</span>
                        <span>{c.os.tecnico ?? "sem técnico"}</span>
                        <span>{diaBr(c.os.dia)}</span>
                      </span>
                    </div>
                  </td>
                  <td className="rel-materiais">
                    <Materiais c={c} />
                  </td>
                  <td className="num">{dinheiro(c.custoUsado)}</td>
                  <td className={`num ${(c.diferenca ?? 0) > 0 ? "ruim" : ""}`}>
                    {c.diferenca === null ? <span className="fraco">sem previsto</span> : c.diferenca === 0 ? "igual" : comSinal(c.diferenca)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Paginacao {...pagina} rotulo="OS" href={(n) => endereco("/estoque/analise", { ver: "consumo", de, ate }, { pagina: n })} />
      </section>
    </>
  );
}

function Materiais({ c }: { c: ConsumoDaOs }) {
  return (
    <ul className="lista-limpa">
      {c.linhas.map((l) => (
        <li key={l.item.id}>
          {quantidadeLegivel(l.usado)} {l.item.unidade} · {l.item.nome}
          {l.previsto !== null && l.previsto !== l.usado && <span className="fraco"> (previsto {quantidadeLegivel(l.previsto)})</span>}
        </li>
      ))}
    </ul>
  );
}

async function Compras({ empresaId, hoje, prazo, pagina: pedida }: { empresaId: string; hoje: string; prazo: number; pagina?: string }) {
  const d = await demandaDasOsAbertas(empresaId);
  const linhas = preverFalta(d.itens, d.saldos, d.demandas, hoje, prazo);
  const aComprar = linhas.filter((l) => l.comprar > 0);
  const custo = aComprar.reduce((t, l) => t + (l.custoDaCompra ?? 0), 0);
  const pagina = paginar(linhas, pedida);
  return (
    <>
      <form className="lista-barra rel-barra" method="get" action="/estoque/analise">
        <input type="hidden" name="ver" value="compras" />
        <label className="rel-campo">
          <span className="lista-barra-rotulo">Prazo de entrega do fornecedor (dias)</span>
          <input className="es-campo num rel-curto" type="number" name="prazo" min={0} max={90} defaultValue={prazo} />
        </label>
        <button type="submit" className="botao secundario">
          Recalcular
        </button>
      </form>

      <section className="lista" id="lista" aria-label="O que vai faltar">
        <div className="lista-barra">
          <span className="lista-barra-rotulo">
            {d.abertas} OS abertas · {aComprar.length} {aComprar.length === 1 ? "item a comprar" : "itens a comprar"}
            {custo ? ` · cerca de ${dinheiro(custo)}` : ""}
          </span>
        </div>
        {linhas.length === 0 ? (
          <Vazio titulo="Nada a comprar agora">As OS abertas não pedem material e nenhum item está abaixo do mínimo.</Vazio>
        ) : (
          <>
            <div className="tabela-rolagem">
              <table className="tabela">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th className="num">Em estoque</th>
                    <th className="num">As OS pedem</th>
                    <th className="num">Sobra</th>
                    <th>Falta em</th>
                    <th className="num">Comprar</th>
                    <th>Pedir até</th>
                  </tr>
                </thead>
                <tbody>
                  {pagina.itens.map((l) => (
                    <tr key={l.item.id}>
                      <td>
                        <div className="es-item">
                          <strong>{l.item.nome}</strong>
                          <span className="es-item-meta">
                            {l.ordens.length > 0 && <span>OS {l.ordens.map((n) => numeroOs(n)).join(", ")}</span>}
                            {l.estimado > 0 && <span>{quantidadeLegivel(l.estimado)} por estimativa</span>}
                            {l.item.minimo !== null && <span>mínimo {quantidadeLegivel(l.item.minimo)}</span>}
                          </span>
                        </div>
                      </td>
                      <td className={`num ${l.saldo < 0 ? "ruim" : ""}`}>
                        {quantidadeLegivel(l.saldo)} {l.item.unidade}
                      </td>
                      <td className="num">{l.demanda ? quantidadeLegivel(l.demanda) : "—"}</td>
                      <td className={`num ${l.sobra < 0 ? "ruim" : ""}`}>{quantidadeLegivel(l.sobra)}</td>
                      <td className={l.faltaEm ? "ruim" : "fraco"}>{l.faltaEm ? (l.faltaEm <= hoje ? "já falta" : curto(l.faltaEm)) : "—"}</td>
                      <td className="num forte">
                        {l.comprar > 0 ? `${quantidadeLegivel(l.comprar)} ${l.item.unidade}` : "—"}
                        {l.custoDaCompra !== null && <div className="fraco">{dinheiro(l.custoDaCompra)}</div>}
                      </td>
                      <td>{l.pedirAte ? (l.pedirAte <= hoje ? <span className="pilula sev-critico">hoje</span> : curto(l.pedirAte)) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Paginacao {...pagina} href={(n) => endereco("/estoque/analise", { ver: "compras", prazo: String(prazo) }, { pagina: n })} />
          </>
        )}
      </section>

      {d.foraDoEstoque.length > 0 && (
        <section className="lista" aria-label="No kit, sem item no estoque">
          <div className="lista-barra">
            <span className="lista-barra-rotulo">No kit das OS, mas sem item no estoque</span>
            <span className="fraco">Cadastre o item (ou lance a nota) para entrar na conta.</span>
          </div>
          <ul className="lista-limpa rel-solta">
            {d.foraDoEstoque.map((f, i) => (
              <li key={i}>
                {quantidadeLegivel(f.quantidade)} {f.unidade} · {f.descricao}{" "}
                <span className="fraco">
                  (OS {numeroOs(f.numero)}, {curto(f.dia)})
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {d.semPrevisao.length > 0 && (
        <p className="fraco">
          Fora da conta, por não ter kit nem histórico: {d.semPrevisao.map((s) => `OS ${numeroOs(s.numero)} (${TIPO_ROTULO[s.tipo] ?? s.tipo})`).join(", ")}.
        </p>
      )}
    </>
  );
}

async function Alertas({ empresaId, de, ate, osLink }: { empresaId: string; de: string; ate: string; osLink: LinkDaOs }) {
  const [{ consumos, itens }, perdas] = await Promise.all([consumoDasOs(empresaId), perdasNoPeriodo(empresaId, de, ate)]);
  const f = foraDoPadrao(consumos, de, ate);
  const materiais = perdasPorMaterial(perdas, itens);
  return (
    <>
      <section className="lista" aria-label="OS com consumo fora do padrão">
        <div className="lista-barra">
          <span className="lista-barra-rotulo">OS que gastaram acima do esperado</span>
          <span className="fraco">
            Acima do kit, ou 50% acima do costume (com {AMOSTRA_MINIMA} OS ou mais do mesmo tipo e item; instalação compara por módulo).
          </span>
        </div>
        {f.ordens.length === 0 ? (
          <Vazio titulo="Nada fora do padrão neste período">
            {f.comPadrao === 0 ? "Ainda há pouco histórico: por ora só o que passa do kit aparece aqui." : ""}
          </Vazio>
        ) : (
          <div className="tabela-rolagem">
            <table className="tabela">
              <thead>
                <tr>
                  <th>OS</th>
                  <th>Material</th>
                  <th className="num">Usou</th>
                  <th className="num">Esperado</th>
                  <th className="num">Custo a mais</th>
                </tr>
              </thead>
              <tbody>
                {f.ordens.slice(0, 50).map((o) => (
                  <tr key={`${o.os.id}-${o.item.id}`}>
                    <td>
                      <div className="es-item">
                        <strong>{osLink(o.os.id, o.os.numero)}</strong>
                        <span className="es-item-meta">
                          <span>{o.os.tecnico ?? "sem técnico"}</span>
                          <span>{diaBr(o.os.dia)}</span>
                        </span>
                      </div>
                    </td>
                    <td>{o.item.nome}</td>
                    <td className="num ruim">
                      {quantidadeLegivel(o.usado)} {o.item.unidade}
                    </td>
                    <td className="num">
                      {quantidadeLegivel(o.esperado)} <span className="fraco">{o.razao === "acima_do_kit" ? "no kit" : "de costume"}</span>
                    </td>
                    <td className="num">{o.custoDoExcesso === null ? "—" : dinheiro(o.custoDoExcesso)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="lista" aria-label="Técnicos destoando">
        <div className="lista-barra">
          <span className="lista-barra-rotulo">Técnicos destoando</span>
          <span className="fraco">Quem, na média, gasta 20% ou mais que o costume (3 OS ou mais).</span>
        </div>
        {f.tecnicos.length === 0 ? (
          <Vazio titulo="Ninguém destoando">{f.comPadrao === 0 ? "Precisa de mais histórico para comparar." : ""}</Vazio>
        ) : (
          <ul className="lista-limpa rel-solta">
            {f.tecnicos.map((t) => (
              <li key={t.tecnico}>
                <strong>{t.tecnico}</strong>: {Math.round((t.indice - 1) * 100)}% acima do costume, em {t.ordens} OS
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="lista" aria-label="Material com perdas">
        <div className="lista-barra">
          <span className="lista-barra-rotulo">Perdas por material</span>
          <span className="fraco">Saídas por avaria ou perda e o que faltou nas contagens.</span>
        </div>
        {materiais.length === 0 ? (
          <Vazio titulo="Nenhuma perda neste período" />
        ) : (
          <div className="tabela-rolagem">
            <table className="tabela">
              <thead>
                <tr>
                  <th>Material</th>
                  <th className="num">Vezes</th>
                  <th className="num">Quantidade</th>
                  <th className="num">Valor</th>
                  <th>Última</th>
                </tr>
              </thead>
              <tbody>
                {materiais.slice(0, 50).map((m) => (
                  <tr key={m.item.id}>
                    <td>
                      <div className="es-item">
                        <strong>
                          <Link href={`/estoque/movimentos?item=${m.item.id}`} className="es-item-link">
                            {m.item.nome}
                          </Link>
                        </strong>
                        <span className="es-item-meta">
                          {m.vezes >= 2 && <span className="pilula sev-atencao">recorrente</span>}
                          {m.lancadas > 0 && <span>{m.lancadas} por avaria ou perda</span>}
                          {m.contagens > 0 && <span>{m.contagens} em contagem</span>}
                        </span>
                      </div>
                    </td>
                    <td className="num">{m.vezes}</td>
                    <td className="num">
                      {quantidadeLegivel(m.quantidade)} {m.item.unidade}
                    </td>
                    <td className="num">{m.valor === null ? "—" : dinheiro(m.valor)}</td>
                    <td className="fraco">{diaBr(diaDe(m.ultima))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
