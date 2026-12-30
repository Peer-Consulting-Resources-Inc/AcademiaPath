#!/usr/bin/env bash
# AP-REBUILD-01B: installs what read_pdf.py needs into one folder: the pinned Python libraries (lib/), Tesseract
# (bin/tesseract) and its English and Spanish data (tessdata/). Used by the Dockerfile, pr-checks.yml and developers.
#
#   bash apps/api/pdf-reader/install.sh [folder]        (default: apps/api/pdf-reader/.installed)
#
# PYTHON=python3.11   the Python that will run the reader (3.11 to 3.13)
# TESSERACT_BIN=...   use this Tesseract instead of building one (for example from Homebrew, for local work)
#
# Everything is downloaded over HTTPS and checked against the SHA-256 below. Tesseract (Apache-2.0) and Leptonica (BSD)
# are built from source, without the image, archive and network libraries they can use: pages arrive as plain pixels, and
# the packaged builds bring in a GPL library (JBIG-KIT, through TIFF).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET="${1:-$HERE/.installed}"
PYTHON="${PYTHON:-python3}"

LEPTONICA=1.87.0
LEPTONICA_SHA256=c73363397f96eb1295602bf44d708a994ad42046c791bf03ea0505d829bdb6a7
TESSERACT=5.5.3
TESSERACT_SHA256=9218e62793116d42a9f6d14cd9348518b27f382096eea3d0f2d1a24616bb5884
TESSDATA=4.1.0
ENG_SHA256=7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2
SPA_SHA256=6f2e04d02774a18f01bed44b1111f2cd7f3ba7ac9dc4373cd3f898a40ea6b464

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

checksum() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
fetch() { # url file sha256
  curl --fail --silent --show-error --location --retry 3 --proto '=https' --output "$2" "$1"
  if [ "$(checksum "$2")" != "$3" ]; then
    echo "The checksum of $1 does not match." >&2
    exit 1
  fi
}

mkdir -p "$TARGET/bin" "$TARGET/tessdata"

echo "Python libraries"
rm -rf "$TARGET/lib"
"$PYTHON" -m pip install --quiet --disable-pip-version-check --no-cache-dir --root-user-action=ignore \
  --require-hashes --only-binary=:all: --target "$TARGET/lib" -r "$HERE/requirements.txt"
rm -rf "$TARGET/lib/bin"

echo "Tesseract language data"
for entry in "eng $ENG_SHA256" "spa $SPA_SHA256"; do
  read -r language sum <<<"$entry"
  fetch "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/$TESSDATA/$language.traineddata" "$TARGET/tessdata/$language.traineddata" "$sum"
done

if [ -n "${TESSERACT_BIN:-}" ]; then
  cp "$TESSERACT_BIN" "$TARGET/bin/tesseract"
else
  echo "Tesseract $TESSERACT (built from source, one to three minutes)"
  JOBS="$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)"
  fetch "https://github.com/DanBloomberg/leptonica/releases/download/$LEPTONICA/leptonica-$LEPTONICA.tar.gz" "$WORK/leptonica.tar.gz" "$LEPTONICA_SHA256"
  fetch "https://github.com/tesseract-ocr/tesseract/archive/refs/tags/$TESSERACT.tar.gz" "$WORK/tesseract.tar.gz" "$TESSERACT_SHA256"
  tar -xzf "$WORK/leptonica.tar.gz" -C "$WORK"
  tar -xzf "$WORK/tesseract.tar.gz" -C "$WORK"
  build() { if ! "$@" >>"$WORK/build.log" 2>&1; then tail -n 40 "$WORK/build.log" >&2; exit 1; fi; }
  cd "$WORK/leptonica-$LEPTONICA"
  build ./configure --prefix="$WORK/leptonica" --disable-shared --enable-static --disable-programs --without-zlib --without-libpng \
    --without-jpeg --without-giflib --without-libtiff --without-libwebp --without-libwebpmux --without-libopenjpeg
  build make -j"$JOBS"
  build make install
  cd "$WORK/tesseract-$TESSERACT"
  build ./autogen.sh
  STATIC=""
  if [ "$(uname -s)" = Linux ]; then STATIC="-static-libstdc++ -static-libgcc"; fi
  build env PKG_CONFIG_PATH="$WORK/leptonica/lib/pkgconfig" ./configure --disable-shared --enable-static --disable-doc --disable-openmp \
    --disable-legacy --disable-graphics --without-curl --without-archive LDFLAGS="$STATIC"
  build make -j"$JOBS" tesseract
  strip tesseract
  cp tesseract "$TARGET/bin/tesseract"
  cd "$HERE"
fi
chmod 755 "$TARGET/bin/tesseract"

echo "Check"
# Through a pipe: the reader may not write files, and that includes a redirected output.
PDF_READER_DIR="$TARGET" "$PYTHON" -I "$HERE/read_pdf.py" --check | cat
