import { usuarioAtual } from "@/auth/sessao";
import { contarNaoLidos, listarAvisos } from "@/avisos/avisos";
import { idadeDoAviso } from "@/avisos/regras";

export const dynamic = "force-dynamic";

const CABECALHOS = { "cache-control": "no-store" };

/** Quantos aparecem no sino; o resto fica na página de avisos. */
const NO_SINO = 8;

/**
 * O que o sino pergunta de minuto em minuto: quantos faltam ler e, quando a
 * pessoa abre, quais são os últimos (`?itens=1`).
 */
export async function GET(req: Request) {
  const usuario = await usuarioAtual();
  if (!usuario || usuario.deveTrocarSenha) return Response.json({ erro: "sem_sessao" }, { status: 401, headers: CABECALHOS });

  const comItens = new URL(req.url).searchParams.get("itens") === "1";
  const [naoLidos, lista] = await Promise.all([
    contarNaoLidos(usuario.id),
    comItens ? listarAvisos(usuario.id, { porPagina: NO_SINO }) : null,
  ]);
  const agora = new Date();
  return Response.json(
    {
      naoLidos,
      itens: lista?.itens.map((a) => ({
        id: a.id,
        tipo: a.tipo,
        titulo: a.titulo,
        texto: a.texto,
        lido: a.lido,
        quando: idadeDoAviso(a.criadoEm, agora),
      })),
    },
    { headers: CABECALHOS },
  );
}
