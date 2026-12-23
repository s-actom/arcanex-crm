#!/usr/bin/env bash
# Operator resets: removing the second factor ends the account's sessions, and a
# new password forgets its trusted devices. The scripts run against stubs that
# record the SQL and the HTTP calls; no server is needed.
set -u
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
cp "$ROOT/selfhost-kit/reset-mfa.sh" "$ROOT/selfhost-kit/reset-password.sh" "$ROOT/selfhost-kit/_i18n.sh" "$T/"
cat >"$T/_common.sh" <<'STUB'
source "$(dirname "${BASH_SOURCE[0]}")/_i18n.sh"
enter_project() { NEXT_PUBLIC_SUPABASE_URL=http://stub.invalid; SUPABASE_SERVICE_ROLE_KEY=stub; }
c_ylw() { :; }; c_grn() { :; }; step() { :; }
die() { echo "die: $*" >&2; exit 1; }
resposta_sim() { [ "$1" = s ]; }
psql_run() { cat >>"$LOG"; echo '1|0|0'; }
owner_id_by_email() { echo 00000000-0000-4000-8000-000000000001; }
url_admin_user() { echo "http://stub.invalid/auth/v1/admin/users/$1"; }
STUB
mkdir "$T/bin"
# The password change reads the HTTP code from stdout.
printf '#!/usr/bin/env bash\necho "curl $*" >>"$LOG"\ncase " $* " in *" PUT "*) cat >/dev/null; printf 200 ;; esac\n' >"$T/bin/curl"; chmod +x "$T/bin/curl"
export LOG="$T/log" PATH="$T/bin:$PATH"
fail=0
has() { grep -q -- "$1" "$LOG" || { echo "FAIL: $2"; fail=1; }; }

: >"$LOG"; echo s | bash "$T/reset-mfa.sh" person@example.test >/dev/null
has "delete from auth.mfa_factors" "reset-mfa removes the factor"
has "fn_end_user_sessions" "reset-mfa ends the sessions and the access already issued"
has "delete from public.push_subscriptions" "reset-mfa ends the push alerts"

: >"$LOG"; echo 'Uma-senha-de-teste-1' | bash "$T/reset-password.sh" person@example.test >/dev/null
has "fn_end_user_sessions('00000000-0000-4000-8000-000000000001')" "reset-password ends the sessions and the access already issued"
has "-X DELETE .*rest/v1/mfa_trusted_devices?user_id=eq.00000000-0000-4000-8000-000000000001" "reset-password forgets the trusted devices"

[ "$fail" = 0 ] && echo "ok: operator resets"
exit "$fail"
