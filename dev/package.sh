#!/usr/bin/env bash
# Pack DSM for transfer to an offline machine.
#
# Re-downloads the dependency wheels into mdg/wheelhouse and dve/wheelhouse,
# then tars the working tree (without .git) to the repo parent:
#
#   dev/package.sh [output.tar.gz]    # default: ../dsm-<UTC timestamp>.tar.gz
#
# Wheels target CPython 3.9 on manylinux x86_64 regardless of the machine
# running this script. Transitive versions are whatever PyPI resolves at
# pack time (there is no pin file), so review the printed wheel list after
# each pack. The local mdg/dve wheels built as an intermediate step are
# removed from the wheelhouses: they carry third-party wheels only.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
invocation_dir="$PWD"
out="${1:-}"
if [ -n "$out" ] && [ "${out#/}" = "$out" ]; then
  out="$invocation_dir/$out"
fi
cd "$root"

PYTHON="${PYTHON:-python3}"
if ! command -v "$PYTHON" >/dev/null 2>&1; then
  echo "error: '$PYTHON' not found; set PYTHON=/path/to/python" >&2
  exit 1
fi
pip_version="$("$PYTHON" -m pip --version | awk '{print $2}')"
if [ "$(printf '%s\n%s\n' "20.3" "$pip_version" | sort -V | head -n1)" != "20.3" ]; then
  echo "error: pip >= 20.3 required, found $pip_version; run: $PYTHON -m pip install -U pip" >&2
  exit 1
fi

# Target-platform tags for the offline machine (CPython 3.9, manylinux x86_64);
# manylinux aliases included for older wheel tags.
download_flags=(
  --only-binary=:all:
  --implementation cp
  --python-version 39
  --abi cp39 --abi abi3 --abi none
  --platform manylinux_2_5_x86_64
  --platform manylinux_2_12_x86_64
  --platform manylinux_2_17_x86_64
  --platform manylinux_2_28_x86_64
  --platform manylinux1_x86_64
  --platform manylinux2010_x86_64
  --platform manylinux2014_x86_64
)

mkdir -p mdg/wheelhouse dve/wheelhouse
rm -f mdg/wheelhouse/*.whl dve/wheelhouse/*.whl

# dve requires mdg, and both exist only in this repo, so pip must resolve
# them locally: build their wheels once (no-deps keeps the build step away
# from the index) and resolve via --find-links during the download.
built="$(mktemp -d)"
trap 'rm -rf "$built"' EXIT
"$PYTHON" -m pip wheel --no-deps -w "$built" ./mdg ./dve

# setuptools leaves these build artifacts in the package dirs; they would
# double the tarball (dve ships a 14 MB model) and are already gitignored.
rm -rf mdg/build dve/build mdg/*.egg-info dve/*.egg-info

mdg_whl=("$built"/mdg-*.whl)
dve_whl=("$built"/dve-*.whl)
mdg_ver="$(basename "${mdg_whl[0]}" | cut -d- -f2)"
dve_ver="$(basename "${dve_whl[0]}" | cut -d- -f2)"

"$PYTHON" -m pip download "${download_flags[@]}" \
  -d mdg/wheelhouse --find-links "$built" "mdg==$mdg_ver"
"$PYTHON" -m pip download "${download_flags[@]}" \
  -d dve/wheelhouse --find-links "$built" "dve==$dve_ver"

# The local packages are installed editable from source, not from wheels.
rm -f mdg/wheelhouse/mdg-*.whl mdg/wheelhouse/dve-*.whl \
      dve/wheelhouse/mdg-*.whl dve/wheelhouse/dve-*.whl

# The offline install points pip at both wheelhouses, so mdg's own
# dependencies belong in mdg/wheelhouse only.
for w in mdg/wheelhouse/*.whl; do
  rm -f "dve/wheelhouse/$(basename "$w")"
done

for d in mdg/wheelhouse dve/wheelhouse; do
  if ! ls "$d"/*.whl >/dev/null 2>&1; then
    echo "error: $d contains no wheels after download" >&2
    exit 1
  fi
done

parent="$(dirname "$root")"
name="$(basename "$root")"
if [ -z "$out" ]; then
  out="$parent/$name-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
fi

tar --exclude=.git --exclude=.kilo --exclude=venv --exclude=__pycache__ \
    --exclude=workspace --exclude='*.egg-info' --exclude=.pytest_cache \
    -czf "$out" -C "$parent" "$name"

echo
echo "--- packed wheels ---"
ls mdg/wheelhouse dve/wheelhouse
echo "--- tarball ---"
echo "$out ($(du -h "$out" | cut -f1))"
