import {
  CalendarClock,
  Check,
  CircleAlert,
  CircleCheckBig,
  FileChartColumn,
  FileSignature,
  FileUp,
  Hourglass,
  IdCard,
  MessageCircle,
  Sun,
} from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { consumir, MINUTO } from "@/app-movel/limitador";
import { usuarioAtual } from "@/auth/sessao";
import { dataBr } from "@/datas";
import { abrirPortal, anotarVisita, montarAcompanhamento, type Acompanhamento } from "@/portal/portal";
import { respostaDoPortal } from "@/portal/regras";

import { GraficoGeracao } from "../../_inicio/grafico-geracao";
import { energia } from "../../formatar";
import { EnviarDocumento } from "./enviar";

export const dynamic = "force-dynamic";

/** Vai para a prévia do WhatsApp: sem nome de cliente. Fora de buscador, e o link não sai no "de onde veio". */
export const metadata: Metadata = {
  title: "Acompanhe o seu projeto de energia solar",
  description: "Veja em que passo está o seu projeto e mande os documentos por aqui.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/**
 * O acompanhamento do cliente: em que passo está, o que falta da parte dele e o
 * que já aconteceu, sem login e pensado para o celular.
 *
 * É a pergunta que mais chega no WhatsApp da empresa ("e aí, como está o meu
 * projeto?") respondida sozinha, e a foto do documento que ia parar numa conversa
 * entrando direto na pasta certa.
 */
export default async function Acompanhar({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ r?: string | string[] }>;
}) {
  const [{ token }, { r }, h] = await Promise.all([params, searchParams, headers()]);
  const ip = h.get("x-forwarded-for")?.split(",")[0].trim() || "local";
  if (!consumir(`acompanhar:${ip}`, 90, 10 * MINUTO).ok) {
    return (
      <main className="ac">
        <section className="ac-cartao ac-aviso-cheio">
          <CircleAlert size={28} aria-hidden />
          <h1>Muitas tentativas seguidas</h1>
          <p>Espere alguns minutos e abra o link de novo.</p>
        </section>
      </main>
    );
  }

  const portal = await abrirPortal(token);
  if (!portal) notFound();
  const [a, equipe] = await Promise.all([montarAcompanhamento(portal), usuarioAtual()]);
  // Quem é da equipe e abre para conferir não conta como visita do cliente.
  if (!equipe) await anotarVisita(portal.projetoId, h.get("user-agent") ?? "");

  const resposta = respostaDoPortal(typeof r === "string" ? r : undefined);
  const feitos = a.passos.filter((p) => p.situacao === "feito").length;
  const temParte = a.pedidos.length > 0 || a.dados.faltam.length > 0;

  return (
    <main className="ac">
      {/* Sem JavaScript, o campo do arquivo aparece no lugar do botão desenhado. */}
      <noscript>
        <style>{".ac-arquivo{position:static;width:auto;height:auto;opacity:1;clip-path:none}label.ac-botao{display:none}"}</style>
      </noscript>

      <header className="ac-topo">
        <div className="ac-marca">
          {a.empresa.logo ? (
            // eslint-disable-next-line @next/next/no-img-element -- logo guardada no banco, em data URL
            <img src={a.empresa.logo} alt={a.empresa.nome} />
          ) : (
            <strong>{a.empresa.nome}</strong>
          )}
        </div>
        <p className="ac-ola">Olá{a.cliente ? `, ${a.cliente}` : ""}</p>
        <h1>{a.topo.titulo}</h1>
        <p className="ac-resumo">{a.topo.texto}</p>
        {a.andando && (
          <div className="ac-trilha">
            <span className="ac-trilha-barras" aria-hidden>
              {a.passos.map((p) => (
                <span key={p.chave} className={`ac-${p.situacao}`} />
              ))}
            </span>
            <span className="ac-trilha-texto">
              Passo {Math.min(feitos + 1, a.passos.length)} de {a.passos.length}
              {a.sistema ? ` · ${a.sistema}` : ""}
            </span>
          </div>
        )}
      </header>

      {resposta && (
        <p id="resposta" className={`ac-resposta ${resposta.ok ? "ac-ok" : "ac-ruim"}`} role="status">
          {resposta.ok ? <CircleCheckBig size={19} aria-hidden /> : <CircleAlert size={19} aria-hidden />}
          {resposta.texto}
        </p>
      )}

      {a.contrato && (
        <section className="ac-cartao ac-destaque" aria-labelledby="ac-contrato">
          <h2 id="ac-contrato">
            <FileSignature size={19} aria-hidden /> O seu contrato
          </h2>
          <p>Leia com calma. Depois de assinar, mande logo abaixo, em “Contrato assinado”.</p>
          <a className="ac-botao" href={a.contrato} target="_blank" rel="noreferrer">
            Abrir o contrato
          </a>
        </section>
      )}

      {temParte && (
        <section className="ac-cartao ac-destaque" aria-labelledby="ac-parte">
          <h2 id="ac-parte">
            <FileUp size={19} aria-hidden /> O que falta da sua parte
          </h2>
          <ul className="ac-pedidos">
            {a.pedidos.map((p) => (
              <li key={p.tipo}>
                <h3>{p.titulo}</h3>
                <p>{p.pedido}.</p>
                {p.devolvido && (
                  <p className="ac-devolvido">
                    <CircleAlert size={16} aria-hidden />
                    <span>
                      <strong>O que você mandou não serviu.</strong> {p.devolvido}
                    </span>
                  </p>
                )}
                <EnviarDocumento token={token} tipo={p.tipo} rotulo={p.titulo} />
              </li>
            ))}
            {a.dados.faltam.length > 0 && (
              <li>
                <h3>
                  <IdCard size={17} aria-hidden /> Seus dados para o contrato
                </h3>
                <FormularioDeDados token={token} dados={a.dados} />
              </li>
            )}
          </ul>
        </section>
      )}

      {a.visitas.length > 0 && (
        <section className="ac-cartao" aria-labelledby="ac-visita">
          <h2 id="ac-visita">
            <CalendarClock size={19} aria-hidden /> {a.visitas.length > 1 ? "Visitas marcadas" : "Visita marcada"}
          </h2>
          <ul className="ac-visitas">
            {a.visitas.map((v) => (
              <li key={v.id}>
                <strong>{v.titulo}</strong>
                <span>{v.agora ? "Acontecendo agora" : maiuscula(v.quando)}</span>
                {v.quem && <span>Quem vai: {v.quem}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {a.geracao && <Geracao g={a.geracao} />}

      <section className="ac-cartao" aria-labelledby="ac-passos">
        <h2 id="ac-passos">Os passos do projeto</h2>
        <ol className="ac-passos">
          {a.passos.map((p) => (
            <li key={p.chave} className={`ac-${p.situacao}`} aria-current={p.situacao === "agora" ? "step" : undefined}>
              <span className="ac-passo-marca" aria-hidden>
                {p.situacao === "feito" && <Check size={14} strokeWidth={3} />}
              </span>
              <span className="ac-passo-nome">{p.nome}</span>
              <span className="ac-passo-quando">
                {p.situacao === "feito" ? (p.feitoEm ? dataBr(p.feitoEm) : "pronto") : p.situacao === "agora" && a.andando ? "agora" : ""}
              </span>
            </li>
          ))}
        </ol>
      </section>

      {(a.recebidos.length > 0 || a.outros.length > 0) && (
        <section className="ac-cartao" aria-labelledby="ac-recebidos">
          <h2 id="ac-recebidos">Documentos que já temos</h2>
          {a.recebidos.length > 0 ? (
            <ul className="ac-recebidos">
              {a.recebidos.map((d) => (
                <li key={d.tipo}>
                  {d.conferindo ? <Hourglass size={15} aria-hidden /> : <Check size={15} strokeWidth={2.6} aria-hidden />}
                  <span>{d.titulo}</span>
                  {d.quando && (
                    <small>
                      você mandou em {dataBr(d.quando)}
                      {d.conferindo && ", estamos conferindo"}
                    </small>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p>Ainda não recebemos nenhum documento.</p>
          )}
          {a.outros.length > 0 && (
            <details className="ac-dobra">
              <summary>Mandar outro arquivo</summary>
              <p>Faltou o verso, uma página, ou quer adiantar um documento? Mande por aqui.</p>
              <EnviarDocumento token={token} tipos={a.outros} rotulo="outro documento" />
            </details>
          )}
        </section>
      )}

      {a.relatorios.length > 0 && (
        <section className="ac-cartao" aria-labelledby="ac-relatorios">
          <h2 id="ac-relatorios">
            <FileChartColumn size={19} aria-hidden /> Relatórios
          </h2>
          <ul className="ac-links">
            {a.relatorios.map((x) => (
              <li key={x.link}>
                <a href={x.link} target="_blank" rel="noreferrer">
                  {x.titulo}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      <footer className="ac-pe">
        {a.whatsapp && (
          <a className="ac-botao ac-botao-whatsapp" href={a.whatsapp.link} target="_blank" rel="noreferrer">
            <MessageCircle size={18} aria-hidden /> Falar com {a.whatsapp.quem}
          </a>
        )}
        <p>
          Este link é só seu: quem tem ele vê o andamento do projeto. O que você manda por aqui vai para a pasta do seu
          projeto na {a.empresa.nome} e é usado só para ele.
        </p>
      </footer>
    </main>
  );
}

function maiuscula(texto: string): string {
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

/** Só os campos em branco no cadastro. A página não mostra nem troca o que já existe. */
function FormularioDeDados({ token, dados }: { token: string; dados: Acompanhamento["dados"] }) {
  const falta = new Set(dados.faltam);
  return (
    <form className="ac-dados" action={`/r/a/${encodeURIComponent(token)}/dados`} method="post">
      {falta.has("cpf") && (
        <label className="ac-campo">
          {dados.pj ? "CNPJ da empresa" : "CPF do titular"}
          <input name="documento" inputMode="numeric" required maxLength={dados.pj ? 18 : 14} autoComplete="off" placeholder={dados.pj ? "00.000.000/0000-00" : "000.000.000-00"} />
        </label>
      )}
      {falta.has("cep") && (
        <label className="ac-campo">
          CEP do imóvel das placas
          <input name="cep" inputMode="numeric" required maxLength={9} autoComplete="postal-code" placeholder="49000-000" />
        </label>
      )}
      {falta.has("endereco") && (
        <>
          <label className="ac-campo">
            Rua ou avenida
            <input name="logradouro" required maxLength={200} autoComplete="address-line1" />
          </label>
          <div className="ac-dupla">
            <label className="ac-campo">
              Número
              <input name="numero" required maxLength={20} autoComplete="off" />
            </label>
            <label className="ac-campo">
              Bairro
              <input name="bairro" required maxLength={120} autoComplete="address-level3" />
            </label>
          </div>
          <label className="ac-campo">
            Complemento <small>(se tiver)</small>
            <input name="complemento" maxLength={120} autoComplete="address-line2" />
          </label>
        </>
      )}
      <button type="submit" className="ac-botao">
        Salvar os dados
      </button>
    </form>
  );
}

function Geracao({ g }: { g: NonNullable<Acompanhamento["geracao"]> }) {
  const mes = energia(g.mes);
  const total = energia(g.total);
  return (
    <section className="ac-cartao" aria-labelledby="ac-geracao">
      <h2 id="ac-geracao">
        <Sun size={19} aria-hidden /> A sua usina
      </h2>
      <dl className="ac-numeros">
        <div>
          <dt>Neste mês</dt>
          <dd>
            {mes.numero} <small>{mes.unidade}</small>
          </dd>
        </div>
        <div>
          <dt>Desde {dataBr(g.desde)}</dt>
          <dd>
            {total.numero} <small>{total.unidade}</small>
          </dd>
        </div>
      </dl>
      <GraficoGeracao dias={g.dias} media={g.media} />
    </section>
  );
}
