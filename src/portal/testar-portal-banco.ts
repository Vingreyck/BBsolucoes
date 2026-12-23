import "dotenv/config";

import { and, asc, eq, isNull, like } from "drizzle-orm";

import { db, schema } from "@/db";
import { aceitarDocumento, devolverDocumento } from "@/documentos/devolver";
import { filaDeCobranca } from "@/documentos/fila-cobranca";
import { receberDocumento } from "@/documentos/receber";
import { situacaoDosDocumentos } from "@/projeto/automatico";
import { moverNaEsteira } from "@/projeto/esteira";

import {
  abrirPortal,
  anotarVisita,
  completarCadastro,
  garantirPortais,
  montarAcompanhamento,
  receberDoCliente,
  trocarPortal,
} from "./portal";
import { jpeg } from "./testar-portal";

/**
 * O acompanhamento do cliente contra o banco de verdade:
 *
 *   npm run testar:portal
 *
 * Cria uma empresa só dele, com a esteira e os documentos exigidos, e faz o
 * caminho inteiro pelo lado do cliente: abrir o link, mandar os documentos, ver
 * a esteira andar, o escritório conferir o contrato, ter um devolvido e mandar
 * de novo. O Google Drive é de mentira, na memória: nada sai pela rede. Apaga
 * tudo no fim.
 */

let falhas = 0;
let total = 0;
function igual(obtido: unknown, esperado: unknown, descricao: string) {
  total++;
  const ok = JSON.stringify(obtido) === JSON.stringify(esperado);
  if (!ok) falhas++;
  console.log(ok ? `  ok  ${descricao}` : `  FALHOU  ${descricao}: esperava ${JSON.stringify(esperado)}, veio ${JSON.stringify(obtido)}`);
}

// ------------------------------------------------------- o Drive de mentira

interface Item {
  id: string;
  nome: string;
  pai: string;
  pasta: boolean;
  bytes: number;
  lixeira: boolean;
}

const drive = {
  itens: [] as Item[],
  /** Quantos envios ainda dão certo antes de o Drive cair. */
  aguenta: Infinity,
  arquivos: () => drive.itens.filter((i) => !i.pasta && !i.lixeira).map((i) => i.nome).sort(),
};

function ligarDriveDeMentira(): void {
  Object.assign(process.env, {
    GOOGLE_CLIENT_ID: "teste",
    GOOGLE_CLIENT_SECRET: "teste",
    GOOGLE_REFRESH_TOKEN: "teste",
    GOOGLE_DRIVE_RAIZ: "raiz",
  });
  const novo = (nome: string, pai: string, pasta: boolean, bytes = 0) => {
    const item = { id: `falso-${drive.itens.length + 1}`.padEnd(16, "x"), nome, pai, pasta, bytes, lixeira: false };
    drive.itens.push(item);
    return item;
  };
  globalThis.fetch = (async (alvo: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(alvo instanceof Request ? alvo.url : alvo));
    if (url.hostname === "oauth2.googleapis.com") return Response.json({ access_token: "falso", expires_in: 3600 });
    if (url.hostname !== "www.googleapis.com") throw new Error(`o teste não sai para a rede: ${url.hostname}`);
    const metodo = init.method ?? "GET";
    // A demora da rede: sem ela, dois pedidos juntos nunca se cruzariam aqui.
    await new Promise((pronto) => setTimeout(pronto, 25));

    if (url.pathname.startsWith("/upload/")) {
      if (drive.aguenta-- <= 0) return new Response("fora do ar", { status: 503 });
      const corpo = Buffer.from(init.body as Uint8Array);
      const meta = JSON.parse(corpo.toString("latin1").match(/\{.*?\]\}/s)![0]) as { name: string; parents: string[] };
      const item = novo(meta.name, meta.parents[0], false, corpo.byteLength);
      return Response.json({ id: item.id, name: item.nome, mimeType: "x", webViewLink: `https://drive.google.com/file/d/${item.id}/view` });
    }
    if (metodo === "GET") {
      const [, nome, pai] = url.searchParams.get("q")!.match(/name = '(.*?)' and '(.*?)' in parents/)!;
      return Response.json({ files: drive.itens.filter((i) => i.pasta && i.nome === nome && i.pai === pai).map((i) => ({ id: i.id, name: i.nome, mimeType: "pasta" })) });
    }
    if (metodo === "POST") {
      const { name, parents } = JSON.parse(String(init.body)) as { name: string; parents: string[] };
      return Response.json({ id: novo(name, parents[0], true).id });
    }
    if (metodo === "PATCH") {
      const item = drive.itens.find((i) => url.pathname.endsWith(i.id));
      if (item) item.lixeira = true;
      return Response.json({});
    }
    throw new Error(`o Drive de mentira não sabe responder ${metodo} ${url.pathname}`);
  }) as typeof fetch;
}

// ------------------------------------------------------- arquivos de exemplo

const foto = () => new File([jpeg(1200, 1600)], "IMG_0001.jpg", { type: "image/jpeg" });
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const print = () => new File([PNG], "print.png", { type: "image/png" });
/** O começo de um PNG e lixo depois: a biblioteca do PDF travava nele. */
const printRuim = () => new File([PNG.subarray(0, 41), "isto não é imagem".repeat(9)], "print.png", { type: "image/png" });
const pdf = () => new File(["%PDF-1.4\n% papel de teste\n"], "papel.pdf", { type: "application/pdf" });
/** Um HTML dizendo que é PDF. */
const falso = () => new File(["<html><script>alert(1)</script></html>"], "papel.pdf", { type: "application/pdf" });

const ETAPAS = [
  ["lead", "Lead", 10, "vendedor"],
  ["documentacao", "Documentação do cliente", 60, "vendedor"],
  ["contrato", "Contrato e procuração", 70, "adm"],
  ["projeto", "Projeto elétrico", 80, "engenheiro"],
  ["aprovacao_concessionaria", "Aprovação da concessionária", 90, "engenheiro"],
  ["pos_venda", "Pós-venda", 130, "adm"],
] as const;

async function main() {
  ligarDriveDeMentira();
  // Os caminhos em que o Drive falha escrevem no log: aqui é esperado.
  const reclamou: string[] = [];
  console.error = (...a: unknown[]) => void reclamou.push(a.map(String).join(" "));

  const marca = `teste-portal-${Date.now()}`;
  const [empresa, outra] = await db
    .insert(schema.empresa)
    .values([{ nome: `Empresa ${marca} (pode apagar)` }, { nome: `Outra ${marca} (pode apagar)` }])
    .returning({ id: schema.empresa.id, nome: schema.empresa.nome });

  try {
    const [adm, vendedor] = await db
      .insert(schema.usuario)
      .values([
        { empresaId: empresa.id, papel: "adm" as const, nome: "Adm Um", email: `${marca}-0@teste.invalid`, senhaHash: "x", telefone: "(79) 98888-0001", aprovadoEm: new Date() },
        { empresaId: empresa.id, papel: "vendedor" as const, nome: "Vera Vendas", email: `${marca}-1@teste.invalid`, senhaHash: "x", aprovadoEm: new Date() },
      ])
      .returning({ id: schema.usuario.id });
    const etapas = await db
      .insert(schema.etapa)
      .values(ETAPAS.map(([slug, nome, ordem, papel]) => ({ empresaId: empresa.id, slug, nome, ordem, papelResponsavel: papel, terminal: slug === "pos_venda" })))
      .returning({ id: schema.etapa.id, slug: schema.etapa.slug });
    const etapa = Object.fromEntries(etapas.map((e) => [e.slug, e.id]));
    await db.insert(schema.exigenciaDocumento).values([
      { empresaId: empresa.id, tipo: "uc_geradora", etapaId: etapa.documentacao },
      { empresaId: empresa.id, tipo: "documento_pessoal", etapaId: etapa.documentacao },
      { empresaId: empresa.id, tipo: "procuracao", etapaId: etapa.contrato, obrigatorio: false, exigeAssinatura: true },
      { empresaId: empresa.id, tipo: "contrato", etapaId: etapa.contrato, exigeAssinatura: true },
      { empresaId: empresa.id, tipo: "recibo", etapaId: etapa.contrato },
      { empresaId: empresa.id, tipo: "art", etapaId: etapa.projeto },
    ]);
    const [ana, repetida, daOutra] = await db
      .insert(schema.cliente)
      .values([
        { empresaId: empresa.id, tipo: "pf" as const, nome: "ANA D'ÁVILA LIMA", cidade: "Aracaju", uf: "SE", logradouro: "Rua que já estava" },
        { empresaId: empresa.id, tipo: "pf" as const, nome: "Bia Souza", cpfCnpj: "52998224725", cidade: "Aracaju", uf: "SE" },
        { empresaId: outra.id, tipo: "pf" as const, nome: "Cliente de Outra", cidade: "Aracaju", uf: "SE" },
      ])
      .returning({ id: schema.cliente.id });
    const criarProjeto = async (clienteId: string, titulo: string, slug: string, extra: Partial<typeof schema.projeto.$inferInsert> = {}) => {
      const [p] = await db
        .insert(schema.projeto)
        .values({ empresaId: empresa.id, clienteId, titulo, etapaId: etapa[slug], responsavelId: vendedor.id, ...extra })
        .returning({ id: schema.projeto.id });
      return p.id;
    };
    const projeto = await criarProjeto(ana.id, "Sistema da Ana", "lead", { potenciaKwp: "5.40", moduloQtd: 10 });
    await moverNaEsteira({ empresaId: empresa.id, projetoId: projeto, direcao: "avancar", usuarioId: adm.id, deEtapaId: etapa.lead });

    const token = (await garantirPortais(empresa.id, [projeto], adm.id)).get(projeto)!.token;
    /** A página como o cliente a vê agora. */
    const abrir = async (t = token) => (await abrirPortal(t))!;
    const pagina = async (t = token) => montarAcompanhamento(await abrir(t));
    const pedindo = async () => (await pagina()).pedidos.map((p) => p.tipo);
    const etapaAtual = async (id = projeto) =>
      (await db.query.projeto.findFirst({ where: eq(schema.projeto.id, id), with: { etapa: { columns: { slug: true } } } }))!.etapa.slug;
    const documentos = (tipo: (typeof schema.tipoDocumento.enumValues)[number], id = projeto) =>
      db.query.documento.findMany({ where: and(eq(schema.documento.projetoId, id), eq(schema.documento.tipo, tipo)), orderBy: asc(schema.documento.versao) });
    const avisosDe = async (usuarioId: string, chave: string) =>
      (await db.query.aviso.findMany({ where: and(eq(schema.aviso.usuarioId, usuarioId), like(schema.aviso.chave, `${chave}%`)), columns: { titulo: true, texto: true, pushApos: true } }));
    const passosDados = async (id = projeto) =>
      (await db.query.projetoEvento.findMany({ where: eq(schema.projetoEvento.projetoId, id), columns: { observacao: true }, orderBy: asc(schema.projetoEvento.ocorridoEm) })).map((e) => e.observacao);

    console.log("\nO link");
    const juntos = await Promise.all([1, 2, 3].map(() => garantirPortais(empresa.id, [projeto], adm.id)));
    igual(juntos.every((m) => m.get(projeto)?.token === token), true, "pedir de novo, ou três ao mesmo tempo, devolve o mesmo link");
    igual((await garantirPortais(outra.id, [projeto], null)).size, 0, "outra empresa não ganha link de um projeto que não é dela");
    igual([await abrirPortal("curto"), await abrirPortal("x".repeat(32)), await abrirPortal("' or 1=1 --aaaaaaaaaaaa")], [null, null, null], "chave que não existe não abre nada");
    await anotarVisita(projeto, "WhatsApp/2.24 A");
    await anotarVisita(projeto, "Mozilla/5.0 (iPhone)");
    await anotarVisita(projeto, "Mozilla/5.0 (iPhone)");
    igual((await abrir()).visitas, 1, "a prévia do WhatsApp não conta, e recarregar a página é a mesma visita");

    console.log("\nA página");
    let tela = await pagina();
    igual(tela.cliente, "Ana", "chama pelo primeiro nome");
    igual(tela.sistema, "Sistema de 5,4 kWp · 10 placas", "o sistema em palavras");
    igual([tela.topo.titulo, tela.topo.suaVez], ["Falta a sua parte", true], "é a vez do cliente");
    igual(tela.pedidos.map((p) => p.tipo), ["uc_geradora", "documento_pessoal"], "pede os documentos desta etapa, e não a ART, que é da equipe");
    igual(tela.dados.faltam, ["cpf", "cep", "endereco"], "pede os dados que faltam para o contrato");
    igual(tela.outros.some((o) => o.tipo === "contrato"), false, "não oferece mandar contrato antes de a empresa mandar o dela");
    igual(tela.whatsapp?.quem, "Adm", "a vendedora não tem telefone no cadastro: o contato é o administrador");
    igual(/52998224725|Rua que já estava|9888|cpf/i.test(JSON.stringify({ ...tela, whatsapp: null, dados: null })), false, "a página não carrega CPF, endereço nem telefone");

    console.log("\nO que não entra");
    const envio = async (tipo: string, ...arquivos: File[]) => receberDoCliente(await abrir(), tipo, arquivos);
    igual(await envio("uc_geradora"), "vazio", "sem arquivo");
    igual(await envio("uc_geradora", new File([], "nada.pdf")), "vazio", "arquivo de zero bytes");
    igual(await envio("uc_geradora", falso()), "formato", "página da internet dizendo que é PDF");
    igual(await envio("contrato", pdf()), "tipo", "contrato que ninguém mandou para assinar");
    igual(await envio("art", pdf()), "tipo", "documento que não é do cliente");
    igual(await envio("uc_geradora", ...Array.from({ length: 13 }, foto)), "muitos", "treze de uma vez");
    igual(await envio("uc_geradora", new File([new Uint8Array(20 * 1024 * 1024 + 1)], "a.pdf")), "grande", "acima de 20 MB");
    igual([(await documentos("uc_geradora")).length, drive.arquivos().length], [0, 0], "nada disso foi guardado");

    console.log("\nO documento que chega");
    igual(await envio("uc_geradora", foto()), "ok", "uma foto da conta de luz");
    const [conta] = await documentos("uc_geradora");
    igual([conta.nomeArquivo, conta.enviadoPeloCliente, conta.criadoPor, conta.status, conta.versao], ["UC GERADORA - ANA D'AVILA LIMA.jpg", true, null, "indefinido", 1], "no dossiê, marcado que veio do cliente");
    const pastas = drive.itens.filter((i) => i.pasta).map((i) => i.nome);
    igual(pastas, [`CLIENTES ${new Date().getFullYear()}`, "ANA D'AVILA LIMA"], "na pasta dele no Drive");
    igual(await etapaAtual(), "documentacao", "ainda falta o documento do titular: não anda");
    igual(await envio("documento_pessoal", foto(), foto()), "ok", "frente e verso do documento, duas fotos");
    igual((await documentos("documento_pessoal")).map((d) => d.nomeArquivo), ["DOCUMENTO - ANA D'AVILA LIMA.pdf"], "viram um PDF só");
    igual(await etapaAtual(), "contrato", "com tudo na pasta, a esteira andou sozinha");
    igual((await passosDados()).at(-1), "Automático: os documentos exigidos até aqui estão na pasta.", "e o histórico diz por quê");
    const chegou = await avisosDe(vendedor.id, "portal-doc:");
    igual(chegou.length, 1, "um aviso só para quem cuida da venda, mesmo com dois envios");
    igual(chegou[0].texto?.includes("Conta de luz, Documento do titular"), true, "com tudo o que chegou hoje");
    igual((await avisosDe(adm.id, "portal-doc:")).length, 0, "o administrador não recebe por conta de luz");
    tela = await pagina();
    igual(tela.recebidos.map((r) => [r.tipo, Boolean(r.quando)]), [["uc_geradora", true], ["documento_pessoal", true]], "a página mostra o que já chegou");
    igual([tela.topo.titulo, tela.pedidos.length, tela.contrato], ["Falta a sua parte", 0, null], "sem contrato mandado, só faltam os dados do cadastro");

    console.log("\nOs dados que faltam");
    const dados = { documento: "", cep: "", logradouro: "", numero: "", complemento: "", bairro: "" };
    const completar = async (d: Partial<typeof dados>) => completarCadastro(await abrir(), { ...dados, ...d });
    igual(await completar({ documento: "111.111.111-11", cep: "49000-000", numero: "10", bairro: "Centro" }), "cpf", "CPF que não existe");
    igual(await completar({ documento: "111.444.777-35", cep: "490", numero: "10", bairro: "Centro" }), "cep", "CEP pela metade");
    igual(await completar({ documento: "111.444.777-35", cep: "49000-000", numero: "10" }), "endereco", "sem o bairro");
    igual(await completar({ documento: "529.982.247-25", cep: "49000-000", numero: "10", bairro: "Centro" }), "conferir", "CPF que já é de outro cliente: não diz isso na página");
    igual((await avisosDe(vendedor.id, "portal-cpf:")).length, 1, "mas a equipe fica sabendo");
    igual(await completar({ documento: "111.444.777-35", cep: "49000-000", logradouro: "Rua trocada", numero: "10", bairro: "Centro" }), "dados", "tudo certo");
    const cadastro = await db.query.cliente.findFirst({ where: eq(schema.cliente.id, ana.id) });
    igual([cadastro!.cpfCnpj, cadastro!.cep, cadastro!.logradouro, cadastro!.numero, cadastro!.bairro], ["11144477735", "49000000", "Rua que já estava", "10", "Centro"], "completa o que faltava, sem trocar a rua que já existia");
    igual(await completar({ documento: "935.411.347-80", cep: "11111-111" }), "dados", "de novo, com outro CPF");
    igual((await db.query.cliente.findFirst({ where: eq(schema.cliente.id, ana.id) }))!.cpfCnpj, "11144477735", "quem tem o link não troca o que já está no cadastro");

    console.log("\nO contrato");
    igual((await pagina()).topo.titulo, "Estamos preparando o seu contrato", "não falta nada dele: a vez é da empresa");
    const [contrato] = await db
      .insert(schema.contrato)
      .values({ empresaId: empresa.id, projetoId: projeto, token: `${marca}-contrato`, dados: {} })
      .returning({ id: schema.contrato.id });
    igual([(await pagina()).contrato, await pedindo()], [null, []], "gerado e ainda não mandado: o cliente não vê");
    await db.update(schema.contrato).set({ enviadoEm: new Date() }).where(eq(schema.contrato.id, contrato.id));
    tela = await pagina();
    igual([tela.topo.titulo, tela.contrato, tela.pedidos.map((p) => p.tipo)], ["O contrato está pronto para assinar", `/r/c/${marca}-contrato`, ["contrato"]], "mandado: ele lê, e o pagamento espera a assinatura");
    igual(await envio("contrato", foto(), foto(), foto()), "ok", "as três páginas assinadas");
    const [assinado] = await documentos("contrato");
    igual([assinado.nomeArquivo, assinado.status], ["CONTRATO - ANA D'AVILA LIMA ASSINADO.pdf", "conferir"], "entra na pasta, esperando alguém conferir");
    const assinadoEm = async () => (await db.query.projeto.findFirst({ where: eq(schema.projeto.id, projeto), columns: { contratoAssinadoEm: true } }))!.contratoAssinadoEm;
    igual([await etapaAtual(), await assinadoEm()], ["contrato", null], "uma foto qualquer não vale como contrato: a esteira espera");
    igual((await avisosDe(adm.id, "portal-doc:")).map((a) => a.texto?.includes("confira a assinatura e aceite")), [true], "papel assinado avisa o administrador também, e diz o que fazer");
    const papelada = async () => {
      const p = (await db.query.projeto.findFirst({ where: eq(schema.projeto.id, projeto), with: { etapa: { columns: { slug: true, ordem: true } } } }))!;
      return (await situacaoDosDocumentos(empresa.id, [p])).get(projeto);
    };
    igual(await papelada(), { pronto: false, falta: ["contrato"], conferir: ["contrato"] }, "o cartão da esteira sabe que chegou e falta conferir");
    igual((await filaDeCobranca(empresa.id, { projetoId: projeto })).map((l) => l.tipos), [["recibo"]], "e ninguém cobra de novo o que ele já mandou");
    tela = await pagina();
    igual(
      [tela.topo.titulo, tela.topo.suaVez, tela.pedidos.length, tela.contrato, tela.recebidos.find((r) => r.tipo === "contrato")?.conferindo],
      ["Recebemos o seu contrato", false, 0, null, true],
      "para o cliente: recebido, estamos conferindo",
    );

    console.log("\nConferir e aceitar");
    const sobre = (documentoId: string, extra: Partial<Parameters<typeof aceitarDocumento>[0]> = {}) => ({
      empresaId: empresa.id, projetoId: projeto, documentoId, usuarioId: adm.id, pode: () => true, ...extra,
    });
    const NAO = { erro: "Não achei este documento neste dossiê." };
    igual(await aceitarDocumento(sobre(assinado.id, { empresaId: outra.id })), NAO, "outra empresa não aceita");
    igual(await aceitarDocumento(sobre(assinado.id, { pode: () => false })), NAO, "nem quem não cuida de contrato");
    const aceites = await Promise.all([1, 2].map(() => aceitarDocumento(sobre(assinado.id))));
    igual(aceites.filter((a) => "etapa" in a && a.etapa === "Projeto elétrico").length, 1, "dois cliques juntos: um aceita, e o projeto anda um passo só");
    igual(await etapaAtual(), "projeto", "o engenheiro pode começar");
    igual((await assinadoEm())?.getTime(), assinado.criadoEm.getTime(), "o dia da assinatura é o que o cliente mandou, e não o que alguém conferiu");
    igual((await documentos("contrato"))[0].status, "assinado", "e agora ele vale");

    console.log("\nDevolver");
    igual(await devolverDocumento({ ...sobre(assinado.id, { empresaId: outra.id }), motivo: "x" }), NAO, "outra empresa não alcança");
    igual(await devolverDocumento({ ...sobre(assinado.id, { pode: () => false }), motivo: "x" }), NAO, "nem quem não cuida deste tipo de documento");
    igual("erro" in (await devolverDocumento({ ...sobre(assinado.id), motivo: "   " })), true, "sem motivo, não devolve");
    const [d1, d2] = await Promise.all([1, 2].map(() => devolverDocumento({ ...sobre(assinado.id), motivo: "Falta a  assinatura\nna página 2." })));
    igual([d1, d2].filter((d) => "etapa" in d && d.etapa === "Contrato e procuração").length, 1, "dois cliques juntos: um devolve, e o projeto volta um passo só");
    igual([await etapaAtual(), await assinadoEm()], ["contrato", null], "voltou para o contrato, sem dia de assinatura");
    tela = await pagina();
    igual(tela.pedidos.map((p) => [p.tipo, p.devolvido]), [["contrato", "Falta a assinatura na página 2."]], "o cliente vê o que voltou e por quê");
    igual((await filaDeCobranca(empresa.id, { projetoId: projeto })).map((l) => l.devolvidos), [{ contrato: "Falta a assinatura na página 2." }], "e a cobrança da equipe leva o mesmo motivo");
    igual("erro" in (await devolverDocumento({ ...sobre(assinado.id), motivo: "de novo" })), true, "devolver o que já voltou não faz nada");
    igual(await envio("contrato", foto()), "ok", "ele manda outro");
    const [, tremido] = await documentos("contrato");
    igual(await devolverDocumento({ ...sobre(tremido.id), motivo: "A foto ficou tremida." }), { etapa: null }, "o que ainda nem foi aceito também se devolve, e o projeto não se mexe");
    igual((await pagina()).pedidos.map((p) => [p.tipo, p.devolvido]), [["contrato", "A foto ficou tremida."]], "e volta a ser pedido, com o motivo mais novo");
    igual(await envio("contrato", pdf()), "ok", "ele manda o terceiro");
    igual((await documentos("contrato")).map((d) => [d.nomeArquivo, d.versao, d.status]), [
      ["CONTRATO - ANA D'AVILA LIMA ASSINADO.pdf", 1, "devolvido"],
      ["CONTRATO - ANA D'AVILA LIMA ASSINADO.jpg", 2, "devolvido"],
      ["CONTRATO - ANA D'AVILA LIMA ASSINADO V2.pdf", 3, "conferir"],
    ], "os primeiros ficam no histórico, o último espera a conferência");
    igual(await aceitarDocumento(sobre((await documentos("contrato"))[2].id)), { etapa: "Projeto elétrico" }, "aceito: a esteira anda de novo");
    igual(await etapaAtual(), "projeto", "e o projeto está com o engenheiro");
    igual(await aceitarDocumento(sobre(assinado.id)), { etapa: null }, "aceitar o antigo de volta não empurra mais nada");
    igual("erro" in (await aceitarDocumento(sobre(assinado.id))), true, "aceitar o que já vale não faz nada");
    igual(await devolverDocumento({ ...sobre(conta.id), motivo: "Conta de outro imóvel." }), { etapa: null }, "a conta de luz devolvida depois não puxa o projeto de volta");
    igual(await etapaAtual(), "projeto", "o engenheiro segue trabalhando");
    igual((await avisosDe(vendedor.id, `doc-devolvido:${conta.id}`)).map((a) => a.titulo), ["ANA D'ÁVILA LIMA: conta de luz não serviu"], "e quem fala com o cliente fica sabendo");
    igual(await pedindo(), ["uc_geradora", "recibo"], "o link volta a pedir a conta, agora com o pagamento liberado");
    const trilha = await db.query.documentoAcesso.findMany({ where: eq(schema.documentoAcesso.documentoId, assinado.id), columns: { acao: true, usuarioId: true }, orderBy: asc(schema.documentoAcesso.ocorridoEm) });
    igual(trilha.map((t) => [t.acao, t.usuarioId === adm.id]), [["enviou", false], ["aceitou", true], ["devolveu", true], ["aceitou", true]], "a trilha diz quem fez o quê");

    console.log("\nMovido à mão");
    const aMao = await criarProjeto(repetida.id, "Sistema da Bia", "documentacao");
    for (const tipo of ["uc_geradora", "documento_pessoal"] as const) {
      await db.insert(schema.documento).values({ empresaId: empresa.id, clienteId: repetida.id, projetoId: aMao, tipo, nomeArquivo: `${tipo}.pdf` });
    }
    await moverNaEsteira({ empresaId: empresa.id, projetoId: aMao, direcao: "avancar", usuarioId: adm.id, deEtapaId: etapa.documentacao });
    const [daBia] = await documentos("uc_geradora", aMao);
    igual([await devolverDocumento({ ...sobre(daBia.id, { projetoId: aMao }), motivo: "Tremida." }), await etapaAtual(aMao)], [{ etapa: null }, "contrato"], "quem moveu à mão sabia o que fazia: devolver não desfaz");
    igual(await devolverDocumento({ ...sobre(daBia.id), motivo: "x" }), NAO, "o documento da Bia não se mexe pelo dossiê da Ana");

    console.log("\nDois ao mesmo tempo");
    const corrida = await criarProjeto(repetida.id, "Ampliação da Bia", "documentacao");
    const tokenCorrida = (await garantirPortais(empresa.id, [corrida], adm.id)).get(corrida)!.token;
    const portalCorrida = await abrir(tokenCorrida);
    igual(await Promise.all([receberDoCliente(portalCorrida, "uc_geradora", [pdf()]), receberDoCliente(portalCorrida, "documento_pessoal", [pdf()])]), ["ok", "ok"], "os dois últimos documentos no mesmo segundo");
    igual(drive.itens.filter((i) => i.pasta && i.nome === "Bia Souza").length, 1, "uma pasta só no Drive, mesmo com os dois chegando antes de ela existir");
    igual([await etapaAtual(corrida), (await passosDados(corrida)).length], ["contrato", 1], "a esteira anda um passo, e não dois");
    igual(await Promise.all([receberDoCliente(portalCorrida, "outro", [pdf()]), receberDoCliente(portalCorrida, "outro", [pdf()])]), ["ok", "ok"], "dois arquivos com o mesmo nome no mesmo segundo");
    igual((await documentos("outro", corrida)).map((d) => d.nomeArquivo).sort(), ["OUTRO - Bia Souza".toUpperCase() + " V2.pdf", "OUTRO - BIA SOUZA.pdf"], "cada um com o seu nome");

    console.log("\nFoto que não abre");
    const cortada = () => new File([jpeg(1200, 1600).subarray(0, -4)], "IMG_0002.jpg", { type: "image/jpeg" });
    igual(await receberDoCliente(portalCorrida, "ficha_cadastral", [foto(), cortada()]), "ok", "duas fotos, uma cortada no envio");
    igual((await documentos("ficha_cadastral", corrida)).map((d) => d.nomeArquivo.split(".").pop()), ["jpg", "jpg"], "as duas ficam como vieram: nenhuma some numa página em branco");

    console.log("\nPrint de tela (PNG)");
    igual(await Promise.race([receberDoCliente(portalCorrida, "foto_padrao", [print(), printRuim()]), new Promise((r) => setTimeout(() => r("travou"), 15_000))]), "ok", "dois prints, um deles corrompido: não trava o site");
    igual((await documentos("foto_padrao", corrida)).map((d) => d.nomeArquivo.split(".").pop()), ["png", "png"], "seguem soltos, sem virar PDF");

    console.log("\nQuando o Drive cai");
    drive.aguenta = 0;
    igual(await receberDoCliente(portalCorrida, "recibo", [pdf()]), "fora", "não guardou: diz para tentar de novo");
    drive.aguenta = 1;
    igual(await receberDoCliente(portalCorrida, "recibo", [pdf(), pdf()]), "parte", "guardou um dos dois: diz que foi uma parte");
    drive.aguenta = Infinity;
    igual((await documentos("recibo", corrida)).length, 1, "no dossiê, só o que está mesmo no Drive");
    igual(reclamou.filter((r) => r.includes("[acompanhamento] envio")).length, 2, "e o log do servidor conta as duas falhas");
    const antes = drive.arquivos().length;
    const semDossie = await receberDocumento({
      empresaId: empresa.id,
      projeto: { id: "00000000-0000-4000-8000-000000000000", titulo: "sumiu", clienteId: repetida.id, cliente: { id: repetida.id, nome: "Bia Souza" } },
      tipo: "outro", assinado: false, conteudo: new Uint8Array(await pdf().arrayBuffer()), real: { mime: "application/pdf", extensao: ".pdf" }, usuarioId: null,
    }).catch(() => "recusou");
    igual([semDossie, drive.arquivos().length], ["recusou", antes], "projeto excluído durante o envio: o arquivo vai para a lixeira, e não fica solto no Drive");

    console.log("\nLimites");
    await db.insert(schema.documento).values(
      Array.from({ length: 40 }, (_, i) => ({ empresaId: empresa.id, clienteId: repetida.id, projetoId: corrida, tipo: "outro" as const, nomeArquivo: `cheio-${i}.pdf`, enviadoPeloCliente: true })),
    );
    igual(await receberDoCliente(portalCorrida, "recibo", [pdf()]), "limite", "quarenta arquivos num dia bastam");
    const pesado = await criarProjeto(repetida.id, "Terceiro da Bia", "documentacao");
    const portalPesado = await abrir((await garantirPortais(empresa.id, [pesado], adm.id)).get(pesado)!.token);
    await db.insert(schema.documento).values({ empresaId: empresa.id, clienteId: repetida.id, projetoId: pesado, tipo: "outro", nomeArquivo: "grande.pdf", enviadoPeloCliente: true, tamanhoBytes: 300 * 1024 * 1024 });
    igual(await receberDoCliente(portalPesado, "recibo", [pdf()]), "limite", "nem mais de 300 MB");
    await db.update(schema.projeto).set({ situacao: "cancelado" }).where(eq(schema.projeto.id, pesado));
    tela = await pagina(portalPesado.token);
    igual(
      [tela.topo.titulo.includes("encerrado"), tela.visitas, tela.recebidos, tela.relatorios, tela.geracao, tela.pedidos, tela.outros],
      [true, [], [], [], null, [], []],
      "projeto cancelado: a página diz que encerrou, e mais nada",
    );
    await db.delete(schema.projeto).where(eq(schema.projeto.id, pesado));

    console.log("\nTrocar o link");
    await db.update(schema.projeto).set({ situacao: "pausado" }).where(eq(schema.projeto.id, projeto));
    igual([await envio("uc_geradora", pdf()), await completar({ documento: "x" })], ["parado", "parado"], "projeto em pausa não recebe nada");
    tela = await pagina();
    igual([tela.topo.titulo, tela.pedidos.length, tela.outros.length], ["O seu projeto está em pausa", 0, 0], "e a página não pede nada");
    const [usina] = await db.insert(schema.usina).values({ empresaId: empresa.id, clienteId: ana.id, nome: "Usina da Ana" }).returning({ id: schema.usina.id });
    await db.update(schema.projeto).set({ usinaId: usina.id }).where(eq(schema.projeto.id, projeto));
    const [os] = await db
      .insert(schema.ordemServico)
      .values({ empresaId: empresa.id, numero: 1, clienteId: ana.id, projetoId: projeto, tipo: "vistoria", status: "concluida", descricao: "Vistoria", relatorioToken: `${marca}-relatorio-os` })
      .returning({ id: schema.ordemServico.id });
    const [semRelatorio] = await db
      .insert(schema.ordemServico)
      .values({ empresaId: empresa.id, numero: 2, clienteId: ana.id, projetoId: projeto, tipo: "instalacao", status: "aberta", descricao: "Instalação" })
      .returning({ id: schema.ordemServico.id });
    const [mes] = await db
      .insert(schema.relatorioGeracao)
      .values({ empresaId: empresa.id, usinaId: usina.id, mes: "2026-11", token: `${marca}-relatorio-mes` })
      .returning({ id: schema.relatorioGeracao.id });
    await trocarPortal(outra.id, projeto);
    igual(Boolean(await abrirPortal(token)), true, "outra empresa não troca o link daqui");
    await trocarPortal(empresa.id, projeto);
    igual(await abrirPortal(token), null, "link trocado: o antigo para de abrir");
    const chaves = [
      (await db.query.contrato.findFirst({ where: eq(schema.contrato.id, contrato.id) }))!.token,
      (await db.query.ordemServico.findFirst({ where: eq(schema.ordemServico.id, os.id) }))!.relatorioToken,
      (await db.query.relatorioGeracao.findFirst({ where: eq(schema.relatorioGeracao.id, mes.id) }))!.token,
    ];
    igual(chaves.map((c) => Boolean(c) && !c!.startsWith(marca)), [true, true, true], "e o contrato e os relatórios a que ele levava também trocam de endereço");
    igual((await db.query.ordemServico.findFirst({ where: eq(schema.ordemServico.id, semRelatorio.id) }))!.relatorioToken, null, "visita sem relatório continua sem");
    const novo = (await garantirPortais(empresa.id, [projeto], adm.id)).get(projeto)!;
    igual([novo.token !== token, novo.visitas, novo.enviadoEm], [true, 0, null], "o novo começa do zero");
    await db.delete(schema.projeto).where(and(eq(schema.projeto.id, aMao), eq(schema.projeto.empresaId, empresa.id)));
    igual((await db.query.portalProjeto.findMany({ where: and(eq(schema.portalProjeto.empresaId, empresa.id), isNull(schema.portalProjeto.primeiraVisitaEm)) })).length, 2, "projeto excluído leva o link junto");
    igual(Boolean(daOutra), true, "o cliente da outra empresa ficou de fora de tudo");
  } finally {
    for (const { id } of [empresa, outra]) {
      await db.delete(schema.documento).where(eq(schema.documento.empresaId, id));
      await db.delete(schema.exigenciaDocumento).where(eq(schema.exigenciaDocumento.empresaId, id));
      await db.delete(schema.ordemServico).where(eq(schema.ordemServico.empresaId, id));
      await db.delete(schema.projeto).where(eq(schema.projeto.empresaId, id));
      await db.delete(schema.empresa).where(eq(schema.empresa.id, id));
    }
    console.log("\nDados de teste apagados.");
  }
  console.log(falhas === 0 ? `\n✓ ${total} conferências, nenhuma falha.` : `\n✗ ${falhas} de ${total} falharam.`);
  process.exit(falhas === 0 ? 0 : 1);
}

main().catch((e) => {
  console.log(e);
  process.exit(1);
});
