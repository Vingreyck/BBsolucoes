#!/usr/bin/env bash
# Volta o banco para uma cópia de segurança, sem jogar a cópia por cima do banco em uso.
#
#   bash scripts/restaurar.sh backups/selebi-AAAA-MM-DD-HHMM.sql.gz
#
# Carregar a cópia direto no banco que já tem dados dá "já existe" e chave
# duplicada em cada tabela, e o que estava estragado continua lá. Aqui a cópia
# vai para um banco novo, ao lado, e só depois de carregada inteira os dois
# trocam de nome.
#
# O que ele faz, nesta ordem — e para no primeiro erro:
#   1. confere se o arquivo está inteiro
#   2. carrega a cópia num banco novo (o site continua no ar, com o banco atual)
#   3. mostra quantas linhas vieram, ao lado das de agora, e pede confirmação
#   4. para o site e o coletor, troca os nomes, aplica as migrações e sobe de novo
#
# O banco de antes não é apagado: fica guardado com a data no nome. O script
# termina dizendo como voltar para ele e como apagá-lo depois.
#
# A cópia que veio do Drive é cifrada; abra antes com `npm run backup:abrir`.
# Rode na pasta do projeto (~/BBsolucoes), como o usuário que roda o Docker.

set -euo pipefail
cd "$(dirname "$0")/.."

COPIA="${1:-}"
if [[ -z "$COPIA" || ! -f "$COPIA" ]]; then
  echo "Diga qual cópia restaurar. As que estão aqui, da mais nova para a mais velha:" >&2
  ls -1t backups/selebi-*.sql.gz 2>/dev/null | head -10 >&2 || true
  echo "Uso: bash scripts/restaurar.sh backups/selebi-AAAA-MM-DD-HHMM.sql.gz" >&2
  exit 1
fi
if [[ "$COPIA" == *.cifrado ]]; then
  echo "Esta é a cópia cifrada do Drive. Abra antes: npm run backup:abrir -- $COPIA" >&2
  exit 1
fi

BANCO=$(grep -E '^POSTGRES_DB=' .env 2>/dev/null | head -1 | cut -d= -f2- | tr -d "\"'\r" || true)
BANCO="${BANCO:-bbsolucoes}"
if [[ ! "$BANCO" =~ ^[a-z_][a-z0-9_]*$ ]]; then
  echo "O nome do banco no .env (POSTGRES_DB) não é o esperado: '$BANCO'." >&2
  exit 1
fi
CARIMBO=$(date +%Y%m%d%H%M%S)
NOVO="${BANCO}_restaurado_${CARIMBO}"
ANTIGO="${BANCO}_antes_${CARIMBO}"

# O psql de dentro do container. `-X` ignora configuração de usuário e
# ON_ERROR_STOP faz qualquer erro da cópia parar o script.
sql() {
  local banco="$1"
  shift
  docker compose exec -T db psql -X -q -v ON_ERROR_STOP=1 -U postgres -d "$banco" "$@"
}

contar() {
  sql "$1" -At -c "select count(*) from public.$2" </dev/null 2>/dev/null || echo "—"
}

echo "== 1/4 Conferindo o arquivo"
gzip -t "$COPIA"
# A marca do fim de um dump completo. Sem ela, a cópia foi cortada no meio.
fim=$(gunzip -c "$COPIA" | tail -n 20)
if [[ "$fim" != *"PostgreSQL database dump complete"* ]]; then
  echo "A cópia está cortada: falta o fim do arquivo. Use outra." >&2
  exit 1
fi

echo "== 2/4 Carregando em $NOVO (o site continua no ar)"
sql postgres -c "create database $NOVO" </dev/null
if ! gunzip -c "$COPIA" | sql "$NOVO" >/dev/null; then
  echo "A cópia não carregou. Nada mudou no sistema; apagando o banco novo." >&2
  sql postgres -c "drop database if exists $NOVO" </dev/null || true
  exit 1
fi

echo "== 3/4 O que veio na cópia, ao lado do banco de agora"
printf '  %-18s %10s %10s\n' "" "copia" "agora"
for tabela in empresa usuario cliente projeto documento ordem_servico movimento_estoque usina; do
  printf '  %-18s %10s %10s\n' "$tabela" "$(contar "$NOVO" "$tabela")" "$(contar "$BANCO" "$tabela")"
done
echo
echo "Tudo o que entrou no sistema depois desta cópia deixa de aparecer."
read -r -p "Digite RESTAURAR para trocar os bancos (qualquer outra coisa cancela): " resposta || resposta=""
if [[ "$resposta" != "RESTAURAR" ]]; then
  sql postgres -c "drop database if exists $NOVO" </dev/null
  echo "Cancelado. Nada mudou."
  exit 1
fi

echo "== 4/4 Trocando"
docker compose stop site coletor
sql postgres -c "select pg_terminate_backend(pid) from pg_stat_activity where datname in ('$BANCO', '$NOVO') and pid <> pg_backend_pid()" </dev/null >/dev/null
sql postgres -c "alter database $BANCO rename to $ANTIGO" </dev/null
if ! sql postgres -c "alter database $NOVO rename to $BANCO" </dev/null; then
  echo "A troca falhou no meio: devolvendo o banco de antes." >&2
  sql postgres -c "alter database $ANTIGO rename to $BANCO" </dev/null
  docker compose up -d --no-build site coletor
  exit 1
fi
# A cópia pode ser de antes da última atualização: aplica as migrações que faltam nela.
docker compose run --rm --no-deps -T site npm run migrar </dev/null
docker compose up -d --no-build site coletor

cat <<FIM

Restaurado. O banco de antes ficou guardado como $ANTIGO.

Para voltar para ele:
  docker compose stop site coletor
  docker compose exec -T db psql -U postgres -c "alter database $BANCO rename to $NOVO"
  docker compose exec -T db psql -U postgres -c "alter database $ANTIGO rename to $BANCO"
  docker compose up -d --no-build site coletor

Para apagá-lo, quando tiver certeza de que está tudo certo:
  docker compose exec -T db psql -U postgres -c "drop database $ANTIGO"
FIM
