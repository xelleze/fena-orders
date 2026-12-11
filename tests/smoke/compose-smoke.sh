#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."

unset AXIOM_TOKEN AXIOM_TRACES_URL NODE_ENV TRACE_EXPORTER
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-orders-smoke}"
export POSTGRES_PORT="${POSTGRES_PORT:-55432}"
export API_PORT="${API_PORT:-53000}"
export WEB_PORT="${WEB_PORT:-53001}"

API="http://localhost:${API_PORT}"
WEB="http://localhost:${WEB_PORT}"

compose() { docker compose --profile app "$@"; }
cleanup() { compose down --volumes --remove-orphans >/dev/null 2>&1 || true; }
fail() {
    echo "not ok - $*" >&2
    compose ps -a >&2 || true
    compose logs --no-color --tail 50 >&2 || true
    exit 1
}
pass() { echo "ok - $*"; }

container() { compose ps -a -q "$1"; }
exit_code() { docker inspect -f '{{.State.ExitCode}}' "$(container "$1")"; }
running() { docker inspect -f '{{.State.Running}}' "$(container "$1")"; }
sql() { compose exec -T db psql -U dev -d orders_db -tAc "$1"; }
connections() { sql "SELECT count(*) FROM pg_stat_activity WHERE application_name LIKE '$1%'"; }
logs_since() { compose logs --no-color --no-log-prefix --since "$2" "$1"; }

wait_until_stopped() {
    for _ in $(seq 1 60); do
        [ "$(running "$1")" = false ] && return 0
        sleep 1
    done
    fail "$1 did not stop within 60s"
}

wait_for_sql() {
    for _ in $(seq 1 30); do
        [ "$(sql "$1")" = "$2" ] && return 0
        sleep 1
    done
    fail "$3"
}

wait_for_zero_connections() {
    for _ in $(seq 1 20); do
        [ "$(connections "$1")" = 0 ] && return 0
        sleep 0.5
    done
    fail "connections named $1 were not released"
}

trap cleanup EXIT
cleanup

if [ "${SMOKE_SKIP_BUILD:-}" != 1 ]; then
    compose build --quiet
fi

if docker compose -f docker-compose.yml -f tests/smoke/failing-migration.compose.yml --profile app \
    up -d --wait >/dev/null 2>&1; then
    fail "the stack started although the migration failed"
fi
[ "$(exit_code migrate)" != 0 ] || fail "the failing migration exited 0"
for service in api worker web; do
    if [ -n "$(container "$service")" ] && [ "$(running "$service")" = true ]; then
        fail "$service started although the migration failed"
    fi
done
pass "a failed migration stops the API, worker and web from starting"
cleanup

compose up -d --wait >/dev/null 2>&1 || fail "the stack did not become healthy"
[ "$(exit_code migrate)" = 0 ] || fail "migrate exited $(exit_code migrate)"
for service in api worker; do
    [ "$(compose exec -T "$service" printenv NODE_ENV)" = production ] || fail "$service is not in production mode"
    if compose exec -T "$service" printenv AXIOM_TOKEN >/dev/null; then
        fail "$service has an AXIOM_TOKEN"
    fi
done
grep -q '"traceExporter":"none"' <<<"$(compose logs --no-color --no-log-prefix api)" || fail "the API did not report trace export off"
grep -q '"traceExporter":"none"' <<<"$(compose logs --no-color --no-log-prefix worker)" || fail "the worker did not report trace export off"
pass "the stack starts in production mode without cloud credentials after the migration succeeds"

health_headers="$(curl -fsS -D - -o /dev/null "$API/health")" || fail "API health check failed"
grep -qi '^x-trace-id: [0-9a-f]\{32\}' <<<"$health_headers" || fail "API response has no x-trace-id"
[ "$(curl -fsS "$API/health")" = '{"status":"ok"}' ] || fail "API health body is wrong"
pass "the API is healthy and traced"

grep -q '<div id="app">' <<<"$(curl -fsS "$WEB/")" || fail "the web app did not serve index.html"
grep -q '<div id="app">' <<<"$(curl -fsS "$WEB/orders/123/details")" || fail "a client-side route did not fall back to index.html"
[ "$(curl -fsS "$WEB/api/health")" = '{"status":"ok"}' ] || fail "the web origin did not proxy /api to the API"
compose exec -T web sh -c 'grep -q "/api" /usr/share/nginx/html/assets/*.js' || fail "the web bundle does not call /api"
pass "the web app serves client routes and reaches the API through /api"

for service in api worker; do
    command="$(compose exec -T "$service" sh -c 'tr "\0" " " </proc/1/cmdline')"
    [[ "$command" == "node dist/"* ]] || fail "$service PID 1 is '$command', not node"
    [ "$(compose exec -T "$service" id -un)" = node ] || fail "$service does not run as the node user"
    if compose exec -T "$service" sh -c 'command -v bun' >/dev/null; then
        fail "$service image contains bun"
    fi
done
pass "the API and worker run their production builds on Node.js as a non-root user"

journal_before="$(sql "SELECT count(*) FROM drizzle.__drizzle_migrations")"
queues_before="$(sql "SELECT string_agg(name || ':' || retry_limit, ',' ORDER BY name) FROM pgboss.queue")"
compose run --rm --no-deps migrate >/dev/null 2>&1 || fail "a repeated migration failed"
compose run --rm --no-deps migrate >/dev/null 2>&1 || fail "a third migration failed"
[ "$(sql "SELECT count(*) FROM drizzle.__drizzle_migrations")" = "$journal_before" ] || fail "repeated migrations changed the journal"
[ "$(sql "SELECT string_agg(name || ':' || retry_limit, ',' ORDER BY name) FROM pgboss.queue")" = "$queues_before" ] ||
    fail "repeated migrations changed the queues"
pass "migrations can be repeated without changes"

[ "$(sql "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")" = 14 ] ||
    fail "the business schema was not created"
seed() { compose run --rm --no-deps migrate node dist/seed.mjs 2>/dev/null | grep '"msg":"seed applied"'; }
grep -q '"customers":{"inserted":4,"existing":0}' <<<"$(seed)" || fail "the first seed did not insert the synthetic customers"
sql "UPDATE products SET in_stock = in_stock - 1 WHERE id = 'syn-prd-001'" >/dev/null
stock_before="$(sql "SELECT in_stock FROM products WHERE id = 'syn-prd-001'")"
grep -q '"customers":{"inserted":0,"existing":4}' <<<"$(seed)" || fail "a repeated seed inserted customers again"
[ "$(sql "SELECT in_stock FROM products WHERE id = 'syn-prd-001'")" = "$stock_before" ] || fail "a repeated seed reset inventory"
pass "the worker image seeds synthetic data once and leaves mutable data alone"

grep -q '"nextCursor":"' <<<"$(curl -fsS "$WEB/api/products?limit=2")" || fail "the catalogue did not page through the web origin"
[ "$(curl -fsS "$WEB/api/products/syn-prd-008")" = "$(curl -fsS "$API/products/syn-prd-008")" ] || fail "product details differ through the proxy"
identify="$(curl -fsS -D - -H 'content-type: application/json' -d '{"email":"AVA.THOMPSON@example.com"}' "$WEB/api/customers/identify")" ||
    fail "customer identification failed"
grep -qi '^cache-control: no-store' <<<"$identify" || fail "customer identification is cacheable"
grep -q '{"name":"Ava Thompson","deliveryCountry":"GB","orderCurrency":"GBP"}' <<<"$identify" || fail "customer identification returned the wrong body"
pass "the catalogue and customer identification work through the web origin"

grep -q '"syn-prd-003".*"displayPrice":{"status":"available","currency":"EUR","unitPriceMinor":29785' <<<"$(curl -fsS "$WEB/api/products?currency=EUR&limit=3")" ||
    fail "the catalogue did not convert prices to EUR"
orders_before="$(sql "SELECT count(*) FROM orders")"
preview="$(curl -fsS -H 'content-type: application/json' \
    -d '{"email":"liam.obrien@example.ie","items":[{"productId":"syn-prd-003","quantity":2}],"couponCodes":["welcome10"]}' \
    "$WEB/api/checkout/preview")" || fail "checkout preview failed"
grep -q '"exchangeRate":"1.15"' <<<"$preview" || fail "checkout preview did not use the simulated rate"
grep -q '"fingerprint":"v2:[0-9a-f]\{64\}"' <<<"$preview" || fail "checkout preview has no fingerprint"
[ "$(sql "SELECT count(*) FROM orders")" = "$orders_before" ] || fail "checkout preview created an order"
[ "$(sql "SELECT rate FROM exchange_rates WHERE provider = 'simulated'")" = "1.15" ] || fail "the simulated rate was not cached"
pass "checkout preview and catalogue conversion work offline through the web origin"

fingerprint="$(grep -o '"fingerprint":"v2:[0-9a-f]\{64\}"' <<<"$preview" | cut -d'"' -f4)"
order="$(curl -fsS -H 'content-type: application/json' -H 'idempotency-key: smoke-order-1' \
    -d "{\"email\":\"liam.obrien@example.ie\",\"items\":[{\"productId\":\"syn-prd-003\",\"quantity\":2}],\"couponCodes\":[\"welcome10\"],\"fingerprint\":\"$fingerprint\"}" \
    "$WEB/api/orders")" || fail "order creation failed"
order_id="$(grep -o '"id":"[0-9a-f-]\{36\}"' <<<"$order" | head -1 | cut -d'"' -f4)"
[ -n "$order_id" ] || fail "order creation returned no id"
[ "$(sql "SELECT count(*) FROM pgboss.job WHERE name = 'order.expire' AND singleton_key = '$order_id'")" = 1 ] ||
    fail "no expiration job was scheduled for the order"
[ "$(sql "SELECT count(*) FROM pgboss.schedule WHERE name = 'order.expire-overdue'")" = 1 ] || fail "the expiration sweep is not scheduled"
paid="$(curl -fsS -H 'content-type: application/json' -H 'idempotency-key: smoke-pay-1' -d '{}' "$WEB/api/orders/$order_id/payments")" ||
    fail "payment failed"
grep -q '"status":"confirmed"' <<<"$paid" || fail "the paid order is not confirmed"
[ "$(sql "SELECT completed_orders_count FROM customers WHERE email = 'liam.obrien@example.ie'")" -gt 0 ] || fail "the completed count did not change"
pass "orders are created, paid and scheduled for expiry through the web origin"

wait_for_sql "SELECT status FROM notifications WHERE order_id = '$order_id' AND type = 'order_confirmation'" sent \
    "the worker did not send the order confirmation"
curl -fsS -H 'content-type: application/json' -H 'idempotency-key: smoke-refund-1' -d '{}' "$WEB/api/orders/$order_id/refunds" >/dev/null ||
    fail "the refund request failed"
wait_for_sql "SELECT status FROM orders WHERE id = '$order_id'" refunded "the worker did not complete the refund"
wait_for_sql "SELECT status FROM notifications WHERE order_id = '$order_id' AND type = 'refund_confirmation'" sent \
    "the worker did not send the refund confirmation"
pass "the worker sends confirmation emails and completes refunds"

[ "$(connections orders-worker)" -gt 0 ] || fail "the worker holds no connections"
since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
compose kill -s SIGTERM worker >/dev/null 2>&1
wait_until_stopped worker
[ "$(exit_code worker)" = 0 ] || fail "worker exited $(exit_code worker) after SIGTERM"
grep -q '"reason":"SIGTERM".*"msg":"shutdown requested"' <<<"$(logs_since worker "$since")" || fail "worker did not log the SIGTERM"
grep -q '"msg":"worker stopped"' <<<"$(logs_since worker "$since")" || fail "worker did not finish stopping after SIGTERM"
wait_for_zero_connections orders-worker
pass "the worker stops on SIGTERM, exits 0 and releases its connections"

compose start worker >/dev/null 2>&1
for _ in $(seq 1 30); do
    [ "$(connections orders-worker)" -gt 0 ] && break
    sleep 1
done
since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
compose kill -s SIGINT worker >/dev/null 2>&1
wait_until_stopped worker
[ "$(exit_code worker)" = 0 ] || fail "worker exited $(exit_code worker) after SIGINT"
grep -q '"reason":"SIGINT".*"msg":"shutdown requested"' <<<"$(logs_since worker "$since")" || fail "worker did not log the SIGINT"
wait_for_zero_connections orders-worker
pass "the worker stops on SIGINT, exits 0 and releases its connections"

[ "$(connections orders-api)" -gt 0 ] || fail "the API holds no connections"
since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
compose kill -s SIGTERM api >/dev/null 2>&1
wait_until_stopped api
[ "$(exit_code api)" = 0 ] || fail "api exited $(exit_code api) after SIGTERM"
grep -q '"msg":"api stopped"' <<<"$(logs_since api "$since")" || fail "the API did not finish stopping"
wait_for_zero_connections orders-api
pass "the API stops on SIGTERM, exits 0 and releases its connections"

marker="smoke-$RANDOM-$RANDOM"
sql "CREATE TABLE smoke_persistence (marker text); INSERT INTO smoke_persistence VALUES ('$marker')" >/dev/null
compose restart db >/dev/null 2>&1
compose up -d --wait db >/dev/null 2>&1 || fail "the database did not become healthy after a restart"
[ "$(sql "SELECT marker FROM smoke_persistence")" = "$marker" ] || fail "data did not survive a database restart"
sql "DROP TABLE smoke_persistence" >/dev/null
pass "database data survives a container restart"

compose up -d --wait >/dev/null 2>&1 || fail "the API and worker did not restart"
[ "$(curl -fsS "$WEB/api/health")" = '{"status":"ok"}' ] || fail "the API is unreachable after restarting"
pass "the API and worker restart independently against the restarted database"
