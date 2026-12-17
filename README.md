# 鯨背農場・雲海散步（竹北試點）技術驗證

Phone web prototype: real street data around Zhubei City, Hsinchu, restyled as a soft-voxel cloud-sea walking map.

## Map data — © OpenStreetMap contributors
- Source: OpenStreetMap (https://www.openstreetmap.org/copyright), fetched via Overpass API.
- `map.json` is a **derived database** of OpenStreetMap data and is made available under the
  **Open Database License (ODbL) 1.0**: https://opendatacommons.org/licenses/odbl/1-0/
- Changes made: projected to local meters, simplified geometry, names/addresses removed, reclassified into game layers, spawn points computed.
- Rendered map imagery in the game is a Produced Work; attribution is shown in-app.

## Code
- Game code (`index.html`, `main.js`): © 鯨背農場 project, all rights reserved (prototype).
- three.js: MIT License, see `vendor/three.LICENSE.txt`.
