// C# that DROPs' Blender kit (kit.unity) puts into a Unity project: it builds the Unity scene from what the kit wrote.
// An .fbx alone arrives without its materials, sky and light, and with every blade of grass as a mesh of its own.
module.exports = String.raw`// Written by DROPs. Builds the scene that kit.unity exported from Blender: menu DROPs > Build scenes, or -executeMethod DropsScene.BuildAll.
using System; using System.Collections.Generic; using System.IO; using System.Linq;
using UnityEditor; using UnityEditor.SceneManagement; using UnityEngine; using UnityEngine.Rendering;
public static class DropsScene
{
    [Serializable] public class Mat { public string n, colour, normal, mask; public float[] tint; public float tile, metal, smooth; public bool cut; }
    [Serializable] public class Obj { public string n, mesh, group, part; public string[] mats; public float[] m; public bool solid; }
    [Serializable] public class Data { public string name, sky, fbx; public Mat[] mats; public Obj[] objs; public float[] eye, look, up, sun, sunColour; public float fov, sunPower, skyPower, skyTurn; public int lod; }
    [MenuItem("DROPs/Build scenes")]
    public static void BuildAll()
    {
        foreach (var f in Directory.GetFiles("Assets", "*.drops.json", SearchOption.AllDirectories)) Build(f.Replace('\\', '/'));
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
        Set("m_ShadowDistance", q => q.floatValue = 90); Set("m_ShadowCascadeCount", q => q.intValue = 4); Set("m_MainLightShadowmapResolution", q => q.intValue = 4096); Set("m_SoftShadowsSupported", q => q.boolValue = true); Set("m_MSAA", q => q.intValue = 4); o.ApplyModifiedPropertiesWithoutUndo();
        AssetDatabase.CreateAsset(asset, "Assets/Settings/Pipeline.asset"); GraphicsSettings.defaultRenderPipeline = asset; for (int i = 0; i < QualitySettings.names.Length; i++) { QualitySettings.SetQualityLevel(i, false); QualitySettings.renderPipeline = asset; } PlayerSettings.colorSpace = ColorSpace.Linear; AssetDatabase.SaveAssets();
    }
    public static void Build(string json)
    {
        Pipeline();
        var d = JsonUtility.FromJson<Data>(File.ReadAllText(json)); var dir = Path.GetDirectoryName(json).Replace('\\', '/');
        var fi = (ModelImporter)AssetImporter.GetAtPath(dir + "/" + d.fbx); fi.materialImportMode = ModelImporterMaterialImportMode.None; fi.importAnimation = false; fi.importCameras = false; fi.importLights = false; fi.isReadable = true; fi.importNormals = ModelImporterNormals.Import; fi.SaveAndReimport();
        var meshes = new Dictionary<string, Mesh>();
        foreach (var mf in AssetDatabase.LoadAssetAtPath<GameObject>(dir + "/" + d.fbx).GetComponentsInChildren<MeshFilter>(true)) meshes[mf.name] = mf.sharedMesh;
        bool urp = GraphicsSettings.defaultRenderPipeline != null; var shader = Shader.Find(urp ? "Universal Render Pipeline/Lit" : "Standard"); var mats = new Dictionary<string, Material>(); Directory.CreateDirectory(dir + "/Materials"); AssetDatabase.Refresh();
        foreach (var x in d.mats)
        {
            var path = dir + "/Materials/" + string.Concat(x.n.Split(Path.GetInvalidFileNameChars())) + ".mat"; var m = AssetDatabase.LoadAssetAtPath<Material>(path); if (m == null) { m = new Material(shader); AssetDatabase.CreateAsset(m, path); }
            m.shader = shader; m.enableInstancing = true; var main = urp ? "_BaseMap" : "_MainTex"; var tint = new Color(x.tint[0], x.tint[1], x.tint[2], 1).gamma; m.SetColor(urp ? "_BaseColor" : "_Color", tint);
            m.SetTexture(main, Tex(x.colour, false, true)); m.SetTextureScale(main, Vector2.one * x.tile); var nor = Tex(x.normal, true, false); if (nor) { m.SetTexture("_BumpMap", nor); m.EnableKeyword("_NORMALMAP"); }
            var mask = Tex(x.mask, false, false); m.SetFloat("_Metallic", x.metal); m.SetFloat(urp ? "_Smoothness" : "_Glossiness", x.smooth);
            if (mask) { m.SetTexture("_MetallicGlossMap", mask); m.EnableKeyword(urp ? "_METALLICSPECGLOSSMAP" : "_METALLICGLOSSMAP"); if (urp) m.SetFloat("_Smoothness", 1); else m.SetFloat("_GlossMapScale", 1); m.SetTexture("_OcclusionMap", mask); m.EnableKeyword("_OCCLUSIONMAP"); }
            if (x.cut) { m.SetFloat(urp ? "_AlphaClip" : "_Mode", 1); m.SetFloat("_Cutoff", 0.35f); m.EnableKeyword("_ALPHATEST_ON"); m.renderQueue = (int)RenderQueue.AlphaTest; }
            m.SetFloat("_Cull", x.cut || x.n.Contains("Blades") || x.n.Contains("leaf") || x.n.Contains("Thatch") ? 0 : 2); m.doubleSidedGI = true; EditorUtility.SetDirty(m); mats[x.n] = m;
        }
        var scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single); var groups = new Dictionary<string, Transform>(); var parts = new Dictionary<string, Transform>(); int missing = 0;
        Transform Group(string n) { Transform t; if (!groups.TryGetValue(n, out t)) { t = new GameObject(n).transform; groups[n] = t; } return t; }
        foreach (var o in d.objs)
        {
            Mesh mesh; if (!meshes.TryGetValue(o.mesh, out mesh)) { missing++; continue; }
            var m = Matrix4x4.identity; for (int i = 0; i < 16; i++) m[i / 4, i % 4] = o.m[i];
            var parent = Group(o.group); Transform p = null;
            if (!string.IsNullOrEmpty(o.part) && !parts.TryGetValue(o.part, out p)) { p = new GameObject(o.part).transform; p.SetParent(parent, false); p.position = m.GetColumn(3); parts[o.part] = p; }
            var g = new GameObject(o.n); g.transform.SetParent(p ? p : parent, false); g.transform.SetPositionAndRotation(m.GetColumn(3), m.rotation); g.transform.localScale = m.lossyScale;
            g.AddComponent<MeshFilter>().sharedMesh = mesh; var r = g.AddComponent<MeshRenderer>(); r.sharedMaterials = o.mats.Select(q => mats.ContainsKey(q) ? mats[q] : null).ToArray();
            if (o.solid) { var c = g.AddComponent<MeshCollider>(); c.sharedMesh = mesh; GameObjectUtility.SetStaticEditorFlags(g, StaticEditorFlags.BatchingStatic | StaticEditorFlags.OccludeeStatic | StaticEditorFlags.OccluderStatic); }
            else if (mesh.bounds.size.magnitude * g.transform.localScale.x < 2.5f) { var l = g.AddComponent<LODGroup>(); l.SetLODs(new[] { new LOD(0.012f, new Renderer[] { r }) }); l.RecalculateBounds(); }
        }
        var sun = new GameObject("Sun").AddComponent<Light>(); sun.type = LightType.Directional; sun.transform.rotation = Quaternion.LookRotation(-V(d.sun)); sun.color = new Color(d.sunColour[0], d.sunColour[1], d.sunColour[2]); sun.intensity = d.sunPower; sun.shadows = LightShadows.Soft; sun.shadowStrength = 0.92f; RenderSettings.sun = sun;
        if (!string.IsNullOrEmpty(d.sky))
        {
            var si = AssetImporter.GetAtPath(d.sky) as TextureImporter; if (si != null) { si.maxTextureSize = 4096; si.mipmapEnabled = false; si.wrapMode = TextureWrapMode.Repeat; si.SaveAndReimport(); }
            var sm = new Material(Shader.Find("Skybox/Panoramic")); sm.SetTexture("_MainTex", AssetDatabase.LoadAssetAtPath<Texture>(d.sky)); sm.SetFloat("_Exposure", d.skyPower); sm.SetFloat("_Rotation", d.skyTurn); AssetDatabase.CreateAsset(sm, dir + "/Materials/Sky.mat"); RenderSettings.skybox = sm;
        }
        RenderSettings.ambientMode = AmbientMode.Skybox; RenderSettings.fog = true; RenderSettings.fogMode = FogMode.ExponentialSquared; RenderSettings.fogDensity = 0.006f; RenderSettings.fogColor = new Color(0.78f, 0.74f, 0.68f);
        var cam = new GameObject("Main Camera").AddComponent<Camera>(); cam.tag = "MainCamera"; cam.transform.SetPositionAndRotation(V(d.eye), Quaternion.LookRotation(V(d.look), V(d.up))); cam.fieldOfView = d.fov; cam.nearClipPlane = 0.05f; cam.farClipPlane = 1200; cam.allowHDR = true; cam.gameObject.AddComponent<AudioListener>();
        QualitySettings.shadowDistance = 90; DynamicGI.UpdateEnvironment();
        Directory.CreateDirectory("Assets/Scenes"); var to = "Assets/Scenes/" + d.name + ".unity"; EditorSceneManager.SaveScene(scene, to);
        if (!EditorBuildSettings.scenes.Any(s => s.path == to)) EditorBuildSettings.scenes = new[] { new EditorBuildSettingsScene(to, true) }.Concat(EditorBuildSettings.scenes).ToArray();
        AssetDatabase.SaveAssets(); Debug.Log("DROPS_SCENE " + to + ": " + (d.objs.Length - missing) + " objects, " + meshes.Count + " meshes, " + mats.Count + " materials, " + missing + " without mesh");
        Picture(cam, "Art/" + d.name + "-unity.png", 1920, 1080);
    }
    public static void Picture(Camera cam, string path, int w, int h)
    {
        var rt = new RenderTexture(w, h, 24, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB) { antiAliasing = 4 }; cam.targetTexture = rt; cam.Render(); cam.Render(); RenderTexture.active = rt;
        var t = new Texture2D(w, h, TextureFormat.RGB24, false); t.ReadPixels(new Rect(0, 0, w, h), 0, 0); t.Apply(); cam.targetTexture = null; RenderTexture.active = null;
        Directory.CreateDirectory(Path.GetDirectoryName(path)); File.WriteAllBytes(path, t.EncodeToPNG()); Debug.Log("DROPS_PICTURE " + Path.GetFullPath(path));
    }
}
`;
