# Map Overlay Card

A Home Assistant dashboard card that puts traffic, weather radar, people and earthquakes on one map.

![Map in full screen mode](docs/images/map.png)

## What it does

- Animated weather radar with play/pause, speed and opacity (NOAA nowCOAST, Iowa Mesonet NEXRAD, RainViewer, or automatic; no API key needed)
- Optional Forecast button that plays NOAA RRFS simulated radar for the continental US, up to 18 hours ahead
- Live traffic flow and incidents from TomTom (free API key required)
- People and device trackers as name pills with their name and picture (you can override both)
- Earthquakes from the last 24 hours (USGS), colored by magnitude, with full details on tap
- Your zones, a home marker, light or dark map
- Buttons on the map to turn each layer on and off
- Set up entirely in the visual card editor

## Install

Map Overlay Card is in the Home Assistant Marketplace.

1. In Home Assistant, open **Settings > Marketplace** (HACS) and search for **Map Overlay Card**.
2. Open it and click **Download**.
3. Reload your browser. If asked to reload, click **Reload**. (In the phone app, close and reopen the app.)

Or jump straight to it in the Marketplace:

[![Open your Home Assistant instance and open this repository inside HACS.](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=codemonkey2k5&repository=map-overlay-card&category=plugin)

### Add it to a dashboard

1. Open a dashboard and click the **pencil** (Edit dashboard).
2. Click **+ Add card** and search for **Map Overlay Card**.
3. Paste your TomTom key (see below) and click **Save**.

The map opens centered on your Home Assistant home location. To open it somewhere else, change **Default location** in the card settings (see [Default location](#default-location)).

### Free TomTom key (for traffic)

1. Sign up at <https://developer.tomtom.com/> (free, no credit card).
2. In the TomTom dashboard, open **Keys** and copy "My first API key".
3. Paste it into **TomTom API key** in the card editor.

The free tier covers 50,000 traffic tile requests a day. The key is stored in your dashboard config and sent from the browser when tiles load, so anyone who can open your dashboard can see it. Blank it before sharing screenshots or YAML. Without a key the card still shows the map, radar, people and earthquakes.

## Usage

### Radar
Press play to loop the last few hours. The label shows the time of each frame. Speed and opacity sit next to it. With radar off, the label shows when the map was last updated.

With Radar source set to Automatic, zooming out uses RainViewer and zooming to 8 or closer uses Iowa NEXRAD where US radar covers. Set Zoomed-in radar to nowCOAST if you want that instead. The time label shows which source is on. Play keeps going, on the same frame time. Past US radar coverage, including well offshore, it stays on RainViewer. RainViewer loads 512px tiles to stay within its request limit.

If a radar source can't be reached or stops sending images, the card switches to the next source that covers the map center and tries the chosen one again later. Above zoom 10, NEXRAD and nowCOAST images are enlarged instead of reloaded, so radar stays visible up to the map's highest zoom. The loop waits for each frame to finish loading before showing it.

![Radar over the northeastern US](docs/images/radar.png)

### Forecast
Turn on **Forecast button** to add a Forecast button next to Radar. It plays simulated radar from the NOAA RRFS model, with images from [Forecast Eagle](https://forecasteagle.com/rrfs/conus/refc). Coverage is the continental US (CONUS) only. While Forecast is on, the regular radar is off.

When you turn Forecast on, the map zooms out to the Forecast zoom level if it is closer than that. Turning Forecast off returns to the earlier view unless you moved or zoomed the map in between. The label shows how far ahead each frame is, for example "in 2h 30m".

![Forecast radar over the northeastern US](docs/images/forecast.png)

**Note: forecast radar covers the continental US only.** Outside the continental US the Forecast layer is empty.

### Traffic flow and incidents
With a TomTom key, traffic flow colors the roads by speed and incidents show as markers. Use the **Flow** and **Incidents** buttons to turn each one on or off.

![Traffic flow and incidents in Los Angeles](docs/images/flow-incidents.png)

### People and zones
Each person shows as a pill with their picture (or initials) and name. People close together share one bubble that points at their location; zoom in to split them. Tap a person to open their details. Zones are drawn as circles.

![People and zones in Chicago](docs/images/people-zones.png)

By default every person with GPS is shown, plus any GPS device tracker that doesn't belong to a person. A phone that belongs to a person is shown as that person, not twice.

### Earthquakes
Dots show the magnitude, from yellow (small) to red (6+). Tap one for place, magnitude, time and how long ago, distance from home, depth, felt reports, MMI/CDI, PAGER alert, tsunami flag, status and a link to the USGS page.

![Earthquakes around Los Angeles](docs/images/earthquakes.png)

### Default location
By default the map opens on your Home Assistant home location (`zone.home`, or the home coordinates in your Home Assistant settings). **Default location** in the card settings lets you change where it opens:

- **Home (default)**: your Home Assistant home location.
- **A zone**: pick one of your zones. If that zone is missing, the map opens on home.
- **Custom location**: pick a spot on the map, or type `latitude`/`longitude` in YAML.

**Zoom** sets the starting zoom for all three. Cards that already set `location` or `latitude`/`longitude` keep opening there.

### Changing a person's name or picture
In the card editor, open **Names** to type a different name, or **Pictures** to upload one. Home Assistant's crop dialog opens, the same one used in Settings > People:

- Scroll the mouse wheel or pinch to zoom.
- Drag the image to move it.
- Drag the square, or its corners, to move or resize the crop area. It stays square.
- Click **Crop**. The picture shows as a circle on the map.

### Size
In a sections view the card starts full width and fills the screen height (**Full screen mode**; in the card's Layout tab, turn **Auto height** on). With a fixed row count it fills its grid cell instead. In masonry and panel views it uses **Map height**, or the full screen when Full screen mode is on.

## Settings

Everything can be set in the visual card editor:

![Card settings editor](docs/images/editor.png)

| Editor name | YAML key | Default | What it does |
|---|---|---|---|
| TomTom API key | `tomtom_key` | none | Turns on traffic |
| Default location | `default_location` | `home` | Where the map opens: `home`, `zone` or `custom` |
| Zone | `default_zone` | none | Zone entity used when Default location is `zone` |
| Custom location | `location` | none | Spot used when Default location is `custom` (`latitude`/`longitude` also work in YAML) |
| Zoom | `zoom` | 10 | Starting zoom, 1-19 |
| Map height (px) | `height` | 450 | Height outside a sized grid cell |
| Full screen mode | `full_height` | on | Map fills the screen height |
| Dark map | `dark` | off | Dark base map |
| Home marker | `show_home_marker` | on | Dot at your home zone |
| Radar | `show_radar` | on | Radar on when the map opens |
| Radar source | `radar_source` | `nowcoast` | `nowcoast` (US), `nexrad` (US), `rainviewer` (worldwide), `auto` |
| Zoomed-in radar | `radar_detail_source` | `nexrad` | With `auto`: `nexrad` or `nowcoast` from zoom 8 up |
| Radar history (h) | `radar_hours` | 3 | Loop length; max nowCOAST 8, NEXRAD 24, RainViewer 2 |
| Frame step (min) | `radar_step_minutes` | 10 | Minutes between frames |
| Radar opacity | `radar_opacity` | 0.6 | 0 to 1 |
| Forecast button | `forecast_button` | off | Adds a Forecast button next to Radar. Turning it on turns radar off. Forecast radar covers the continental US only |
| Forecast ahead (h) | `forecast_hours` | 18 | Hours of forecast to show, 1-18 |
| Forecast step | `forecast_step_minutes` | 15 | 15, 30 or 60 minutes between forecast frames |
| Forecast zoom | `forecast_zoom` | 8 | Zoom out to this level while Forecast is on; 0 keeps the current zoom |
| Autoplay radar | `autoplay` | on | Start the loop by itself |
| Smooth NEXRAD | `radar_smoothing` | off | Softens blocky NEXRAD cells |
| Radar refresh (min) | `radar_refresh_minutes` | 5 | How often to look for new frames |
| Traffic flow | `show_flow` | on | Flow layer on when the map opens |
| Traffic incidents | `show_incidents` | on | Incidents layer on when the map opens |
| Traffic refresh (min) | `traffic_refresh_minutes` | 5 | How often traffic tiles reload |
| People | `show_people` | on | People layer on when the map opens |
| People to show | `entities` | everyone with GPS | Pick `person` / `device_tracker` entities |
| Show zones | `show_zones` | off | Draw your [zones](https://www.home-assistant.io/integrations/zone/) |
| Names / Pictures | `people` | none | Per-person name and picture |
| Earthquakes | `show_quakes` | on | Earthquake layer on when the map opens |
| Min magnitude | `quake_min_magnitude` | 2.5 | Smallest quake shown |
| Units | `quake_units` | `imperial` | Miles or km for radius, distance and depth |
| Radius | `quake_radius` | worldwide | Only quakes this far from home |
| Quake refresh (min) | `quake_refresh_minutes` | 5 | How often to check USGS (minimum 1) |

YAML example:

```yaml
type: custom:map-overlay-card
tomtom_key: YOUR_KEY
zoom: 9
show_zones: true
quake_min_magnitude: 3
quake_radius: 300
```

## Credits

- Map library: [Leaflet](https://leafletjs.com) (BSD-2-Clause, bundled; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md))
- Base map: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors
- Traffic: [TomTom Traffic API](https://developer.tomtom.com/traffic-api/documentation)
- Radar: [NOAA nowCOAST](https://nowcoast.noaa.gov/), [Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu/) (NEXRAD), [RainViewer](https://www.rainviewer.com/api.html)
- Forecast radar: NOAA RRFS via [Forecast Eagle](https://forecasteagle.com/rrfs/conus/refc)
- Earthquakes: [USGS Earthquake Hazards Program](https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php)

License: MIT
