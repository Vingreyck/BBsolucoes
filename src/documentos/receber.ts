import { and, eq, sql } from "drizzle-orm";

import { db, schema } from "@/db";
import { violouUnico } from "@/db/erros";
import { avancarPorDocumentos, naoAndou } from "@/projeto/automatico";

import type { TipoDeDocumento } from "./conteudo";
import { enviarArquivo, moverParaLixeira } from "./drive";
import { limparNome, pastaDoCliente } from "./pastas";

/**
 * O documento que chega: vai para a pasta do cliente no Drive, entra no dossiê e
 * faz a esteira andar.
 *
 * São dois portões para o mesmo lugar — a equipe, pela tela do dossiê, e o
 * próprio cliente, pelo link de acompanhamento. Quem confere a permissão e o
 * conteúdo do arquivo é quem chama. A diferença daqui para dentro é uma: papel
 * assinado que o cliente manda fica "a conferir" até o escritório aceitar.
 */

/** 60 MB. O maior memorial escaneado do Drive da BB tem 30. */
export const TAMANHO_MAXIMO = 60 * 1024 * 1024;

const ROTULO_ARQUIVO: Record<string, string> = {
  art: "ART",
  boleto_art: "BOLETO ART",
  contrato: "CONTRATO",
  memorial: "MEMORIAL",
  procuracao: "PROCURACAO",
  recibo: "RECIBO",
  documento_pessoal: "DOCUMENTO",
  uc_geradora: "UC GERADORA",
  projeto_eletrico: "PROJETO ELETRICO",
  simulacao: "SIMULACAO",
  uc_beneficiaria: "UCS",
  compensativo: "COMPENSATIVO",
  nota_fiscal: "NOTA FISCAL",
  ficha_cadastral: "FICHA",
  datasheet: "DATASHEET",
  comprovante: "COMPROVANTE",
  declaracao: "DECLARACAO",
  orcamento: "ORCAMENTO",
  foto_padrao: "PADRAO",
  protocolo: "PROTOCOLO",
  outro: "OUTRO",
};

/** "CONTRATO - FULANO DE TAL ASSINADO", sem a extensão. */
export function nomeBase(tipo: string, cliente: string, assinado: boolean): string {
  return `${ROTULO_ARQUIVO[tipo] ?? tipo.toUpperCase()} - ${limparNome(cliente).toUpperCase()}${assinado ? " ASSINADO" : ""}`;
}

/**
 * O primeiro nome que ainda não existe na pasta: "MEMORIAL - FULANO.pdf", depois
 * "MEMORIAL - FULANO V2.pdf".
 *
 * O banco não aceita dois documentos do cliente com o mesmo nome. Sem isto, a
 * segunda versão subia para o Drive e era recusada em seguida: o arquivo ficava
 * lá, e o dossiê não sabia dele.
 */
export function nomeLivre(base: string, extensao: string, usados: ReadonlySet<string>): string {
  for (let n = 1; ; n++) {
    const nome = `${base}${n === 1 ? "" : ` V${n}`}${extensao}`;
    if (!usados.has(nome)) return nome;
  }
}

export interface DocumentoRecebido {
  empresaId: string;
  projeto: { id: string; titulo: string; clienteId: string; cliente: { id: string; nome: string } };
  tipo: (typeof schema.tipoDocumento.enumValues)[number];
  assinado: boolean;
  conteudo: Uint8Array;
  /** O tipo reconhecido pelo conteúdo (`tipoDoDocumento`): dele saem o MIME e a extensão. */
  real: TipoDeDocumento;
  /** Quem enviou. Nulo quando foi o próprio cliente. */
  usuarioId: string | null;
}

export async function receberDocumento(
  d: DocumentoRecebido,
): Promise<{ id: string; nome: string; versao: number; andou: string | null }> {
  const { projeto } = d;
  // A pasta que o cliente já tem no Drive, ou uma nova sob CLIENTES <ano>.
  const pastaId = await pastaDoCliente(d.empresaId, projeto.cliente);
  const base = nomeBase(d.tipo, projeto.cliente.nome, d.assinado);
  const conferir = d.assinado && d.usuarioId === null;

  const escolherNome = async () => {
    const usados = await db
      .select({ nome: schema.documento.nomeArquivo })
      .from(schema.documento)
      .where(
        and(
          eq(schema.documento.clienteId, projeto.clienteId),
          eq(schema.documento.caminho, ""),
          sql`starts_with(${schema.documento.nomeArquivo}, ${base})`,
        ),
      );
    return nomeLivre(base, d.real.extensao, new Set(usados.map((u) => u.nome)));
  };

  let nome = await escolherNome();
  const enviado = await enviarArquivo({ nome, mimeType: d.real.mime, pastaId, conteudo: d.conteudo });

  let gravado: { id: string; versao: number };
  for (let tentativa = 0; ; tentativa++) {
    try {
      gravado = await db.transaction(async (tx) => {
        /**
         * Versão: uma a mais que a maior que já existe deste tipo no dossiê.
         *
         * Substituir o arquivo antigo seria perder o histórico — e no Drive da BB
         * "Memorial Descritivo Assinado" e "Memorial Descritivo Assinado V2"
         * convivem justamente porque alguém precisou do anterior.
         */
        const [{ maior }] = await tx
          .select({ maior: sql<number>`coalesce(max(${schema.documento.versao}), 0)` })
          .from(schema.documento)
          .where(and(eq(schema.documento.projetoId, projeto.id), eq(schema.documento.tipo, d.tipo)));
        const versao = Number(maior) + 1;

        const [novo] = await tx
          .insert(schema.documento)
          .values({
            empresaId: d.empresaId,
            clienteId: projeto.clienteId,
            projetoId: projeto.id,
            tipo: d.tipo,
            // Contrato sem a marca "Já está assinado" é a via ainda sem assinatura: não
            // conta como entregue, e a esteira só anda quando a assinada chegar.
            status: conferir
              ? "conferir"
              : d.assinado
                ? "assinado"
                : d.tipo === "contrato"
                  ? "aguardando_assinatura"
                  : "indefinido",
            versao,
            nomeArquivo: nome,
            caminho: "",
            linkDrive: enviado.webViewLink ?? `https://drive.google.com/file/d/${enviado.id}/view`,
            pastaExterna: pastaId.slice(0, 80),
            origem: `CLIENTES ${new Date().getFullYear()}`,
            tamanhoBytes: d.conteudo.byteLength,
            modificadoEm: new Date(),
            criadoPor: d.usuarioId,
            enviadoPeloCliente: d.usuarioId === null,
          })
          .returning({ id: schema.documento.id });

        await tx.insert(schema.documentoAcesso).values({
          empresaId: d.empresaId,
          documentoId: novo.id,
          descricao: `${nome} (${projeto.titulo})${d.usuarioId ? "" : " — enviado pelo cliente"}`,
          usuarioId: d.usuarioId,
          acao: "enviou",
        });

        // O contrato assinado marca o dia em que o cliente assinou (a métrica de dias
        // desde a assinatura parte daqui). Só o primeiro vale: versão nova não zera.
        if (d.tipo === "contrato" && d.assinado && !conferir) {
          await tx
            .update(schema.projeto)
            .set({ contratoAssinadoEm: sql`coalesce(${schema.projeto.contratoAssinadoEm}, now())` })
            .where(eq(schema.projeto.id, projeto.id));
        }
        return { id: novo.id, versao };
      });
      break;
    } catch (e) {
      // Alguém enviou outro com o mesmo nome enquanto este subia: fica com o nome seguinte.
      if (tentativa < 3 && violouUnico(e, "documento_arquivo_uq")) {
        nome = await escolherNome();
        continue;
      }
      // Fora do dossiê ninguém acharia este arquivo: não fica solto no Drive.
      await moverParaLixeira(enviado.id).catch((falha) =>
        console.error(`[documentos] ${enviado.id} ficou no Drive sem dossiê:`, falha instanceof Error ? falha.message : falha),
      );
      throw e;
    }
  }

  // Com este documento a etapa pode ter ficado completa: a esteira anda sozinha.
  const andou = await avancarPorDocumentos(d.empresaId, projeto.id, d.usuarioId).catch((e) => naoAndou(projeto.id, e));
  return { ...gravado, nome, andou };
}
