#!/usr/bin/env bash
# Resumable download of The Public Jira Dataset v7 (Zenodo 15719919, CC BY 4.0) + md5 check.
set -euo pipefail
DEST="${1:-data/raw/jira.zip}"
URL="https://zenodo.org/api/records/15719919/files/2025-06-23%20ThePublicJiraDataset.zip/content"
EXPECT=$(curl -sS https://zenodo.org/api/records/15719919 | python3 -c "import json,sys;print(json.load(sys.stdin)['files'][0]['checksum'].split(':')[1])")
mkdir -p "$(dirname "$DEST")"
for i in 1 2 3 4 5 6 7 8; do
  curl -sS -L -C - --retry 5 --retry-delay 10 -o "$DEST" "$URL" && break || { echo "retry $i"; sleep $((i*10)); }
done
GOT=$(md5sum "$DEST" | cut -d' ' -f1)
[ "$GOT" = "$EXPECT" ] && echo "MD5 OK $GOT" || { echo "MD5 MISMATCH $GOT != $EXPECT"; exit 1; }
