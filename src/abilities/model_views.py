# looks at a model: numbers and four views on one picture
# Views of DROPs: prints size and triangles of a model (glb) and draws it from four sides: blender -b --factory-startup -P model_views.py -- in.glb out
import bpy,sys,math,os
from mathutils import Vector
src,out=[os.path.abspath(p) for p in sys.argv[-2:]]; bpy.ops.wm.read_factory_settings(use_empty=True); bpy.ops.import_scene.gltf(filepath=src); S=bpy.context.scene; ms=[o for o in S.objects if o.type=='MESH']
P=[o.matrix_world@Vector(c) for o in ms for c in o.bound_box]; lo=Vector(map(min,zip(*P)));hi=Vector(map(max,zip(*P)));m=(lo+hi)/2;r=(hi-lo).length
print('MODEL size',[round(v,2) for v in hi-lo],'triangles',sum(len(o.data.loop_triangles) or sum(len(p.vertices)-2 for p in o.data.polygons) for o in ms),'bones',sum(len(o.data.bones) for o in S.objects if o.type=='ARMATURE'),'actions',[a.name for a in bpy.data.actions])
S.render.engine='BLENDER_EEVEE';S.render.resolution_x=S.render.resolution_y=480
for o in ms:
    if o.data.color_attributes and not o.data.uv_layers:
        q=bpy.data.materials.new('v');q.use_nodes=True;a=q.node_tree.nodes.new('ShaderNodeVertexColor');a.layer_name=o.data.color_attributes[0].name;b=q.node_tree.nodes['Principled BSDF'];q.node_tree.links.new(a.outputs[0],b.inputs['Base Color']);b.inputs['Roughness'].default_value=.6;o.data.materials.clear();o.data.materials.append(q)
w=bpy.data.worlds.new('w');S.world=w;w.use_nodes=True;w.node_tree.nodes['Background'].inputs[0].default_value=(.8,.85,.9,1);w.node_tree.nodes['Background'].inputs[1].default_value=.9
l=bpy.data.objects.new('l',bpy.data.lights.new('l','SUN'));l.data.energy=3;l.rotation_euler=(.7,.2,.5);S.collection.objects.link(l);c=bpy.data.objects.new('c',bpy.data.cameras.new('c'));S.collection.objects.link(c);S.camera=c
for i,a in enumerate((-.6,.9,2.5,4.1)):
    d=Vector((math.sin(a),-math.cos(a),.45)).normalized();c.location=m+d*r*1.5;c.rotation_euler=(-d).to_track_quat('-Z','Y').to_euler();S.render.filepath=f'{out}{i}.png';bpy.ops.render.render(write_still=True)
