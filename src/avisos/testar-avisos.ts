/**
 * A regra dos avisos (`regras.ts`), o nome do documento que chega e a leitura
 * dos erros do banco, tudo sem banco. Roda dentro do `npm run testar:regras`.
 * Nomes e números inventados.
 */

import { semValoresDoBanco, violouUnico } from "../db/erros";
import { nomeBase, nomeLivre } from "../documentos/receber";

import {
  idadeDoAviso,
  juntarPorPessoa,
  linkInterno,
  pedidoDaOs,
  podeTocar,
  quemAvisar,
  textoDaEtapa,
  type ParaOCelular,
} from "./regras";

type Confere = (condicao: boolean, o_que: string) => void;

export function testarAvisos(confere: Confere): void {
  const igual = (obtido: unknown, esperado: unknown, o_que: string) =>
    confere(
      JSON.stringify(obtido) === JSON.stringify(esperado),
      `${o_que} — esperava ${JSON.stringify(esperado)}, veio ${JSON.stringify(obtido)}`,
    );

  // --- o texto da chegada na etapa ------------------------------------------------

  const contrato = { slug: "contrato", nome: "Contrato e procuração" };
  igual(
    textoDaEtapa({ cliente: "Ana Lima", etapa: contrato, direcao: "avancar", observacao: "Automático: os documentos exigidos até aqui estão na pasta." }),
    {
      titulo: "Ana Lima: Contrato e procuração",
      texto: "Os documentos exigidos até aqui estão na pasta. Gere o contrato e mande para o cliente assinar.",
    },
    "etapa: por que chegou e o que fazer",
  );
  igual(
    textoDaEtapa({ cliente: "Ana Lima", etapa: contrato, direcao: "avancar" }).texto,
    "Gere o contrato e mande para o cliente assinar.",
    "etapa: movida pela seta, só o que fazer",
  );
  igual(
    textoDaEtapa({ cliente: "Ana Lima", etapa: { slug: "etapa_nova", nome: "Etapa nova" }, direcao: "avancar" }).texto,
    "",
    "etapa criada pela empresa, sem pedido escrito: só o título",
  );
  const volta = textoDaEtapa({
    cliente: "Ana Lima",
    etapa: { slug: "execucao", nome: "Execução" },
    direcao: "voltar",
    observacao: "Automático: a concessionária reprovou a vistoria",
    pedido: pedidoDaOs("execucao", null),
  });
  igual(volta.titulo, "Ana Lima voltou para Execução", "etapa: voltar diz que voltou");
  igual(
    volta.texto,
    "A concessionária reprovou a vistoria. Abra a OS de instalação e escolha o técnico.",
    "etapa: voltar traz o motivo e o que falta",
  );
  igual(
    textoDaEtapa({ cliente: "Ana Lima", etapa: contrato, direcao: "voltar" }).texto,
    "Veja no histórico do projeto o que precisa ser acertado.",
    "etapa: voltar sem motivo não manda gerar contrato de novo",
  );
  igual(pedidoDaOs("vistoria_tecnica", { numero: "OS #0012", temTecnico: false }), "Falta escolher o técnico da OS #0012.", "OS sem técnico");
  igual(pedidoDaOs("vistoria_tecnica", { numero: "OS #0012", temTecnico: true }), "A OS #0012 já está com o técnico.", "OS com técnico");
  igual(
    textoDaEtapa({ cliente: "Ana Lima", etapa: { slug: "documentacao", nome: "Documentação" }, direcao: "avancar", observacao: "Automático: #0012 concluída." }).texto,
    "OS #0012 concluída. Veja o que falta na pasta e peça ao cliente.",
    "etapa: a OS que fez andar aparece como OS",
  );
  igual(pedidoDaOs("vistoria_tecnica", null), "Abra a OS de vistoria e escolha o técnico.", "etapa de técnico sem OS");

  // --- quem é avisado --------------------------------------------------------------

  const equipe = [
    { id: "adm1", papel: "adm" },
    { id: "adm2", papel: "adm" },
    { id: "ven1", papel: "vendedor" },
    { id: "ven2", papel: "vendedor" },
    { id: "eng1", papel: "engenheiro" },
    { id: "tec1", papel: "tecnico" },
  ];
  const base = { equipe, responsavelId: "ven1", quemMoveu: null };
  igual(quemAvisar({ ...base, papel: "engenheiro" }), { celular: ["eng1"], sino: ["ven1"] }, "etapa do engenheiro: ele no celular, o dono da venda no sino");
  igual(quemAvisar({ ...base, papel: "vendedor" }), { celular: ["ven1"], sino: [] }, "etapa do vendedor: só o dono da venda, e não os outros vendedores");
  igual(
    quemAvisar({ ...base, papel: "vendedor", responsavelId: null }),
    { celular: ["ven1", "ven2"], sino: [] },
    "venda sem dono: todos os vendedores",
  );
  igual(quemAvisar({ ...base, papel: "adm", quemMoveu: "adm1" }), { celular: ["adm2"], sino: ["ven1"] }, "quem moveu não é avisado");
  igual(
    quemAvisar({ ...base, papel: "engenheiro", equipe: equipe.filter((p) => p.papel !== "engenheiro") }),
    { celular: ["adm1", "adm2"], sino: ["ven1"] },
    "função sem ninguém: cai no administrador",
  );
  igual(quemAvisar({ ...base, papel: null }), { celular: ["adm1", "adm2"], sino: ["ven1"] }, "etapa sem função: administrador");
  igual(
    quemAvisar({ ...base, papel: "tecnico", os: { responsavelId: "tec1" } }),
    { celular: [], sino: ["ven1"] },
    "etapa de técnico com a OS dele: o técnico já soube pela OS",
  );
  igual(quemAvisar({ ...base, papel: "tecnico", os: null }), { celular: ["adm1", "adm2"], sino: ["ven1"] }, "etapa de técnico sem OS: quem escolhe");
  igual(
    quemAvisar({ ...base, papel: "tecnico", os: { responsavelId: "saiu" } }),
    { celular: ["adm1", "adm2"], sino: ["ven1"] },
    "OS com técnico desativado: quem escolhe",
  );
  igual(
    quemAvisar({ ...base, papel: "adm", tambem: ["eng1", "adm1", "saiu"] }),
    { celular: ["adm1", "adm2", "eng1"], sino: ["ven1"] },
    "avisar também: sem repetir nem avisar quem saiu",
  );
  igual(quemAvisar({ ...base, papel: "engenheiro", tambem: ["ven1"] }), { celular: ["eng1", "ven1"], sino: [] }, "quem vai no celular não repete no sino");

  // --- quando pode tocar -----------------------------------------------------------

  const as = (utc: string) => new Date(`2026-12-23T${utc}:00Z`);
  confere(!podeTocar(as("09:59")), "6h59 em Sergipe: ainda não");
  confere(podeTocar(as("10:00")), "7h em Sergipe: pode");
  confere(podeTocar(as("22:59")), "19h59 em Sergipe: pode");
  confere(!podeTocar(as("23:00")), "20h em Sergipe: não");
  confere(!podeTocar(as("02:00")), "23h em Sergipe: não");

  // --- juntar por pessoa -------------------------------------------------------------

  const a = (usuarioId: string, n: number, extra: Partial<ParaOCelular> = {}): ParaOCelular => ({
    usuarioId,
    titulo: `Aviso ${n}`,
    texto: `Texto ${n}`,
    tipo: "etapa",
    projetoId: null,
    ordemServicoId: null,
    ...extra,
  });
  const dois = juntarPorPessoa([a("x", 1, { ordemServicoId: "os1", projetoId: "p1" }), a("x", 2, { projetoId: "p2" })]);
  igual(dois.length, 2, "dois avisos: dois toques");
  igual(dois[0].dados, { tipo: "os", osId: "os1", projetoId: "p1" }, "aviso de OS abre a OS no app");
  igual(dois[1].dados, { tipo: "projeto", projetoId: "p2" }, "aviso de projeto não finge ser OS");
  const quatro = juntarPorPessoa([a("x", 1), a("x", 2), a("x", 3), a("x", 4), a("y", 5)]);
  igual(quatro.length, 2, "quatro avisos de uma pessoa: um toque só; a outra recebe o dela");
  igual(quatro[0].titulo, "4 avisos novos no Selebi", "o toque junto diz quantos são");
  igual(quatro[0].corpo, "Aviso 1 · Aviso 2 · Aviso 3 e mais 1", "o toque junto diz quais são");

  // --- a idade na lista --------------------------------------------------------------

  const agora = as("15:00"); // 12h em Sergipe
  igual(idadeDoAviso(new Date(agora.getTime() - 20_000), agora), "agora", "idade: agora");
  igual(idadeDoAviso(new Date(agora.getTime() - 5 * 60_000), agora), "há 5 min", "idade: minutos");
  igual(idadeDoAviso(as("11:30"), agora), "há 3 h", "idade: horas do mesmo dia");
  igual(idadeDoAviso(new Date("2026-12-23T02:00:00Z"), agora), "ontem", "23h de ontem em Sergipe é ontem, embora em UTC já seja hoje");
  igual(idadeDoAviso(new Date("2026-12-19T15:00:00Z"), agora), "há 4 dias", "idade: dias");

  // --- o link só leva para dentro do site ---------------------------------------------

  igual(linkInterno("/projeto/abc?x=1#lista"), "/projeto/abc?x=1#lista", "caminho de dentro passa");
  for (const ruim of ["https://golpe.invalid", "//golpe.invalid", "/\\golpe.invalid", "javascript:alert(1)", "", null]) {
    igual(linkInterno(ruim), null, `link recusado: ${ruim}`);
  }

  // --- o nome do documento -------------------------------------------------------------

  const nome = nomeBase("contrato", "José da Silva / Loja", true);
  igual(nome, "CONTRATO - JOSE DA SILVA LOJA ASSINADO", "nome do documento sem acento nem barra");
  igual(nomeLivre(nome, ".pdf", new Set()), `${nome}.pdf`, "primeira versão: sem número");
  igual(nomeLivre(nome, ".pdf", new Set([`${nome}.pdf`])), `${nome} V2.pdf`, "segunda versão: V2");
  igual(nomeLivre(nome, ".pdf", new Set([`${nome}.pdf`, `${nome} V2.pdf`])), `${nome} V3.pdf`, "terceira versão: V3");
  igual(nomeLivre(nome, ".jpg", new Set([`${nome}.pdf`])), `${nome}.jpg`, "outra extensão é outro nome");

  // --- os erros do banco ----------------------------------------------------------------

  const postgres = Object.assign(new Error('duplicate key value violates unique constraint "usuario_cpf_uq"'), {
    code: "23505",
    constraint_name: "usuario_cpf_uq",
  });
  const embrulhado = Object.assign(new Error('Failed query: insert into "usuario" values ($1, $2)\nparams: Ana Lima,00000000191', { cause: postgres }), {
    query: 'insert into "usuario" values ($1, $2)',
    params: ["Ana Lima", "00000000191"],
  });
  confere(violouUnico(embrulhado, "usuario_cpf_uq"), "índice único: acha o erro embrulhado pelo Drizzle");
  confere(violouUnico(embrulhado), "índice único: sem dizer qual, qualquer um");
  confere(!violouUnico(embrulhado, "os_numero_uq"), "índice único: outro índice não conta");
  confere(!violouUnico(new Error("os_numero_uq não existe")), "índice único: erro comum não conta");
  const limpo = semValoresDoBanco(embrulhado);
  confere(limpo.mensagem.includes("usuario_cpf_uq") && limpo.mensagem.includes("$1"), "erro do banco: fica o motivo e a consulta");
  confere(!`${limpo.mensagem}${limpo.pilha}`.includes("00000000191"), "erro do banco: o CPF não sai do servidor");
  confere(!`${limpo.mensagem}${limpo.pilha}`.includes("Ana Lima"), "erro do banco: o nome não sai do servidor");
  igual(semValoresDoBanco(new Error("sem espaço no Drive")).mensagem, "sem espaço no Drive", "erro comum passa inteiro");
}
