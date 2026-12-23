#!/bin/bash

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FAILED=0
TOTAL_PASSED=0
TOTAL_FAILED=0

for test_file in "$DIR"/tests/*.test.ts; do
  OUT=$(node "$test_file" 2>&1)
  STATUS=$?
  echo "$OUT"
  P=$(echo "$OUT" | grep -o '[0-9]* passed' | grep -o '[0-9]*' | tail -1)
  F=$(echo "$OUT" | grep -o '[0-9]* failed' | grep -o '[0-9]*' | tail -1)
  TOTAL_PASSED=$((TOTAL_PASSED + ${P:-0}))
  TOTAL_FAILED=$((TOTAL_FAILED + ${F:-0}))
  if [ "$STATUS" -ne 0 ]; then FAILED=1; fi
done

echo ""
echo "============================="
echo "Tests done. Total: ${TOTAL_PASSED} passed, ${TOTAL_FAILED} failed"

exit $FAILED
