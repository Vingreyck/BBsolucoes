import "dotenv/config";

import { and, eq, isNull } from "drizzle-orm";

import { db, schema } from "@/db";
import { hashDoCodigo } from "@/empresa/codigo-acesso";
import type { Ator } from "@/os/acesso";
import { registrarAvisoDaVisita, visitasParaConfirmar } from "@/os/aviso-cliente";
import type { Verificacao } from "@/sistema/saude";

import { rotinaDaEmpresa } from "./diaria";
import { fatosDoDia } from "./fatos";

/**
 * A rotina do dia contra o banco de verdade:
 *
 *   npm run testar:rotina
 *
 * Cria uma empresa só dele, com um pouco de tudo o que a rotina procura, roda
 * como se fosse uma quarta-feira de 2030 e confere quem é avisado de quê. Apaga
 * tudo no fim. Não mexe em outra empresa nem manda push.
 */

let falhas = 0;
let total = 0;
function igual(obtido: unknown, esperado: unknown, descricao: string) {
  total++;
  const ok = JSON.stringify(obtido) === JSON.stringify(esperado);
  if (!ok) falhas++;
  console.log(ok ? `  ok  ${descricao}` : `  FALHOU  ${descricao}:\n    esperava ${JSON.stringify(esperado)}\n    veio     ${JSON.stringify(obtido)}`);
}

/** 7h20 da quarta-feira 09/01/2030, em Sergipe. */
const QUARTA = new Date("2030-01-09T10:20:00Z");
const HORA = 3_600_000;
const antes = (horas: number) => new Date(QUARTA.getTime() - horas * HORA);
const depois = (horas: number) => new Date(QUARTA.getTime() + horas * HORA);
/** Relógio de parede, como `agendada_para` guarda. */
const relogio = (dia: string, hora: string) => new Date(`${dia}T${hora}:00Z`);

const TUDO_BEM: Verificacao[] = [
  { nome: "backup local", ok: true, detalhe: "cópia de há 5 h" },
  { nome: "backup no Drive", ok: true, detalhe: "enviado há 5 h" },
  { nome: "disco", ok: true, detalhe: "40% em uso" },
];

const ETAPAS = [
  ["lead", "Lead", 10, "vendedor"],
  ["documentacao", "Documentação do cliente", 60, "vendedor"],
  ["contrato", "Contrato e procuração", 70, "adm"],
  ["projeto", "Projeto elétrico", 80, "engenheiro"],
  ["aprovacao_concessionaria", "Aprovação da concessionária", 90, "engenheiro"],
  ["pos_venda", "Pós-venda", 130, "adm"],
] as const;

async function main() {
  const marca = `teste-rotina-${Date.now()}`;
  const [empresa] = await db
    .insert(schema.empresa)
    .values({ nome: `Empresa ${marca} (pode apagar)`, codigoAcessoHash: hashDoCodigo(marca) })
    .returning({ id: schema.empresa.id });
  const empresaId = empresa.id;

  try {
    const pessoa = (i: number, nome: string, papel: "adm" | "vendedor" | "engenheiro" | "tecnico" | "estoque", ativo = true) => ({
      empresaId, papel, nome, email: `${marca}-${i}@teste.invalid`, cpf: String(93000000000 + i), senhaHash: "x", ativo, aprovadoEm: antes(1000),
    });
    const equipe = await db
      .insert(schema.usuario)
      .values([
        pessoa(0, "Adm", "adm"),
        pessoa(1, "Vendedor", "vendedor"),
        pessoa(2, "Vendedora sem nada", "vendedor"),
        pessoa(3, "Engenheiro", "engenheiro"),
        pessoa(4, "Tecnico", "tecnico"),
        pessoa(5, "Estoquista", "estoque"),
        pessoa(6, "Vendedor que saiu", "vendedor", false),
        { ...pessoa(7, "Pediu acesso", "vendedor", false), aprovadoEm: null },
      ])
      .returning({ id: schema.usuario.id, nome: schema.usuario.nome });
    const [adm, vendedor, , , tecnico, , saiu] = equipe;
    const nomeDe = new Map(equipe.map((u) => [u.id, u.nome]));

    const etapas = await db
      .insert(schema.etapa)
      .values(ETAPAS.map(([slug, nome, ordem, papel]) => ({ empresaId, slug, nome, ordem, papelResponsavel: papel, terminal: slug === "pos_venda" })))
      .returning({ id: schema.etapa.id, slug: schema.etapa.slug });
    const etapa = Object.fromEntries(etapas.map((e) => [e.slug, e.id])) as Record<(typeof ETAPAS)[number][0], string>;
    await db.insert(schema.exigenciaDocumento).values([
      { empresaId, tipo: "documento_pessoal", etapaId: etapa.documentacao },
      { empresaId, tipo: "contrato", etapaId: etapa.contrato, exigeAssinatura: true },
    ]);

    const criarCliente = async (nome: string) => {
      const [c] = await db.insert(schema.cliente).values({ empresaId, tipo: "pf", nome, cidade: "Aracaju", uf: "SE" }).returning({ id: schema.cliente.id });
      return c.id;
    };
    const criarProjeto = async (nome: string, slug: keyof typeof etapa, horas: number, responsavelId: string | null = vendedor.id) => {
      const clienteId = await criarCliente(nome);
      const [p] = await db
        .insert(schema.projeto)
        .values({ empresaId, clienteId, titulo: nome, etapaId: etapa[slug], responsavelId, etapaDesde: antes(horas) })
        .returning({ id: schema.projeto.id });
      return { id: p.id, clienteId };
    };
    const papel = (p: { id: string; clienteId: string }, tipo: "documento_pessoal" | "contrato", status: "indefinido" | "conferir" = "indefinido") =>
      db.insert(schema.documento).values({ empresaId, clienteId: p.clienteId, projetoId: p.id, tipo, status, nomeArquivo: `${tipo}.pdf` });
    const etapaDe = async (p: { id: string }) => {
      const linha = await db.query.projeto.findFirst({ where: eq(schema.projeto.id, p.id), with: { etapa: { columns: { slug: true } } } });
      return linha!.etapa.slug;
    };

    // A papelada completa que ficou para trás, a que alguém voltou de propósito e a que falta.
    const completo = await criarProjeto("Ana Completa", "documentacao", 30);
    await papel(completo, "documento_pessoal");
    const voltou = await criarProjeto("Bia Voltou", "documentacao", 30);
    await papel(voltou, "documento_pessoal");
    await db.insert(schema.projetoEvento).values([
      { empresaId, projetoId: voltou.id, etapaDeId: etapa.documentacao, etapaParaId: etapa.contrato, ocorridoEm: antes(40) },
      { empresaId, projetoId: voltou.id, etapaDeId: etapa.contrato, etapaParaId: etapa.documentacao, usuarioId: adm.id, ocorridoEm: antes(30) },
    ]);
    await criarProjeto("Caio Devendo", "documentacao", 30);

    // Um contrato que o cliente mandou pelo link; o dono da venda saiu da empresa.
    const chegou = await criarProjeto("Davi Assinou", "contrato", 10, saiu.id);
    await papel(chegou, "documento_pessoal");
    await papel(chegou, "contrato", "conferir");

    // Propostas: a nova vale no lugar da velha; a vista há três dias pede retorno.
    const proposta = (p: { id: string }, numero: number, horas: number, vista: number | null) =>
      db.insert(schema.proposta).values({
        empresaId, projetoId: p.id, numero, token: `${marca}-${numero}`, dados: {}, criadoPorId: vendedor.id,
        criadoEm: antes(horas), enviadoEm: antes(horas), ultimaVisualizacaoEm: vista === null ? null : antes(vista),
      });
    const esperando = await criarProjeto("Eva Pensando", "lead", 200);
    await proposta(esperando, 1, 24 * 9, 24 * 8);
    await proposta(esperando, 2, 24 * 4, 24 * 3);
    const nova = await criarProjeto("Fabio Novo", "lead", 20);
    await proposta(nova, 3, 24 * 9, 24 * 8);
    await proposta(nova, 4, 5, null);

    // Aprovado pela concessionária e sem OS de instalação.
    const aprovado = await criarProjeto("Gil Aprovado", "aprovacao_concessionaria", 60);
    await db.insert(schema.energisaProjeto).values({
      empresaId, numero: marca.slice(-12), empreendimento: "Gil", fase: "aprovado", codigoSituacao: "9", projetoId: aprovado.id, situacaoDesde: antes(20),
    });

    // OS: a de hoje, com material; a de ontem, que ninguém concluiu; e uma sem dia.
    const doCampo = await criarCliente("Helena Maria Campos");
    const base = { empresaId, clienteId: doCampo, descricao: "teste", criadoEm: antes(100) };
    const [deHoje] = await db
      .insert(schema.ordemServico)
      .values([
        { ...base, numero: 1, tipo: "instalacao", status: "agendada", responsavelId: tecnico.id, agendadaPara: relogio("2030-01-09", "08:30") },
        { ...base, numero: 2, tipo: "corretiva", status: "agendada", responsavelId: tecnico.id, agendadaPara: relogio("2030-01-08", "08:00") },
        { ...base, numero: 3, tipo: "limpeza", status: "aberta", criadoEm: antes(5) },
      ])
      .returning({ id: schema.ordemServico.id });

    const [cabo, conector] = await db
      .insert(schema.itemEstoque)
      .values([
        { empresaId, nome: "Cabo 6 mm", chave: "cabo 6 mm", unidade: "m" },
        { empresaId, nome: "Conector MC4", chave: "conector mc4", unidade: "un" },
      ])
      .returning({ id: schema.itemEstoque.id });
    await db.insert(schema.movimentoEstoque).values([
      { empresaId, itemId: cabo.id, quantidade: "10", motivo: "inicial", criadoEm: antes(500) },
      { empresaId, itemId: conector.id, quantidade: "-2", motivo: "ajuste", criadoEm: antes(500) },
    ]);
    await db.insert(schema.osMaterialPrevisto).values({ empresaId, ordemServicoId: deHoje.id, itemId: cabo.id, descricao: "Cabo 6 mm", quantidade: "40", unidade: "m" });
    await db.insert(schema.entradaEstoque).values({ empresaId, situacao: "rascunho", criadoEm: antes(20) });

    // Portais: um em dia, um parado, um que o sistema não lê e um só com usina arquivada.
    const conta = async (fabricante: "growatt" | "solis" | "hoymiles" | "foxess", ultimaColetaEm: Date | null, arquivada = false) => {
      const [c] = await db.insert(schema.contaPortal).values({ empresaId, fabricante, apelido: `apelido ${fabricante}`, ultimaColetaEm, criadoEm: antes(900) }).returning({ id: schema.contaPortal.id });
      const [u] = await db.insert(schema.usina).values({ empresaId, nome: `Usina ${fabricante}`, arquivadaEm: arquivada ? antes(800) : null }).returning({ id: schema.usina.id });
      await db.insert(schema.vinculoPortal).values({ empresaId, usinaId: u.id, contaPortalId: c.id, idExterno: `${marca}-${fabricante}` });
      return { contaId: c.id, usinaId: u.id };
    };
    const growatt = await conta("growatt", antes(3));
    const solis = await conta("solis", antes(50));
    await conta("hoymiles", null);
    const arquivada = await conta("foxess", antes(900), true);
    const alerta = (usinaId: string, status: "aberto" | "reconhecido", horas: number, tipo: "offline" | "sem_comunicacao" = "offline") => ({
      empresaId, usinaId, tipo, severidade: "critico" as const, status, mensagem: "teste", abertoEm: antes(horas),
    });
    await db.insert(schema.alerta).values([
      alerta(growatt.usinaId, "aberto", 5),
      alerta(growatt.usinaId, "aberto", 30, "sem_comunicacao"),
      alerta(solis.usinaId, "reconhecido", 5),
      alerta(arquivada.usinaId, "aberto", 5),
    ]);
    // A última leitura do portal da concessionária foi na segunda de manhã.
    await db.insert(schema.roboEnergisa).values({ empresaId, estado: "desconectado", ultimaLeituraEm: antes(47) });

    /** Os avisos por ler, como "Pessoa: título" — "(sino)" quando não toca o celular. */
    const porLer = async (tipo: string) => {
      const linhas = await db
        .select({ usuarioId: schema.aviso.usuarioId, titulo: schema.aviso.titulo, texto: schema.aviso.texto, link: schema.aviso.link, pushApos: schema.aviso.pushApos })
        .from(schema.aviso)
        .where(and(eq(schema.aviso.empresaId, empresaId), isNull(schema.aviso.lidoEm), eq(schema.aviso.tipo, tipo)));
      return linhas.map((l) => ({ ...l, quem: `${nomeDe.get(l.usuarioId)}: ${l.titulo}${l.pushApos ? "" : " (sino)"}` })).sort((a, b) => a.quem.localeCompare(b.quem));
    };
    const quem = async (tipo: string) => (await porLer(tipo)).map((l) => l.quem);

    console.log("\nSimular não grava");
    const ensaio = await rotinaDaEmpresa(empresaId, TUDO_BEM, { agora: QUARTA, simular: true });
    igual(ensaio.falhas, [], "nenhum passo falhou");
    igual((await db.select().from(schema.aviso).where(eq(schema.aviso.empresaId, empresaId))).length, 0, "nenhum aviso");
    igual(await etapaDe(completo), "documentacao", "nenhum projeto andou");
    igual(ensaio.feito.some((f) => f.startsWith("Ana Completa foi para")), true, "mas diz o que faria");

    console.log("\nDe madrugada");
    igual((await rotinaDaEmpresa(empresaId, TUDO_BEM, { agora: antes(4) })).falhas, [], "nenhum passo falhou");
    igual(await quem("resumo"), [], "ninguém recebe o dia antes das 6h");
    igual(await quem("coleta"), ["Adm: SolisCloud: as usinas pararam de ser lidas"], "só o portal parado, e só para o administrador; a leitura da concessionária espera o expediente");
    const [avisoSolis] = await porLer("coleta");
    igual([avisoSolis.texto.startsWith("A última leitura foi em 07/01"), avisoSolis.link, avisoSolis.texto.includes("apelido")], [true, "/coleta", false], "diz desde quando, sem o apelido da conta");

    igual([await etapaDe(completo), await etapaDe(voltou), await etapaDe(chegou)], ["contrato", "documentacao", "contrato"], "anda o que está completo; não mexe no que voltaram nem no papel que espera aceite");
    const evento = await db.query.projetoEvento.findFirst({ where: eq(schema.projetoEvento.projetoId, completo.id), orderBy: (t, { desc }) => desc(t.ocorridoEm) });
    igual([evento?.usuarioId, evento?.observacao?.startsWith("Automático:")], [null, true], "e a linha do tempo diz que foi o sistema");
    // Quem move o projeto usa o relógio de verdade; aqui o dia é outro.
    await db.update(schema.projeto).set({ etapaDesde: antes(4) }).where(eq(schema.projeto.id, completo.id));

    console.log("\nA rodada das 7h");
    igual((await rotinaDaEmpresa(empresaId, TUDO_BEM, { agora: QUARTA })).falhas, [], "nenhum passo falhou");

    const manha = await porLer("resumo");
    igual(manha.map((m) => m.quem.split(":")[0]), ["Adm", "Engenheiro", "Estoquista", "Tecnico", "Vendedor"], "um por pessoa; quem não tem nada não recebe, nem quem saiu ou espera acesso");
    const doDia = Object.fromEntries(manha.map((m) => [m.quem.split(":")[0], m.texto.split(" · ")]));
    igual(manha[0].titulo, "O seu dia, quarta 09/01", "o título é o dia");
    igual(doDia.Tecnico, ["OS hoje às 08:30: Helena Maria Campos", "A OS de Helena Maria Campos, de 08/01, continua aberta"], "o técnico: a visita primeiro, e a de ontem que ninguém concluiu");
    igual(
      doDia.Vendedor,
      ["Proposta sem resposta: Eva Pensando (viu há 3 dias)", "2 clientes devem documentos, nenhum cobrado ainda"],
      "o vendedor: a proposta mais nova de cada cliente, e quem deve papel (uma deve o contrato que acabou de sair)",
    );
    igual(
      doDia.Engenheiro,
      ["Falta material para a OS de Helena Maria Campos, hoje", "Alerta crítico: Usina growatt", "Concessionária aprovou Gil Aprovado: falta a OS de instalação"],
      "o engenheiro: a OS que o estoque não cobre, a usina e a concessionária",
    );
    igual(doDia.Estoquista, ["Separar o material de 1 OS de hoje", "Hora de comprar Cabo 6 mm", "1 entrada esperando conferência", "1 item com saldo negativo"], "o estoquista: separar, comprar, conferir e acertar");
    igual(
      doDia.Adm,
      [
        "1 OS passou do dia: Helena Maria Campos",
        "Falta material para a OS de Helena Maria Campos, hoje",
        "Alerta crítico: Usina growatt",
        "1 OS esperando técnico ou dia: Helena Maria Campos",
        "1 pessoa pediu acesso ao sistema",
        "Falta conferir: contrato de Davi Assinou",
        "e mais 1",
      ],
      "o administrador: o de todos e o que ficou sem dono, até onde cabe no aviso; o estoque tem quem cuide",
    );

    console.log("\nA rodada seguinte não repete");
    const antesDaSegunda = (await db.select().from(schema.aviso).where(eq(schema.aviso.empresaId, empresaId))).length;
    igual((await rotinaDaEmpresa(empresaId, TUDO_BEM, { agora: depois(1) })).falhas, [], "nenhum passo falhou");
    igual((await db.select().from(schema.aviso).where(eq(schema.aviso.empresaId, empresaId))).length, antesDaSegunda, "nenhum aviso novo uma hora depois");

    console.log("\nNo expediente, a leitura da concessionária");
    const dezHoras = depois(3);
    await rotinaDaEmpresa(empresaId, TUDO_BEM, { agora: dezHoras });
    igual(
      (await quem("coleta")).filter((q) => q.includes("Energisa")),
      ["Adm: O portal da Energisa não é lido desde 07/01 às 08:20", "Engenheiro: O portal da Energisa não é lido desde 07/01 às 08:20"],
      "avisa o engenheiro e o administrador",
    );
    igual((await porLer("coleta")).find((l) => l.quem.startsWith("Engenheiro"))?.texto, "1 projeto espera resposta de lá. O portal saiu da conta: entre de novo no Chrome, e a leitura volta sozinha.", "e diz o que fazer");
    await db.update(schema.roboEnergisa).set({ estado: "conectado", ultimaLeituraEm: dezHoras }).where(eq(schema.roboEnergisa.empresaId, empresaId));
    await db.update(schema.contaPortal).set({ ultimaColetaEm: dezHoras }).where(eq(schema.contaPortal.id, solis.contaId));
    await rotinaDaEmpresa(empresaId, TUDO_BEM, { agora: depois(4) });
    igual(await quem("coleta"), [], "voltou a ler: os avisos saem do sino sozinhos");

    console.log("\nO servidor");
    const ruim: Verificacao[] = [
      { nome: "backup local", ok: false, detalhe: "a cópia mais nova tem 2 dias" },
      { nome: "backup no Drive", ok: false, detalhe: "não configurado" },
      { nome: "disco", ok: true, detalhe: "40% em uso" },
    ];
    await rotinaDaEmpresa(empresaId, ruim, { agora: depois(5) });
    await rotinaDaEmpresa(empresaId, ruim, { agora: depois(6) });
    const servidor = ["Adm: A cópia de segurança do banco parou", "Adm: A cópia de segurança não está indo para o Drive"];
    igual(await quem("coleta"), servidor, "um aviso por problema, uma vez no dia");
    await db.update(schema.aviso).set({ lidoEm: new Date() }).where(and(eq(schema.aviso.empresaId, empresaId), eq(schema.aviso.tipo, "coleta")));
    await db.update(schema.contaPortal).set({ ultimaColetaEm: depois(23) }).where(eq(schema.contaPortal.empresaId, empresaId));
    await rotinaDaEmpresa(empresaId, ruim, { agora: depois(24) });
    igual(await quem("coleta"), servidor.slice(0, 1), "no dia seguinte repete o que quebrou; o que nunca foi configurado, só na outra semana");
    await rotinaDaEmpresa(empresaId, TUDO_BEM, { agora: depois(25) });
    igual(await quem("coleta"), [], "resolvido, sai do sino");

    console.log("\nO dia seguinte");
    const quinta = await porLer("resumo");
    igual(new Set(quinta.map((q) => q.titulo)).size === 1 && quinta[0].titulo, "O seu dia, quinta 10/01", "o de ontem que ninguém abriu saiu; ficou o de hoje");
    igual(quinta.find((q) => q.quem.startsWith("Tecnico"))?.texto, "2 OS suas de outros dias continuam abertas", "a visita de ontem virou pendência");

    console.log("\nO cliente avisado da visita");
    const gestao: Ator = { id: adm.id, nome: "Adm", empresaId, papel: "adm", origem: "web", gestao: true };
    const [deAmanha] = await db
      .insert(schema.ordemServico)
      .values({ ...base, numero: 4, tipo: "vistoria", status: "agendada", responsavelId: tecnico.id, agendadaPara: relogio("2030-01-10", "09:00") })
      .returning({ id: schema.ordemServico.id });
    const falta = async () => (await fatosDoDia(empresaId, ["adm"], QUARTA)).ordens.find((o) => o.id === deAmanha.id)?.avisado;
    const agoraLa = relogio("2030-01-09", "07:20");
    igual((await visitasParaConfirmar(empresaId, agoraLa)).visitas.map((v) => [v.numero, v.avisadoEm]), [[4, null]], "a visita de amanhã espera o aviso");
    await registrarAvisoDaVisita(gestao, deAmanha.id);
    await registrarAvisoDaVisita(gestao, deAmanha.id);
    igual((await db.select().from(schema.osEvento).where(eq(schema.osEvento.ordemServicoId, deAmanha.id))).length, 1, "dois cliques seguidos: um aviso no histórico");
    igual([await falta(), (await visitasParaConfirmar(empresaId, agoraLa)).visitas[0].avisadoEm !== null], [true, true], "avisado, some da lista do dia");
    await db.update(schema.ordemServico).set({ agendadaPara: relogio("2030-01-10", "14:00") }).where(eq(schema.ordemServico.id, deAmanha.id));
    igual(await falta(), false, "remarcou: o cliente precisa saber de novo");
    const deFora: Ator = { ...gestao, empresaId: "00000000-0000-0000-0000-000000000000" };
    igual(await registrarAvisoDaVisita(deFora, deAmanha.id).then(() => "gravou", (e) => e.codigo), "nao_encontrada", "OS de outra empresa não aceita");

    console.log("\nSem estoquista, o administrador cuida do estoque");
    await db.update(schema.usuario).set({ ativo: false }).where(and(eq(schema.usuario.empresaId, empresaId), eq(schema.usuario.papel, "estoque")));
    igual((await fatosDoDia(empresaId, ["adm"], QUARTA)).estoque?.comprar.map((c) => c.nome), ["Cabo 6 mm"], "a conta do estoque vai para ele");
    igual((await fatosDoDia(empresaId, ["vendedor"], QUARTA)).estoque, null, "e o vendedor não paga por ela");
  } finally {
    await db.delete(schema.movimentoEstoque).where(eq(schema.movimentoEstoque.empresaId, empresaId));
    await db.delete(schema.alerta).where(eq(schema.alerta.empresaId, empresaId));
    await db.delete(schema.ordemServico).where(eq(schema.ordemServico.empresaId, empresaId));
    await db.delete(schema.projeto).where(eq(schema.projeto.empresaId, empresaId));
    await db.delete(schema.usina).where(eq(schema.usina.empresaId, empresaId));
    await db.delete(schema.exigenciaDocumento).where(eq(schema.exigenciaDocumento.empresaId, empresaId));
    await db.delete(schema.empresa).where(eq(schema.empresa.id, empresaId));
    console.log("\nDados de teste apagados.");
  }
  console.log(falhas === 0 ? `\n✓ ${total} conferências, nenhuma falha.` : `\n✗ ${falhas} de ${total} falharam.`);
  process.exit(falhas === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
