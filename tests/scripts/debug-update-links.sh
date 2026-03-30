# scripts/debug-update-links.sh
#!/usr/bin/env bash
set -e
tsx src/cli/index.ts update-links tests/fixtures/update-links/example.md --debug
tsx src/cli/index.ts update-links tests/fixtures/update-links/nested-note.md --debug
