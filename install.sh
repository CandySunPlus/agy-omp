#!/usr/bin/env bash
set -euo pipefail

TMP_DIR=""

cleanup() {
  if [ -n "${TMP_DIR:-}" ] && [ -d "${TMP_DIR:-}" ]; then
    rm -rf "$TMP_DIR"
  fi
}

trap cleanup EXIT

log_info() {
  printf '%s\n' "$*"
}

log_warn() {
  printf 'Warning: %s\n' "$*" >&2
}

log_err() {
  printf 'Error: %s\n' "$*" >&2
}

usage() {
  cat <<'EOF'
Install or uninstall agy-omp, agy-acp-omp, and the Tern Luau plugin.

Usage:
  install.sh [options]
  curl -fsSL https://raw.githubusercontent.com/CandySunPlus/agy-omp/main/install.sh | bash
  curl -fsSL https://raw.githubusercontent.com/CandySunPlus/agy-omp/main/install.sh | bash -s -- [options]

Options:
  -v, --version <ver>       Release version or tag to install (default: latest)
      --bin-dir <dir>       Directory for agy-omp/agy-acp-omp launchers (default: ~/.local/bin)
      --install-dir <dir>   Directory for installed bundles & plugin copy (default: ~/.local/share/agy-omp)
      --repo <owner/repo>   GitHub repository (default: CandySunPlus/agy-omp)
      --archive <path>      Install from a local release archive (.tar.gz or .zip)
      --tern-plugin-dir <d> Copy Tern plugin files directly into <d>/agy-omp
      --no-plugin           Skip installing the Tern Luau plugin
      --plugin-only         Install only the Tern Luau plugin
      --skip-bun-check      Continue installing even if Bun is not found on PATH
      --uninstall           Remove agy-omp, agy-acp-omp, and the Tern Luau plugin
  -h, --help                Show this help
EOF
}

shell_quote() {
  local val="$1"
  local sq="'"
  local rep="'\\''"
  printf "'%s'" "${val//$sq/$rep}"
}

strip_trailing_slash() {
  local p="$1"
  if [ "$p" = "/" ]; then
    printf '%s\n' "$p"
    return 0
  fi
  while [ "${p%/}" != "$p" ]; do
    p="${p%/}"
  done
  printf '%s\n' "$p"
}

find_bun() {
  if [ -n "${AGY_OMP_BUN_BIN:-}" ] && [ -x "${AGY_OMP_BUN_BIN}" ]; then
    printf '%s\n' "${AGY_OMP_BUN_BIN}"
    return 0
  fi
  if command -v bun >/dev/null 2>&1; then
    command -v bun
    return 0
  fi
  local bun_home="${BUN_INSTALL:-$HOME/.bun}"
  if [ -x "$bun_home/bin/bun" ]; then
    printf '%s\n' "$bun_home/bin/bun"
    return 0
  fi
  if [ "${AGY_OMP_IGNORE_SYSTEM_BUN:-0}" != "1" ]; then
    local candidate
    for candidate in /opt/homebrew/bin/bun /usr/local/bin/bun; do
      if [ -x "$candidate" ]; then
        printf '%s\n' "$candidate"
        return 0
      fi
    done
  fi
  return 1
}

print_bun_install_prompt() {
  printf '%s\n' \
    "Error: Bun runtime is required to run agy-omp and agy-acp-omp, but \`bun\` was not found." \
    "" \
    "Install Bun first with:" \
    "  curl -fsSL https://bun.sh/install | bash" \
    "" \
    "Then re-run this installer (or pass --skip-bun-check to install files first)." >&2
}

find_tern() {
  if [ -n "${AGY_OMP_TERN_BIN:-}" ] && [ -x "${AGY_OMP_TERN_BIN}" ]; then
    printf '%s\n' "${AGY_OMP_TERN_BIN}"
    return 0
  fi
  if command -v tern >/dev/null 2>&1; then
    command -v tern
    return 0
  fi
  if [ "${AGY_OMP_IGNORE_SYSTEM_TERN:-0}" != "1" ]; then
    local candidate
    for candidate in \
      /Applications/Tern.app/Contents/MacOS/tern \
      "$HOME/Applications/Tern.app/Contents/MacOS/tern" \
      "$HOME/.local/share/tern/build/tern" \
      "$HOME/.local/state/tern/remote-bin/tern" \
      "$HOME/.local/bin/tern" \
      /usr/local/bin/tern
    do
      if [ -x "$candidate" ]; then
        printf '%s\n' "$candidate"
        return 0
      fi
    done
  fi
  return 1
}

download_file() {
  local url="$1"
  local dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL -o "$dest" "$url"
    return 0
  fi
  if command -v wget >/dev/null 2>&1; then
    wget -qO "$dest" "$url"
    return 0
  fi
  log_err "Neither curl nor wget was found on PATH."
  return 1
}

resolve_latest_tag() {
  local repo="$1"
  local effective_url=""
  local tag=""

  if command -v curl >/dev/null 2>&1; then
    effective_url="$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/${repo}/releases/latest" 2>/dev/null || true)"
    case "$effective_url" in
      */releases/tag/*)
        tag="${effective_url##*/releases/tag/}"
        tag="${tag%%\?*}"
        tag="${tag%%#*}"
        tag="${tag%/}"
        if [ -n "$tag" ]; then
          printf '%s\n' "$tag"
          return 0
        fi
        ;;
    esac
  fi

  local api_json="$TMP_DIR/latest-release.json"
  if download_file "https://api.github.com/repos/${repo}/releases/latest" "$api_json" 2>/dev/null; then
    tag="$(sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$api_json" | head -n 1)"
    if [ -n "$tag" ]; then
      printf '%s\n' "$tag"
      return 0
    fi
  fi

  log_err "Could not resolve latest release tag for https://github.com/${repo}/releases/latest"
  log_err "Ensure a release has been published, or specify --version vX.Y.Z."
  return 1
}

compute_sha256() {
  local file_path="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file_path" | awk '{print $1}' | tr '[:upper:]' '[:lower:]'
    return 0
  fi
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file_path" | awk '{print $1}' | tr '[:upper:]' '[:lower:]'
    return 0
  fi
  if command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$file_path" | awk '{print $NF}' | tr '[:upper:]' '[:lower:]'
    return 0
  fi
  return 1
}

verify_checksum() {
  local file_path="$1"
  local file_name="$2"
  local sums_file="$3"

  local expected
  expected="$(awk -v name="$file_name" '{ sub(/\r$/, ""); f = $2; sub(/^\*/, "", f); sub(/^\.\//, "", f); if (f == name) { print tolower($1); exit } }' "$sums_file")"
  if [ -z "$expected" ]; then
    log_err "Checksum entry for ${file_name} not found in SHA256SUMS.txt."
    return 1
  fi

  local actual=""
  if ! actual="$(compute_sha256 "$file_path")"; then
    log_warn "No SHA-256 verification tool (sha256sum/shasum/openssl) found; skipping checksum verification."
    return 0
  fi

  if [ "$actual" != "$expected" ]; then
    log_err "SHA-256 mismatch for ${file_name}:"
    log_err "  expected: ${expected}"
    log_err "  actual:   ${actual}"
    return 1
  fi
  return 0
}

extract_archive() {
  local archive_path="$1"
  local extract_dir="$2"

  mkdir -p "$extract_dir"
  case "$archive_path" in
    *.zip)
      if ! command -v unzip >/dev/null 2>&1; then
        log_err "unzip is required to extract ${archive_path}."
        return 1
      fi
      unzip -q "$archive_path" -d "$extract_dir"
      ;;
    *)
      if ! command -v tar >/dev/null 2>&1; then
        log_err "tar is required to extract ${archive_path}."
        return 1
      fi
      tar -xzf "$archive_path" -C "$extract_dir"
      ;;
  esac
}

find_package_root() {
  local extract_dir="$1"
  if [ -f "$extract_dir/bin/agy-omp.js" ] && [ -f "$extract_dir/plugin/plugin.toml" ]; then
    printf '%s\n' "$extract_dir"
    return 0
  fi

  local candidate
  for candidate in "$extract_dir"/*; do
    if [ -d "$candidate" ] && [ -f "$candidate/bin/agy-omp.js" ] && [ -f "$candidate/plugin/plugin.toml" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done

  return 1
}

write_shim() {
  local shim_path="$1"
  local install_dir="$2"
  local entry_name="$3"
  local quoted_dir
  quoted_dir="$(shell_quote "$install_dir")"

  cat > "$shim_path" <<EOF
#!/usr/bin/env sh
set -eu

INSTALL_DIR=${quoted_dir}
ENTRY="\$INSTALL_DIR/bin/${entry_name}"

find_bun() {
  if [ -n "\${AGY_OMP_BUN_BIN:-}" ] && [ -x "\${AGY_OMP_BUN_BIN}" ]; then
    printf '%s\n' "\${AGY_OMP_BUN_BIN}"
    return 0
  fi
  if command -v bun >/dev/null 2>&1; then
    command -v bun
    return 0
  fi
  bun_home="\${BUN_INSTALL:-\$HOME/.bun}"
  if [ -x "\$bun_home/bin/bun" ]; then
    printf '%s\n' "\$bun_home/bin/bun"
    return 0
  fi
  if [ "\${AGY_OMP_IGNORE_SYSTEM_BUN:-0}" != "1" ]; then
    for candidate in /opt/homebrew/bin/bun /usr/local/bin/bun; do
      if [ -x "\$candidate" ]; then
        printf '%s\n' "\$candidate"
        return 0
      fi
    done
  fi
  return 1
}

if ! BUN_BIN="\$(find_bun)"; then
  printf '%s\n' \\
    "Error: Bun runtime is required to run agy-omp." \\
    "Install Bun with:" \\
    "  curl -fsSL https://bun.sh/install | bash" >&2
  exit 1
fi

exec "\$BUN_BIN" "\$ENTRY" "\$@"
EOF
  chmod 0755 "$shim_path"
}

json_escape() {
  local val="$1"
  local out=""
  local i=0
  local len="${#val}"
  local ch=""
  while [ "$i" -lt "$len" ]; do
    ch="${val:$i:1}"
    case "$ch" in
      \\) out="${out}\\\\" ;;
      '"') out="${out}\\\"" ;;
      *) out="${out}${ch}" ;;
    esac
    i=$((i + 1))
  done
  printf '%s' "$out"
}

write_install_meta() {
  local install_dir="$1"
  local bin_dir="$2"
  local repo="$3"
  local no_plugin="$4"
  local tern_plugin_dir="$5"
  local no_plugin_json="false"
  if [ "$no_plugin" = "1" ]; then
    no_plugin_json="true"
  fi
  cat > "$install_dir/install-meta.json" <<EOF
{
  "installDir": "$(json_escape "$install_dir")",
  "binDir": "$(json_escape "$bin_dir")",
  "repo": "$(json_escape "$repo")",
  "noPlugin": ${no_plugin_json},
  "ternPluginDir": "$(json_escape "$tern_plugin_dir")"
}
EOF
}

copy_plugin_files() {
  local src_dir="$1"
  local dest_dir="$2"
  rm -rf "$dest_dir"
  mkdir -p "$dest_dir"
  cp "$src_dir/plugin.toml" "$dest_dir/plugin.toml"
  cp "$src_dir/host.luau" "$dest_dir/host.luau"
  cp "$src_dir/window.luau" "$dest_dir/window.luau"
  cp "$src_dir/widget.css" "$dest_dir/widget.css"
}

install_tern_plugin() {
  local plugin_src="$1"
  local explicit_dir="$2"

  if [ -n "$explicit_dir" ]; then
    copy_plugin_files "$plugin_src" "$explicit_dir/agy-omp"
    log_info "Installed Tern plugin to $explicit_dir/agy-omp"
    return 0
  fi

  local tern_bin=""
  if tern_bin="$(find_tern 2>/dev/null || true)" && [ -n "$tern_bin" ]; then
    if "$tern_bin" plugin install "$plugin_src" --force >/dev/null 2>&1; then
      "$tern_bin" plugin reload >/dev/null 2>&1 || true
      log_info "Installed Tern plugin via $tern_bin plugin install"
      return 0
    fi
    if "$tern_bin" plugin install "$plugin_src" >/dev/null 2>&1; then
      "$tern_bin" plugin reload >/dev/null 2>&1 || true
      log_info "Installed Tern plugin via $tern_bin plugin install"
      return 0
    fi
    local tern_dir=""
    tern_dir="$("$tern_bin" plugin dir 2>/dev/null | tr -d '\r' | head -n 1 || true)"
    if [ -n "$tern_dir" ]; then
      copy_plugin_files "$plugin_src" "$tern_dir/agy-omp"
      "$tern_bin" plugin reload >/dev/null 2>&1 || true
      log_info "Installed Tern plugin to $tern_dir/agy-omp"
      return 0
    fi
    log_warn "Found \`tern\` at $tern_bin, but automatic plugin installation failed."
    log_info "Install manually with: $tern_bin plugin install \"$plugin_src\" --force"
    return 0
  fi

  local copied_fallback=""
  local candidate_root
  for candidate_root in \
    "${XDG_CONFIG_HOME:-$HOME/.config}/tern" \
    "$HOME/Library/Application Support/Tern" \
    "$HOME/.tern"
  do
    if [ -d "$candidate_root" ]; then
      copy_plugin_files "$plugin_src" "$candidate_root/plugins/agy-omp"
      copied_fallback="$candidate_root/plugins/agy-omp"
      break
    fi
  done

  if [ -n "$copied_fallback" ]; then
    log_info "Copied Tern plugin to $copied_fallback"
  else
    log_warn "Tern CLI (\`tern\`) was not found on PATH; plugin files were saved to $plugin_src"
  fi
  log_info "Once Tern is available, register/reload the plugin with:"
  log_info "  tern plugin install \"$plugin_src\" --force"
  return 0
}

uninstall_all() {
  local bin_dir="$1"
  local install_dir="$2"
  local explicit_plugin_dir="$3"

  rm -f "$bin_dir/agy-omp" "$bin_dir/agy-acp-omp"
  rm -rf "$install_dir"
  log_info "Removed CLI launchers from $bin_dir and installation files from $install_dir"

  if [ -n "$explicit_plugin_dir" ]; then
    rm -rf "$explicit_plugin_dir/agy-omp"
    log_info "Removed Tern plugin from $explicit_plugin_dir/agy-omp"
    return 0
  fi

  local tern_bin=""
  if tern_bin="$(find_tern 2>/dev/null || true)" && [ -n "$tern_bin" ]; then
    "$tern_bin" plugin remove agy-omp >/dev/null 2>&1 || true
    local tern_dir=""
    tern_dir="$("$tern_bin" plugin dir 2>/dev/null | tr -d '\r' | head -n 1 || true)"
    if [ -n "$tern_dir" ] && [ -d "$tern_dir/agy-omp" ]; then
      rm -rf "$tern_dir/agy-omp"
    fi
    "$tern_bin" plugin reload >/dev/null 2>&1 || true
    log_info "Removed Tern plugin via $tern_bin"
  fi

  local candidate_root
  for candidate_root in \
    "${XDG_CONFIG_HOME:-$HOME/.config}/tern/plugins/agy-omp" \
    "$HOME/Library/Application Support/Tern/plugins/agy-omp" \
    "$HOME/.tern/plugins/agy-omp"
  do
    if [ -d "$candidate_root" ]; then
      rm -rf "$candidate_root"
      log_info "Removed Tern plugin from $candidate_root"
    fi
  done
}

path_contains_dir() {
  local target_dir
  target_dir="$(strip_trailing_slash "$1")"
  local remaining="${PATH:-}"
  local entry
  while [ -n "$remaining" ]; do
    case "$remaining" in
      *:*)
        entry="${remaining%%:*}"
        remaining="${remaining#*:}"
        ;;
      *)
        entry="$remaining"
        remaining=""
        ;;
    esac
    [ -z "$entry" ] && continue
    if [ "$(strip_trailing_slash "$entry")" = "$target_dir" ]; then
      return 0
    fi
  done
  return 1
}

main() {
  local repo="${AGY_OMP_REPO:-CandySunPlus/agy-omp}"
  local version="${AGY_OMP_VERSION:-latest}"
  local bin_dir="${AGY_OMP_BIN_DIR:-$HOME/.local/bin}"
  local install_dir="${AGY_OMP_INSTALL_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/agy-omp}"
  local archive_path="${AGY_OMP_ARCHIVE:-}"
  local tern_plugin_dir="${AGY_OMP_TERN_PLUGIN_DIR:-}"
  local no_plugin="${AGY_OMP_NO_PLUGIN:-0}"
  local plugin_only="${AGY_OMP_PLUGIN_ONLY:-0}"
  local skip_bun_check="${AGY_OMP_SKIP_BUN_CHECK:-0}"
  local uninstall="${AGY_OMP_UNINSTALL:-0}"

  while [ "$#" -gt 0 ]; do
    case "$1" in
      -v|--version)
        if [ "$#" -lt 2 ]; then
          log_err "Missing value for $1"
          exit 1
        fi
        version="$2"
        shift 2
        ;;
      --bin-dir)
        if [ "$#" -lt 2 ]; then
          log_err "Missing value for $1"
          exit 1
        fi
        bin_dir="$2"
        shift 2
        ;;
      --install-dir)
        if [ "$#" -lt 2 ]; then
          log_err "Missing value for $1"
          exit 1
        fi
        install_dir="$2"
        shift 2
        ;;
      --repo)
        if [ "$#" -lt 2 ]; then
          log_err "Missing value for $1"
          exit 1
        fi
        repo="$2"
        shift 2
        ;;
      --archive)
        if [ "$#" -lt 2 ]; then
          log_err "Missing value for $1"
          exit 1
        fi
        archive_path="$2"
        shift 2
        ;;
      --tern-plugin-dir)
        if [ "$#" -lt 2 ]; then
          log_err "Missing value for $1"
          exit 1
        fi
        tern_plugin_dir="$2"
        shift 2
        ;;
      --no-plugin)
        no_plugin=1
        shift
        ;;
      --plugin-only)
        plugin_only=1
        shift
        ;;
      --skip-bun-check)
        skip_bun_check=1
        shift
        ;;
      --uninstall)
        uninstall=1
        shift
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      *)
        log_err "Unknown option: $1"
        usage >&2
        exit 1
        ;;
    esac
  done

  bin_dir="$(strip_trailing_slash "$bin_dir")"
  install_dir="$(strip_trailing_slash "$install_dir")"
  if [ -n "$tern_plugin_dir" ]; then
    tern_plugin_dir="$(strip_trailing_slash "$tern_plugin_dir")"
  fi

  if [ "$uninstall" = "1" ]; then
    uninstall_all "$bin_dir" "$install_dir" "$tern_plugin_dir"
    return 0
  fi

  if [ "$plugin_only" = "1" ] && [ "$no_plugin" = "1" ]; then
    log_err "Cannot combine --plugin-only and --no-plugin."
    exit 1
  fi

  local bun_bin=""
  if bun_bin="$(find_bun 2>/dev/null || true)" && [ -n "$bun_bin" ]; then
    :
  else
    bun_bin=""
  fi

  if [ "$plugin_only" != "1" ] && [ "$skip_bun_check" != "1" ] && [ -z "$bun_bin" ]; then
    print_bun_install_prompt
    exit 1
  fi

  TMP_DIR="$(mktemp -d)"

  local src_archive=""
  if [ -n "$archive_path" ]; then
    if [ ! -f "$archive_path" ]; then
      log_err "Archive not found: $archive_path"
      exit 1
    fi
    src_archive="$archive_path"
    log_info "Installing agy-omp from local archive: $src_archive"
  else
    local tag=""
    if [ "$version" = "latest" ]; then
      tag="$(resolve_latest_tag "$repo")"
    else
      case "$version" in
        v*) tag="$version" ;;
        *) tag="v$version" ;;
      esac
    fi

    local archive_name="agy-omp-${tag}.tar.gz"
    local base_url="https://github.com/${repo}/releases/download/${tag}"
    src_archive="$TMP_DIR/$archive_name"
    local sums_file="$TMP_DIR/SHA256SUMS.txt"

    log_info "Downloading agy-omp ${tag} from ${repo}..."
    download_file "${base_url}/${archive_name}" "$src_archive"
    download_file "${base_url}/SHA256SUMS.txt" "$sums_file"
    verify_checksum "$src_archive" "$archive_name" "$sums_file"
  fi

  local extract_dir="$TMP_DIR/extract"
  extract_archive "$src_archive" "$extract_dir"

  local pkg_root=""
  if ! pkg_root="$(find_package_root "$extract_dir")"; then
    log_err "Release archive does not contain expected agy-omp files (bin/agy-omp.js, plugin/plugin.toml)."
    exit 1
  fi

  if [ ! -f "$pkg_root/bin/agy-acp-omp.js" ] || [ ! -f "$pkg_root/plugin/host.luau" ] || [ ! -f "$pkg_root/plugin/window.luau" ]; then
    log_err "Release archive is incomplete."
    exit 1
  fi

  mkdir -p "$install_dir"

  if [ "$plugin_only" != "1" ]; then
    rm -rf "${install_dir:?}/bin"
    mkdir -p "$install_dir/bin" "$bin_dir"
    cp "$pkg_root/bin/agy-omp.js" "$install_dir/bin/agy-omp.js"
    cp "$pkg_root/bin/agy-acp-omp.js" "$install_dir/bin/agy-acp-omp.js"
    chmod 0755 "$install_dir/bin/agy-omp.js" "$install_dir/bin/agy-acp-omp.js"

    local extra_file
    for extra_file in manifest.json LICENSE README.md; do
      if [ -f "$pkg_root/$extra_file" ]; then
        cp "$pkg_root/$extra_file" "$install_dir/$extra_file"
      fi
    done

    write_shim "$bin_dir/agy-omp" "$install_dir" "agy-omp.js"
    write_shim "$bin_dir/agy-acp-omp" "$install_dir" "agy-acp-omp.js"
    write_install_meta "$install_dir" "$bin_dir" "$repo" "$no_plugin" "$tern_plugin_dir"
    log_info "Installed agy-omp and agy-acp-omp to $bin_dir"
  fi

  if [ "$no_plugin" != "1" ]; then
    copy_plugin_files "$pkg_root/plugin" "$install_dir/plugin"
    install_tern_plugin "$install_dir/plugin" "$tern_plugin_dir"
  fi

  if [ "$plugin_only" != "1" ]; then
    if [ -n "$bun_bin" ]; then
      local installed_ver=""
      installed_ver="$("$bin_dir/agy-omp" --version)"
      log_info "Verified: $installed_ver"
    else
      log_warn "Skipped CLI verification because Bun was not found (--skip-bun-check)."
      log_info "Install Bun before running agy-omp: curl -fsSL https://bun.sh/install | bash"
    fi

    if ! path_contains_dir "$bin_dir"; then
      log_warn "$bin_dir is not currently in your PATH."
      log_info "Add it to your shell profile:"
      log_info "  export PATH=\"$bin_dir:\$PATH\""
    fi

    if ! command -v agy >/dev/null 2>&1; then
      log_warn "Google Antigravity CLI (\`agy\`) was not found on PATH."
      log_info "Make sure \`agy\` is installed and on PATH before launching agy-omp or agy-acp-omp."
    fi
  fi

  log_info "Done."
}

main "$@"
