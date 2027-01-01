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
    public Transform body, legA, legB, shinA, shinB, armA, armB, footA, footB, foreA, foreB; public Vector3[] path; public float height = 1.75f, stride = 0.3f, speed = 1.15f; public bool load;
    // How people walk: degrees at every tenth of a double step, from the heel touching down. Thigh forward, knee bent, toes up, arm forward, elbow bent.
    static readonly float[] Thigh = { 24, 19, 10, 1, -7, -11, -4, 11, 22, 26 }, Knee = { 4, 15, 14, 7, 5, 9, 34, 60, 50, 18 }, Toes = { 18, 0, 0, 0, -5, -20, -50, -38, -6, 14 }, Arm = { -20, -15, -6, 4, 13, 18, 15, 5, -7, -17 }, Elbow = { 12, 12, 14, 19, 25, 28, 26, 21, 16, 13 };
    struct Limb { public Transform a, b, c; public Vector2 up, low; public float upAt, lowAt; }
    float beat, yaw, seed, pace; int next, way = 1; Vector3 rest; Limb la, lb, aa, ab; readonly Vector2[] was = new Vector2[4], now = new Vector2[4];
    public float Walked { get; private set; } public float Slid { get; private set; }
    // The height of the ground below a place, or the given one when nothing is there.
    public static float Ground(Vector3 at, float otherwise) { RaycastHit h; return Physics.Raycast(at + Vector3.up * 1.5f, Vector3.down, out h, 6f) ? h.point.y : otherwise; }
    static float At(float[] t, float p) { p = Mathf.Repeat(p, 1) * 10; int i = (int)p % 10; float f = p - Mathf.Floor(p), a = t[(i + 9) % 10], b = t[i], c = t[(i + 1) % 10], d = t[(i + 2) % 10]; return b + 0.5f * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a))); }
    // The person was built in the middle of a step: how far each part already leans there has to come off.
    static Limb Of(Transform a, Transform b, Vector3 end, Transform c, Transform root) { Vector3 p = root.InverseTransformPoint(a.position), q = root.InverseTransformPoint(b.position); var l = new Limb { a = a, b = b, c = c, up = new Vector2(q.z - p.z, p.y - q.y), low = new Vector2(end.z - q.z, q.y - end.y) }; l.upAt = Mathf.Atan2(l.up.x, l.up.y) * Mathf.Rad2Deg; l.lowAt = Mathf.Atan2(l.low.x, l.low.y) * Mathf.Rad2Deg; return l; }
    static Quaternion Turn(float degrees) { return Quaternion.Euler(-degrees, 0, 0); }
    static void Pose(Limb l, float up, float low, float end) { l.a.localRotation = Turn(up - l.upAt); l.b.localRotation = Turn(low - l.lowAt - (up - l.upAt)); if (l.c) l.c.localRotation = Turn(end - (low - l.lowAt)); }
    static Vector2 Swing(float length, float degrees) { return new Vector2(Mathf.Sin(degrees * Mathf.Deg2Rad), -Mathf.Cos(degrees * Mathf.Deg2Rad)) * length; }
    // Where heel and ball of the foot are, seen from the hip (forward, up).
    void Leg(Limb l, float p, int i)
    {
        float up = At(Thigh, p), low = up - At(Knee, p), toes = At(Toes, p), k = height / 1.75f, s = Mathf.Sin(toes * Mathf.Deg2Rad), c = Mathf.Cos(toes * Mathf.Deg2Rad); Pose(l, up, low, toes); var ankle = Swing(l.up.magnitude, up) + Swing(l.low.magnitude, low);
        now[i] = ankle + new Vector2(-0.06f * c + 0.09f * s, -0.06f * s - 0.09f * c) * k; now[i + 1] = ankle + new Vector2(0.12f * c + 0.09f * s, 0.12f * s - 0.09f * c) * k;
    }
    void Start()
    {
        rest = body.localPosition; yaw = transform.eulerAngles.y; seed = Mathf.Abs(transform.position.x * 7.3f + transform.position.z * 3.1f) % 10f; beat = seed * 0.1f; speed *= 0.92f + seed * 0.016f;
        var f0 = transform; float k = height / 1.75f; Vector3 Hand(Transform e, float fore) { return f0.InverseTransformPoint(e.position) + new Vector3(0, -0.23f, fore) * k; }
        la = Of(legA, shinA, f0.InverseTransformPoint(footA.position), footA, f0); lb = Of(legB, shinB, f0.InverseTransformPoint(footB.position), footB, f0); aa = Of(armA, foreA, Hand(foreA, 0.07f + stride * 0.019f), null, f0); ab = Of(armB, foreB, Hand(foreB, 0.05f - stride * 0.019f), null, f0);
        if (path == null || path.Length < 2) { var f = transform.forward; path = new[] { transform.position - f * 3, transform.position + f * 5 }; }
        int near = 0; for (int i = 1; i < path.Length; i++) if (Flat(path[i] - transform.position).sqrMagnitude < Flat(path[near] - transform.position).sqrMagnitude) near = i;
        int a = Mathf.Max(0, near - 1), b = Mathf.Min(path.Length - 1, near + 1); way = Vector3.Dot(Flat(path[b] - path[a]), transform.forward) >= 0 ? 1 : -1; next = Mathf.Clamp(near + way, 0, path.Length - 1);
        if (stride >= 0.05f) { Leg(la, beat, 0); Leg(lb, beat + 0.5f, 2); }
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
        float want = to.sqrMagnitude > 0.0001f ? Mathf.Atan2(to.x, to.z) * Mathf.Rad2Deg : yaw, off = Mathf.DeltaAngle(yaw, want); yaw = Mathf.MoveTowardsAngle(yaw, want, 110 * Time.deltaTime); transform.rotation = Quaternion.Euler(0, yaw, 0);
        beat = Mathf.Repeat(beat + Time.deltaTime * speed / (1.25f * height / 1.75f) * Mathf.Clamp(1.2f - Mathf.Abs(off) / 110f, 0.45f, 1), 1);
        for (int i = 0; i < 4; i++) was[i] = now[i]; Leg(la, beat, 0); Leg(lb, beat + 0.5f, 2);
        // The foot on the ground stays where it is and the body goes over it: nothing slides, and the hips rise and sink by themselves.
        int down = 0; for (int i = 1; i < 4; i++) if (now[i].y < now[down].y) down = i;
        float step = was[down].x - now[down].x; pace = Mathf.Lerp(pace, step / Mathf.Max(Time.deltaTime, 0.0001f), 1 - Mathf.Exp(-22 * Time.deltaTime)); float go = Mathf.Max(0, pace) * Time.deltaTime; Slid += Mathf.Abs(go - step); Walked += go;
        var p = transform.position + transform.forward * go; p.y = Mathf.Lerp(p.y, Ground(p, p.y), 12 * Time.deltaTime); transform.position = p;
        float s = Mathf.Sin(beat * 2 * Mathf.PI), c = Mathf.Cos(beat * 2 * Mathf.PI); Pose(aa, At(Arm, beat + 0.5f), At(Arm, beat + 0.5f) + At(Elbow, beat + 0.5f), 0); if (!load) Pose(ab, At(Arm, beat), At(Arm, beat) + At(Elbow, beat), 0);
        body.localPosition = new Vector3(rest.x - 0.016f * s * height / 1.75f, -now[down].y, rest.z); body.localRotation = Quaternion.Euler(1.5f, load ? 0 : -3 * c, 0);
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
