import { eq } from "drizzle-orm";

import { db, schema } from "@/db";
import { exigirEstoque } from "@/estoque/acesso";
import { diaBr, diaDe, filtrarPosicao, periodoDe } from "@/estoque/analise";
import { gerarPdfDoEstoque } from "@/estoque/relatorio-pdf";
import { relatorioDeSaldo } from "@/estoque/relatorios";

/**
 * A posição do estoque em PDF, do dia ou de um período, com os mesmos filtros
 * da tela:
 *
 *   /estoque/relatorio/pdf?de=2026-12-01&ate=2026-12-23&item=<id>&q=cabo&mexeu=1&mov=1
 */
export async function GET(req: Request) {
  const usuario = await exigirEstoque();
  const p = new URL(req.url).searchParams;
  const { de, ate } = periodoDe(p.get("de"), p.get("ate"), diaDe(new Date()));
  const [relatorio, empresa] = await Promise.all([
    relatorioDeSaldo(usuario.empresaId, de, ate),
    db.query.empresa.findFirst({ where: eq(schema.empresa.id, usuario.empresaId), columns: { nome: true } }),
  ]);
  const item = relatorio.itens.find((i) => i.id === p.get("item")) ?? null;
  const q = p.get("q")?.trim() ?? "";
  const soMexeu = p.get("mexeu") === "1";
  const linhas = filtrarPosicao(relatorio.linhas, { item: item?.id ?? null, q, soMexeu });
  const mostrados = new Set(linhas.map((l) => l.item.id));

  const pdf = await gerarPdfDoEstoque({
    empresa: empresa?.nome ?? "Selebi",
    de,
    ate,
    geradoEm: new Date(),
    geradoPor: usuario.nome,
    linhas,
    dias: item ? relatorio.porDia(item.id) : null,
    movimentos: p.get("mov") === "1" ? relatorio.movimentos.filter((m) => mostrados.has(m.itemId)) : null,
    filtro: [item?.nome, q ? `busca “${q}”` : null, soMexeu ? "só o que mexeu" : null].filter(Boolean).join(" · ") || null,
  });
  const nome = de === ate ? `estoque-${diaBr(ate).replace(/\//g, "-")}.pdf` : `estoque-${diaBr(de).replace(/\//g, "-")}-a-${diaBr(ate).replace(/\//g, "-")}.pdf`;
  return new Response(new Uint8Array(pdf), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="${nome}"`,
      "cache-control": "private, no-store",
    },
  });
}
