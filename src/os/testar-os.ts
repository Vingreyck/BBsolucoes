import "dotenv/config";

import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

import { and, eq, inArray } from "drizzle-orm";

import { ordemDoUsuario, ordensDoUsuario } from "@/app-movel/ordens";
import type { UsuarioApp } from "@/auth/sessao-app";
import { db, schema } from "@/db";

import { ErroOs, type Ator } from "./acesso";
import {
  carregarOs,
  contarPorStatus,
  listarOs,
  lugaresPelaVisitaAnterior,
  tempoEmCampo,
  vistoriaDoProjeto,
} from "./consultas";
import { destinoDaOs } from "./destino";
import { abrirRetorno, agendarVisitaDeVolta, criarOs, executarAcao } from "./fluxo";
import { aproveitarVistoria, dadosTecnicosDosProjetos } from "@/projeto/aproveitar-vistoria";
import { faltaParaOProjeto } from "@/projeto/da-vistoria";

import { garantirModelos } from "./modelos";
import { anotar } from "./notas";
import { renderizarRelatorio } from "./relatorio";
import { marcarVisitaDeVolta, recalcularItem, responderItem } from "./respostas";

/**
 * Confere as regras da OS contra o banco de verdade, sem site nem app.
 *
 *   npm run testar:os
 *   npm run testar:os -- --pdf caminho/relatorio.pdf   (guarda o PDF gerado)
 *
 * Cria um cliente, um projeto e dois usuários de teste, passa a OS pelo ciclo
 * inteiro — abrir, agendar, sair, iniciar, responder, travar sem foto, concluir
 * e andar a esteira — e apaga tudo no fim, dê certo ou errado. Não toca o
 * Drive: as fotos entram direto na tabela, com arquivo fictício.
 */

let falhas = 0;
let total = 0;
function confere(condicao: unknown, descricao: string, detalhe?: unknown) {
  total++;
  if (condicao) {
    console.log(`  ok  ${descricao}`);
  } else {
    falhas++;
    console.log(`  FALHOU  ${descricao}`, detalhe ?? "");
  }
}

async function recusa(promessa: Promise<unknown>, codigo: string, descricao: string) {
  try {
    await promessa;
    confere(false, descricao, "(passou, devia ter recusado)");
  } catch (e) {
    confere(e instanceof ErroOs && e.codigo === codigo, descricao, e instanceof Error ? e.message : e);
  }
}

/** Um PNG de verdade, 96×64, de uma cor só — para o PDF desenhar uma imagem. */
function pngDeTeste(): Buffer {
  const largura = 96;
  const altura = 64;
  const crcTabela = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTabela[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const bloco = (tipo: string, dados: Buffer) => {
    const t = Buffer.from(tipo, "ascii");
    const tam = Buffer.alloc(4);
    tam.writeUInt32BE(dados.length);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(Buffer.concat([t, dados])));
    return Buffer.concat([tam, t, dados, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(largura, 0);
  ihdr.writeUInt32BE(altura, 4);
  ihdr[8] = 8; // bits
  ihdr[9] = 2; // RGB
  const linha = Buffer.concat([Buffer.from([0]), Buffer.from(Array(largura).fill([168, 82, 31]).flat())]);
  const cru = Buffer.concat(Array(altura).fill(linha));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    bloco("IHDR", ihdr),
    bloco("IDAT", deflateSync(cru)),
    bloco("IEND", Buffer.alloc(0)),
  ]);
}

async function main() {
  const empresa = await db.query.empresa.findFirst({ columns: { id: true, nome: true } });
  if (!empresa) throw new Error("Nenhuma empresa no banco.");
  const etapaExecucao = await db.query.etapa.findFirst({
    where: and(eq(schema.etapa.empresaId, empresa.id), eq(schema.etapa.slug, "execucao")),
  });
  if (!etapaExecucao) throw new Error('A esteira não tem a etapa "execucao".');

  const marca = `teste-os-${Date.now()}`;
  const criados = { usuarios: [] as string[], cliente: "", projeto: "", usina: "", os: [] as string[] };

  try {
    // --- preparação -------------------------------------------------------
    const [adm, tecnico, outroTecnico] = await db
      .insert(schema.usuario)
      .values(
        ["adm", "tecnico", "tecnico"].map((papel, i) => ({
          empresaId: empresa.id,
          nome: `Teste OS ${papel} ${i} (pode apagar)`,
          email: `${marca}-${i}@teste.invalid`,
          senhaHash: "x",
          papel: papel as "adm" | "tecnico",
          ativo: true,
          aprovadoEm: new Date(),
        })),
      )
      .returning({ id: schema.usuario.id, nome: schema.usuario.nome });
    criados.usuarios.push(adm.id, tecnico.id, outroTecnico.id);

    const gestao: Ator = { id: adm.id, nome: adm.nome, empresaId: empresa.id, papel: "adm", origem: "web", gestao: true };
    const tec: Ator = { id: tecnico.id, nome: tecnico.nome, empresaId: empresa.id, papel: "tecnico", origem: "app", gestao: false };
    const intruso: Ator = { ...tec, id: outroTecnico.id, nome: outroTecnico.nome };

    const [cliente] = await db
      .insert(schema.cliente)
      .values({
        empresaId: empresa.id,
        tipo: "pf",
        nome: "Cliente Teste do Selebi (pode apagar)",
        cidade: "São Cristóvão",
        uf: "SE",
        logradouro: "Rua do Teste",
        numero: "12",
      })
      .returning({ id: schema.cliente.id });
    criados.cliente = cliente.id;

    const [projeto] = await db
      .insert(schema.projeto)
      .values({ empresaId: empresa.id, clienteId: cliente.id, titulo: "Projeto teste OS", etapaId: etapaExecucao.id })
      .returning({ id: schema.projeto.id });
    criados.projeto = projeto.id;

    // --- modelos ------------------------------------------------------------
    console.log("\nModelos");
    await garantirModelos(empresa.id);
    await garantirModelos(empresa.id); // de novo: não pode duplicar
    const modelos = await db.query.modeloOs.findMany({
      where: eq(schema.modeloOs.empresaId, empresa.id),
      with: { itens: true },
    });
    confere(modelos.length === 6, "seis modelos, sem duplicar na segunda chamada", modelos.length);
    const instalacao = modelos.find((m) => m.tipo === "instalacao");
    confere((instalacao?.itens.length ?? 0) >= 10, "instalação vem com o checklist", instalacao?.itens.length);
    const vistoriaModelo = modelos.find((m) => m.tipo === "vistoria");
    confere((vistoriaModelo?.itens.length ?? 0) >= 15, "vistoria com o roteiro dos 12 itens", vistoriaModelo?.itens.length);
    confere(
      vistoriaModelo?.itens.some((i) => i.chave === "disjuntor_amperagem" && i.tipoDocumento === "foto_padrao"),
      "foto do disjuntor da vistoria vai para o dossiê como foto do padrão",
    );

    // --- abrir --------------------------------------------------------------
    console.log("\nAbrir");
    await recusa(
      criarOs(tec, { clienteId: cliente.id, tipo: "corretiva", prioridade: "normal", descricao: "x" }),
      "sem_permissao",
      "técnico não abre OS",
    );
    await recusa(
      criarOs(gestao, { clienteId: cliente.id, tipo: "corretiva", prioridade: "normal", descricao: "   " }),
      "validacao",
      "descrição vazia é recusada",
    );
    const os1 = await criarOs(gestao, {
      clienteId: cliente.id,
      projetoId: projeto.id,
      tipo: "instalacao",
      prioridade: "alta",
      descricao: "Instalar 10 módulos e 1 inversor — teste automático.",
      responsavelId: tecnico.id,
    });
    criados.os.push(os1.id);
    let os = await carregarOs(gestao, os1.id);
    confere(os.status === "aberta", "nasce a agendar", os.status);
    confere(os.checklist.length === instalacao?.itens.length, "checklist copiado do modelo", os.checklist.length);
    confere(
      os.eventos.map((e) => e.tipo).join(",") === "criada,atribuida",
      "histórico: aberta e responsável definido",
      os.eventos.map((e) => e.tipo),
    );
    await recusa(carregarOs(intruso, os1.id), "nao_encontrada", "outro técnico nem enxerga a OS");

    // --- agendar ------------------------------------------------------------
    console.log("\nAgendar");
    await recusa(
      executarAcao(tec, os1.id, { tipo: "agendar", agendadaPara: new Date(Date.UTC(2026, 9, 1, 8)) }),
      "sem_permissao",
      "técnico não agenda",
    );
    await executarAcao(gestao, os1.id, { tipo: "agendar", agendadaPara: new Date(Date.UTC(2026, 9, 1, 8)) });
    await recusa(
      executarAcao(gestao, os1.id, { tipo: "agendar", agendadaPara: new Date(Date.UTC(2026, 9, 2, 8)) }),
      "validacao",
      "reagendar pede motivo",
    );
    await executarAcao(gestao, os1.id, {
      tipo: "agendar",
      agendadaPara: new Date(Date.UTC(2026, 9, 2, 8)),
      motivo: "Chuva ou tempo ruim",
    });
    os = await carregarOs(gestao, os1.id);
    confere(os.status === "agendada", "agendada", os.status);
    confere(os.agendadaPara?.toISOString().startsWith("2026-10-02T08:00"), "hora de relógio gravada como digitada", os.agendadaPara);

    // --- executar -----------------------------------------------------------
    console.log("\nExecutar");
    const idDeslocamento = crypto.randomUUID();
    const r1 = await executarAcao(tec, os1.id, { tipo: "deslocamento" }, { idCliente: idDeslocamento });
    const r2 = await executarAcao(tec, os1.id, { tipo: "deslocamento" }, { idCliente: idDeslocamento });
    confere(!r1.repetida && r2.repetida, "mesma ação reenviada pelo app não repete");
    await recusa(
      executarAcao(tec, os1.id, { tipo: "concluir", resultado: "resolvido" }),
      "checklist_incompleto",
      "não conclui com checklist vazio",
    );
    await recusa(executarAcao(tec, os1.id, { tipo: "pausar", motivo: "x" }), "transicao_invalida", "não pausa antes de iniciar");
    const horaChegada = new Date(Date.now() - 2 * 3_600_000);
    await executarAcao(tec, os1.id, { tipo: "iniciar" }, { ocorridoEm: horaChegada, latitude: -10.9163, longitude: -37.1996, precisao: 12 });
    os = await carregarOs(gestao, os1.id);
    const chegada = os.eventos.find((e) => e.tipo === "iniciada");
    confere(os.status === "em_andamento", "em atendimento", os.status);
    confere(Number(chegada?.latitude) === -10.9163 && Number(chegada?.longitude) === -37.1996, "chegada com GPS", chegada?.latitude);
    confere(os.iniciadaEm?.getTime() === horaChegada.getTime(), "início com a hora do celular", os.iniciadaEm);

    // --- responder ----------------------------------------------------------
    console.log("\nResponder o checklist");
    const item = (chave: string) => os.checklist.find((i) => i.chave === chave)!;
    await responderItem(tec, os1.id, item("modulos_quantidade").id, { valor: "10" });
    await recusa(
      responderItem(tec, os1.id, item("inversor_marca").id, { valor: "Marca Inventada" }),
      "valor_invalido",
      "opção fora da lista é recusada",
    );
    await responderItem(tec, os1.id, item("inversor_marca").id, { valor: "Growatt" });
    const serial = `TST ${Date.now().toString(36)}`.toLowerCase();
    await responderItem(tec, os1.id, item("serial_inversor").id, { valor: [serial] });
    await recusa(
      responderItem(intruso, os1.id, item("modulos_modelo").id, { valor: "x" }),
      "sem_permissao",
      "outro técnico não responde",
    );
    const velho = await responderItem(tec, os1.id, item("modulos_quantidade").id, {
      valor: "3",
      respondidoEm: new Date(Date.now() - 86_400_000),
    });
    confere(velho.ignorado, "resposta velha do celular não passa por cima da nova");

    os = await carregarOs(gestao, os1.id);
    confere(item("modulos_quantidade").valor === 10 && item("modulos_quantidade").concluido, "número gravado e item cumprido");
    confere(
      JSON.stringify(item("serial_inversor").valor) === JSON.stringify([serial.toUpperCase().replace(/\s+/g, "")]),
      "serial normalizado (maiúsculo, sem espaço)",
      item("serial_inversor").valor,
    );
    confere(!item("serial_inversor").concluido, "serial sem a foto da etiqueta ainda não está cumprido");
    const anotado = await db.query.serialInstalado.findFirst({
      where: eq(schema.serialInstalado.projetoId, projeto.id),
    });
    confere(anotado?.numeroSerie === serial.toUpperCase().replace(/\s+/g, ""), "serial foi para serial_instalado (liga a usina sozinho)");

    // Responde o resto e "fotografa" (anexo fictício, sem Drive).
    for (const i of os.checklist) {
      if (i.valor === null || i.valor === undefined) {
        const valor =
          i.tipoResposta === "check" || i.tipoResposta === "sim_nao" ? true
          : i.tipoResposta === "numero" ? 1
          : i.tipoResposta === "escolha" ? i.opcoes?.[0]
          : i.tipoResposta === "foto" ? null
          : "Resposta de teste";
        if (i.tipoResposta !== "foto") await responderItem(tec, os1.id, i.id, { valor });
      }
      for (let n = 0; n < Math.max(i.fotosMinimas, i.tipoResposta === "foto" ? 1 : 0); n++) {
        await db.insert(schema.osAnexo).values({
          empresaId: empresa.id,
          ordemServicoId: os1.id,
          categoria: "foto",
          caminho: "teste://sem-arquivo",
          checklistItemId: i.id,
          mime: "image/png",
          capturadoEm: new Date(),
          enviadoPorId: tecnico.id,
        });
      }
      await recalcularItem(db, i.id);
    }
    os = await carregarOs(gestao, os1.id);
    confere(os.checklist.every((i) => i.concluido), "checklist todo cumprido depois das fotos");

    // --- concluir -----------------------------------------------------------
    console.log("\nConcluir");
    await recusa(
      executarAcao(tec, os1.id, { tipo: "concluir", resultado: "resolvido" }),
      "falta_assinatura",
      "instalação não conclui sem a assinatura do cliente",
    );
    await db.insert(schema.osAnexo).values({
      empresaId: empresa.id,
      ordemServicoId: os1.id,
      categoria: "assinatura",
      caminho: "teste://sem-arquivo",
      mime: "image/png",
      capturadoEm: new Date(),
      enviadoPorId: tecnico.id,
    });
    const concluida = await executarAcao(
      tec,
      os1.id,
      { tipo: "concluir", resultado: "resolvido", laudo: "Sistema instalado e gerando.", assinaturaNome: "Maria Teste" },
      { latitude: -10.9163, longitude: -37.1996 },
    );
    os = await carregarOs(gestao, os1.id);
    const projetoDepois = await db.query.projeto.findFirst({
      where: eq(schema.projeto.id, projeto.id),
      with: { etapa: true },
    });
    confere(os.status === "concluida" && os.resultado === "resolvido", "concluída e resolvida");
    confere((os.relatorioToken?.length ?? 0) >= 30, "link do relatório gerado", os.relatorioToken);
    confere(
      projetoDepois?.etapa.slug === "pedido_vistoria",
      `instalação concluída: da Execução o projeto foi para o Pedido de vistoria (agora em "${projetoDepois?.etapa.nome}")`,
    );
    confere(concluida.avisos.some((a) => a.includes("avançou")), "o app é avisado de que o projeto avançou", concluida.avisos);
    confere(os.eventos.some((e) => e.tipo === "esteira" && e.origem === "sistema"), "o avanço fica no histórico da OS");
    const tempo = tempoEmCampo(os.eventos);
    confere(tempo.ms > 1.9 * 3_600_000 && tempo.ms < 2.2 * 3_600_000, "tempo em campo ≈ 2 h, pelo histórico", tempo.ms);
    await recusa(responderItem(tec, os1.id, item("modulos_modelo").id, { valor: "x" }), "os_encerrada", "checklist trava depois de concluída");

    // --- o que o app recebe ----------------------------------------------------
    console.log(String.fromCharCode(10) + "Notas e o que o app recebe");
    const idNota = crypto.randomUUID();
    const escrita = new Date(Date.now() - 30 * 60_000);
    const n1 = await anotar(tec, os1.id, "  Portão pelo lado da padaria.  ", { idCliente: idNota, criadoEm: escrita });
    const n2 = await anotar(tec, os1.id, "Portão pelo lado da padaria.", { idCliente: idNota });
    confere(!n1.repetida && n2.repetida && n1.id === n2.id, "nota reenviada pela fila do app não duplica");
    await recusa(anotar(tec, os1.id, "   "), "validacao", "nota vazia é recusada");
    await recusa(anotar(intruso, os1.id, "x"), "nao_encontrada", "outro técnico não escreve na OS dos outros");
    await anotar(gestao, os1.id, "Cliente pediu para ligar antes.");
    const noFuturo = await anotar(tec, os1.id, "Relógio adiantado.", { criadoEm: new Date(Date.now() + 86_400_000) });
    const gravadaFuturo = await db.query.comentario.findFirst({ where: eq(schema.comentario.id, noFuturo.id) });
    confere((gravadaFuturo?.criadoEm.getTime() ?? Infinity) <= Date.now(), "nota com relógio adiantado não fica no futuro");

    const usuarioApp = (id: string, nome: string, papel: "adm" | "tecnico"): UsuarioApp => ({
      id,
      nome,
      cpf: "",
      email: null,
      papel,
      empresaId: empresa.id,
      empresaNome: empresa.nome,
      deveTrocarSenha: false,
      sessaoId: "teste",
    });
    const noApp = await ordemDoUsuario(usuarioApp(tecnico.id, tecnico.nome, "tecnico"), os1.id);
    confere(noApp?.relatorio?.startsWith("/r/") && noApp.relatorio.length > 30, "app recebe o caminho do relatório", noApp?.relatorio);
    confere(
      noApp?.notas.map((n) => n.texto).join("|") ===
        "Portão pelo lado da padaria.|Cliente pediu para ligar antes.|Relógio adiantado.",
      "app recebe as notas em ordem, com o texto limpo",
      noApp?.notas.map((n) => n.texto),
    );
    confere(noApp?.notas[0].criadoEm === escrita.toISOString(), "nota guarda a hora do celular", noApp?.notas[0].criadoEm);
    confere(noApp?.notas[1].autorId === adm.id, "nota diz quem escreveu");
    confere(
      noApp?.historico[0].tipo === "esteira" || noApp?.historico[0].tipo === "concluida",
      "histórico chega do mais novo para o mais velho",
      noApp?.historico.map((h) => h.tipo),
    );
    const reag = noApp?.historico.find((h) => h.tipo === "reagendada");
    confere(reag?.titulo === "Reagendada" && reag.detalhe?.includes("Chuva"), "histórico com rótulo e motivo, como no site", reag);
    const fotosApp = noApp?.anexos.filter((a) => a.categoria === "foto") ?? [];
    confere(fotosApp.length > 0 && fotosApp.every((a) => a.enviadoPorId === tecnico.id), "anexo diz quem enviou (o app só oferece apagar a própria foto)");
    const lista = await ordensDoUsuario(usuarioApp(tecnico.id, tecnico.nome, "tecnico"));
    const naLista = lista.find((o) => o.id === os1.id);
    confere(naLista?.notas.length === 3 && naLista.historico.length > 3, "lista do app também traz notas e histórico");
    confere(!(await ordemDoUsuario(usuarioApp(outroTecnico.id, outroTecnico.nome, "tecnico"), os1.id)), "outro técnico não recebe a OS");

    // --- relatório ----------------------------------------------------------
    console.log("\nRelatório");
    const png = pngDeTeste();
    const fotos = new Map(os.anexos.map((a) => [a.id, png]));
    const pdf = await renderizarRelatorio(os, fotos);
    confere(pdf.subarray(0, 4).toString() === "%PDF" && pdf.length > 5000, `PDF gerado (${Math.round(pdf.length / 1024)} KB)`);
    const destino = process.argv.indexOf("--pdf");
    if (destino >= 0 && process.argv[destino + 1]) {
      writeFileSync(process.argv[destino + 1], pdf);
      console.log(`      guardado em ${process.argv[destino + 1]}`);
    }

    // --- reabrir, cancelar, não atendida, retorno ---------------------------
    console.log("\nOutros caminhos");
    await recusa(executarAcao(tec, os1.id, { tipo: "reabrir", motivo: "x" }), "sem_permissao", "técnico não reabre");
    await executarAcao(gestao, os1.id, { tipo: "reabrir", motivo: "Cliente pediu revisão" });
    os = await carregarOs(gestao, os1.id);
    confere(os.status === "aberta" && !os.concluidaEm, "reaberta volta para a agendar");
    await executarAcao(gestao, os1.id, { tipo: "cancelar", motivo: "Aberta por engano" });
    confere((await carregarOs(gestao, os1.id)).status === "cancelada", "cancelada");

    const os2 = await criarOs(gestao, {
      clienteId: cliente.id,
      tipo: "corretiva",
      prioridade: "urgente",
      descricao: "Inversor em falha — teste.",
      responsavelId: tecnico.id,
      agendadaPara: new Date(Date.UTC(2026, 9, 3, 14)),
    });
    criados.os.push(os2.id);
    let segunda = await carregarOs(gestao, os2.id);
    confere(segunda.status === "agendada", "abrir já com data nasce agendada");
    confere(segunda.prazoSla !== null, "urgente tem prazo de até 24 h");
    await executarAcao(tec, os2.id, { tipo: "deslocamento" });
    await recusa(executarAcao(tec, os2.id, { tipo: "nao_atendida", motivo: " " }), "validacao", "não atendida pede motivo");
    await executarAcao(tec, os2.id, { tipo: "nao_atendida", motivo: "Cliente ausente" });
    segunda = await carregarOs(gestao, os2.id);
    confere(segunda.status === "aberta" && segunda.agendadaPara === null, "não atendida volta para a fila, sem data");

    await executarAcao(tec, os2.id, { tipo: "iniciar" });
    await recusa(
      executarAcao(tec, os2.id, { tipo: "concluir", resultado: "nao_resolvido" }),
      "checklist_incompleto",
      "nem o 'não resolvido' pula o checklist obrigatório",
    );
    // Cumpre o checklist da corretiva e conclui como não resolvido.
    for (const i of segunda.checklist) {
      if (i.tipoResposta !== "foto") {
        await responderItem(tec, os2.id, i.id, {
          valor: i.tipoResposta === "sim_nao" ? false : i.tipoResposta === "numero" ? 0 : "E-042",
        });
      }
      for (let n = 0; n < Math.max(i.fotosMinimas, i.tipoResposta === "foto" ? 1 : 0); n++) {
        await db.insert(schema.osAnexo).values({
          empresaId: empresa.id,
          ordemServicoId: os2.id,
          categoria: "foto",
          caminho: "teste://sem-arquivo",
          checklistItemId: i.id,
          mime: "image/jpeg",
        });
      }
      await recalcularItem(db, i.id);
    }
    await recusa(
      executarAcao(tec, os2.id, { tipo: "concluir", resultado: "nao_resolvido" }),
      "validacao",
      "'não resolvido' pede laudo",
    );
    await executarAcao(tec, os2.id, { tipo: "concluir", resultado: "nao_resolvido", laudo: "Falta placa de comunicação." });
    const retorno = await abrirRetorno(gestao, os2.id);
    criados.os.push(retorno.id);
    const osRetorno = await carregarOs(gestao, retorno.id);
    confere(osRetorno.osOrigem?.id === os2.id && osRetorno.prioridade === "urgente", "retorno ligado à OS de origem");
    confere(osRetorno.descricao.includes("placa de comunicação"), "retorno leva o que ficou pendente");

    // --- vistoria -----------------------------------------------------------
    console.log(String.fromCharCode(10) + "Vistoria");
    const etapaVistoria = await db.query.etapa.findFirst({
      where: and(eq(schema.etapa.empresaId, empresa.id), eq(schema.etapa.slug, "vistoria_tecnica")),
    });
    if (etapaVistoria) {
      await db
        .update(schema.projeto)
        .set({ etapaId: etapaVistoria.id })
        .where(eq(schema.projeto.id, projeto.id));
      const vist = await criarOs(gestao, {
        clienteId: cliente.id,
        projetoId: projeto.id,
        tipo: "vistoria",
        prioridade: "normal",
        descricao: "Vistoria para 10 módulos — teste.",
        responsavelId: tecnico.id,
      });
      criados.os.push(vist.id);
      let v = await carregarOs(gestao, vist.id);
      confere(v.checklist.length >= 15, "vistoria nasce com o roteiro completo", v.checklist.length);

      // Onde o cliente fica, para a pergunta "Chegou no cliente?" e para a Rota (a venda ainda não tem usina).
      const lugarNoApp = async (quem: { id: string; nome: string }, ordemId: string, papel: "adm" | "tecnico" = "tecnico") => {
        const p = (await ordemDoUsuario(usuarioApp(quem.id, quem.nome, papel), ordemId))?.visitaAnterior;
        return p ? `${p.latitude},${p.longitude}${p.valeParaRota ? " com prova" : ""}` : p;
      };
      const marcar = (ordemId: string, status: "cancelada" | "concluida") =>
        db.update(schema.ordemServico).set({ status }).where(eq(schema.ordemServico.id, ordemId));
      let lugar = await lugarNoApp(tecnico, vist.id);
      confere(lugar === null, "a OS cancelada da mesma venda não ensina o lugar: pode ter sido teste, ou endereço errado", lugar);
      await marcar(os1.id, "concluida");
      lugar = await lugarNoApp(tecnico, vist.id);
      confere(lugar === "-10.9163,-37.1996", "concluída, o app recebe o lugar do 'Cheguei' dela", lugar);
      await executarAcao(tec, vist.id, { tipo: "iniciar" }, { latitude: -10.68, longitude: -37.42 });
      lugar = await lugarNoApp(tecnico, vist.id);
      confere(lugar === "-10.68,-37.42", "depois do 'Cheguei' vale o lugar desta visita, ainda sem prova para a Rota", lugar);

      // Observação obrigatória: aterramento pede sempre, com foto ou sem.
      const aterra = v.checklist.find((i) => i.chave === "aterramento")!;
      confere(aterra.exigeObservacao === "sempre", "aterramento nasce pedindo observação sempre");
      confere(v.checklist.find((i) => i.chave === "ampliacao")?.tipoResposta === "sim_nao", "aumento de consumo é sim ou não");
      confere(v.checklist.find((i) => i.chave === "inversor_local")?.aceitaVideo === true, "o local do inversor aceita vídeo");
      await responderItem(tec, vist.id, aterra.id, { valor: "Não existe" });
      await db.insert(schema.osAnexo).values({
        empresaId: empresa.id,
        ordemServicoId: vist.id,
        categoria: "foto",
        caminho: "teste://sem-arquivo",
        checklistItemId: aterra.id,
        mime: "image/jpeg",
      });
      await recalcularItem(db, aterra.id);
      v = await carregarOs(gestao, vist.id);
      confere(!v.checklist.find((i) => i.id === aterra.id)!.concluido, "aterramento com foto e sem observação não está cumprido");
      await responderItem(tec, vist.id, aterra.id, { valor: "Não existe", observacao: "Sem haste no poste." });
      v = await carregarOs(gestao, vist.id);
      confere(v.checklist.find((i) => i.id === aterra.id)!.concluido, "aterramento com foto e observação está cumprido");

      // Sem foto, a explicação vale: a UC sem a foto da conta, com o porquê.
      const uc = v.checklist.find((i) => i.chave === "uc_numero")!;
      await responderItem(tec, vist.id, uc.id, { valor: "123456" });
      v = await carregarOs(gestao, vist.id);
      confere(!v.checklist.find((i) => i.id === uc.id)!.concluido, "UC sem foto e sem observação não está cumprida");
      await responderItem(tec, vist.id, uc.id, { valor: "123456", observacao: "Cliente sem a conta de luz em casa." });
      v = await carregarOs(gestao, vist.id);
      confere(v.checklist.find((i) => i.id === uc.id)!.concluido, "UC sem foto, com observação, está cumprida");

      // "Agendar": item que não permite não aceita; os que permitem ficam para a visita de volta.
      const fachada = v.checklist.find((i) => i.chave === "fachada")!;
      await recusa(
        responderItem(tec, vist.id, fachada.id, { valor: null, agendar: true }),
        "validacao",
        "item que não permite 'agendar' recusa",
      );
      const ficam = ["cabo_caminho", "sombra", "area_util"];
      for (const chave of ficam) {
        const alvo = v.checklist.find((i) => i.chave === chave)!;
        await responderItem(tec, vist.id, alvo.id, { valor: null, agendar: true });
      }
      v = await carregarOs(gestao, vist.id);
      confere(
        ficam.every((chave) => v.checklist.find((i) => i.chave === chave)!.concluido),
        "os itens deixados para a visita de volta contam como cumpridos",
      );

      // O mesmo botão pelo site: desfazer volta a cobrar o item; refazer, a contar como feito.
      const area = v.checklist.find((i) => i.chave === "area_util")!;
      await marcarVisitaDeVolta(gestao, vist.id, area.id, false);
      v = await carregarOs(gestao, vist.id);
      const areaDepois = v.checklist.find((i) => i.id === area.id)!;
      confere(!areaDepois.agendar && !areaDepois.concluido, "pelo site, desfazer o 'deixar para depois' volta a cobrar o item");
      await marcarVisitaDeVolta(gestao, vist.id, area.id, true);
      v = await carregarOs(gestao, vist.id);
      confere(v.checklist.find((i) => i.id === area.id)!.concluido, "pelo site, deixar para depois conta como cumprido");
      await recusa(
        marcarVisitaDeVolta(gestao, vist.id, fachada.id, true),
        "validacao",
        "pelo site, item que não permite também recusa",
      );

      for (const i of v.checklist) {
        if (ficam.includes(i.chave ?? "")) continue;
        const valor =
          i.tipoResposta === "sim_nao" ? false
          : i.tipoResposta === "numero" ? (i.chave === "disjuntor_amperagem" ? 40 : 3)
          : i.tipoResposta === "escolha" ? (i.chave === "cabo_bitola" ? "6 mm²" : i.opcoes?.[0])
          : i.tipoResposta === "multipla" ? [i.opcoes?.[0]]
          : i.tipoResposta === "foto" ? null
          : i.chave === "uc_numero" ? "123456"
          : i.chave === "titular_nome" ? "Maria de Teste"
          : "Resposta de teste";
        if (i.tipoResposta !== "foto") {
          await responderItem(tec, vist.id, i.id, {
            valor,
            observacao: i.exigeObservacao === "nao" ? undefined : "Observação de teste.",
          });
        } else if (i.exigeObservacao !== "nao") {
          await responderItem(tec, vist.id, i.id, { valor: null, observacao: "Observação de teste." });
        }
        for (let n = 0; n < Math.max(i.fotosMinimas, i.tipoResposta === "foto" ? 1 : 0); n++) {
          await db.insert(schema.osAnexo).values({
            empresaId: empresa.id,
            ordemServicoId: vist.id,
            categoria: "foto",
            caminho: "teste://sem-arquivo",
            checklistItemId: i.id,
            mime: "image/jpeg",
          });
        }
        await recalcularItem(db, i.id);
      }
      const diaDaVolta = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
      const rv = await executarAcao(tec, vist.id, {
        tipo: "concluir",
        resultado: "resolvido",
        laudo: "Padrão com disjuntor de 40 A e cabo de 6 mm².",
        agendamento: { responsavelId: outroTecnico.id, dia: diaDaVolta },
      });
      v = await carregarOs(gestao, vist.id);
      const volta = await db.query.ordemServico.findFirst({
        where: eq(schema.ordemServico.osOrigemId, vist.id),
        with: { checklist: true },
      });
      confere(Boolean(volta), "a conclusão abriu a visita de volta", rv.avisos);
      if (volta) {
        criados.os.push(volta.id);
        confere(volta.responsavelId === outroTecnico.id, "a visita de volta vai para o técnico escolhido");
        confere(volta.status === "agendada" && volta.agendadaPara !== null, "a visita de volta nasce agendada no dia escolhido");
        confere(
          volta.checklist.length === ficam.length && volta.checklist.every((i) => ficam.includes(i.chave ?? "")),
          "a visita de volta leva só os itens que ficaram",
          volta.checklist.map((i) => i.chave),
        );
        confere(volta.descricao.includes("Visita de volta") && volta.descricao.includes("Sombra"), "a descrição lista o que medir");

        lugar = await lugarNoApp(outroTecnico, volta.id);
        confere(lugar === "-10.68,-37.42", "quem volta, mesmo sem nunca ter ido, recebe o lugar da visita mais nova", lugar);
        confere((await lugarNoApp(adm, volta.id, "adm")) === lugar, "a gestão que abre a OS no app vê o mesmo lugar");
        const fotoEm = (latitude: string, longitude: string) => ({
          empresaId: empresa.id,
          ordemServicoId: vist.id,
          caminho: "teste://sem-arquivo",
          mime: "image/jpeg",
          latitude,
          longitude,
        });
        const rotaNoSite = async (ordemId: string) => {
          const os = await carregarOs(gestao, ordemId);
          return destinoDaOs(os.cliente, os.usina, (await lugaresPelaVisitaAnterior(empresa.id, [os])).get(os.id));
        };
        const peloEndereco = await rotaNoSite(volta.id);
        confere(peloEndereco?.endsWith("Brasil"), "sem foto na visita, a Rota do site vai pelo endereço", peloEndereco);
        const [noLugar] = await db.insert(schema.osAnexo).values(fotoEm("-10.6801000", "-37.4201000")).returning({ id: schema.osAnexo.id });
        lugar = await lugarNoApp(outroTecnico, volta.id);
        confere(lugar?.endsWith("com prova"), "'Cheguei' e foto no mesmo lugar: o app pode usar na Rota", lugar);
        confere(lugar?.startsWith((await rotaNoSite(volta.id)) ?? "?"), "a Rota do site e a do app vão ao mesmo lugar", lugar);
        confere((await rotaNoSite(vist.id)) === peloEndereco, "OS encerrada não tem para onde ir: a Rota segue pelo endereço");
        await marcar(vist.id, "cancelada");
        lugar = await lugarNoApp(outroTecnico, volta.id);
        confere(lugar === "-10.9163,-37.1996", "cancelada a visita com foto, vale o lugar da outra", lugar);
        confere((await rotaNoSite(volta.id)) === peloEndereco, "que não tem prova: a Rota volta para o endereço");
        await marcar(vist.id, "concluida");
        await marcar(os1.id, "cancelada");
        await db.delete(schema.osAnexo).where(eq(schema.osAnexo.id, noLugar.id));
        await db.insert(schema.osAnexo).values([0, 1].map(() => fotoEm("-10.7000000", "-37.4500000")));
        const daLista = (await ordensDoUsuario(usuarioApp(outroTecnico.id, outroTecnico.nome, "tecnico"))).find((o) => o.id === volta.id);
        confere(
          daLista?.visitaAnterior?.latitude === -10.7 && !daLista.visitaAnterior.valeParaRota,
          "as fotos corrigem o 'Cheguei' tocado longe, e a lista leva o lugar, sem prova para a Rota",
          daLista?.visitaAnterior,
        );
        confere((await rotaNoSite(volta.id)) === peloEndereco, "fotos longe do 'Cheguei': a Rota do site vai pelo endereço");

        const [usina] = await db
          .insert(schema.usina)
          .values({ empresaId: empresa.id, clienteId: cliente.id, nome: `Usina ${marca}`, latitude: "-10.7100000", longitude: "-37.4600000" })
          .returning({ id: schema.usina.id });
        criados.usina = usina.id;
        await db.update(schema.ordemServico).set({ usinaId: usina.id }).where(eq(schema.ordemServico.id, volta.id));
        confere((await lugarNoApp(outroTecnico, volta.id)) === null, "usina com coordenada: vale a dela, e o lugar da visita não vai");
        await db.update(schema.usina).set({ latitude: "0", longitude: "0" }).where(eq(schema.usina.id, usina.id));
        lugar = await lugarNoApp(outroTecnico, volta.id);
        confere(lugar === "-10.7,-37.45", "usina com coordenada zerada pelo portal: vale o lugar da visita", lugar);

        // A vistoria foi antes de a usina existir: é a venda que diz de qual usina ela era.
        await db.update(schema.projeto).set({ usinaId: usina.id }).where(eq(schema.projeto.id, projeto.id));
        await db.update(schema.ordemServico).set({ projetoId: null }).where(eq(schema.ordemServico.id, volta.id));
        const [noSitio] = await db
          .insert(schema.osEvento)
          .values({ empresaId: empresa.id, ordemServicoId: os2.id, tipo: "iniciada", latitude: "-10.3000000", longitude: "-37.9000000" })
          .returning({ id: schema.osEvento.id });
        lugar = await lugarNoApp(outroTecnico, volta.id);
        confere(lugar === "-10.7,-37.45", "a vistoria da venda vale para a usina que nasceu dela, mesmo com visita mais nova sem usina", lugar);
        await db.update(schema.ordemServico).set({ usinaId: null, projetoId: projeto.id }).where(eq(schema.ordemServico.id, volta.id));
        await db.update(schema.ordemServico).set({ usinaId: usina.id }).where(eq(schema.ordemServico.id, os2.id));
        lugar = await lugarNoApp(outroTecnico, volta.id);
        confere(lugar === "-10.3,-37.9", "OS sem usina usa a da venda: a visita mais nova à mesma usina vale", lugar);
        await db.delete(schema.osEvento).where(eq(schema.osEvento.id, noSitio.id));
        await db.update(schema.ordemServico).set({ usinaId: null }).where(eq(schema.ordemServico.id, os2.id));
        await db.update(schema.projeto).set({ usinaId: null }).where(eq(schema.projeto.id, projeto.id));
      }
      await recusa(
        agendarVisitaDeVolta(tec, vist.id, { responsavelId: outroTecnico.id }),
        "sem_permissao",
        "depois de concluída, só a gestão agenda a visita de volta",
      );
      await recusa(
        agendarVisitaDeVolta(gestao, vist.id, { responsavelId: outroTecnico.id }),
        "validacao",
        "a visita de volta não abre duas vezes",
      );
      const projVist = await db.query.projeto.findFirst({
        where: eq(schema.projeto.id, projeto.id),
        with: { etapa: true },
      });
      confere(v.status === "concluida", "vistoria concluída sem assinatura (o modelo não exige)");
      confere(projVist?.vistoriaEm && projVist.vistoriaPorId === tecnico.id, "data e autor da vistoria gravados no projeto");
      confere(projVist?.etapa.slug !== "vistoria_tecnica", `projeto saiu da vistoria (agora em "${projVist?.etapa.nome}")`, rv.avisos);
      const lida = await vistoriaDoProjeto(empresa.id, projeto.id);
      const disjuntor = lida?.checklist.find((i) => i.chave === "disjuntor_amperagem");
      confere(disjuntor?.valor === 40, "o engenheiro lê na tela do projeto o disjuntor que a vistoria viu (40 A)");

      // O que a vistoria respondeu vai sozinho para o projeto e para o cadastro (só em campo vazio).
      const aproveitado = await db.query.projeto.findFirst({ where: eq(schema.projeto.id, projeto.id) });
      confere(aproveitado?.telhadoTipo === "Cerâmica", "o telhado respondido na vistoria foi para o projeto", aproveitado?.telhadoTipo);
      const ucsDoCliente = await db
        .select()
        .from(schema.unidadeConsumidora)
        .where(eq(schema.unidadeConsumidora.clienteId, cliente.id));
      confere(
        ucsDoCliente.length === 1 && ucsDoCliente[0].numeroInstalacao === "123456" && ucsDoCliente[0].titular === "Maria de Teste",
        "a UC e o titular respondidos na vistoria entraram no cadastro do cliente",
        ucsDoCliente.map((u) => `${u.numeroInstalacao}/${u.titular}`),
      );
      // Os dados técnicos: a vistoria original traz quase tudo; a área útil ficou para a visita de volta.
      const antes = (await dadosTecnicosDosProjetos(empresa.id, [projeto.id])).get(projeto.id);
      confere(
        antes?.concluida === true && antes.dados.disjuntorA === 40 && antes.dados.bitola === "6 mm²",
        "dados técnicos: disjuntor e bitola respondidos na vistoria",
        antes?.dados,
      );
      confere(
        JSON.stringify(faltaParaOProjeto(antes!.dados)) === JSON.stringify(["área útil do telhado"]),
        "dados técnicos: falta só a área útil, que ficou para a visita de volta",
        faltaParaOProjeto(antes!.dados),
      );
      // A visita de volta responde a área útil: soma à vistoria original, sem apagar o que ela trouxe.
      const areaDaVolta = volta?.checklist.find((i) => i.chave === "area_util");
      if (areaDaVolta) {
        await db.update(schema.osChecklistItem).set({ valor: 55 }).where(eq(schema.osChecklistItem.id, areaDaVolta.id));
        const depois = (await dadosTecnicosDosProjetos(empresa.id, [projeto.id])).get(projeto.id);
        confere(
          depois?.dados.areaUtilM2 === 55 && depois.dados.disjuntorA === 40 && faltaParaOProjeto(depois.dados).length === 0,
          "dados técnicos: a visita de volta completa a vistoria sem apagar o que ela trouxe",
          depois?.dados,
        );
      }
      await db.update(schema.projeto).set({ telhadoTipo: "Metálico" }).where(eq(schema.projeto.id, projeto.id));
      await db.update(schema.unidadeConsumidora).set({ titular: "Corrigido à mão" }).where(eq(schema.unidadeConsumidora.clienteId, cliente.id));
      const de_novo = await aproveitarVistoria(empresa.id, projeto.id);
      const depoisDeNovo = await db.query.projeto.findFirst({ where: eq(schema.projeto.id, projeto.id) });
      const ucDepois = await db.query.unidadeConsumidora.findFirst({ where: eq(schema.unidadeConsumidora.clienteId, cliente.id) });
      confere(
        depoisDeNovo?.telhadoTipo === "Metálico" && ucDepois?.titular === "Corrigido à mão" && !de_novo.telhado && de_novo.uc === null,
        "aproveitar de novo não sobrescreve o que foi corrigido à mão",
      );
    } else {
      confere(false, 'a esteira não tem a etapa "vistoria_tecnica"');
    }

    // --- consultas ----------------------------------------------------------
    console.log("\nConsultas");
    const achadas = await listarOs(gestao, { busca: "sao cristovao", aba: "todas" });
    confere(achadas.some((o) => o.id === os1.id), "busca sem acento acha pela cidade");
    const porNumero = await listarOs(gestao, { busca: `#${String(retorno.numero).padStart(4, "0")}` });
    confere(porNumero.length === 1 && porNumero[0].id === retorno.id, "busca pelo número com cerquilha e zeros");
    const doTecnico = await listarOs(tec, {});
    confere(doTecnico.every((o) => o.responsavel?.id === tecnico.id), "técnico só lista as dele");
    const contagem = await contarPorStatus(gestao);
    confere((contagem.cancelada ?? 0) >= 1, "contagem por situação");
  } finally {
    // --- limpeza ------------------------------------------------------------
    if (criados.os.length) {
      await db.delete(schema.comentario).where(inArray(schema.comentario.entidadeId, criados.os));
      await db.update(schema.ordemServico).set({ osOrigemId: null }).where(inArray(schema.ordemServico.id, criados.os));
      await db.delete(schema.ordemServico).where(inArray(schema.ordemServico.id, criados.os));
    }
    if (criados.projeto) {
      await db.delete(schema.projetoEvento).where(eq(schema.projetoEvento.projetoId, criados.projeto));
      await db.delete(schema.projeto).where(eq(schema.projeto.id, criados.projeto));
    }
    if (criados.usina) await db.delete(schema.usina).where(eq(schema.usina.id, criados.usina));
    if (criados.cliente) {
      // A UC que a vistoria cadastrou segura o cliente (chave estrangeira): sai antes.
      await db.delete(schema.unidadeConsumidora).where(eq(schema.unidadeConsumidora.clienteId, criados.cliente));
      await db.delete(schema.cliente).where(eq(schema.cliente.id, criados.cliente));
    }
    if (criados.usuarios.length) await db.delete(schema.usuario).where(inArray(schema.usuario.id, criados.usuarios));
    console.log("\n(dados de teste apagados)");
  }

  console.log(`\n${total - falhas} de ${total} conferências passaram.`);
  process.exit(falhas ? 1 : 0);
}

main().catch((e) => {
  console.error("Falhou:", e);
  process.exit(1);
});
