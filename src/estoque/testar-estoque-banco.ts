import "dotenv/config";

import { mock } from "node:test";

import { and, eq, inArray, sql } from "drizzle-orm";

import { ordemDoUsuario } from "@/app-movel/ordens";
import type { UsuarioApp } from "@/auth/sessao-app";
import { db, schema } from "@/db";
import { ErroOs, type Ator } from "@/os/acesso";
import { criarOs, executarAcao } from "@/os/fluxo";
import { garantirModelos } from "@/os/modelos";

import { corrigirMaterial, registrarMaterial, removerMaterial, usarPrevisto } from "./baixa";
import {
  ajustarSaldo,
  contagensFechadas,
  desfazerEntrada,
  desfazerSaida,
  ErroEstoque,
  gravarEan,
  lancarAMao,
  lancarContagem,
  lancarEntrada,
  lancarSaida,
  movimentos,
  salvarItem,
  salvarValores,
} from "./estoque";
import { lerDocumentoDeEntrada } from "./ler-documento";
import { chaveDoNome } from "./regras";
import { CHAVE, XML_KIT } from "./testar-estoque";

/**
 * O estoque contra o banco de verdade, sem site nem app:
 *
 *   npm run testar:estoque
 *
 * Cria uma empresa de teste só dela (com técnico, cliente e OS), lança uma
 * entrada à mão e a nota do kit em XML, registra material na OS pelo "app",
 * corrige, tira, cancela, reabre, desfaz a entrada e ajusta a contagem —
 * conferindo o saldo a cada passo. Apaga tudo no fim, dê certo ou errado. Não
 * toca o Drive nem a IA (o XML é lido sem ela).
 */

let falhas = 0;
let total = 0;
function confere(condicao: unknown, descricao: string, detalhe?: unknown) {
  total++;
  if (condicao) console.log(`  ok  ${descricao}`);
  else {
    falhas++;
    console.log(`  FALHOU  ${descricao}`, detalhe ?? "");
  }
}

async function recusa(promessa: Promise<unknown>, descricao: string, codigo?: string) {
  try {
    await promessa;
    confere(false, descricao, "(passou, devia ter recusado)");
  } catch (e) {
    const ok = codigo ? e instanceof ErroOs && e.codigo === codigo : e instanceof ErroEstoque;
    confere(ok, descricao, e instanceof Error ? e.message : e);
  }
}

async function saldo(itemId: string): Promise<number> {
  const [l] = await db
    .select({ s: sql<string>`coalesce(sum(${schema.movimentoEstoque.quantidade}), 0)` })
    .from(schema.movimentoEstoque)
    .where(eq(schema.movimentoEstoque.itemId, itemId));
  return Number(l.s);
}

async function itemPeloNome(empresaId: string, trecho: string) {
  const itens = await db.query.itemEstoque.findMany({ where: eq(schema.itemEstoque.empresaId, empresaId) });
  return itens.find((i) => i.nome.toUpperCase().includes(trecho.toUpperCase()));
}

async function main() {
  const marca = `teste-estoque-${Date.now()}`;
  const [empresa] = await db
    .insert(schema.empresa)
    .values({ nome: `Empresa teste do estoque (pode apagar) ${marca}` })
    .returning({ id: schema.empresa.id });

  try {
    const [adm, tecnico, outro] = await db
      .insert(schema.usuario)
      .values(
        ["adm", "tecnico", "tecnico"].map((papel, i) => ({
          empresaId: empresa.id,
          nome: `Teste estoque ${papel} ${i}`,
          email: `${marca}-${i}@teste.invalid`,
          cpf: String(90000000000 + i),
          senhaHash: "x",
          papel: papel as "adm" | "tecnico",
          ativo: true,
          aprovadoEm: new Date(),
        })),
      )
      .returning({ id: schema.usuario.id, nome: schema.usuario.nome });
    const gestao: Ator = { id: adm.id, nome: adm.nome, empresaId: empresa.id, papel: "adm", origem: "web", gestao: true };
    const tec: Ator = { id: tecnico.id, nome: tecnico.nome, empresaId: empresa.id, papel: "tecnico", origem: "app", gestao: false };
    const intruso: Ator = { ...tec, id: outro.id, nome: outro.nome };
    const quem = { id: adm.id, empresaId: empresa.id };

    const [cliente] = await db
      .insert(schema.cliente)
      .values({ empresaId: empresa.id, tipo: "pf", nome: "Cliente teste do estoque", cidade: "Aracaju", uf: "SE" })
      .returning({ id: schema.cliente.id });
    await garantirModelos(empresa.id);

    // ------------------------------------------------------------ entrada à mão
    console.log("\nEntrada à mão");
    const mao = await lancarAMao(quem, { numero: null, fornecedor: "Balcão", emitidaEm: null }, [
      { nome: "Módulo JA Solar 550W", quantidade: "20", unidade: "un" },
      { nome: "Cabo solar 6mm preto", quantidade: "100,5", unidade: "m" },
      { nome: "  ", quantidade: "3", unidade: "un" },
    ]);
    confere(mao.itens === 2, "duas linhas com nome entram (a vazia é ignorada)", mao);
    const modulo = await itemPeloNome(empresa.id, "550W");
    const cabo = await itemPeloNome(empresa.id, "CABO SOLAR 6MM PRETO");
    confere(modulo && (await saldo(modulo.id)) === 20, "módulo com saldo 20");
    confere(cabo && (await saldo(cabo.id)) === 100.5 && cabo.unidade === "m", "cabo com 100,5 m");
    await recusa(lancarAMao(quem, { numero: null, fornecedor: null, emitidaEm: null }, [{ nome: "Parafuso", quantidade: "0", unidade: "un" }]), "quantidade zero é recusada");
    const sobras = await db.query.entradaEstoque.findMany({ where: eq(schema.entradaEstoque.empresaId, empresa.id) });
    confere(sobras.length === 1, "a entrada recusada não deixa ficha vazia para trás", sobras.length);

    await lancarAMao(quem, { numero: null, fornecedor: null, emitidaEm: null }, [{ nome: "MODULO JA SOLAR 550 W", quantidade: 1, unidade: "un" }]);
    const mesmo = await db.query.itemEstoque.findMany({ where: eq(schema.itemEstoque.empresaId, empresa.id) });
    confere(mesmo.length === 2 && modulo && (await saldo(modulo.id)) === 21, "“550 W” e “550W” são o mesmo item: soma, não duplica", mesmo.map((i) => i.nome));
    await lancarAMao(quem, { numero: null, fornecedor: null, emitidaEm: null }, [{ nome: "módulo ja solar 550w", quantidade: 1, unidade: "un" }]);
    confere(modulo && (await saldo(modulo.id)) === 22, "mesmo nome em outra caixa soma no mesmo item");

    // ------------------------------------------------------------ nota do kit (XML)
    console.log("\nNota do kit em XML");
    const lida = await lerDocumentoDeEntrada(new TextEncoder().encode(XML_KIT), "application/xml", "nota");
    confere("lido" in lida, "o XML é lido sem a IA");
    if (!("lido" in lida)) throw new Error("XML não leu");
    const [rascunho] = await db
      .insert(schema.entradaEstoque)
      .values({ empresaId: empresa.id, leitura: "xml", chaveAcesso: lida.lido.chaveAcesso, numero: lida.lido.numero, itensLidos: lida.lido.linhas, criadoPor: adm.id })
      .returning({ id: schema.entradaEstoque.id });
    const conferidas = lida.lido.linhas.map((l) => ({ ...l, itemId: l.descricao.includes("JA SOLAR") ? modulo!.id : null }));
    const r = await lancarEntrada(quem, rascunho.id, { numero: lida.lido.numero, fornecedor: lida.lido.fornecedor, emitidaEm: lida.lido.emitidaEm }, conferidas);
    confere(r.itens === 6, "seis componentes entram; o kit fica fora", r.itens);
    confere(modulo && (await saldo(modulo.id)) === 32, "os 10 módulos da observação somam no item que já existia (22 + 10)");
    confere(!(await itemPeloNome(empresa.id, "KIT GERADOR")), "o kit não virou item do estoque");
    const inversor = await itemPeloNome(empresa.id, "MIN 5000TL-X");
    confere(inversor && (await saldo(inversor.id)) === 1, "inversor novo com saldo 1");
    await recusa(lancarEntrada(quem, rascunho.id, { numero: null, fornecedor: null, emitidaEm: null }, conferidas), "a mesma entrada não lança duas vezes");

    const [outraVez] = await db
      .insert(schema.entradaEstoque)
      .values({ empresaId: empresa.id, leitura: "xml", chaveAcesso: CHAVE, itensLidos: [], criadoPor: adm.id })
      .returning({ id: schema.entradaEstoque.id });
    await recusa(lancarEntrada(quem, outraVez.id, { numero: null, fornecedor: null, emitidaEm: null }, conferidas), "a mesma NF-e (mesma chave) não entra duas vezes");
    await db.delete(schema.entradaEstoque).where(eq(schema.entradaEstoque.id, outraVez.id));

    // ------------------------------------------------------------ baixa pela OS
    console.log("\nBaixa pela OS");
    const os = await criarOs(gestao, { clienteId: cliente.id, tipo: "instalacao", prioridade: "normal", descricao: "Instalação teste do estoque", responsavelId: tecnico.id });
    const idCliente = crypto.randomUUID();
    const m1 = await registrarMaterial(tec, os.id, { itemId: modulo!.id, quantidade: 8, idCliente });
    confere(!m1.repetida && (await saldo(modulo!.id)) === 24, "técnico registra 8 módulos pelo app: saldo 32 → 24");
    const m1b = await registrarMaterial(tec, os.id, { itemId: modulo!.id, quantidade: 8, idCliente });
    confere(m1b.repetida && m1b.id === m1.id && (await saldo(modulo!.id)) === 24, "reenvio com o mesmo idCliente não desconta de novo");
    await recusa(registrarMaterial(intruso, os.id, { itemId: modulo!.id, quantidade: 1 }), "técnico de fora não mexe na OS dos outros", "nao_encontrada");
    await recusa(registrarMaterial(tec, os.id, { itemId: modulo!.id, quantidade: "abc" }), "quantidade inválida é recusada", "validacao");

    await corrigirMaterial(tec, os.id, m1.id, { quantidade: "5" });
    confere((await saldo(modulo!.id)) === 27, "corrigiu 8 → 5: volta 3 (saldo 27)");
    await corrigirMaterial(tec, os.id, m1.id, { quantidade: 10 });
    confere((await saldo(modulo!.id)) === 22, "corrigiu 5 → 10: saem mais 5 (saldo 22)");
    confere((await saldo(cabo!.id)) === 140.5, "o cabo preto da nota (40 m) somou no item que já existia (100,5 + 40)");
    const m2 = await registrarMaterial(tec, os.id, { itemId: cabo!.id, quantidade: "12,5" });
    confere((await saldo(cabo!.id)) === 128, "12,5 m de cabo saem (140,5 → 128)");
    await removerMaterial(tec, os.id, m2.id);
    confere((await saldo(cabo!.id)) === 140.5, "tirou o cabo da OS: volta tudo");
    await removerMaterial(tec, os.id, m2.id);
    confere((await saldo(cabo!.id)) === 140.5, "tirar de novo (reenvio do celular) não dá erro nem devolve em dobro");

    // A resposta do registro se perdeu no caminho: o celular só conhece o id que ele mesmo gerou.
    const doCelular = crypto.randomUUID();
    await registrarMaterial(tec, os.id, { itemId: cabo!.id, quantidade: 20, idCliente: doCelular });
    await corrigirMaterial(tec, os.id, doCelular, { quantidade: 15 });
    confere((await saldo(cabo!.id)) === 125.5, "corrige pelo id do celular (20 → 15)");
    await removerMaterial(tec, os.id, doCelular);
    await removerMaterial(tec, os.id, doCelular);
    confere((await saldo(cabo!.id)) === 140.5, "tira pelo id do celular, e repetir não muda nada");
    await registrarMaterial(tec, os.id, { itemId: cabo!.id, quantidade: 30 });

    const usuarioApp: UsuarioApp = { id: tecnico.id, nome: tecnico.nome, cpf: "90000000001", email: null, papel: "tecnico", empresaId: empresa.id, empresaNome: "teste", deveTrocarSenha: false, sessaoId: "x" };
    const ordemApp = await ordemDoUsuario(usuarioApp, os.id);
    confere(ordemApp?.materiais.length === 2 && ordemApp.materiais.some((x) => x.quantidade === 10 && x.nome.includes("550W")), "a OS do app traz os materiais", ordemApp?.materiais);

    console.log("\nCancelar e reabrir");
    const cancelada = await executarAcao(gestao, os.id, { tipo: "cancelar", motivo: "Cliente desistiu" });
    confere((await saldo(modulo!.id)) === 32 && (await saldo(cabo!.id)) === 140.5, "OS cancelada: tudo volta para o estoque");
    confere(cancelada.avisos.some((a) => a.includes("voltou para o estoque")), "e a tela avisa", cancelada.avisos);
    await recusa(registrarMaterial(tec, os.id, { itemId: modulo!.id, quantidade: 1 }), "OS cancelada não aceita material", "transicao_invalida");
    await executarAcao(gestao, os.id, { tipo: "reabrir", motivo: "Cliente voltou" });
    confere((await saldo(modulo!.id)) === 22 && (await saldo(cabo!.id)) === 110.5, "reabriu: o material sai de novo");
    await executarAcao(gestao, os.id, { tipo: "cancelar", motivo: "Duplicada" });
    await executarAcao(gestao, os.id, { tipo: "reabrir", motivo: "Engano" });
    confere((await saldo(modulo!.id)) === 22, "cancelar e reabrir de novo não dobra nada");

    console.log("\nOS concluída");
    await db.update(schema.ordemServico).set({ status: "concluida" }).where(eq(schema.ordemServico.id, os.id));
    await recusa(registrarMaterial(tec, os.id, { itemId: modulo!.id, quantidade: 1 }), "OS concluída: técnico não mexe mais", "transicao_invalida");
    await corrigirMaterial(gestao, os.id, m1.id, { quantidade: 9 });
    confere((await saldo(modulo!.id)) === 23, "a gestão corrige depois de concluída (10 → 9)");

    console.log("\nSaldo negativo, desfazer e ajuste");
    await registrarMaterial(gestao, os.id, { itemId: inversor!.id, quantidade: 3 });
    confere((await saldo(inversor!.id)) === -2, "material além do saldo é aceito e o saldo fica negativo (-2)");
    await desfazerEntrada(quem, rascunho.id);
    confere((await saldo(modulo!.id)) === 13 && (await saldo(inversor!.id)) === -3, "desfazer a nota tira o que ela somou (módulo 23 → 13, inversor -2 → -3)");
    await recusa(desfazerEntrada(quem, rascunho.id), "não desfaz duas vezes");
    const dif = await ajustarSaldo(quem, inversor!.id, 4, "Contagem");
    confere(dif === 7 && (await saldo(inversor!.id)) === 4, "contagem na prateleira: ajusta para 4 (+7)");
    confere((await ajustarSaldo(quem, inversor!.id, 4, "")) === 0, "contar o mesmo de novo não lança nada");

    const livro = await movimentos(empresa.id, { itemId: modulo!.id });
    const motivos = new Set(livro.map((x) => x.motivo));
    confere(["entrada", "os", "estorno"].every((m) => motivos.has(m)), "o histórico guarda entrada, saída e estorno", [...motivos]);
    confere(livro.some((x) => x.ordemServico?.id === os.id && x.origem === "app"), "a saída diz a OS e que veio do app");
    confere(livro.some((x) => x.ordemServico?.id === os.id && x.cliente?.id === cliente.id), "a baixa pela OS guarda o cliente (custo por obra)");

    // ------------------------------------------------------------ rodada 3: carga inicial
    console.log("\nCarga inicial (planilha e notas antigas)");
    const nova = (modo: "define" | "cadastro", linhas: Parameters<typeof lancarEntrada>[3]) =>
      db
        .insert(schema.entradaEstoque)
        .values({ empresaId: empresa.id, leitura: "planilha", modo, itensLidos: [], criadoPor: adm.id })
        .returning({ id: schema.entradaEstoque.id })
        .then(([e]) => lancarEntrada(quem, e.id, { numero: null, fornecedor: null, emitidaEm: null }, linhas).then((r) => ({ ...r, id: e.id })));
    const linha = (descricao: string, quantidade: unknown, extra: Partial<Parameters<typeof lancarEntrada>[3][number]> = {}) => ({
      entra: true, descricao, quantidade, unidade: "un", itemId: null, modeloId: null, codigo: null, valorUnitario: null, origem: "planilha" as const, ...extra,
    });
    const antes = await saldo(modulo!.id);
    const cad = await nova("cadastro", [linha("Disjuntor bipolar 40A", "999", { valorUnitario: 32.5, ean: "7891234567895", codigo: "DJ40" })]);
    const disj = await itemPeloNome(empresa.id, "Disjuntor");
    confere(cad.modo === "cadastro" && disj && (await saldo(disj.id)) === 0, "notas antigas (cadastro): o item nasce sem mexer no saldo");
    confere(disj?.ean === "7891234567895" && Number(disj?.custo) === 32.5 && disj?.codigo === "DJ40", "e com código de barras, custo e código");
    const def = await nova("define", [
      linha("Módulo JA Solar 550W", "40", { itemId: modulo!.id }),
      linha("Disjuntor bipolar 40A", "0", { itemId: disj!.id }),
      linha("Grampo final", "12"),
    ]);
    const grampo = await itemPeloNome(empresa.id, "Grampo final");
    confere(def.modo === "define" && (await saldo(modulo!.id)) === 40 && antes !== 40, `planilha "o que tem hoje": o saldo do módulo vira 40 (era ${antes})`);
    confere(grampo && (await saldo(grampo.id)) === 12, "item novo da planilha nasce com o saldo dela");
    confere((await saldo(disj!.id)) === 0, "quantidade zero na planilha é aceita (não tem na loja)");
    await desfazerEntrada(quem, def.id);
    confere((await saldo(modulo!.id)) === antes, "desfazer a carga volta o saldo de antes");

    // ------------------------------------------------------------ valor unitário e código de barras
    console.log("\nValor unitário");
    const custoDe = async (id: string) => {
      const i = await db.query.itemEstoque.findFirst({ where: eq(schema.itemEstoque.id, id) });
      return i?.custo === null || i?.custo === undefined ? null : Number(i.custo);
    };
    const eanDe = async (id: string) => (await db.query.itemEstoque.findFirst({ where: eq(schema.itemEstoque.id, id) }))?.ean ?? null;
    await nova("cadastro", [linha("Cabo da nota", "0", { itemId: cabo!.id, valorUnitario: 3.875 })]);
    confere((await custoDe(cabo!.id)) === 3.88, "o valor da nota entra no item que já existia, em centavos", await custoDe(cabo!.id));
    confere((await salvarValores(quem, [{ itemId: cabo!.id, custo: 4.2 }, { itemId: grampo!.id, custo: 1.5 }, { itemId: "lixo", custo: 9 }])) === 2, "valores digitados: dois itens mudam, id inválido é ignorado");
    confere((await custoDe(cabo!.id)) === 4.2 && (await custoDe(grampo!.id)) === 1.5, "e ficam gravados");
    await salvarValores(quem, [{ itemId: grampo!.id, custo: null }]);
    confere((await custoDe(grampo!.id)) === null, "campo vazio apaga o valor");
    await salvarItem(quem, grampo!.id, { nome: "Grampo final" });
    await salvarItem(quem, cabo!.id, { custo: 4.5 });
    confere((await custoDe(cabo!.id)) === 4.5, "a janela de editar também muda o valor");

    // Outra empresa com um item do mesmo código de barras: nada do que se lança aqui pode chegar lá.
    const [vizinha] = await db.insert(schema.empresa).values({ nome: `Empresa vizinha (pode apagar) ${marca}` }).returning({ id: schema.empresa.id });
    try {
      const [la] = await db
        .insert(schema.itemEstoque)
        .values({ empresaId: vizinha.id, nome: "Disjuntor da vizinha", chave: "disjuntor da vizinha", ean: "7891234567895", custo: "99" })
        .returning({ id: schema.itemEstoque.id });
      await nova("cadastro", [linha("Cabo com o código do disjuntor", "0", { itemId: cabo!.id, ean: "7891234567895", valorUnitario: 7 })]);
      confere((await custoDe(la.id)) === 99, "a nota não muda o item de outra empresa com o mesmo código de barras", await custoDe(la.id));
      confere((await custoDe(disj!.id)) === 32.5, "nem o outro item daqui que tem esse código");
      confere((await custoDe(cabo!.id)) === 7 && (await eanDe(cabo!.id)) === null, "o item escolhido ganha o valor, e não um código que já é de outro");
      confere((await salvarValores(quem, [{ itemId: la.id, custo: 1 }])) === 0 && (await custoDe(la.id)) === 99, "nem dá para mudar o valor do item de outra empresa");
    } finally {
      await db.delete(schema.itemEstoque).where(eq(schema.itemEstoque.empresaId, vizinha.id));
      await db.delete(schema.empresa).where(eq(schema.empresa.id, vizinha.id));
    }

    // ------------------------------------------------------------ rodada 3: saída avulsa
    console.log("\nSaída avulsa");
    await recusa(lancarSaida(quem, { motivo: "venda", clienteId: null, projetoId: null, observacao: null, linhas: [{ itemId: cabo!.id, quantidade: 5 }] }), "venda sem cliente é recusada");
    await recusa(lancarSaida(quem, { motivo: "roubo", clienteId: null, projetoId: null, observacao: null, linhas: [{ itemId: cabo!.id, quantidade: 5 }] }), "motivo fora da lista é recusado");
    const caboAntes = await saldo(cabo!.id);
    const venda = await lancarSaida(quem, {
      motivo: "venda",
      clienteId: cliente.id,
      projetoId: null,
      observacao: "Balcão",
      linhas: [
        { itemId: cabo!.id, quantidade: "10,5" },
        { itemId: grampo!.id, quantidade: 2 },
      ],
    });
    confere(venda.itens === 2 && (await saldo(cabo!.id)) === caboAntes - 10.5 && (await saldo(grampo!.id)) === -2, "venda: os dois itens saem do estoque (o grampo voltou a zero quando a carga foi desfeita)");
    const daVenda = await movimentos(empresa.id, { clienteId: cliente.id });
    confere(daVenda.some((x) => x.motivo === "saida" && x.saida?.motivo === "venda" && x.cliente?.id === cliente.id), "o histórico mostra a saída com o cliente");
    await lancarSaida(quem, { motivo: "perda", clienteId: null, projetoId: null, observacao: null, linhas: [{ itemId: grampo!.id, quantidade: 15 }] });
    confere((await saldo(grampo!.id)) === -17, "perda sem cliente é aceita e o saldo pode ficar negativo");
    await desfazerSaida(quem, venda.saidaId);
    confere((await saldo(cabo!.id)) === caboAntes && (await saldo(grampo!.id)) === -15, "desfazer a venda devolve os dois itens");
    await recusa(desfazerSaida(quem, venda.saidaId), "não desfaz a mesma saída duas vezes");

    // ------------------------------------------------------------ rodada 3: contagem
    console.log("\nContagem de inventário");
    const idContagem = crypto.randomUUID();
    const c1 = await lancarContagem(quem, {
      origem: "app",
      idCliente: idContagem,
      linhas: [
        { itemId: grampo!.id, contado: 8, ean: "7896543210982" },
        { itemId: grampo!.id, contado: "2" },
        { itemId: cabo!.id, contado: caboAntes },
      ],
    });
    confere(c1.itens === 2 && c1.ajustes === 1 && (await saldo(grampo!.id)) === 10, "o mesmo item contado em dois lugares soma (8 + 2); o que confere não lança");
    const g2 = await itemPeloNome(empresa.id, "Grampo final");
    confere(g2?.ean === "7896543210982", "o código lido na contagem fica gravado no item");
    const c2 = await lancarContagem(quem, { origem: "app", idCliente: idContagem, linhas: [{ itemId: grampo!.id, contado: 99 }] });
    confere(c2.repetida && (await saldo(grampo!.id)) === 10, "reenvio da fila (mesmo idCliente) não lança de novo");
    await recusa(gravarEan(quem, cabo!.id, "7896543210982"), "o mesmo código de barras não vai para dois itens");
    await recusa(lancarContagem(quem, { origem: "web", linhas: [] }), "contagem vazia é recusada");
    confere((await contagensFechadas(empresa.id, quem.id)).includes(idContagem), "o navegador fica sabendo que esta contagem já foi lançada");

    // ------------------------------------------------------- a contagem que chega horas depois
    console.log("\nContagem que chega atrasada");
    const ha = (minutos: number) => new Date(Date.now() - minutos * 60_000);
    const itemNovo = async (nome: string) => {
      const [i] = await db
        .insert(schema.itemEstoque)
        .values({ empresaId: empresa.id, nome, chave: chaveDoNome(nome), unidade: "m" })
        .returning({ id: schema.itemEstoque.id });
      return i.id;
    };
    const noLivro = (itemId: string, quantidade: number, minutos: number, motivo = "entrada", ordemServicoId: string | null = null) =>
      db.insert(schema.movimentoEstoque).values({ empresaId: empresa.id, itemId, quantidade: String(quantidade), motivo, criadoEm: ha(minutos), ordemServicoId });
    const osIniciada = async (minutos: number) => {
      const nova = await criarOs(gestao, { clienteId: cliente.id, tipo: "corretiva", prioridade: "normal", descricao: "Em campo", responsavelId: tecnico.id });
      await db.update(schema.ordemServico).set({ status: "em_andamento", iniciadaEm: ha(minutos) }).where(eq(schema.ordemServico.id, nova.id));
      return nova.id;
    };
    const eletroduto = await itemNovo("Eletroduto da contagem atrasada");
    const fita = await itemNovo("Fita da contagem atrasada");
    await noLivro(eletroduto, 100, 600);
    await noLivro(eletroduto, 50, 120);
    await noLivro(eletroduto, -10, 60, "os", await osIniciada(180));
    await noLivro(eletroduto, -6, 60, "os", await osIniciada(480));
    await noLivro(fita, 20, 600);
    await lancarContagem(quem, { origem: "web", linhas: [{ itemId: fita, contado: 15 }] });
    // Contado há 4 horas, num celular sem sinal e com o relógio um dia adiantado.
    const noCelular = (minutos: number) => new Date(ha(minutos).getTime() + 86_400_000).toISOString();
    const tarde = await lancarContagem(quem, {
      origem: "app",
      enviadoEm: noCelular(0),
      linhas: [
        { itemId: eletroduto, contado: 96, contadoEm: noCelular(240) },
        { itemId: fita, contado: 18, contadoEm: noCelular(240) },
      ],
    });
    confere((await saldo(eletroduto)) === 136, "96 contados, +50 da nota e -10 da OS que vieram depois; os 6 que já estavam na rua não descontam de novo", await saldo(eletroduto));
    confere((await saldo(fita)) === 15, "outra pessoa contou mais tarde: vale o número mais novo", await saldo(fita));
    confere(tarde.ajustes === 1 && tarde.mantidos === 2, "a resposta diz em quantos itens o que veio depois foi mantido", tarde);
    const [explicado] = await movimentos(empresa.id, { itemId: eletroduto });
    confere(explicado.observacao?.includes("96 em ") && explicado.observacao.includes("o que mexeu depois foi mantido"), "o histórico explica por que 96 virou 136", explicado.observacao);
    await lancarContagem(quem, { origem: "app", linhas: [{ itemId: eletroduto, contado: 90 }] });
    confere((await saldo(eletroduto)) === 90, "o app antigo não manda a hora: o saldo vira o número contado, como sempre foi");
    // O livro é carimbado pelo relógio do banco, e o do site pode estar atrás dele.
    mock.timers.enable({ apis: ["Date"], now: Date.now() - 5_000 });
    await lancarSaida(quem, { motivo: "perda", clienteId: null, projetoId: null, observacao: null, linhas: [{ itemId: fita, quantidade: 1 }] });
    await lancarContagem(quem, { origem: "web", linhas: [{ itemId: fita, contado: 12 }] });
    mock.timers.reset();
    confere((await saldo(fita)) === 12, "a saída de um instante antes já estava na contagem, mesmo com o relógio do site atrasado", await saldo(fita));

    // ------------------------------------------------------------ rodada 3: previsto da instalação
    console.log("\nMaterial previsto (kit do projeto)");
    const [etapa] = await db
      .insert(schema.etapa)
      .values({ empresaId: empresa.id, slug: "execucao", nome: "Execução", ordem: 1 })
      .returning({ id: schema.etapa.id });
    const [modInv] = await db
      .insert(schema.modeloEquipamento)
      .values({ empresaId: empresa.id, tipo: "inversor", fabricante: "Growatt", modelo: "MIN 5000TL-X" })
      .returning({ id: schema.modeloEquipamento.id });
    await db.update(schema.itemEstoque).set({ modeloEquipamentoId: modInv.id }).where(eq(schema.itemEstoque.id, inversor!.id));
    const [projeto] = await db
      .insert(schema.projeto)
      .values({
        empresaId: empresa.id,
        clienteId: cliente.id,
        titulo: "Usina 5 kWp",
        etapaId: etapa.id,
        inversorModeloId: modInv.id,
        inversorQtd: 1,
        equipamentos: "1 inversor Growatt MIN 5000TL-X, 10 módulos JA Solar 550W, 4 conector MC4 / estrutura fibrocimento",
      })
      .returning({ id: schema.projeto.id });
    const inst = await criarOs(gestao, { clienteId: cliente.id, projetoId: projeto.id, tipo: "instalacao", prioridade: "normal", descricao: "Instalação teste", responsavelId: tecnico.id });
    const prev = await db.query.osMaterialPrevisto.findMany({ where: eq(schema.osMaterialPrevisto.ordemServicoId, inst.id) });
    confere(prev.length === 3 && prev.some((p) => p.itemId === inversor!.id && Number(p.quantidade) === 1) && prev.some((p) => p.itemId === modulo!.id && Number(p.quantidade) === 10), "a instalação nasce com o kit previsto (inversor, 10 módulos, conectores)", prev.map((p) => [p.descricao, p.quantidade]));
    confere((await saldo(modulo!.id)) === antes, "o previsto não mexe no saldo");
    const doApp = await ordemDoUsuario(usuarioApp, inst.id);
    confere(doApp?.materiaisPrevistos.length === 3 && doApp.materiaisPrevistos.some((p) => p.itemId === inversor!.id), "o app recebe o previsto na OS");
    await executarAcao(gestao, inst.id, { tipo: "agendar", agendadaPara: new Date(Date.now() + 86_400_000) });
    confere((await db.query.osMaterialPrevisto.findMany({ where: eq(schema.osMaterialPrevisto.ordemServicoId, inst.id) })).length === 3, "agendar não duplica o previsto");
    // Dois toques no botão, ou o técnico e o escritório ao mesmo tempo.
    const usou = await Promise.all([usarPrevisto(tec, inst.id), usarPrevisto(gestao, inst.id)]);
    confere(
      usou.map((u) => u.registrados).sort().join() === "0,3" && (await saldo(modulo!.id)) === antes - 10 && (await saldo(inversor!.id)) === 3,
      "“usar o previsto” ao mesmo tempo por duas pessoas: desconta o kit uma vez só",
      usou,
    );
    const porObra = await movimentos(empresa.id, { clienteId: cliente.id });
    confere(porObra.some((x) => x.ordemServico?.id === inst.id && x.projeto?.id === projeto.id), "a baixa da instalação fica ligada à obra (projeto)");

    // ------------------------------------------------------------ o papel estoque
    console.log("\nPapel estoque");
    const [doEstoque] = await db
      .insert(schema.usuario)
      .values({ empresaId: empresa.id, nome: "Teste estoque papel", email: `${marca}-estoque@teste.invalid`, cpf: "90000000099", senhaHash: "x", papel: "estoque", ativo: true, aprovadoEm: new Date() })
      .returning({ id: schema.usuario.id });
    await recusa(
      criarOs(gestao, { clienteId: cliente.id, tipo: "corretiva", prioridade: "normal", descricao: "x", responsavelId: doEstoque.id }),
      "OS não vai para quem é do estoque",
      "validacao",
    );
    await recusa(executarAcao(gestao, inst.id, { tipo: "atribuir", responsavelId: doEstoque.id }), "nem por troca de responsável", "validacao");
    const contou = await lancarContagem({ id: doEstoque.id, empresaId: empresa.id }, { origem: "app", linhas: [{ itemId: grampo!.id, contado: 10 }] });
    confere(contou.itens === 1, "quem é do estoque lança a contagem");
  } finally {
    // Apaga na ordem das ligações: livro e material antes dos itens.
    await db.delete(schema.movimentoEstoque).where(eq(schema.movimentoEstoque.empresaId, empresa.id));
    await db.delete(schema.osMaterial).where(eq(schema.osMaterial.empresaId, empresa.id));
    await db.delete(schema.entradaEstoque).where(eq(schema.entradaEstoque.empresaId, empresa.id));
    await db.delete(schema.saidaEstoque).where(eq(schema.saidaEstoque.empresaId, empresa.id));
    await db.delete(schema.contagemEstoque).where(eq(schema.contagemEstoque.empresaId, empresa.id));
    await db.delete(schema.osMaterialPrevisto).where(eq(schema.osMaterialPrevisto.empresaId, empresa.id));
    await db.delete(schema.itemEstoque).where(eq(schema.itemEstoque.empresaId, empresa.id));
    const ordens = await db.query.ordemServico.findMany({ where: eq(schema.ordemServico.empresaId, empresa.id), columns: { id: true } });
    if (ordens.length) await db.delete(schema.ordemServico).where(inArray(schema.ordemServico.id, ordens.map((o) => o.id)));
    await db.delete(schema.projeto).where(eq(schema.projeto.empresaId, empresa.id));
    await db.delete(schema.empresa).where(and(eq(schema.empresa.id, empresa.id)));
    console.log("\nDados de teste apagados.");
  }
  console.log(falhas === 0 ? `\n✓ ${total} conferências, nenhuma falha.` : `\n✗ ${falhas} de ${total} falharam.`);
  process.exit(falhas === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
