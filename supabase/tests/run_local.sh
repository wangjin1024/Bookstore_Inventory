#!/usr/bin/env bash
# 在本地 PostgreSQL（15+）上跑迁移和冒烟测试：
#   bash supabase/tests/run_local.sh
# 需要能以 postgres 超级用户连接（可用 PGHOST/PGPORT/PGUSER 指定）。会新建并覆盖数据库 bookstore_test。
set -euo pipefail
cd "$(dirname "$0")/.."
DB=${TEST_DB:-bookstore_test}
PSQL="psql -v ON_ERROR_STOP=1 -q"

dropdb --if-exists "$DB"
createdb "$DB"
$PSQL -d "$DB" -f tests/stub_supabase.sql
for f in migrations/*.sql; do
  echo "-- applying $f"
  $PSQL -d "$DB" -f "$f"
done
$PSQL -d "$DB" -f tests/smoke_test.sql
