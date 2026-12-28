// @ts-check
'use strict';

// Persistent, reusable game-engineering knowledge base + selective retriever + static C# preflight.
// Turns recurring Unity/Blender failure modes into compact, context-gated prevention & diagnostics.

/** @type {Array<{ id: string, triggers: RegExp, symptom: string, rootCause: string, prevent: string, verify: string, confidence: string }>} */
const GAME_KB = [
  {
    id: 'pink_import',
    triggers: /\b(glb|gltf|fbx|import|prefab|vehicle|car|rickshaw|assetdatabase|instantiate|material|pink|shader)\b/i,
    symptom: 'Imported vehicles or props render bright pink or lose materials at runtime.',
    rootCause: 'Instantiating assets before Unity finishes material/texture import, or using Standard shader in URP/HDRP.',
    prevent: 'Call AssetDatabase.Refresh(ImportAssetOptions.ForceSynchronousImport) before loading newly written assets, and use pipeline shader (URP/Lit or HDRP/Lit).',
    verify: 'Check all active Renderer.sharedMaterial shaders for null or Hidden/InternalErrorShader during playtest.',
    confidence: 'high',
  },
  {
    id: 'plastic_chrome',
    triggers: /\b(vehicle|car|chrome|metal|metallic|plastic|reflection|probe|look|realism|pbr|material)\b/i,
    symptom: 'Vehicles look like flat plastic or chrome renders pitch black.',
    rootCause: 'Missing ReflectionProbe / environment lighting, or metallic=1 with near-zero albedo (<0.04).',
    prevent: 'Add a Global ReflectionProbe + trilight ambient/skybox; keep chrome/metal albedo >= 0.08 and vary roughness.',
    verify: 'Verify ReflectionProbe count >= 1 and metallic materials have non-black base color.',
    confidence: 'high',
  },
  {
    id: 'inverted_normals',
    triggers: /\b(wheel|tire|mesh|normal|backface|invisible|hollow|blender|glb|export|geometry|cutaway)\b/i,
    symptom: 'Wheels or curved panels look inside-out or show through from the opposite side.',
    rootCause: 'Inconsistent face winding / inverted normals or unapplied negative scale before .glb export.',
    prevent: 'Apply scale, run bmesh.ops.recalc_face_normals(outside=True), and inspect from opposite angles before export.',
    verify: 'Check mesh face normals and negative object scales in Blender kit.save().',
    confidence: 'high',
  },
  {
    id: 'interaction_conflict',
    triggers: /\b(npc|vehicle|car|enter|exit|interact|dialogue|talk|prompt|trigger|nearby|e key)\b/i,
    symptom: 'Pressing Interact near an NPC and a vehicle triggers the wrong one or locks controls.',
    rootCause: 'Competing OnTriggerStay/Update input listeners with no central priority or dialogue state lock.',
    prevent: 'Use a single central DropsInteractionManager sorting IDropsInteractable targets by priority + distance + facing, locked during dialogue.',
    verify: 'Place player near overlapping NPC + vehicle triggers and verify highest-priority contextual target wins.',
    confidence: 'high',
  },
  {
    id: 'foliage_grass',
    triggers: /\b(tree|foliage|leaf|leaves|grass|vegetation|terrain|forest|paddy|bush|nature)\b/i,
    symptom: 'Trees look like oversized flat cards and grass looks patchy or tanks FPS.',
    rootCause: 'Uniform large billboards without branching/variation, or low-density un-instanced grass.',
    prevent: 'Use multi-cluster canopy variation (random yaw/scale), GPU instancing / Terrain Detail prototypes, and LODGroups.',
    verify: 'Check triangle count and frame time after populating vegetation.',
    confidence: 'medium',
  },
  {
    id: 'unwired_audio',
    triggers: /\b(audio|sound|sfx|music|voice|ambience|clip|wav|mp3|ogg|mixer)\b/i,
    symptom: 'Audio assets exist in the project but nothing plays in-game.',
    rootCause: 'Generated/imported AudioClips were never wired to an AudioSource/AudioListener or gameplay events.',
    prevent: 'Ensure MainCamera has AudioListener, attach AudioSource components, and trigger clips on movement/hit/UI events.',
    verify: 'Verify AudioListener >= 1 and AudioSource >= 1 in scene during playtest.',
    confidence: 'high',
  },
  {
    id: 'missing_persistence',
    triggers: /\b(save|load|persist|open.?world|rpg|currency|taka|money|inventory|mission|quest|ending|progress)\b/i,
    symptom: 'Player progress, currency, or mission state resets on restart.',
    rootCause: 'Gameplay systems implemented in memory without a Save/Load serialization layer.',
    prevent: 'Install DropsSaveSystem (atomic JSON + .bak in persistentDataPath) and wire currency, inventory, position, and mission flags.',
    verify: 'Save state, mutate/reset in-memory values, reload from disk, and assert state matches.',
    confidence: 'high',
  },
  {
    id: 'perf_budget',
    triggers: /\b(fps|performance|lag|slow|stutter|draw call|batch|lod|pool|memory|ram|build|optimize)\b/i,
    symptom: 'Frame rate drops sharply or standalone build stalls on mid-range/16GB RAM PCs.',
    rootCause: 'Instantiate/Destroy or GetComponent/Find in Update, missing LODs/pooling, or unoptimized shader variants.',
    prevent: 'Use DropsObjectPool, cache component refs in Awake, add LODGroups, enable GPU instancing, and measure FPS before/after.',
    verify: 'Record FPS, frame time ms, active Renderers, and Colliders in playtest before and after changes.',
    confidence: 'high',
  },
  {
    id: 'world_repro',
    triggers: /\b(world|map|city|village|town|savar|terrain|procedural|regenerate|gis|osm|road|building)\b/i,
    symptom: 'Regenerating procedural world/terrain wipes manual level-design tweaks.',
    rootCause: 'Generator destroys the entire scene root instead of isolating generated vs manual objects.',
    prevent: 'Keep generated objects under DROPs_World and preserve manual user edits under DROPs_Manual.',
    verify: 'Re-run generator and assert DROPs_Manual children remain intact.',
    confidence: 'high',
  },
  {
    id: 'build_verify',
    triggers: /\b(build|standalone|exe|executable|release|ship|package|player)\b/i,
    symptom: 'Game works in Editor Play Mode but standalone .exe fails or was never tested.',
    rootCause: 'Editor-only APIs outside #if UNITY_EDITOR, missing scenes in BuildSettings, or unlaunched output.',
    prevent: 'Guard UnityEditor references with #if UNITY_EDITOR, register scenes in EditorBuildSettings, and launch-test the built .exe.',
    verify: 'Run BuildPipeline.BuildPlayer and verify process starts without immediate crash/exceptions.',
    confidence: 'high',
  },
];

/** Retrieve at most `maxItems` relevant engineering rules for the current context. */
function retrieveGameKnowledge({ text = '', code = '', files = [], unityFacts = null, maxItems = 4 } = {}) {
  const haystack = `${text}\n${code}\n${(files || []).join(' ')}`;
  if (!haystack.trim()) return [];
  const hits = [];
  for (const entry of GAME_KB) {
    if (entry.triggers.test(haystack)) hits.push(entry);
    if (hits.length >= maxItems) break;
  }
  return hits;
}

/** Format retrieved knowledge compactly for injection into model context. */
function formatKnowledgeNote(items) {
  if (!items?.length) return '';
  return `[DROPs game engineering]\n${items.map((x) => `- ${x.id}: ${x.prevent} (Verify: ${x.verify})`).join('\n')}`;
}

/** Static preflight checks on Unity C# code before/when writing or executing it. */
function preflightUnityCode(code, unityFacts = null) {
  const src = String(code || '');
  if (!src.trim()) return [];
  const warnings = [];
  const urp = /Universal/.test(unityFacts?.pipeline || '');
  const hd = /HD/.test(unityFacts?.pipeline || '');

  if ((urp || hd) && /Shader\.Find\s*\(\s*["']Standard["']\s*\)/.test(src)) {
    warnings.push(`Pink shader risk: Shader.Find("Standard") fails in ${urp ? 'URP' : 'HDRP'}. Use "${urp ? 'Universal Render Pipeline/Lit' : 'HDRP/Lit'}".`);
  }
  const updateBody = /(?:void|private|public)?\s*(?:Fixed)?Update\s*\([^)]*\)\s*\{([\s\S]{0,1800})/.exec(src)?.[1] || '';
  if (updateBody) {
    if (/\bInstantiate\s*\(/.test(updateBody)) {
      warnings.push('Performance risk: Instantiate() inside Update/FixedUpdate causes GC spikes. Use DropsObjectPool.');
    }
    if (/\b(?:Camera\.main|GetComponent\s*<|FindObjectOfType|FindFirstObjectByType)\b/.test(updateBody)) {
      warnings.push('Performance risk: Camera.main / GetComponent / Find* inside Update/FixedUpdate. Cache references in Awake()/Start().');
    }
  }
  if (/(?:WriteAllBytes|CopyFile|File\.Write)/.test(src) && /(?:AssetDatabase\.LoadAsset|PrefabUtility\.Instantiate)/.test(src)
    && !/AssetDatabase\.Refresh/.test(src)) {
    warnings.push('Async import risk: Loading/instantiating newly written assets without AssetDatabase.Refresh() can leave pink/missing materials.');
  }
  if (/metallic["']?\s*[,:=]\s*1(?:\.0)?\b/i.test(src) && /0\.0[0-3]/.test(src)) {
    warnings.push('Dark chrome risk: metallic=1 with very dark albedo (<0.04) renders pitch black without a ReflectionProbe and >=0.08 albedo.');
  }
  return warnings;
}

/** Detect missing architectural systems implied by a game prompt. */
function detectMissingGameSystems(prompt, existingFiles = []) {
  const p = String(prompt || '');
  const files = (existingFiles || []).map((f) => String(f).toLowerCase()).join('\n');
  const missing = [];
  if (/\b(open.?world|rpg|currency|taka|money|inventory|mission|quest|save)\b/i.test(p) && !/save/.test(files)) {
    missing.push('persistence (DropsSaveSystem)');
  }
  if (/\b(npc|dialogue)\b/i.test(p) && /\b(vehicle|car|rickshaw|bike|drive)\b/i.test(p) && !/interaction/.test(files)) {
    missing.push('interaction priority (DropsInteractionManager)');
  }
  if (/\b(audio|sound|sfx|music)\b/i.test(p) && !/audio/.test(files)) {
    missing.push('audio wiring (AudioListener + AudioSource)');
  }
  return missing;
}

/** @type {Array<{ id: string, triggers: RegExp, pipelines: string[], cost: string, prevent: string, verify: string }>} */
const GRAPHICS_KB = [
  {
    id: 'gpu_instancing',
    triggers: /\b(grass|tree|vegetation|forest|crowd|prop|scatter|instance|instancing|draw call|batch|lod|cull|streaming)\b/i,
    pipelines: ['Unity', 'URP', 'HDRP', 'Three.js'],
    cost: 'low (saves draw calls)',
    prevent: 'Use Graphics.DrawMeshInstanced / Material.enableInstancing + LODGroup in Unity, or THREE.InstancedMesh in Three.js; vary yaw/scale with seeded PRNG and never mix Three.js APIs into Unity.',
    verify: 'Measure active renderers and FPS before and after scattering.',
  },
  {
    id: 'pbr_materials',
    triggers: /\b(pbr|material|texture|albedo|roughness|smoothness|metallic|normal|ao|plastic|chrome|tiling|stretch|realistic|aaa)\b/i,
    pipelines: ['Unity', 'URP', 'HDRP', 'Three.js', 'Blender'],
    cost: 'low',
    prevent: 'Use sRGB for albedo/emissive and linear (non-color) for roughness/normal/AO; vary roughness per surface (never one preset for all), keep metallic albedo >= 0.08, and match UV/world scale.',
    verify: 'Inspect metallic/smoothness contrast and confirm 0 pink/missing shaders.',
  },
  {
    id: 'reflection_strategy',
    triggers: /\b(reflection|probe|cubemap|planar|ssr|wet|puddle|chrome|glass|water|night|driving|car)\b/i,
    pipelines: ['Unity', 'URP', 'HDRP', 'Three.js'],
    cost: 'medium (high if realtime every frame)',
    prevent: 'Use baked/OnAwake ReflectionProbes by default; reserve SSR/Planar reflections for desktop/high-end wet roads or water, and avoid >1 EveryFrame realtime probe.',
    verify: 'Check ReflectionProbe count >= 1 for metallic scenes and <= 1 realtime probe.',
  },
  {
    id: 'emissive_bloom',
    triggers: /\b(emissive|emission|bloom|neon|headlight|taillight|glow|hdr|night|cyber|sign)\b/i,
    pipelines: ['Unity', 'URP', 'HDRP', 'Three.js'],
    cost: 'low-medium',
    prevent: 'Drive bloom with HDR emission (>1.0) and bloom threshold >= 1.0 + ACES tonemapping so headlights/neon glow without washing out white walls or UI; use real Lights only where scene illumination is needed.',
    verify: 'Check screenshot for readable text/highlights without blown-out white clipping.',
  },
  {
    id: 'volumetric_atmosphere',
    triggers: /\b(fog|volumetric|god.?ray|light shaft|atmosphere|sky|weather|rain|mist|dust|indoor|outdoor|immersive)\b/i,
    pipelines: ['Unity', 'URP', 'HDRP', 'Three.js'],
    cost: 'low (exp fog) to high (volumetric)',
    prevent: 'Use ExponentialSquared height/distance fog + light cookies/additive shaft cards on Built-in/URP/mobile; reserve true Volumetric Fog for HDRP/high-end desktop.',
    verify: 'Verify RenderSettings.fog is enabled with depth separation and FPS stays within budget.',
  },
  {
    id: 'color_grading_cine',
    triggers: /\b(cinematic|color.?grad|tone.?map|aces|exposure|contrast|lut|vignette|dof|depth of field|motion blur|realistic)\b/i,
    pipelines: ['Unity', 'URP', 'HDRP', 'Blender'],
    cost: 'low (ACES) to medium (DOF)',
    prevent: 'Use ACES tonemapping + balanced exposure and subtle vignette (<=0.2); preserve natural cultural/environmental colors instead of forcing teal-and-orange.',
    verify: 'Compare before/after screenshots for natural shadow/highlight detail.',
  },
];

const GRAPHICS_INTENT_RE = /\b(realistic|realism|cinematic|aaa|improve(?: the)? graphics|better graphics|immersive|photoreal\w*|look(?:s)? (?:flat|plastic|cheap|professional)|lighting|atmosphere|post.?processing)\b/i;

/** Translate vague graphics/realism requests into adaptive pipeline + quality guidance. */
function detectGraphicsIntent(prompt, { unityFacts = null, target = 'desktop' } = {}) {
  const p = String(prompt || '');
  if (!GRAPHICS_INTENT_RE.test(p)) return null;
  const hw = /\b(mobile|android|ios|low.?end|phone)\b/i.test(p) ? 'mobile'
    : /\b(high.?end|ultra|cinematic|4k|rtx)\b/i.test(p) ? 'high'
    : target;
  const pipe = unityFacts?.pipeline
    ? (/Universal/.test(unityFacts.pipeline) ? 'URP' : /HD/.test(unityFacts.pipeline) ? 'HDRP' : 'Built-in')
    : (/\bthree\.?js|webgl\b/i.test(p) ? 'Three.js' : /\bblender|eevee|cycles\b/i.test(p) ? 'Blender' : 'Unity');
  const budget = hw === 'mobile'
    ? 'shadowDist<=40m, baked ReflectionProbe, Exp2 fog, no SSR/volumetrics, LODs + instancing'
    : hw === 'high'
    ? 'shadowDist 120m, ACES + Bloom(threshold>=1.05), ReflectionProbe + SSR/Volumetric if HDRP/URP'
    : 'shadowDist 85m, soft shadows, OnAwake ReflectionProbe, Exp2 fog, ACES + subtle Bloom/Vignette';
  const kb = retrieveGraphicsKnowledge({ text: p, maxItems: 4 });
  return {
    hardware: hw,
    pipeline: pipe,
    budget,
    kb,
    note: `[DROPs graphics plan (${pipe}, ${hw})]\n1. Baseline first: capture screenshot + measure FPS/renderers/colliders before editing.\n2. Budget: ${budget}.\n3. Apply one controlled improvement at a time, then re-capture and compare FPS + look.\n${kb.map((k) => `- ${k.id}: ${k.prevent}`).join('\n')}`,
  };
}

/** Retrieve relevant graphics engineering rules for a prompt/code context. */
function retrieveGraphicsKnowledge({ text = '', maxItems = 4 } = {}) {
  const t = String(text || '');
  if (!t.trim()) return [];
  const hits = [];
  for (const g of GRAPHICS_KB) {
    if (g.triggers.test(t)) hits.push(g);
    if (hits.length >= maxItems) break;
  }
  return hits;
}

/** Deterministically identify scene visual & performance deficiencies from Unity playtest telemetry. */
function inspectSceneDeficiencies(play, _unityFacts = null) {
  if (!play) return [];
  const issues = [];
  if (play.light === 'none') issues.push('flat/unlit scene: no Directional Light found');
  if (play.shadows === 0) issues.push('missing shadows: QualitySettings shadows are disabled');
  if (play.fog === 0) issues.push('missing atmospheric depth: RenderSettings.fog is off');
  if (play.pink > 0) issues.push(`${play.pink} pink/missing shader material(s)`);
  if (play.metals > 0 && play.probe === 0) issues.push(`${play.metals} metallic material(s) with 0 ReflectionProbes (plastic/dark chrome risk)`);
  if ((play.probeRt || 0) > 1) issues.push(`${play.probeRt} realtime ReflectionProbes active (high GPU cost; prefer 1 or baked)`);
  if (play.perf && play.perf.fps > 0 && play.perf.fps < 30) issues.push(`low framerate (~${play.perf.fps} FPS with ${play.perf.rends} renderers): add LODs, instancing, or pooling`);
  if (play.audio === 'none') issues.push('missing AudioListener in scene');
  return issues;
}

module.exports = {
  GAME_KB,
  GRAPHICS_KB,
  retrieveGameKnowledge,
  retrieveGraphicsKnowledge,
  formatKnowledgeNote,
  preflightUnityCode,
  detectMissingGameSystems,
  detectGraphicsIntent,
  inspectSceneDeficiencies,
};
