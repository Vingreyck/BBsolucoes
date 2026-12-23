// O Next transforma o JSX sem precisar do React no escopo; o tsx (dos scripts
// de teste) usa a transformação clássica, que precisa. Importar serve aos dois.
import React from "react";

import { formatarInstante } from "@/os/relogio";

import { diaBr, type DiaDoItem, type LinhaDaPosicao } from "./analise";
import { quantidadeLegivel } from "./regras";
import type { MovimentoListado } from "./relatorios";

type ReactPdf = typeof import("@react-pdf/renderer");

/**
 * A posição do estoque em PDF, para imprimir e bater com as saídas: saldo
 * antes, entrou, saiu, ajuste e saldo no fim de cada item, com uma coluna em
 * branco para anotar a contagem, e os movimentos do período.
 */

export interface DadosDoPdf {
  empresa: string;
  de: string;
  ate: string;
  geradoEm: Date;
  geradoPor: string;
  linhas: LinhaDaPosicao[];
  /** O dia a dia, quando o relatório é de um item só. */
  dias: DiaDoItem[] | null;
  movimentos: MovimentoListado[] | null;
  /** O filtro usado, escrito no topo. */
  filtro: string | null;
}

const COR = { tinta: "#12171c", tinta2: "#4b5560", tinta3: "#6e7a85", linha: "#d9dee4", fundo: "#f3f5f7", destaque: "#a8521f", ruim: "#9b2c2c" };

/**
 * Montar o PDF segura o servidor, e o tempo cresce com as linhas (1.500 levaram
 * 24 s). O saldo sai sempre inteiro; da lista de movimentos vão os últimos, e o
 * PDF diz quantos ficaram de fora.
 */
export const MAXIMO_DE_MOVIMENTOS = 300;

const dinheiro = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const q = (n: number) => (n === 0 ? "—" : quantidadeLegivel(n));

function montar(R: ReactPdf) {
  const { Document, Page, StyleSheet, Text, View } = R;
  const s = StyleSheet.create({
    pagina: { paddingTop: 30, paddingBottom: 40, paddingHorizontal: 30, fontFamily: "Helvetica", fontSize: 8.5, color: COR.tinta },
    topo: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end", borderBottomWidth: 2, borderBottomColor: COR.destaque, paddingBottom: 6 },
    empresa: { fontFamily: "Helvetica-Bold", fontSize: 13, color: COR.destaque },
    titulo: { fontSize: 9, color: COR.tinta2, marginTop: 2 },
    periodo: { fontFamily: "Helvetica-Bold", fontSize: 12, textAlign: "right" },
    info: { color: COR.tinta2, marginTop: 6, marginBottom: 8 },
    secao: { fontFamily: "Helvetica-Bold", fontSize: 10, marginTop: 14, marginBottom: 4 },
    cabecalho: { flexDirection: "row", backgroundColor: COR.fundo, borderBottomWidth: 1, borderBottomColor: COR.linha, paddingVertical: 4, paddingHorizontal: 3 },
    th: { fontFamily: "Helvetica-Bold", fontSize: 7, color: COR.tinta3, textTransform: "uppercase" },
    linha: { flexDirection: "row", borderBottomWidth: 0.5, borderBottomColor: COR.linha, paddingVertical: 3.5, paddingHorizontal: 3 },
    nome: { flex: 1, paddingRight: 6 },
    un: { width: 24 },
    num: { width: 52, textAlign: "right" },
    anota: { width: 56, marginLeft: 10, borderBottomWidth: 0.5, borderBottomColor: COR.tinta3 },
    forte: { fontFamily: "Helvetica-Bold" },
    ruim: { color: COR.ruim },
    quando: { width: 70 },
    oque: { width: 140, paddingRight: 6 },
    quem: { width: 80 },
    total: { marginTop: 6, textAlign: "right", color: COR.tinta2 },
    nota: { marginTop: 10, fontSize: 7.5, color: COR.tinta3, lineHeight: 1.35 },
    rodape: { position: "absolute", bottom: 18, left: 30, right: 30, flexDirection: "row", justifyContent: "space-between", fontSize: 7, color: COR.tinta3 },
  });

  function Posicao({ d }: { d: DadosDoPdf }) {
    const umDia = d.de === d.ate;
    const valor = d.linhas.reduce((t, l) => t + (l.valor ?? 0), 0);
    const nomes = new Map(d.linhas.map((l) => [l.item.id, l.item.nome]));
    const semCusto = d.linhas.filter((l) => l.valor === null && l.final !== 0).length;
    return (
      <Document title={`Estoque ${d.de === d.ate ? d.de : `${d.de} a ${d.ate}`}`}>
        <Page size="A4" style={s.pagina}>
          <View style={s.topo}>
            <View>
              <Text style={s.empresa}>{d.empresa}</Text>
              <Text style={s.titulo}>Posição do estoque</Text>
            </View>
            <Text style={s.periodo}>{umDia ? `Saldo do dia ${diaBr(d.ate)}` : `${diaBr(d.de)} a ${diaBr(d.ate)}`}</Text>
          </View>
          <Text style={s.info}>
            Gerado em {formatarInstante(d.geradoEm)} por {d.geradoPor}
            {d.filtro ? ` · ${d.filtro}` : ""} · {d.linhas.length} {d.linhas.length === 1 ? "item" : "itens"}
          </Text>

          {/* Cada tabela na sua View: o cabeçalho "fixed" se repete só nas páginas dela. */}
          <View>
          <View style={s.cabecalho} fixed>
            <Text style={[s.th, s.nome]}>Item</Text>
            <Text style={[s.th, s.un]}>Un.</Text>
            <Text style={[s.th, s.num]}>Antes</Text>
            <Text style={[s.th, s.num]}>Entrou</Text>
            <Text style={[s.th, s.num]}>Saiu</Text>
            <Text style={[s.th, s.num]}>Ajuste</Text>
            <Text style={[s.th, s.num]}>Saldo</Text>
            <Text style={[s.th, { width: 56, marginLeft: 10 }]}>Contado</Text>
          </View>
          {d.linhas.map((l) => (
            <View key={l.item.id} style={s.linha} wrap={false}>
              <Text style={s.nome}>{l.item.nome}</Text>
              <Text style={s.un}>{l.item.unidade}</Text>
              <Text style={s.num}>{quantidadeLegivel(l.anterior)}</Text>
              <Text style={s.num}>{q(l.entrou)}</Text>
              <Text style={s.num}>{q(l.saiu)}</Text>
              <Text style={s.num}>{q(l.ajuste)}</Text>
              <Text style={[s.num, s.forte, l.final < 0 ? s.ruim : {}]}>{quantidadeLegivel(l.final)}</Text>
              <Text style={s.anota}> </Text>
            </View>
          ))}
          </View>
          {valor !== 0 && (
            <Text style={s.total}>
              Valor do saldo pelo último custo de cada item: {dinheiro(valor)}
              {semCusto ? ` (${semCusto} sem custo no cadastro)` : ""}
            </Text>
          )}

          {d.dias && (
            <>
              <Text style={s.secao} minPresenceAhead={60}>Dia a dia</Text>
              <View>
              <View style={s.cabecalho} fixed>
                <Text style={[s.th, s.nome]}>Dia</Text>
                <Text style={[s.th, s.num]}>Entrou</Text>
                <Text style={[s.th, s.num]}>Saiu</Text>
                <Text style={[s.th, s.num]}>Ajuste</Text>
                <Text style={[s.th, s.num]}>Saldo</Text>
              </View>
              {d.dias.map((x) => (
                <View key={x.dia} style={s.linha} wrap={false}>
                  <Text style={s.nome}>{diaBr(x.dia)}</Text>
                  <Text style={s.num}>{q(x.entrou)}</Text>
                  <Text style={s.num}>{q(x.saiu)}</Text>
                  <Text style={s.num}>{q(x.ajuste)}</Text>
                  <Text style={[s.num, s.forte]}>{quantidadeLegivel(x.saldo)}</Text>
                </View>
              ))}
              </View>
            </>
          )}

          {d.movimentos && (
            <>
              <Text style={s.secao} minPresenceAhead={60}>{umDia ? "Movimentos do dia" : "Movimentos do período"}</Text>
              {d.movimentos.length > MAXIMO_DE_MOVIMENTOS && (
                <Text style={s.info}>
                  Estão aqui os {MAXIMO_DE_MOVIMENTOS} últimos de {d.movimentos.length}. O saldo acima conta todos. Para a lista inteira, escolha um período menor.
                </Text>
              )}
              {d.movimentos.length === 0 ? (
                <Text style={{ color: COR.tinta2 }}>Nenhum movimento.</Text>
              ) : (
                <View>
                  <View style={s.cabecalho} fixed>
                    <Text style={[s.th, s.quando]}>Quando</Text>
                    <Text style={[s.th, s.nome]}>Item</Text>
                    <Text style={[s.th, s.oque]}>O que foi</Text>
                    <Text style={[s.th, s.quem]}>Quem</Text>
                    <Text style={[s.th, s.num]}>Qtd.</Text>
                  </View>
                  {d.movimentos.slice(-MAXIMO_DE_MOVIMENTOS).map((m, i) => (
                    <View key={i} style={s.linha} wrap={false}>
                      <Text style={s.quando}>{formatarInstante(m.criadoEm, false)}</Text>
                      <Text style={s.nome}>{nomes.get(m.itemId) ?? ""}</Text>
                      <Text style={s.oque}>{[m.oQue, m.para].filter(Boolean).join(" · ")}</Text>
                      <Text style={s.quem}>{m.quem ?? "Selebi"}</Text>
                      <Text style={s.num}>
                        {m.quantidade > 0 ? "+" : ""}
                        {quantidadeLegivel(m.quantidade)}
                      </Text>
                    </View>
                  ))}
                </View>
              )}
            </>
          )}

          <Text style={s.nota}>
            O saldo de um dia é o que estava lançado no Selebi até a meia-noite daquele dia. O que for lançado depois entra no dia em que foi lançado.
          </Text>
          <View style={s.rodape} fixed>
            <Text>{d.empresa}</Text>
            <Text render={({ pageNumber, totalPages }) => `Página ${pageNumber} de ${totalPages}`} />
          </View>
        </Page>
      </Document>
    );
  }

  return { Posicao, renderToBuffer: R.renderToBuffer };
}

let montado: ReturnType<typeof montar> | null = null;

export async function gerarPdfDoEstoque(d: DadosDoPdf): Promise<Buffer> {
  montado ??= montar(await import("@react-pdf/renderer"));
  const { Posicao, renderToBuffer } = montado;
  return renderToBuffer(<Posicao d={d} />);
}
