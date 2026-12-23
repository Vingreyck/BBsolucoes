import { and, count, eq, isNull, ne, sql } from "drizzle-orm";
import type { Metadata } from "next";
import { Inter, Outfit } from "next/font/google";
import { headers } from "next/headers";

import { podeVerDocumentos } from "@/auth/permissao";
import { usuarioAtual } from "@/auth/sessao";
import { contarNaoLidos } from "@/avisos/avisos";
import { db, schema } from "@/db";
import { podeVerEstoque } from "@/estoque/estoque";
import { contarPendenciasDeUsina } from "@/geracao/pendencias-de-usina";
import { ehGestaoWeb } from "@/os/acesso";

import { BarraLateral, type GrupoMenu } from "./barra-lateral";
import { BarraSuperior } from "./barra-superior";
import { CHAVE_MENU } from "./menu";
import { SCRIPT_TEMA } from "./tema";
import "./globals.css";

/**
 * Inter, a fonte dos hubs: números com a mesma largura (tabular) e boa leitura
 * em tamanho pequeno, que é onde vivem tabelas e etiquetas. Vem baixada no
 * build e servida pelo próprio site — o navegador não fala com o Google.
 */
const fonte = Inter({ subsets: ["latin"], display: "swap", variable: "--fonte" });
/** Outfit 600: só no nome "Selebi", ao lado do símbolo (`app/_ui/marca.tsx`). */
const fonteMarca = Outfit({ subsets: ["latin"], weight: "600", display: "swap", variable: "--fonte-marca" });
const fontes = `${fonte.variable} ${fonteMarca.variable}`;

export const metadata: Metadata = {
  title: "Selebi",
  description: "Cadastro, esteira, ordens de serviço e monitoramento solar",
};

const PAPEL_ROTULO: Record<string, string> = {
  adm: "Administrador",
  vendedor: "Vendedor",
  engenheiro: "Engenheiro",
  tecnico: "Técnico",
  estoque: "Estoque",
};

async function alertasAbertos(empresaId: string): Promise<number> {
  const [linha] = await db
    .select({ n: count() })
    .from(schema.alerta)
    .where(
      and(
        eq(schema.alerta.empresaId, empresaId),
        ne(schema.alerta.status, "resolvido"),
        // usina arquivada no recomeço não entra na conta
        sql`${schema.alerta.usinaId} in (select id from usina where arquivada_em is null)`,
      ),
    );
  return Number(linha?.n ?? 0);
}

/** Entradas do estoque lidas e ainda não conferidas — o número ao lado de Entradas. */
async function entradasParaConferir(empresaId: string): Promise<number> {
  const [linha] = await db
    .select({ n: count() })
    .from(schema.entradaEstoque)
    .where(and(eq(schema.entradaEstoque.empresaId, empresaId), eq(schema.entradaEstoque.situacao, "rascunho")));
  return Number(linha?.n ?? 0);
}

/** Pedidos de acesso esperando o administrador — o número ao lado de Usuários. */
async function pedidosPendentes(empresaId: string): Promise<number> {
  const [linha] = await db
    .select({ n: count() })
    .from(schema.usuario)
    .where(and(eq(schema.usuario.empresaId, empresaId), isNull(schema.usuario.aprovadoEm)));
  return Number(linha?.n ?? 0);
}

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const cabecalhos = await headers();
  // O acompanhamento do cliente (`/acompanhar/…`) abre sem o menu até para quem é da equipe.
  const usuario = cabecalhos.has("x-pagina-publica") ? null : await usuarioAtual();

  // O número da vez, sorteado no `middleware.ts`: sem ele a política de conteúdo
  // barraria os scripts abaixo, como barra qualquer script escrito no HTML.
  // O navegador esconde o `nonce` depois de usar (segurança), e o React acusava
  // "diferença na hidratação" — daí o `suppressHydrationWarning` nesses scripts.
  const nonce = cabecalhos.get("x-nonce") ?? undefined;

  // Sem sessão não há menu: login e páginas públicas ficam limpas. O tema
  // (claro/escuro) vale aqui também, para a tela de entrada abrir como a pessoa deixou.
  if (!usuario) {
    return (
      <html lang="pt-BR" className={fontes} suppressHydrationWarning>
        <head>
          <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: SCRIPT_TEMA }} />
        </head>
        <body>{children}</body>
      </html>
    );
  }

  const temEstoque = podeVerEstoque(usuario.papel);
  const gestao = ehGestaoWeb(usuario.papel);
  const [temDocumentos, alertas, pedidos, semDono, paraConferir, avisosPorLer] = await Promise.all([
    podeVerDocumentos(usuario.empresaId, usuario.papel),
    alertasAbertos(usuario.empresaId),
    usuario.papel === "adm" ? pedidosPendentes(usuario.empresaId) : Promise.resolve(0),
    // Usinas sem dono e instalações que ainda não apareceram no portal: o número ao lado de "Sem dono".
    gestao ? contarPendenciasDeUsina(usuario.empresaId) : Promise.resolve(0),
    temEstoque ? entradasParaConferir(usuario.empresaId) : Promise.resolve(0),
    contarNaoLidos(usuario.id),
  ]);
  const temOs = usuario.papel !== "estoque";

  // Esconder o link é cortesia; quem barra é a própria página.
  const grupos: GrupoMenu[] = [
    { itens: [{ href: "/", rotulo: "Início", icone: "inicio" }] },
    {
      titulo: "Comercial",
      itens: [
        { href: "/esteira", rotulo: "Esteira de projetos", icone: "esteira" },
        ...(gestao ? [{ href: "/propostas", rotulo: "Propostas", icone: "propostas" as const }] : []),
        ...(temDocumentos
          ? [
              { href: "/documentos", rotulo: "Documentos", icone: "documentos" as const },
              { href: "/documentos/cobranca", rotulo: "Cobrar documentos", icone: "cobranca" as const },
              ...(gestao ? [{ href: "/energisa", rotulo: "Energisa", icone: "energisa" as const }] : []),
            ]
          : []),
      ],
    },
    ...(temOs
      ? [
          {
            titulo: "Operação",
            itens: [
              { href: "/os", rotulo: "Ordens de serviço", icone: "os" as const },
              { href: "/os/agenda", rotulo: "Agenda", icone: "agenda" as const },
              ...(gestao ? [{ href: "/os/acompanhamento", rotulo: "Em campo", icone: "campo" as const }] : []),
            ],
          },
        ]
      : []),
    ...(temEstoque
      ? [
          {
            titulo: "Estoque",
            itens: [
              { href: "/estoque", rotulo: "Saldo", icone: "estoque" as const },
              { href: "/estoque/entradas", rotulo: "Entradas", icone: "entradas" as const, contador: paraConferir },
              { href: "/estoque/movimentos", rotulo: "Movimentos", icone: "movimentos" as const },
              { href: "/estoque/relatorio", rotulo: "Relatório de saldo", icone: "relatorios" as const },
              { href: "/estoque/analise", rotulo: "Consumo e compras", icone: "analise" as const },
            ],
          },
        ]
      : []),
    {
      titulo: "Monitoramento",
      itens: [
        { href: "/usinas", rotulo: "Usinas", icone: "usinas" },
        { href: "/alertas", rotulo: "Alertas", icone: "alertas", contador: alertas },
        ...(gestao ? [{ href: "/usinas/sem-dono", rotulo: "Sem dono", icone: "semDono" as const, contador: semDono }] : []),
        { href: "/coleta", rotulo: "Coleta", icone: "coleta" },
        ...(gestao
          ? [
              { href: "/relatorios", rotulo: "Relatórios do mês", icone: "relatorios" as const },
              { href: "/cadastro", rotulo: "Nova usina", icone: "novaUsina" as const },
            ]
          : []),
      ],
    },
    ...(usuario.papel === "adm"
      ? [
          {
            titulo: "Administração",
            itens: [
              { href: "/administracao/usuarios", rotulo: "Usuários", icone: "usuarios" as const, contador: pedidos },
              { href: "/administracao/modelos", rotulo: "Modelos de OS", icone: "modelos" as const },
              { href: "/administracao/equipamentos", rotulo: "Equipamentos", icone: "equipamentos" as const },
              { href: "/administracao/empresa", rotulo: "Dados da empresa", icone: "empresa" as const },
              { href: "/administracao/proposta", rotulo: "Padrões da proposta", icone: "proposta" as const },
            ],
          },
        ]
      : []),
  ];

  return (
    <html lang="pt-BR" className={fontes} suppressHydrationWarning>
      <head>
        {/* Antes de pintar: aplica o tema claro/escuro (a escolha guardada ou o do sistema). */}
        <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: SCRIPT_TEMA }} />
        {/* Antes de pintar: aplica o menu recolhido, se a pessoa deixou assim. Sem isto
            a tela abriria com o menu largo e encolheria logo depois, piscando. */}
        <script
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{
            __html: `try{if(localStorage.getItem("${CHAVE_MENU}")==="recolhido")document.documentElement.dataset.menu="recolhido"}catch(e){}`,
          }}
        />
      </head>
      <body>
        <div className="casca">
          <BarraLateral
            grupos={grupos}
            usuario={{ nome: usuario.nome, papel: PAPEL_ROTULO[usuario.papel] ?? usuario.papel }}
          />
          <div className="conteudo">
            <BarraSuperior podeCriarOs={gestao} podeCriarProjeto={gestao} avisosPorLer={avisosPorLer} />
            {children}
          </div>
        </div>
      </body>
    </html>
  );
}
