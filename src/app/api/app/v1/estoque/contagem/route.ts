import { exigirApp } from "@/app-movel/autenticacao";
import { ehUuid, falha, json, lerJson, muitasTentativas, texto } from "@/app-movel/http";
import { consumir, MINUTO } from "@/app-movel/limitador";
import { idClienteDoApp } from "@/app-movel/os-api";
import { pode } from "@/app-movel/permissoes";
import { ErroEstoque, lancarContagem } from "@/estoque/estoque";

export const dynamic = "force-dynamic";

/**
 * A contagem de inventário feita no celular (com o leitor de código de barras).
 *
 *   POST { idCliente, observacao?, enviadoEm?, linhas: [{ itemId, contado, ean?, contadoEm? }] }
 *     → { contagemId, itens, ajustes, mantidos, repetida }
 *
 * O saldo de cada item contado passa a ser o número contado; a diferença vira
 * ajuste no livro. Item não contado fica como está. `contadoEm` e `enviadoEm`
 * são a hora do celular: a contagem que esperou sinal não apaga o que entrou ou
 * saiu nesse meio-tempo (app 1.0.3 em diante). `ean` é o código lido para
 * um item que ainda não tinha: fica gravado nele. O `idCliente` torna o
 * reenvio da fila seguro. Só quem tem `estoque.contar` (adm e estoque).
 */
export async function POST(req: Request) {
  const usuario = await exigirApp(req);
  if (usuario instanceof Response) return usuario;
  if (!pode(usuario, "estoque.contar")) return falha(403, "sem_permissao", "Você não pode fazer contagem de estoque.");

  const limite = consumir(`estoque-contagem:${usuario.id}`, 20, 10 * MINUTO);
  if (!limite.ok) return muitasTentativas(limite.tenteEmSegundos);

  const corpo = await lerJson(req, 512_000);
  if (!corpo) return falha(400, "requisicao_invalida", "Não entendi o que foi enviado.");
  const idCliente = idClienteDoApp(corpo.idCliente);
  if (!idCliente) return falha(400, "validacao", "Falta o idCliente (UUID gerado no celular).");
  if (!Array.isArray(corpo.linhas) || corpo.linhas.length === 0 || corpo.linhas.length > 5000) {
    return falha(400, "validacao", "Conte pelo menos um item.");
  }
  const linhas = corpo.linhas
    .filter((l): l is Record<string, unknown> => Boolean(l) && typeof l === "object")
    .map((l) => ({
      itemId: typeof l.itemId === "string" && ehUuid(l.itemId) ? l.itemId : "",
      contado: l.contado,
      ean: typeof l.ean === "string" ? l.ean : null,
      contadoEm: l.contadoEm,
    }));

  try {
    const r = await lancarContagem(
      { id: usuario.id, empresaId: usuario.empresaId },
      { origem: "app", idCliente, observacao: texto(corpo.observacao, 300) || null, enviadoEm: corpo.enviadoEm, linhas },
    );
    return json(r, r.repetida ? 200 : 201);
  } catch (e) {
    if (e instanceof ErroEstoque) return falha(400, "validacao", e.message);
    throw e;
  }
}
