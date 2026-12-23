"use client";

import { Bell, CheckCheck } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";

import { marcarTudoComoLido } from "./avisos/actions";
import { IconeDoAviso } from "./avisos/icone";

interface Item {
  id: string;
  tipo: string;
  titulo: string;
  texto: string;
  lido: boolean;
  quando: string;
}

/** Pergunta de novo a cada minuto, só com a aba à vista. */
const INTERVALO_MS = 60_000;

/**
 * O sino: quantos avisos faltam ler e, ao abrir, quais são os últimos.
 *
 * É um link para `/avisos` que, com JavaScript, abre a lista ali mesmo. Aba
 * escondida não pergunta nada, e quando a sessão acaba ele para de perguntar.
 */
export function Sino({ naoLidos: doServidor }: { naoLidos: number }) {
  const [naoLidos, setNaoLidos] = useState(doServidor);
  const [aberto, setAberto] = useState(false);
  const [itens, setItens] = useState<Item[] | null>(null);
  const [falhou, setFalhou] = useState(false);
  const [marcando, iniciar] = useTransition();
  const caixa = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLAnchorElement>(null);
  const ultima = useRef(0);
  const semSessao = useRef(false);
  const caminho = usePathname();
  const router = useRouter();

  const perguntar = useCallback(async (comItens: boolean) => {
    if (semSessao.current) return;
    ultima.current = Date.now();
    try {
      const r = await fetch(`/api/avisos${comItens ? "?itens=1" : ""}`, { cache: "no-store" });
      // Sem cookie, a primeira barreira manda para o login: vem uma página, e não o JSON.
      if (r.status === 401 || r.redirected) {
        semSessao.current = true;
        setFalhou(comItens);
        return;
      }
      if (!r.ok) throw new Error(String(r.status));
      const d = (await r.json()) as { naoLidos: number; itens?: Item[] };
      setNaoLidos(d.naoLidos);
      if (d.itens) setItens(d.itens);
      setFalhou(false);
    } catch {
      if (comItens) setFalhou(true);
    }
  }, []);

  useEffect(() => setNaoLidos(doServidor), [doServidor]);
  useEffect(() => setAberto(false), [caminho]);

  useEffect(() => {
    const ronda = () => {
      if (document.visibilityState === "visible" && Date.now() - ultima.current > INTERVALO_MS / 2) void perguntar(false);
    };
    ultima.current = Date.now(); // o número acabou de vir com a página
    const relogio = setInterval(ronda, INTERVALO_MS);
    document.addEventListener("visibilitychange", ronda);
    return () => {
      clearInterval(relogio);
      document.removeEventListener("visibilitychange", ronda);
    };
  }, [perguntar]);

  useEffect(() => {
    if (!aberto) return;
    const fora = (e: MouseEvent) => {
      if (!caixa.current?.contains(e.target as Node)) setAberto(false);
    };
    const tecla = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setAberto(false);
      botao.current?.focus();
    };
    document.addEventListener("click", fora);
    window.addEventListener("keydown", tecla);
    return () => {
      document.removeEventListener("click", fora);
      window.removeEventListener("keydown", tecla);
    };
  }, [aberto]);

  return (
    <div className="sino" ref={caixa}>
      <a
        ref={botao}
        href="/avisos"
        className="sino-botao"
        aria-label={naoLidos ? `Avisos: ${naoLidos} por ler` : "Avisos"}
        aria-expanded={aberto}
        aria-haspopup="dialog"
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey) return; // abrir em outra aba continua valendo
          e.preventDefault();
          if (!aberto) void perguntar(true);
          setAberto(!aberto);
        }}
      >
        <Bell size={18} aria-hidden />
        {naoLidos > 0 && (
          <span className="sino-numero" aria-hidden>
            {naoLidos > 99 ? "99+" : naoLidos}
          </span>
        )}
      </a>

      {aberto && (
        <div className="sino-lista" role="dialog" aria-label="Avisos">
          <header>
            <strong>Avisos</strong>
            {naoLidos > 0 && (
              <button
                type="button"
                className="link-acao"
                disabled={marcando}
                onClick={() =>
                  iniciar(async () => {
                    await marcarTudoComoLido();
                    setNaoLidos(0);
                    setItens((atuais) => atuais?.map((i) => ({ ...i, lido: true })) ?? null);
                    router.refresh();
                  })
                }
              >
                <CheckCheck size={14} aria-hidden /> Marcar tudo como lido
              </button>
            )}
          </header>

          {falhou ? (
            <p className="sino-vazio">Não consegui buscar os avisos. Recarregue a página.</p>
          ) : itens === null ? (
            <p className="sino-vazio" aria-live="polite">
              Buscando…
            </p>
          ) : itens.length === 0 ? (
            <p className="sino-vazio">Nenhum aviso. Quando chegar trabalho para você, ele aparece aqui.</p>
          ) : (
            <ul className="avisos">
              {itens.map((i) => (
                <li key={i.id}>
                  <a href={`/avisos/abrir/${i.id}`} className={`aviso-item${i.lido ? "" : " por-ler"}`}>
                    <IconeDoAviso tipo={i.tipo} />
                    <span className="aviso-texto">
                      <strong>
                        {i.titulo}
                        {!i.lido && <span className="sr-only"> (por ler)</span>}
                      </strong>
                      {i.texto && <span>{i.texto}</span>}
                    </span>
                    <time>{i.quando}</time>
                  </a>
                </li>
              ))}
            </ul>
          )}

          <a href="/avisos" className="sino-todos">
            Ver todos
          </a>
        </div>
      )}
    </div>
  );
}
