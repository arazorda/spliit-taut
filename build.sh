#!/bin/sh
# Builds the server and the browser files into dist/. TAUTC names the compiler, TAUT_STD its library.
set -eu
cd "$(dirname "$0")"
tautc=${TAUTC:-tautc}
std=${TAUT_STD:+--std-dir "$TAUT_STD"}
bun run styles
rm -rf dist
$tautc $std build --js --verified --opt
$tautc $std build --spa --verified --no-sourcemap --out dist/client
