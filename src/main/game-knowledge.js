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

module.exports = {
  GAME_KB,
  retrieveGameKnowledge,
  formatKnowledgeNote,
  preflightUnityCode,
  detectMissingGameSystems,
};
