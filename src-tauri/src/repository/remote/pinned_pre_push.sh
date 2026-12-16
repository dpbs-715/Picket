#!/bin/sh
# Git supplies the live remote ref and OID. Translate only the synthetic remote
# name and raw source OID so the user's real hook sees a normal branch push.
set -eu
fail() { printf '%s\n' 'Cannot preserve the Git pre-push hook input; push stopped.' >&2; exit 1; }
[ "$#" -eq 2 ] && [ "$2" = "$PICKET_PUSH_ADDRESS" ] || fail
remote=$PICKET_PUSH_REMOTE
branch=$PICKET_PUSH_BRANCH_REF
target=$PICKET_PUSH_DESTINATION_REF
oid=$PICKET_PUSH_OID
address=$PICKET_PUSH_ADDRESS
unset PICKET_PUSH_REMOTE PICKET_PUSH_BRANCH_REF PICKET_PUSH_DESTINATION_REF PICKET_PUSH_OID PICKET_PUSH_ADDRESS

# Drop the invocation-only remote and hooksPath before discovering and running
# the real hook. Its own Git calls should see the user's repository config.
i=0
while [ "$i" -lt "${GIT_CONFIG_COUNT:-0}" ]; do
    unset "GIT_CONFIG_KEY_$i" "GIT_CONFIG_VALUE_$i"
    i=$((i + 1))
done
unset GIT_CONFIG_COUNT
hook=$(/usr/bin/git rev-parse --git-path hooks/pre-push) || fail
case "$hook" in /*) ;; *) hook=./$hook ;; esac

if IFS=' ' read -r source local_oid destination remote_oid extra; then
    [ "$source" = "$oid" ] && [ "$local_oid" = "$oid" ] && [ "$destination" = "$target" ] \
        && [ "${#remote_oid}" = "${#oid}" ] && [ -z "$extra" ] || fail
    case "$remote_oid" in *[!0-9a-f]*) fail ;; esac
    if IFS= read -r extra || [ -n "$extra" ]; then fail; fi
    [ -x "$hook" ] || exit 0
    printf '%s %s %s %s\n' "$branch" "$oid" "$target" "$remote_oid" | "$hook" "$remote" "$address"
else
    [ -z "${source}${local_oid}${destination}${remote_oid}${extra}" ] || fail
    [ -x "$hook" ] || exit 0
    exec "$hook" "$remote" "$address" </dev/null
fi
