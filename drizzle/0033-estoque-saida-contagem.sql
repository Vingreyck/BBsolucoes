-- Estoque, rodada 3 (pedido de 21/12/2026): saída avulsa com cliente, carga
-- inicial (planilha, várias NF-e, contagem com leitor de código de barras) e
-- o material previsto da OS, que o app mostra para o técnico confirmar.
--
-- O `motivo` do movimento é texto (varchar), não enum: a saída avulsa entra
-- como 'saida' e a contagem como 'ajuste', sem ALTER TYPE.
--
-- Aplicada pelo `npm run migrar` (ou ./scripts/deploy.sh). Pode rodar de novo.

-- O código de barras (EAN/GTIN, cEAN da NF-e) e o último custo de cada item.
ALTER TABLE "item_estoque" ADD COLUMN IF NOT EXISTS "ean" varchar(20);
ALTER TABLE "item_estoque" ADD COLUMN IF NOT EXISTS "custo" numeric(12, 2);
CREATE INDEX IF NOT EXISTS "item_estoque_ean_idx" ON "item_estoque" ("empresa_id", "ean") WHERE "ean" IS NOT NULL;

-- Como a entrada mexe no saldo: soma (compra que chegou), define (a planilha
-- diz o que tem hoje: o saldo passa a ser aquilo) ou cadastro (só cria os
-- itens com código e custo; a quantidade sai da contagem).
ALTER TABLE "entrada_estoque" ADD COLUMN IF NOT EXISTS "modo" varchar(10) NOT NULL DEFAULT 'soma';

-- A saída avulsa: venda no balcão, obra, garantia, perda, uso interno.
CREATE TABLE IF NOT EXISTS "saida_estoque" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "empresa_id" uuid NOT NULL REFERENCES "empresa"("id") ON DELETE CASCADE,
  -- venda | obra | garantia | perda | interno | outro
  "motivo" varchar(12) NOT NULL,
  "cliente_id" uuid REFERENCES "cliente"("id") ON DELETE SET NULL,
  "projeto_id" uuid REFERENCES "projeto"("id") ON DELETE SET NULL,
  "observacao" text,
  -- lancada | desfeita
  "situacao" varchar(12) NOT NULL DEFAULT 'lancada',
  "criado_por" uuid REFERENCES "usuario"("id") ON DELETE SET NULL,
  "criado_em" timestamptz NOT NULL DEFAULT now(),
  "desfeita_por" uuid REFERENCES "usuario"("id") ON DELETE SET NULL,
  "desfeita_em" timestamptz
);
CREATE INDEX IF NOT EXISTS "saida_estoque_empresa_idx" ON "saida_estoque" ("empresa_id", "criado_em");

-- Uma contagem de inventário (site ou app): o que foi contado vira ajuste.
CREATE TABLE IF NOT EXISTS "contagem_estoque" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "empresa_id" uuid NOT NULL REFERENCES "empresa"("id") ON DELETE CASCADE,
  -- web | app
  "origem" varchar(10) NOT NULL DEFAULT 'web',
  "observacao" text,
  "itens" integer NOT NULL DEFAULT 0,
  "ajustes" integer NOT NULL DEFAULT 0,
  "criado_por" uuid REFERENCES "usuario"("id") ON DELETE SET NULL,
  "criado_em" timestamptz NOT NULL DEFAULT now(),
  -- Id gerado no celular: o reenvio da fila do app não lança duas vezes.
  "id_cliente" varchar(64)
);
CREATE UNIQUE INDEX IF NOT EXISTS "contagem_estoque_id_cliente_uq"
  ON "contagem_estoque" ("empresa_id", "id_cliente") WHERE "id_cliente" IS NOT NULL;

-- O livro passa a dizer de qual saída ou contagem veio, e para qual cliente e
-- obra (também na baixa pela OS): é o que dá o custo de material por obra.
ALTER TABLE "movimento_estoque" ADD COLUMN IF NOT EXISTS "saida_id" uuid REFERENCES "saida_estoque"("id") ON DELETE SET NULL;
ALTER TABLE "movimento_estoque" ADD COLUMN IF NOT EXISTS "contagem_id" uuid REFERENCES "contagem_estoque"("id") ON DELETE SET NULL;
ALTER TABLE "movimento_estoque" ADD COLUMN IF NOT EXISTS "cliente_id" uuid REFERENCES "cliente"("id") ON DELETE SET NULL;
ALTER TABLE "movimento_estoque" ADD COLUMN IF NOT EXISTS "projeto_id" uuid REFERENCES "projeto"("id") ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS "movimento_estoque_cliente_idx"
  ON "movimento_estoque" ("cliente_id") WHERE "cliente_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "movimento_estoque_saida_idx"
  ON "movimento_estoque" ("saida_id") WHERE "saida_id" IS NOT NULL;

-- O material previsto da OS (na instalação, o kit do projeto). Não mexe no
-- saldo: é a lista que o técnico confirma ou ajusta; o que ele confirma vira
-- `os_material`, e aí sim desconta.
CREATE TABLE IF NOT EXISTS "os_material_previsto" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "empresa_id" uuid NOT NULL REFERENCES "empresa"("id") ON DELETE CASCADE,
  "ordem_servico_id" uuid NOT NULL REFERENCES "ordem_servico"("id") ON DELETE CASCADE,
  -- Nulo quando o kit cita algo que ainda não é item do estoque.
  "item_id" uuid REFERENCES "item_estoque"("id") ON DELETE SET NULL,
  "descricao" text NOT NULL,
  "quantidade" numeric(12, 3) NOT NULL,
  "unidade" varchar(10) NOT NULL DEFAULT 'un',
  -- kit | manual
  "origem" varchar(10) NOT NULL DEFAULT 'kit',
  "ordem" integer NOT NULL DEFAULT 0,
  "criado_em" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "os_material_previsto_os_idx" ON "os_material_previsto" ("ordem_servico_id", "ordem");
