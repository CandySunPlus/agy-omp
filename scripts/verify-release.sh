#!/usr/bin/env bash
# Verify the exact archive produced by the Release workflow in an isolated prefix.
set -euo pipefail

cd "${1:-dist/release}"
if command -v sha256sum >/dev/null 2>&1; then
  sha256sum -c SHA256SUMS.txt
else
  shasum -a 256 -c SHA256SUMS.txt
fi

archives=(agy-omp-v*.tar.gz)
[[ ${#archives[@]} == 1 && -f ${archives[0]} ]]
version=${archives[0]#agy-omp-v}
version=${version%.tar.gz}
if [[ -n ${VERSION:-} ]]; then
  test "$version" = "$VERSION"
fi

base=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/agy-verify.XXXXXXXX")
trap 'rm -rf "$base"' EXIT
bin="$base/bin"
install="$base/share/agy-omp"
plugins="$base/tern-plugins"
args=(--bin-dir "$bin" --install-dir "$install" --tern-plugin-dir "$plugins")

bash install.sh --archive "$PWD/${archives[0]}" "${args[@]}"
test "$("$bin/agy-omp" --version)" = "agy-omp $version"
test "$("$bin/agy-acp-omp" --version)" = "agy-acp-omp $version"
for file in plugin.toml host.luau window.luau widget.css; do
  test -f "$plugins/agy-omp/$file"
done

bash install.sh --uninstall "${args[@]}"
test ! -e "$bin/agy-omp"
test ! -e "$bin/agy-acp-omp"
test ! -e "$install"
test ! -e "$plugins/agy-omp"
