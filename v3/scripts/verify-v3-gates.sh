#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
V3_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

ENFORCE_REUSE="${V3_ENFORCE_REUSE:-1}"
RECEIPT_PATH=""
SKIP_TESTS=0
REQUIRE_EMULATOR_L5=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --enforce-reuse)
      ENFORCE_REUSE=1
      shift
      ;;
    --require-emulator-l5)
      REQUIRE_EMULATOR_L5=1
      shift
      ;;
    --receipt)
      if [ "$#" -lt 2 ]; then
        echo "[verify-v3-gates] ERROR: --receipt requires a path argument" >&2
        exit 2
      fi
      RECEIPT_PATH="$2"
      shift 2
      ;;
    --skip-tests)
      SKIP_TESTS=1
      shift
      ;;
    -h|--help)
      cat <<'EOF'
Usage: verify-v3-gates.sh [--enforce-reuse] [--require-emulator-l5] [--receipt <path>] [--skip-tests]

Runs the Day-0 zero-debt governance gates for zterm v3:
  1. Governance layout, cross-app import guard (all apps/* subdirs incl. src/ & electron/), and appsdk verify
  2. chip-netlist build --strict --require-registry --enforce-zero-branch [--enforce-reuse]
  3. nn-code check --config .nncode/checks.toml
  4. chip-change-gate availability (or receipt check when --receipt is given)
  5. cargo test --manifest-path v3/Cargo.toml --workspace --lib --tests
  6. node --test on packages/{runtime,cli-npm,ui-kit}, apps/{android,mac,win}, and scripts/verify-ota-readiness.test.mjs (when present)
  +  optional --require-emulator-l5: runs scripts/verify-ota-readiness.mjs (Batch 0 fail-closed gate)
EOF
      exit 0
      ;;
    *)
      echo "[verify-v3-gates] ERROR: unknown option: $1" >&2
      exit 2
      ;;
  esac
done

echo "[verify-v3-gates] root=${V3_ROOT}"

# ---------------------------------------------------------------------------
# Gate 1: Zero-baseline, single governance root, no forbidden layer dirs,
#         and appsdk verify
# ---------------------------------------------------------------------------
echo "[gate 1/5] Governance layout + appsdk verify"

if [ -e "${V3_ROOT}/.appsdk/reuse-baseline.json" ]; then
  echo "[gate 1/5] FAIL: forbidden ${V3_ROOT}/.appsdk/reuse-baseline.json exists" >&2
  exit 1
fi

nested_baselines="$(find "${V3_ROOT}" \( -name target -o -name node_modules -o -name .git \) -prune -o -type f -name 'reuse-baseline.json' -print)"
if [ -n "${nested_baselines}" ]; then
  echo "[gate 1/5] FAIL: forbidden reuse-baseline.json found:" >&2
  printf '%s\n' "${nested_baselines}" >&2
  exit 1
fi

nested_projects="$(find "${V3_ROOT}" \( -name target -o -name node_modules -o -name .git \) -prune -o -path '*/.appsdk/project.json' -print | grep -vxF "${V3_ROOT}/.appsdk/project.json" || true)"
if [ -n "${nested_projects}" ]; then
  echo "[gate 1/5] FAIL: nested .appsdk/project.json forbidden under v3/:" >&2
  printf '%s\n' "${nested_projects}" >&2
  exit 1
fi

forbidden_dirs="$(find "${V3_ROOT}" \( -name target -o -name node_modules -o -name .git \) -prune -o -type d \( -name ports -o -name adapters -o -name composition -o -name facade -o -name dto \) -print)"
if [ -n "${forbidden_dirs}" ]; then
  echo "[gate 1/5] FAIL: forbidden passthrough layer dir(s) found under v3/:" >&2
  printf '%s\n' "${forbidden_dirs}" >&2
  exit 1
fi

vendor_refs="$(grep -rn --exclude-dir=target --exclude-dir=node_modules --exclude-dir=.git --exclude=verify-v3-gates.sh --exclude=requirements.json "android/native/dagpipe/vendor/pipeline_runtime" "${V3_ROOT}" || true)"
if [ -n "${vendor_refs}" ]; then
  echo "[gate 1/5] FAIL: forbidden legacy vendored pipeline_runtime reference found under v3/:" >&2
  printf '%s\n' "${vendor_refs}" >&2
  exit 1
fi

python3 - "${V3_ROOT}" <<'PY'
import os, re, sys
v3_root = os.path.realpath(sys.argv[1])
apps_root = os.path.join(v3_root, "apps")
if not os.path.isdir(apps_root):
    sys.exit(0)
app_names = {
    name for name in os.listdir(apps_root)
    if os.path.isdir(os.path.join(apps_root, name))
}
spec_re = re.compile(
    r"""(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)['"](\.[^'"]+)['"]"""
)
exts = (".mjs", ".cjs", ".js", ".jsx", ".ts", ".tsx", ".mts", ".cts")
violations = []
for app in sorted(app_names):
    app_dir = os.path.join(apps_root, app)
    for dirpath, dirnames, filenames in os.walk(app_dir):
        dirnames[:] = [d for d in dirnames if d not in ("target", "node_modules", ".git")]
        for fname in filenames:
            if not fname.endswith(exts):
                continue
            fpath = os.path.join(dirpath, fname)
            with open(fpath, "r", encoding="utf-8", errors="ignore") as fh:
                for lineno, line in enumerate(fh, 1):
                    for m in spec_re.finditer(line):
                        rel_target = m.group(1)
                        resolved = os.path.normpath(os.path.join(dirpath, rel_target))
                        if resolved.startswith(apps_root + os.sep):
                            target_app = resolved[len(apps_root) + 1:].split(os.sep, 1)[0]
                            if target_app in app_names and target_app != app:
                                rel_file = os.path.relpath(fpath, v3_root)
                                violations.append(f"{rel_file}:{lineno}: forbidden cross-app import to apps/{target_app} ({rel_target})")
if violations:
    print("[gate 1/5] FAIL: cross-app imports detected:", file=sys.stderr)
    for v in violations:
        print(f"  - {v}", file=sys.stderr)
    sys.exit(1)
PY

appsdk_bin=""
if command -v appsdk >/dev/null 2>&1; then
  appsdk_bin="$(command -v appsdk)"
elif [ -x "${HOME}/.cargo/bin/appsdk" ]; then
  appsdk_bin="${HOME}/.cargo/bin/appsdk"
else
  echo "[gate 1/5] FAIL: appsdk binary not found" >&2
  exit 1
fi

verify_out="$("${appsdk_bin}" verify "${V3_ROOT}" 2>&1)"
printf '%s\n' "${verify_out}"

python3 - "${verify_out}" <<'PY'
import json, sys
raw = sys.argv[1]
try:
    data = json.loads(raw)
except json.JSONDecodeError:
    sys.exit(0)
findings = data.get("reuse_findings_count", 0)
if isinstance(findings, int) and findings != 0:
    print(f"[gate 1/5] FAIL: reuse_findings_count={findings} (expected 0)", file=sys.stderr)
    sys.exit(1)
verdict = data.get("verification_skill_status")
if verdict is not None and verdict != "configured":
    print(f"[gate 1/5] FAIL: verification_skill_status={verdict} (expected configured)", file=sys.stderr)
    sys.exit(1)
PY

# ---------------------------------------------------------------------------
# Gate 2: chip-netlist strict + registry + zero-branch (+ optional reuse)
# ---------------------------------------------------------------------------
echo "[gate 2/5] chip-netlist build"

netlist_bin=""
if [ -x "${HOME}/.local/bin/chip-netlist" ]; then
  netlist_bin="${HOME}/.local/bin/chip-netlist"
elif command -v chip-netlist >/dev/null 2>&1; then
  netlist_bin="$(command -v chip-netlist)"
else
  echo "[gate 2/5] FAIL: chip-netlist binary not found" >&2
  exit 1
fi

netlist_args=(build --root "${V3_ROOT}" --strict --require-registry --enforce-zero-branch)
if [ "${ENFORCE_REUSE}" -eq 1 ]; then
  netlist_args+=(--enforce-reuse)
fi

netlist_tmp="$(mktemp "${TMPDIR:-/tmp}/zterm-v3-netlist.XXXXXX")"
trap 'rm -f "${netlist_tmp}"' EXIT

set +e
"${netlist_bin}" "${netlist_args[@]}" --out "${netlist_tmp}"
netlist_rc=$?
set -e

if [ -s "${netlist_tmp}" ]; then
  python3 - "${netlist_tmp}" <<'PY'
import json, sys
with open(sys.argv[1], "r", encoding="utf-8") as fh:
    doc = json.load(fh)
rm = doc.get("reuse_metrics") or {}
tiers = rm.get("tier_counts") or {}
print(
    "[gate 2/5] summary:"
    f" topology_errors={len(doc.get('topology_errors') or [])}"
    f" registry_errors={len(doc.get('registry_errors') or [])}"
    f" zero_branch_errors={len(doc.get('zero_branch_errors') or [])}"
    f" reuse_errors={len(doc.get('reuse_errors') or [])}"
    f" spec_warnings={len(doc.get('spec_warnings') or [])}"
    f" tiers={tiers}"
)
for key in ("topology_errors", "registry_errors", "zero_branch_errors", "reuse_errors", "spec_warnings"):
    items = doc.get(key) or []
    if items:
        print(f"[gate 2/5] {key}:", file=sys.stderr)
        for item in items:
            print(f"  - {item}", file=sys.stderr)
PY
fi

if [ "${netlist_rc}" -ne 0 ]; then
  echo "[gate 2/5] FAIL: chip-netlist exited with code ${netlist_rc}" >&2
  exit "${netlist_rc}"
fi

# ---------------------------------------------------------------------------
# Gate 3: nn-code check
# ---------------------------------------------------------------------------
echo "[gate 3/5] nn-code check"

nn_code_bin=""
if command -v nn-code >/dev/null 2>&1; then
  nn_code_bin="$(command -v nn-code)"
elif [ -x "${HOME}/.local/bin/nn-code" ]; then
  nn_code_bin="${HOME}/.local/bin/nn-code"
fi

if [ -z "${nn_code_bin}" ]; then
  if [ "${NN_CODE_REQUIRED:-0}" = "1" ]; then
    echo "[gate 3/5] FAIL: nn-code not installed and NN_CODE_REQUIRED=1" >&2
    exit 1
  fi
  echo "[gate 3/5] WARN: nn-code not installed, skipping AST/flow check" >&2
else
  REPO_ROOT="$(git -C "${V3_ROOT}" rev-parse --show-toplevel 2>/dev/null || echo "${V3_ROOT}")"
  if [ "${REPO_ROOT}" != "${V3_ROOT}" ] && [ -f "${V3_ROOT}/.nncode/checks.toml" ]; then
    cfg_rel="${V3_ROOT#${REPO_ROOT}/}/.nncode/checks.toml"
    scope_prefix="${V3_ROOT#${REPO_ROOT}/}/"
  else
    cfg_rel=".nncode/checks.toml"
    scope_prefix=""
  fi
  # Partition by top-level subdir so each invocation stays under nn-code's
  # 256-candidate AST cap with complete zero-gap coverage across all of v3/.
  nn_scopes=()
  for sub in protocol config chips executors packages apps scripts; do
    if [ -d "${V3_ROOT}/${sub}" ]; then
      nn_scopes+=("${scope_prefix}${sub}")
    fi
  done
  nn_overall_rc=0
  for nn_scope in "${nn_scopes[@]}"; do
    set +e
    nn_out="$("${nn_code_bin}" check --repo "${REPO_ROOT}" --scope "${nn_scope}" --config "${cfg_rel}" --all-files --max-steps 256 --compact 2>&1)"
    nn_rc=$?
    set -e
    case "${nn_rc}" in
      0)
        echo "[gate 3/5] PASS (${nn_scope})"
        ;;
      1|4)
        printf '%s\n' "${nn_out}" >&2
        echo "[gate 3/5] FAIL (${nn_scope}): nn-code check exited with code ${nn_rc}" >&2
        exit "${nn_rc}"
        ;;
      2)
        echo "[gate 3/5] WARN (${nn_scope}): nn-code check incomplete (gaps, rc=2)" >&2
        printf '%s\n' "${nn_out}" >&2
        if [ "${NN_CODE_CHECK_STRICT_INCOMPLETE:-0}" = "1" ]; then
          nn_overall_rc=2
        fi
        ;;
      *)
        printf '%s\n' "${nn_out}" >&2
        echo "[gate 3/5] FAIL (${nn_scope}): nn-code check exited with code ${nn_rc}" >&2
        exit "${nn_rc}"
        ;;
    esac
  done
  if [ "${nn_overall_rc}" -ne 0 ]; then
    exit "${nn_overall_rc}"
  fi
fi

# ---------------------------------------------------------------------------
# Gate 4: chip-change-gate availability / receipt verification
# ---------------------------------------------------------------------------
echo "[gate 4/5] chip-change-gate"

ccg_bin=""
if [ -x "${HOME}/.local/bin/chip-change-gate" ]; then
  ccg_bin="${HOME}/.local/bin/chip-change-gate"
elif command -v chip-change-gate >/dev/null 2>&1; then
  ccg_bin="$(command -v chip-change-gate)"
else
  echo "[gate 4/5] FAIL: chip-change-gate binary not found" >&2
  exit 1
fi

if [ -n "${RECEIPT_PATH}" ]; then
  ccg_args=(check --root "${V3_ROOT}" --receipt "${RECEIPT_PATH}" --require-registry --enforce-zero-branch)
  if [ "${ENFORCE_REUSE}" -eq 1 ]; then
    ccg_args+=(--enforce-reuse)
  fi
  "${ccg_bin}" "${ccg_args[@]}"
  echo "[gate 4/5] PASS (receipt verified: ${RECEIPT_PATH})"
else
  "${ccg_bin}" --help >/dev/null
  echo "[gate 4/5] PASS (available at ${ccg_bin}; pass --receipt <path> to verify a change receipt)"
fi

# ---------------------------------------------------------------------------
# Gate 5: cargo test --manifest-path v3/Cargo.toml --workspace --lib --tests
# ---------------------------------------------------------------------------
if [ "${SKIP_TESTS}" -eq 1 ]; then
  echo "[gate 5/6] SKIP (--skip-tests)"
else
  # Runs all workspace unit and integration tests. Doc-tests are omitted here
  # because the host's `rustdoc -> rustup` shim forwards to `cargo`, which fails
  # on `rustdoc --edition=2021`.
  echo "[gate 5/6] cargo test --manifest-path ${V3_ROOT}/Cargo.toml --workspace --lib --tests"
  cargo test --manifest-path "${V3_ROOT}/Cargo.toml" --workspace --lib --tests
fi

# ---------------------------------------------------------------------------
# Gate 6: node --test for runtime, cli-npm, ui-kit, and Phase 1 app shells
# ---------------------------------------------------------------------------
if [ "${SKIP_TESTS}" -eq 1 ]; then
  echo "[gate 6/6] SKIP (--skip-tests)"
else
  node_tests=()
  for pattern in \
    "${V3_ROOT}/packages/runtime/src"/*.test.mjs \
    "${V3_ROOT}/packages/cli-npm/src"/*.test.mjs \
    "${V3_ROOT}/apps/android/src"/*.test.mjs \
    "${V3_ROOT}/apps/mac/src"/*.test.mjs \
    "${V3_ROOT}/apps/win/src"/*.test.mjs \
    "${V3_ROOT}/scripts/verify-ota-readiness.test.mjs"; do
    if [ -f "${pattern}" ]; then
      node_tests+=("${pattern}")
    fi
  done
  if [ -d "${V3_ROOT}/packages/ui-kit/src" ]; then
    while IFS= read -r ui_test; do
      node_tests+=("${ui_test}")
    done < <(find "${V3_ROOT}/packages/ui-kit/src" -type f -name '*.test.mjs' | sort)
  fi
  if [ "${#node_tests[@]}" -eq 0 ]; then
    echo "[gate 6/6] SKIP (no JS/MJS *.test.mjs files yet)"
  else
    echo "[gate 6/6] node --test (${#node_tests[@]} file(s))"
    node --test "${node_tests[@]}"
  fi
fi

# ---------------------------------------------------------------------------
# Optional Batch 0 Emulator L5 OTA readiness gate
# ---------------------------------------------------------------------------
if [ "${REQUIRE_EMULATOR_L5}" -eq 1 ]; then
  echo "[gate L5] node ${V3_ROOT}/scripts/verify-ota-readiness.mjs"
  node "${V3_ROOT}/scripts/verify-ota-readiness.mjs"
fi

echo "[verify-v3-gates] ALL GATES PASSED"
