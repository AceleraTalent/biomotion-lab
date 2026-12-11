#!/usr/bin/env bash
# Inicia BioMotion Lab en http://localhost:8765 (los módulos ES necesitan servirse por HTTP)
cd "$(dirname "$0")"
echo "BioMotion Lab → http://localhost:8765"
python3 -m http.server 8765
