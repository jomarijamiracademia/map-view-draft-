# Map module notes (Jomari)

Files: `js/map.js`, `css/map.css`, `public/geojson/*.json`. `app.js` only calls `LantadMap.*`.

## Behavior
- Hover pin -> tooltip (title, barangay, declared price, x-market, status)
- Click pin -> popup + highlight; "View full details" opens the drawer
- Click sidebar card -> drawer opens, map zooms (offset so the pin isn't behind the drawer), pin pulses, barangay outlined + labeled
- Overlapping pins -> clusters (leaflet.markercluster 1.5.3); red ring if any child is flagged; max zoom spiderfies exact duplicates
- Quick-zoom: Both cities / Quezon City / Pasig City, plus "Barangay lines" toggle

## Status wording
Popups/tooltips use `evaluateProject(p).status` from app.js. Renaming it to "Flagged for Review" there (and in the filter pill `data-status`, legend) updates the map automatically.

## Boundaries
Barangay polygons: PSA/NAMRIA via github.com/faeldon/philippines-json-maps (lowres, ~48 KB total). Lowres = approximate edges.
