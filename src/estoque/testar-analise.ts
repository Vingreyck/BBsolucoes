/**
 * As contas dos relatórios do estoque (`analise.ts`) e o PDF, sem banco. Roda
 * dentro do `npm run testar:regras`. Itens, OS e pessoas inventados.
 */

import {
  classeDoMovimento,
  consumoPorOs,
  consumoPorTecnico,
  diaADia,
  diaDe,
  diaValido,
  faltaPorOs,
  filtrarPosicao,
  foraDoPadrao,
  inicioDoDia,
  montarPosicao,
  perdasPorMaterial,
  periodoDe,
  preverFalta,
  usoTipico,
  valorDosProdutos,
  type ConsumoDaOs,
  type ItemDoRelatorio,
  type MovimentoDoRelatorio,
  type OsDoConsumo,
} from "./analise";
import { gerarPdfDoEstoque } from "./relatorio-pdf";

type Confere = (condicao: boolean, o_que: string) => void;

const item = (id: string, nome: string, custo: number | null = null, minimo: number | null = null, criado = "2026-12-01"): ItemDoRelatorio => ({
  id,
  nome,
  codigo: id === "cabo" ? "C6" : null,
  unidade: id === "cabo" ? "m" : "un",
  custo,
  minimo,
  ativo: true,
  criadoEm: inicioDoDia(criado),
});

const mov = (itemId: string, quantidade: number, classe: MovimentoDoRelatorio["classe"], quando: string): MovimentoDoRelatorio => ({
  itemId,
  quantidade,
  classe,
  criadoEm: new Date(quando),
});

export async function testarAnalise(confere: Confere): Promise<void> {
  const igual = (obtido: unknown, esperado: unknown, o_que: string) =>
    confere(JSON.stringify(obtido) === JSON.stringify(esperado), `${o_que} — esperava ${JSON.stringify(esperado)}, veio ${JSON.stringify(obtido)}`);

  // ------------------------------------------------------------ dias
  igual(diaDe(new Date("2026-12-24T02:59:59Z")), "2026-12-23", "23h59 de Sergipe ainda é o dia 23");
  igual(diaDe(new Date("2026-12-24T03:00:00Z")), "2026-12-24", "meia-noite de Sergipe abre o dia 24");
  igual(inicioDoDia("2026-12-24").toISOString(), "2026-12-24T03:00:00.000Z", "o dia começa às 3h UTC");
  igual(diaValido("2026-02-30"), null, "30 de fevereiro não é data");
  igual(periodoDe(null, null, "2026-12-23"), { de: "2026-12-23", ate: "2026-12-23" }, "sem data, hoje");
  igual(periodoDe("2026-12-20", null, "2026-12-23"), { de: "2026-12-20", ate: "2026-12-23" }, "só o começo: até hoje");
  igual(periodoDe(null, "2026-12-10", "2026-12-23"), { de: "2026-12-10", ate: "2026-12-10" }, "só o fim: aquele dia");
  igual(periodoDe("2026-12-23", "2026-12-01", "2026-12-23"), { de: "2026-12-01", ate: "2026-12-23" }, "invertido, desvira");
  igual(periodoDe("lixo", null, "2026-12-23", 90).de, "2026-09-25", "data ruim: o padrão de 90 dias");

  // ------------------------------------------------------------ posição
  igual(classeDoMovimento({ motivo: "estorno", ordemServicoId: "o", saidaId: null, daCargaInicial: false }), "saida", "estorno de OS volta para a coluna de saída");
  igual(classeDoMovimento({ motivo: "estorno", ordemServicoId: null, saidaId: null, daCargaInicial: false }), "entrada", "estorno de nota é entrada desfeita");
  igual(classeDoMovimento({ motivo: "ajuste", ordemServicoId: null, saidaId: null, daCargaInicial: true }), "ajuste", "carga inicial é ajuste");

  const itens = [item("cabo", "Cabo solar 6mm preto", 5.5, 50), item("mod", "Módulo 550W", 600), item("novo", "Item novo", null, null, "2026-12-24")];
  const movs = [
    mov("cabo", 100, "entrada", "2026-12-23T12:00:00Z"),
    mov("cabo", -30, "saida", "2026-12-23T15:00:00Z"),
    mov("cabo", 5, "saida", "2026-12-23T18:00:00Z"),
    mov("cabo", -2, "ajuste", "2026-12-23T20:00:00Z"),
  ];
  const linhas = montarPosicao(itens, new Map([["cabo", 10], ["mod", 8]]), movs, "2026-12-23");
  igual(linhas.map((l) => l.item.id), ["cabo", "mod"], "item criado depois do dia não aparece");
  igual([linhas[0].anterior, linhas[0].entrou, linhas[0].saiu, linhas[0].ajuste, linhas[0].final], [10, 100, 25, -2, 83], "antes + entrou − saiu (com o estorno) + ajuste = saldo");
  igual(linhas[1].final, 8, "item parado mantém o saldo");
  igual(linhas[1].valor, 4800, "valor pelo último custo");
  igual([linhas[0].valor, valorDosProdutos(linhas).total], [456.5, 5256.5], "valor total: a soma da coluna (83 × 5,50 + 8 × 600)");
  const quebrado = montarPosicao(
    [item("a", "A", 0.35), item("b", "B", 0.35), item("c", "C"), item("d", "D")],
    new Map([["a", 3], ["b", 1.333], ["c", 2]]),
    [],
    "2026-12-23",
  );
  igual(quebrado.map((l) => l.valor), [1.05, 0.47, null, null], "cada linha fecha em centavos; sem valor no cadastro fica vazio");
  igual(valorDosProdutos(quebrado), { total: 1.52, semValor: 1 }, "o total é a soma do que está impresso, e conta só quem tem saldo sem valor");
  igual(filtrarPosicao(linhas, { item: null, q: "c6", soMexeu: false }).length, 1, "a busca acha pelo código");
  igual(filtrarPosicao(linhas, { item: null, q: "", soMexeu: true }).map((l) => l.item.id), ["cabo"], "só o que mexeu");

  const dias = diaADia(10, [mov("cabo", -4, "saida", "2026-12-21T13:00:00Z"), ...movs], "2026-12-20", "2026-12-23");
  igual(dias.map((d) => d.saldo), [10, 6, 6, 79], "dia a dia: 10, 6, 6, 79 (o dia sem movimento repete)");
  igual(diaADia(1, [mov("cabo", 1, "entrada", "2026-06-10T12:00:00Z")], "2026-01-01", "2026-12-31").length, 3, "período longo: só as pontas e os dias com movimento");

  // ------------------------------------------------------------ consumo
  const os = (id: string, numero: number, extra: Partial<OsDoConsumo> = {}): OsDoConsumo => ({
    id, numero, tipo: "instalacao", status: "concluida", tecnicoId: "t1", tecnico: "Técnico Um", cliente: "Cliente", modulos: 10, dia: "2026-12-10", ...extra,
  });
  const consumos = consumoPorOs(
    [os("a", 1), os("b", 2, { status: "cancelada" }), os("c", 3, { status: "agendada", tecnicoId: "t2", tecnico: "Técnico Dois" })],
    [
      { osId: "a", itemId: "mod", quantidade: 11 },
      { osId: "a", itemId: "cabo", quantidade: 40 },
      { osId: "b", itemId: "mod", quantidade: 5 },
      { osId: "c", itemId: "mod", quantidade: 1 },
    ],
    [{ osId: "a", itemId: "mod", quantidade: 10 }, { osId: "c", itemId: "mod", quantidade: 10 }],
    itens,
  );
  igual(consumos.map((c) => c.os.numero), [3, 1], "OS cancelada fica fora; a mais nova primeiro");
  igual(consumos[1].custoUsado, 11 * 600 + 40 * 5.5, "custo da OS: tudo o que usou");
  igual(consumos[1].diferenca, 600, "um módulo a mais que o kit; o cabo fora do kit não conta");
  igual(consumos[0].diferenca, null, "OS em andamento não tem diferença ainda");
  const tecnicos = consumoPorTecnico(consumos);
  igual(tecnicos.map((t) => [t.tecnico, t.ordens]), [["Técnico Um", 1], ["Técnico Dois", 1]], "por técnico, o que mais gastou primeiro");

  // ------------------------------------------------------------ previsão
  const tipico = usoTipico([
    { tipo: "limpeza", osId: "1", itemId: "det", quantidade: 1 },
    { tipo: "limpeza", osId: "2", itemId: "det", quantidade: 3 },
    { tipo: "limpeza", osId: "3", itemId: "det", quantidade: 2 },
    { tipo: "limpeza", osId: "3", itemId: "pano", quantidade: 1 },
    { tipo: "corretiva", osId: "4", itemId: "fus", quantidade: 1 },
  ]);
  igual([...(tipico.get("limpeza") ?? [])], [["det", 2]], "estima o que aparece em metade das OS, pela do meio");
  confere(!tipico.has("corretiva"), "uma OS só não estima nada");

  const previsao = preverFalta(
    itens,
    new Map([["cabo", 60], ["mod", 12]]),
    [
      { itemId: "mod", quantidade: 10, dia: "2026-12-28", osId: "o7", numero: 7, base: "previsto" },
      { itemId: "mod", quantidade: 10, dia: "2027-01-05", osId: "o8", numero: 8, base: "previsto" },
      { itemId: "cabo", quantidade: 20, dia: null, osId: "o9", numero: 9, base: "previsto" },
    ],
    "2026-12-23",
    7,
  );
  const modulo = previsao.find((p) => p.item.id === "mod")!;
  igual([modulo.demanda, modulo.sobra, modulo.faltaEm, modulo.comprar, modulo.pedirAte], [20, -8, "2027-01-05", 8, "2026-12-29"], "módulo: falta na 2ª OS, pedir uma semana antes");
  const cabo = previsao.find((p) => p.item.id === "cabo")!;
  igual([cabo.faltaEm, cabo.comprar, cabo.pedirAte], [null, 10, null], "OS sem data: compra pelo mínimo, sem dia para pedir");
  const negativo = preverFalta([itens[1]], new Map([["mod", -2]]), [], "2026-12-23", 7)[0];
  igual([negativo.faltaEm, negativo.comprar, negativo.pedirAte], ["2026-12-23", 2, "2026-12-23"], "saldo negativo já falta hoje");

  // ------------------------------------------------------------ que OS fica sem material
  const pede = (osId: string, itemId: string, quantidade: number, dia: string | null, base: "previsto" | "estimado" = "previsto") => ({ itemId, quantidade, dia, osId, numero: 1, base });
  const faltas = faltaPorOs(
    new Map([["mod", 12], ["cabo", 60], ["mc4", -3]]),
    [
      pede("semData", "mod", 5, null),
      pede("janeiro", "mod", 10, "2027-01-05"),
      pede("amanha", "mod", 10, "2026-12-24"),
      pede("amanha", "cabo", 40, "2026-12-24"),
      pede("atrasada", "mc4", 2, "2026-12-01"),
      pede("visita", "mod", 50, "2026-12-24", "estimado"),
    ],
    "2026-12-23",
  );
  confere(!faltas.has("amanha"), "a OS mais próxima leva o que há primeiro");
  igual(faltas.get("janeiro"), [{ itemId: "mod", precisa: 10, falta: 8 }], "a seguinte fica com o que sobrou");
  igual(faltas.get("semData"), [{ itemId: "mod", precisa: 5, falta: 5 }], "a sem data é a última da fila");
  igual(faltas.get("atrasada"), [{ itemId: "mc4", precisa: 2, falta: 2 }], "saldo negativo vale zero, e não aumenta a falta");
  confere(!faltas.has("visita"), "estimativa não diz que uma OS está sem material");

  // ------------------------------------------------------------ fora do padrão
  const obra = (n: number, modulos: number, cabos: number, tecnicoId = "t1"): ConsumoDaOs => ({
    os: os(`x${n}`, 100 + n, { modulos, tecnicoId, tecnico: tecnicoId === "t1" ? "Técnico Um" : "Técnico Dois" }),
    linhas: [{ item: itens[0], usado: cabos, previsto: null }],
    custoUsado: 0,
    diferenca: null,
    semCusto: 0,
  });
  const normais = [obra(1, 10, 40), obra(2, 20, 80), obra(3, 8, 32), obra(4, 10, 40), obra(5, 12, 48)];
  const f = foraDoPadrao([...normais, obra(6, 10, 90, "t2")], "2026-12-01", "2026-12-31");
  igual(f.ordens.map((o) => [o.os.numero, o.esperado, o.razao]), [[106, 40, "acima_do_costume"]], "obra grande gasta mais cabo sem ser fora do padrão; a que passou do costume por módulo aparece");
  confere(f.tecnicos.length === 0, "uma OS só não marca o técnico");
  const doDois = [1, 2, 3, 4, 5].map((n) => obra(20 + n, 10, 60, "t2"));
  const f2 = foraDoPadrao([...normais, ...normais.map((c, i) => ({ ...c, os: { ...c.os, id: `y${i}`, numero: 200 + i } })), ...doDois], "2026-12-01", "2026-12-31");
  igual(f2.tecnicos.map((t) => [t.tecnico, Math.round((t.indice - 1) * 100)]), [["Técnico Dois", 50]], "técnico que gasta 50% a mais em várias OS aparece");
  const doKit = foraDoPadrao([consumos[1]], "2026-12-01", "2026-12-31");
  igual(doKit.ordens.map((o) => o.razao), [], "um módulo a mais em dez está dentro da folga do kit (10%)");
  igual(foraDoPadrao([...normais, obra(6, 10, 90)], "2026-01-01", "2026-01-31").ordens.length, 0, "fora do período pedido não aparece");

  // ------------------------------------------------------------ perdas
  const perdas = perdasPorMaterial(
    [
      { itemId: "mod", quantidade: 1, origem: "saida", criadoEm: new Date("2026-12-02T12:00:00Z") },
      { itemId: "mod", quantidade: 2, origem: "contagem", criadoEm: new Date("2026-12-10T12:00:00Z") },
      { itemId: "cabo", quantidade: 3, origem: "contagem", criadoEm: new Date("2026-12-11T12:00:00Z") },
    ],
    itens,
  );
  igual([perdas[0].item.id, perdas[0].vezes, perdas[0].quantidade, perdas[0].valor], ["mod", 2, 3, 1800], "material com perdas repetidas vem primeiro, com o valor");

  // ------------------------------------------------------------ PDF
  const muitos = Array.from({ length: 90 }, (_, i) => item(`i${i}`, `Item de teste número ${i} com um nome comprido para quebrar a linha`, 10));
  const pdf = await gerarPdfDoEstoque({
    empresa: "Empresa Exemplo",
    de: "2026-12-23",
    ate: "2026-12-23",
    geradoEm: new Date("2026-12-23T20:00:00Z"),
    geradoPor: "Fulano",
    linhas: montarPosicao([...muitos, ...itens], new Map([["i3", -4]]), movs, "2026-12-23"),
    dias,
    movimentos: movs.map((m) => ({ ...m, oQue: "OS 0012", para: "Cliente Exemplo", quem: null })),
    filtro: "busca “cabo”",
  });
  const paginas = (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  confere(pdf.subarray(0, 5).toString("latin1") === "%PDF-" && paginas >= 3, `PDF do saldo com ${paginas} páginas`);
}
