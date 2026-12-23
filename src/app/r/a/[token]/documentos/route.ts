import { ipDe } from "@/app-movel/http";
import { consumir, MINUTO } from "@/app-movel/limitador";
import { abrirPortal, CORPO_MAXIMO, receberDoCliente } from "@/portal/portal";
import type { CodigoDoPortal } from "@/portal/regras";

import { responder } from "../responder";

/**
 * Cada envio ocupa memória até chegar ao Drive. Mais de três juntos esperam a
 * vez, e um projeto só não ocupa todas as vagas.
 */
const AO_MESMO_TEMPO = 3;
const POR_PROJETO = 2;
const recebendo: string[] = [];

/**
 * O documento que o cliente manda pelo acompanhamento.
 *
 * Fica em `/r/` porque ali não passa o `middleware.ts`, que guardaria uma cópia
 * do corpo na memória. O link é conferido **antes** de ler o arquivo: sem uma
 * chave que existe, ninguém faz o servidor carregar 40 MB.
 */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const volta = (codigo: CodigoDoPortal) => responder(req, token, codigo);

  if (!consumir(`acompanhar-envio:${ipDe(req)}`, 40, 10 * MINUTO).ok) return volta("espera");
  const portal = await abrirPortal(token);
  if (!portal) return new Response("Este link não vale mais. Peça um novo à empresa.", { status: 404 });
  if (Number(req.headers.get("content-length") ?? 0) > CORPO_MAXIMO) return volta("grande");
  const dele = recebendo.filter((id) => id === portal.projetoId).length;
  if (recebendo.length >= AO_MESMO_TEMPO || dele >= POR_PROJETO) return volta("espera");

  recebendo.push(portal.projetoId);
  try {
    const form = await req.formData();
    const arquivos = form.getAll("arquivo").filter((a): a is File => a instanceof File);
    return volta(await receberDoCliente(portal, String(form.get("tipo") ?? ""), arquivos));
  } catch (e) {
    console.error(`[acompanhamento] envio no projeto ${portal.projetoId} não chegou inteiro:`, e instanceof Error ? e.message : e);
    return volta("fora");
  } finally {
    recebendo.splice(recebendo.indexOf(portal.projetoId), 1);
  }
}
