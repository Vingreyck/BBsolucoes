// O tsx (dos testes) usa a transformação clássica do JSX, que precisa do React no escopo.
import React from "react";

import { imagemParaPdf } from "@/documentos/imagem-no-pdf";

/**
 * Várias fotos viram um PDF só, uma por página.
 *
 * O cliente assina o contrato, fotografa as seis páginas e manda as seis. Soltas,
 * seriam seis arquivos no dossiê ("CONTRATO ASSINADO V2", "V3"…) para alguém
 * juntar antes de mandar à concessionária. A foto entra no PDF como veio, sem
 * comprimir: é papel que pode virar prova.
 */

/** Só o JPEG, que entra no PDF sem ser aberto. PNG, HEIC e WebP seguem como arquivo solto. */
export function cabeNoPdf(mime: string): boolean {
  return mime === "image/jpeg";
}

/**
 * Falha se alguma foto não abrir, ou não aparecer no PDF pronto: quem chama
 * guarda as originais. Página em branco no lugar do contrato é que não pode.
 */
export async function fotosEmPdf(fotos: Uint8Array[], titulo: string): Promise<Uint8Array> {
  const paginas = await Promise.all(fotos.map((f) => imagemParaPdf(f, "image/jpeg")));
  const boas = paginas.filter((p) => p !== null);
  if (boas.length < fotos.length) throw new Error(`${fotos.length - boas.length} de ${fotos.length} fotos não abrem`);

  const { Document, Image, Page, renderToBuffer } = await import("@react-pdf/renderer");
  const pdf = await renderToBuffer(
    <Document title={titulo} producer="Selebi">
      {boas.map((p, i) => (
        <Page key={i} size="A4" wrap={false} orientation={p.largura > p.altura ? "landscape" : "portrait"} style={{ padding: 18 }}>
          {/* eslint-disable-next-line jsx-a11y/alt-text -- react-pdf não tem alt */}
          <Image src={p.dados} style={{ width: "100%", height: "100%", objectFit: "contain" }} />
        </Page>
      ))}
    </Document>,
  );
  const mostradas = quantasImagens(pdf);
  if (mostradas < fotos.length) throw new Error(`o PDF ficou com ${mostradas} de ${fotos.length} fotos`);
  return new Uint8Array(pdf);
}

function quantasImagens(pdf: Buffer): number {
  let n = 0;
  for (let i = pdf.indexOf("/Subtype /Image"); i !== -1; i = pdf.indexOf("/Subtype /Image", i + 1)) n++;
  return n;
}
