import { and, asc, eq, ne } from "drizzle-orm";
import { PackageMinus } from "lucide-react";

import { db, schema } from "@/db";
import { exigirEstoque } from "@/estoque/acesso";
import { itensComSaldo } from "@/estoque/estoque";
import { MOTIVOS_SAIDA } from "@/estoque/regras";

import { Cabecalho, Cartao } from "../../_ui";
import { FormularioDeSaida, type DestinoDaSaida } from "./formulario";

export const dynamic = "force-dynamic";

/**
 * Saída avulsa: o material que sai sem OS (venda no balcão, obra, garantia,
 * perda, uso interno). A OS continua dando baixa sozinha; isto é para o resto.
 */
export default async function Saida({ searchParams }: { searchParams: Promise<{ erro?: string }> }) {
  const usuario = await exigirEstoque();
  const { erro } = await searchParams;
  const [itens, clientes] = await Promise.all([
    itensComSaldo(usuario.empresaId),
    db.query.cliente.findMany({
      where: eq(schema.cliente.empresaId, usuario.empresaId),
      columns: { id: true, nome: true, cidade: true },
      with: {
        projetos: {
          columns: { id: true, titulo: true },
          where: and(ne(schema.projeto.situacao, "cancelado")),
        },
      },
      orderBy: asc(schema.cliente.nome),
    }),
  ]);

  // Cada cliente aparece sozinho e com cada obra dele: "Fulano — Usina 5 kWp".
  const destinos: DestinoDaSaida[] = [];
  const vistos = new Set<string>();
  for (const c of clientes) {
    const base = c.cidade ? `${c.nome} (${c.cidade})` : c.nome;
    const rotulo = vistos.has(base) ? `${base} · ${c.id.slice(0, 4)}` : base;
    vistos.add(rotulo);
    destinos.push({ clienteId: c.id, projetoId: null, rotulo });
    for (const p of c.projetos) destinos.push({ clienteId: c.id, projetoId: p.id, rotulo: `${rotulo} — ${p.titulo}` });
  }

  return (
    <main>
      <Cabecalho
        trilha={[{ href: "/estoque", rotulo: "Estoque" }]}
        titulo="Saída avulsa"
        meta="O material que sai sem OS: venda no balcão, obra, garantia, perda, uso interno. O que o técnico usa na OS sai sozinho."
      />
      {erro && (
        <p className="aviso erro" role="alert">
          {erro}
        </p>
      )}
      <div className="pagina-corpo pilha">
        <Cartao
          titulo="O que saiu"
          icone={<PackageMinus size={16} />}
          ajuda="Venda e obra pedem o cliente: é o que dá o custo de material por obra (Movimentos, filtrado pelo cliente). O saldo pode ficar negativo — a tela marca em vermelho até a nota entrar."
        >
          <FormularioDeSaida
            itens={itens
              .filter((i) => i.ativo)
              .map((i) => ({ id: i.id, nome: i.nome, unidade: i.unidade, saldo: i.saldo, codigo: i.codigo, ean: i.ean }))}
            destinos={destinos}
            motivos={Object.entries(MOTIVOS_SAIDA).map(([valor, m]) => ({ valor, rotulo: m.rotulo, exigeCliente: m.exigeCliente }))}
          />
        </Cartao>
      </div>
    </main>
  );
}
