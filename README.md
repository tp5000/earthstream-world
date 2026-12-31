# Earthstream World V75 — Cloudflare Pages

V75 source with all original 2K textures and character models. The Pages build reconstructs the complete `public/` directory from the deployed V75 host: 101 files, including all 82 binary assets plus the index, stylesheet and source modules. Every fetched file is checked against the byte length recorded from the downloaded V75 ZIP; the build stops rather than publish an incomplete asset set.

## Cloudflare Pages settings

- Connect repository `tp5000/earthstream-world` and select branch `migration-v75`.
- Framework preset: None.
- Build command: `npm run build`.
- Build output directory: `public`.
- Root directory: `/` (repository root).
- Build environment: Node.js 20 or newer.

Keep the `functions/` directory at the repository root. It supplies `/api/osm-region` as a Pages Function. The API caches successful region responses at the edge and marks validation/upstream errors as non-cacheable.

## Local verification

`npm test` validates the API behavior, retry headers, edge-cache reuse and the 101-file V75 manifest. `npm run build` runs those tests, copies the V75 app into `public/`, and downloads all 101 V75 public files (about 142.9 MB) from `https://earthstream-world.hatchable.site/`. If the Hatchable daily bandwidth ceiling is still active, the build will retry transient 429/5xx responses and then fail safely without publishing a partial site.

After deployment, verify `/api/osm-region?bbox=80.21,29.58,80.22,29.59&profile=mobile`, then open the game and check map rendering, roads, buildings, textures and two-device P2P.

Cloudflare account connection and the initial Pages project creation are not performed by the GitHub repository connection alone.