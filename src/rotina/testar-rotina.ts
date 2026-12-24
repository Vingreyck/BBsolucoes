/**
 * As regras do dia de cada pessoa (`regras.ts`), sem banco. Roda dentro do
 * `npm run testar:regras`. Nomes inventados.
 */

import {
  avisoDoServidor,
  horasUteis,
  itensDoDia,
  listar,
  noExpediente,
  nomeDoCliente,
  portalParado,
  resumoDaManha,
  type Assunto,
  type FatosDoDia,
  type ItemDoDia,
  type OrdemDoDia,
  type PessoaDoDia,
  type ProjetoDoDia,
} from "./regras";
import { diasSeguintes, mensagemACaminho, mensagemDaVisita, nomeCurto } from "@/os/mensagem-visita";

type Confere = (condicao: boolean, o_que: string) => void;

/** Um instante pelo relógio de Sergipe (UTC-3). */
const em = (dia: string, hora = "07:00") => new Date(`${dia}T${hora}:00-03:00`);
/** A hora marcada, como a tabela guarda: o relógio local nos campos UTC. */
const marcada = (dia: string, hora: string) => new Date(`${dia}T${hora}:00Z`);

// 2026-12-23 é quarta; 25, sexta; 26, sábado; 28, segunda.
const QUARTA = "2026-12-23";

const ordem = (id: string, resto: Partial<OrdemDoDia> = {}): OrdemDoDia => ({
  id,
  numero: 12,
  tipo: "vistoria",
  status: "agendada",
  cliente: "Maria José da Silva",
  cidade: "Aracaju",
  responsavelId: "tec",
  agendadaPara: marcada(QUARTA, "08:00"),
  prazoSla: null,
  iniciadaEm: null,
  criadoEm: em("2026-12-10"),
  avisado: false,
  semWhatsapp: false,
  donoId: null,
  ...resto,
});

const projeto = (id: string, resto: Partial<ProjetoDoDia> = {}): ProjetoDoDia => ({
  id,
  cliente: `Cliente ${id}`,
  donoId: null,
  etapa: { nome: "Documentação", papel: "vendedor", terminal: false },
  etapaDesde: em("2026-12-20"),
  prazoEtapa: null,
  ...resto,
});

const fatos = (resto: Partial<FatosDoDia> = {}): FatosDoDia => ({
  agora: em(QUARTA),
  ativos: new Set(["adm", "vend", "eng", "tec", "est"]),
  papeis: new Set(["adm", "vendedor", "engenheiro", "tecnico", "estoque"]),
  ordens: [],
  propostas: [],
  projetos: [],
  devendo: [],
  conferir: [],
  aprovados: [],
  criticas: [],
  pedidosDeAcesso: 0,
  estoque: null,
  semMaterial: [],
  ...resto,
});

const TODOS = new Set(["contrato", "procuracao", "documento_pessoal"]);
const ADM: PessoaDoDia = { id: "adm", papel: "adm", documentos: TODOS };
const VEND: PessoaDoDia = { id: "vend", papel: "vendedor", documentos: TODOS };
const ENG: PessoaDoDia = { id: "eng", papel: "engenheiro", documentos: TODOS };
const TEC: PessoaDoDia = { id: "tec", papel: "tecnico", documentos: new Set() };
const EST: PessoaDoDia = { id: "est", papel: "estoque", documentos: new Set() };

export function testarRotina(confere: Confere): void {
  const igual = (veio: unknown, esperado: unknown, o_que: string) =>
    confere(JSON.stringify(veio) === JSON.stringify(esperado), `${o_que} (veio ${JSON.stringify(veio)})`);
  const assuntos = (p: PessoaDoDia, f: Partial<FatosDoDia>) => itensDoDia(p, fatos(f)).map((i) => i.assunto);
  const item = (p: PessoaDoDia, f: Partial<FatosDoDia>, a: Assunto) => itensDoDia(p, fatos(f)).find((i) => i.assunto === a);

  igual(nomeCurto("Maria José da Silva"), "Maria Silva", "nome curto");
  igual(nomeCurto("  José  Lima "), "José Lima", "nome de duas palavras fica inteiro");
  igual(nomeDoCliente("Maria José da Silva"), "Maria Silva", "cliente com nome comprido encurta");
  igual(nomeDoCliente("Clínica São Lucas"), "Clínica São Lucas", "o que já é curto fica inteiro: é assim que se conhece a empresa");
  igual(nomeDoCliente("Mercadinho Boa Esperança LTDA - ME"), "Mercadinho Boa Esperança", "sem o Ltda e o ME");
  igual(nomeDoCliente("Maximiliano Albuquerque Vasconcelos"), "Maximiliano Vasconcelos", "três palavras compridas encurtam");
  igual(nomeDoCliente("Ana de Sa"), "Ana de Sa", "Sa é sobrenome, não S/A");
  igual(listar(["A", "B", "C", "D"]), "A, B e mais 2", "lista de nomes corta em dois");
  igual(listar(["A", "B"]), "A e B", "lista de dois");

  // O dia do técnico
  igual(item(TEC, { ordens: [ordem("a")] }, "visita")?.texto, "OS hoje às 08:00: Maria Silva", "uma OS diz a hora e o cliente");
  igual(item(TEC, { ordens: [ordem("a")] }, "visita")?.link, "/os/a", "uma OS abre direto nela");
  igual(item(TEC, { ordens: [ordem("a", { agendadaPara: marcada(QUARTA, "00:00") })] }, "visita")?.texto, "OS hoje: Maria Silva", "marcada sem hora não vira 00:00");
  const duas = [ordem("b", { agendadaPara: marcada(QUARTA, "14:00"), cliente: "José Lima" }), ordem("a")];
  igual(item(TEC, { ordens: duas }, "visita")?.texto, "2 OS hoje, a primeira às 08:00 (Maria Silva)", "duas OS: a primeira do dia");
  igual(item(TEC, { ordens: duas, agora: em(QUARTA, "12:00") }, "visita")?.texto, "2 OS hoje, a próxima às 14:00 (José Lima)", "à tarde, a próxima");
  igual(item(TEC, { ordens: duas, agora: em(QUARTA, "18:00") }, "visita")?.texto, "2 OS hoje", "no fim do dia, só a conta");
  igual(assuntos(TEC, { ordens: [ordem("a", { responsavelId: "outro" })] }), [], "OS de outro não aparece para o técnico");
  igual(assuntos(TEC, { ordens: [ordem("a", { agendadaPara: marcada("2026-12-24", "08:00") })] }), [], "a de amanhã não é de hoje");

  const ontem = ordem("a", { agendadaPara: marcada("2026-12-22", "08:00") });
  igual(item(TEC, { ordens: [ontem] }, "atrasada")?.texto, "A OS de Maria Silva, de 22/12, continua aberta", "a de ontem ainda aberta");
  const comecou = { ...ontem, status: "em_andamento", iniciadaEm: em("2026-12-22", "09:00") };
  igual(assuntos(TEC, { ordens: [comecou] }), [], "instalação que começou ontem não está atrasada");
  igual(assuntos(TEC, { ordens: [{ ...comecou, iniciadaEm: em("2026-12-18") }] }), ["atrasada"], "a que começou há cinco dias foi esquecida aberta");
  igual(assuntos(TEC, { ordens: [{ ...ontem, status: "aguardando_peca" }] }), [], "esperando peça não é culpa do técnico");
  igual(item(TEC, { ordens: [{ ...ontem, agendadaPara: marcada("2026-12-10", "08:00") }] }, "atrasada")?.agir, false, "atrasada há duas semanas não toca todo dia");

  // O administrador vê o que ficou sem dono
  igual(assuntos(ADM, { ordens: [ontem, { ...ontem, id: "b", status: "aguardando_peca" }] }), ["atrasada"], "o administrador vê as atrasadas da equipe numa linha só");
  igual(item(ADM, { ordens: [ontem, { ...ontem, id: "b" }] }, "atrasada")?.texto, "2 OS passaram do dia", "e a conta delas");
  igual(item(ADM, { ordens: [ordem("a", { agendadaPara: null, prazoSla: marcada("2026-12-20", "00:00") })] }, "atrasada")?.link, "/os/a", "sem dia marcado, vale o prazo");
  igual(assuntos(ADM, { ordens: [ordem("a", { agendadaPara: null })] }), ["agendar"], "sem dia: esperando agenda");
  igual(assuntos(ADM, { ordens: [ordem("a", { responsavelId: "saiu", agendadaPara: marcada("2026-12-30", "08:00") })] }), ["agendar"], "no nome de quem saiu da empresa: esperando técnico");
  igual(assuntos(ADM, { ordens: [ordem("a", { agendadaPara: marcada("2026-12-30", "08:00") })] }), [], "marcada e com técnico não pede nada");
  igual(item(ADM, { ordens: [ordem("a", { agendadaPara: null })] }, "agendar")?.agir, false, "aberta há duas semanas só acompanha");
  igual(item(ADM, { ordens: [ordem("a", { agendadaPara: null, criadoEm: em("2026-12-22", "17:00") })] }, "agendar")?.agir, true, "aberta ontem toca");
  igual(item(ADM, { pedidosDeAcesso: 1 }, "acesso")?.texto, "1 pessoa pediu acesso ao sistema", "pedido de acesso");

  // As próximas visitas
  const amanha = ordem("a", { agendadaPara: marcada("2026-12-24", "09:00"), donoId: "vend" });
  igual(item(ADM, { ordens: [amanha] }, "agenda")?.texto, "1 OS amanhã: confirme com Maria Silva", "a visita de amanhã");
  igual(item(ADM, { ordens: [amanha] }, "agenda")?.detalhe, "A mensagem do WhatsApp já sai pronta", "com telefone, é só mandar");
  igual(item(ADM, { ordens: [{ ...amanha, semWhatsapp: true }] }, "agenda")?.detalhe, "Falta o telefone no cadastro do cliente", "sem telefone, diz o que falta");
  igual(assuntos(VEND, { ordens: [amanha] }), ["agenda"], "o vendedor vê a visita do cliente dele");
  igual(assuntos(VEND, { ordens: [{ ...amanha, donoId: null }] }), [], "e não a dos outros");
  const segunda = ordem("a", { agendadaPara: marcada("2026-12-28", "09:00") });
  igual(item(ADM, { ordens: [segunda], agora: em("2026-12-25") }, "agenda")?.texto, "1 OS na segunda: confirme com Maria Silva", "na sexta, lembra das de segunda");
  igual(assuntos(ADM, { ordens: [segunda], agora: em("2026-12-24") }), [], "na quinta, segunda ainda está longe");
  igual(assuntos(ADM, { ordens: [{ ...amanha, avisado: true }] }), [], "cliente avisado sai da lista");
  const duasAmanha = [{ ...amanha, avisado: true }, ordem("b", { agendadaPara: marcada("2026-12-24", "14:00"), cliente: "José Lima" })];
  igual(item(ADM, { ordens: duasAmanha }, "agenda")?.texto, "1 OS amanhã: confirme com José Lima", "de duas, fica a que falta avisar");
  igual(diasSeguintes("2026-12-25"), ["2026-12-26", "2026-12-27", "2026-12-28"], "na sexta, até a segunda");
  igual([diasSeguintes("2026-12-26"), diasSeguintes("2026-12-27")], [["2026-12-27", "2026-12-28"], ["2026-12-28"]], "no fim de semana também");

  // A mensagem da visita
  const agora = marcada(QUARTA, "15:00");
  const visita = { cliente: { nome: "MARIA JOSÉ da Silva", tipo: "pf" }, empresa: "Empresa Sol", tipo: "vistoria", tecnico: "João Pedro Alves" };
  igual(
    mensagemDaVisita({ ...visita, agendadaPara: marcada("2026-12-24", "08:30") }, agora),
    "Olá, Maria! Aqui é da Empresa Sol. Passando para confirmar: a vistoria do local será amanhã, quinta-feira, 24/12, às 08:30, com João Alves. Vai ter alguém aí para receber?",
    "a confirmação da véspera",
  );
  igual(
    mensagemDaVisita({ ...visita, tipo: "instalacao", tecnico: null, agendadaPara: marcada("2026-12-26", "00:00"), link: "https://exemplo.invalid/acompanhar/x" }, agora),
    "Olá, Maria! Aqui é da Empresa Sol. Passando para confirmar: a instalação do seu sistema solar será no sábado, 26/12. Vai ter alguém aí para receber?\n\nO andamento do seu projeto fica aqui: https://exemplo.invalid/acompanhar/x",
    "sem hora nem técnico, com o link do projeto",
  );
  igual(mensagemDaVisita({ ...visita, agendadaPara: marcada(QUARTA, "17:00") }, agora).includes("será hoje às 17:00, com"), true, "no mesmo dia");
  igual(mensagemDaVisita({ ...visita, cliente: { nome: "Padaria Pão Quente Ltda", tipo: "pj" }, agendadaPara: marcada(QUARTA, "17:00") }, agora).startsWith("Olá! Aqui"), true, "empresa não tem primeiro nome");
  igual(mensagemACaminho({ ...visita, tipo: "limpeza" }), "Olá, Maria! João Alves, da Empresa Sol, está a caminho para a limpeza dos painéis solares.", "saiu para o local");

  // Propostas
  const proposta = (dias: string, resto = {}) => ({ projetoId: "p", cliente: "Ana Souza", donoId: "vend", enviadaEm: em("2026-12-15"), vistaEm: em(dias, "20:00"), ...resto });
  igual(item(VEND, { propostas: [proposta("2026-12-20")] }, "proposta")?.texto, "Proposta sem resposta: Ana Souza (viu há 3 dias)", "vista há três dias");
  igual(item(VEND, { propostas: [proposta("2026-12-20")] }, "proposta")?.agir, true, "no terceiro dia, toca");
  igual(item(VEND, { propostas: [proposta("2026-12-18")] }, "proposta")?.agir, false, "no quinto, só acompanha");
  igual(assuntos(VEND, { propostas: [proposta("2026-12-21")] }), [], "vista há dois dias: ainda é cedo");
  igual(assuntos(VEND, { propostas: [proposta("2026-11-01", { enviadaEm: em("2026-11-01") })] }), [], "depois de um mês, sai da lista");
  igual(item(VEND, { propostas: [proposta("2026-12-20", { vistaEm: null })] }, "proposta")?.texto, "Proposta sem resposta: Ana Souza (não abriu)", "enviada e nunca aberta");
  igual(assuntos(ADM, { propostas: [proposta("2026-12-20")] }), [], "a proposta do vendedor não vai para o administrador");
  igual(assuntos(ADM, { propostas: [proposta("2026-12-20", { donoId: "saiu" })] }), ["proposta"], "a de quem saiu da empresa, vai");

  // Documentos
  const devendo = (resto = {}) => ({ projetoId: "p", cliente: "Ana Souza", donoId: "vend", tipos: ["documento_pessoal"], etapaDesde: em("2026-12-21"), cobradoEm: null as Date | null, semWhatsapp: false, ...resto });
  igual(item(VEND, { devendo: [devendo()] }, "cobrar")?.texto, "Ana Souza deve documentos, ainda sem cobrança", "cliente que nunca foi cobrado");
  igual(item(VEND, { devendo: [devendo({ cobradoEm: em("2026-12-22") }), devendo()] }, "cobrar")?.texto, "2 clientes devem documentos, 1 ainda sem cobrança", "dois, um já cobrado");
  igual(item(VEND, { devendo: [devendo({ semWhatsapp: true })] }, "cobrar")?.detalhe, "Falta o telefone no cadastro do cliente", "deve papel e não tem telefone");
  igual(item(VEND, { devendo: [devendo({ cobradoEm: em("2026-12-22") })] }, "cobrar")?.agir, false, "cobrado ontem: espera o cliente juntar os papéis");
  igual(item(VEND, { devendo: [devendo({ cobradoEm: em("2026-12-19") })] }, "cobrar")?.agir, true, "cobrado há quatro dias: cobra de novo");
  igual(assuntos({ ...VEND, documentos: new Set(["contrato"]) }, { devendo: [devendo()] }), [], "quem não pode abrir o documento não vê a cobrança dele");
  const chegou = { projetoId: "p", cliente: "Ana Souza", donoId: "vend", tipo: "contrato" };
  igual(item(ADM, { conferir: [chegou] }, "conferir")?.texto, "Falta conferir: contrato de Ana Souza", "o contrato que chegou pelo link");
  igual(item(ADM, { conferir: [chegou, { ...chegou, tipo: "procuracao" }] }, "conferir")?.link, "/documentos/p#na-pasta", "dois papéis do mesmo projeto abrem a pasta dele");
  igual(item(ADM, { conferir: [chegou, { ...chegou, projetoId: "q" }] }, "conferir")?.link, "/documentos?filtro=conferir", "de projetos diferentes, a lista");
  igual(assuntos({ ...VEND, documentos: new Set(["procuracao"]) }, { conferir: [chegou] }), [], "tipo que a pessoa não pode abrir não aparece");

  // Projetos
  const parado = projeto("1", { etapaDesde: em("2026-12-01") });
  igual(item(ADM, { projetos: [parado] }, "parado")?.texto, "Cliente 1 está há 22 dias em Documentação", "um projeto parado diz onde e há quanto tempo");
  igual(assuntos(ADM, { projetos: [{ ...parado, etapa: { ...parado.etapa, terminal: true } }] }), [], "a última etapa não para");
  igual(assuntos(VEND, { projetos: [parado] }), [], "o vendedor não vê o parado dos outros");
  igual(assuntos(ENG, { projetos: [{ ...parado, etapa: { nome: "Projeto", papel: "engenheiro", terminal: false } }] }), ["parado"], "o engenheiro vê o que está na etapa dele");
  const estourou = projeto("2", { prazoEtapa: em("2026-12-21"), etapaDesde: em("2026-12-01") });
  igual(assuntos(ADM, { projetos: [estourou] }), ["prazo"], "quem passou do prazo não conta também como parado");
  igual(item(ADM, { projetos: [estourou] }, "prazo")?.tom, "perigo", "passar do prazo é o mais grave");

  // Concessionária e usinas
  const aprovado = { projetoId: "p", cliente: "Ana Souza", desde: em("2026-12-22") };
  igual(item(ENG, { aprovados: [aprovado] }, "concessionaria")?.texto, "Concessionária aprovou Ana Souza: falta a OS de instalação", "aprovado e sem OS");
  igual(assuntos(VEND, { aprovados: [aprovado] }), [], "não é trabalho do vendedor");
  const critica = (dia: string, nome = "Usina A") => ({ nome, abertoEm: em(dia) });
  igual(item(ADM, { criticas: [critica("2026-12-22"), critica("2026-12-01", "Usina B")] }, "usina")?.texto, "2 usinas com alerta crítico, 1 desde ontem", "usinas críticas, e quantas são novas");
  igual(item(ADM, { criticas: [critica("2026-12-01")] }, "usina")?.agir, false, "alerta velho não toca");

  // Estoque
  const estoque = { comprar: [{ nome: "Cabo 6 mm", saldo: 10, faltaEm: "2026-12-28" }], separar: { ordens: 1, materiais: ["40 m de Cabo 6 mm"] }, rascunhos: [em("2026-12-22")], negativos: 1 };
  igual(assuntos(EST, { estoque }), ["separar", "compra", "nota", "saldo"], "o dia do estoquista começa pelo que separar");
  igual(item(EST, { estoque }, "compra")?.texto, "Hora de comprar Cabo 6 mm", "o que comprar");
  igual(assuntos(ADM, { estoque }), [], "com estoquista, o administrador não recebe o estoque");
  igual(assuntos(ADM, { estoque, papeis: new Set(["adm"]) }).length, 4, "sem estoquista, recebe");
  igual(item(EST, { estoque: { ...estoque, comprar: [{ nome: "Cabo 6 mm", saldo: -2, faltaEm: QUARTA }] } }, "compra")?.agir, false, "saldo negativo é contagem para acertar: não toca");
  confere(!itensDoDia(EST, fatos({ estoque, ordens: [ordem("a", { responsavelId: "est" })], pedidosDeAcesso: 3 })).some((i) => i.link.startsWith("/os") || i.link.startsWith("/admin")), "o estoquista nunca recebe link que ele não abre");

  // OS sem material no estoque
  const semMat = (id: string, dia: string | null, cliente = "Luciana Freitas") => ({
    id,
    numero: 47,
    cliente,
    dia,
    falta: [
      { itemId: "m", nome: "Microinversor", unidade: "un", precisa: 4, quantidade: 2 },
      { itemId: "c", nome: "Cabo 6 mm", unidade: "m", precisa: 40, quantidade: 8.5 },
    ],
  });
  const falta1 = item(ENG, { semMaterial: [semMat("a", "2026-12-24")] }, "material");
  igual(
    [falta1?.texto, falta1?.detalhe, falta1?.link, falta1?.tom, falta1?.agir],
    ["Falta material para a OS de Luciana Freitas, amanhã", "Compre ou remarque: 2 un de Microinversor e 8,5 m de Cabo 6 mm", "/os/a", "perigo", true],
    "falta material: que OS, quando, o quê",
  );
  igual(item(ADM, { semMaterial: [semMat("a", "2026-12-28")] }, "material")?.texto, "Falta material para a OS de Luciana Freitas, na segunda", "na semana, pelo nome do dia");
  igual(item(ADM, { semMaterial: [semMat("a", "2026-12-28")] }, "material")?.agir, false, "com cinco dias dá tempo de comprar: não toca");
  igual(item(ADM, { semMaterial: [semMat("a", "2026-12-30")] }, "material")?.texto, "Falta material para a OS de Luciana Freitas, em 30/12", "a uma semana, a data");
  igual(
    item(ADM, { semMaterial: [semMat("a", "2026-12-23"), semMat("b", "2026-12-26", "José Lima")] }, "material")?.texto,
    "Falta material para 2 OS, a primeira hoje: Luciana Freitas e José Lima",
    "mais de uma, numa linha só",
  );
  igual(assuntos(ADM, { semMaterial: [semMat("a", null), semMat("b", "2026-12-20"), semMat("c", "2027-01-15")] }), [], "sem data, atrasada ou longe não entra");
  igual([...assuntos(VEND, { semMaterial: [semMat("a", "2026-12-24")] }), ...assuntos(EST, { semMaterial: [semMat("a", "2026-12-24")] })], [], "é da gestão: o estoquista não abre a OS");

  // A ordem: a visita de hoje na frente, depois o que pede ação, o mais grave antes
  igual(
    itensDoDia(ADM, fatos({ ordens: [ordem("a", { responsavelId: "adm" }), ontem], projetos: [parado], pedidosDeAcesso: 1 })).map((i) => i.assunto),
    ["visita", "atrasada", "acesso", "parado"],
    "a ordem da lista",
  );

  // O aviso da manhã
  const it = (assunto: Assunto, agir: boolean, texto: string = assunto, link = `/${assunto}`): ItemDoDia => ({ assunto, agir, texto, link, tom: "normal" });
  igual(resumoDaManha([it("visita", true, "OS hoje"), it("parado", false, "1 parado")], em(QUARTA, "06:10")), { titulo: "O seu dia, quarta 23/12", texto: "OS hoje · 1 parado", link: "/" }, "o aviso da quarta");
  igual(resumoDaManha([it("visita", true, "OS hoje", "/os/a")], em(QUARTA))?.link, "/os/a", "um item só abre direto nele");
  igual(resumoDaManha([it("visita", true)], em(QUARTA, "05:50")), null, "antes das 6h ainda não");
  igual(resumoDaManha([it("visita", true)], em(QUARTA, "12:00")), null, "depois do meio-dia não é mais o começo do dia");
  igual(resumoDaManha([it("parado", false)], em(QUARTA)), null, "nada para fazer hoje: não toca o celular");
  igual(resumoDaManha([it("parado", false)], em("2026-12-28"))?.titulo, "O seu dia, segunda 28/12", "na segunda, o que está parado também vai");
  igual(resumoDaManha([it("conferir", true)], em("2026-12-26")), null, "sábado não é dia de cobrar escritório");
  igual(resumoDaManha([it("conferir", true), it("visita", true, "OS hoje")], em("2026-12-26"))?.texto, "OS hoje", "sábado com OS: só a OS");
  igual(resumoDaManha([], em("2026-12-28")), null, "dia vazio não vira aviso");
  const muitos = Array.from({ length: 9 }, (_, i) => it("conferir", true, `${i} ${"x".repeat(60)}`));
  const longo = resumoDaManha(muitos, em(QUARTA))!.texto;
  confere(longo.length <= 300 && longo.endsWith(" · e mais 5"), `o aviso longo corta entre itens e diz quantos faltam (veio ${longo.length}: …${longo.slice(-14)})`);
  igual(resumoDaManha([it("conferir", true, "y".repeat(400))], em(QUARTA))!.texto.length, 400, "um item comprido demais vai inteiro: quem corta é o banco");

  // A vigia
  igual(horasUteis(em(QUARTA, "08:00"), em(QUARTA, "18:00")), 10, "um dia de trabalho são 10 horas");
  igual(horasUteis(em(QUARTA, "20:00"), em("2026-12-24", "07:00")), 0, "a noite não conta");
  igual(horasUteis(em("2026-12-25", "17:00"), em("2026-12-28", "09:00")), 2, "o fim de semana não conta");
  igual(horasUteis(em(QUARTA, "10:00"), em("2026-12-24", "13:00")), 13, "de um dia para o outro");
  igual(horasUteis(em(QUARTA, "12:00"), em(QUARTA, "10:00")), 0, "ao contrário dá zero");
  igual([noExpediente(em(QUARTA, "09:00")), noExpediente(em(QUARTA, "08:59")), noExpediente(em(QUARTA, "18:00")), noExpediente(em("2026-12-26", "10:00"))], [true, false, false, false], "o expediente");
  igual([portalParado(em("2026-12-22", "19:00"), em(QUARTA)), portalParado(em("2026-12-21", "19:00"), em(QUARTA))], [false, true], "a noite não é portal parado; um dia inteiro é");
  const servidor = avisoDoServidor({ nome: "backup local", ok: false, detalhe: "a última cópia tem 3 dias" });
  igual(servidor.titulo, "A cópia de segurança do banco parou", "o problema em palavras de gente");
  confere(servidor.texto.startsWith("A última cópia tem 3 dias. "), "com o detalhe na frente");
  igual(avisoDoServidor({ nome: "avisos no celular", ok: false, detalhe: "a Google recusou a chave do Android" }), { titulo: "Aviso não está tocando no celular da equipe", texto: "A Google recusou a chave do Android. OS nova ou remarcada só aparece no sino do site e ao abrir o app." }, "a chave do push recusada, em palavras de gente");
  confere(avisoDoServidor({ nome: "novo", ok: false, detalhe: "x" }).titulo.includes("novo"), "verificação que ninguém traduziu ainda aparece com o nome dela");
}
