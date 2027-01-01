// C# that DROPs' Blender kit (kit.unity) puts into a Unity project: it builds the Unity scene from what the kit wrote.
// An .fbx alone arrives without its materials, sky and light, and with every blade of grass as a mesh of its own.
module.exports = String.raw`// Written by DROPs. Builds the scene that kit.unity exported from Blender: menu DROPs > Build scenes, or -executeMethod DropsScene.BuildAll.
using System; using System.Collections.Generic; using System.IO; using System.Linq;
using UnityEditor; using UnityEditor.SceneManagement; using UnityEngine; using UnityEngine.Rendering;
public static class DropsScene
{
    [Serializable] public class Mat { public string n, colour, normal, mask; public float[] tint; public float tile, metal, smooth; public bool cut; }
    [Serializable] public class Obj { public string n, mesh, group, part, rig; public string[] mats; public float[] m; public bool solid; }
    [Serializable] public class Rig { public string n, kind; public float[] m, path; public float height, stride; public bool load, pecking; }
    [Serializable] public class Data { public string name, sky, fbx; public Rig[] rigs; public Mat[] mats; public Obj[] objs; public float[] eye, look, up, sun, sunColour; public float fov, sunPower, skyPower, skyTurn; public int lod; }
    [MenuItem("DROPs/Build scenes")]
    public static void BuildAll()
    {
        foreach (var f in Directory.GetFiles("Assets", "*.drops.json", SearchOption.AllDirectories)) Build(f.Replace('\\', '/'));
    }
    // Builds, then plays the scene for some seconds: does the player walk, do people and hens move, does anything throw, how fast is it. The answer is in Art/NAME-play.txt.
    [MenuItem("DROPs/Build and try scenes")]
    public static void BuildAndTry()
    {
        try
        {
            BuildAll(); var n = EditorSceneManager.GetActiveScene().name; if (string.IsNullOrEmpty(n)) throw new Exception("no *.drops.json under Assets");
            File.Delete("Art/" + n + "-play.txt"); SessionState.SetString("drops_try", n); SessionState.SetFloat("drops_since", (float)EditorApplication.timeSinceStartup); EditorApplication.update += Trial; EditorApplication.isPlaying = true;
        }
        catch (Exception e) { Debug.LogException(e); if (Application.isBatchMode) EditorApplication.Exit(1); }
    }
    [InitializeOnLoadMethod] static void Again() { if (SessionState.GetString("drops_try", "") != "") { EditorApplication.update -= Trial; EditorApplication.update += Trial; } }
    static readonly List<string> bad = new List<string>(); static readonly System.Diagnostics.Stopwatch watch = new System.Diagnostics.Stopwatch(); static int frames, last = -1; static double spent, own; static Vector3 from; static RenderTexture see; static Dictionary<Transform, Vector3> was;
    static void Hear(string m, string st, LogType t) { if (t != LogType.Log && t != LogType.Warning && (st + m).Contains("Assets/") && bad.Count < 8 && !bad.Contains(m.Split('\n')[0])) bad.Add(m.Split('\n')[0]); }
    static void Trial()
    {
        var n = SessionState.GetString("drops_try", ""); if (n == "") { EditorApplication.update -= Trial; return; }
        if (!Application.isPlaying) { if (EditorApplication.timeSinceStartup - SessionState.GetFloat("drops_since", 0) > 180) End(n, "play mode did not start; the console says why"); return; }
        if (Time.frameCount == last) return; last = Time.frameCount; var cam = Camera.main; var player = UnityEngine.Object.FindAnyObjectByType<DropsPlayer>();
        if (was == null)
        {
            Application.logMessageReceived += Hear; Time.captureDeltaTime = 1f / 30; was = new Dictionary<Transform, Vector3>(); if (player) from = player.transform.position; see = new RenderTexture(1920, 1080, 24);
            foreach (var w in UnityEngine.Object.FindObjectsByType<DropsWalker>(FindObjectsSortMode.None)) was[w.transform] = w.transform.position;
            return;
        }
        frames++; DropsPlayer.Push = frames < 90 ? Vector2.up : Vector2.zero;
        if (cam && frames > 30)
        {
            // Reading one point back makes the graphics card finish, so the time is that of the whole picture.
            watch.Restart(); cam.targetTexture = see; cam.Render(); own += watch.Elapsed.TotalMilliseconds; RenderTexture.active = see; var t = new Texture2D(1, 1); t.ReadPixels(new Rect(0, 0, 1, 1), 0, 0); RenderTexture.active = null; cam.targetTexture = null; UnityEngine.Object.Destroy(t); spent += watch.Elapsed.TotalMilliseconds;
        }
        if (frames < 210) return;
        var said = new List<string>(); var hens = UnityEngine.Object.FindObjectsByType<DropsHen>(FindObjectsSortMode.None);
        if (player) { var d = player.transform.position - from; var high = d.y; d.y = 0; said.Add(d.magnitude > 1 && high > -3 ? "player: walked " + d.magnitude.ToString("0.0") + " m and stands on the ground" : "player: WRONG, " + (high <= -3 ? "fell " + (-high).ToString("0.0") + " m through the ground" : "came only " + d.magnitude.ToString("0.0") + " m far, something blocks the start")); }
        else said.Add("player: none, there is no ground below the camera");
        var slide = was.Keys.Select(q => q.GetComponent<DropsWalker>()).Where(w => w.Walked > 1).Select(w => w.Slid / w.Walked).DefaultIfEmpty(0).Max();
        if (was.Count > 0) said.Add("people: " + was.Count(w => w.Key.GetComponent<DropsWalker>().stride < 0.05f || w.Key.GetComponent<DropsWalker>().Walked > 1) + " of " + was.Count + " walk or stand as they should" + (slide > 0.2f ? ", WRONG: feet slide over the ground" : ""));
        if (hens.Length > 0) said.Add("hens: " + hens.Count(h => h.Pecks > 0) + " of " + hens.Length + " pecked");
        said.Add("speed: " + (1000 * (frames - 30) / spent).ToString("0") + " pictures a second at 1920 x 1080, on this computer (drawing only; one picture: processor " + (own / (frames - 30)).ToString("0") + " ms, graphics card " + ((spent - own) / (frames - 30)).ToString("0") + " ms" + (spent - own > 4 * own && spent > 40 * (frames - 30) ? "; if the card is a good one, see whether the computer holds it back: power plan, charger, quiet mode" : "") + ")");
        if (cam) Picture(cam, "Art/" + n + "-play.png", 1920, 1080);
        End(n, string.Join("\n", said));
    }
    static void End(string n, string said)
    {
        Application.logMessageReceived -= Hear; EditorApplication.update -= Trial; SessionState.EraseString("drops_try"); DropsPlayer.Push = Vector2.zero; Time.captureDeltaTime = 0;
        said += "\n" + (bad.Count == 0 ? "errors: none" : "errors: " + string.Join(" | ", bad)); Directory.CreateDirectory("Art"); File.WriteAllText("Art/" + n + "-play.txt", said); Debug.Log("DROPS_TRY " + said);
        if (Application.isBatchMode) EditorApplication.Exit(said.Contains("WRONG") || said.Contains("did not start") || bad.Count > 0 ? 1 : 0); else EditorApplication.isPlaying = false;
    }
    // Leaves and grass in the wind: this project's own Lit shader, with its points moved. Made from the installed one, so it fits every version.
    static Shader Wind()
    {
        const string to = "Assets/DropsWorld/DropsWind.shader", lit = "Packages/com.unity.render-pipelines.universal/Shaders/Lit.shader"; if (!File.Exists(Path.GetFullPath(lit))) return null;
        var text = File.ReadAllText(Path.GetFullPath(lit)).Replace("Shader \"Universal Render Pipeline/Lit\"", "Shader \"DROPs/Wind\"");
        text = System.Text.RegularExpressions.Regex.Replace(text, @"HLSLPROGRAM[\s\S]*?ENDHLSL", pass =>
        {
            var v = System.Text.RegularExpressions.Regex.Match(pass.Value, @"#pragma vertex (LitPassVertex|ShadowPassVertex|DepthOnlyVertex|DepthNormalsVertex|LitGBufferPassVertex)\b"); if (!v.Success) return pass.Value;
            var f = v.Groups[1].Value == "DepthOnlyVertex" ? "position" : "positionOS";
            // _Parallax is a number every Lit material has and that nothing uses without a height map: here it is the strength of the wind. A new one would cost the fast drawing of many like things.
            return pass.Value.Replace(v.Value, "#pragma vertex DropsVertex").Replace("ENDHLSL", @"
            Varyings DropsVertex(Attributes input)
            {
                UNITY_SETUP_INSTANCE_ID(input);
                float3 w = TransformObjectToWorld(input." + f + @".xyz); float3 o = TransformObjectToWorld(float3(0, 0, 0)); float h = clamp(w.y - o.y, 0, 3);
                float gust = sin(_Time.y * 1.3 + w.x * 0.35 + w.z * 0.25) + 0.45 * sin(_Time.y * 3.1 + w.x * 1.3 - w.z * 0.9) + 0.2 * sin(_Time.y * 6.3 + w.x * 4.1 + w.z * 3.7);
                w += float3(0.8, -0.1, 0.6) * gust * _Parallax * h * sqrt(h); input." + f + @".xyz = TransformWorldToObject(w); return " + v.Groups[1].Value + @"(input);
            }
            ENDHLSL");
        });
        Directory.CreateDirectory("Assets/DropsWorld"); if (!File.Exists(to) || File.ReadAllText(to) != text) { File.WriteAllText(to, text); AssetDatabase.ImportAsset(to, ImportAssetOptions.ForceSynchronousImport); }
        var s = AssetDatabase.LoadAssetAtPath<Shader>(to); return s && !ShaderUtil.ShaderHasError(s) ? s : null;
    }
    static float Ease(float a, float b, float x) { x = Mathf.Clamp01((x - a) / (b - a)); return x * x * (3 - 2 * x); }
    static BoneWeight Two(int a, int b, float t) { return new BoneWeight { boneIndex0 = a, weight0 = 1 - t, boneIndex1 = b, weight1 = t }; }
    // Bones for a person or a hen of the kit: which part of which mesh follows which bone goes by its place and name.
    static void Alive(Rig rig, Transform root, List<MeshRenderer> skin, string dir)
    {
        bool man = rig.kind == "person"; float k = man ? rig.height / 1.75f : rig.height / 0.38f; var bones = new List<Transform>();
        Transform Bone(string n, Transform up, float x, float y, float z) { var t = new GameObject(n).transform; t.SetParent(root, false); t.localPosition = new Vector3(x, y, z) * k; if (up) t.SetParent(up, true); bones.Add(t); return t; }
        var body = man ? Bone("Body", null, 0, 0.92f, 0) : Bone("Body", null, 0, 0.14f, 0);
        if (man)
        {
            // 0 body, 1 thigh A, 2 shin A, 3 thigh B, 4 shin B, 5 arm A, 6 arm B, 7 foot A, 8 foot B, 9 forearm A, 10 forearm B. A is the leg that stands in front.
            var w = root.gameObject.AddComponent<DropsWalker>(); w.body = body; w.legA = Bone("LegA", body, -0.09f, 0.92f, 0); float F = rig.stride / 2, sway = F * 0.75f; w.shinA = Bone("ShinA", w.legA, -0.09f, 0.5f, F * 0.75f + 0.02f); w.legB = Bone("LegB", body, 0.09f, 0.92f, 0); w.shinB = Bone("ShinB", w.legB, 0.09f, 0.5f, 0.02f - F * 0.75f); w.armA = Bone("ArmA", body, 0.172f, 1.39f, 0); w.armB = Bone("ArmB", body, -0.172f, 1.39f, 0);
            w.footA = Bone("FootA", w.shinA, -0.09f, 0.09f, F); w.footB = Bone("FootB", w.shinB, 0.09f, 0.09f, -F - (F > 0 ? 0.08f : 0)); w.foreA = Bone("ForeA", w.armA, 0.228f, 1.13f, sway * 0.5f); w.foreB = Bone("ForeB", w.armB, -0.228f, 1.13f, -sway * 0.5f);
            w.height = rig.height; w.stride = rig.stride; w.load = rig.load; if (rig.path != null && rig.path.Length >= 6) w.path = Enumerable.Range(0, rig.path.Length / 3).Select(i => new Vector3(rig.path[i * 3], rig.path[i * 3 + 1], rig.path[i * 3 + 2])).ToArray();
        }
        else { var h = root.gameObject.AddComponent<DropsHen>(); h.body = body; h.neck = Bone("Neck", body, 0, 0.2f, 0.08f); h.legA = Bone("LegA", root, 0.035f, 0.13f, 0); h.legB = Bone("LegB", root, -0.035f, 0.13f, 0); h.pecking = rig.pecking; h.size = rig.height; }
        foreach (var r in skin)
        {
            var g = r.gameObject; var m = UnityEngine.Object.Instantiate(g.GetComponent<MeshFilter>().sharedMesh); m.name = g.name; var go = root.worldToLocalMatrix * g.transform.localToWorldMatrix; var n = g.name.Substring(rig.n.Length);
            m.boneWeights = m.vertices.Select(q =>
            {
                var v = go.MultiplyPoint3x4(q) / k;
                if (!man)
                {
                    if (n.StartsWith("_Legs")) return Two(v.x > 0 ? 2 : 3, 0, 0);
                    if (n != "") return Two(1, 0, 0);
                    return Two(0, 1, rig.pecking ? Ease(0.09f, 0.16f, v.z) : Ease(0.2f, 0.27f, v.y) * Ease(0.02f, 0.06f, v.z));
                }
                if (n.StartsWith("_Skin_R") || n == "" && v.x < 0 && v.y > 1.05f) return n != "" && !rig.load ? Two(10, 6, Ease(1.09f, 1.17f, v.y)) : Two(0, 6, n != "" ? 1 : Ease(0.13f, 0.165f, -v.x));
                if (n.StartsWith("_Skin_L") || n == "" && v.x > 0 && v.y > 1.05f) return n != "" ? Two(9, 5, Ease(1.09f, 1.17f, v.y)) : Two(0, 5, Ease(0.13f, 0.165f, v.x));
                if (n.StartsWith("_Shoes")) return Two(v.x < 0 ? 7 : 8, 0, 0);
                if (n != "_Trousers") return Two(0, 0, 0);
                int leg = v.x < 0 ? 1 : 3; return v.y > 0.62f ? Two(leg, 0, Mathf.Max(Ease(0.8f, 0.97f, v.y), 1 - Ease(0, 0.035f, Mathf.Abs(v.x)) * 0.999f)) : Two(leg + 1, leg, Ease(0.44f, 0.56f, v.y));
            }).ToArray();
            m.bindposes = bones.Select(b => b.worldToLocalMatrix * g.transform.localToWorldMatrix).ToArray();
            Directory.CreateDirectory(dir + "/Living"); AssetDatabase.CreateAsset(m, dir + "/Living/" + string.Concat(g.name.Split(Path.GetInvalidFileNameChars())) + ".asset"); var mats = r.sharedMaterials; var box = m.bounds; box.Expand(1);
            UnityEngine.Object.DestroyImmediate(r); UnityEngine.Object.DestroyImmediate(g.GetComponent<MeshFilter>()); var s = g.AddComponent<SkinnedMeshRenderer>(); s.sharedMesh = m; s.bones = bones.ToArray(); s.rootBone = null; s.sharedMaterials = mats; s.localBounds = box;
        }
        // On the layer that rays do not see: nobody turns round because of their own body.
        root.gameObject.layer = 2; var c = root.gameObject.AddComponent<CapsuleCollider>(); c.height = man ? rig.height : rig.height; c.radius = man ? 0.22f * k : 0.1f * k; c.center = Vector3.up * c.height / 2;
    }
    static Vector3 V(float[] a) { return new Vector3(a[0], a[1], a[2]); }
    static Texture2D Tex(string path, bool normal, bool srgb)
    {
        if (string.IsNullOrEmpty(path)) return null;
        var i = AssetImporter.GetAtPath(path) as TextureImporter; if (i == null) return null;
        var type = normal ? TextureImporterType.NormalMap : TextureImporterType.Default;
        if (i.textureType != type || i.sRGBTexture != srgb || i.anisoLevel != 8 || i.maxTextureSize != 2048) { i.textureType = type; i.sRGBTexture = srgb; i.anisoLevel = 8; i.maxTextureSize = 2048; i.mipMapsPreserveCoverage = srgb; i.SaveAndReimport(); }
        return AssetDatabase.LoadAssetAtPath<Texture2D>(path);
    }
    // A new project may have the URP package and no pipeline yet: then everything is pink. Found by name, so this file also compiles without URP.
    static void Pipeline()
    {
        if (GraphicsSettings.defaultRenderPipeline != null) return;
        var at = Type.GetType("UnityEngine.Rendering.Universal.UniversalRenderPipelineAsset, Unity.RenderPipelines.Universal.Runtime"); var rt = Type.GetType("UnityEngine.Rendering.Universal.UniversalRendererData, Unity.RenderPipelines.Universal.Runtime"); if (at == null || rt == null) return;
        Directory.CreateDirectory("Assets/Settings"); AssetDatabase.Refresh(); var data = ScriptableObject.CreateInstance(rt); AssetDatabase.CreateAsset(data, "Assets/Settings/Renderer.asset");
        var make = at.GetMethod("Create", new[] { Type.GetType("UnityEngine.Rendering.Universal.ScriptableRendererData, Unity.RenderPipelines.Universal.Runtime") }); var asset = (RenderPipelineAsset)make.Invoke(null, new object[] { data });
        var o = new SerializedObject(asset); void Set(string n, Action<SerializedProperty> f) { var q = o.FindProperty(n); if (q != null) f(q); }
        Set("m_ShadowDistance", q => q.floatValue = 60); Set("m_ShadowCascadeCount", q => q.intValue = 2); Set("m_MainLightShadowmapResolution", q => q.intValue = 4096); Set("m_SoftShadowsSupported", q => q.boolValue = true); Set("m_MSAA", q => q.intValue = 4); o.ApplyModifiedPropertiesWithoutUndo();
        AssetDatabase.CreateAsset(asset, "Assets/Settings/Pipeline.asset"); GraphicsSettings.defaultRenderPipeline = asset; for (int i = 0; i < QualitySettings.names.Length; i++) { QualitySettings.SetQualityLevel(i, false); QualitySettings.renderPipeline = asset; } PlayerSettings.colorSpace = ColorSpace.Linear; AssetDatabase.SaveAssets();
    }
    public static void Build(string json)
    {
        Pipeline();
        var d = JsonUtility.FromJson<Data>(File.ReadAllText(json)); var dir = Path.GetDirectoryName(json).Replace('\\', '/');
        var fi = (ModelImporter)AssetImporter.GetAtPath(dir + "/" + d.fbx); fi.materialImportMode = ModelImporterMaterialImportMode.None; fi.importAnimation = false; fi.importCameras = false; fi.importLights = false; fi.isReadable = true; fi.importNormals = ModelImporterNormals.Import; fi.SaveAndReimport();
        var meshes = new Dictionary<string, Mesh>();
        foreach (var mf in AssetDatabase.LoadAssetAtPath<GameObject>(dir + "/" + d.fbx).GetComponentsInChildren<MeshFilter>(true)) meshes[mf.name] = mf.sharedMesh;
        bool urp = GraphicsSettings.defaultRenderPipeline != null; var wind = urp ? Wind() : null; var shader = Shader.Find(urp ? "Universal Render Pipeline/Lit" : "Standard"); var mats = new Dictionary<string, Material>(); Directory.CreateDirectory(dir + "/Materials"); AssetDatabase.Refresh();
        foreach (var x in d.mats)
        {
            var path = dir + "/Materials/" + string.Concat(x.n.Split(Path.GetInvalidFileNameChars())) + ".mat"; var m = AssetDatabase.LoadAssetAtPath<Material>(path); if (m == null) { m = new Material(shader); AssetDatabase.CreateAsset(m, path); }
            m.shader = shader; m.enableInstancing = true; var main = urp ? "_BaseMap" : "_MainTex"; var tint = new Color(x.tint[0], x.tint[1], x.tint[2], 1).gamma; m.SetColor(urp ? "_BaseColor" : "_Color", tint);
            m.SetTexture(main, Tex(x.colour, false, true)); m.SetTextureScale(main, Vector2.one * x.tile); var nor = Tex(x.normal, true, false); if (nor) { m.SetTexture("_BumpMap", nor); m.EnableKeyword("_NORMALMAP"); }
            var mask = Tex(x.mask, false, false); m.SetFloat("_Metallic", x.metal); m.SetFloat(urp ? "_Smoothness" : "_Glossiness", x.smooth);
            if (mask) { m.SetTexture("_MetallicGlossMap", mask); m.EnableKeyword(urp ? "_METALLICSPECGLOSSMAP" : "_METALLICGLOSSMAP"); if (urp) m.SetFloat("_Smoothness", 1); else m.SetFloat("_GlossMapScale", 1); m.SetTexture("_OcclusionMap", mask); m.EnableKeyword("_OCCLUSIONMAP"); }
            if (x.cut) { m.SetFloat(urp ? "_AlphaClip" : "_Mode", 1); m.SetFloat("_Cutoff", 0.35f); m.EnableKeyword("_ALPHATEST_ON"); m.renderQueue = (int)RenderQueue.AlphaTest; }
            m.SetFloat("_Cull", x.cut || x.n.Contains("Blades") || x.n.Contains("leaf") || x.n.Contains("Thatch") ? 0 : 2); m.doubleSidedGI = true;
            bool blade = x.n.Contains("Blades"); if (wind && (x.cut || blade || x.n.IndexOf("leaf", StringComparison.OrdinalIgnoreCase) >= 0 || x.n == "Palm_dry")) { m.shader = wind; m.SetFloat("_Parallax", blade || x.cut ? 0.05f : 0.011f); m.SetFloat("_SpecularHighlights", 0); m.SetFloat("_EnvironmentReflections", 0); m.EnableKeyword("_SPECULARHIGHLIGHTS_OFF"); m.EnableKeyword("_ENVIRONMENTREFLECTIONS_OFF"); } // a leaf seen from its edge mirrored the sky and looked white
            EditorUtility.SetDirty(m); mats[x.n] = m;
        }
        var scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single); var groups = new Dictionary<string, Transform>(); var parts = new Dictionary<string, Transform>(); int missing = 0;
        Transform Group(string n) { Transform t; if (!groups.TryGetValue(n, out t)) { t = new GameObject(n).transform; groups[n] = t; } return t; }
        var rigs = (d.rigs ?? new Rig[0]).ToDictionary(x => x.n); var roots = new Dictionary<string, Transform>(); var skins = new Dictionary<string, List<MeshRenderer>>();
        foreach (var x in rigs.Values) { var w = Matrix4x4.identity; for (int i = 0; i < 16; i++) w[i / 4, i % 4] = x.m[i]; var t = new GameObject(x.n + " (alive)").transform; t.SetParent(Group("Living"), false); t.SetPositionAndRotation(w.GetColumn(3), w.rotation); roots[x.n] = t; skins[x.n] = new List<MeshRenderer>(); }
        foreach (var o in d.objs)
        {
            Mesh mesh; if (!meshes.TryGetValue(o.mesh, out mesh)) { missing++; continue; }
            var m = Matrix4x4.identity; for (int i = 0; i < 16; i++) m[i / 4, i % 4] = o.m[i];
            bool alive = !string.IsNullOrEmpty(o.rig) && roots.ContainsKey(o.rig); var parent = alive ? roots[o.rig] : Group(o.group); Transform p = null;
            if (!alive && !string.IsNullOrEmpty(o.part) && !parts.TryGetValue(o.part, out p)) { p = new GameObject(o.part).transform; p.SetParent(parent, false); p.position = m.GetColumn(3); parts[o.part] = p; }
            var g = new GameObject(o.n); g.transform.SetParent(p ? p : parent, false); g.transform.SetPositionAndRotation(m.GetColumn(3), m.rotation); g.transform.localScale = m.lossyScale;
            g.AddComponent<MeshFilter>().sharedMesh = mesh; var r = g.AddComponent<MeshRenderer>(); r.sharedMaterials = o.mats.Select(q => mats.ContainsKey(q) ? mats[q] : null).ToArray();
            if (alive) { skins[o.rig].Add(r); continue; }
            if (o.solid) { var c = g.AddComponent<MeshCollider>(); c.sharedMesh = mesh; if (!r.sharedMaterials.Any(q => q && q.shader == wind)) GameObjectUtility.SetStaticEditorFlags(g, StaticEditorFlags.BatchingStatic | StaticEditorFlags.OccludeeStatic | StaticEditorFlags.OccluderStatic); }
            else if (mesh.bounds.size.magnitude * g.transform.localScale.x < 2.5f) { var l = g.AddComponent<LODGroup>(); l.SetLODs(new[] { new LOD(0.012f, new Renderer[] { r }) }); l.RecalculateBounds(); }
        }
        foreach (var x in rigs.Values) if (skins[x.n].Count > 0) Alive(x, roots[x.n], skins[x.n], dir);
        var sun = new GameObject("Sun").AddComponent<Light>(); sun.type = LightType.Directional; sun.transform.rotation = Quaternion.LookRotation(-V(d.sun)); sun.color = new Color(d.sunColour[0], d.sunColour[1], d.sunColour[2]); sun.intensity = d.sunPower; sun.shadows = LightShadows.Soft; sun.shadowStrength = 0.92f; RenderSettings.sun = sun;
        if (!string.IsNullOrEmpty(d.sky))
        {
            var si = AssetImporter.GetAtPath(d.sky) as TextureImporter; if (si != null) { si.maxTextureSize = 4096; si.mipmapEnabled = false; si.wrapMode = TextureWrapMode.Repeat; si.SaveAndReimport(); }
            var sm = new Material(Shader.Find("Skybox/Panoramic")); sm.SetTexture("_MainTex", AssetDatabase.LoadAssetAtPath<Texture>(d.sky)); sm.SetFloat("_Exposure", Mathf.Pow(d.skyPower, 1 / 2.2f)); /* this shader takes its number as a colour: 0.5 came out as 0.21 */ sm.SetFloat("_Rotation", d.skyTurn); AssetDatabase.CreateAsset(sm, dir + "/Materials/Sky.mat"); RenderSettings.skybox = sm;
        }
        RenderSettings.ambientMode = AmbientMode.Skybox; RenderSettings.fog = true; RenderSettings.fogMode = FogMode.ExponentialSquared; RenderSettings.fogDensity = 0.003f; RenderSettings.fogColor = new Color(0.74f, 0.77f, 0.8f);
        var cam = new GameObject("Main Camera").AddComponent<Camera>(); cam.tag = "MainCamera"; cam.transform.SetPositionAndRotation(V(d.eye), Quaternion.LookRotation(V(d.look), V(d.up))); cam.fieldOfView = d.fov; cam.nearClipPlane = 0.05f; cam.farClipPlane = 1200; cam.allowHDR = true; cam.gameObject.AddComponent<AudioListener>();
        Soften(cam, dir);
        // A player stands where the picture is taken from, if there is ground below: then the scene can be walked through.
        Physics.SyncTransforms(); RaycastHit floor; var eye = cam.transform.position;
        if (Physics.Raycast(eye, Vector3.down, out floor, 60) && floor.normal.y > 0.6f)
        {
            var me = new GameObject("Player"); me.tag = "Player"; me.layer = 2; me.transform.SetPositionAndRotation(floor.point + Vector3.up * 0.05f, Quaternion.Euler(0, cam.transform.eulerAngles.y, 0)); var cc = me.AddComponent<CharacterController>(); cc.height = 1.75f; cc.radius = 0.28f; cc.center = Vector3.up * 0.9f; cc.stepOffset = 0.35f;
            cam.transform.SetParent(me.transform, true); me.AddComponent<DropsPlayer>().eye = cam.transform; if (floor.distance > 2.2f || floor.distance < 1.2f) cam.transform.localPosition = Vector3.up * 1.62f;
        }
        QualitySettings.shadowDistance = 60; DynamicGI.UpdateEnvironment();
        Directory.CreateDirectory("Assets/Scenes"); var to = "Assets/Scenes/" + d.name + ".unity"; EditorSceneManager.SaveScene(scene, to);
        if (!EditorBuildSettings.scenes.Any(s => s.path == to)) EditorBuildSettings.scenes = new[] { new EditorBuildSettingsScene(to, true) }.Concat(EditorBuildSettings.scenes).ToArray();
        AssetDatabase.SaveAssets(); Debug.Log("DROPS_SCENE " + to + ": " + (d.objs.Length - missing) + " objects, " + meshes.Count + " meshes, " + mats.Count + " materials, " + missing + " without mesh");
        cam.transform.position = eye; Picture(cam, "Art/" + d.name + "-unity.png", 1920, 1080); EditorSceneManager.OpenScene(to);
    }
    // Blender softens bright light in its pictures, Unity cuts it off at white: a sky as bright as in Blender burned out.
    static void Soften(Camera cam, string dir)
    {
        const string core = ", Unity.RenderPipelines.Core.Runtime", urp = ", Unity.RenderPipelines.Universal.Runtime";
        Type profile = Type.GetType("UnityEngine.Rendering.VolumeProfile" + core), volume = Type.GetType("UnityEngine.Rendering.Volume" + core), tones = Type.GetType("UnityEngine.Rendering.Universal.Tonemapping" + urp), extra = Type.GetType("UnityEngine.Rendering.Universal.UniversalAdditionalCameraData" + urp);
        if (profile == null || volume == null || tones == null || extra == null) return;
        // A renderer made by a script lacks the data for this, and then nothing happens, without a word.
        var made = AssetDatabase.LoadAssetAtPath<ScriptableObject>("Assets/Settings/Renderer.asset"); var ro = made ? new SerializedObject(made) : null; var pd = ro?.FindProperty("postProcessData");
        if (pd != null && !pd.objectReferenceValue) { pd.objectReferenceValue = AssetDatabase.LoadMainAssetAtPath("Packages/com.unity.render-pipelines.universal/Runtime/Data/PostProcessData.asset"); ro.ApplyModifiedPropertiesWithoutUndo(); }
        var own = AssetDatabase.LoadAssetAtPath<ScriptableObject>("Assets/Settings/Pipeline.asset"); if (own) { var po = new SerializedObject(own); var q = po.FindProperty("m_ColorGradingMode"); if (q != null) { q.intValue = 1; po.ApplyModifiedPropertiesWithoutUndo(); } }
        var p = ScriptableObject.CreateInstance(profile); AssetDatabase.CreateAsset(p, dir + "/Materials/Light.asset");
        var tone = (ScriptableObject)profile.GetMethod("Add", new[] { typeof(Type), typeof(bool) }).Invoke(p, new object[] { tones, true }); tone.name = "Tonemapping"; var mode = tones.GetField("mode").GetValue(tone); var value = mode.GetType().GetProperty("value"); value.SetValue(mode, Enum.Parse(value.PropertyType, Enum.IsDefined(value.PropertyType, "AgX") ? "AgX" : "Neutral")); AssetDatabase.AddObjectToAsset(tone, p);
        var v = new GameObject("Light and colour").AddComponent(volume); volume.GetProperty("isGlobal").SetValue(v, true); volume.GetField("sharedProfile").SetValue(v, p);
        var c = cam.GetComponent(extra); if (!c) c = cam.gameObject.AddComponent(extra); extra.GetProperty("renderPostProcessing").SetValue(c, true);
    }
    public static void Picture(Camera cam, string path, int w, int h)
    {
        var rt = new RenderTexture(w, h, 24, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB) { antiAliasing = 4 }; cam.targetTexture = rt; cam.Render(); cam.Render(); RenderTexture.active = rt;
        var t = new Texture2D(w, h, TextureFormat.RGB24, false); t.ReadPixels(new Rect(0, 0, w, h), 0, 0); t.Apply(); cam.targetTexture = null; RenderTexture.active = null;
        Directory.CreateDirectory(Path.GetDirectoryName(path)); File.WriteAllBytes(path, t.EncodeToPNG()); Debug.Log("DROPS_PICTURE " + Path.GetFullPath(path));
    }
}
`;
