import { ipDe, lerCorpo } from "@/app-movel/http";
import { consumir, MINUTO } from "@/app-movel/limitador";
import { abrirPortal, completarCadastro } from "@/portal/portal";

import { responder } from "../responder";

/** O CPF, o CEP e o endereço que faltam para o contrato, preenchidos pelo cliente. */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!consumir(`acompanhar-dados:${ipDe(req)}`, 20, 10 * MINUTO).ok) return responder(req, token, "espera");
  const portal = await abrirPortal(token);
  if (!portal) return new Response("Este link não vale mais. Peça um novo à empresa.", { status: 404 });
  // Poucas por hora em cada projeto: o formulário não serve para testar CPF.
  if (!consumir(`acompanhar-dados:${portal.projetoId}`, 8, 60 * MINUTO).ok) return responder(req, token, "espera");

  const form = new URLSearchParams((await lerCorpo(req, 16_384)) ?? "");
  const v = (campo: string) => form.get(campo) ?? "";
  try {
    return responder(
      req,
      token,
      await completarCadastro(portal, {
        documento: v("documento"),
        cep: v("cep"),
        logradouro: v("logradouro"),
        numero: v("numero"),
        complemento: v("complemento"),
        bairro: v("bairro"),
      }),
    );
  } catch (e) {
    console.error(`[acompanhamento] dados do projeto ${portal.projetoId} não gravaram:`, (e as { cause?: Error }).cause?.message ?? "erro");
    return responder(req, token, "conferir");
  }
}
