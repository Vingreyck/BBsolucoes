/**
 * As regras do estoque sem banco: o XML da NF-e, os itens escritos na
 * observação (a nota da empresa vem com um item só e o resto no texto), a
 * junção sem contar o kit duas vezes, a sugestão de item e a baixa da OS.
 *
 * Roda dentro do `npm run testar:regras`. Notas inventadas: nenhum
 * fornecedor, CNPJ ou chave real.
 */

import { isDeepStrictEqual } from "node:util";

import {
  ajustesDaContagem,
  eanValido,
  ehMotivoSaida,
  itemPeloCodigo,
  juntarVariasNotas,
  lerCsv,
  lerPlanilha,
  materiaisEmTexto,
  mexeuDepoisDeContar,
  momentoDaContagem,
  MOTIVOS_SAIDA,
  previstoDoKit,
  chaveDoNome,
  diferencaDaBaixa,
  ehXmlDeNota,
  itensDoTexto,
  juntarItensDaNota,
  lerXmlDaNota,
  marcarRepetidos,
  normalizarUnidade,
  numeroBr,
  numeroEmTexto,
  quantidadeValida,
  saldoDe,
  situacaoDoSaldo,
  sugerirItem,
  valorEmReais,
  type MovimentoRecente,
} from "./regras";

type Confere = (condicao: boolean, o_que: string) => void;
type Igual = <T>(obtido: T, esperado: T, o_que: string) => void;

export const CHAVE = "28261100000000000191550010000012341000012345";

/** Uma NF-e no formato do fornecedor de kit: um item só, componentes na observação. */
export const XML_KIT = `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
  <NFe><infNFe Id="NFe${CHAVE}" versao="4.00">
    <ide><cUF>28</cUF><nNF>1234</nNF><serie>1</serie><dhEmi>2026-11-20T10:15:00-03:00</dhEmi></ide>
    <emit><CNPJ>00000000000191</CNPJ><xNome>DISTRIBUIDORA SOLAR EXEMPLO LTDA</xNome></emit>
    <det nItem="1">
      <prod><cProd>KIT-55</cProd><xProd>KIT GERADOR FOTOVOLTAICO 5,5 KWP</xProd><uCom>UN</uCom>
        <qCom>1.0000</qCom><vUnCom>14500.0000000000</vUnCom><vProd>14500.00</vProd></prod>
    </det>
    <total><ICMSTot><vNF>14500.00</vNF></ICMSTot></total>
    <infAdic><infCpl>KIT COMPOSTO POR: 10 MODULOS FOTOVOLTAICOS JA SOLAR 550W; 01 INVERSOR GROWATT MIN 5000TL-X; 01 STRING BOX 2E/2S; 40 M CABO SOLAR 6MM PRETO; 40 M CABO SOLAR 6MM VERMELHO; 04 PAR CONECTOR MC4; VALOR APROXIMADO DOS TRIBUTOS R$ 1.234,56 (LEI 12.741/2012); DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL</infCpl></infAdic>
  </infNFe></NFe>
  <protNFe><infProt><chNFe>${CHAVE}</chNFe></infProt></protNFe>
</nfeProc>`;

/** Uma nota normal, com os itens na lista e a observação só de aviso. */
const XML_LISTA = `<NFe xmlns="http://www.portalfiscal.inf.br/nfe"><infNFe Id="NFe${CHAVE.replace(/5$/, "6")}">
  <ide><nNF>88</nNF><dEmi>2026-10-02</dEmi></ide>
  <emit><CNPJ>00000000000272</CNPJ><xNome>CABOS &amp; CONECTORES EXEMPLO</xNome></emit>
  <det nItem="1"><prod><cProd>C6</cProd><xProd>CABO SOLAR 6MM</xProd><uCom>MT</uCom><qCom>100.0000</qCom><vUnCom>5.5</vUnCom></prod></det>
  <det nItem="2"><prod><cProd>MC4</cProd><xProd>CONECTOR MC4 PAR</xProd><uCom>PC</uCom><qCom>20</qCom><vUnCom>9.9</vUnCom></prod>
    <infAdProd>LOTE 33</infAdProd></det>
  <infAdic><infCpl>PEDIDO 555 - VENDEDOR FULANO</infCpl></infAdic>
</infNFe></NFe>`;

export function testarEstoque(confere: Confere, _igual?: Igual): void {
  // O `igual` do testar-regras compara com ===; aqui há listas e objetos.
  const igual = <T,>(obtido: T, esperado: T, o_que: string) =>
    confere(isDeepStrictEqual(obtido, esperado), `${o_que} — esperava ${JSON.stringify(esperado)}, veio ${JSON.stringify(obtido)}`);
  // ---------------------------------------------------------------- números e unidades
  igual(numeroBr("1.234,5"), 1234.5, "número com milhar e vírgula");
  igual(numeroBr("10.0000"), 10, "número do XML com ponto decimal");
  igual(numeroBr("1.000"), 1000, "milhar sem vírgula");
  igual(numeroBr("2,5"), 2.5, "vírgula decimal");
  igual(numeroBr("abc"), null, "texto não é número");
  igual(normalizarUnidade("UND"), "un", "UND vira un");
  igual(normalizarUnidade("PÇ"), "un", "PÇ vira un");
  igual(normalizarUnidade("MT"), "m", "MT vira m");
  igual(normalizarUnidade("Rolo"), "rolo", "rolo continua rolo");
  igual(normalizarUnidade(""), "un", "sem unidade vira un");
  igual(chaveDoNome("Cabo Solar 6 mm"), chaveDoNome("CABO SOLAR 6MM"), "chave ignora caixa e espaço");
  igual(quantidadeValida("2,5"), 2.5, "quantidade com vírgula vale");
  igual(quantidadeValida(0), null, "quantidade zero não vale");
  igual(quantidadeValida(-3), null, "quantidade negativa não vale");
  igual(quantidadeValida("dez"), null, "quantidade em texto não vale");

  // ---------------------------------------------------------------- XML
  confere(ehXmlDeNota(XML_KIT), "reconhece o XML da NF-e (nfeProc)");
  confere(ehXmlDeNota("﻿" + XML_LISTA), "reconhece o XML da NF-e com BOM e sem <?xml");
  confere(!ehXmlDeNota("<html><body>oi</body></html>"), "HTML não é nota");
  confere(!ehXmlDeNota("%PDF-1.7"), "PDF não é XML");

  const kit = lerXmlDaNota(XML_KIT);
  confere(kit !== null, "lê a nota do kit");
  if (kit) {
    igual(kit.numero, "1234", "número da nota");
    igual(kit.chaveAcesso, CHAVE, "chave de acesso de 44 dígitos");
    igual(kit.emitidaEm, "2026-11-20", "data de emissão");
    igual(kit.fornecedor, "DISTRIBUIDORA SOLAR EXEMPLO LTDA", "fornecedor");
    igual(kit.cnpjFornecedor, "00000000000191", "CNPJ do fornecedor");
    igual(kit.valorTotal, 14500, "valor da nota");
    igual(kit.itens.length, 1, "a lista da nota tem um item só");
    igual(kit.itens[0]?.quantidade, 1, "quantidade do XML");
    confere(Boolean(kit.observacao?.includes("MODULOS")), "a observação vem junto");
  }
  const lista = lerXmlDaNota(XML_LISTA);
  igual(lista?.itens.map((i) => [i.descricao, i.quantidade, i.unidade]), [
    ["CABO SOLAR 6MM", 100, "m"],
    ["CONECTOR MC4 PAR", 20, "un"],
  ], "nota com a lista completa");
  igual(lista?.fornecedor, "CABOS & CONECTORES EXEMPLO", "entidade &amp; decodificada");
  igual(lista?.emitidaEm, "2026-10-02", "data no formato antigo (dEmi)");
  igual(lerXmlDaNota("<nada/>"), null, "XML sem infNFe não é nota");

  // ---------------------------------------------------------------- itens na observação
  const obs = itensDoTexto(kit?.observacao);
  igual(
    obs.map((i) => [i.descricao, i.quantidade, i.unidade]),
    [
      ["MODULOS FOTOVOLTAICOS JA SOLAR 550W", 10, "un"],
      ["INVERSOR GROWATT MIN 5000TL-X", 1, "un"],
      ["STRING BOX 2E/2S", 1, "un"],
      ["CABO SOLAR 6MM PRETO", 40, "m"],
      ["CABO SOLAR 6MM VERMELHO", 40, "m"],
      ["CONECTOR MC4", 4, "par"],
    ],
    "observação do kit vira seis itens, sem o aviso dos tributos",
  );
  igual(
    itensDoTexto("Modulo JA Solar 550W - 10 UN\nInversor Growatt MIN 5000TL-X - 1 UN\nCabo solar 6mm (50 M)").map((i) => [i.descricao, i.quantidade, i.unidade]),
    [
      ["Modulo JA Solar 550W", 10, "un"],
      ["Inversor Growatt MIN 5000TL-X", 1, "un"],
      ["Cabo solar 6mm", 50, "m"],
    ],
    "quantidade escrita depois do nome",
  );
  igual(
    itensDoTexto("MODULO 550W QTD: 12 | ESTRUTURA TELHADO CERAMICO QTDE 3 | 10x Conector MC4").map((i) => [i.descricao, i.quantidade]),
    [
      ["MODULO 550W", 12],
      ["ESTRUTURA TELHADO CERAMICO", 3],
      ["Conector MC4", 10],
    ],
    "QTD:, QTDE e 10x",
  );
  igual(
    itensDoTexto("10 MODULOS 550W, 1 INVERSOR 5KW, 2 STRING BOX").map((i) => [i.descricao, i.quantidade]),
    [
      ["MODULOS 550W", 10],
      ["INVERSOR 5KW", 1],
      ["STRING BOX", 2],
    ],
    "itens separados por vírgula",
  );
  igual(itensDoTexto("KIT GERADOR 5,5 KWP").length, 0, "potência com vírgula não vira item");
  igual(itensDoTexto("550W MODULO MONOCRISTALINO").length, 0, "número colado em letra não é quantidade");
  igual(itensDoTexto("Pedido 555 - Vendedor Fulano\nVencimento 10/12").length, 0, "dados do pedido não são item");
  igual(itensDoTexto("OBS: 6 GRAMPOS INTERMEDIARIOS").map((i) => i.quantidade), [6], "rótulo antes dos dois-pontos");
  igual(itensDoTexto(null).length, 0, "sem observação, sem itens");

  // ---------------------------------------------------------------- juntar
  const juntas = kit ? juntarItensDaNota(kit.itens, kit.observacao) : [];
  igual(juntas.length, 7, "o kit e os seis componentes aparecem na conferência");
  igual(juntas[0]?.entra, false, "o item único da nota (o kit) começa fora: é o resumo");
  confere(Boolean(juntas[0]?.motivo?.includes("Resumo do kit")), "e diz por quê");
  confere(juntas.slice(1).every((l) => l.entra && l.origem === "observacao"), "os componentes da observação entram");

  const normal = lista ? juntarItensDaNota(lista.itens, lista.observacao) : [];
  igual(normal.map((l) => [l.origem, l.entra]), [["lista", true], ["lista", true]], "nota normal: a lista entra inteira");

  const comAdProd = juntarItensDaNota(
    [{ codigo: null, descricao: "KIT SOLAR 3KWP", quantidade: 1, unidade: "un", valorUnitario: null, informacaoAdicional: "06 MODULOS 550W; 01 MICROINVERSOR 2KW" }],
    null,
  );
  igual(comAdProd.map((l) => [l.descricao, l.entra]), [
    ["KIT SOLAR 3KWP", false],
    ["MODULOS 550W", true],
    ["MICROINVERSOR 2KW", true],
  ], "itens escritos embaixo do item (infAdProd) também contam");

  const lista2 = juntarItensDaNota(
    [
      { codigo: "A", descricao: "MODULO JA SOLAR 550W", quantidade: 10, unidade: "un", valorUnitario: 600, informacaoAdicional: null },
      { codigo: "B", descricao: "INVERSOR GROWATT MIN 5000TL-X", quantidade: 1, unidade: "un", valorUnitario: 4000, informacaoAdicional: null },
    ],
    "10 MODULO JA SOLAR 550W; 1 INVERSOR GROWATT MIN 5000TL-X",
  );
  igual(lista2.map((l) => l.entra), [true, true, false, false], "observação que repete a lista começa fora");

  const pedido = marcarRepetidos([
    ...juntas,
    { descricao: "MODULO FOTOVOLTAICO JA SOLAR 550W", quantidade: 10, unidade: "un", codigo: null, valorUnitario: null, origem: "pedido", entra: true, motivo: null, itemId: null, modeloId: null },
    { descricao: "ESTRUTURA PARA TELHADO", quantidade: 3, unidade: "un", codigo: null, valorUnitario: null, origem: "pedido", entra: true, motivo: null, itemId: null, modeloId: null },
  ]);
  igual(pedido.slice(-2).map((l) => l.entra), [false, true], "pedido: o que já está na nota começa fora, o novo entra");

  // ---------------------------------------------------------------- sugestão
  const itens = [
    { id: "i-mod", nome: "Módulo JA Solar 550W", codigo: null, modeloEquipamentoId: "m-ja" },
    { id: "i-cabo", nome: "Cabo solar 6mm preto", codigo: "C6P", modeloEquipamentoId: null },
  ];
  const modelos = [
    { id: "m-ja", fabricante: "JA Solar", modelo: "JAM72S30 550" },
    { id: "m-gw", fabricante: "Growatt", modelo: "MIN 5000TL-X" },
  ];
  igual(sugerirItem({ descricao: "INVERSOR GROWATT MIN 5000TL-X", codigo: null }, itens, modelos), { itemId: null, modeloId: "m-gw" }, "modelo do catálogo pela descrição, item novo");
  igual(sugerirItem({ descricao: "CABO SOLAR 6MM PRETO", codigo: null }, itens, modelos), { itemId: "i-cabo", modeloId: null }, "item pelo nome igual");
  igual(sugerirItem({ descricao: "CABO 6 PRETO", codigo: "C6P" }, itens, modelos), { itemId: "i-cabo", modeloId: null }, "item pelo código do fornecedor");
  igual(sugerirItem({ descricao: "MODULO JAM72S30-550/MR", codigo: null }, itens, modelos), { itemId: "i-mod", modeloId: "m-ja" }, "item pelo modelo do catálogo");
  igual(sugerirItem({ descricao: "PARAFUSO", codigo: null }, itens, modelos), { itemId: null, modeloId: null }, "na dúvida, nada");
  const comCores = [
    ...itens,
    { id: "i-verm", nome: "Cabo solar 6mm vermelho", codigo: null, modeloEquipamentoId: null },
    { id: "i-mc4", nome: "Conector MC4 (par)", codigo: null, modeloEquipamentoId: null },
  ];
  igual(sugerirItem({ descricao: "MODULOS FOTOVOLTAICOS JA SOLAR 550W", codigo: null }, comCores, []).itemId, "i-mod", "descrição com outras palavras acha o mesmo módulo");
  igual(sugerirItem({ descricao: "MODULO JA SOLAR 585W", codigo: null }, comCores, []).itemId, null, "potência diferente não é o mesmo módulo");
  igual(sugerirItem({ descricao: "CABO SOLAR 6MM AZUL", codigo: null }, comCores, []).itemId, null, "cabo de outra cor não cai no preto nem no vermelho");
  igual(sugerirItem({ descricao: "CONECTOR MC4", codigo: null }, comCores, []).itemId, "i-mc4", "“CONECTOR MC4” acha “Conector MC4 (par)”");

  // ---------------------------------------------------------------- baixa
  const m = (o: Record<string, number>) => new Map(Object.entries(o));
  igual(diferencaDaBaixa(m({ a: 10, b: 2 }), m({})), [
    { itemId: "a", quantidade: -10, motivo: "os" },
    { itemId: "b", quantidade: -2, motivo: "os" },
  ], "material registrado: sai do estoque");
  igual(diferencaDaBaixa(m({ a: 10 }), m({ a: 10 })), [], "rodar de novo não lança nada");
  igual(diferencaDaBaixa(m({ a: 8 }), m({ a: 10 })), [{ itemId: "a", quantidade: 2, motivo: "estorno" }], "corrigiu para menos: estorna a diferença");
  igual(diferencaDaBaixa(m({ a: 12.5 }), m({ a: 10 })), [{ itemId: "a", quantidade: -2.5, motivo: "os" }], "corrigiu para mais: sai a diferença");
  igual(diferencaDaBaixa(m({}), m({ a: 10, b: 2 })), [
    { itemId: "a", quantidade: 10, motivo: "estorno" },
    { itemId: "b", quantidade: 2, motivo: "estorno" },
  ], "OS cancelada: tudo volta");
  igual(diferencaDaBaixa(m({ a: 0.1 + 0.2 }), m({ a: 0.3 })), [], "sem lançamento por arredondamento");

  igual(saldoDe([{ quantidade: "10" }, { quantidade: -3 }, { quantidade: "-2.5" }]), 4.5, "saldo é a soma do livro");
  igual(situacaoDoSaldo(-1, null), "negativo", "saldo negativo é marcado");
  igual(situacaoDoSaldo(0, 5), "zerado", "zerado");
  igual(situacaoDoSaldo(3, 5), "baixo", "abaixo do mínimo");
  igual(situacaoDoSaldo(5, 5), "ok", "no mínimo está ok");
  igual(situacaoDoSaldo(3, null), "ok", "sem mínimo, sem aviso");

  // ---------------------------------------------------------------- código de barras (rodada 3)
  igual(eanValido("7891234567895"), "7891234567895", "EAN-13 com dígito certo vale");
  igual(eanValido("789 1234 56789-5"), "7891234567895", "EAN com espaço e traço vira só números");
  igual(eanValido("7891234567890"), null, "dígito verificador errado não vale");
  igual(eanValido("SEM GTIN"), null, "SEM GTIN não é código");
  igual(eanValido("12345"), null, "código curto não é EAN");
  const comEan = lerXmlDaNota(XML_KIT.replace("<cProd>KIT-55</cProd>", "<cProd>KIT-55</cProd><cEAN>SEM GTIN</cEAN><cEANTrib>7891234567895</cEANTrib>"));
  igual(comEan?.itens[0]?.ean, "7891234567895", "EAN da nota vem do cEANTrib quando o cEAN é SEM GTIN");
  const prateleira = [
    { id: "a", nome: "Conector MC4 (par)", codigo: "MC4", ean: "7891234567895" },
    { id: "b", nome: "Fita isolante", codigo: null, ean: null },
  ];
  igual(itemPeloCodigo("7891234567895", prateleira)?.id, "a", "o leitor acha o item pelo EAN");
  igual(itemPeloCodigo("mc4", prateleira)?.id, "a", "ou pelo código do fornecedor");
  igual(itemPeloCodigo("0000000000000", prateleira), null, "código que ninguém tem: nada");
  igual(sugerirItem({ descricao: "QUALQUER COISA", codigo: null, ean: "7891234567895" }, [{ ...prateleira[0], modeloEquipamentoId: null }], []).itemId, "a", "a nota acha o item pelo EAN antes do nome");

  // ---------------------------------------------------------------- números que viajam como texto
  igual(numeroBr(numeroEmTexto(3.875)), 3.875, "cabo a R$ 3,875 o metro não vira R$ 3.875,00 na ida e volta");
  igual([numeroEmTexto(1234.5), numeroEmTexto(40), numeroEmTexto(null)], ["1234,5", "40", ""], "número em texto usa vírgula e não tem milhar");
  igual([numeroBr("1.234"), numeroBr("12.500"), numeroBr("0.500"), numeroBr("1.234,5")], [1234, 12500, 0.5, 1234.5], "ponto de milhar, menos quando começa por zero");
  igual([valorEmReais("R$ 1.234,56"), valorEmReais("12,5"), valorEmReais("0"), valorEmReais("3,875")], [1234.56, 12.5, 0, 3.88], "valor em reais, em centavos");
  igual([valorEmReais("abc"), valorEmReais("-5"), valorEmReais("99999999999")], [null, null, null], "o que não é valor é recusado");

  // ---------------------------------------------------------------- planilha
  const csv = lerCsv("Relatório de estoque;;\nProduto;Qtd;Un;Custo unit.;Cód. barras\n\"Cabo solar 6mm; preto\";120;MT;5,50;7891234567895\nConector MC4;40;PAR;9,9;\nDisjuntor 40A;;UN;30;\nTOTAL;160;;;\n");
  igual(csv[2], ["Cabo solar 6mm; preto", "120", "MT", "5,50", "7891234567895"], "CSV com ponto e vírgula e aspas");
  const planilha = lerPlanilha(csv);
  confere(planilha !== null, "acha a linha de títulos mesmo com um título antes");
  igual(planilha?.colunas, { nome: 0, quantidade: 1, unidade: 2, custo: 3, ean: 4 }, "colunas reconhecidas pelo nome");
  igual(planilha?.linhas.map((l) => [l.descricao, l.quantidade, l.unidade, l.valorUnitario, l.ean]), [
    ["Cabo solar 6mm; preto", 120, "m", 5.5, "7891234567895"],
    ["Conector MC4", 40, "par", 9.9, null],
  ], "linhas da planilha com unidade, custo e EAN; o TOTAL fica de fora");
  igual(planilha?.ignoradas, 1, "linha sem quantidade é contada como ignorada");
  igual(lerPlanilha([["a", "b"], ["1", "2"]]), null, "planilha sem coluna de nome: nada");

  // ---------------------------------------------------------------- várias notas
  const n1 = lerXmlDaNota(XML_LISTA)!;
  const n2 = { ...n1, emitidaEm: "2026-11-01", itens: [{ ...n1.itens[0], quantidade: 50, valorUnitario: 6 }] };
  const varias = juntarVariasNotas([n2, n1]);
  igual(varias.map((l) => [l.descricao, l.quantidade, l.valorUnitario]), [
    ["CABO SOLAR 6MM", 150, 6],
    ["CONECTOR MC4 PAR", 20, 9.9],
  ], "várias notas: o mesmo produto vira uma linha, com o custo da nota mais nova (01/11)");

  // ---------------------------------------------------------------- saída e contagem
  confere(MOTIVOS_SAIDA.venda.exigeCliente && MOTIVOS_SAIDA.obra.exigeCliente && !MOTIVOS_SAIDA.perda.exigeCliente, "venda e obra pedem cliente; perda não");
  confere(ehMotivoSaida("garantia") && !ehMotivoSaida("roubo"), "motivo de saída só da lista");
  igual(ajustesDaContagem(m({ a: 10, b: 3, c: 0 }), m({ a: 10, b: 5.5 })), [
    { itemId: "b", diferenca: -2.5 },
  ], "contagem: só o que difere vira ajuste; contado zero de item sem saldo não lança");
  igual(ajustesDaContagem(m({ c: 4 }), m({ c: -2 })), [{ itemId: "c", diferenca: 6 }], "contagem corrige saldo negativo");

  // ------------------------------------------------------- a contagem que chega tarde
  const as = (hora: string) => new Date(`2026-12-23T${hora}:00-03:00`);
  const contou = as("14:00");
  igual(momentoDaContagem(contou.toISOString(), as("18:00").toISOString(), as("18:00")), contou, "contada às 14h e mandada às 18h: vale a hora em que foi contada");
  igual(
    momentoDaContagem(new Date(contou.getTime() - 86_400_000).toISOString(), new Date(as("18:00").getTime() - 86_400_000).toISOString(), as("18:00")),
    contou,
    "celular com o dia errado: só a diferença vale",
  );
  for (const [c, e] of [[undefined, as("18:00").toISOString()], [contou.toISOString(), undefined], ["ontem", "hoje"], [as("19:00").toISOString(), as("18:00").toISOString()], ["2020-01-01T00:00:00Z", as("18:00").toISOString()], [1, 2]]) {
    igual(momentoDaContagem(c, e, as("18:00")), as("18:00"), `hora que não serve (${String(c)}, ${String(e)}): vale a da chegada`);
  }

  const mov = (itemId: string, quantidade: number, hora: string, resto: Partial<MovimentoRecente> = {}): MovimentoRecente => ({
    itemId, quantidade, criadoEm: as(hora), acerto: false, osId: null, osIniciadaEm: null, ...resto,
  });
  const naOs = (inicio: string, osId = "os1") => ({ osId, osIniciadaEm: as(inicio) });
  const momentos = new Map([["cabo", contou], ["mod", contou], ["mc4", contou], ["dps", contou]]);
  const { mexeu, recontados } = mexeuDepoisDeContar(momentos, [
    mov("cabo", 100, "16:00"),
    mov("cabo", 30, "13:00"),
    mov("cabo", -20, "17:00", naOs("15:00")),
    mov("mod", -8, "17:00", naOs("08:00")),
    mov("mc4", -6, "15:00", naOs("08:00")),
    mov("mc4", 10, "17:00", naOs("08:00")),
    mov("dps", 4, "15:00", { acerto: true }),
    mov("outro", 9, "17:00"),
  ]);
  igual(mexeu.get("cabo"), 80, "conta a nota das 16h e a OS que começou depois da contagem; o de antes, não");
  confere(!mexeu.has("mod"), "a OS que já estava em campo tinha levado o material antes de contar");
  igual(mexeu.get("mc4"), 4, "o que essa OS devolveu depois volta para a prateleira");
  igual([...recontados], ["dps"], "alguém contou depois: vale o número mais novo");
  confere(!mexeu.has("outro"), "item que não foi contado não entra");
  igual(ajustesDaContagem(m({ cabo: 50 }), m({ cabo: 126 }), mexeu), [{ itemId: "cabo", diferenca: 4 }], "50 contados + 80 que mexeram depois, contra 126 no saldo");
  igual(ajustesDaContagem(m({ mod: 92 }), m({ mod: 92 }), mexeu), [], "8 módulos que saíram com a equipe não descontam duas vezes");

  // ------------------------------------------------------- lista de materiais numa frase
  const mat = (quantidade: number, unidade: string, nome: string) => ({ quantidade, unidade, nome });
  igual(materiaisEmTexto([mat(2, "un", "Microinversor")]), "2 un de Microinversor", "um material");
  igual(materiaisEmTexto([mat(2, "un", "Microinversor"), mat(8.5, "m", "Cabo"), mat(1, "un", "DPS")]), "2 un de Microinversor, 8,5 m de Cabo e 1 un de DPS", "três");
  igual(materiaisEmTexto([mat(2, "un", "A"), mat(3, "un", "B"), mat(1, "un", "C"), mat(1, "un", "D")], 2), "2 un de A, 3 un de B e mais 2", "passando do que cabe");

  // ---------------------------------------------------------------- previsto do kit
  const doEstoque = [
    { id: "i-inv", nome: "Inversor Growatt MIN 5000TL-X", codigo: null, modeloEquipamentoId: "m-inv" },
    { id: "i-mod", nome: "Módulo JA Solar 550W", codigo: null, modeloEquipamentoId: null },
    { id: "i-mc4", nome: "Conector MC4 (par)", codigo: null, modeloEquipamentoId: null },
  ];
  igual(
    previstoDoKit(
      {
        inversor: { id: "m-inv", fabricante: "Growatt", modelo: "MIN 5000TL-X" },
        inversorQtd: 1,
        modulo: { id: "m-mod", fabricante: "JA Solar", modelo: "JAM72S30 550" },
        moduloQtd: 10,
        equipamentos: "1 inversor Growatt MIN 5000TL-X, 10 módulos JA Solar 550W, 4 conector MC4 / estrutura fibrocimento",
      },
      doEstoque,
    ),
    [
      { descricao: "Inversor Growatt MIN 5000TL-X", quantidade: 1, unidade: "un", itemId: "i-inv" },
      { descricao: "JA Solar JAM72S30 550", quantidade: 10, unidade: "un", itemId: null },
      { descricao: "Conector MC4 (par)", quantidade: 4, unidade: "un", itemId: "i-mc4" },
    ],
    "previsto da instalação: inversor pelo catálogo, módulos, e o que mais o kit escreve com quantidade",
  );
  igual(previstoDoKit({ inversor: null, inversorQtd: null, modulo: null, moduloQtd: null, equipamentos: null }, doEstoque), [], "projeto sem kit: nada previsto");
}
