// @ts-check
'use strict';

// Ready-to-use, production-grade Unity C# systems for AAA-style games (New Input System + Built-in/URP/HDRP compatible).
// Installed into Assets/Scripts/DROPsKit/ and Assets/Editor/ via the `unity_game_kit` tool.

const CONTROLLER_CS = `using UnityEngine;
using UnityEngine.InputSystem;

namespace DROPsKit
{
    [RequireComponent(typeof(CharacterController))]
    public class DropsThirdPersonController : MonoBehaviour
    {
        public float walkSpeed = 5.5f;
        public float sprintSpeed = 9.5f;
        public float rotationSmooth = 12f;
        public float jumpHeight = 1.6f;
        public float gravity = -20f;
        public float coyoteTime = 0.12f;
        public Transform cameraTransform;

        private CharacterController _cc;
        private Vector3 _velocity;
        private float _lastGroundedAt;

        private void Awake()
        {
            _cc = GetComponent<CharacterController>();
            if (cameraTransform == null && Camera.main != null) cameraTransform = Camera.main.transform;
        }

        private void Update()
        {
            var kb = Keyboard.current;
            Vector2 moveInput = Vector2.zero;
            bool sprint = false;
            bool jump = false;
            if (kb != null)
            {
                if (kb.wKey.isPressed || kb.upArrowKey.isPressed) moveInput.y += 1f;
                if (kb.sKey.isPressed || kb.downArrowKey.isPressed) moveInput.y -= 1f;
                if (kb.dKey.isPressed || kb.rightArrowKey.isPressed) moveInput.x += 1f;
                if (kb.aKey.isPressed || kb.leftArrowKey.isPressed) moveInput.x -= 1f;
                sprint = kb.leftShiftKey.isPressed;
                jump = kb.spaceKey.wasPressedThisFrame;
            }

            if (_cc.isGrounded)
            {
                _lastGroundedAt = Time.time;
                if (_velocity.y < 0f) _velocity.y = -2f;
            }

            Vector3 dir = new Vector3(moveInput.x, 0f, moveInput.y).normalized;
            if (dir.sqrMagnitude >= 0.01f)
            {
                float targetAngle = Mathf.Atan2(dir.x, dir.z) * Mathf.Rad2Deg + (cameraTransform != null ? cameraTransform.eulerAngles.y : 0f);
                Quaternion targetRot = Quaternion.Euler(0f, targetAngle, 0f);
                transform.rotation = Quaternion.Slerp(transform.rotation, targetRot, rotationSmooth * Time.deltaTime);
                Vector3 moveDir = targetRot * Vector3.forward;
                float speed = sprint ? sprintSpeed : walkSpeed;
                _cc.Move(moveDir * (speed * Time.deltaTime));
            }

            if (jump && Time.time - _lastGroundedAt <= coyoteTime)
            {
                _velocity.y = Mathf.Sqrt(jumpHeight * -2f * gravity);
            }

            _velocity.y += gravity * Time.deltaTime;
            _cc.Move(_velocity * Time.deltaTime);
        }
    }
}
`;

const CAMERA_CS = `using UnityEngine;
using UnityEngine.InputSystem;

namespace DROPsKit
{
    public class DropsOrbitCamera : MonoBehaviour
    {
        public Transform target;
        public Vector3 targetOffset = new Vector3(0f, 1.6f, 0f);
        public float distance = 5.5f;
        public float minDistance = 1.2f;
        public float sensitivity = 0.18f;
        public float minPitch = -30f;
        public float maxPitch = 65f;
        public LayerMask collisionMask = ~0;

        private float _yaw;
        private float _pitch = 18f;
        private float _shakeTime;
        private float _shakeIntensity;

        public void Shake(float intensity, float duration)
        {
            _shakeIntensity = Mathf.Max(_shakeIntensity, intensity);
            _shakeTime = Mathf.Max(_shakeTime, duration);
        }

        private void LateUpdate()
        {
            if (target == null) return;
            var mouse = Mouse.current;
            if (mouse != null && (mouse.rightButton.isPressed || Cursor.lockState == CursorLockMode.Locked))
            {
                Vector2 delta = mouse.delta.ReadValue();
                _yaw += delta.x * sensitivity;
                _pitch = Mathf.Clamp(_pitch - delta.y * sensitivity, minPitch, maxPitch);
            }

            Quaternion rot = Quaternion.Euler(_pitch, _yaw, 0f);
            Vector3 pivot = target.position + targetOffset;
            Vector3 desired = pivot - rot * Vector3.forward * distance;

            if (Physics.SphereCast(pivot, 0.25f, (desired - pivot).normalized, out RaycastHit hit, distance, collisionMask, QueryTriggerInteraction.Ignore))
            {
                desired = pivot + (desired - pivot).normalized * Mathf.Max(minDistance, hit.distance - 0.15f);
            }

            if (_shakeTime > 0f)
            {
                _shakeTime -= Time.deltaTime;
                desired += Random.insideUnitSphere * _shakeIntensity;
                if (_shakeTime <= 0f) _shakeIntensity = 0f;
            }

            transform.position = desired;
            transform.LookAt(pivot);
        }
    }
}
`;

const HEALTH_CS = `using UnityEngine;
using UnityEngine.Events;

namespace DROPsKit
{
    public class DropsHealthAndDamage : MonoBehaviour
    {
        public float maxHealth = 100f;
        public float invulnerableSeconds = 0.35f;
        public UnityEvent<float, float> onHealthChanged;
        public UnityEvent onDied;

        public float CurrentHealth { get; private set; }
        private float _invulnUntil;
        private Renderer[] _renderers;
        private Color[] _baseColors;

        private void Awake()
        {
            CurrentHealth = maxHealth;
            _renderers = GetComponentsInChildren<Renderer>();
            _baseColors = new Color[_renderers.Length];
            for (int i = 0; i < _renderers.Length; i++)
            {
                var mat = _renderers[i].sharedMaterial;
                _baseColors[i] = mat != null && mat.HasProperty("_BaseColor") ? mat.GetColor("_BaseColor") : (mat != null && mat.HasProperty("_Color") ? mat.color : Color.white);
            }
        }

        public void TakeDamage(float amount, Vector3 knockback = default)
        {
            if (CurrentHealth <= 0f || Time.time < _invulnUntil) return;
            _invulnUntil = Time.time + invulnerableSeconds;
            CurrentHealth = Mathf.Max(0f, CurrentHealth - Mathf.Abs(amount));
            onHealthChanged?.Invoke(CurrentHealth, maxHealth);
            if (knockback.sqrMagnitude > 0.001f && TryGetComponent<Rigidbody>(out var rb) && !rb.isKinematic)
            {
                rb.AddForce(knockback, ForceMode.Impulse);
            }
            Flash(Color.white);
            if (CurrentHealth <= 0f) onDied?.Invoke();
        }

        public void Heal(float amount)
        {
            if (CurrentHealth <= 0f) return;
            CurrentHealth = Mathf.Min(maxHealth, CurrentHealth + Mathf.Abs(amount));
            onHealthChanged?.Invoke(CurrentHealth, maxHealth);
        }

        private void Flash(Color c)
        {
            CancelInvoke(nameof(ResetFlash));
            foreach (var r in _renderers)
            {
                if (r == null) continue;
                var m = r.material;
                if (m.HasProperty("_BaseColor")) m.SetColor("_BaseColor", c);
                else if (m.HasProperty("_Color")) m.color = c;
            }
            Invoke(nameof(ResetFlash), 0.1f);
        }

        private void ResetFlash()
        {
            for (int i = 0; i < _renderers.Length; i++)
            {
                if (_renderers[i] == null) continue;
                var m = _renderers[i].material;
                if (m.HasProperty("_BaseColor")) m.SetColor("_BaseColor", _baseColors[i]);
                else if (m.HasProperty("_Color")) m.color = _baseColors[i];
            }
        }
    }
}
`;

const POOL_CS = `using System.Collections.Generic;
using UnityEngine;

namespace DROPsKit
{
    public class DropsObjectPool : MonoBehaviour
    {
        private readonly Dictionary<GameObject, Queue<GameObject>> _pools = new();

        public void Prewarm(GameObject prefab, int count)
        {
            if (prefab == null) return;
            if (!_pools.TryGetValue(prefab, out var q)) _pools[prefab] = q = new Queue<GameObject>();
            for (int i = 0; i < count; i++)
            {
                var inst = Instantiate(prefab, transform);
                inst.SetActive(false);
                q.Enqueue(inst);
            }
        }

        public GameObject Get(GameObject prefab, Vector3 pos, Quaternion rot)
        {
            if (prefab == null) return null;
            if (!_pools.TryGetValue(prefab, out var q)) _pools[prefab] = q = new Queue<GameObject>();
            GameObject inst = q.Count > 0 ? q.Dequeue() : Instantiate(prefab, transform);
            inst.transform.SetPositionAndRotation(pos, rot);
            inst.SetActive(true);
            return inst;
        }

        public void Release(GameObject prefab, GameObject instance)
        {
            if (prefab == null || instance == null) return;
            instance.SetActive(false);
            if (!_pools.TryGetValue(prefab, out var q)) _pools[prefab] = q = new Queue<GameObject>();
            q.Enqueue(instance);
        }
    }
}
`;

const HUD_CS = `using UnityEngine;
using UnityEngine.UI;

namespace DROPsKit
{
    public class DropsGameHUD : MonoBehaviour
    {
        public Text scoreText;
        public Text statusText;
        public Image healthFill;

        public static DropsGameHUD CreateDefault()
        {
            var go = new GameObject("DROPs_HUD");
            var canvas = go.AddComponent<Canvas>();
            canvas.renderMode = RenderMode.ScreenSpaceOverlay;
            var scaler = go.AddComponent<CanvasScaler>();
            scaler.uiScaleMode = CanvasScaler.ScaleMode.ScaleWithScreenSize;
            scaler.referenceResolution = new Vector2(1920, 1080);
            go.AddComponent<GraphicRaycaster>();

            var hud = go.AddComponent<DropsGameHUD>();
            var font = Resources.GetBuiltinResource<Font>("LegacyRuntime.ttf");

            var scoreObj = new GameObject("ScoreText");
            scoreObj.transform.SetParent(go.transform, false);
            hud.scoreText = scoreObj.AddComponent<Text>();
            hud.scoreText.font = font;
            hud.scoreText.fontSize = 28;
            hud.scoreText.color = Color.white;
            var sRt = scoreObj.GetComponent<RectTransform>();
            sRt.anchorMin = sRt.anchorMax = new Vector2(0f, 1f);
            sRt.pivot = new Vector2(0f, 1f);
            sRt.anchoredPosition = new Vector2(28f, -24f);
            sRt.sizeDelta = new Vector2(400f, 48f);

            var bgObj = new GameObject("HealthBG");
            bgObj.transform.SetParent(go.transform, false);
            var bgImg = bgObj.AddComponent<Image>();
            bgImg.color = new Color(0f, 0f, 0f, 0.55f);
            var bRt = bgObj.GetComponent<RectTransform>();
            bRt.anchorMin = bRt.anchorMax = new Vector2(0f, 1f);
            bRt.pivot = new Vector2(0f, 1f);
            bRt.anchoredPosition = new Vector2(28f, -76f);
            bRt.sizeDelta = new Vector2(240f, 18f);

            var fillObj = new GameObject("HealthFill");
            fillObj.transform.SetParent(bgObj.transform, false);
            hud.healthFill = fillObj.AddComponent<Image>();
            hud.healthFill.color = new Color(0.22f, 0.82f, 0.45f, 1f);
            var fRt = fillObj.GetComponent<RectTransform>();
            fRt.anchorMin = Vector2.zero;
            fRt.anchorMax = Vector2.one;
            fRt.offsetMin = fRt.offsetMax = Vector2.zero;

            return hud;
        }

        public void SetHealth(float current, float max)
        {
            if (healthFill != null && max > 0f) healthFill.transform.localScale = new Vector3(Mathf.Clamp01(current / max), 1f, 1f);
        }

        public void SetScore(string text)
        {
            if (scoreText != null) scoreText.text = text;
        }
    }
}
`;

const ATMOSPHERE_EDITOR_CS = `using System;
using UnityEditor;
using UnityEngine;
using UnityEngine.Rendering;

public static class DropsAtmosphereSetup
{
    [MenuItem("DROPs/Setup AAA Atmosphere")]
    public static string ApplyMenu() => Apply("desktop");

    public static string Apply(string preset = "desktop")
    {
        bool isMobile = preset == "mobile";
        bool isNight = preset == "night";
        bool isHigh = preset == "high";

        Light sun = UnityEngine.Object.FindFirstObjectByType<Light>();
        if (sun == null || sun.type != LightType.Directional)
        {
            var sunObj = new GameObject("Directional Sun");
            sun = sunObj.AddComponent<Light>();
            sun.type = LightType.Directional;
        }
        sun.transform.rotation = Quaternion.Euler(isNight ? 20f : 42f, -35f, 0f);
        sun.color = isNight ? new Color(0.55f, 0.68f, 0.92f) : new Color(1.0f, 0.94f, 0.84f);
        sun.intensity = isNight ? 0.42f : 1.35f;
        sun.shadows = isMobile ? LightShadows.Hard : LightShadows.Soft;
        QualitySettings.shadowDistance = isMobile ? 40f : (isHigh ? 130f : 85f);

        RenderSettings.fog = true;
        RenderSettings.fogMode = FogMode.ExponentialSquared;
        RenderSettings.fogDensity = isNight ? 0.011f : 0.0045f;
        RenderSettings.fogColor = isNight ? new Color(0.06f, 0.08f, 0.14f) : new Color(0.68f, 0.76f, 0.84f);
        RenderSettings.ambientMode = AmbientMode.Trilight;
        RenderSettings.ambientSkyColor = isNight ? new Color(0.08f, 0.12f, 0.22f) : new Color(0.45f, 0.56f, 0.72f);
        RenderSettings.ambientEquatorColor = isNight ? new Color(0.06f, 0.07f, 0.11f) : new Color(0.32f, 0.34f, 0.38f);
        RenderSettings.ambientGroundColor = isNight ? new Color(0.03f, 0.03f, 0.05f) : new Color(0.16f, 0.14f, 0.12f);

        if (UnityEngine.Object.FindFirstObjectByType<ReflectionProbe>() == null)
        {
            var probeObj = new GameObject("Global Reflection Probe");
            var probe = probeObj.AddComponent<ReflectionProbe>();
            probe.mode = isHigh ? ReflectionProbeMode.Realtime : ReflectionProbeMode.Baked;
            probe.refreshMode = ReflectionProbeRefreshMode.OnAwake;
            probe.size = new Vector3(500f, 120f, 500f);
        }

        return "AAA atmosphere (" + preset + ") applied: Directional Sun, shadowDistance=" + QualitySettings.shadowDistance + "m, Exp2 fog, trilight ambient, ReflectionProbe.";
    }
}
`;

const INSTANCING_CS = `using System.Collections.Generic;
using UnityEngine;

namespace DROPsKit
{
    public class DropsInstancedScatter : MonoBehaviour
    {
        public Mesh mesh;
        public Material material;
        public int count = 400;
        public float areaSize = 120f;
        public int seed = 42;
        public Vector2 scaleRange = new Vector2(0.8f, 1.35f);
        public float maxRenderDistance = 110f;

        private readonly List<Matrix4x4[]> _batches = new();

        private void Start()
        {
            if (mesh == null || material == null) return;
            material.enableInstancing = true;
            var rng = new System.Random(seed);
            var terrain = Terrain.activeTerrain;
            var current = new List<Matrix4x4>(1023);
            float half = areaSize * 0.5f;

            for (int i = 0; i < count; i++)
            {
                float x = transform.position.x + (float)(rng.NextDouble() * areaSize - half);
                float z = transform.position.z + (float)(rng.NextDouble() * areaSize - half);
                float y = terrain != null ? terrain.SampleHeight(new Vector3(x, 0f, z)) + terrain.transform.position.y : transform.position.y;
                float yaw = (float)(rng.NextDouble() * 360.0);
                float sc = Mathf.Lerp(scaleRange.x, scaleRange.y, (float)rng.NextDouble());
                current.Add(Matrix4x4.TRS(new Vector3(x, y, z), Quaternion.Euler(0f, yaw, 0f), Vector3.one * sc));
                if (current.Count == 1023) { _batches.Add(current.ToArray()); current.Clear(); }
            }
            if (current.Count > 0) _batches.Add(current.ToArray());
        }

        private void Update()
        {
            if (mesh == null || material == null || _batches.Count == 0) return;
            var cam = Camera.main;
            if (cam != null && Vector3.Distance(cam.transform.position, transform.position) > maxRenderDistance + areaSize) return;
            foreach (var batch in _batches) Graphics.DrawMeshInstanced(mesh, 0, material, batch);
        }
    }
}
`;

const INTERACTION_CS = `using System.Collections.Generic;
using UnityEngine;
using UnityEngine.InputSystem;

namespace DROPsKit
{
    public interface IDropsInteractable
    {
        int InteractionPriority { get; }
        string InteractionLabel { get; }
        bool CanInteract(Transform actor);
        void Interact(Transform actor);
    }

    public class DropsInteractionManager : MonoBehaviour
    {
        public float interactRadius = 3.2f;
        public Key interactKey = Key.E;
        public bool interactionLocked;
        public IDropsInteractable CurrentTarget { get; private set; }

        private readonly List<IDropsInteractable> _candidates = new();

        private void Update()
        {
            if (interactionLocked) { CurrentTarget = null; return; }
            CurrentTarget = FindBestTarget();
            var kb = Keyboard.current;
            if (CurrentTarget != null && kb != null && kb[interactKey].wasPressedThisFrame)
            {
                CurrentTarget.Interact(transform);
            }
        }

        public IDropsInteractable FindBestTarget()
        {
            _candidates.Clear();
            var hits = Physics.OverlapSphere(transform.position, interactRadius);
            foreach (var h in hits)
            {
                if (h == null) continue;
                foreach (var mb in h.GetComponentsInParent<MonoBehaviour>())
                {
                    if (mb is IDropsInteractable it && it.CanInteract(transform) && !_candidates.Contains(it))
                    {
                        _candidates.Add(it);
                    }
                }
            }
            IDropsInteractable best = null;
            float bestScore = float.NegativeInfinity;
            foreach (var c in _candidates)
            {
                var tr = (c as MonoBehaviour)?.transform;
                float dist = tr != null ? Vector3.Distance(transform.position, tr.position) : interactRadius;
                float score = c.InteractionPriority * 100f - dist * 5f;
                if (score > bestScore) { bestScore = score; best = c; }
            }
            return best;
        }
    }
}
`;

const SAVE_CS = `using System;
using System.Collections.Generic;
using System.IO;
using UnityEngine;

namespace DROPsKit
{
    [Serializable]
    public class DropsSaveData
    {
        public string sceneName;
        public Vector3 playerPos;
        public int currency;
        public List<string> inventory = new();
        public List<string> completedMissions = new();
        public string savedAtIso;
    }

    public static class DropsSaveSystem
    {
        private static string SavePath(string slot = "slot1") =>
            Path.Combine(Application.persistentDataPath, "drops_" + slot + ".json");

        public static void Save(DropsSaveData data, string slot = "slot1")
        {
            if (data == null) return;
            data.savedAtIso = DateTime.UtcNow.ToString("o");
            string path = SavePath(slot);
            string tmp = path + ".tmp";
            string bak = path + ".bak";
            File.WriteAllText(tmp, JsonUtility.ToJson(data, true));
            if (File.Exists(path)) File.Copy(path, bak, true);
            File.Copy(tmp, path, true);
            File.Delete(tmp);
        }

        public static DropsSaveData Load(string slot = "slot1")
        {
            foreach (var p in new[] { SavePath(slot), SavePath(slot) + ".bak" })
            {
                if (!File.Exists(p)) continue;
                try { return JsonUtility.FromJson<DropsSaveData>(File.ReadAllText(p)); } catch { }
            }
            return null;
        }
    }
}
`;

const KIT_SYSTEMS = {
  controller: { path: 'Assets/Scripts/DROPsKit/DropsThirdPersonController.cs', content: CONTROLLER_CS },
  camera: { path: 'Assets/Scripts/DROPsKit/DropsOrbitCamera.cs', content: CAMERA_CS },
  health: { path: 'Assets/Scripts/DROPsKit/DropsHealthAndDamage.cs', content: HEALTH_CS },
  pool: { path: 'Assets/Scripts/DROPsKit/DropsObjectPool.cs', content: POOL_CS },
  hud: { path: 'Assets/Scripts/DROPsKit/DropsGameHUD.cs', content: HUD_CS },
  atmosphere: { path: 'Assets/Editor/DropsAtmosphereSetup.cs', content: ATMOSPHERE_EDITOR_CS },
  interaction: { path: 'Assets/Scripts/DROPsKit/DropsInteractionManager.cs', content: INTERACTION_CS },
  save: { path: 'Assets/Scripts/DROPsKit/DropsSaveSystem.cs', content: SAVE_CS },
  instancing: { path: 'Assets/Scripts/DROPsKit/DropsInstancedScatter.cs', content: INSTANCING_CS },
};

/** Select which kit files to install (default: all). */
function selectKitFiles(systems) {
  const keys = Array.isArray(systems) && systems.length
    ? systems.filter((k) => Object.prototype.hasOwnProperty.call(KIT_SYSTEMS, k))
    : Object.keys(KIT_SYSTEMS);
  return keys.map((k) => ({ key: k, ...KIT_SYSTEMS[k] }));
}

module.exports = { KIT_SYSTEMS, selectKitFiles };
