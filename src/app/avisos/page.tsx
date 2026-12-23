import { BellOff, CheckCheck } from "lucide-react";
import Link from "next/link";

import { exigirUsuario } from "@/auth/sessao";
import { contarNaoLidos, listarAvisos } from "@/avisos/avisos";
import { idadeDoAviso } from "@/avisos/regras";

import { Cabecalho, Vazio } from "../_ui";
import { endereco, Paginacao, paginaDe, POR_PAGINA } from "../_ui/paginacao";
import { marcarTudoComoLido } from "./actions";
import { IconeDoAviso } from "./icone";

export const dynamic = "force-dynamic";

/** Tudo que o sistema avisou a esta pessoa, com o que falta ler na frente. */
export default async function Avisos({ searchParams }: { searchParams: Promise<{ ver?: string; pagina?: string }> }) {
  const usuario = await exigirUsuario();
  const { ver, pagina: pedida } = await searchParams;
  const soNaoLidos = ver === "por-ler";

  const [porLer, { total }] = await Promise.all([
    contarNaoLidos(usuario.id),
    listarAvisos(usuario.id, { soNaoLidos, porPagina: 1 }),
  ]);
  const pagina = paginaDe(total, pedida, POR_PAGINA);
  const { itens } = await listarAvisos(usuario.id, { soNaoLidos, pagina: pagina.pagina, porPagina: POR_PAGINA });
  const agora = new Date();

  return (
    <main>
      <Cabecalho
        titulo="Avisos"
        meta={porLer === 0 ? "Tudo lido." : `${porLer.toLocaleString("pt-BR")} por ler`}
        acoes={
          porLer > 0 ? (
            <form action={marcarTudoComoLido}>
              <button type="submit" className="botao secundario">
                <CheckCheck size={15} aria-hidden /> Marcar tudo como lido
              </button>
            </form>
          ) : undefined
        }
      />

      <div className="pagina-corpo pilha" id="lista">
        <nav className="filtros" aria-label="Quais avisos">
          <Link href="/avisos" className={`filtro${soNaoLidos ? "" : " ativo"}`} aria-current={soNaoLidos ? undefined : "page"}>
            Todos
          </Link>
          <Link
            href="/avisos?ver=por-ler"
            className={`filtro${soNaoLidos ? " ativo" : ""}`}
            aria-current={soNaoLidos ? "page" : undefined}
          >
            Por ler <span className="filtro-n">{porLer}</span>
          </Link>
        </nav>

        {itens.length === 0 ? (
          <Vazio icone={<BellOff size={20} />} titulo={soNaoLidos ? "Nada por ler" : "Nenhum aviso ainda"}>
            Quando chegar trabalho para você, como um projeto na sua etapa ou uma OS nova, ele aparece aqui e no sino.
          </Vazio>
        ) : (
          <ul className="avisos">
            {itens.map((a) => (
              <li key={a.id}>
                {/* Endereço comum, e não <Link>: o Next buscaria antes do clique e marcaria como lido. */}
                <a href={`/avisos/abrir/${a.id}`} className={`aviso-item${a.lido ? "" : " por-ler"}`}>
                  <IconeDoAviso tipo={a.tipo} />
                  <span className="aviso-texto">
                    <strong>
                      {a.titulo}
                      {!a.lido && <span className="sr-only"> (por ler)</span>}
                    </strong>
                    {a.texto && <span>{a.texto}</span>}
                  </span>
                  <time dateTime={a.criadoEm.toISOString()}>{idadeDoAviso(a.criadoEm, agora)}</time>
                </a>
              </li>
            ))}
          </ul>
        )}

        <Paginacao {...pagina} rotulo="avisos" href={(n) => endereco("/avisos", { ver: soNaoLidos ? "por-ler" : undefined }, { pagina: n })} />
      </div>
    </main>
  );
}
