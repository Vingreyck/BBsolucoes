import "dotenv/config";

import { and, eq, inArray } from "drizzle-orm";

import { db, schema } from "@/db";
import type { Ator } from "@/os/acesso";
import { criarOs } from "@/os/fluxo";
import { garantirModelos } from "@/os/modelos";

import { diaDe, foraDoPadrao, inicioDoDia, perdasPorMaterial, preverFalta, somarDias } from "./analise";
import { registrarMaterial } from "./baixa";
import { desfazerEntrada, itensComSaldo, lancarAMao, lancarContagem, lancarSaida } from "./estoque";
import { consumoDasOs, demandaDasOsAbertas, materialComEquipes, osSemMaterial, perdasNoPeriodo, relatorioDeSaldo } from "./relatorios";

/**
 * Os relatórios do estoque contra o banco de verdade:
 *
 *   npm run testar:relatorios
 *
 * Cria duas empresas só dele, lança entradas, OS, perda e contagem em dias
 * diferentes e confere o saldo retroativo, o consumo, a previsão e as perdas.
 * Apaga tudo no fim.
 */

let falhas = 0;
let total = 0;
function igual(obtido: unknown, esperado: unknown, descricao: string) {
  total++;
  const ok = JSON.stringify(obtido) === JSON.stringify(esperado);
  if (!ok) falhas++;
  console.log(ok ? `  ok  ${descricao}` : `  FALHOU  ${descricao}: esperava ${JSON.stringify(esperado)}, veio ${JSON.stringify(obtido)}`);
}

async function main() {
  const marca = `teste-relatorio-${Date.now()}`;
  const empresas = await db
    .insert(schema.empresa)
    .values([{ nome: `Empresa ${marca} (pode apagar)` }, { nome: `Outra ${marca} (pode apagar)` }])
    .returning({ id: schema.empresa.id });
  const [empresa, outra] = empresas;
  const hoje = diaDe(new Date());
  const meioDia = (dia: string) => new Date(inicioDoDia(dia).getTime() + 12 * 3_600_000);

  try {
    const pessoa = (empresaId: string, i: number, papel: "adm" | "tecnico") => ({
      empresaId, papel, nome: `Teste ${papel} ${i}`, email: `${marca}-${i}@teste.invalid`, cpf: String(91000000000 + i), senhaHash: "x", ativo: true, aprovadoEm: new Date(),
    });
    const [adm, tecnico, admOutra] = await db
      .insert(schema.usuario)
      .values([pessoa(empresa.id, 0, "adm"), pessoa(empresa.id, 1, "tecnico"), pessoa(outra.id, 2, "adm")])
      .returning({ id: schema.usuario.id, nome: schema.usuario.nome });
    const gestao: Ator = { id: adm.id, nome: adm.nome, empresaId: empresa.id, papel: "adm", origem: "web", gestao: true };
    const quem = { id: adm.id, empresaId: empresa.id };
    const [cliente] = await db
      .insert(schema.cliente)
      .values({ empresaId: empresa.id, tipo: "pf", nome: "Cliente teste", cidade: "Aracaju", uf: "SE" })
      .returning({ id: schema.cliente.id });
    await garantirModelos(empresa.id);
    const semCabecalho = { numero: null, fornecedor: null, emitidaEm: null };

    // Há 10 dias: entram 20 módulos e 100 m de cabo.
    await lancarAMao(quem, semCabecalho, [
      { nome: "Módulo 550W", quantidade: 20, unidade: "un" },
      { nome: "Cabo solar", quantidade: 100, unidade: "m" },
    ]);
    const dia10 = somarDias(hoje, -10);
    await db.update(schema.movimentoEstoque).set({ criadoEm: meioDia(dia10) }).where(eq(schema.movimentoEstoque.empresaId, empresa.id));
    await db.update(schema.itemEstoque).set({ criadoEm: meioDia(dia10), custo: "600" }).where(eq(schema.itemEstoque.empresaId, empresa.id));
    const itens = await db.query.itemEstoque.findMany({ where: eq(schema.itemEstoque.empresaId, empresa.id) });
    const modulo = itens.find((i) => i.nome.includes("550W"))!;
    const cabo = itens.find((i) => i.nome.includes("Cabo"))!;

    // Há 5 dias, perto da meia-noite: a OS concluída levou 10 módulos; o kit previa 8.
    const dia5 = somarDias(hoje, -5);
    const os = await criarOs(gestao, { clienteId: cliente.id, tipo: "instalacao", prioridade: "normal", descricao: "Instalação teste", responsavelId: tecnico.id });
    await db.insert(schema.osMaterialPrevisto).values({ empresaId: empresa.id, ordemServicoId: os.id, itemId: modulo.id, descricao: "Módulo", quantidade: "8" });
    await registrarMaterial(gestao, os.id, { itemId: modulo.id, quantidade: 10 });
    await db.update(schema.movimentoEstoque).set({ criadoEm: new Date(inicioDoDia(somarDias(dia5, 1)).getTime() - 60_000) }).where(eq(schema.movimentoEstoque.ordemServicoId, os.id));
    await db.update(schema.ordemServico).set({ status: "concluida" }).where(eq(schema.ordemServico.id, os.id));

    // Hoje: perda, contagem e uma entrada lançada por engano e desfeita.
    await lancarSaida(quem, { motivo: "perda", clienteId: null, projetoId: null, observacao: null, linhas: [{ itemId: cabo.id, quantidade: 5 }] });
    await lancarContagem(quem, { origem: "web", linhas: [{ itemId: cabo.id, contado: 92 }] });
    const engano = await lancarAMao(quem, semCabecalho, [{ nome: "Módulo 550W", quantidade: 3, unidade: "un" }]);
    await desfazerEntrada(quem, engano.entradaId);
    await lancarAMao({ id: admOutra.id, empresaId: outra.id }, semCabecalho, [{ nome: "Módulo 550W", quantidade: 999, unidade: "un" }]);

    console.log("\nSaldo por data");
    const saldoEm = async (de: string, ate: string) => {
      const { linhas } = await relatorioDeSaldo(empresa.id, de, ate);
      return Object.fromEntries(linhas.map((l) => [l.item.id === modulo.id ? "modulo" : "cabo", [l.anterior, l.entrou, l.saiu, l.ajuste, l.final]]));
    };
    igual(await saldoEm(somarDias(hoje, -11), somarDias(hoje, -11)), {}, "antes do primeiro lançamento não há itens");
    igual(await saldoEm(dia10, dia10), { cabo: [0, 100, 0, 0, 100], modulo: [0, 20, 0, 0, 20] }, "no dia da entrada");
    igual((await saldoEm(somarDias(dia5, -1), somarDias(dia5, -1))).modulo, [20, 0, 0, 0, 20], "na véspera da OS ainda tinha 20 módulos");
    igual((await saldoEm(dia5, dia5)).modulo, [20, 0, 10, 0, 10], "saída às 23h59 conta no próprio dia");
    igual(await saldoEm(hoje, hoje), { cabo: [100, 0, 5, -3, 92], modulo: [10, 0, 0, 0, 10] }, "hoje: perda, contagem e a entrada desfeita zerada");
    igual((await saldoEm(dia10, hoje)).cabo, [0, 100, 5, -3, 92], "o período inteiro soma o mesmo");
    const tela = new Map((await itensComSaldo(empresa.id)).map((i) => [i.id, i.saldo]));
    const { linhas, movimentos, porDia } = await relatorioDeSaldo(empresa.id, dia10, hoje);
    igual(linhas.map((l) => l.final), linhas.map((l) => tela.get(l.item.id)), "o relatório de hoje bate com a tela de Saldo");
    igual(porDia(modulo.id).map((d) => d.saldo), [20, 20, 20, 20, 20, 10, 10, 10, 10, 10, 10], "o módulo dia a dia");
    igual(movimentos.some((m) => m.quantidade === 999), false, "não mistura com outra empresa");
    igual(movimentos.find((m) => m.classe === "saida")?.para, "Cliente teste", "o movimento da OS diz para quem foi");

    console.log("\nConsumo, previsão e perdas");
    const { consumos, itens: doConsumo } = await consumoDasOs(empresa.id);
    igual(consumos.map((c) => [c.custoUsado, c.diferenca, c.os.tecnico]), [[6000, 1200, tecnico.nome]], "a OS custou 10 módulos, 2 a mais que o kit");
    igual(foraDoPadrao(consumos, dia10, hoje).ordens.map((o) => [o.usado, o.esperado, o.razao]), [[10, 8, "acima_do_kit"]], "passou do kit: aparece fora do padrão");

    const proxima = await criarOs(gestao, { clienteId: cliente.id, tipo: "instalacao", prioridade: "normal", descricao: "Próxima", responsavelId: tecnico.id });
    const dia3 = somarDias(hoje, 3);
    await db.update(schema.ordemServico).set({ status: "agendada", agendadaPara: new Date(`${dia3}T09:00:00Z`) }).where(eq(schema.ordemServico.id, proxima.id));
    await db.insert(schema.osMaterialPrevisto).values([
      { empresaId: empresa.id, ordemServicoId: proxima.id, itemId: modulo.id, descricao: "Módulo", quantidade: "15" },
      { empresaId: empresa.id, ordemServicoId: proxima.id, itemId: null, descricao: "Inversor X", quantidade: "1" },
    ]);
    await registrarMaterial(gestao, proxima.id, { itemId: modulo.id, quantidade: 2 });
    await criarOs(gestao, { clienteId: cliente.id, tipo: "corretiva", prioridade: "normal", descricao: "Sem histórico", responsavelId: tecnico.id });
    const d = await demandaDasOsAbertas(empresa.id);
    const [falta] = preverFalta(d.itens, d.saldos, d.demandas, hoje, 7);
    igual([falta.item.id === modulo.id, falta.saldo, falta.demanda, falta.comprar, falta.faltaEm, falta.pedirAte], [true, 8, 13, 5, dia3, hoje], "faltam 5 módulos (os 2 já levados não contam de novo)");
    igual(d.foraDoEstoque.map((f) => f.descricao), ["Inversor X"], "o inversor do kit sem item no estoque é avisado");
    igual(d.semPrevisao.length, 1, "corretiva sem histórico fica fora da conta, avisada");

    // A mesma falta, vista pela OS.
    const [sem, ...resto] = await osSemMaterial(empresa.id, hoje);
    igual([sem?.id === proxima.id, sem?.cliente, sem?.dia, sem?.falta.map((f) => [f.itemId === modulo.id, f.precisa, f.quantidade]), resto.length], [true, "Cliente teste", dia3, [[true, 13, 5]], 0], "a OS sem material no estoque, e o que falta para ela");
    igual((await materialComEquipes(empresa.id)).ordens, [], "ninguém em campo: nada na rua");
    await db.update(schema.ordemServico).set({ status: "em_andamento" }).where(eq(schema.ordemServico.id, proxima.id));
    igual((await osSemMaterial(empresa.id, hoje)).length, 0, "a que já está em campo não aparece como sem material");
    const naRua = await materialComEquipes(empresa.id);
    igual([naRua.ordens.length, naRua.porItem.get(modulo.id)], [1, 13], "e o que ela levou e não registrou aparece como em campo");
    await db.update(schema.ordemServico).set({ status: "agendada" }).where(eq(schema.ordemServico.id, proxima.id));

    const perdas = perdasPorMaterial(await perdasNoPeriodo(empresa.id, dia10, hoje), doConsumo);
    igual(perdas.map((p) => [p.item.id === cabo.id, p.vezes, p.quantidade, p.lancadas, p.contagens]), [[true, 2, 8, 1, 1]], "perda lançada e falta na contagem somam no cabo");
  } finally {
    const ids = empresas.map((e) => e.id);
    await db.delete(schema.movimentoEstoque).where(inArray(schema.movimentoEstoque.empresaId, ids));
    await db.delete(schema.osMaterial).where(inArray(schema.osMaterial.empresaId, ids));
    await db.delete(schema.osMaterialPrevisto).where(inArray(schema.osMaterialPrevisto.empresaId, ids));
    await db.delete(schema.entradaEstoque).where(inArray(schema.entradaEstoque.empresaId, ids));
    await db.delete(schema.saidaEstoque).where(inArray(schema.saidaEstoque.empresaId, ids));
    await db.delete(schema.contagemEstoque).where(inArray(schema.contagemEstoque.empresaId, ids));
    await db.delete(schema.itemEstoque).where(inArray(schema.itemEstoque.empresaId, ids));
    await db.delete(schema.ordemServico).where(and(inArray(schema.ordemServico.empresaId, ids)));
    await db.delete(schema.empresa).where(inArray(schema.empresa.id, ids));
    console.log("\nDados de teste apagados.");
  }
  console.log(falhas === 0 ? `\n✓ ${total} conferências, nenhuma falha.` : `\n✗ ${falhas} de ${total} falharam.`);
  process.exit(falhas === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
