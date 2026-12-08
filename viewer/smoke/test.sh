#!/bin/sh
# Usage: test.sh <server binary> <log file>. Run in the image build.
set -eu

"$1" &
trap 'kill $!' EXIT

for _ in $(seq 30); do
    curl -sf -o /dev/null http://localhost:8080/ && break
    sleep 1
done
curl -sf http://localhost:8080/ | grep -q '<div id="root">'

curl -sf -F "file=@$2" http://localhost:8080/api/parse \
    | jq -e '.flight.pointCount > 0 and (.telemetry.time | length) > 0 and (.track | length) > 0' >/dev/null
echo "Smoke test passed"
