import { asc, count, desc, eq, min } from "drizzle-orm";

import { db, schema } from "@/db";

/**
 * A empresa que os coletores e as importações alimentam.
 *
 * As credenciais dos portais ficam no `.env` e são de uma empresa só. Enquanto
 * havia uma única no banco, `empresa.findFirst()` acertava sempre. Com a segunda
 * (a de demonstração, que os revisores das lojas usam), ele passou a depender da
 * ordem física das linhas, e essa ordem muda: basta um UPDATE na empresa de
 * verdade — corrigir o endereço do contrato, por exemplo — para a de
 * demonstração vir primeiro. O coletor criaria ali as 143 usinas do parque, em
 * silêncio, e a empresa de verdade pararia de receber leitura.
 *
 * A regra: a empresa que já tem conta deste portal, com mais usinas ligadas;
 * sem conta dele, a que tem conta de qualquer portal; sem nenhuma, a mais
 * antiga.
 */
type Fabricante = (typeof schema.fabricantePortal.enumValues)[number];

export async function empresaPrincipal(fabricante?: Fabricante) {
  const { contaPortal, vinculoPortal } = schema;

  const [comConta] = await db
    .select({ empresaId: contaPortal.empresaId })
    .from(contaPortal)
    .leftJoin(vinculoPortal, eq(vinculoPortal.contaPortalId, contaPortal.id))
    .where(fabricante ? eq(contaPortal.fabricante, fabricante) : undefined)
    .groupBy(contaPortal.empresaId)
    .orderBy(desc(count(vinculoPortal.id)), asc(min(contaPortal.criadoEm)))
    .limit(1);

  if (comConta) {
    return db.query.empresa.findFirst({ where: eq(schema.empresa.id, comConta.empresaId) });
  }
  if (fabricante) return empresaPrincipal();
  return db.query.empresa.findFirst({ orderBy: asc(schema.empresa.criadoEm) });
}
