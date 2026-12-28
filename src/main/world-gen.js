// @ts-check
'use strict';

// Real-world GIS (OpenStreetMap Overpass + Nominatim + Open-Elevation) -> Unity Terrain, Roads, Water & Buildings.
// Generates Unity JsonUtility-friendly world-data.json, 16-bit .raw heightmap, and Assets/Editor/DropsWorldGenerator.cs.

const { safeFetch } = require('./tools-net');

const DEFAULT_HEADERS = {
  'user-agent': 'DROPs-WorldGen/1.0 (+desktop coding agent)',
  accept: 'application/json',
};

const VALID_RESOLUTIONS = new Set([65, 129, 257, 513]);

const ROAD_WIDTHS = {
  motorway: 14,
  trunk: 12,
  primary: 10,
  secondary: 8,
  tertiary: 6,
  residential: 5,
  unclassified: 4.5,
  service: 3.5,
  track: 3,
  path: 2.2,
  footway: 2,
};

/** Convert a lat/lon pair to local Unity metres (X = East, Z = North) around center. */
function toLocalMeters(lat, lon, centerLat, centerLon) {
  const cosLat = Math.cos((centerLat * Math.PI) / 180);
  return {
    x: Math.round((lon - centerLon) * 111320 * cosLat * 100) / 100,
    z: Math.round((lat - centerLat) * 110540 * 100) / 100,
  };
}

/** Compute a lat/lon bounding box around (lat, lon) for a given half-size in metres. */
function bboxFromCenter(lat, lon, radiusMeters) {
  const dLat = radiusMeters / 110540;
  const cosLat = Math.max(0.1, Math.cos((lat * Math.PI) / 180));
  const dLon = radiusMeters / (111320 * cosLat);
  return {
    south: lat - dLat,
    west: lon - dLon,
    north: lat + dLat,
    east: lon + dLon,
  };
}

/** Turn a place name into a safe folder slug. */
function slugifyPlace(name) {
  const s = String(name || 'world')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s || 'world';
}

/** Resolve a place name via OpenStreetMap Nominatim. */
async function geocodePlace(place, signal = undefined) {
  const q = encodeURIComponent(String(place || '').trim());
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${q}`;
  const res = await safeFetch(url, {
    headers: DEFAULT_HEADERS,
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  });
  if (res.status !== 200) throw new Error(`Geocoding failed with HTTP ${res.status}`);
  const list = JSON.parse(await res.text());
  if (!Array.isArray(list) || !list.length) {
    throw new Error(`Place not found on OpenStreetMap: "${place}"`);
  }
  return {
    lat: Number(list[0].lat),
    lon: Number(list[0].lon),
    displayName: String(list[0].display_name || place),
  };
}

/** Build an Overpass QL query for roads, buildings, water, and landuse inside bbox. */
function buildOverpassQuery(bbox) {
  const b = `${bbox.south.toFixed(6)},${bbox.west.toFixed(6)},${bbox.north.toFixed(6)},${bbox.east.toFixed(6)}`;
  return `[out:json][timeout:25];
(
  way["highway"](${b});
  way["building"](${b});
  way["waterway"](${b});
  way["natural"="water"](${b});
  way["landuse"](${b});
  way["natural"~"wood|forest|grassland|wetland"](${b});
);
(._;>;);
out body;`;
}

/** Fetch OSM features from Overpass API for a bounding box. */
async function fetchOverpassJson(bbox, signal = undefined) {
  const query = buildOverpassQuery(bbox);
  const url = `https://overpass-api.de/api/interpreter?data=${encodeURIComponent(query)}`;
  const res = await safeFetch(url, {
    headers: DEFAULT_HEADERS,
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
  });
  if (res.status !== 200) throw new Error(`Overpass API failed with HTTP ${res.status}`);
  return JSON.parse(await res.text());
}

/** Parse Overpass JSON elements into Unity-local roads, buildings, water, and landuse. */
function parseOverpassJson(data, centerLat, centerLon) {
  const elements = Array.isArray(data?.elements) ? data.elements : [];
  const nodes = new Map();
  for (const el of elements) {
    if (el?.type === 'node' && Number.isFinite(el.lat) && Number.isFinite(el.lon)) {
      nodes.set(el.id, toLocalMeters(el.lat, el.lon, centerLat, centerLon));
    }
  }

  const roads = [];
  const buildings = [];
  const water = [];
  const landuse = [];

  for (const el of elements) {
    if (el?.type !== 'way' || !Array.isArray(el.nodes) || !el.tags) continue;
    const pts = el.nodes.map((id) => nodes.get(id)).filter(Boolean);
    if (pts.length < 2) continue;
    const t = el.tags;

    if (t.highway) {
      roads.push({
        id: el.id,
        name: String(t.name || ''),
        kind: String(t.highway),
        width: ROAD_WIDTHS[t.highway] || 4.5,
        points: pts,
      });
    } else if (t.building && pts.length >= 3) {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const p of pts) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.z < minZ) minZ = p.z;
        if (p.z > maxZ) maxZ = p.z;
      }
      const levels = Number(t['building:levels']) || 1;
      const rawH = Number(String(t.height || '').replace(/[^\d.]/g, ''));
      const height = Number.isFinite(rawH) && rawH > 0 ? Math.min(rawH, 120) : Math.max(3, levels * 3.2);
      buildings.push({
        id: el.id,
        name: String(t.name || ''),
        amenity: String(t.amenity || t.building || 'yes'),
        height: Math.round(height * 100) / 100,
        center: { x: Math.round(((minX + maxX) / 2) * 100) / 100, z: Math.round(((minZ + maxZ) / 2) * 100) / 100 },
        size: { x: Math.max(2, Math.round((maxX - minX) * 100) / 100), z: Math.max(2, Math.round((maxZ - minZ) * 100) / 100) },
      });
    } else if (t.waterway || t.natural === 'water' || t.water) {
      water.push({
        id: el.id,
        name: String(t.name || ''),
        kind: String(t.waterway || t.water || 'water'),
        width: t.waterway === 'river' ? 18 : t.waterway === 'canal' ? 8 : 10,
        points: pts,
      });
    } else if (t.landuse || t.natural) {
      let sx = 0, sz = 0;
      for (const p of pts) { sx += p.x; sz += p.z; }
      landuse.push({
        id: el.id,
        kind: String(t.landuse || t.natural),
        center: { x: Math.round((sx / pts.length) * 100) / 100, z: Math.round((sz / pts.length) * 100) / 100 },
        points: pts,
      });
    }
  }

  return { roads, buildings, water, landuse };
}

/** Sample a coarse 9x9 elevation grid from Open-Meteo (Copernicus DEM) with Open-Elevation fallback; returns null on failure. */
async function fetchElevationGrid(bbox, gridSize = 9, signal = undefined) {
  const lats = [];
  const lons = [];
  const locs = [];
  for (let r = 0; r < gridSize; r++) {
    const lat = bbox.south + ((bbox.north - bbox.south) * r) / (gridSize - 1);
    for (let c = 0; c < gridSize; c++) {
      const lon = bbox.west + ((bbox.east - bbox.west) * c) / (gridSize - 1);
      lats.push(lat.toFixed(5));
      lons.push(lon.toFixed(5));
      locs.push(`${lat.toFixed(5)},${lon.toFixed(5)}`);
    }
  }
  const sig = () => (signal ? AbortSignal.any([signal, AbortSignal.timeout(12_000)]) : AbortSignal.timeout(12_000));
  const toGrid = (values) => {
    if (!Array.isArray(values) || values.length !== gridSize * gridSize) return null;
    const grid = [];
    for (let r = 0; r < gridSize; r++) {
      const row = [];
      for (let c = 0; c < gridSize; c++) {
        const val = Number(values[r * gridSize + c]);
        row.push(Number.isFinite(val) ? val : 0);
      }
      grid.push(row);
    }
    return grid;
  };
  try {
    const url = `https://api.open-meteo.com/v1/elevation?latitude=${lats.join(',')}&longitude=${lons.join(',')}`;
    const res = await safeFetch(url, { headers: DEFAULT_HEADERS, signal: sig() });
    if (res.status === 200) {
      const g = toGrid(JSON.parse(await res.text())?.elevation);
      if (g) return g;
    }
  } catch { /* try fallback */ }
  try {
    const url = `https://api.open-elevation.com/api/v1/lookup?locations=${encodeURIComponent(locs.join('|'))}`;
    const res = await safeFetch(url, { headers: DEFAULT_HEADERS, signal: sig() });
    if (res.status !== 200) return null;
    const results = JSON.parse(await res.text())?.results;
    return toGrid(Array.isArray(results) ? results.map((x) => x?.elevation) : null);
  } catch {
    return null;
  }
}

/** Bilinearly interpolate a coarse elevation grid into a 16-bit little-endian Unity .raw heightmap. */
function buildHeightmap({ resolution = 129, gridElevations = null }) {
  const res = VALID_RESOLUTIONS.has(resolution) ? resolution : 129;
  const grid = Array.isArray(gridElevations) && gridElevations.length >= 2
    ? gridElevations
    : [[0, 0], [0, 0]];
  const gRows = grid.length;
  const gCols = grid[0].length;

  const heights = new Float32Array(res * res);
  let minE = Infinity;
  let maxE = -Infinity;

  for (let y = 0; y < res; y++) {
    const gy = (y / (res - 1)) * (gRows - 1);
    const y0 = Math.floor(gy);
    const y1 = Math.min(gRows - 1, y0 + 1);
    const ty = gy - y0;
    for (let x = 0; x < res; x++) {
      const gx = (x / (res - 1)) * (gCols - 1);
      const x0 = Math.floor(gx);
      const x1 = Math.min(gCols - 1, x0 + 1);
      const tx = gx - x0;
      const v00 = grid[y0][x0];
      const v10 = grid[y0][x1];
      const v01 = grid[y1][x0];
      const v11 = grid[y1][x1];
      const e = v00 * (1 - tx) * (1 - ty) + v10 * tx * (1 - ty) + v01 * (1 - tx) * ty + v11 * tx * ty;
      heights[y * res + x] = e;
      if (e < minE) minE = e;
      if (e > maxE) maxE = e;
    }
  }

  const heightScale = Math.max(20, Math.ceil((maxE - minE) + 4));
  const rawBuffer = Buffer.alloc(res * res * 2);
  for (let i = 0; i < heights.length; i++) {
    const norm = Math.max(0, Math.min(1, (heights[i] - minE + 2) / heightScale));
    rawBuffer.writeUInt16LE(Math.round(norm * 65535), i * 2);
  }

  return { resolution: res, rawBuffer, minElevation: minE, maxElevation: maxE, heightScale };
}

/** Generate a Unity C# Editor script (Built-in / URP / HDRP compatible) that builds the world from world-data.json + heightmap.raw. */
function buildUnityEditorScript(defaultDataDir) {
  const safeDir = String(defaultDataDir || 'Assets/WorldData').replace(/\\/g, '/');
  return `// Auto-generated by DROPs World Generator (OSM + DEM -> Unity Terrain, Roads, Water & Buildings)
using System;
using System.Collections.Generic;
using System.IO;
using UnityEditor;
using UnityEngine;
using UnityEngine.Rendering;

public static class DropsWorldGenerator
{
    [Serializable] public class Vec2 { public float x; public float z; }
    [Serializable] public class Road { public long id; public string name; public string kind; public float width; public List<Vec2> points; }
    [Serializable] public class Building { public long id; public string name; public string amenity; public float height; public Vec2 center; public Vec2 size; }
    [Serializable] public class WaterBody { public long id; public string name; public string kind; public float width; public List<Vec2> points; }
    [Serializable] public class LanduseZone { public long id; public string kind; public Vec2 center; public List<Vec2> points; }
    [Serializable] public class WorldData
    {
        public string place;
        public float sizeMeters;
        public int resolution;
        public float heightScale;
        public List<Road> roads;
        public List<Building> buildings;
        public List<WaterBody> water;
        public List<LanduseZone> landuse;
    }

    [MenuItem("DROPs/Generate World From Data")]
    public static void GenerateMenu()
    {
        Generate("${safeDir}");
    }

    public static string Generate(string dataDir = "${safeDir}")
    {
        string jsonPath = Path.Combine(dataDir, "world-data.json");
        string rawPath = Path.Combine(dataDir, "heightmap.raw");
        if (!File.Exists(jsonPath)) throw new FileNotFoundException("Missing world-data.json at " + jsonPath);

        WorldData data = JsonUtility.FromJson<WorldData>(File.ReadAllText(jsonPath));
        float half = data.sizeMeters * 0.5f;

        GameObject root = GameObject.Find("DROPs_World");
        if (root != null) UnityEngine.Object.DestroyImmediate(root);
        root = new GameObject("DROPs_World");
        if (GameObject.Find("DROPs_Manual") == null) new GameObject("DROPs_Manual");

        Terrain terrain = CreateTerrain(root.transform, data, rawPath, half);
        BuildRoads(root.transform, terrain, data.roads);
        BuildWater(root.transform, terrain, data.water);
        BuildBuildings(root.transform, terrain, data.buildings);
        BuildZones(root.transform, terrain, data.landuse);

        AssetDatabase.SaveAssets();
        AssetDatabase.Refresh();
        return "Generated " + data.place + ": " + data.roads.Count + " roads, " + data.buildings.Count + " buildings, " + data.water.Count + " water bodies.";
    }

    private static Material MakeMat(string name, Color color)
    {
        var rp = GraphicsSettings.currentRenderPipeline;
        string shaderName = "Standard";
        if (rp != null && rp.GetType().Name.Contains("Universal")) shaderName = "Universal Render Pipeline/Lit";
        else if (rp != null && rp.GetType().Name.Contains("HD")) shaderName = "HDRP/Lit";
        Shader sh = Shader.Find(shaderName) ?? Shader.Find("Standard");
        Material mat = new Material(sh) { name = name };
        if (mat.HasProperty("_BaseColor")) mat.SetColor("_BaseColor", color);
        if (mat.HasProperty("_Color")) mat.SetColor("_Color", color);
        return mat;
    }

    private static Terrain CreateTerrain(Transform parent, WorldData data, string rawPath, float half)
    {
        TerrainData td = new TerrainData();
        td.heightmapResolution = data.resolution;
        td.size = new Vector3(data.sizeMeters, data.heightScale, data.sizeMeters);
        if (File.Exists(rawPath))
        {
            byte[] bytes = File.ReadAllBytes(rawPath);
            int res = data.resolution;
            float[,] h = new float[res, res];
            for (int y = 0; y < res; y++)
            {
                for (int x = 0; x < res; x++)
                {
                    int idx = (y * res + x) * 2;
                    if (idx + 1 < bytes.Length)
                    {
                        ushort v = (ushort)(bytes[idx] | (bytes[idx + 1] << 8));
                        h[y, x] = v / 65535f;
                    }
                }
            }
            td.SetHeights(0, 0, h);
        }
        GameObject tObj = Terrain.CreateTerrainGameObject(td);
        tObj.name = "Terrain";
        tObj.transform.SetParent(parent, false);
        tObj.transform.position = new Vector3(-half, 0f, -half);
        Terrain tr = tObj.GetComponent<Terrain>();
        tr.materialTemplate = MakeMat("TerrainGround", new Color(0.29f, 0.44f, 0.22f));
        return tr;
    }

    private static void BuildRoads(Transform parent, Terrain terrain, List<Road> roads)
    {
        if (roads == null) return;
        GameObject grp = new GameObject("Roads");
        grp.transform.SetParent(parent, false);
        Material mat = MakeMat("RoadMat", new Color(0.22f, 0.23f, 0.25f));
        foreach (var r in roads)
        {
            if (r.points == null || r.points.Count < 2) continue;
            for (int i = 0; i < r.points.Count - 1; i++)
            {
                Vector3 a = new Vector3(r.points[i].x, 0f, r.points[i].z);
                Vector3 b = new Vector3(r.points[i + 1].x, 0f, r.points[i + 1].z);
                float len = Vector3.Distance(a, b);
                if (len < 0.5f) continue;
                Vector3 mid = (a + b) * 0.5f;
                mid.y = terrain.SampleHeight(mid) + 0.06f;
                GameObject seg = GameObject.CreatePrimitive(PrimitiveType.Cube);
                seg.name = string.IsNullOrEmpty(r.name) ? "Road_" + r.kind : r.name;
                seg.transform.SetParent(grp.transform, false);
                seg.transform.position = mid;
                seg.transform.rotation = Quaternion.LookRotation((b - a).normalized, Vector3.up);
                seg.transform.localScale = new Vector3(Mathf.Max(1.5f, r.width), 0.1f, len + 0.2f);
                seg.GetComponent<Renderer>().sharedMaterial = mat;
            }
        }
    }

    private static void BuildWater(Transform parent, Terrain terrain, List<WaterBody> water)
    {
        if (water == null) return;
        GameObject grp = new GameObject("Water");
        grp.transform.SetParent(parent, false);
        Material mat = MakeMat("WaterMat", new Color(0.14f, 0.45f, 0.68f));
        foreach (var w in water)
        {
            if (w.points == null || w.points.Count < 2) continue;
            for (int i = 0; i < w.points.Count - 1; i++)
            {
                Vector3 a = new Vector3(w.points[i].x, 0f, w.points[i].z);
                Vector3 b = new Vector3(w.points[i + 1].x, 0f, w.points[i + 1].z);
                float len = Vector3.Distance(a, b);
                if (len < 0.5f) continue;
                Vector3 mid = (a + b) * 0.5f;
                mid.y = terrain.SampleHeight(mid) + 0.03f;
                GameObject seg = GameObject.CreatePrimitive(PrimitiveType.Cube);
                seg.name = string.IsNullOrEmpty(w.name) ? "Water_" + w.kind : w.name;
                seg.transform.SetParent(grp.transform, false);
                seg.transform.position = mid;
                seg.transform.rotation = Quaternion.LookRotation((b - a).normalized, Vector3.up);
                seg.transform.localScale = new Vector3(Mathf.Max(3f, w.width), 0.08f, len + 0.2f);
                seg.GetComponent<Renderer>().sharedMaterial = mat;
            }
        }
    }

    private static void BuildBuildings(Transform parent, Terrain terrain, List<Building> buildings)
    {
        if (buildings == null) return;
        GameObject grp = new GameObject("Buildings");
        grp.transform.SetParent(parent, false);
        Material mat = MakeMat("BuildingMat", new Color(0.76f, 0.72f, 0.66f));
        foreach (var b in buildings)
        {
            float y = terrain.SampleHeight(new Vector3(b.center.x, 0f, b.center.z));
            GameObject go = GameObject.CreatePrimitive(PrimitiveType.Cube);
            go.name = string.IsNullOrEmpty(b.name) ? "Bldg_" + b.id : b.name;
            go.transform.SetParent(grp.transform, false);
            go.transform.position = new Vector3(b.center.x, y + b.height * 0.5f, b.center.z);
            go.transform.localScale = new Vector3(b.size.x, b.height, b.size.z);
            go.GetComponent<Renderer>().sharedMaterial = mat;
        }
    }

    private static void BuildZones(Transform parent, Terrain terrain, List<LanduseZone> zones)
    {
        if (zones == null) return;
        GameObject grp = new GameObject("Zones");
        grp.transform.SetParent(parent, false);
        Material treeMat = MakeMat("TreeMat", new Color(0.18f, 0.42f, 0.16f));
        foreach (var z in zones)
        {
            if (z.kind == "wood" || z.kind == "forest")
            {
                float y = terrain.SampleHeight(new Vector3(z.center.x, 0f, z.center.z));
                GameObject tree = GameObject.CreatePrimitive(PrimitiveType.Sphere);
                tree.name = "Zone_" + z.kind + "_" + z.id;
                tree.transform.SetParent(grp.transform, false);
                tree.transform.position = new Vector3(z.center.x, y + 3f, z.center.z);
                tree.transform.localScale = new Vector3(6f, 6f, 6f);
                tree.GetComponent<Renderer>().sharedMaterial = treeMat;
            }
        }
    }
}
`;
}

module.exports = {
  toLocalMeters,
  bboxFromCenter,
  slugifyPlace,
  geocodePlace,
  buildOverpassQuery,
  fetchOverpassJson,
  parseOverpassJson,
  fetchElevationGrid,
  buildHeightmap,
  buildUnityEditorScript,
  VALID_RESOLUTIONS,
};
