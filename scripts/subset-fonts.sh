#!/bin/sh
# Generate subsetted IBM Plex fonts for the website.
# Run when updating fonts: bash scripts/subset-fonts.sh

set -e

pip install -q fonttools brotli
export PATH="$HOME/.local/bin:$PATH"

FONT_DIR="${FONT_DIR:-IBM_Plex_fonts}"
OUTPUT_DIR="web/misc/static/assets"
SANS_BASE="https://raw.githubusercontent.com/IBM/plex/master/packages/plex-sans/fonts/complete/ttf"
MONO_BASE="https://raw.githubusercontent.com/IBM/plex/master/packages/plex-mono/fonts/complete/ttf"

# Basic Latin + Latin extended
UNICODES="0020-007E,00A0-00FF,0100-017F,0180-024F"

mkdir -p "$FONT_DIR" "$OUTPUT_DIR"

download_font() {
    url="$1"
    dest="$2"
    if ! test -f "$dest"; then
        echo "Downloading $(basename "$dest")..."
        curl -fsSL -o "$dest" "$url"
    fi
}

download_font "$SANS_BASE/IBMPlexSans-Regular.ttf" "$FONT_DIR/IBMPlexSans-Regular.ttf"
download_font "$SANS_BASE/IBMPlexSans-Italic.ttf" "$FONT_DIR/IBMPlexSans-Italic.ttf"
download_font "$SANS_BASE/IBMPlexSans-Bold.ttf" "$FONT_DIR/IBMPlexSans-Bold.ttf"
download_font "$SANS_BASE/IBMPlexSans-BoldItalic.ttf" "$FONT_DIR/IBMPlexSans-BoldItalic.ttf"
download_font "$MONO_BASE/IBMPlexMono-Regular.ttf" "$FONT_DIR/IBMPlexMono-Regular.ttf"
download_font "$MONO_BASE/IBMPlexMono-Medium.ttf" "$FONT_DIR/IBMPlexMono-Medium.ttf"
download_font "$MONO_BASE/IBMPlexMono-Italic.ttf" "$FONT_DIR/IBMPlexMono-Italic.ttf"

subset() {
    pyftsubset "$1" \
        --flavor=woff2 \
        --layout-features='*' \
        --unicodes="$UNICODES" \
        --output-file="$2"
}

echo "Generating subsetted IBM Plex fonts..."

subset "$FONT_DIR/IBMPlexSans-Regular.ttf" "$OUTPUT_DIR/ibm-plex-sans-latin-400-normal.woff2"
subset "$FONT_DIR/IBMPlexSans-Italic.ttf" "$OUTPUT_DIR/ibm-plex-sans-latin-400-italic.woff2"
subset "$FONT_DIR/IBMPlexSans-Bold.ttf" "$OUTPUT_DIR/ibm-plex-sans-latin-700-normal.woff2"
subset "$FONT_DIR/IBMPlexSans-BoldItalic.ttf" "$OUTPUT_DIR/ibm-plex-sans-latin-700-italic.woff2"
subset "$FONT_DIR/IBMPlexMono-Regular.ttf" "$OUTPUT_DIR/ibm-plex-mono-latin-400-normal.woff2"
subset "$FONT_DIR/IBMPlexMono-Italic.ttf" "$OUTPUT_DIR/ibm-plex-mono-latin-400-italic.woff2"
subset "$FONT_DIR/IBMPlexMono-Medium.ttf" "$OUTPUT_DIR/ibm-plex-mono-latin-500-normal.woff2"

echo "Done! Subsetted fonts saved to $OUTPUT_DIR/"
ls -la "$OUTPUT_DIR"/ibm-plex-*.woff2
