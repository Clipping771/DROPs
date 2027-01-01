// The scripts that DROPs' Blender kit (kit.unity) puts into a Unity project under Assets/DropsWorld: a player who walks
// through the scene, people who walk and hens that peck. Without them a built scene is a picture, not a world.
// Each class has a file of its own, or Unity cannot keep it in a saved scene.
const GROUND = String.raw`    // The height of the ground below a place, or the given one when nothing is there.
    public static float Ground(Vector3 at, float otherwise) { RaycastHit h; return Physics.Raycast(at + Vector3.up * 1.5f, Vector3.down, out h, 6f) ? h.point.y : otherwise; }`;

const PLAYER = String.raw`// Written by DROPs. Walk with WASD or the arrows, look with the mouse, run with Shift, jump with Space, Esc frees the mouse.
using UnityEngine;
#if DROPS_NEW_INPUT && ENABLE_INPUT_SYSTEM
using UnityEngine.InputSystem;
#endif
[RequireComponent(typeof(CharacterController))]
public class DropsPlayer : MonoBehaviour
{
    public float walk = 2.2f, run = 5.5f, jump = 1.0f, mouse = 0.12f; public Transform eye;
    public static Vector2 Push; // a try-out walks with this, without keys
    CharacterController body; float yaw, pitch, fall; Vector3 home;
    void Start()
    {
        body = GetComponent<CharacterController>(); home = transform.position; yaw = transform.eulerAngles.y; pitch = Mathf.DeltaAngle(0, eye.localEulerAngles.x);
        if (!Application.isBatchMode) { Cursor.lockState = CursorLockMode.Locked; Cursor.visible = false; }
    }
    void Update()
    {
        Vector2 go = Push, turn = Vector2.zero; bool fast = false, up = false, free = false, click = false;
#if DROPS_NEW_INPUT && ENABLE_INPUT_SYSTEM
        var k = Keyboard.current; var m = Mouse.current;
        if (k != null) { go.x += (k.dKey.isPressed || k.rightArrowKey.isPressed ? 1 : 0) - (k.aKey.isPressed || k.leftArrowKey.isPressed ? 1 : 0); go.y += (k.wKey.isPressed || k.upArrowKey.isPressed ? 1 : 0) - (k.sKey.isPressed || k.downArrowKey.isPressed ? 1 : 0); fast = k.leftShiftKey.isPressed; up = k.spaceKey.wasPressedThisFrame; free = k.escapeKey.wasPressedThisFrame; }
        if (m != null) { turn = m.delta.ReadValue() * mouse; click = m.leftButton.wasPressedThisFrame; }
#elif ENABLE_LEGACY_INPUT_MANAGER
        go += new Vector2(Input.GetAxisRaw("Horizontal"), Input.GetAxisRaw("Vertical")); turn = new Vector2(Input.GetAxisRaw("Mouse X"), Input.GetAxisRaw("Mouse Y")) * mouse * 16f; fast = Input.GetKey(KeyCode.LeftShift); up = Input.GetKeyDown(KeyCode.Space); free = Input.GetKeyDown(KeyCode.Escape); click = Input.GetMouseButtonDown(0);
#endif
        if (free) { Cursor.lockState = CursorLockMode.None; Cursor.visible = true; } else if (click) { Cursor.lockState = CursorLockMode.Locked; Cursor.visible = false; }
        if (Cursor.lockState == CursorLockMode.Locked) { yaw += turn.x; pitch = Mathf.Clamp(pitch - turn.y, -80, 80); }
        transform.rotation = Quaternion.Euler(0, yaw, 0); eye.localRotation = Quaternion.Euler(pitch, 0, 0);
        fall = body.isGrounded ? -2f : fall - 9.81f * Time.deltaTime; if (up && body.isGrounded) fall = Mathf.Sqrt(2 * 9.81f * jump);
        var v = transform.rotation * Vector3.ClampMagnitude(new Vector3(go.x, 0, go.y), 1) * (fast ? run : walk); v.y = fall; body.Move(v * Time.deltaTime);
        if (transform.position.y < home.y - 30) { body.enabled = false; transform.position = home; body.enabled = true; fall = 0; }
    }
}
`;

const WALKER = String.raw`// Written by DROPs. A person who walks along a road, or up and down where no road is; without a stride they stand and breathe.
using UnityEngine;
public class DropsWalker : MonoBehaviour
{
    public Transform body, legA, legB, shinA, shinB, armA, armB; public Vector3[] path; public float height = 1.75f, stride = 0.3f, speed = 1.15f; public bool load;
    float beat, yaw, seed, lean; int next, way = 1; Vector3 rest; public float Walked { get; private set; }
${GROUND}
    void Start()
    {
        rest = body.localPosition; yaw = transform.eulerAngles.y; seed = Mathf.Abs(transform.position.x * 7.3f + transform.position.z * 3.1f) % 10f; lean = Mathf.Atan2(stride * 0.5f, 0.85f) * Mathf.Rad2Deg; speed *= 0.92f + seed * 0.016f;
        if (path == null || path.Length < 2) { var f = transform.forward; path = new[] { transform.position - f * 3, transform.position + f * 5 }; }
        int near = 0; for (int i = 1; i < path.Length; i++) if (Flat(path[i] - transform.position).sqrMagnitude < Flat(path[near] - transform.position).sqrMagnitude) near = i;
        int a = Mathf.Max(0, near - 1), b = Mathf.Min(path.Length - 1, near + 1); way = Vector3.Dot(Flat(path[b] - path[a]), transform.forward) >= 0 ? 1 : -1; next = Mathf.Clamp(near + way, 0, path.Length - 1);
    }
    static Vector3 Flat(Vector3 v) { v.y = 0; return v; }
    void Update()
    {
        float t = Time.time + seed;
        if (stride < 0.05f) { body.localRotation = Quaternion.Euler(Mathf.Sin(t * 1.5f) * 0.8f, Mathf.Sin(t * 0.37f) * 4f, 0); return; }
        var to = Flat(path[next] - transform.position);
        if (to.magnitude < 0.6f) { if (next + way < 0 || next + way >= path.Length) way = -way; next = Mathf.Clamp(next + way, 0, path.Length - 1); to = Flat(path[next] - transform.position); }
        // Something stands in the way: turn round instead of walking through it.
        RaycastHit hit; if (Physics.SphereCast(transform.position + Vector3.up * height * 0.55f, 0.2f, transform.forward, out hit, 0.7f)) { way = -way; next = Mathf.Clamp(next + way, 0, path.Length - 1); to = Flat(path[next] - transform.position); }
        float want = to.sqrMagnitude > 0.0001f ? Mathf.Atan2(to.x, to.z) * Mathf.Rad2Deg : yaw; yaw = Mathf.MoveTowardsAngle(yaw, want, 150 * Time.deltaTime);
        float go = speed * Time.deltaTime * Mathf.Clamp01(1.2f - Mathf.Abs(Mathf.DeltaAngle(yaw, want)) / 70f); transform.rotation = Quaternion.Euler(0, yaw, 0);
        var p = transform.position + transform.forward * go; p.y = Mathf.Lerp(p.y, Ground(p, p.y), 12 * Time.deltaTime); transform.position = p; Walked += go;
        // Two steps of 22 degrees to each side carry the body 1.35 m on, for legs of 0.92 m: so the feet do not slide.
        beat += go / (1.35f * height / 1.75f) * 2 * Mathf.PI; float s = Mathf.Sin(beat), c = Mathf.Cos(beat);
        legA.localRotation = Quaternion.Euler(-22 * s - lean, 0, 0); legB.localRotation = Quaternion.Euler(22 * s + lean, 0, 0);
        shinA.localRotation = Quaternion.Euler(48 * Mathf.Max(0, c) + 4, 0, 0); shinB.localRotation = Quaternion.Euler(48 * Mathf.Max(0, -c) + 4, 0, 0);
        armA.localRotation = Quaternion.Euler(16 * s, 0, 0); armB.localRotation = load ? Quaternion.identity : Quaternion.Euler(-16 * s, 0, 0);
        body.localPosition = rest + Vector3.down * height * 0.52f * (1 - Mathf.Cos(22 * s * Mathf.Deg2Rad)); body.localRotation = Quaternion.Euler(1.5f, load ? 0 : 4 * s, 1.2f * c);
    }
}
`;

const HEN = String.raw`// Written by DROPs. A hen: it pecks, looks up, and goes a few steps about its place.
using UnityEngine;
public class DropsHen : MonoBehaviour
{
    public Transform body, neck, legA, legB; public bool pecking; public float size = 0.38f, range = 1.6f;
    Vector3 home, goal; float until, yaw, beat, down; int doing; System.Random dice; public int Pecks { get; private set; }
${GROUND}
    float R(float a, float b) { return a + (b - a) * (float)dice.NextDouble(); }
    void Start() { home = goal = transform.position; yaw = transform.eulerAngles.y; dice = new System.Random(name.GetHashCode() ^ (int)(home.x * 100)); doing = pecking ? 1 : 0; down = pecking ? 1 : 0; until = Time.time + R(0.3f, 1.5f); }
    void Update()
    {
        if (Time.time > until)
        {
            doing = dice.Next(0, 5); doing = doing < 3 ? 1 : doing == 3 ? 0 : 2; until = Time.time + (doing == 1 ? R(1.5f, 4f) : doing == 2 ? R(1.5f, 3f) : R(0.8f, 2f));
            if (doing == 1) Pecks++; if (doing == 2) { float a = R(0, 6.28f), r = R(0.4f, range); goal = home + new Vector3(Mathf.Cos(a) * r, 0, Mathf.Sin(a) * r); }
        }
        float want = doing == 1 ? 0.72f + 0.28f * Mathf.Sin(Time.time * 9) : 0; down = Mathf.MoveTowards(down, want, 4 * Time.deltaTime); float step = 0;
        if (doing == 2)
        {
            var to = goal - transform.position; to.y = 0; RaycastHit hit;
            if (to.magnitude < 0.08f || Physics.SphereCast(transform.position + Vector3.up * size * 0.5f, size * 0.25f, transform.forward, out hit, size)) { until = 0; goal = home; }
            else { yaw = Mathf.MoveTowardsAngle(yaw, Mathf.Atan2(to.x, to.z) * Mathf.Rad2Deg, 260 * Time.deltaTime); step = 0.35f * Time.deltaTime; }
        }
        transform.rotation = Quaternion.Euler(0, yaw, 0); var p = transform.position + transform.forward * step; p.y = Mathf.Lerp(p.y, Ground(p, p.y), 12 * Time.deltaTime); transform.position = p;
        beat += step / (size * 0.55f) * 2 * Mathf.PI; float s = step > 0 ? Mathf.Sin(beat) : 0; legA.localRotation = Quaternion.Euler(30 * s, 0, 0); legB.localRotation = Quaternion.Euler(-30 * s, 0, 0);
        body.localRotation = Quaternion.Euler(18 * down - (pecking ? 18 : 0) * 0.3f, 0, 0); neck.localRotation = Quaternion.Euler((pecking ? -100 * (1 - down) : 92 * down) + 7 * s, doing == 0 ? 35 * Mathf.Sin(Time.time * 1.7f) : 0, 0);
    }
}
`;

// The new Input System is one package among others: with it the player reads that, without it the old Input class.
const ASMDEF = JSON.stringify({ name: 'DropsWorld', references: ['Unity.InputSystem'], autoReferenced: true, versionDefines: [{ name: 'com.unity.inputsystem', expression: '', define: 'DROPS_NEW_INPUT' }] }, null, 2);

module.exports = { 'DropsPlayer.cs': PLAYER, 'DropsWalker.cs': WALKER, 'DropsHen.cs': HEN, 'DropsWorld.asmdef': ASMDEF };
