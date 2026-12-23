-- O papel assinado que chega pelo link do cliente espera alguém aceitar (23/12/2026).
--
-- - `conferir`: o contrato, a procuração ou a declaração que o cliente mandou.
--   Está na pasta, mas não conta como assinado nem faz a esteira andar até o
--   escritório abrir e aceitar.
-- - `aceitou`: a trilha de auditoria já dizia quem devolveu (0035); faltava dizer
--   quem aceitou.
--
-- Aplicada pelo `npm run migrar` (ou ./scripts/deploy.sh). Pode rodar de novo.

ALTER TYPE "status_documento" ADD VALUE IF NOT EXISTS 'conferir';
ALTER TYPE "acao_documento" ADD VALUE IF NOT EXISTS 'aceitou';
