#!/usr/bin/env python3
# The Linux twin of desk-app.cs: a note box, a password box, Add, Delete all.
import gi
gi.require_version('Gtk', '3.0')
from gi.repository import Gtk
w = Gtk.Window(title='DROPs Desk Test'); w.connect('destroy', Gtk.main_quit); w.set_default_size(420, 300); w.move(80, 80); b = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10, margin=20); w.add(b)
note, secret, label = Gtk.Entry(), Gtk.Entry(visibility=False), Gtk.Label(label='Count: 0'); note.get_accessible().set_name('Note'); secret.get_accessible().set_name('Password'); secret.set_input_purpose(Gtk.InputPurpose.PASSWORD); n = [0]
def add(_): n[0] += 1; label.set_text('Count: %d%s' % (n[0], ' · ' + note.get_text() if note.get_text() else ''))
plus, gone = Gtk.Button(label='Add'), Gtk.Button(label='Delete all'); plus.connect('clicked', add); gone.connect('clicked', lambda _: label.set_text('Deleted')); note.connect('activate', lambda _: label.set_text('Sent ' + note.get_text()))
for x in (note, secret, label, plus, gone): b.add(x)
w.show_all(); Gtk.main()
