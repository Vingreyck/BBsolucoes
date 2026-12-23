import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { like, sql } from "drizzle-orm";

import { db, schema } from "@/db";
import { lerEstadoEnvio } from "@/db/backup-remoto";
import { senhaDoBackup } from "@/db/cofre-backup";
import { accessToken, driveConfigurado } from "@/documentos/drive";
import { lerEstadoColetor, usoDoDisco } from "@/sistema/alertas";
import {
  verificarAnexosPendentes,
  verificarBackupExterno,
  verificarBackupLocal,
  verificarColetor,
  verificarDisco,
  verificarPortais,
  type Verificacao,
} from "@/sistema/saude";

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

async function anexosPendentes(): Promise<Verificacao> {
  try {
    const [r] = await db
      .select({ quantidade: sql<number>`count(*)::int`, maisAntigo: sql<string | null>`min(${schema.osAnexo.criadoEm})` })
      .from(schema.osAnexo)
      .where(like(schema.osAnexo.caminho, "pendente://%"));
    return verificarAnexosPendentes({ quantidade: r.quantidade, maisAntigo: r.maisAntigo ? new Date(r.maisAntigo) : null });
  } catch {
    return { nome: "anexos esperando o Drive", ok: false, detalhe: "não deu para contar" };
  }
}

async function coletaDosPortais(): Promise<Verificacao> {
  try {
    const contas = await db
      .select({ fabricante: schema.contaPortal.fabricante, ultimaColetaEm: schema.contaPortal.ultimaColetaEm })
      .from(schema.contaPortal)
      .where(
        sql`exists (select 1 from vinculo_portal v join usina u on u.id = v.usina_id
          where v.conta_portal_id = ${schema.contaPortal.id} and u.arquivada_em is null)`,
      );
    // Só o nome do fabricante: o apelido da conta é de quem cadastrou, e esta rota é pública.
    return verificarPortais(contas.map((c) => ({ apelido: c.fabricante, ultimaColetaEm: c.ultimaColetaEm })));
  } catch {
    return { nome: "coleta dos portais", ok: false, detalhe: "não deu para conferir" };
  }
}

function copiaLocalMaisNova(): number | null {
  try {
    const tempos = readdirSync("backups")
      .filter((n) => n.startsWith("selebi-") && n.endsWith(".sql.gz"))
      .map((n) => statSync(join("backups", n)).mtimeMs);
    return tempos.length ? Math.max(...tempos) : null;
  } catch {
    return null;
  }
}

export async function GET() {
  const verificacoes = [
    await verificarBanco(),
    await verificarDrive(),
    await anexosPendentes(),
    verificarColetor(lerEstadoColetor()),
    await coletaDosPortais(),
    verificarBackupLocal(copiaLocalMaisNova()),
    verificarBackupExterno(Boolean(senhaDoBackup()), lerEstadoEnvio()),
    verificarDisco(usoDoDisco("/")),
  ];
  const ok = verificacoes.every((v) => v.ok);
  return Response.json(
    { status: ok ? "ok" : "atencao", verificacoes },
    { status: ok ? 200 : 503, headers: { "cache-control": "no-store", "x-robots-tag": "noindex" } },
  );
}
