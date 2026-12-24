import { headers } from "next/headers";
import {
  CalendarClock,
  Camera,
  Check,
  CheckCircle2,
  ClipboardList,
  FileDown,
  FileText,
  History,
  Link2,
  ListChecks,
  MapPinned,
  MessageCircle,
  MessageSquare,
  Navigation,
  Package,
  PackageX,
  PauseCircle,
  Pencil,
  Phone,
  PlayCircle,
  Plus,
  RotateCcw,
  Route,
  Trash2,
  UserRound,
  UserX,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { datasIsoNoTexto } from "@/datas";
import { linkWhatsapp, numeroWhatsapp } from "@/documentos/cobranca";
import { materiaisDasOs } from "@/estoque/baixa";
import { previstosDasOs } from "@/estoque/previsto";
import { itensComSaldo, podeVerEstoque } from "@/estoque/estoque";
import { materiaisEmTexto, quantidadeLegivel } from "@/estoque/regras";
import { osSemMaterial } from "@/estoque/relatorios";
import { ErroOs, exigirAtorWeb, podeExecutar } from "@/os/acesso";
import { avisosDaVisita } from "@/os/aviso-cliente";
import {
  carregarOs,
  comentariosDaOs,
  lugaresPelaVisitaAnterior,
  nomeDeQuemRecebe,
  quemUsaOApp,
  tempoEmCampo,
} from "@/os/consultas";
import { destinoDaOs, linkDaRota } from "@/os/destino";
import { mensagemACaminho, mensagemDaVisita } from "@/os/mensagem-visita";
import {
  formatarDuracao,
  formatarInstante,
  formatarRelogio,
  relogioAgora,
  relogioParaCampo,
} from "@/os/relogio";
import {
  encerrada,
  MOTIVOS_CANCELAMENTO,
  MOTIVOS_NAO_ATENDIDA,
  MOTIVOS_PAUSA,
  MOTIVOS_REAGENDAMENTO,
  numeroOs,
  PRIORIDADE_ROTULO,
  RESULTADO_ROTULO,
  STATUS_ROTULO,
  TIPO_ROTULO,
} from "@/os/tipos";
import { enderecoDoPortal, garantirPortais } from "@/portal/portal";

import {
  abrirRetornoAction,
  acaoOsAction,
  agendarOsAction,
  agendarVisitaDeVoltaAction,
  anexarAction,
  avisarClienteAction,
  comentarOsAction,
  corrigirMaterialAction,
  usarPrevistoAction,
  registrarMaterialAction,
  removerMaterialAction,
  removerAnexoAction,
  renovarLinkAction,
} from "../actions";
import { Cabecalho, Caminho, Cartao, Dados } from "../../_ui";
import { BotaoWhatsapp } from "../../_ui/botao-whatsapp";
import { EscolherPessoa } from "../../_ui/escolher-pessoa";
import { iniciais } from "../../formatar";
import { BotaoDialogo, MenuAcoes, type AcaoDoMenu } from "./acoes";
import { FormMotivo, Historico, ItemChecklist } from "./partes";
import Trajeto from "./trajeto";

export const dynamic = "force-dynamic";

function soDigitos(t: string | null | undefined): string {
  return (t ?? "").replace(/\D/g, "");
}

export default async function DetalheOs({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; erro?: string }>;
}) {
  const ator = await exigirAtorWeb();
  const { id } = await params;
  const { ok, erro } = await searchParams;

  let os;
  try {
    os = await carregarOs(ator, id);
  } catch (e) {
    if (e instanceof ErroOs) notFound();
    throw e;
  }

  const fechada = encerrada(os.status);
  const [comentarios, daApp, materiais, estoque, previstos, semMaterial, lugares] = await Promise.all([
    comentariosDaOs(ator.empresaId, os.id),
    // Quem pode voltar na visita de volta também precisa da lista, mesmo sem ser gestão.
    ator.gestao || os.checklist.some((i) => i.agendar) ? quemUsaOApp(ator.empresaId) : Promise.resolve([]),
    materiaisDasOs(ator.empresaId, [os.id]),
    itensComSaldo(ator.empresaId),
    previstosDasOs(ator.empresaId, [os.id]),
    fechada ? [] : osSemMaterial(ator.empresaId),
    lugaresPelaVisitaAnterior(ator.empresaId, [os]),
  ]);
  const falta = semMaterial.find((o) => o.id === os.id)?.falta ?? [];
  // Quem já responde pela OS continua na lista, mesmo que a conta tenha mudado de papel.
  const pessoas: { id: string; nome: string; papel: string; usaApp: boolean }[] = [...daApp];
  if (os.responsavel && !pessoas.some((p) => p.id === os.responsavel!.id)) {
    pessoas.push({ id: os.responsavel.id, nome: os.responsavel.nome, papel: "", usaApp: true });
  }

  const executa = podeExecutar(ator, os);
  const gestao = ator.gestao;
  const podeResponder = executa && !fechada;
  const podeRemoverDe = (enviadoPorId: string | null) => gestao || enviadoPorId === ator.id;
  // Material: quem executa mexe enquanto a OS está aberta; concluída, só a gestão corrige.
  const podeMaterial = executa && os.status !== "cancelada" && (os.status !== "concluida" || gestao);
  const itensAtivos = estoque.filter((i) => i.ativo);

  const tempo = tempoEmCampo(os.eventos);
  // O mapa só aparece quando há o que mostrar: a OS está em campo, ou alguma
  // ação foi feita com GPS (saiu, chegou, concluiu).
  const mostrarTrajeto =
    os.status === "em_deslocamento" || os.status === "em_andamento" || os.eventos.some((e) => e.latitude !== null);
  const chegada = os.eventos.find((e) => e.tipo === "iniciada");
  const assinatura = os.anexos.find((a) => a.categoria === "assinatura");
  const avulsas = os.anexos.filter((a) => a.categoria !== "assinatura" && !a.checklistItemId);
  const obrigatorios = os.checklist.filter((i) => i.obrigatorio);
  const pendentes = obrigatorios.filter((i) => !i.concluido);
  // Itens deixados para a visita de volta, e se ela já foi aberta.
  const deixados = os.checklist.filter((i) => i.agendar);
  const visitaAberta = os.retornos.some((r) => r.descricao.startsWith("Visita de volta"));
  const feitos = obrigatorios.length
    ? obrigatorios.length - pendentes.length
    : os.checklist.filter((i) => i.concluido).length;
  const progressoChecklist = Math.round((feitos / Math.max(1, obrigatorios.length || os.checklist.length)) * 100);
  const agora = relogioAgora();
  const prazoVencido = !fechada && os.prazoSla !== null && os.prazoSla < agora;

  // Checklist agrupado por seção, na ordem em que foi pedido.
  const secoes: { nome: string; itens: typeof os.checklist }[] = [];
  for (const item of os.checklist) {
    const nome = item.secao ?? "Checklist";
    const ultima = secoes[secoes.length - 1];
    if (ultima?.nome === nome) ultima.itens.push(item);
    else secoes.push({ nome, itens: [item] });
  }

  // O link público do relatório precisa do endereço de fora (atrás do Caddy).
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "";
  const protocolo = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  const linkPublico = os.relatorioToken ? `${protocolo}://${host}/r/${os.relatorioToken}` : null;
  const wa = numeroWhatsapp(os.cliente.telefone);
  const primeiroNome = os.cliente.nome.split(" ")[0];
  const mensagemWa = linkPublico
    ? `Olá, ${primeiroNome}! Segue o relatório do atendimento (OS ${numeroOs(os.numero)}) da ${os.empresa.nome}: ${linkPublico}`
    : "";

  // O aviso da visita: antes, para confirmar que tem alguém no local; depois, que o técnico saiu.
  const visita = { cliente: os.cliente, empresa: os.empresa.nome, tipo: os.tipo, tecnico: os.responsavel?.nome ?? null };
  const diaMarcado = os.status === "agendada" ? os.agendadaPara : null;
  let linkDoAviso: string | null = null;
  let avisadoEm: Date | null = null;
  if (wa && os.status === "em_deslocamento") linkDoAviso = linkWhatsapp(wa, mensagemACaminho(visita));
  if (wa && diaMarcado && diaMarcado.toISOString().slice(0, 10) >= agora.toISOString().slice(0, 10)) {
    // O link do acompanhamento abre os papéis do cliente: só a gestão manda.
    const portal =
      gestao && os.projetoId ? (await garantirPortais(ator.empresaId, [os.projetoId], ator.id)).get(os.projetoId) : undefined;
    const link = portal ? enderecoDoPortal(`${protocolo}://${host}`, portal.token) : null;
    linkDoAviso = linkWhatsapp(wa, mensagemDaVisita({ ...visita, agendadaPara: diaMarcado, link }, agora));
    avisadoEm = (await avisosDaVisita([os])).get(os.id) ?? null;
  }

  const endereco = [
    [os.cliente.logradouro, os.cliente.numero].filter(Boolean).join(", "),
    os.cliente.bairro,
    [os.cliente.cidade, os.cliente.uf].filter(Boolean).join(" - "),
  ]
    .filter(Boolean)
    .join(" · ");
  // O botão "Rota" abre o Google Maps já com o caminho traçado até a casa do cliente.
  const visitaAnterior = lugares.get(os.id);
  const mapaCliente = linkDaRota(destinoDaOs(os.cliente, os.usina, visitaAnterior));

  /** O caminho da OS, como no ServiceTitan: onde ela está entre abrir e concluir. */
  const PASSOS = [
    { id: "aberta", nome: "A agendar" },
    { id: "agendada", nome: "Agendada" },
    { id: "em_deslocamento", nome: "A caminho" },
    { id: "em_andamento", nome: "Em atendimento" },
    { id: "concluida", nome: "Concluída" },
  ];
  const passoAtual =
    os.status === "concluida"
      ? PASSOS.length
      : os.status === "aguardando_peca"
        ? 3
        : Math.max(0, PASSOS.findIndex((p) => p.id === os.status));

  // Toda resposta do servidor (feito ou recusado) faz o menu e as janelinhas
  // nascerem de novo: a janelinha aberta fecha e a mensagem aparece.
  const chave = `${os.status}|${os.eventos.length}|${ok ?? ""}|${erro ?? ""}`;
  const ultimaPausa = [...os.eventos].reverse().find((e) => e.tipo === "pausada");
  const motivoPausa = ((ultimaPausa?.dados ?? {}) as { motivo?: string }).motivo;

  const formEditar = (
    <form action={acaoOsAction.bind(null, os.id)} className="form-ficha compacto">
      <input type="hidden" name="acao" value="editar" />
      <label>
        Descrição
        <textarea name="descricao" rows={4} defaultValue={os.descricao} maxLength={4000} />
      </label>
      <div className="dupla">
        <label>
          Prioridade
          <select name="prioridade" defaultValue={os.prioridade}>
            {Object.entries(PRIORIDADE_ROTULO).map(([v, r]) => (
              <option key={v} value={v}>
                {r}
              </option>
            ))}
          </select>
        </label>
        <label>
          Prazo
          <input type="datetime-local" name="prazoSla" defaultValue={relogioParaCampo(os.prazoSla)} />
        </label>
      </div>
      <div className="ficha-acoes">
        <button type="submit">Salvar</button>
      </div>
    </form>
  );

  const formResponsavel = (
    <form action={acaoOsAction.bind(null, os.id)} className="form-ficha compacto">
      <input type="hidden" name="acao" value="atribuir" />
      <div className="entrada entrada-pessoa">
        <span className="entrada-rotulo">Quem atende</span>
        <EscolherPessoa name="responsavelId" pessoas={pessoas} inicial={os.responsavel?.id ?? ""} vazio="Ninguém" rotulo="Quem atende" />
      </div>
      <div className="ficha-acoes">
        <button type="submit">Salvar</button>
      </div>
    </form>
  );

  /** Agendar e reagendar: quem vai e quando, e o motivo quando já havia data. */
  const formAgendar = (
    <form action={agendarOsAction.bind(null, os.id)} className="form-agendar">
      {gestao && (
        <div className="entrada entrada-pessoa">
          <span className="entrada-rotulo">Quem vai</span>
          <EscolherPessoa
            name="responsavelId"
            pessoas={pessoas}
            inicial={os.responsavel?.id ?? ""}
            vazio={pessoas.length ? "Ninguém ainda" : "Ninguém pode usar o app ainda"}
            rotulo="Quem vai"
          />
        </div>
      )}
      <label className="entrada">
        <span className="entrada-rotulo">Dia e hora</span>
        <input type="datetime-local" name="agendadaPara" defaultValue={relogioParaCampo(os.agendadaPara)} required />
      </label>
      {os.agendadaPara && (
        <>
          <label className="entrada">
            <span className="entrada-rotulo">Motivo do reagendamento</span>
            <select name="motivo" required defaultValue="">
              <option value="" disabled>
                Escolha…
              </option>
              {MOTIVOS_REAGENDAMENTO.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          <label className="entrada">
            <span className="entrada-rotulo">
              Detalhe <span className="entrada-opcional">(obrigatório em “Outro”)</span>
            </span>
            <input type="text" name="motivoDetalhe" maxLength={400} />
          </label>
        </>
      )}
      <button type="submit" className="botao">
        <CalendarClock size={15} aria-hidden /> {os.agendadaPara ? "Reagendar" : "Agendar"}
      </button>
    </form>
  );

  const formConcluir = (
    <form action={acaoOsAction.bind(null, os.id)} className="form-ficha compacto">
      <input type="hidden" name="acao" value="concluir" />
      {pendentes.length > 0 && (
        <p className="nota alerta-nota">
          {pendentes.length === 1 ? "Falta 1 item obrigatório" : `Faltam ${pendentes.length} itens obrigatórios`} do
          checklist — a conclusão vai ser recusada até eles serem cumpridos.
        </p>
      )}
      <div className="linha-radios">
        <label>
          <input type="radio" name="resultado" value="resolvido" defaultChecked /> Resolvido
        </label>
        <label>
          <input type="radio" name="resultado" value="nao_resolvido" /> Não resolvido — precisa voltar
        </label>
      </div>
      <label>
        Laudo técnico
        <textarea
          name="laudo"
          rows={4}
          defaultValue={os.laudo ?? ""}
          placeholder="O que foi encontrado e o que foi feito. Obrigatório se não resolveu."
          maxLength={8000}
        />
      </label>
      <label>
        Quem recebeu / assinou pelo cliente
        <input type="text" name="assinaturaNome" defaultValue={os.assinaturaNome ?? ""} maxLength={200} />
      </label>
      {deixados.length > 0 && (
        <CamposVisitaDeVolta
          deixados={deixados.map((i) => i.descricao)}
          pessoas={pessoas}
          padrao={os.responsavelId}
          obrigatorio={false}
        />
      )}
      <div className="ficha-acoes">
        <button type="submit">Concluir OS</button>
      </div>
    </form>
  );

  // O que não é o próximo passo: secundário ou perigoso, no menu "Mais".
  const maisAcoes: AcaoDoMenu[] = [];
  if (gestao && !fechada) {
    maisAcoes.push({
      id: "editar",
      rotulo: "Editar descrição, prioridade e prazo",
      icone: <Pencil size={15} aria-hidden />,
      titulo: "Editar dados da OS",
      conteudo: formEditar,
    });
    maisAcoes.push({
      id: "responsavel",
      rotulo: os.responsavel ? "Trocar responsável" : "Definir responsável",
      icone: <UserRound size={15} aria-hidden />,
      titulo: os.responsavel ? "Trocar responsável" : "Definir responsável",
      descricao: "Quem recebe o aviso no app e aparece na agenda.",
      conteudo: formResponsavel,
    });
  }
  if (gestao && (os.status === "agendada" || os.status === "aguardando_peca")) {
    maisAcoes.push({
      id: "reagendar",
      rotulo: "Reagendar",
      icone: <CalendarClock size={15} aria-hidden />,
      titulo: "Reagendar",
      descricao: "O responsável recebe o aviso da nova data.",
      conteudo: formAgendar,
    });
  }
  if (executa && os.status === "em_andamento") {
    maisAcoes.push({
      id: "pausar",
      rotulo: "Pausar (aguardando peça ou cliente)",
      icone: <PauseCircle size={15} aria-hidden />,
      titulo: "Pausar o atendimento",
      descricao: "A OS fica parada até alguém retomar. O motivo vai para o histórico.",
      conteudo: <FormMotivo osId={os.id} acao="pausar" motivos={MOTIVOS_PAUSA} botao="Pausar" />,
    });
  }
  if (executa && ["agendada", "em_deslocamento", "em_andamento"].includes(os.status)) {
    maisAcoes.push({
      id: "nao_atendida",
      rotulo: "Não foi possível atender",
      icone: <UserX size={15} aria-hidden />,
      titulo: "Não foi possível atender",
      descricao: "A OS volta para a fila “A agendar”, sem data, com o motivo no histórico.",
      conteudo: <FormMotivo osId={os.id} acao="nao_atendida" motivos={MOTIVOS_NAO_ATENDIDA} botao="Registrar" />,
    });
  }
  if (gestao && linkPublico) {
    maisAcoes.push({
      id: "novo_link",
      rotulo: "Gerar outro link do relatório",
      icone: <Link2 size={15} aria-hidden />,
      titulo: "Gerar outro link do relatório",
      descricao: "O link atual para de abrir. Use se ele foi parar com quem não devia.",
      conteudo: (
        <form action={renovarLinkAction.bind(null, os.id)} className="ficha-acoes">
          <button type="submit">Gerar outro link</button>
        </form>
      ),
    });
  }
  if (gestao && fechada) {
    maisAcoes.push({
      id: "reabrir",
      rotulo: "Reabrir a OS",
      icone: <RotateCcw size={15} aria-hidden />,
      titulo: "Reabrir a OS",
      conteudo: (
        <FormMotivo osId={os.id} acao="reabrir" motivos={["Cliente reclamou", "Concluída por engano", "Outro"]} botao="Reabrir" />
      ),
    });
  }
  if (gestao && !fechada) {
    maisAcoes.push({
      id: "cancelar",
      rotulo: "Cancelar a OS",
      icone: <XCircle size={15} aria-hidden />,
      perigo: true,
      titulo: "Cancelar a OS",
      descricao: "A OS sai da agenda e da fila. Dá para reabrir depois, com motivo.",
      conteudo: <FormMotivo osId={os.id} acao="cancelar" motivos={MOTIVOS_CANCELAMENTO} botao="Cancelar OS" perigo />,
    });
  }

  return (
    <main className="registro registro-os">
      <Cabecalho
        trilha={[{ href: "/os", rotulo: "Ordens de serviço" }]}
        titulo={`OS ${numeroOs(os.numero)}`}
        selos={
          <>
            <span className={`pilula st-${os.status}`}>{STATUS_ROTULO[os.status] ?? os.status}</span>
            {os.prioridade !== "normal" && (
              <span className={`pilula pr-${os.prioridade}`}>{PRIORIDADE_ROTULO[os.prioridade] ?? os.prioridade}</span>
            )}
          </>
        }
        meta={
          <>
            <span>{TIPO_ROTULO[os.tipo] ?? os.tipo}</span>
            <span className="meta-pessoa">
              <UserRound size={14} aria-hidden /> {os.cliente.nome}
            </span>
            <span className={`meta-pessoa${prazoVencido ? " texto-perigo" : ""}`}>
              <CalendarClock size={14} aria-hidden />
              {os.agendadaPara ? formatarRelogio(os.agendadaPara) : "sem data"}
              {prazoVencido ? " · prazo vencido" : ""}
            </span>
          </>
        }
        acoes={
          <>
            <a href={`/os/${os.id}/relatorio`} className="botao secundario" target="_blank" rel="noopener">
              <FileDown size={15} aria-hidden /> PDF
            </a>
            <MenuAcoes key={chave} acoes={maisAcoes} />
          </>
        }
      />

      <div className="faixa-caminho">
        {os.status !== "cancelada" && <Caminho etapas={PASSOS} atual={passoAtual} rotuloAtual="situação atual" />}
      </div>

      {ok && <p className="aviso ok">{ok}</p>}
      {erro && (
        <p className="aviso erro" role="alert">
          {erro}
        </p>
      )}
      {falta.length > 0 && (
        <p className="aviso atencao">
          <PackageX size={15} aria-hidden /> <strong>Falta material no estoque para esta OS:</strong> {materiaisEmTexto(falta, 4)}.
          {podeVerEstoque(ator.papel) && (
            <>
              {" "}
              <Link href="/estoque/analise?ver=compras">Ver o que comprar</Link>
            </>
          )}
        </p>
      )}

      {/* O próximo passo: uma ação principal, a que a situação da OS pede agora. */}
      <section className={`agora agora-${os.status}`} aria-labelledby="agora-titulo" key={`agora-${chave}`}>
        <span className="agora-icone" aria-hidden>
          {os.status === "aberta" ? (
            <CalendarClock size={20} />
          ) : os.status === "agendada" ? (
            <Navigation size={20} />
          ) : os.status === "em_deslocamento" ? (
            <MapPinned size={20} />
          ) : os.status === "em_andamento" ? (
            <PlayCircle size={20} />
          ) : os.status === "aguardando_peca" ? (
            <PauseCircle size={20} />
          ) : os.status === "concluida" ? (
            <CheckCircle2 size={20} />
          ) : (
            <XCircle size={20} />
          )}
        </span>

        <div className="agora-texto">
          <span className="agora-rotulo">Agora</span>
          {os.status === "aberta" && (
            <>
              <h2 id="agora-titulo">{gestao ? "Agende o atendimento" : "Esperando o escritório agendar"}</h2>
              <p>
                {gestao
                  ? "Escolha quem vai e quando. A pessoa recebe o aviso no app e a OS entra na agenda."
                  : "Se já for atender, marque a saída ou comece o atendimento."}
                {prazoVencido && <strong className="texto-perigo"> O prazo já venceu.</strong>}
              </p>
            </>
          )}
          {os.status === "agendada" && (
            <>
              <h2 id="agora-titulo">
                Agendada para {os.agendadaPara ? formatarRelogio(os.agendadaPara) : "—"}
                {os.responsavel ? ` com ${os.responsavel.nome.split(" ")[0]}` : ""}
              </h2>
              <p>
                {avisadoEm
                  ? `O cliente foi avisado deste dia em ${formatarInstante(avisadoEm, false).replace(" ", " às ")}. `
                  : linkDoAviso
                    ? "O cliente ainda não foi avisado deste dia. "
                    : ""}
                Ao sair para o local, marque a saída: o tempo de deslocamento fica registrado.
              </p>
            </>
          )}
          {os.status === "em_deslocamento" && (
            <>
              <h2 id="agora-titulo">A caminho do cliente</h2>
              <p>Ao chegar, comece o atendimento. A chegada fica marcada com a hora e o lugar.</p>
            </>
          )}
          {os.status === "em_andamento" && (
            <>
              <h2 id="agora-titulo">
                Em atendimento{tempo.ms ? ` há ${formatarDuracao(tempo.ms)}` : ""}
              </h2>
              <p>
                {os.checklist.length === 0
                  ? "Quando terminar, conclua com o laudo e o nome de quem recebeu."
                  : pendentes.length === 0
                    ? "Checklist completo. Falta concluir com o laudo e o nome de quem recebeu."
                    : `Faltam ${pendentes.length} ${pendentes.length === 1 ? "item obrigatório" : "itens obrigatórios"} do checklist antes de concluir.`}
              </p>
              {os.checklist.length > 0 && (
                <span className="agora-progresso" title={`${feitos} de ${obrigatorios.length || os.checklist.length}`}>
                  <span className="progresso-trilho">
                    <span style={{ width: `${progressoChecklist}%` }} />
                  </span>
                  <span>
                    {feitos}/{obrigatorios.length || os.checklist.length} {obrigatorios.length ? "obrigatórios" : "itens"}
                  </span>
                </span>
              )}
            </>
          )}
          {os.status === "aguardando_peca" && (
            <>
              <h2 id="agora-titulo">Pausada</h2>
              <p>{motivoPausa ? `Motivo: ${motivoPausa}.` : "Aguardando peça ou o cliente."} Quando der para seguir, retome.</p>
            </>
          )}
          {os.status === "concluida" && (
            <>
              <h2 id="agora-titulo">
                Concluída {os.concluidaEm ? `em ${formatarInstante(os.concluidaEm, false)}` : ""}
                {os.resultado && (
                  <span className={`pilula ${os.resultado === "resolvido" ? "st-concluida" : "st-aguardando_peca"}`}>
                    {RESULTADO_ROTULO[os.resultado] ?? os.resultado}
                  </span>
                )}
              </h2>
              <p>
                {os.assinaturaNome ? `Recebido por ${os.assinaturaNome}. ` : ""}
                {linkPublico ? "Mande o relatório para o cliente: ele abre o link sem precisar de login." : ""}
              </p>
              {os.laudo && <p className="agora-laudo">{os.laudo}</p>}
              {os.retornos.length > 0 && (
                <p className="nota">
                  Retorno:{" "}
                  {os.retornos.map((r) => (
                    <Link key={r.id} href={`/os/${r.id}`}>
                      {numeroOs(r.numero)} ({STATUS_ROTULO[r.status]?.toLowerCase()})
                    </Link>
                  ))}
                </p>
              )}
            </>
          )}
          {os.status === "cancelada" && (
            <>
              <h2 id="agora-titulo">Cancelada</h2>
              <p>Esta OS não está mais na agenda nem na fila. O motivo está no histórico.</p>
            </>
          )}
        </div>

        <div className="agora-acoes">
          {os.status === "aberta" && gestao && formAgendar}
          {os.status === "aberta" && !gestao && executa && (
            <>
              <form action={acaoOsAction.bind(null, os.id)}>
                <input type="hidden" name="acao" value="iniciar" />
                <button type="submit" className="botao">
                  <PlayCircle size={15} aria-hidden /> Iniciar atendimento
                </button>
              </form>
              <form action={acaoOsAction.bind(null, os.id)}>
                <input type="hidden" name="acao" value="deslocamento" />
                <button type="submit" className="botao secundario">
                  Saiu para o local
                </button>
              </form>
            </>
          )}
          {os.status === "agendada" && executa && (
            <>
              <form action={acaoOsAction.bind(null, os.id)}>
                <input type="hidden" name="acao" value="deslocamento" />
                <button type="submit" className="botao">
                  <Navigation size={15} aria-hidden /> Saiu para o local
                </button>
              </form>
              <form action={acaoOsAction.bind(null, os.id)}>
                <input type="hidden" name="acao" value="iniciar" />
                <button type="submit" className="botao secundario">
                  Já estou lá: iniciar
                </button>
              </form>
            </>
          )}
          {os.status === "em_deslocamento" && executa && (
            <form action={acaoOsAction.bind(null, os.id)}>
              <input type="hidden" name="acao" value="iniciar" />
              <button type="submit" className="botao">
                <MapPinned size={15} aria-hidden /> Cheguei: iniciar atendimento
              </button>
            </form>
          )}
          {linkDoAviso && (
            <BotaoWhatsapp
              link={linkDoAviso}
              rotulo={os.status === "em_deslocamento" ? "Dizer que está a caminho" : avisadoEm ? "Avisar o cliente de novo" : "Avisar o cliente"}
              classe={avisadoEm ? "botao secundario" : "botao botao-whatsapp"}
              anotar={os.status === "agendada" ? avisarClienteAction.bind(null, os.id) : undefined}
            />
          )}
          {os.status === "em_andamento" && executa && (
            <>
              <BotaoDialogo
                key={`concluir-${chave}`}
                rotulo="Concluir OS"
                icone={<CheckCircle2 size={15} aria-hidden />}
                classe="botao"
                titulo="Concluir a OS"
                descricao="O laudo e o nome de quem recebeu vão para o relatório do cliente."
              >
                {formConcluir}
              </BotaoDialogo>
              {pendentes.length > 0 && (
                <a href="#checklist" className="botao secundario">
                  <ListChecks size={15} aria-hidden /> Ver o que falta
                </a>
              )}
            </>
          )}
          {os.status === "aguardando_peca" && executa && (
            <form action={acaoOsAction.bind(null, os.id)}>
              <input type="hidden" name="acao" value="retomar" />
              <button type="submit" className="botao">
                <PlayCircle size={15} aria-hidden /> Retomar atendimento
              </button>
            </form>
          )}
          {os.status === "concluida" && (
            <>
              {linkPublico && wa && (
                <a
                  href={`https://wa.me/${wa}?text=${encodeURIComponent(mensagemWa)}`}
                  className="botao botao-whatsapp"
                  target="_blank"
                  rel="noopener"
                >
                  <MessageCircle size={15} aria-hidden /> Enviar relatório pelo WhatsApp
                </a>
              )}
              <a href={`/os/${os.id}/relatorio`} className="botao secundario" target="_blank" rel="noopener">
                <FileDown size={15} aria-hidden /> Baixar PDF
              </a>
              {gestao && os.resultado === "nao_resolvido" && os.retornos.length === 0 && (
                <form action={abrirRetornoAction.bind(null, os.id)}>
                  <button type="submit" className="botao secundario">
                    Abrir OS de retorno
                  </button>
                </form>
              )}
            </>
          )}
          {os.status === "cancelada" && gestao && (
            <BotaoDialogo key={`reabrir-${chave}`} rotulo="Reabrir" icone={<RotateCcw size={15} aria-hidden />} titulo="Reabrir a OS">
              <FormMotivo osId={os.id} acao="reabrir" motivos={["Cliente reclamou", "Concluída por engano", "Outro"]} botao="Reabrir" />
            </BotaoDialogo>
          )}
        </div>
      </section>

      {gestao && os.status === "concluida" && deixados.length > 0 && !visitaAberta && (
        <div className="registro-aviso">
          <Cartao titulo="Visita de volta" icone={<CalendarClock size={16} />} destaque>
            <form action={agendarVisitaDeVoltaAction.bind(null, os.id)} className="form-ficha compacto">
              <CamposVisitaDeVolta
                deixados={deixados.map((i) => i.descricao)}
                pessoas={pessoas}
                padrao={os.responsavelId}
                obrigatorio
              />
              <div className="ficha-acoes">
                <button type="submit">Abrir a visita de volta</button>
              </div>
            </form>
          </Cartao>
        </div>
      )}

      <div className="registro-grade">
        <div className="registro-principal">
          <Cartao titulo="Solicitação" icone={<FileText size={16} />}>
            <p className="descricao-os">{datasIsoNoTexto(os.descricao)}</p>
          </Cartao>

          <Cartao
            id="checklist"
            titulo="Checklist"
            icone={<ListChecks size={16} />}
            contador={
              obrigatorios.length
                ? `${obrigatorios.length - pendentes.length}/${obrigatorios.length} obrigatórios`
                : `${os.checklist.filter((i) => i.concluido).length}/${os.checklist.length}`
            }
            acao={
              os.checklist.length > 0 ? (
                <span className="progresso" aria-hidden>
                  <span style={{ width: `${progressoChecklist}%` }} />
                </span>
              ) : null
            }
          >
            {os.checklist.length === 0 ? (
              <p className="nota">Esta OS não tem checklist — o modelo do tipo dela está vazio.</p>
            ) : (
              secoes.map((secao) => (
                <div key={secao.nome} className="secao-checklist">
                  {secoes.length > 1 && <h3>{secao.nome}</h3>}
                  <ul className="itens-os">
                    {secao.itens.map((item) => (
                      <ItemChecklist key={item.id} osId={os.id} item={item} podeResponder={podeResponder} podeRemoverDe={podeRemoverDe} />
                    ))}
                  </ul>
                </div>
              ))
            )}
          </Cartao>

          <Cartao id="anexos" titulo="Outras fotos e assinatura" icone={<Camera size={16} />} contador={avulsas.length + (assinatura ? 1 : 0)}>
            {avulsas.length === 0 && !assinatura && <p className="nota">Nenhum anexo fora do checklist.</p>}
            {(avulsas.length > 0 || assinatura) && (
              <div className="fotos-item">
                {[...avulsas, ...(assinatura ? [assinatura] : [])].map((a) => (
                  <figure key={a.id}>
                    <a href={`/os/anexo/${a.id}`} target="_blank" rel="noopener">
                      {/* eslint-disable-next-line @next/next/no-img-element -- vem do Drive pelo proxy autenticado */}
                      <img src={`/os/anexo/${a.id}`} alt={a.categoria === "assinatura" ? "Assinatura do cliente" : "Foto"} loading="lazy" />
                    </a>
                    <figcaption>
                      {a.categoria === "assinatura" ? "Assinatura · " : ""}
                      {a.capturadoEm ? formatarInstante(a.capturadoEm, false) : ""}
                      {a.enviadoPor ? ` · ${a.enviadoPor.nome}` : ""}
                      {podeResponder && podeRemoverDe(a.enviadoPorId) && (
                        <form action={removerAnexoAction.bind(null, os.id, a.id)} className="form-mini">
                          <button type="submit" className="link-perigo">
                            tirar
                          </button>
                        </form>
                      )}
                    </figcaption>
                  </figure>
                ))}
              </div>
            )}
            {podeResponder && (
              <form action={anexarAction.bind(null, os.id)} className="form-foto">
                <select name="categoria" defaultValue="foto" aria-label="Tipo de anexo">
                  <option value="foto">Foto</option>
                  <option value="assinatura">Assinatura do cliente (imagem)</option>
                  <option value="documento">Documento (PDF ou imagem)</option>
                </select>
                <input type="file" name="arquivo" accept="image/jpeg,image/png,application/pdf" multiple required />
                <button type="submit" className="botao secundario">
                  Enviar
                </button>
              </form>
            )}
          </Cartao>

          <Cartao
            id="material"
            titulo="Material usado"
            icone={<Package size={16} />}
            contador={materiais.length || undefined}
            ajuda="Cada material ou equipamento registrado aqui (ou no app) sai do estoque na hora. Corrigir a quantidade ou tirar o item devolve a diferença; cancelar a OS devolve tudo. O previsto (o kit do projeto, na instalação) não desconta nada até ser registrado."
          >
            {previstos.length > 0 && (
              <div className="es-previsto">
                <div className="es-previsto-topo">
                  <strong>Previsto no kit</strong>
                  {podeMaterial && previstos.some((p) => p.itemId && !materiais.some((m) => m.itemId === p.itemId)) && (
                    <form action={usarPrevistoAction.bind(null, os.id)}>
                      <button type="submit" className="botao secundario">
                        <Check size={14} aria-hidden /> Usar o previsto
                      </button>
                    </form>
                  )}
                </div>
                <ul className="es-previsto-lista">
                  {previstos.map((p) => {
                    const usado = p.itemId ? materiais.find((m) => m.itemId === p.itemId) : undefined;
                    const semSaldo = usado ? undefined : falta.find((x) => x.itemId === p.itemId);
                    return (
                      <li key={p.id} className={usado ? "feito" : ""}>
                        <span>
                          {quantidadeLegivel(p.quantidade)} {p.item?.unidade ?? p.unidade} · {p.item?.nome ?? p.descricao}
                        </span>
                        <small className={semSaldo ? "texto-atencao" : undefined}>
                          {usado
                            ? `registrado: ${quantidadeLegivel(usado.quantidade)}`
                            : semSaldo
                              ? `faltam ${quantidadeLegivel(semSaldo.quantidade)} no estoque`
                              : p.itemId
                                ? "ainda não registrado"
                                : "não está no estoque"}
                        </small>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            {materiais.length === 0 ? (
              <p className="nota">
                {os.status === "cancelada"
                  ? "OS cancelada: nada saiu do estoque."
                  : podeMaterial
                    ? "Nada registrado ainda. O que for usado aqui sai do estoque na hora."
                    : "Nenhum material registrado nesta OS."}
              </p>
            ) : (
              <ul className="es-material-lista">
                {materiais.map((m) => (
                  <li key={m.id}>
                    <div className="es-item">
                      <strong>{m.item.nome}</strong>
                      <span className="es-item-meta">
                        <span>{m.registrador?.nome ?? "—"}</span>
                        <span>{formatarInstante(m.registradoEm, false)}</span>
                        {m.observacao && <span>{m.observacao}</span>}
                      </span>
                    </div>
                    {podeMaterial ? (
                      <div className="es-material-qtd">
                        <form action={corrigirMaterialAction.bind(null, os.id, m.id)} className="es-material-qtd">
                          <input
                            className="es-campo num"
                            name="quantidade"
                            inputMode="decimal"
                            defaultValue={quantidadeLegivel(m.quantidade)}
                            aria-label={`Quantidade de ${m.item.nome}`}
                            required
                          />
                          <span className="es-saldo-un">{m.item.unidade}</span>
                          <button type="submit" className="botao-icone" title="Salvar a quantidade" aria-label={`Salvar a quantidade de ${m.item.nome}`}>
                            <Check size={15} aria-hidden />
                          </button>
                        </form>
                        <form action={removerMaterialAction.bind(null, os.id, m.id)}>
                          <button type="submit" className="botao-icone perigo" title="Tirar da OS (volta para o estoque)" aria-label={`Tirar ${m.item.nome} da OS`}>
                            <Trash2 size={15} aria-hidden />
                          </button>
                        </form>
                      </div>
                    ) : (
                      <span className="es-saldo-linha">
                        <span className="es-saldo-valor">{quantidadeLegivel(m.quantidade)}</span>
                        <span className="es-saldo-un">{m.item.unidade}</span>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {podeMaterial &&
              (itensAtivos.length === 0 ? (
                <p className="nota">
                  O estoque ainda não tem itens. <Link href="/estoque/entradas/nova">Lance uma nota ou adicione à mão</Link>.
                </p>
              ) : (
                <form action={registrarMaterialAction.bind(null, os.id)} className="es-material-form">
                  <label>
                    Item do estoque
                    <select className="es-campo" name="itemId" required defaultValue="">
                      <option value="" disabled>
                        Escolha o item…
                      </option>
                      {itensAtivos.map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.nome} — {quantidadeLegivel(i.saldo)} {i.unidade} no estoque
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Quantidade
                    <input className="es-campo num" name="quantidade" inputMode="decimal" placeholder="0" required />
                  </label>
                  <button type="submit" className="botao">
                    <Plus size={15} aria-hidden /> Registrar
                  </button>
                  <label className="es-material-obs">
                    Observação (opcional)
                    <input className="es-campo" name="observacao" maxLength={500} placeholder="Ex.: sobrou 1 módulo, voltou para o estoque" />
                  </label>
                </form>
              ))}
          </Cartao>

          <Cartao id="comentarios" titulo="Comentários" icone={<MessageSquare size={16} />} contador={comentarios.length || undefined}>
            {comentarios.length > 0 && (
              <ul className="comentarios">
                {comentarios.map((c) => (
                  <li key={c.id}>
                    <span className="autor">
                      {c.autor?.nome ?? "—"} · {formatarInstante(c.criadoEm, false)}
                    </span>
                    <span className="corpo">{c.texto}</span>
                  </li>
                ))}
              </ul>
            )}
            <form action={comentarOsAction.bind(null, os.id)} className="form-comentario">
              <textarea name="texto" rows={2} required maxLength={4000} placeholder="Recado para a equipe sobre esta OS" />
              <button type="submit" className="botao secundario">
                Comentar
              </button>
            </form>
          </Cartao>
        </div>

        <aside className="registro-lateral">
          <Cartao titulo="Cliente" icone={<UserRound size={16} />}>
            <div className="cliente-os">
              <strong className="cliente-os-nome">{os.cliente.nome}</strong>
              {endereco && <span className="cliente-os-endereco">{endereco}</span>}
              {(os.cliente.telefone || mapaCliente) && (
                <div className="cliente-os-contato">
                  {os.cliente.telefone && (
                    <a href={`tel:${soDigitos(os.cliente.telefone)}`} className="botao secundario" title={os.cliente.telefone}>
                      <Phone size={15} aria-hidden /> Ligar
                    </a>
                  )}
                  {wa && (
                    <a href={`https://wa.me/${wa}`} className="botao secundario" target="_blank" rel="noopener">
                      <MessageCircle size={15} aria-hidden /> WhatsApp
                    </a>
                  )}
                  {mapaCliente && (
                    <a href={mapaCliente} className="botao secundario" target="_blank" rel="noopener">
                      <Navigation size={15} aria-hidden /> Rota
                    </a>
                  )}
                </div>
              )}
              {visitaAnterior?.valeParaRota && (
                <span className="cliente-os-rota">A Rota leva ao local da última visita.</span>
              )}
            </div>
          </Cartao>

          <Cartao titulo="Detalhes" icone={<ClipboardList size={16} />}>
            <Dados
              itens={[
                [
                  "Responsável",
                  os.responsavel ? (
                    <span className="meta-pessoa">
                      <span className="avatar-mini" aria-hidden>
                        {iniciais(os.responsavel.nome)}
                      </span>
                      {os.responsavel.nome}
                    </span>
                  ) : (
                    <span className="texto-atencao">ninguém ainda</span>
                  ),
                ],
                ["Agendada", os.agendadaPara ? formatarRelogio(os.agendadaPara) : null],
                [
                  "Prazo",
                  os.prazoSla ? (
                    <span className={prazoVencido ? "texto-perigo" : undefined}>
                      {formatarRelogio(os.prazoSla)}
                      {prazoVencido ? " · vencido" : ""}
                    </span>
                  ) : null,
                ],
                ["Telefone", os.cliente.telefone],
                ["Usina", os.usina?.nome],
                [
                  "Venda",
                  os.projeto ? (
                    <>
                      <Link href={`/projeto/${os.projeto.id}`}>{os.projeto.titulo}</Link>
                      <span className="fraco"> · {os.projeto.etapa.nome}</span>
                    </>
                  ) : null,
                ],
                [
                  "Aberta",
                  <>
                    {formatarInstante(os.criadoEm, false)}
                    {os.abertaPor ? ` por ${os.abertaPor.nome}` : ""}
                    {os.origem === "alerta" ? " (alerta)" : os.origem === "cliente" ? " (pedido do cliente)" : ""}
                  </>,
                ],
                ["Retorno de", os.osOrigem ? <Link href={`/os/${os.osOrigem.id}`}>{numeroOs(os.osOrigem.numero)}</Link> : null],
              ]}
            />
          </Cartao>

          {(chegada || os.concluidaEm || tempo.ms > 0) && (
            <Cartao titulo="Em campo" icone={<MapPinned size={16} />}>
              <Dados
                itens={[
                  [
                    "Chegada",
                    chegada ? (
                      <>
                        {formatarInstante(chegada.ocorridoEm, false)}
                        {chegada.latitude && chegada.longitude && (
                          <>
                            {" · "}
                            <a href={`https://www.google.com/maps?q=${chegada.latitude},${chegada.longitude}`} target="_blank" rel="noopener">
                              onde
                            </a>
                          </>
                        )}
                      </>
                    ) : null,
                  ],
                  ["Conclusão", os.concluidaEm ? formatarInstante(os.concluidaEm, false) : null],
                  ["Tempo", tempo.ms ? formatarDuracao(tempo.ms) : null],
                ]}
              />
            </Cartao>
          )}

          {mostrarTrajeto && (
            <Cartao id="trajeto" titulo="Trajeto" icone={<Route size={16} />}>
              <Trajeto osId={os.id} status={os.status} tecnico={os.responsavel?.nome ?? null} aoVivo={gestao} />
            </Cartao>
          )}

          <Cartao titulo="Histórico" icone={<History size={16} />}>
            <Historico eventos={os.eventos} />
          </Cartao>
        </aside>
      </div>
    </main>
  );
}

/**
 * Quem volta e quando, para os itens deixados para a visita de volta. Na
 * conclusão é opcional (sem escolher, a OS conclui e o escritório agenda
 * depois); depois de concluída, é o que abre a OS nova.
 */
function CamposVisitaDeVolta({
  deixados,
  pessoas,
  padrao,
  obrigatorio,
}: {
  deixados: string[];
  pessoas: { id: string; nome: string; papel: string; usaApp: boolean }[];
  padrao: string | null;
  obrigatorio: boolean;
}) {
  return (
    <fieldset className="visita-de-volta">
      <legend>
        Visita de volta · {deixados.length} {deixados.length === 1 ? "item ficou" : "itens ficaram"} para depois
      </legend>
      <p className="nota">{deixados.join(" · ")}</p>
      <label>
        Quem volta
        <select name="voltaResponsavelId" defaultValue={obrigatorio ? (padrao ?? "") : ""} required={obrigatorio}>
          <option value="">{obrigatorio ? "Escolha…" : "Decidir depois (o escritório agenda)"}</option>
          {pessoas.map((p) => (
            <option key={p.id} value={p.id}>
              {nomeDeQuemRecebe(p)}
            </option>
          ))}
        </select>
      </label>
      <label>
        Dia (opcional)
        <input type="date" name="voltaDia" />
      </label>
    </fieldset>
  );
}
