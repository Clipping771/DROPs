#!/usr/bin/env python3
# The desktop helper on Linux (X11): one JSON line in, one JSON line out, the same questions as desktop-helper.cs.
# Needs only what Ubuntu, Fedora and Mint bring: python3-gi, AT-SPI (names of controls), GTK 3 (pictures), libXtst (mouse, keys).
import sys, os, json, time, ctypes as C, threading, subprocess, shutil, shlex, hashlib, base64, re
if os.environ.get('XDG_SESSION_TYPE') == 'wayland' or (os.environ.get('WAYLAND_DISPLAY') and os.environ.get('XDG_SESSION_TYPE') != 'x11'):
    sys.exit('This desktop runs on Wayland, which lets no program see or use another one. Log out, choose the session "on Xorg" (X11) at the login screen, and try again.')
if not os.environ.get('DISPLAY'): sys.exit('There is no desktop here (DISPLAY is not set).')
try:
    import gi
    gi.require_version('Gtk', '3.0'); gi.require_version('GdkX11', '3.0'); gi.require_version('Atspi', '2.0')
    from gi.repository import Gdk, GdkX11, Atspi, Gio, GLib, GdkPixbuf
    X = C.CDLL('libX11.so.6'); X.XInitThreads(); T = C.CDLL('libXtst.so.6')
except Exception as e: sys.exit('Computer use needs: sudo apt install python3-gi gir1.2-gtk-3.0 gir1.2-atspi-2.0 libxtst6 (%s)' % e)
try: CO = C.CDLL('libXcomposite.so.1')
except OSError: CO = None
W, L, P = C.c_ulong, C.c_long, C.c_void_p
def sig(lib, name, res, *args): f = getattr(lib, name); f.restype = res; f.argtypes = list(args)
for n, r, a in [('XOpenDisplay', P, [C.c_char_p]), ('XDefaultRootWindow', W, [P]), ('XInternAtom', W, [P, C.c_char_p, C.c_int]), ('XFree', C.c_int, [P]), ('XSync', C.c_int, [P, C.c_int]), ('XFlush', C.c_int, [P]),
    ('XGetWindowProperty', C.c_int, [P, W, W, L, L, C.c_int, W, C.POINTER(W), C.POINTER(C.c_int), C.POINTER(W), C.POINTER(W), C.POINTER(P)]), ('XQueryTree', C.c_int, [P, W, C.POINTER(W), C.POINTER(W), C.POINTER(C.POINTER(W)), C.POINTER(C.c_uint)]),
    ('XTranslateCoordinates', C.c_int, [P, W, W, C.c_int, C.c_int, C.POINTER(C.c_int), C.POINTER(C.c_int), C.POINTER(W)]), ('XGetGeometry', C.c_int, [P, W, C.POINTER(W), C.POINTER(C.c_int), C.POINTER(C.c_int), *[C.POINTER(C.c_uint)] * 4]),
    ('XQueryPointer', C.c_int, [P, W, C.POINTER(W), C.POINTER(W), *[C.POINTER(C.c_int)] * 4, C.POINTER(C.c_uint)]), ('XSendEvent', C.c_int, [P, W, C.c_int, L, P]), ('XKeysymToKeycode', C.c_ubyte, [P, W]), ('XStringToKeysym', W, [C.c_char_p]),
    ('XDisplayKeycodes', C.c_int, [P, C.POINTER(C.c_int), C.POINTER(C.c_int)]), ('XGetKeyboardMapping', C.POINTER(W), [P, C.c_ubyte, C.c_int, C.POINTER(C.c_int)]), ('XChangeKeyboardMapping', C.c_int, [P, C.c_int, C.c_int, C.POINTER(W), C.c_int]), ('XQueryKeymap', C.c_int, [P, C.c_char_p])]: sig(X, n, r, *a)
sig(T, 'XTestFakeMotionEvent', C.c_int, P, C.c_int, C.c_int, C.c_int, W); sig(T, 'XTestFakeButtonEvent', C.c_int, P, C.c_uint, C.c_int, W); sig(T, 'XTestFakeKeyEvent', C.c_int, P, C.c_uint, C.c_int, W)
if CO: sig(CO, 'XCompositeRedirectWindow', None, P, W, C.c_int)
Gdk.init([]); Atspi.init()
HANDLER = C.CFUNCTYPE(C.c_int, P, P)(lambda d, e: 0); X.XSetErrorHandler(HANDLER) # a window may close at any moment: that is no reason to end
D = X.XOpenDisplay(None); ROOT = X.XDefaultRootWindow(D); GD = Gdk.Display.get_default()
atom = lambda n: X.XInternAtom(D, n.encode(), 0)
try: Gio.bus_get_sync(Gio.BusType.SESSION).call_sync('org.a11y.Bus', '/org/a11y/bus', 'org.freedesktop.DBus.Properties', 'Set', GLib.Variant('(ssv)', ('org.a11y.Status', 'IsEnabled', GLib.Variant('b', True))), None, 0, 2000)
except Exception: pass

def prop(w, name):
    kind, form, n, left, data = W(), C.c_int(), W(), W(), P()
    if X.XGetWindowProperty(D, w, atom(name), 0, 65536, 0, 0, C.byref(kind), C.byref(form), C.byref(n), C.byref(left), C.byref(data)) or not data.value: return None
    try:
        if form.value == 32: return list(C.cast(data, C.POINTER(W))[:n.value])
        return C.string_at(data, n.value) if form.value == 8 else None
    finally: X.XFree(data)
def up(w): # the child of the root this window lies in
    while w and w != ROOT:
        root, parent, kids, n = W(), W(), C.POINTER(W)(), C.c_uint()
        if not X.XQueryTree(D, w, C.byref(root), C.byref(parent), C.byref(kids), C.byref(n)): return 0
        if kids: X.XFree(kids)
        if parent.value in (0, ROOT): return w
        w = parent.value
    return 0
def rect(w):
    root, x, y, b, d, cw, ch = W(), C.c_int(), C.c_int(), C.c_uint(), C.c_uint(), C.c_uint(), C.c_uint()
    if not X.XGetGeometry(D, w, C.byref(root), C.byref(x), C.byref(y), C.byref(cw), C.byref(ch), C.byref(b), C.byref(d)): return None
    child = W(); X.XTranslateCoordinates(D, w, ROOT, 0, 0, C.byref(x), C.byref(y), C.byref(child)); return [x.value, y.value, x.value + cw.value, y.value + ch.value]
def who(pid): # the program itself; for a script its own name, not "python3"
    try:
        exe = os.path.basename(os.readlink('/proc/%d/exe' % pid)).replace(' (deleted)', ''); argv = open('/proc/%d/cmdline' % pid, 'rb').read().split(b'\0')
        if re.match(r'(python|perl|ruby|gjs|node|bash|sh|java)[\d.]*$', exe): # only a file counts as a script, never an option a program gives itself
            script = next((a.decode('utf8', 'replace') for a in argv[1:] if a and not a.startswith(b'-')), '')
            if script: return os.path.splitext(os.path.basename(script))[0], exe
        return exe, exe
    except OSError: return '', ''
def info(w):
    if not w: return None
    r = rect(w)
    if not r: return None
    pid = (prop(w, '_NET_WM_PID') or [0])[0]; name, exe = who(pid) if pid else ('', ''); t = prop(w, '_NET_WM_NAME') or prop(w, 'WM_NAME') or b''; state = prop(w, '_NET_WM_STATE') or []
    return {'hwnd': w, 'title': t.decode('utf8', 'replace') if isinstance(t, bytes) else '', 'pid': pid, 'process': name, 'originalName': exe, 'rect': r, 'minimized': atom('_NET_WM_STATE_HIDDEN') in state, 'foreground': active() == w}
def active(): return (prop(ROOT, '_NET_ACTIVE_WINDOW') or [0])[0]
def clients(): return prop(ROOT, '_NET_CLIENT_LIST_STACKING') or prop(ROOT, '_NET_CLIENT_LIST') or []
def windows():
    out = []
    for w in reversed(clients()):
        kind = prop(w, '_NET_WM_WINDOW_TYPE') or []
        if any(atom('_NET_WM_WINDOW_TYPE_' + k) in kind for k in ('DOCK', 'DESKTOP')): continue
        i = info(w)
        if i and i['title'] and i['rect'][2] - i['rect'][0] >= 50 and i['rect'][3] - i['rect'][1] >= 30: out.append(i)
    return out
class Message(C.Structure): _fields_ = [('type', C.c_int), ('serial', W), ('send', C.c_int), ('display', P), ('window', W), ('message', W), ('format', C.c_int), ('data', L * 5), ('pad', L * 24)]
def focus(w):
    if active() != w:
        m = Message(type=33, window=w, message=atom('_NET_ACTIVE_WINDOW'), format=32); m.data[0] = 2; X.XSendEvent(D, ROOT, 0, 0x180000, C.byref(m)); X.XSync(D, 0)
        for _ in range(40):
            if active() == w: break
            time.sleep(.025)
        time.sleep(.04)
    return active() == w
def cursor():
    a, b, x, y, u, v, m = W(), W(), C.c_int(), C.c_int(), C.c_int(), C.c_int(), C.c_uint(); X.XQueryPointer(D, ROOT, C.byref(a), C.byref(b), C.byref(x), C.byref(y), C.byref(u), C.byref(v), C.byref(m)); return [x.value, y.value]
def under(x, y): # which program lies at this point of the screen, menus included
    a, b, child = C.c_int(), C.c_int(), W(); X.XTranslateCoordinates(D, ROOT, ROOT, x, y, C.byref(a), C.byref(b), C.byref(child))
    if not child.value: return None
    return next((info(w) for w in reversed(clients()) if up(w) == child.value), None) or info(child.value)

# ---------- pictures ----------
drawn = set()
def shot(q):
    w = q['hwnd']; r = rect(w)
    if not r: raise Exception('the window is closed')
    top = up(w)
    if CO and top and top not in drawn: # its own picture, so that a window in front of it never gets into it
        drawn.add(top); CO.XCompositeRedirectWindow(D, top, 0); X.XSync(D, 0); time.sleep(.12)
    g = GdkX11.X11Window.foreign_new_for_display(GD, w)
    if not g: raise Exception('the window is closed')
    full = (r[2] - r[0], r[3] - r[1]); pic = Gdk.pixbuf_get_from_window(g, 0, 0, *full)
    if not pic: raise Exception('the window gives no picture (is it minimized?)')
    scale = 1.0
    if q.get('cw'):
        x, y = max(0, q.get('cx', 0)), max(0, q.get('cy', 0)); cw, ch = min(q['cw'], full[0] - x), min(q['ch'], full[1] - y)
        if cw < 1 or ch < 1: raise Exception('that part is outside the window')
        pic = pic.new_subpixbuf(x, y, cw, ch).copy()
    big = max(pic.get_width(), pic.get_height()); m = q.get('max', 1280)
    if big > m: scale = m / big; pic = pic.scale_simple(max(1, round(pic.get_width() * scale)), max(1, round(pic.get_height() * scale)), GdkPixbuf.InterpType.BILINEAR)
    ok, data = pic.save_to_bufferv('jpeg', ['quality'], ['55']) if q.get('format') == 'jpeg' else pic.save_to_bufferv('png', ['compression'], ['1'])
    return {'data': base64.b64encode(data).decode(), 'hash': hashlib.sha1(pic.get_pixels()).hexdigest(), 'width': pic.get_width(), 'height': pic.get_height(), 'scale': scale, 'rect': r}

# ---------- controls by name ----------
R, ST = Atspi.Role, Atspi.StateType
TYPES = {R.PUSH_BUTTON: 'Button', R.TOGGLE_BUTTON: 'Button', R.TEXT: 'Edit', R.ENTRY: 'Edit', R.PASSWORD_TEXT: 'Edit', R.SPIN_BUTTON: 'Edit', R.PARAGRAPH: 'Text', R.LABEL: 'Text', R.STATIC: 'Text', R.CHECK_BOX: 'CheckBox', R.RADIO_BUTTON: 'RadioButton', R.COMBO_BOX: 'ComboBox', R.MENU_ITEM: 'MenuItem', R.MENU: 'MenuItem', R.CHECK_MENU_ITEM: 'MenuItem', R.LIST_ITEM: 'ListItem', R.TABLE_CELL: 'DataItem', R.PAGE_TAB: 'TabItem', R.LINK: 'Hyperlink', R.SLIDER: 'Slider', R.DOCUMENT_WEB: 'Document', R.DOCUMENT_TEXT: 'Document', R.DOCUMENT_FRAME: 'Document', R.DIALOG: 'Window', R.FRAME: 'Window'}
nodes, nodes_of = [], 0
def frame_of(w):
    i = info(w); desk = Atspi.get_desktop(0); best = None
    if not i: return None
    for k in range(desk.get_child_count()):
        app = desk.get_child_at_index(k)
        try:
            if not app or app.get_process_id() != i['pid']: continue
            app.clear_cache()
            for j in range(app.get_child_count()):
                f = app.get_child_at_index(j)
                if f and f.get_state_set().contains(ST.SHOWING):
                    if f.get_name() == i['title']: return f
                    best = best or f
        except GLib.Error: continue
    return best
def place(e): # GTK 4 and some others know only the place inside the window
    try: c = e.get_component_iface(); b = c and c.get_extents(Atspi.CoordType.SCREEN)
    except GLib.Error: return None
    if not b or b.width <= 0 or b.height <= 0: return None
    return [b.x, b.y, b.x + b.width, b.y + b.height]
def text_of(e, n=300):
    try: t = e.get_text_iface(); return Atspi.Text.get_text(t, 0, min(n, Atspi.Text.get_character_count(t))) if t else None
    except GLib.Error: return None
def describe(e):
    if not e: return None
    st, role = e.get_state_set(), e.get_role(); secret = role == R.PASSWORD_TEXT; kind = TYPES.get(role) or ''.join(x.title() for x in e.get_role_name().split())
    return {'name': e.get_name() or ('' if secret else text_of(e, 120) or '') if kind != 'Edit' else e.get_name() or '', 'type': kind, 'password': secret, 'enabled': st.contains(ST.SENSITIVE) or st.contains(ST.ENABLED), 'value': None if secret or kind not in ('Edit', 'Document') else text_of(e), 'pid': e.get_process_id(), 'rect': place(e)}
def walk(e, depth, limit, lines, found):
    if len(found) >= limit or depth > 30: return
    try:
        st = e.get_state_set()
        if depth and not st.contains(ST.SHOWING): return
        d = describe(e); n = e.get_child_count()
        if depth and (d['name'] or d['type'] in ('Edit', 'Document', 'Button', 'CheckBox', 'ComboBox')):
            line = '%s[%d] %s' % ('  ' * min(depth, 12), len(found), d['type']); found.append(e)
            if d['name']: line += ' "%s"' % (d['name'][:120] + ('…' if len(d['name']) > 120 else ''))
            if d['password']: line += ' (password field: DROPs never types here)'
            elif d['value'] and d['value'] != d['name']: line += ' value="%s"' % d['value'][:160].replace('\n', ' ')
            if st.contains(ST.CHECKABLE): line += ' [on]' if st.contains(ST.CHECKED) else ' [off]'
            if not d['enabled']: line += ' (disabled)'
            if st.contains(ST.FOCUSED): line += ' (focused)'
            lines.append(line)
        for i in range(min(n, limit)):
            k = e.get_child_at_index(i)
            if k: walk(k, depth + 1, limit, lines, found)
    except GLib.Error: return
def tree(w, limit, peek=False):
    global nodes, nodes_of
    f, lines, found = frame_of(w), [], []
    if f: walk(f, 0, limit, lines, found)
    if not peek: nodes, nodes_of = found, w
    return '\n'.join(lines) + ('\n' if lines else '')
def node(n):
    if not isinstance(n, int) or n < 0 or n >= len(nodes): raise Exception('There is no element with that number: read the window again.')
    return nodes[n]
def find(w, name):
    if nodes_of != w or not nodes: tree(w, 600)
    want = (name or '').strip().lower(); exact, part = [], []
    for again in (0, 1):
        for i, e in enumerate(nodes):
            try: d = describe(e)
            except GLib.Error: continue
            nm = d['name'].strip().lower(); d['n'] = i
            if nm and nm == want: exact.append(d)
            elif nm and want in nm: part.append(d)
        if exact or part or again: break
        tree(w, 600)
    return exact + part
def focused():
    f = frame_of(active()); seen = [0]
    def look(e):
        seen[0] += 1
        if not e or seen[0] > 1500: return None
        try:
            if e.get_state_set().contains(ST.FOCUSED) and e.get_role() not in (R.FRAME, R.DIALOG, R.WINDOW): return e
            for i in range(e.get_child_count()):
                hit = look(e.get_child_at_index(i))
                if hit: return hit
        except GLib.Error: return None
    return describe(look(f)) if f else None
def invoke(e):
    if not describe(e)['enabled']: raise Exception('That element is disabled.')
    try: a = e.get_action_iface(); names = [Atspi.Action.get_action_name(a, i) for i in range(Atspi.Action.get_n_actions(a))] if a else []
    except GLib.Error: names = []
    i = next((i for i, n in enumerate(names) if (n or '').lower() in ('click', 'press', 'activate', 'toggle', 'jump', 'select', 'expand or contract', 'open')), -1)
    return 'invoke' if i >= 0 and Atspi.Action.do_action(a, i) else 'none'

# ---------- mouse and keyboard ----------
lock = threading.Lock(); esc = [False]; mine = [0.0]; SCREEN = -1
def watch(): # the user's Esc, also a short one, through a connection of its own
    d2 = X.XOpenDisplay(None); code = X.XKeysymToKeycode(d2, 0xff1b); keys = C.create_string_buffer(32)
    while True:
        X.XQueryKeymap(d2, keys)
        if keys.raw[code >> 3] & (1 << (code & 7)) and time.time() > mine[0]: esc[0] = True
        time.sleep(.012)
threading.Thread(target=watch, daemon=True).start()
def go(x, y): T.XTestFakeMotionEvent(D, SCREEN, int(x), int(y), 0); X.XSync(D, 0)
def button(b, down): T.XTestFakeButtonEvent(D, b, 1 if down else 0, 0); X.XSync(D, 0)
def key(code, down): T.XTestFakeKeyEvent(D, code, 1 if down else 0, 0); X.XSync(D, 0)
def board():
    lo, hi, per = C.c_int(), C.c_int(), C.c_int(); X.XDisplayKeycodes(D, C.byref(lo), C.byref(hi)); m = X.XGetKeyboardMapping(D, lo.value, hi.value - lo.value + 1, C.byref(per)); way, free = {}, []
    for c in range(hi.value - lo.value + 1):
        row = [m[c * per.value + i] for i in range(per.value)]
        if not any(row): free.append(lo.value + c)
        for i in (1, 0):
            if i < len(row) and row[i]: way[row[i]] = (lo.value + c, i)
    X.XFree(C.cast(m, P)); return way, free
def write(text):
    way, free = board(); shift = X.XKeysymToKeycode(D, 0xffe1); text = text.replace('\r\n', '\n'); sym = lambda ch: 0xff0d if ch == '\n' else 0xff09 if ch == '\t' else ord(ch) if 32 <= ord(ch) < 256 and not 126 < ord(ch) < 160 else 0x1000000 + ord(ch)
    extra = [s for s in dict.fromkeys(map(sym, text)) if s not in way]; slots = free[:max(1, min(len(free), 40))]
    if extra and not slots: raise Exception('This keyboard has no free key for these letters.')
    def lay(part): # letters the keyboard does not have get a free key for a moment
        for c, s in zip(slots, part): X.XChangeKeyboardMapping(D, c, 2, (W * 2)(s, s), 1); way[s] = (c, 0)
        X.XSync(D, 0); time.sleep(.15)
    placed = {}
    try:
        for ch in text:
            s = sym(ch)
            if s in extra and s not in placed:
                for old in placed: way.pop(old, None)
                i = extra.index(s); placed = dict.fromkeys(extra[i:i + len(slots)]); lay(list(placed))
            c, level = way[s]
            if level: key(shift, True)
            key(c, True); key(c, False)
            if level: key(shift, False)
            time.sleep(.008)
    finally:
        if extra:
            time.sleep(.2)
            for c in slots: X.XChangeKeyboardMapping(D, c, 2, (W * 2)(0, 0), 1)
            X.XSync(D, 0)
NAMES = {'ctrl': 'Control_L', 'control': 'Control_L', 'shift': 'Shift_L', 'alt': 'Alt_L', 'enter': 'Return', 'return': 'Return', 'tab': 'Tab', 'esc': 'Escape', 'escape': 'Escape', 'backspace': 'BackSpace', 'delete': 'Delete', 'del': 'Delete', 'insert': 'Insert', 'home': 'Home', 'end': 'End', 'pageup': 'Prior', 'pagedown': 'Next', 'up': 'Up', 'down': 'Down', 'left': 'Left', 'right': 'Right', 'space': 'space', '+': 'plus', '-': 'minus', '=': 'equal', '.': 'period', ',': 'comma', '/': 'slash'}
def press(spec):
    for combo in spec.lower().split():
        codes = []
        for p in combo.split('+'):
            name = NAMES.get(p) or (p.upper() if re.match(r'f([1-9]|1[0-2])$', p) else p if re.match(r'[a-z0-9]$', p) else None); code = X.XKeysymToKeycode(D, X.XStringToKeysym(name.encode())) if name else 0
            if not code: raise Exception('Unknown key: ' + p)
            codes.append(code)
        if {'esc', 'escape'} & set(combo.split('+')): mine[0] = time.time() + .4
        for c in codes: key(c, True)
        time.sleep(.03)
        for c in reversed(codes): key(c, False)
        time.sleep(.06)

def do(q):
    op, w = q.get('op'), q.get('hwnd'); x, y = q.get('x', 0), q.get('y', 0); at = lambda *t: {'cursor': cursor(), 'inputTick': None, **({'targetCursor': list(t)} if t else {})}
    if op == 'windows': return {'windows': windows()}
    if op == 'info': return {'window': info(w)}
    if op == 'state':
        was = esc[0]
        if q.get('consumeEsc', True): esc[0] = False
        return {'cursor': cursor(), 'esc': was, 'inputTick': None, 'foreground': info(active())}
    if op == 'focus': return {'focused': focus(w), 'window': info(w)}
    if op == 'shot': return shot(q)
    if op == 'tree': return {'text': tree(w, q.get('max', 400), q.get('peek') == 1)}
    if op == 'find': return {'matches': find(w, q.get('name'))}
    if op == 'element': return {'element': describe(node(q.get('n')))}
    if op == 'focused': return {'element': focused()}
    if op == 'invoke': return {'how': invoke(node(q.get('n')))}
    if op == 'at':
        win = under(x, y); e = frame_of(win['hwnd']) if win else None
        while e: # down to the smallest control at this point
            try: k = next((k for k in (e.get_child_at_index(i) for i in reversed(range(min(400, e.get_child_count())))) if k and k.get_state_set().contains(ST.SHOWING) and (lambda b: b and b[0] <= x < b[2] and b[1] <= y < b[3])(place(k))), None)
            except GLib.Error: break
            if not k: break
            e = k
        return {'window': win, 'element': describe(e)}
    if op == 'setvalue':
        e = node(q.get('n'))
        if e.get_role() == R.PASSWORD_TEXT: raise Exception('password field')
        t = e.get_editable_text_iface()
        if not t: raise Exception('This element does not take text; click it and use type instead.')
        if not Atspi.EditableText.set_text_contents(t, q.get('text') or ''): raise Exception('This field did not take the text.')
        return {'how': 'value'}
    if op == 'click':
        go(x, y); time.sleep(.04); b = {'right': 3, 'middle': 2}.get(q.get('button'), 1)
        for _ in range(q.get('count', 1)): button(b, True); button(b, False); time.sleep(.06)
        return at(x, y)
    if op == 'drag':
        x2, y2 = q['x2'], q['y2']; go(x, y); time.sleep(.04); button(1, True)
        for i in range(1, 11): go(x + (x2 - x) * i / 10, y + (y2 - y) * i / 10); time.sleep(.025)
        button(1, False); return at(x2, y2)
    if op == 'scroll':
        go(x, y); time.sleep(.03); n = q.get('amount', 3)
        for _ in range(abs(n)): button(5 if n > 0 else 4, True); button(5 if n > 0 else 4, False); time.sleep(.01)
        return at(x, y)
    if op == 'type': write(q.get('text') or ''); return at()
    if op == 'keys': press(q.get('keys') or ''); return at()
    if op == 'executableIdentity': f = shutil.which(q.get('app') or ''); return {'originalName': os.path.basename(os.path.realpath(f)) if f else ''}
    if op == 'launch':
        app = q.get('app') or ''; f = shutil.which(app)
        if not f: # a name of the menu, such as "Text Editor"
            d = next((a for a in Gio.AppInfo.get_all() if app.lower() in ((a.get_id() or '').lower().replace('.desktop', ''), (a.get_display_name() or '').lower())), None); f = d and shutil.which(d.get_executable() or '')
        if not f: raise Exception('There is no program "%s" on this computer.' % app)
        return {'pid': subprocess.Popen([f, *shlex.split(q.get('args') or '')], start_new_session=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).pid}
    raise Exception('unknown op')
print('{"ready":true}', flush=True)
for line in sys.stdin:
    q = {}
    try: q = json.loads(line); answer = {**do(q), 'id': q.get('id'), 'ok': True}
    except Exception as e: answer = {'id': q.get('id'), 'ok': False, 'error': str(e) or type(e).__name__}
    print(json.dumps(answer), flush=True)
