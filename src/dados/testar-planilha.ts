/**
 * A leitura da planilha enviada pela tela (`abrir-planilha.ts`): abre a de
 * verdade e recusa a que encheria a memória do site. Roda dentro do
 * `npm run testar:regras`.
 */

import ExcelJS from "exceljs";

import { linhasDoXlsx, PlanilhaRecusada, tamanhoAberto, textoDoCsv } from "./abrir-planilha";

type Confere = (condicao: boolean, o_que: string) => void;

/** Recusou com a frase da tela, e não com um erro qualquer? */
async function recusa(fazer: () => unknown): Promise<boolean> {
  try {
    await fazer();
    return false;
  } catch (e) {
    return e instanceof PlanilhaRecusada;
  }
}

export async function testarPlanilha(confere: Confere): Promise<void> {
  const livro = new ExcelJS.Workbook();
  livro.addWorksheet("Capa").addRow(["Lista de preços"]);
  const itens = livro.addWorksheet("Itens");
  itens.addRow(["Código", "Descrição", "Preço"]);
  itens.addRow(["DJ40", "Disjuntor 40A", 32.5]);
  itens.addRow(["CB6", "Cabo 6 mm", 3.875]);
  const xlsx = Buffer.from(await livro.xlsx.writeBuffer());

  const primeira = await linhasDoXlsx(xlsx, "primeira");
  confere(primeira.length === 1 && primeira[0][0] === "Lista de preços", "planilha: a primeira aba");
  const maior = await linhasDoXlsx(xlsx, "maior");
  confere(maior.length === 3 && maior[1][1] === "Disjuntor 40A" && maior[1][2] === "32,5", "planilha: a aba com mais linhas");
  confere(maior[2][2] === "3,875", "planilha: três casas saem com vírgula, para não virar milhar");

  const aberto = tamanhoAberto(xlsx);
  confere(aberto > xlsx.length, `planilha: aberta (${aberto}) é maior que o zip (${xlsx.length})`);
  confere(await recusa(() => tamanhoAberto(xlsx, 1000)), "planilha: passou do teto, recusa sem abrir");
  confere(await recusa(() => tamanhoAberto(Buffer.from("isto não é um zip, nem de longe parecido"))), "planilha: lixo é recusado com frase");
  // Envio que caiu no meio não pode virar erro 500.
  confere(await recusa(() => linhasDoXlsx(xlsx.subarray(0, xlsx.length - 40), "primeira")), "planilha: arquivo cortado é recusado com frase");

  confere(textoDoCsv(Buffer.from("Descrição;Preço", "utf8")) === "Descrição;Preço", "csv em UTF-8");
  confere(textoDoCsv(Buffer.from("Descrição;Preço", "latin1")) === "Descrição;Preço", "csv do Excel antigo (Windows-1252)");
}
