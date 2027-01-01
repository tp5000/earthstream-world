# Earthstream World Engine — V75 migration

This branch contains the V75 browser game source migrated from Hatchable for independent hosting and testing.

## Project layout
- `index.html`, `styles.css`, `src/`: browser client
- `assets/`: textures and character models (imported by the asset workflow)
- `functions/api/osm-region.js`: Cloudflare Pages Function for the OSM region endpoint
- `migration/v75-assets.json`: original asset paths, byte lengths, and SHA-256 checksums

## Binary asset import
Adding `.github/workflows/import-v75-assets.yml` triggers GitHub Actions on the `migration-v75` branch. It downloads the V75 binary assets from the public Hatchable deployment, verifies SHA-256 and exact byte length, and commits them. Duplicate content hashes are downloaded once and copied to all required paths.

Source deployment: https://earthstream-world.hatchable.site

## Cloudflare Pages configuration
- Production branch: `migration-v75`
- Framework preset: None
- Build command: leave blank
- Build output directory: `.`
- Functions directory: `functions/` (auto-detected by Cloudflare Pages)

The browser client uses plain HTML/CSS/JavaScript modules and requires no bundling step.

## Map data
Geographic map data is requested dynamically from OpenStreetMap. Follow its attribution and ODbL requirements: https://www.openstreetmap.org/copyright.

This migration preserves the V75 game code and assets. It does not guarantee that WebRTC peer discovery will work on every network; connectivity still depends on STUN/TURN/signaling and network conditions.
