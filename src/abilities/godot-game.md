---
title: a 2D or 3D game with Godot, played and checked without a window
words: godot gdscript 2d game platformer engine export scene tscn
when: \bgodot\b|\bgdscript\b
---
Godot is one program of 160 MB without installation. Is it there? godot --version, or look for Godot_v4*_console.exe. If not, ask the user, then take the file ..._win64.exe.zip from https://github.com/godotengine/godot/releases/latest and unzip it beside the project (not inside). Use the _console.exe: it prints errors. Below it is called G.
Files you write yourself: project.godot (config_version=5; [application] config/name, run/main_scene="res://main.tscn"; [display] window/size/viewport_width, viewport_height; [rendering] renderer/rendering_method="gl_compatibility" for weak computers and the web), a short main.tscn ([gd_scene load_steps=2 format=3], [ext_resource type="Script" path="res://main.gd" id="1"], [node name="Main" type="Node2D"], script = ExtResource("1")), and .gd scripts with types. Build many things in _ready() with code: long .tscn files written by hand break.
CharacterBody2D: velocity.y += 900 * dt; velocity.x = Input.get_axis("ui_left", "ui_right") * 200; if is_on_floor() and Input.is_action_just_pressed("ui_accept"): velocity.y = -380; move_and_slide(). Every body needs a CollisionShape2D. Coins are Area2D with body_entered. Changes inside a signal: call_deferred or queue_free.
New pictures and sounds: G --headless --path . --import once.
Check by playing: check.gd with extends SceneTree; func _initialize(): var m = load("res://main.tscn").instantiate(); root.add_child(m); await 40 times physics_frame; Input.action_press("ui_right"); wait again; print the place and the coins; quit(0 or 1). Run: G --headless --path . --script check.gd. Any line with ERROR or SCRIPT ERROR is a fault.
To see it: run it without --headless and save root.get_texture().get_image().save_png("user://shot.png") in the script, then read_file on the picture.
Export needs the templates of the same version (over 1 GB): ask first. Then G --headless --path . --export-release "Web" out/index.html with an export_presets.cfg.
