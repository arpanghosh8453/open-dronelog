# Flight log viewer

Upload one flight log and view it like the app's Flights tab (no data is stored).

All viewer code lives in this folder, so upstream merges don't conflict as far as possible.

## Build

From the repo root:

```sh
docker build -f viewer/Dockerfile -t spwoodcock/open-dronelog-viewer:4.0.0 .
docker push spwoodcock/open-dronelog-viewer:4.0.0
```

The build fails if upstream changes break the viewer: a type check covers the
replaced API functions, and `smoke/test.sh` parses `smoke/flight.csv` with the
built server. After an upstream merge, rebuild before pushing.

## Test locally

```sh
docker run --rm -p 8080:8080 spwoodcock/open-dronelog-viewer:4.0.0
```

Open http://localhost:8080 and upload a log (DJI `.txt`, or Litchi, Airdata or DroneDeploy `.csv`).

The container serves the UI and `POST /api/parse` on port 8080. It needs no
volume or env vars. Ensure it's a HTTPS / TLS deployment.
