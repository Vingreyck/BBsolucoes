import "dotenv/config";

import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { and, count, eq, isNotNull, isNull } from "drizzle-orm";

import { aprovarCadastro } from "@/app-movel/equipe";
import { solicitarCadastro } from "@/auth/cadastro";
import type { UsuarioApp } from "@/auth/sessao-app";
import { db, schema } from "@/db";
import { hashDoCodigo } from "@/empresa/codigo-acesso";
import { ErroOs, type Ator } from "@/os/acesso";
import { agendarVisitaDeVolta, criarOs, executarAcao } from "@/os/fluxo";
import { garantirModelos } from "@/os/modelos";
import { moverNaEsteira } from "@/projeto/esteira";

import {
  abrirAviso,
  assuntoResolvido,
  avisarFuncoes,
  avisarPessoas,
  contarNaoLidos,
  limparAvisosAntigos,
  listarAvisos,
  marcarTodosLidos,
} from "./avisos";
import { rodadaDePush } from "./despacho";

/**
 * Os avisos por função contra o banco de verdade:
 *
 *   npm run testar:avisos
 *
 * Cria uma empresa só dele, com a esteira e uma pessoa de cada função, anda o
 * projeto e a OS, e confere quem ficou sabendo de quê. Apaga tudo no fim e não
 * manda push para ninguém.
 */

let falhas = 0;
let total = 0;
function igual(obtido: unknown, esperado: unknown, descricao: string) {
  total++;
  const ok = JSON.stringify(obtido) === JSON.stringify(esperado);
  if (!ok) falhas++;
  console.log(ok ? `  ok  ${descricao}` : `  FALHOU  ${descricao}: esperava ${JSON.stringify(esperado)}, veio ${JSON.stringify(obtido)}`);
}

const ETAPAS = [
  ["lead", "Lead", 10, "vendedor"],
  ["aguardando_vistoria", "Aguardando OS de vistoria", 45, "adm"],
  ["vistoria_tecnica", "Vistoria técnica", 50, "tecnico"],
  ["documentacao", "Documentação do cliente", 60, "vendedor"],
  ["contrato", "Contrato e procuração", 70, "adm"],
  ["projeto", "Projeto elétrico", 80, "engenheiro"],
  ["pos_venda", "Pós-venda", 130, "adm"],
] as const;

async function main() {
  const marca = `teste-avisos-${Date.now()}`;
  // Uma chave de mentira deixa o push ligado (a chave é lida uma vez só). Ninguém
  // aqui tem aparelho registrado, então nada sai pela rede.
  process.env.FIREBASE_CHAVE = join(tmpdir(), `${marca}.json`);
  writeFileSync(process.env.FIREBASE_CHAVE, JSON.stringify({ project_id: "teste", client_email: "teste@teste.invalid", private_key: "x" }));
  const [empresa] = await db
    .insert(schema.empresa)
    .values({ nome: `Empresa ${marca} (pode apagar)`, codigoAcessoHash: hashDoCodigo(marca) })
    .returning({ id: schema.empresa.id });

  try {
    const pessoa = (i: number, nome: string, papel: "adm" | "vendedor" | "engenheiro" | "tecnico", ativo = true) => ({
      empresaId: empresa.id, papel, nome, email: `${marca}-${i}@teste.invalid`, cpf: String(92000000000 + i), senhaHash: "x", ativo, aprovadoEm: new Date(),
    });
    const [adm, adm2, vendedor, vendedor2, engenheiro, tecnico] = await db
      .insert(schema.usuario)
      .values([
        pessoa(0, "Adm Um", "adm"),
        pessoa(1, "Adm Dois", "adm"),
        pessoa(2, "Vendedor Dono", "vendedor"),
        pessoa(3, "Vendedor Outro", "vendedor"),
        pessoa(4, "Engenheiro", "engenheiro"),
        pessoa(5, "Tecnico", "tecnico"),
        pessoa(6, "Adm que Saiu", "adm", false),
      ])
      .returning({ id: schema.usuario.id, nome: schema.usuario.nome });
    const nomeDe = new Map([adm, adm2, vendedor, vendedor2, engenheiro, tecnico].map((u) => [u.id, u.nome]));

    const etapas = await db
      .insert(schema.etapa)
      .values(ETAPAS.map(([slug, nome, ordem, papel]) => ({ empresaId: empresa.id, slug, nome, ordem, papelResponsavel: papel, terminal: slug === "pos_venda" })))
      .returning({ id: schema.etapa.id, slug: schema.etapa.slug });
    const etapa = Object.fromEntries(etapas.map((e) => [e.slug, e.id]));
    await garantirModelos(empresa.id);
    const [cliente] = await db
      .insert(schema.cliente)
      .values({ empresaId: empresa.id, tipo: "pf", nome: "Ana Lima", cidade: "Aracaju", uf: "SE" })
      .returning({ id: schema.cliente.id });
    const [projeto] = await db
      .insert(schema.projeto)
      .values({ empresaId: empresa.id, clienteId: cliente.id, titulo: "Projeto teste", etapaId: etapa.lead, responsavelId: vendedor.id })
      .returning({ id: schema.projeto.id });
    const gestao: Ator = { id: adm.id, nome: adm.nome, empresaId: empresa.id, papel: "adm", origem: "web", gestao: true };
    const campo: Ator = { id: tecnico.id, nome: tecnico.nome, empresaId: empresa.id, papel: "tecnico", origem: "app", gestao: false };

    /** Os avisos por ler, como "Pessoa: título" — "(sino)" quando não toca o celular. */
    const porLer = async (tipo?: string) => {
      const linhas = await db
        .select({ usuarioId: schema.aviso.usuarioId, titulo: schema.aviso.titulo, pushApos: schema.aviso.pushApos })
        .from(schema.aviso)
        .where(and(eq(schema.aviso.empresaId, empresa.id), isNull(schema.aviso.lidoEm), tipo ? eq(schema.aviso.tipo, tipo) : undefined));
      return linhas.map((l) => `${nomeDe.get(l.usuarioId)}: ${l.titulo}${l.pushApos ? "" : " (sino)"}`).sort();
    };
    const etapaAtual = async () => {
      const p = await db.query.projeto.findFirst({ where: eq(schema.projeto.id, projeto.id), with: { etapa: { columns: { slug: true } } } });
      return p!.etapa.slug;
    };
    const eventos = async () => {
      const [l] = await db.select({ n: count() }).from(schema.projetoEvento).where(eq(schema.projetoEvento.projetoId, projeto.id));
      return Number(l.n);
    };

    console.log("\nA esteira avisa quem cuida da etapa");
    await moverNaEsteira({ empresaId: empresa.id, projetoId: projeto.id, direcao: "avancar", usuarioId: vendedor.id });
    igual(await porLer(), ["Adm Dois: Ana Lima: Aguardando OS de vistoria", "Adm Um: Ana Lima: Aguardando OS de vistoria"], "os administradores ativos, e não quem moveu");

    const vistoria = await criarOs(gestao, {
      clienteId: cliente.id, projetoId: projeto.id, tipo: "vistoria", prioridade: "normal", descricao: "Vistoria teste", responsavelId: tecnico.id,
    });
    igual(await etapaAtual(), "vistoria_tecnica", "abrir a OS de vistoria andou o projeto");
    igual(await porLer("etapa"), ["Vendedor Dono: Ana Lima: Vistoria técnica (sino)"], "o aviso da etapa anterior saiu do sino; o dono da venda só acompanha");

    console.log("\nUma etapa por vez");
    const antes = await eventos();
    const juntos = await Promise.all(
      [1, 2, 3].map(() =>
        moverNaEsteira({ empresaId: empresa.id, projetoId: projeto.id, direcao: "avancar", usuarioId: adm.id, deEtapaId: etapa.vistoria_tecnica }),
      ),
    );
    igual(juntos.filter(Boolean).length, 1, "três pedidos no mesmo instante: só um anda");
    igual([await etapaAtual(), (await eventos()) - antes], ["documentacao", 1], "andou uma etapa e gravou um evento");
    igual(
      await moverNaEsteira({ empresaId: empresa.id, projetoId: projeto.id, direcao: "avancar", deEtapaId: etapa.lead }),
      null,
      "clique numa tela velha não move",
    );
    igual(await porLer("etapa"), ["Vendedor Dono: Ana Lima: Documentação do cliente"], "etapa do vendedor: só o dono da venda, no celular");

    console.log("\nO aviso que falha não derruba o trabalho");
    await db.transaction(async (tx) => {
      await tx.update(schema.projeto).set({ titulo: "Gravado mesmo assim" }).where(eq(schema.projeto.id, projeto.id));
      await avisarPessoas(tx, "isto não é um id", [adm.id], { tipo: "os", titulo: "Aviso com defeito (o erro no log é esperado)" });
      await avisarPessoas(tx, empresa.id, [engenheiro.id], { tipo: "os", titulo: "O seguinte sai" });
    });
    const depois = await db.query.projeto.findFirst({ where: eq(schema.projeto.id, projeto.id), columns: { titulo: true } });
    igual(depois?.titulo, "Gravado mesmo assim", "a transação de quem chamou foi até o fim");
    igual(await porLer("os").then((l) => l.filter((x) => x.includes("seguinte"))), ["Engenheiro: O seguinte sai (sino)"], "e o aviso seguinte saiu");

    console.log("\nRepetido, resolvido e lido");
    const novidade = (titulo: string) => ({ tipo: "coleta" as const, titulo, chave: "coleta:abc", celular: true });
    await avisarFuncoes(db, empresa.id, ["adm"], novidade("Primeira"));
    await avisarFuncoes(db, empresa.id, ["adm"], novidade("Segunda"));
    igual(await porLer("coleta"), ["Adm Dois: Primeira", "Adm Um: Primeira"], "mesma chave não repete");
    await db.update(schema.aviso).set({ lidoEm: new Date(), pushEm: new Date() }).where(and(eq(schema.aviso.usuarioId, adm.id), eq(schema.aviso.chave, "coleta:abc")));
    await avisarFuncoes(db, empresa.id, ["adm"], novidade("Terceira"), { repetido: "atualizar", menos: adm2.id });
    igual(await porLer("coleta"), ["Adm Dois: Primeira", "Adm Um: Terceira"], "com `atualizar`, volta a ficar por ler com o texto novo");
    await avisarFuncoes(db, empresa.id, ["adm"], { tipo: "coleta", titulo: "Outra conta", chave: "coletaXabc" });
    await assuntoResolvido(db, empresa.id, "coleta:");
    igual(await porLer("coleta"), ["Adm Dois: Outra conta (sino)", "Adm Um: Outra conta (sino)"], "assunto resolvido sai do sino de todos, e só ele");

    const doAdm = await listarAvisos(adm.id, { porPagina: 50 });
    igual(doAdm.itens[0].lido, false, "a lista começa pelos que faltam ler");
    igual(doAdm.total, doAdm.itens.length, "o total bate com a lista");
    igual(await abrirAviso(vendedor.id, doAdm.itens[0].id), null, "ninguém abre o aviso de outra pessoa");
    igual((await contarNaoLidos(adm.id)) > 0, true, "e ele continua por ler");
    await abrirAviso(adm.id, doAdm.itens[0].id);
    await marcarTodosLidos(adm.id);
    igual([await contarNaoLidos(adm.id), (await contarNaoLidos(adm2.id)) > 0], [0, true], "marcar tudo como lido vale só para a própria pessoa");

    console.log("\nA OS avisa o escritório");
    await db.update(schema.aviso).set({ lidoEm: new Date() }).where(eq(schema.aviso.empresaId, empresa.id));
    await executarAcao(campo, vistoria.id, { tipo: "iniciar" });
    await executarAcao(campo, vistoria.id, { tipo: "nao_atendida", motivo: "Cliente ausente" });
    igual(
      await porLer("os"),
      ["Adm Um: OS #0001 não atendida: Ana Lima", "Vendedor Dono: OS #0001 não atendida: Ana Lima"],
      "não atendida: quem abriu a OS e o dono da venda",
    );

    console.log("\nVisita de volta uma vez só");
    await db.update(schema.ordemServico).set({ status: "concluida", concluidaEm: new Date() }).where(eq(schema.ordemServico.id, vistoria.id));
    const [item] = await db.query.osChecklistItem.findMany({ where: eq(schema.osChecklistItem.ordemServicoId, vistoria.id), limit: 1 });
    await db.update(schema.osChecklistItem).set({ agendar: true }).where(eq(schema.osChecklistItem.id, item.id));
    const voltas = await Promise.allSettled([1, 2].map(() => agendarVisitaDeVolta(gestao, vistoria.id, { responsavelId: tecnico.id, dia: null })));
    igual(voltas.filter((v) => v.status === "fulfilled").length, 1, "dois cliques: uma visita só");
    const recusada = voltas.find((v): v is PromiseRejectedResult => v.status === "rejected");
    igual([recusada?.reason instanceof ErroOs, recusada?.reason?.status], [true, 409], "o segundo clique recebe a frase, e não um erro 500");

    console.log("\nPedido de acesso");
    const pedido = { codigo: marca, nome: "nova pessoa da silva", cpf: "52998224725", email: "", senha: "girassol-amarelo-77" };
    const doisPedidos = await Promise.all([solicitarCadastro(pedido), solicitarCadastro(pedido)]);
    igual(doisPedidos.filter((r) => r.ok).length, 1, "o mesmo CPF duas vezes no mesmo instante: um pedido só");
    igual(doisPedidos.find((r) => !r.ok)?.ok === false && (doisPedidos.find((r) => !r.ok) as { status: number }).status, 409, "o segundo recebe a explicação, e não um erro 500");
    igual(await porLer("acesso"), ["Adm Dois: Nova Pessoa da Silva pediu acesso", "Adm Um: Nova Pessoa da Silva pediu acesso"], "os administradores ficam sabendo");
    const novo = await db.query.usuario.findFirst({ where: and(eq(schema.usuario.empresaId, empresa.id), isNull(schema.usuario.aprovadoEm)) });
    await aprovarCadastro({ id: adm.id, empresaId: empresa.id } as UsuarioApp, novo!.id, "vendedor");
    igual(await porLer("acesso"), [], "liberado por um, some do sino dos outros");

    console.log("\nO celular");
    // 10h em Sergipe, num dia longe daqui: a ronda só olha as últimas 24 h, e os
    // avisos de verdade que houver neste banco ficam de fora.
    const manha = new Date("2030-01-10T13:00:00Z");
    await db.delete(schema.aviso).where(eq(schema.aviso.empresaId, empresa.id));
    const em = (min: number) => new Date(manha.getTime() + min * 60_000);
    const linha = (usuarioId: string, t: string, extra: Partial<typeof schema.aviso.$inferInsert> = {}) => ({
      empresaId: empresa.id, usuarioId, tipo: "os", titulo: t, criadoEm: em(-5), pushApos: em(-4), ...extra,
    });
    await db.insert(schema.aviso).values([
      linha(adm.id, "um"),
      linha(adm.id, "dois"),
      linha(adm.id, "três"),
      linha(vendedor.id, "sozinho"),
      linha(vendedor.id, "já lido no site", { lidoEm: em(-1) }),
      linha(vendedor.id, "ainda não é hora", { pushApos: em(1) }),
      linha(vendedor.id, "só sino", { pushApos: null }),
      linha(vendedor.id, "velho", { criadoEm: em(-25 * 60), pushApos: em(-25 * 60) }),
    ]);
    igual(await rodadaDePush(new Date("2030-01-10T05:00:00Z")), 0, "de madrugada não toca");
    const rondas = await Promise.all([rodadaDePush(manha), rodadaDePush(manha)]);
    igual(rondas.reduce((s, n) => s + n, 0), 2, "duas rondas juntas: um toque (3 avisos) para um, um toque para o outro, sem repetir");
    const saiu = await db.query.aviso.findMany({ where: and(eq(schema.aviso.empresaId, empresa.id), isNotNull(schema.aviso.pushEm)), columns: { titulo: true } });
    igual(saiu.map((s) => s.titulo).sort(), ["dois", "sozinho", "três", "um"], "só o que estava na hora, por ler e de hoje");
    igual(await rodadaDePush(manha), 0, "a ronda seguinte não repete");

    console.log("\nFaxina");
    await db.delete(schema.aviso).where(eq(schema.aviso.empresaId, empresa.id));
    const dias = (n: number) => new Date(Date.now() - n * 86_400_000);
    await db.insert(schema.aviso).values([
      linha(adm.id, "lido há 61 dias", { criadoEm: dias(61), lidoEm: dias(60) }),
      linha(adm.id, "por ler há 61 dias", { criadoEm: dias(61) }),
      linha(adm.id, "por ler há 121 dias", { criadoEm: dias(121) }),
      linha(adm.id, "lido ontem", { criadoEm: dias(1), lidoEm: dias(1) }),
    ]);
    await limparAvisosAntigos();
    const ficou = await db.query.aviso.findMany({ where: eq(schema.aviso.empresaId, empresa.id), columns: { titulo: true } });
    igual(ficou.map((a) => a.titulo).sort(), ["lido ontem", "por ler há 61 dias"], "sai o lido há 2 meses e o esquecido há 4");
  } finally {
    await db.delete(schema.movimentoEstoque).where(eq(schema.movimentoEstoque.empresaId, empresa.id));
    await db.update(schema.ordemServico).set({ osOrigemId: null }).where(eq(schema.ordemServico.empresaId, empresa.id));
    await db.delete(schema.ordemServico).where(eq(schema.ordemServico.empresaId, empresa.id));
    await db.delete(schema.projeto).where(eq(schema.projeto.empresaId, empresa.id));
    await db.delete(schema.empresa).where(eq(schema.empresa.id, empresa.id));
    rmSync(process.env.FIREBASE_CHAVE!, { force: true });
    console.log("\nDados de teste apagados.");
  }
  console.log(falhas === 0 ? `\n✓ ${total} conferências, nenhuma falha.` : `\n✗ ${falhas} de ${total} falharam.`);
  process.exit(falhas === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
