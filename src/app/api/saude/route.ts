import { sql } from "drizzle-orm";

import { db } from "@/db";
import { accessToken, driveConfigurado } from "@/documentos/drive";
import { lerEstadoColetor } from "@/sistema/alertas";
import { verificarColetor, verificarPortais, type Verificacao } from "@/sistema/saude";
import { anexosPendentes, conferirCopias, contasQueColetam } from "@/sistema/vigia";

export const dynamic = "force-dynamic";

/**
 * A saúde do sistema, para um monitor externo.
 *
 *   GET /api/saude → 200 se tudo bem, 503 se algo precisa de atenção
 *
 * Sem login de propósito: o monitor não tem sessão. Por isso o corpo só diz o
 * nome de cada verificação e uma frase curta — nada de endereço, credencial ou
 * dado de cliente. O Drive é conferido no máximo a cada 5 minutos, para um
 * monitor chamando de minuto em minuto não virar uma consulta ao Google por
 * minuto.
 */

let driveCache: { quando: number; resultado: Verificacao } | null = null;

async function verificarBanco(): Promise<Verificacao> {
  try {
    await Promise.race([
      db.execute(sql`select 1`),
      new Promise((_, rejeitar) => setTimeout(() => rejeitar(new Error("demorou")), 5_000)),
    ]);
    return { nome: "banco", ok: true, detalhe: "respondendo" };
  } catch {
    return { nome: "banco", ok: false, detalhe: "não respondeu" };
  }
}

async function verificarDrive(): Promise<Verificacao> {
  if (driveCache && Date.now() - driveCache.quando < 300_000) return driveCache.resultado;
  let resultado: Verificacao;
  if (!driveConfigurado()) {
    resultado = { nome: "drive", ok: false, detalhe: "não configurado" };
  } else {
    try {
      await Promise.race([
        accessToken(),
        new Promise((_, rejeitar) => setTimeout(() => rejeitar(new Error("demorou")), 8_000)),
      ]);
      resultado = { nome: "drive", ok: true, detalhe: "autorizado" };
    } catch {
      // O texto do erro pode ter detalhe da credencial: fica no log, não na resposta.
      resultado = { nome: "drive", ok: false, detalhe: "o Google recusou a autorização — veja o log do site" };
    }
  }
  driveCache = { quando: Date.now(), resultado };
  return resultado;
}

/** Uma consulta que falha vira uma linha da resposta, e não um erro 500 sem explicação. */
async function conferir(nome: string, fazer: () => Promise<Verificacao>): Promise<Verificacao> {
  try {
    return await fazer();
  } catch {
    return { nome, ok: false, detalhe: "não deu para conferir" };
  }
}

/** Só o nome do fabricante: o apelido da conta é de quem cadastrou, e esta rota é pública. */
async function coletaDosPortais(): Promise<Verificacao> {
  const contas = await contasQueColetam();
  return verificarPortais(contas.map((c) => ({ apelido: c.fabricante, ultimaColetaEm: c.ultimaColetaEm })));
}

export async function GET() {
  const verificacoes = [
    await verificarBanco(),
    await verificarDrive(),
    await conferir("anexos esperando o Drive", anexosPendentes),
    verificarColetor(lerEstadoColetor()),
    await conferir("coleta dos portais", coletaDosPortais),
    ...conferirCopias(),
  ];
  const ok = verificacoes.every((v) => v.ok);
  return Response.json(
    { status: ok ? "ok" : "atencao", verificacoes },
    { status: ok ? 200 : 503, headers: { "cache-control": "no-store", "x-robots-tag": "noindex" } },
  );
}
