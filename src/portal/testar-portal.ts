/**
 * As regras do acompanhamento do cliente (`regras.ts`) e as fotos que viram PDF
 * (`fotos.tsx`), sem banco. Roda dentro do `npm run testar:regras`.
 * Nomes e números inventados.
 */

import { crc32, deflateSync } from "node:zlib";

import { esperandoConferir, naoConta, tiposEntregues } from "@/documentos/cobranca";
import { imagemParaPdf } from "@/documentos/imagem-no-pdf";
import { semChaveDoLink } from "@/sistema/seguranca";

import { cabeNoPdf, fotosEmPdf } from "./fotos";
import {
  linhaDoTempo,
  mensagemDeDevolucao,
  mensagemDoAcompanhamento,
  oQueAcontece,
  pedidosDoPortal,
  RESPOSTAS,
  respostaDoPortal,
  visitaPorExtenso,
  voltaAssinado,
  type ChavePasso,
  type EtapaDaEsteira,
  type Situacao,
} from "./regras";

type Confere = (condicao: boolean, o_que: string) => void;

const ETAPAS: EtapaDaEsteira[] = [
  ["lead", 10],
  ["aguardando", 20], // desativada: só o histórico antigo aponta para ela
  ["aguardando_vistoria", 45],
  ["vistoria_tecnica", 50],
  ["documentacao", 60],
  ["contrato", 70],
  ["projeto", 80],
  ["aprovacao_concessionaria", 90],
  ["execucao", 100],
  ["pedido_vistoria", 110],
  ["monitoramento", 120],
  ["pos_venda", 130],
].map(([slug, ordem]) => ({ id: `e-${slug}`, slug: String(slug), ordem: Number(ordem) }));

const dia = (n: number) => new Date(Date.UTC(2026, 10, n, 12));
const foi = (de: string | null, para: string, n: number) => ({ deId: de && `e-${de}`, paraId: `e-${para}`, quando: dia(n) });

const NADA: Situacao = {
  situacao: "em_andamento",
  passo: "proposta",
  faltaDoCliente: false,
  contratoParaAssinar: false,
  contratoConferindo: false,
  propostaEnviada: false,
  visita: null,
  concessionaria: null,
  enviadoEm: null,
};

const u16 = (n: number) => [n >> 8, n & 0xff];

/** Um pedaço de JPEG. O `tamanho` escrito pode mentir, para testar o arquivo malfeito. */
const trecho = (marca: number, corpo: number[], tamanho = corpo.length + 2) => [0xff, marca, ...u16(tamanho), ...corpo];

/** O EXIF que a câmera grava, com o lado da foto. `valores` é quantos ele diz ter. */
function exif(lado: number, o: { pequeno?: boolean; valores?: number[] } = {}): number[] {
  const n16 = (n: number) => (o.pequeno ? [n & 0xff, n >> 8] : u16(n));
  const n32 = (n: number) => (o.pequeno ? [n & 0xff, n >> 8, 0, 0] : [0, 0, n >> 8, n & 0xff]);
  const ordem = o.pequeno ? [0x49, 0x49] : [0x4d, 0x4d];
  return trecho(0xe1, [
    0x45, 0x78, 0x69, 0x66, 0, 0, // "Exif"
    ...ordem, ...n16(42), ...n32(8), ...n16(1), ...n16(0x0112), ...n16(3), ...(o.valores ?? n32(1)), ...n16(lado), 0, 0, ...n32(0),
  ]);
}

const TABELA = trecho(0xdb, [0, ...Array(64).fill(1)]);
const PONTOS = [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]; // com um FF de dado e um reinício no meio

/** Um JPEG bem formado (os pontos são inventados), com o que se quiser antes, no meio ou depois. */
export function jpeg(
  largura: number,
  altura: number,
  o: { antes?: number[]; quadro?: number[]; pontos?: number[]; fim?: number[] } = {},
): Uint8Array<ArrayBuffer> {
  return new Uint8Array([
    0xff, 0xd8,
    ...(o.antes ?? trecho(0xe0, [])), // um APP0 vazio, que a biblioteca do PDF não sabe ler
    ...TABELA,
    ...trecho(0xc4, [1, 1, 1, 1]), // tabela, na mesma faixa do quadro: não é ele
    ...(o.quadro ?? trecho(0xc0, [8, ...u16(altura), ...u16(largura), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])),
    ...trecho(0xda, [3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0]),
    ...(o.pontos ?? PONTOS),
    ...(o.fim ?? [0xff, 0xd9]),
  ]);
}

/** Um pedaço de PNG: tamanho, nome, dados e a conta de conferência. */
function pedaco(tipo: string, dados: Uint8Array): Buffer {
  const corpo = Buffer.concat([Buffer.from(tipo, "latin1"), dados]);
  const numero = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n >>> 0);
    return b;
  };
  return Buffer.concat([numero(dados.byteLength), corpo, numero(crc32(corpo))]);
}

/** Um PNG com o que se quiser escrito nele, certo ou errado. */
function png(largura: number, altura: number, miolo: Uint8Array, extra: { cor?: number; entrelacado?: boolean } = {}): Uint8Array {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(largura, 0);
  ihdr.writeUInt32BE(altura, 4);
  ihdr[8] = 8;
  ihdr[9] = extra.cor ?? 6;
  ihdr[12] = extra.entrelacado ? 1 : 0;
  const assinatura = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([assinatura, pedaco("IHDR", ihdr), pedaco("IDAT", miolo), pedaco("IEND", Buffer.alloc(0))]);
}

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

export async function testarPortal(confere: Confere): Promise<void> {
  const igual = (obtido: unknown, esperado: unknown, o_que: string) =>
    confere(
      JSON.stringify(obtido) === JSON.stringify(esperado),
      `${o_que} — esperava ${JSON.stringify(esperado)}, veio ${JSON.stringify(obtido)}`,
    );

  // --- a linha do tempo ------------------------------------------------------------
  const historico = [
    foi(null, "lead", 1),
    foi("lead", "aguardando_vistoria", 3),
    foi("aguardando_vistoria", "vistoria_tecnica", 4),
    foi("vistoria_tecnica", "documentacao", 6),
    foi("documentacao", "contrato", 8),
    foi("contrato", "documentacao", 9), // o documento não serviu: voltou
    foi("documentacao", "contrato", 11),
    foi("contrato", "projeto", 15),
  ];
  const noProjeto = linhaDoTempo({ etapas: ETAPAS, etapaAtualId: "e-projeto", eventos: historico });
  igual(noProjeto.passos.length, 9, "portal: o cliente vê nove passos");
  igual(noProjeto.passos[noProjeto.atual].chave, "projeto", "portal: o passo de agora é o da etapa atual");
  igual(
    noProjeto.passos.map((p) => p.situacao).join(" "),
    "feito feito feito feito agora depois depois depois depois",
    "portal: o que veio antes está feito, o resto ainda vem",
  );
  igual(
    noProjeto.passos.slice(0, 4).map((p) => p.feitoEm?.getUTCDate()),
    [3, 6, 11, 15],
    "portal: cada passo tem o dia em que terminou, e o que voltou e andou de novo vale pela última vez",
  );
  igual(
    linhaDoTempo({ etapas: ETAPAS, etapaAtualId: "e-projeto", eventos: [...historico].reverse() }).passos.map((p) => p.feitoEm),
    noProjeto.passos.map((p) => p.feitoEm),
    "portal: a ordem em que os eventos chegam do banco não importa",
  );

  // Vistoria pulada: o projeto foi do lead direto para o contrato.
  const pulou = linhaDoTempo({ etapas: ETAPAS, etapaAtualId: "e-contrato", eventos: [foi("lead", "contrato", 5)] });
  igual(pulou.passos.slice(0, 4).map((p) => [p.situacao, p.feitoEm?.getUTCDate() ?? null]), [["feito", 5], ["feito", 5], ["feito", 5], ["agora", null]], "portal: etapa pulada conta como feita no dia do pulo");

  // Voltou: o passo que estava feito deixa de estar.
  const voltou = linhaDoTempo({ etapas: ETAPAS, etapaAtualId: "e-documentacao", eventos: historico.slice(0, 6) });
  igual(voltou.passos.map((p) => p.situacao).slice(1, 5).join(" "), "feito agora depois depois", "portal: voltou para os documentos, o contrato não aparece como feito");
  igual(voltou.passos[2].feitoEm, null, "portal: passo reaberto não tem dia de fim");

  // Dentro do mesmo passo do cliente (aguardando → vistoria) nada termina.
  const naVisita = linhaDoTempo({ etapas: ETAPAS, etapaAtualId: "e-vistoria_tecnica", eventos: historico.slice(0, 3) });
  igual([naVisita.passos[1].situacao, naVisita.passos[1].feitoEm], ["agora", null], "portal: a vistoria marcada ainda é o passo da visita");

  igual(linhaDoTempo({ etapas: ETAPAS, etapaAtualId: "e-pos_venda", eventos: [] }).passos[8].situacao, "agora", "portal: usina ligada, projeto ainda aberto");
  igual(linhaDoTempo({ etapas: ETAPAS, etapaAtualId: "e-pos_venda", eventos: [], concluido: true }).passos[8].situacao, "feito", "portal: projeto concluído, tudo feito");
  igual(linhaDoTempo({ etapas: ETAPAS, etapaAtualId: "e-execucao", eventos: [], concluido: true }).passos[6].situacao, "agora", "portal: concluído no meio da esteira não pinta o meio de feito");

  // Etapa que a esteira ganhar depois, sem nome conhecido aqui.
  const comNova = [...ETAPAS, { id: "e-homologacao", slug: "homologacao", ordem: 95 }];
  igual(linhaDoTempo({ etapas: comNova, etapaAtualId: "e-homologacao", eventos: [] }).atual, 5, "portal: etapa nova fica no passo da conhecida que vem antes");
  igual(linhaDoTempo({ etapas: ETAPAS, etapaAtualId: "e-que-nao-existe", eventos: [] }).atual, 0, "portal: etapa sumida não quebra a página");

  // --- a frase do topo --------------------------------------------------------------
  const topo = (s: Partial<Situacao>) => oQueAcontece({ ...NADA, ...s });
  const PASSOS: ChavePasso[] = ["proposta", "visita", "documentos", "contrato", "projeto", "aprovacao", "instalacao", "ligacao", "gerando"];
  for (const passo of PASSOS) {
    const t = topo({ passo });
    confere(t.titulo.length > 8 && t.texto.length > 20, `portal: o passo ${passo} tem frase`);
    confere(!t.suaVez, `portal: sem nada pendente, o passo ${passo} não cobra o cliente`);
    confere(topo({ passo, situacao: "pausado", faltaDoCliente: true }).titulo.includes("pausa"), `portal: em pausa, ${passo} diz que está em pausa`);
    confere(topo({ passo, situacao: "cancelado", contratoParaAssinar: true }).titulo.includes("encerrado"), `portal: encerrado, ${passo} não pede nada`);
  }
  confere(topo({ passo: "documentos", faltaDoCliente: true }).suaVez, "portal: falta documento, é a vez do cliente");
  confere(topo({ passo: "contrato", contratoParaAssinar: true }).suaVez, "portal: contrato mandado, é a vez do cliente");
  confere(topo({ passo: "contrato", contratoParaAssinar: true, faltaDoCliente: true }).titulo.includes("assinar"), "portal: o contrato para assinar vem antes do resto que falta");
  confere(topo({ passo: "proposta", propostaEnviada: true }).suaVez, "portal: proposta enviada, é a vez do cliente");
  igual(topo({ passo: "visita", visita: "marcada" }).titulo, "A visita técnica está marcada", "portal: visita marcada");
  igual(topo({ passo: "instalacao", visita: "acontecendo" }).texto, "É o dia da instalação da sua usina.", "portal: equipe no local, no dia da instalação");
  igual(
    topo({ passo: "aprovacao", concessionaria: "Sulgipe", enviadoEm: "10/12/2026" }).texto,
    "Enviamos em 10/12/2026. Agora a Sulgipe precisa aprovar. Com a aprovação, marcamos a instalação.",
    "portal: diz qual concessionária e desde quando",
  );
  confere(topo({ passo: "ligacao" }).texto.includes("Falta a concessionária fazer"), "portal: sem saber qual é, diz só concessionária");
  const conferindo = topo({ passo: "contrato", contratoConferindo: true });
  igual([conferindo.titulo, conferindo.suaVez], ["Recebemos o seu contrato", false], "portal: contrato chegou e ninguém conferiu, a vez é da empresa");
  confere(topo({ passo: "contrato", contratoConferindo: true, faltaDoCliente: true }).suaVez, "portal: contrato chegou, mas ainda falta outra coisa dele");
  confere(topo({ passo: "contrato", contratoConferindo: true, contratoParaAssinar: true }).titulo.includes("assinar"), "portal: contrato devolvido e mandado de novo para assinar vem antes");

  // --- o que pedir ------------------------------------------------------------------
  igual(pedidosDoPortal(["uc_geradora", "documento_pessoal"], false), ["uc_geradora", "documento_pessoal"], "portal: os documentos que faltam");
  igual(pedidosDoPortal(["contrato", "recibo"], false), [], "portal: contrato que ninguém mandou ainda não é pedido, nem o pagamento");
  igual(pedidosDoPortal(["contrato", "procuracao", "recibo"], true), ["contrato", "procuracao"], "portal: contrato mandado é pedido; o pagamento espera ele voltar");
  igual(pedidosDoPortal(["recibo"], true), ["recibo"], "portal: contrato já assinado, aí sim o pagamento");
  igual(pedidosDoPortal(["recibo", "procuracao"], true, true), ["procuracao"], "portal: contrato esperando conferência, o pagamento ainda espera");

  // --- o papel assinado que chega pelo link só vale depois de aceito -------------------
  const naPasta = [
    { tipo: "contrato", status: "conferir" },
    { tipo: "procuracao", status: "conferir" },
    { tipo: "uc_geradora", status: "indefinido" },
  ];
  igual([...tiposEntregues(naPasta, new Set(["contrato"]))], ["uc_geradora"], "conferir: contrato e procuração que o cliente mandou não contam ainda");
  igual([...esperandoConferir(naPasta)], ["contrato", "procuracao"], "conferir: mas a equipe sabe que chegaram");
  igual(
    ["indefinido", "aguardando_assinatura", "assinado", "trabalho", "devolvido", "conferir"].filter(naoConta),
    ["trabalho", "devolvido", "conferir"],
    "conferir: o que está na pasta e não vale como entregue",
  );

  // --- a chave do link não vai para o log ----------------------------------------------
  const chave = "AbC_dEf-1234567890abcdefGHIJKLmn";
  igual(
    [`/r/a/${chave}/documentos`, `/r/${chave}`, `/r/c/${chave}`, `/acompanhar/${chave}`, `https://exemplo.test/r/g/${chave}#topo`, "/documentos/123", "/relatorios/2026-11", "/r/a", ""].map(semChaveDoLink),
    ["/r/a/…/documentos", "/r/…", "/r/c/…", "/acompanhar/…", "https://exemplo.test/r/g/…#topo", "/documentos/123", "/relatorios/2026-11", "/r/…", ""],
    "log: o endereço do link público perde a chave, e o resto fica como está",
  );
  igual(["contrato", "procuracao", "declaracao", "uc_geradora", "documento_pessoal", "outro"].filter(voltaAssinado), ["contrato", "procuracao", "declaracao"], "portal: só o papel de assinar volta assinado");

  // --- a hora da visita: o relógio de parede traz a hora local nos campos UTC ---------
  igual(visitaPorExtenso(new Date("2026-12-26T14:30:00Z")), "sábado, 26 de dezembro, às 14h30", "portal: visita com minutos");
  igual(visitaPorExtenso(new Date("2026-12-01T08:00:00Z")), "terça-feira, 1 de dezembro, às 8h", "portal: visita em hora cheia");
  igual(visitaPorExtenso(new Date("2026-12-01T22:05:00Z")), "terça-feira, 1 de dezembro, às 22h05", "portal: à noite não vira o dia seguinte");

  // --- as mensagens e as respostas ----------------------------------------------------
  const link = "https://exemplo.test/acompanhar/chave";
  const primeira = mensagemDoAcompanhamento({ cliente: "MARIA DAS DORES", empresa: "Solar Exemplo", link });
  confere(primeira.startsWith("Olá, Maria! Aqui é da Solar Exemplo.") && primeira.includes(`\n${link}\n`), "portal: a mensagem do link chama pelo primeiro nome e traz o link numa linha só dele");
  const devolver = mensagemDeDevolucao({ cliente: "José", empresa: "Solar Exemplo", documento: "Conta de luz", motivo: "A foto ficou tremida.", link });
  confere(devolver.includes("(conta de luz)") && devolver.includes("\nA foto ficou tremida.\n") && devolver.includes(link), "portal: a devolução diz qual documento, por quê, e traz o link");
  igual(respostaDoPortal("ok")?.ok, true, "portal: resposta conhecida");
  igual([undefined, "", "xyz", "toString", "__proto__", "constructor"].map((c) => respostaDoPortal(c)), [null, null, null, null, null, null], "portal: código de fora no endereço não vira texto");
  confere(Object.values(RESPOSTAS).every((r) => r.texto.length > 10 && !/undefined|null/.test(r.texto)), "portal: toda resposta tem texto");

  // --- as fotos -----------------------------------------------------------------------
  const abre = async (b: Uint8Array, mime = "image/jpeg") => {
    const i = await imagemParaPdf(b, mime);
    return i && [i.largura, i.altura];
  };
  igual(await abre(jpeg(4000, 3000)), [4000, 3000], "jpeg: a medida, sem confundir a tabela com o quadro");
  igual(await abre(jpeg(4000, 3000, { antes: exif(6) })), [3000, 4000], "jpeg: celular em pé grava deitado e anota no EXIF");
  igual(await abre(jpeg(4000, 3000, { antes: exif(8, { pequeno: true }) })), [3000, 4000], "jpeg: EXIF com os bytes ao contrário (iPhone e Android variam)");
  igual(await abre(jpeg(4000, 3000, { antes: exif(3) })), [4000, 3000], "jpeg: de cabeça para baixo continua deitada");
  igual(await abre(jpeg(4000, 3000, { antes: exif(99) })), [4000, 3000], "jpeg: lado que não existe não vira a foto");

  const limpo = async (b: Uint8Array) => (await imagemParaPdf(b, "image/jpeg"))!.dados;
  const simples = await limpo(jpeg(40, 30));
  igual([...simples.subarray(-PONTOS.length - 2)], [...PONTOS, 0xff, 0xd9], "jpeg: os pontos da foto passam sem mudar um byte");
  confere(simples.equals(await limpo(jpeg(40, 30, { antes: [...trecho(0xe2, Array(300).fill(7)), ...trecho(0xfe, [65, 66])] }))), "jpeg: perfil de cor e comentário ficam de fora");
  confere(simples.equals(await limpo(jpeg(40, 30, { fim: [0xff, 0xd9, 0, 0, 1, 0x0a, 0x53, 0x45, 0x46, 0x54] }))), "jpeg: o rodapé que a Samsung gruda depois do fim também");
  confere(simples.equals(await limpo(jpeg(40, 30, { fim: [0xff, 0xff, 0xff, 0xd9] }))), "jpeg: e o enchimento antes da marca de fim");
  const adobe = trecho(0xee, [0x41, 0x64, 0x6f, 0x62, 0x65, 0, 100, 0, 0, 0, 0, 2]);
  confere((await limpo(jpeg(40, 30, { antes: adobe }))).includes("Adobe"), "jpeg: a anotação de cor da Adobe fica, senão a foto em CMYK sai trocada");
  igual((await limpo(jpeg(40, 30, { antes: exif(6, { valores: [0xff, 0xff, 0xff, 0xff] }) }))).byteLength, simples.byteLength + 36, "jpeg: o EXIF de quatro bilhões de valores vira um de 36 bytes, com o lado");

  const inteira = jpeg(40, 30);
  const jpegsRuins: [string, Uint8Array][] = [
    ["vazio", new Uint8Array(0)],
    ["que é só o começo", new Uint8Array([0xff, 0xd8, 0xff])],
    ["cortado no meio dos pontos", inteira.subarray(0, -4)],
    ["sem a marca de fim", inteira.subarray(0, -2)],
    ["com um pedaço de tamanho zero", jpeg(40, 30, { antes: trecho(0xc4, [], 0) })],
    ["com um pedaço maior que o arquivo", jpeg(40, 30, { antes: trecho(0xe1, [1, 2, 3], 60_000) })],
    ["com um pedaço que mente o tamanho", jpeg(40, 30, { antes: trecho(0xe1, [1, 2, 3, 4, 5, 6], 5) })],
    ["sem quadro", jpeg(40, 30, { quadro: [] })],
    ["com dois quadros", jpeg(40, 30, { antes: trecho(0xc0, [8, 0, 9, 0, 9, 1, 1, 0x11, 0]) })],
    ["de altura zero", jpeg(40, 0)],
    ["de 12 bits", jpeg(40, 30, { quadro: trecho(0xc1, [12, 0, 30, 0, 40, 1, 1, 0x11, 0]) })],
    ["com tabela de 16 bits", jpeg(40, 30, { antes: trecho(0xdb, [0x10, ...Array(128).fill(1)]) })],
    ["de compressão aritmética", jpeg(40, 30, { antes: trecho(0xcc, [0, 1]) })],
    ["que é um PNG", PNG],
  ];
  for (const [qual, b] of jpegsRuins) igual(await abre(b), null, `jpeg: recusa o ${qual}`);

  // Bytes trocados ao acaso, sempre os mesmos: nenhum derruba nem demora.
  let semente = 7;
  const acaso = (ate: number) => (semente = (semente * 48271) % 2147483647) % ate;
  const base = jpeg(1200, 1600, { antes: exif(6) });
  let passaram = 0;
  for (let vez = 0; vez < 3000; vez++) {
    const b = base.slice(0, acaso(8) ? undefined : acaso(base.byteLength));
    for (let n = 1 + acaso(4); n > 0; n--) b[acaso(b.byteLength || 1)] = acaso(256);
    if (await imagemParaPdf(b, "image/jpeg")) passaram++;
  }
  confere(passaram > 500 && passaram < 2900, `jpeg: 3.000 arquivos estragados ao acaso, sem travar (${passaram} ainda abrem)`);

  igual(["image/jpeg", "image/png", "image/heic", "image/webp", "application/pdf"].filter(cabeNoPdf), ["image/jpeg"], "foto: só JPEG vira página do PDF; o resto segue como arquivo solto");
  igual(await abre(jpeg(40, 30), "image/heic"), null, "foto: HEIC o PDF não mostra");

  // O PNG é aberto pela biblioteca do PDF: um corrompido a deixava esperando para sempre.
  const linhas = (largura: number, altura: number, canais = 4, filtro = 0) => {
    const b = Buffer.alloc((largura * canais + 1) * altura);
    for (let i = 0; i < b.byteLength; i += largura * canais + 1) b[i] = filtro;
    return b;
  };
  const bom = png(3, 2, deflateSync(linhas(3, 2)));
  igual(await abre(PNG, "image/png"), [1, 1], "png: um de verdade abre");
  igual(await abre(bom, "image/png"), [3, 2], "png: o montado aqui também");
  igual(await abre(png(3, 2, deflateSync(linhas(3, 2, 3)), { cor: 2 }), "image/png"), [3, 2], "png: sem transparência");
  const pngsRuins: [string, Uint8Array][] = [
    ["com o miolo que não é imagem", png(2, 2, Buffer.from("isto nao e zlib"))],
    ["cortado no meio", bom.subarray(0, bom.byteLength - 20)],
    ["que se diz maior do que é", png(16_000, 16_000, deflateSync(linhas(3, 2)))],
    ["que passa do teto de pontos", png(4001, 3000, deflateSync(Buffer.alloc(10)))],
    ["com menos linhas do que diz", png(3, 5, deflateSync(linhas(3, 2)))],
    ["com número de filtro que não existe", png(3, 2, deflateSync(linhas(3, 2, 4, 9)))],
    ["entrelaçado", png(3, 2, deflateSync(linhas(3, 2)), { entrelacado: true })],
    ["com tipo de cor que não existe", png(3, 2, deflateSync(linhas(3, 2)), { cor: 5 })],
    ["de largura zero", png(0, 2, deflateSync(linhas(3, 2)))],
    ["que é só o começo", bom.subarray(0, 40)],
    ["que é um JPEG", jpeg(10, 10)],
    ["vazio", new Uint8Array(0)],
  ];
  for (const [qual, b] of pngsRuins) igual(await abre(b, "image/png"), null, `png: recusa o ${qual}`);

  const folhas = [jpeg(1200, 1600), jpeg(1600, 1200), jpeg(1600, 1200, { antes: exif(6) })];
  const pdf = Buffer.from(await fotosEmPdf(folhas, "Contrato assinado")).toString("latin1");
  confere(pdf.startsWith("%PDF-"), "foto: várias viram um PDF");
  igual((pdf.match(/\/Type\s*\/Page[^s]/g) ?? []).length, 3, "foto: uma página por foto, sem página em branco no meio");
  igual((pdf.match(/\/Subtype \/Image/g) ?? []).length, 3, "foto: e a foto está em todas");
  igual((pdf.match(/\/MediaBox \[0 0 (\d+)/g) ?? []).map((m) => Number(m.split(" ").pop()) > 600), [false, true, false], "foto: a página deita só para a foto deitada");
  igual(await fotosEmPdf([jpeg(1200, 1600), inteira.subarray(0, -4)], "x").catch((e: Error) => e.message), "1 de 2 fotos não abrem", "foto: uma cortada não vira página em branco: dá erro, e quem chamou guarda as originais");
}
