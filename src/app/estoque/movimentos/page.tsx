import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { ArrowLeftRight, Undo2 } from "lucide-react";
import Link from "next/link";

import { db, schema } from "@/db";
import { exigirEstoque } from "@/estoque/acesso";
import { temOs } from "@/os/acesso";
import { itensComSaldo, movimentos } from "@/estoque/estoque";
import { MOTIVOS_SAIDA, quantidadeLegivel } from "@/estoque/regras";
import { formatarInstante } from "@/os/relogio";
import { numeroOs } from "@/os/tipos";

import { Cabecalho, Vazio } from "../../_ui";
import { endereco, paginar, Paginacao } from "../../_ui/paginacao";
import { desfazerSaidaAction } from "../actions";

export const dynamic = "force-dynamic";

const MOTIVO: Record<string, string> = {
  entrada: "Entrada",
  os: "Usado em OS",
  saida: "Saída avulsa",
  estorno: "Estorno",
  ajuste: "Ajuste",
};

const ORIGEM: Record<string, string> = { web: "site", app: "app", sistema: "automático" };

/**
 * O livro do estoque: cada entrada, saída pela OS, ajuste de contagem e
 * estorno, do mais novo para o mais antigo. Nada se apaga — a correção de uma
 * OS aparece como estorno logo acima da saída.
 */
export default async function Movimentos({
  searchParams,
}: {
  searchParams: Promise<{ item?: string; motivo?: string; pagina?: string; cliente?: string; ok?: string; erro?: string }>;
}) {
  const usuario = await exigirEstoque();
  const sp = await searchParams;
  const itens = await itensComSaldo(usuario.empresaId);
  const item = sp.item && itens.some((i) => i.id === sp.item) ? itens.find((i) => i.id === sp.item)! : null;
  const motivo = sp.motivo && sp.motivo in MOTIVO ? sp.motivo : "";
  // Só os clientes que já tiveram material: a lista do filtro não fica com centenas de nomes.
  const comMaterial = await db
    .selectDistinct({ clienteId: schema.movimentoEstoque.clienteId })
    .from(schema.movimentoEstoque)
    .where(and(eq(schema.movimentoEstoque.empresaId, usuario.empresaId), sql`${schema.movimentoEstoque.clienteId} is not null`));
  const ids = comMaterial.map((c) => c.clienteId!).filter(Boolean);
  const clientes = ids.length
    ? await db.query.cliente.findMany({
        where: and(eq(schema.cliente.empresaId, usuario.empresaId), inArray(schema.cliente.id, ids)),
        columns: { id: true, nome: true },
        orderBy: asc(schema.cliente.nome),
      })
    : [];
  const cliente = sp.cliente ? (clientes.find((c) => c.id === sp.cliente) ?? null) : null;

  const todos = (await movimentos(usuario.empresaId, { itemId: item?.id, clienteId: cliente?.id })).filter(
    (m) => !motivo || m.motivo === motivo,
  );
  const pagina = paginar(todos, sp.pagina, 50);
  const atuais = { item: item?.id, motivo: motivo || undefined, cliente: cliente?.id };
  const aqui = endereco("/estoque/movimentos", atuais, { pagina: pagina.pagina });
  const ehAdm = usuario.papel === "adm";
  const abreOs = temOs(usuario.papel);
  // Custo do material da obra: o que saiu menos o que voltou, pelo último custo de cada item.
  const custoDaObra = cliente
    ? todos.reduce((t, m) => t + (m.item.custo === null ? 0 : -Number(m.quantidade) * Number(m.item.custo)), 0)
    : null;
  const semCusto = cliente ? new Set(todos.filter((m) => m.item.custo === null).map((m) => m.item.nome)).size : 0;

  return (
    <main>
      <Cabecalho
        trilha={[{ href: "/estoque", rotulo: "Estoque" }]}
        titulo={item ? `Movimentos · ${item.nome}` : "Movimentos"}
        meta={
          item ? (
            <>
              Saldo agora:{" "}
              <strong className={item.saldo < 0 ? "ruim" : ""}>
                {quantidadeLegivel(item.saldo)} {item.unidade}
              </strong>
            </>
          ) : cliente ? (
            <>
              Material de <strong>{cliente.nome}</strong>
              {custoDaObra !== null && (
                <>
                  {" "}
                  · custo{" "}
                  <strong>{custoDaObra.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}</strong>
                  {semCusto ? ` (${semCusto} ${semCusto === 1 ? "item sem custo" : "itens sem custo"} no cadastro)` : ""}
                </>
              )}
            </>
          ) : (
            "Cada entrada, saída (pela OS ou avulsa), ajuste e estorno. O saldo de cada item é a soma destas linhas."
          )
        }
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
        <section className="lista" id="lista" aria-label="Histórico de movimentos">
        <form className="lista-barra" method="get" action="/estoque/movimentos">
          <select name="item" defaultValue={item?.id ?? ""} aria-label="Item">
            <option value="">Todos os itens</option>
            {itens.map((i) => (
              <option key={i.id} value={i.id}>
                {i.nome}
              </option>
            ))}
          </select>
          {clientes.length > 0 && (
            <select name="cliente" defaultValue={cliente?.id ?? ""} aria-label="Cliente ou obra">
              <option value="">Todos os clientes</option>
              {clientes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nome}
                </option>
              ))}
            </select>
          )}
          <select name="motivo" defaultValue={motivo} aria-label="Tipo de movimento">
            <option value="">Todos os tipos</option>
            {Object.entries(MOTIVO).map(([v, r]) => (
              <option key={v} value={v}>
                {r}
              </option>
            ))}
          </select>
          <button type="submit" className="botao secundario">
            Filtrar
          </button>
          {(item || motivo || cliente) && (
            <Link href="/estoque/movimentos" className="link-acao">
              Limpar filtros
            </Link>
          )}
        </form>

          {todos.length === 0 ? (
            <Vazio icone={<ArrowLeftRight size={22} />} titulo="Nenhum movimento">
              Lance uma entrada ou registre material numa OS.
            </Vazio>
          ) : (
            <div className="tabela-rolagem">
              <table className="tabela">
                <thead>
                  <tr>
                    <th>Quando</th>
                    <th>Item</th>
                    <th>O que foi</th>
                    <th className="num">Quantidade</th>
                  </tr>
                </thead>
                <tbody>
                  {pagina.itens.map((m) => {
                    const q = Number(m.quantidade);
                    const ref = m.ordemServico ? (
                      // O papel estoque não abre OS: o número aparece sem link.
                      abreOs ? (
                        <Link href={`/os/${m.ordemServico.id}`}>OS {numeroOs(m.ordemServico.numero)}</Link>
                      ) : (
                        <span>OS {numeroOs(m.ordemServico.numero)}</span>
                      )
                    ) : m.entrada ? (
                      <Link href={`/estoque/entradas/${m.entrada.id}`} title={m.entrada.fornecedor ?? undefined}>
                        {m.entrada.numero ? `Nº ${m.entrada.numero}` : "à mão"}
                      </Link>
                    ) : m.saida ? (
                      <span>{MOTIVOS_SAIDA[m.saida.motivo as keyof typeof MOTIVOS_SAIDA]?.rotulo ?? m.saida.motivo}</span>
                    ) : m.contagemId ? (
                      <span>contagem</span>
                    ) : null;
                    const para = m.projeto ? `${m.cliente?.nome ?? ""} — ${m.projeto.titulo}` : m.cliente?.nome;
                    return (
                      <tr key={m.id}>
                        <td className="fraco">{formatarInstante(m.criadoEm, false)}</td>
                        <td>
                          <div className="es-item">
                            <Link href={endereco("/estoque/movimentos", { item: m.item.id })} className="es-item-link">
                              {m.item.nome}
                            </Link>
                            <span className="es-item-meta">
                              <span>{m.usuario?.nome ?? "Selebi"}</span>
                              <span>{ORIGEM[m.origem] ?? m.origem}</span>
                            </span>
                          </div>
                        </td>
                        <td>
                          <div className="es-item">
                            <span>
                              <span className={`es-origem es-tipo ${m.motivo}`}>{MOTIVO[m.motivo] ?? m.motivo}</span> {ref}
                            </span>
                            {/* A observação da entrada e da saída repete a referência; a do ajuste e do estorno explica. */}
                            {(para || (m.observacao && (m.motivo === "ajuste" || m.motivo === "estorno"))) && (
                              <span className="es-item-meta">
                                {para && m.cliente && (
                                  <span>
                                    <Link href={endereco("/estoque/movimentos", { cliente: m.cliente.id })} className="es-meta-link">
                                      {para}
                                    </Link>
                                  </span>
                                )}
                                {m.observacao && (m.motivo === "ajuste" || m.motivo === "estorno") && <span>{m.observacao}</span>}
                              </span>
                            )}
                            {ehAdm && m.motivo === "saida" && m.saida?.situacao === "lancada" && (
                              <form action={desfazerSaidaAction.bind(null, m.saida.id)} className="form-mini">
                                <input type="hidden" name="volta" value={aqui} />
                                <button type="submit" className="link-perigo">
                                  <Undo2 size={11} aria-hidden /> desfazer esta saída
                                </button>
                              </form>
                            )}
                          </div>
                        </td>
                        <td className="num">
                          <span className={`es-saldo-linha es-saldo${q < 0 ? " negativo" : ""}`}>
                            <span className="es-saldo-valor">
                              {q > 0 ? "+" : ""}
                              {quantidadeLegivel(q)}
                            </span>
                            <span className="es-saldo-un">{m.item.unidade}</span>
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <Paginacao {...pagina} href={(n) => endereco("/estoque/movimentos", atuais, { pagina: n })} rotulo="movimentos" />
        </section>
      </div>
    </main>
  );
}
