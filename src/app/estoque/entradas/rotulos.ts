/** As palavras das entradas do estoque, num lugar só (lista e conferência). */

export const SITUACAO_ENTRADA: Record<string, { rotulo: string; classe: string }> = {
  rascunho: { rotulo: "conferir", classe: "sev-atencao" },
  lancada: { rotulo: "lançada", classe: "st-concluida" },
  desfeita: { rotulo: "desfeita", classe: "st-cancelada" },
};

export const LEITURA_ROTULO: Record<string, string> = { xml: "XML", ia: "lida pela Groq", manual: "à mão", planilha: "planilha" };

export const ORIGEM_ROTULO: Record<string, string> = { lista: "lista da nota", observacao: "observação", pedido: "pedido", planilha: "planilha" };

/** Como a entrada mexe no saldo (migração 0033). */
export const MODO_ROTULO: Record<string, { titulo: string; explica: string; botao: string }> = {
  soma: { titulo: "Compra", explica: "As quantidades somam no saldo.", botao: "Lançar" },
  define: {
    titulo: "Carga inicial",
    explica: "As quantidades são o que tem hoje na loja: o saldo de cada item passa a ser esse número (a diferença fica no histórico como ajuste).",
    botao: "Ajustar o saldo de",
  },
  cadastro: {
    titulo: "Só cadastro",
    explica: "Os itens entram no cadastro com código, código de barras e custo. O saldo não muda: a quantidade de verdade sai da contagem.",
    botao: "Cadastrar",
  },
};
