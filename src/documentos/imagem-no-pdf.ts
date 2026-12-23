import { inflate } from "node:zlib";

/**
 * A imagem conferida antes de entrar num PDF.
 *
 * A biblioteca que monta o PDF acredita no que está escrito no arquivo. Um PNG
 * corrompido a deixa esperando para sempre; um JPEG de 200 KB cujo EXIF diz ter
 * quatro bilhões de valores enche a memória e derruba o site; e uma foto cortada
 * no meio vira uma página em branco, sem erro nenhum. Foto chega de qualquer
 * lugar, inclusive de quem só tem o link do cliente.
 *
 * Por isso toda foto, logo e capa passa por aqui: ou sai uma imagem que abre, ou
 * sai nulo, e quem chamou decide o que fazer sem ela. Os pontos não mudam: nada é
 * comprimido de novo.
 *
 * Sem banco nem Drive, para o `testar-portal.ts` conferir.
 */

export interface ImagemDoPdf {
  dados: Buffer;
  /** Como ela aparece, já virada para o lado certo. */
  largura: number;
  altura: number;
}

/** Só JPEG e PNG: é o que o PDF sabe mostrar. */
export async function imagemParaPdf(conteudo: Uint8Array, mime: string): Promise<ImagemDoPdf | null> {
  if (mime === "image/jpeg") return abrirJpeg(conteudo);
  if (mime === "image/png") return abrirPng(conteudo);
  return null;
}

function comoBuffer(b: Uint8Array): Buffer {
  return Buffer.from(b.buffer, b.byteOffset, b.byteLength);
}

// ---------------------------------------------------------------------- JPEG

/** O quadro (SOF) diz a largura e a altura. C4, C8 e CC ficam na mesma faixa e são outra coisa. */
function ehQuadro(marca: number): boolean {
  return marca >= 0xc0 && marca <= 0xcf && marca !== 0xc4 && marca !== 0xc8 && marca !== 0xcc;
}

/** Marcas soltas, sem tamanho nem conteúdo: os reinícios (RST) e o TEM. */
function ehSolta(marca: number): boolean {
  return (marca >= 0xd0 && marca <= 0xd7) || marca === 0x01;
}

/** O "vire a foto" que a câmera anota (EXIF, 1 a 8). Acima de 4, ela está deitada. */
function lado(v: DataView, inicio: number, fim: number): number {
  const tiff = inicio + 6; // depois de "Exif\0\0"
  if (tiff + 8 > fim) return 1;
  const pequeno = v.getUint16(tiff) === 0x4949; // "II": bytes ao contrário
  const lista = tiff + v.getUint32(tiff + 4, pequeno);
  if (lista + 2 > fim) return 1;
  const quantos = v.getUint16(lista, pequeno);
  for (let i = 0; i < quantos; i++) {
    const campo = lista + 2 + i * 12;
    if (campo + 12 > fim) return 1;
    if (v.getUint16(campo, pequeno) !== 0x0112) continue;
    const valor = v.getUint16(campo + 8, pequeno);
    return valor >= 1 && valor <= 8 ? valor : 1;
  }
  return 1;
}

/** Um EXIF que só diz de que lado a foto está. */
function exifDoLado(valor: number): Uint8Array {
  // tamanho 34 · "Exif\0\0" · "MM", 42, lista no byte 8 · um campo: 0x0112, número curto, um valor
  return new Uint8Array([
    0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, valor, 0, 0, 0, 0, 0, 0,
  ]);
}

/**
 * Remonta o JPEG só com os pedaços que a imagem precisa, cada um conferido. Ficam
 * de fora o EXIF (menos o lado), a miniatura, os comentários e o que o celular
 * gruda depois do fim (vídeo da foto viva, rodapé da Samsung).
 */
function abrirJpeg(b: Uint8Array): ImagemDoPdf | null {
  if (b.byteLength < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const partes: Uint8Array[] = [];
  let virada = 1;
  let quadro: { largura: number; altura: number } | null = null;
  let temPontos = false;

  let i = 2;
  while (i + 1 < b.byteLength) {
    if (b[i] !== 0xff) return null; // perdeu o passo: o arquivo não é o que diz
    const marca = b[i + 1];
    if (marca === 0xff) {
      i++; // enchimento
      continue;
    }
    if (marca === 0xd9) {
      if (!quadro || !temPontos) return null;
      const deitada = virada > 4;
      return {
        dados: Buffer.concat([
          new Uint8Array([0xff, 0xd8]),
          ...(virada === 1 ? [] : [exifDoLado(virada)]),
          ...partes,
          new Uint8Array([0xff, 0xd9]),
        ]),
        largura: deitada ? quadro.altura : quadro.largura,
        altura: deitada ? quadro.largura : quadro.altura,
      };
    }
    if (ehSolta(marca)) {
      i += 2;
      continue;
    }

    if (i + 4 > b.byteLength) return null;
    const tamanho = v.getUint16(i + 2);
    const fim = i + 2 + tamanho;
    if (tamanho < 2 || fim > b.byteLength) return null;
    const pedaco = b.subarray(i, fim);

    if (marca === 0xe1) {
      if (tamanho >= 8 && v.getUint32(i + 4) === 0x45786966) virada = lado(v, i + 4, fim);
    } else if (marca === 0xee) {
      // "Adobe": diz como as cores foram gravadas. Sem ele, foto em CMYK sai com a cor trocada.
      if (tamanho >= 14 && v.getUint32(i + 4) === 0x41646f62) partes.push(pedaco);
    } else if (ehQuadro(marca)) {
      const cores = tamanho >= 8 ? b[i + 9] : 0;
      // Um quadro só, 8 bits, em cinza, RGB ou CMYK. O resto o leitor de PDF não abre.
      if (quadro || marca > 0xc2 || ![1, 3, 4].includes(cores) || tamanho !== 8 + 3 * cores || b[i + 4] !== 8) return null;
      quadro = { altura: v.getUint16(i + 5), largura: v.getUint16(i + 7) };
      if (!quadro.altura || !quadro.largura) return null;
      partes.push(pedaco);
    } else if (marca === 0xdb) {
      // Tabela de 8 bits ocupa 65; com 16 bits a biblioteca se perde e some com a foto.
      if (tamanho === 2 || (tamanho - 2) % 65 !== 0) return null;
      partes.push(pedaco);
    } else if (marca === 0xc4) {
      partes.push(pedaco);
    } else if (marca === 0xdd) {
      if (tamanho !== 4) return null;
      partes.push(pedaco);
    } else if (marca === 0xda) {
      if (!quadro || tamanho < 6 || tamanho !== 6 + 2 * b[i + 4]) return null;
      const depois = fimDosPontos(b, fim);
      if (depois === null) return null;
      partes.push(b.subarray(i, depois));
      temPontos = true;
      i = depois;
      continue;
    } else if (marca === 0xcc) {
      return null; // compressão aritmética: leitor de PDF não abre
    }
    i = fim;
  }
  return null; // acabou sem a marca de fim: a foto está cortada
}

/** Onde os pontos terminam: no primeiro FF que não é dado (FF 00) nem reinício (RST). */
function fimDosPontos(b: Uint8Array, inicio: number): number | null {
  let i = b.indexOf(0xff, inicio);
  while (i !== -1 && i + 1 < b.byteLength) {
    const proximo = b[i + 1];
    if (proximo !== 0 && !(proximo >= 0xd0 && proximo <= 0xd7)) return i;
    i = b.indexOf(0xff, i + 2);
  }
  return null;
}

// ----------------------------------------------------------------------- PNG

/** Doze milhões de pontos (4.000 × 3.000). Aberto na memória, cada milhão pesa 4 MB, e o PDF faz três cópias. */
const PONTOS_DO_PNG = 12_000_000;

/** Quantos valores cada ponto tem, pelo tipo de cor escrito no arquivo. */
const CANAIS_DO_PNG: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

const COMECO_DO_PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * O PNG a biblioteca abre inteiro, num retorno do `zlib`: no arquivo corrompido o
 * erro escapa da promessa, e a montagem nunca termina nem falha. Aqui ele é
 * aberto antes, com teto de tamanho.
 */
async function abrirPng(b: Uint8Array): Promise<ImagemDoPdf | null> {
  if (b.byteLength < 57 || !COMECO_DO_PNG.every((n, i) => b[i] === n)) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let largura = 0;
  let altura = 0;
  let porLinha = 0;
  const miolo: Uint8Array[] = [];
  for (let em = 8; em + 12 <= b.byteLength; ) {
    const tamanho = v.getUint32(em);
    const tipo = v.getUint32(em + 4);
    const dados = em + 8;
    if (dados + tamanho + 4 > b.byteLength) return null;
    if (tipo === 0x49484452 /* IHDR */) {
      if (tamanho < 13) return null;
      largura = v.getUint32(dados);
      altura = v.getUint32(dados + 4);
      const canais = CANAIS_DO_PNG[b[dados + 9]];
      const entrelacado = b[dados + 12] !== 0;
      if (!canais || entrelacado || !largura || !altura || largura * altura > PONTOS_DO_PNG) return null;
      porLinha = Math.ceil((largura * canais * b[dados + 8]) / 8);
    } else if (tipo === 0x49444154 /* IDAT */) {
      miolo.push(b.subarray(dados, dados + tamanho));
    } else if (tipo === 0x49454e44 /* IEND */) {
      break;
    }
    em = dados + tamanho + 4;
  }
  if (!porLinha || !miolo.length) return null;

  const esperado = (porLinha + 1) * altura;
  const aberto = await new Promise<Buffer | null>((pronto) =>
    inflate(Buffer.concat(miolo), { maxOutputLength: esperado + 1 }, (erro, dados) => pronto(erro ? null : dados)),
  );
  if (!aberto || aberto.byteLength < esperado) return null;
  // Cada linha começa pelo número do filtro, de 0 a 4. Outro número também derruba a biblioteca.
  for (let i = 0; i < esperado; i += porLinha + 1) if (aberto[i] > 4) return null;
  return { dados: comoBuffer(b), largura, altura };
}
