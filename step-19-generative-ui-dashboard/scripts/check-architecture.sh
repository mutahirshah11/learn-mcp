#!/usr/bin/env bash
# Architecture Boundary Check for learn-mcp-step-17
# Enforces ARCHITECTURE.md rules in CI on every push.
#
# What this script CANNOT catch:
# - Runtime SQL logic bugs inside a valid forTenant() callback (caught by Vitest isolation suite)
# - Prompt-level tool selection regressions (caught by evals/prompts.json)
# - Indirect secret leakage inside third-party dependencies (mitigated by redactSecrets())

set -euo pipefail

for dir in src widgets; do
  if [ ! -d "$dir" ]; then
    echo "FAIL [MISSING-DIR]: Required folder '$dir' does not exist." >&2
    exit 1
  fi
done

FAILURES=0

check_rule() {
  local rule="$1"
  local pattern="$2"
  local target_dir="$3"
  local exclude_regex="$4"

  while IFS=: read -r file line content; do
    if [ -n "$exclude_regex" ] && echo "$file" | grep -Eq "$exclude_regex"; then
      continue
    fi
    echo "FAIL [$rule] $file:$line -> $content" >&2
    FAILURES=$((FAILURES + 1))
  done < <(grep -rnE "$pattern" "$target_dir" || true)
}

# Rule 1: Only src/db.ts may import pg / @neondatabase/serverless or call set_config
check_rule "RULE-DB-DRIVER" "from ['\"](pg|@neondatabase/serverless)['\"]|set_config\('app\.current_org_id'" "src" "^src/db\.ts$"

# Rule 2: Only src/tenant.ts may construct raw `org:` keys/names
check_rule "RULE-TENANT-KEYS" "\`org:\\\$\{" "src" "^src/tenant\.ts$"

# Rule 3: No tool inputSchema may declare orgId / org_id / userId / user_id
check_rule "RULE-NO-TENANT-INPUT" "(orgId|org_id|userId|user_id)\s*:\s*z\." "src" ""

# Rule 4: Widgets must never import server/DB/cloudflare modules or use dangerouslySetInnerHTML
check_rule "RULE-WIDGET-SANDBOX" "from ['\"](\.\./src/|pg|@neondatabase/serverless|cloudflare:workers)|dangerouslySetInnerHTML" "widgets" ""

# Rule 5: Secrets only read in auth.ts, db.ts, or security.ts
check_rule "RULE-SECRETS" "\b(BETTER_AUTH_SECRET|CONFIRMATION_SECRET|DATABASE_URL|CONNECTOR_DATABASE_URL|ENTERPRISE_DATABASE_URL)\b" "src" "^src/(auth|db|security)\.ts$"

if [ "$FAILURES" -gt 0 ]; then
  echo "Architecture check FAILED with $FAILURES violation(s)." >&2
  exit 1
fi

echo "Architecture check PASSED (all 5 boundaries intact)."
