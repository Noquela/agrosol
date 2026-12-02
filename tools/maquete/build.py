# Monta a propriedade (diorama realista) e salva farm.blend + farm.json (âncoras, cabos, módulos).
# Uso: blender -b --python build.py -- <pasta_assets> <saida.blend> [fast]
# Eixos: X = leste, Y = norte, Z = para cima. Unidades em metros.
import bpy, bmesh, math, json, os, sys, random
import numpy as np
from mathutils import Vector, Matrix

ARGS = sys.argv[sys.argv.index('--') + 1:]
ASSETS, OUT_BLEND = ARGS[0], ARGS[1]
FAST = 'fast' in ARGS[2:]  # sem a árvore pesada e com menos capim, para iterar rápido
TEX = os.path.join(ASSETS, 'tex')
random.seed(7)
np.random.seed(7)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
ROOT = scene.collection

BX, BY, BLOCK_T = 32.0, 24.0, 2.6
SHED = dict(x0=-6.0, x1=18.0, y0=-1.0, y1=9.0, eave=3.6, pitch=math.radians(14))
AVI = dict(x0=-23.0, x1=23.0, y0=-21.0, y1=-7.0, eave=2.9, pitch=math.radians(13))
MOD_W, MOD_H = 1.134, 2.278  # módulo de 585 Wp

ANCHORS = {}  # nome -> ponto no mundo
PATHS = {}  # nome -> lista de pontos (cabos, para os pulsos de energia)
MODULES = []  # cantos do vidro de cada módulo, na ordem de preenchimento


# ----------------------------------------------------------------------------
# utilidades
# ----------------------------------------------------------------------------
def coll(name, parent=None, hidden=False):
    c = bpy.data.collections.new(name)
    if not hidden:
        (parent or ROOT).children.link(c)
    return c


def obj_from(name, verts, faces, mat=None, c=None, smooth=False):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], faces)
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    (c or ROOT).objects.link(ob)
    if mat:
        me.materials.append(mat)
    if smooth:
        for p in me.polygons:
            p.use_smooth = True
    return ob


def add_bevel(ob, width=0.012, segments=2):
    m = ob.modifiers.new('bevel', 'BEVEL')
    m.width = width
    m.segments = segments
    m.limit_method = 'ANGLE'
    m.angle_limit = math.radians(40)
    m.harden_normals = True
    return ob


def box(name, size, loc, mat, rot=(0, 0, 0), bevel=0.012, c=None):
    sx, sy, sz = [s / 2 for s in size]
    v = [(-sx, -sy, -sz), (sx, -sy, -sz), (sx, sy, -sz), (-sx, sy, -sz), (-sx, -sy, sz), (sx, -sy, sz), (sx, sy, sz), (-sx, sy, sz)]
    f = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    ob = obj_from(name, v, f, mat, c)
    ob.location = loc
    ob.rotation_euler = rot
    if bevel:
        add_bevel(ob, bevel)
    return ob


def cyl(name, r1, r2, depth, loc, mat, rot=(0, 0, 0), seg=32, c=None, caps=True, smooth=True):
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=caps, cap_tris=False, segments=seg, radius1=r1, radius2=r2, depth=depth)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    (c or ROOT).objects.link(ob)
    ob.location = loc
    ob.rotation_euler = rot
    if mat:
        me.materials.append(mat)
    if smooth:
        for p in me.polygons:
            p.use_smooth = len(p.vertices) == 4
    return ob


def tube(name, pts, radius, mat, c=None, res=10, smooth_curve=False):
    """Tubo ao longo de uma polilinha (cabos, eletrodutos, canos)."""
    cu = bpy.data.curves.new(name, 'CURVE')
    cu.dimensions = '3D'
    cu.bevel_depth = radius
    cu.bevel_resolution = 3
    cu.use_fill_caps = True
    sp = cu.splines.new('NURBS' if smooth_curve else 'POLY')
    sp.points.add(len(pts) - 1)
    for p, co in zip(sp.points, pts):
        p.co = (co[0], co[1], co[2], 1)
    if smooth_curve:
        sp.use_endpoint_u = True
        sp.order_u = 3
        cu.resolution_u = res
    ob = bpy.data.objects.new(name, cu)
    (c or ROOT).objects.link(ob)
    if mat:
        cu.materials.append(mat)
    return ob


def sag(a, b, drop, n=14):
    """Pontos de um cabo pendurado entre a e b."""
    a, b = Vector(a), Vector(b)
    return [a.lerp(b, t) - Vector((0, 0, drop * 4 * t * (1 - t))) for t in [i / n for i in range(n + 1)]]


def dense(pts, step=0.25):
    """Reamostra uma polilinha em passos regulares (para exportar os caminhos)."""
    out = [Vector(pts[0])]
    for a, b in zip(pts[:-1], pts[1:]):
        a, b = Vector(a), Vector(b)
        n = max(1, int((b - a).length / step))
        out += [a.lerp(b, i / n) for i in range(1, n + 1)]
    return out


# ----------------------------------------------------------------------------
# materiais
# ----------------------------------------------------------------------------
def img(path, non_color=False):
    im = bpy.data.images.load(path, check_existing=True)
    if non_color:
        im.colorspace_settings.name = 'Non-Color'
    return im


def tex_file(tex, short):
    for ext in ('jpg', 'png'):
        p = os.path.join(TEX, tex, '%s.%s' % (short, ext))
        if os.path.exists(p):
            return p
    return None


def pbr(name, tex, scale=1.0, rot=0.0, tint=None, tint_fac=0.0, sat=1.0, val=1.0, rough=1.0, bump=0.02, metallic=0.0, uv=False):
    """Material PBR com textura fotográfica em projeção de caixa (não depende de UV)."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    N, L = m.node_tree.nodes, m.node_tree.links
    bsdf = N['Principled BSDF']
    tc = N.new('ShaderNodeTexCoord')
    mp = N.new('ShaderNodeMapping')
    mp.inputs['Scale'].default_value = (1 / scale, 1 / scale, 1 / scale)
    mp.inputs['Rotation'].default_value = (0, 0, rot)
    L.new(tc.outputs['UV' if uv else 'Object'], mp.inputs['Vector'])

    def tex_node(short, non_color):
        path = tex_file(tex, short)
        if not path:
            return None
        t = N.new('ShaderNodeTexImage')
        t.image = img(path, non_color)
        if not uv:
            t.projection = 'BOX'
            t.projection_blend = 0.2
        L.new(mp.outputs['Vector'], t.inputs['Vector'])
        return t

    d = tex_node('diff', False)
    hsv = N.new('ShaderNodeHueSaturation')
    hsv.inputs['Saturation'].default_value = sat
    hsv.inputs['Value'].default_value = val
    L.new(d.outputs['Color'], hsv.inputs['Color'])
    color = hsv.outputs['Color']
    if tint is not None:
        mix = N.new('ShaderNodeMix')
        mix.data_type = 'RGBA'
        mix.blend_type = 'MULTIPLY'
        mix.inputs[0].default_value = tint_fac
        mix.inputs[7].default_value = (*tint, 1)
        L.new(color, mix.inputs[6])
        color = mix.outputs[2]
    L.new(color, bsdf.inputs['Base Color'])
    r = tex_node('rough', True)
    if r:
        mul = N.new('ShaderNodeMath')
        mul.operation = 'MULTIPLY'
        mul.use_clamp = True
        mul.inputs[1].default_value = rough
        L.new(r.outputs['Color'], mul.inputs[0])
        L.new(mul.outputs[0], bsdf.inputs['Roughness'])
    h = tex_node('disp', True)
    if h and bump:
        b = N.new('ShaderNodeBump')
        b.inputs['Strength'].default_value = 1.0
        b.inputs['Distance'].default_value = bump
        L.new(h.outputs['Color'], b.inputs['Height'])
        L.new(b.outputs['Normal'], bsdf.inputs['Normal'])
    bsdf.inputs['Metallic'].default_value = metallic
    m['base_color_out'] = 1
    return m


def flat(name, color, rough=0.5, metallic=0.0, emit=None, emit_strength=0.0, coat=0.0, noise_bump=0.0, alpha=1.0, transmission=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    N, L = m.node_tree.nodes, m.node_tree.links
    b = N['Principled BSDF']
    b.inputs['Base Color'].default_value = (*color, 1)
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metallic
    b.inputs['Coat Weight'].default_value = coat
    b.inputs['Transmission Weight'].default_value = transmission
    b.inputs['Alpha'].default_value = alpha
    if emit:
        b.inputs['Emission Color'].default_value = (*emit, 1)
        b.inputs['Emission Strength'].default_value = emit_strength
    if noise_bump:
        tcn = N.new('ShaderNodeTexCoord')
        nz = N.new('ShaderNodeTexNoise')
        nz.inputs['Scale'].default_value = 6.0
        nz.inputs['Detail'].default_value = 6.0
        L.new(tcn.outputs['Object'], nz.inputs['Vector'])
        bp = N.new('ShaderNodeBump')
        bp.inputs['Distance'].default_value = noise_bump
        L.new(nz.outputs['Fac'], bp.inputs['Height'])
        L.new(bp.outputs['Normal'], b.inputs['Normal'])
        # sujeira leve: variação de rugosidade
        mr = N.new('ShaderNodeMapRange')
        mr.inputs['To Min'].default_value = max(0.0, rough - 0.12)
        mr.inputs['To Max'].default_value = min(1.0, rough + 0.18)
        L.new(nz.outputs['Fac'], mr.inputs['Value'])
        L.new(mr.outputs['Result'], b.inputs['Roughness'])
    return m


M = {}


def make_materials():
    M['roof'] = pbr('telha_zinco', 'corrugated_iron', scale=1.5, rot=math.pi / 2, rough=1.0, bump=0.05, metallic=0.9, val=0.82, sat=0.7)
    M['roof_old'] = pbr('telha_ondulada', 'worn_corrugated_iron', scale=2.2, rot=math.pi / 2, rough=1.0, bump=0.05, metallic=0.55, val=1.0, sat=0.75)
    M['plaster'] = pbr('reboco_pintado', 'painted_plaster_wall', scale=2.4, tint=(1.0, 0.96, 0.86), tint_fac=1.0, val=1.45, sat=0.6, bump=0.004)
    M['plaster_green'] = pbr('barrado_verde', 'painted_plaster_wall', scale=2.4, tint=(0.13, 0.38, 0.25), tint_fac=1.0, val=1.35, sat=0.2, bump=0.004)
    M['block'] = pbr('mureta', 'grey_plaster', scale=2.0, val=1.2, sat=0.6, bump=0.008)
    M['floor'] = pbr('piso_concreto', 'concrete_floor_worn_001', scale=3.0, val=1.05, bump=0.006)
    M['concrete'] = pbr('concreto', 'concrete_floor_worn_001', scale=1.6, val=0.95, bump=0.008)
    M['wood'] = pbr('madeira', 'brown_planks_05', scale=1.4, val=0.85, bump=0.01)
    M['soil_side'] = pbr('corte_de_solo', 'excavated_soil_wall', scale=4.0, tint=(1.0, 0.72, 0.6), tint_fac=0.55, val=0.9, bump=0.12)
    M['steel'] = flat('aco_pintado', (0.34, 0.37, 0.38), rough=0.55, metallic=0.9, noise_bump=0.002)
    M['galv'] = flat('galvanizado', (0.62, 0.64, 0.66), rough=0.38, metallic=1.0, noise_bump=0.003)
    M['alu'] = flat('aluminio', (0.78, 0.79, 0.8), rough=0.3, metallic=1.0)
    M['inox'] = flat('inox', (0.8, 0.8, 0.8), rough=0.22, metallic=1.0, noise_bump=0.001)
    M['pvc'] = flat('pvc_cinza', (0.55, 0.57, 0.58), rough=0.45)
    M['pvc_white'] = flat('pvc_branco', (0.86, 0.86, 0.83), rough=0.4)
    M['cable'] = flat('cabo_preto', (0.02, 0.02, 0.02), rough=0.5)
    M['cable_red'] = flat('cabo_vermelho', (0.5, 0.03, 0.02), rough=0.45)
    M['tank_blue'] = flat('caixa_dagua', (0.03, 0.2, 0.55), rough=0.42, noise_bump=0.004)
    M['tarp'] = flat('cortina_azul', (0.04, 0.2, 0.5), rough=0.4, noise_bump=0.03, transmission=0.0)
    M['inv_body'] = flat('inversor_corpo', (0.86, 0.87, 0.87), rough=0.42, noise_bump=0.0008)
    M['inv_dark'] = flat('inversor_base', (0.1, 0.11, 0.12), rough=0.5)
    M['box_grey'] = flat('caixa_cinza', (0.62, 0.64, 0.64), rough=0.5, noise_bump=0.001)
    M['red'] = flat('vermelho', (0.7, 0.04, 0.03), rough=0.4)
    M['yellow'] = flat('amarelo', (0.95, 0.65, 0.02), rough=0.45)
    M['screen'] = flat('visor', (0.01, 0.03, 0.02), rough=0.15, emit=(0.25, 1.0, 0.55), emit_strength=1.6)
    M['led_green'] = flat('led_verde', (0.0, 0.4, 0.1), rough=0.3, emit=(0.1, 1.0, 0.3), emit_strength=6.0)
    M['rubber'] = flat('borracha', (0.03, 0.03, 0.03), rough=0.8)
    M['glass_win'] = flat('vidro_janela', (0.55, 0.65, 0.7), rough=0.05, metallic=0.0, coat=1.0)
    M['lamp_emit'] = flat('lampada', (1.0, 0.9, 0.7), rough=0.4, emit=(1.0, 0.72, 0.42), emit_strength=0.0)
    M['fan'] = flat('exaustor', (0.5, 0.52, 0.54), rough=0.45, metallic=0.9, noise_bump=0.002)
    M['pad'] = flat('painel_evaporativo', (0.32, 0.22, 0.13), rough=0.9, noise_bump=0.02)
    M['label'] = flat('etiqueta', (0.9, 0.9, 0.88), rough=0.6)
    M['door'] = flat('portao', (0.1, 0.27, 0.19), rough=0.5, metallic=0.6, noise_bump=0.004)


def module_material():
    """Vidro do módulo: células monocristalinas meio-corte com barramentos, sob vidro com reflexo."""
    w, h = 384, 768
    a = np.zeros((h, w, 4), np.float32)
    a[..., 3] = 1
    a[..., 0:3] = (0.2, 0.21, 0.23)  # fundo entre células
    cols, rows = 6, 24
    m = 6
    cw = (w - 2 * m) / cols
    ch = (h - 2 * m) / rows
    for r in range(rows):
        for c in range(cols):
            x0, x1 = int(m + c * cw + 1.2), int(m + (c + 1) * cw - 1.2)
            y0, y1 = int(m + r * ch + 1.0), int(m + (r + 1) * ch - 1.0)
            shade = 0.9 + 0.2 * np.random.rand()
            a[y0:y1, x0:x1, 0:3] = (0.012 * shade, 0.02 * shade, 0.045 * shade)
            for k in range(1, 10):  # barramentos finos
                xb = int(x0 + (x1 - x0) * k / 10)
                a[y0:y1, xb:xb + 1, 0:3] = (0.06, 0.065, 0.08)
    # divisão do meio-corte um pouco mais larga
    a[h // 2 - 2:h // 2 + 2, :, 0:3] = (0.24, 0.25, 0.27)
    im = bpy.data.images.new('celulas', w, h, alpha=True)
    im.pixels = a.ravel().tolist()
    im.pack()
    m_ = bpy.data.materials.new('modulo_vidro')
    m_.use_nodes = True
    N, L = m_.node_tree.nodes, m_.node_tree.links
    b = N['Principled BSDF']
    t = N.new('ShaderNodeTexImage')
    t.image = im
    L.new(t.outputs['Color'], b.inputs['Base Color'])
    b.inputs['Roughness'].default_value = 0.28
    b.inputs['Coat Weight'].default_value = 0.4
    b.inputs['Coat Roughness'].default_value = 0.04
    b.inputs['Coat IOR'].default_value = 1.4
    b.inputs['Specular IOR Level'].default_value = 0.35
    return m_


def ground_material(mask_img):
    """Solo: capim, terra batida vermelha, estrada e terra de lavoura, misturados por máscara."""
    m = bpy.data.materials.new('solo')
    m.use_nodes = True
    N, L = m.node_tree.nodes, m.node_tree.links
    bsdf = N['Principled BSDF']
    tc = N.new('ShaderNodeTexCoord')
    mk = N.new('ShaderNodeTexImage')
    mk.image = mask_img
    mk.extension = 'EXTEND'
    L.new(tc.outputs['UV'], mk.inputs['Vector'])
    sep = N.new('ShaderNodeSeparateColor')
    L.new(mk.outputs['Color'], sep.inputs['Color'])

    def layer(tex, scale, val=1.0, sat=1.0, tint=None):
        mp = N.new('ShaderNodeMapping')
        mp.inputs['Scale'].default_value = (1 / scale,) * 3
        mp.inputs['Rotation'].default_value = (0, 0, random.random() * 3)
        L.new(tc.outputs['Object'], mp.inputs['Vector'])
        out = {}
        for short, nc in (('diff', False), ('rough', True), ('disp', True)):
            p = tex_file(tex, short)
            t = N.new('ShaderNodeTexImage')
            t.image = img(p, nc)
            L.new(mp.outputs['Vector'], t.inputs['Vector'])
            out[short] = t.outputs['Color']
        hsv = N.new('ShaderNodeHueSaturation')
        hsv.inputs['Saturation'].default_value = sat
        hsv.inputs['Value'].default_value = val
        L.new(out['diff'], hsv.inputs['Color'])
        out['diff'] = hsv.outputs['Color']
        if tint:
            mx = N.new('ShaderNodeMix')
            mx.data_type = 'RGBA'
            mx.blend_type = 'MULTIPLY'
            mx.inputs[0].default_value = 1.0
            mx.inputs[7].default_value = (*tint, 1)
            L.new(out['diff'], mx.inputs[6])
            out['diff'] = mx.outputs[2]
        return out

    grass = layer('aerial_grass_rock', 7.0, val=0.8, sat=1.15, tint=(0.62, 0.9, 0.42))
    dirt = layer('red_laterite_soil_stones', 3.6, val=1.0, sat=0.95)
    road = layer('red_dirt_mud_01', 4.5, val=0.95, sat=0.85)
    crop = layer('farm_soil', 3.0, val=0.9, sat=1.0, tint=(1.0, 0.72, 0.6))

    def blend(a, b, fac, key):
        if key == 'diff':
            mx = N.new('ShaderNodeMix')
            mx.data_type = 'RGBA'
            L.new(fac, mx.inputs[0])
            L.new(a, mx.inputs[6])
            L.new(b, mx.inputs[7])
            return mx.outputs[2]
        mx = N.new('ShaderNodeMix')
        mx.data_type = 'RGBA'
        L.new(fac, mx.inputs[0])
        L.new(a, mx.inputs[6])
        L.new(b, mx.inputs[7])
        return mx.outputs[2]

    res = {}
    for key in ('diff', 'rough', 'disp'):
        x = blend(grass[key], dirt[key], sep.outputs[0], key)
        x = blend(x, crop[key], sep.outputs[2], key)
        x = blend(x, road[key], sep.outputs[1], key)
        res[key] = x
    # trilhas de pneu (canal alfa): terra mais compactada e clara
    tr = N.new('ShaderNodeMix')
    tr.data_type = 'RGBA'
    tr.blend_type = 'MULTIPLY'
    tr.inputs[7].default_value = (0.72, 0.68, 0.66, 1)
    L.new(mk.outputs['Alpha'], tr.inputs[0])
    L.new(res['diff'], tr.inputs[6])
    L.new(tr.outputs[2], bsdf.inputs['Base Color'])
    L.new(res['rough'], bsdf.inputs['Roughness'])
    bp = N.new('ShaderNodeBump')
    bp.inputs['Distance'].default_value = 0.09
    L.new(res['disp'], bp.inputs['Height'])
    L.new(bp.outputs['Normal'], bsdf.inputs['Normal'])
    return m


# ----------------------------------------------------------------------------
# terreno
# ----------------------------------------------------------------------------
MASK_W, MASK_H = 640, 480


def world_to_mask(x, y):
    return (x + BX) / (2 * BX) * MASK_W, (y + BY) / (2 * BY) * MASK_H


def blur(a, k):
    ker = np.ones(k, np.float32) / k
    a = np.apply_along_axis(lambda r: np.convolve(r, ker, mode='same'), 1, a)
    return np.apply_along_axis(lambda r: np.convolve(r, ker, mode='same'), 0, a)


def noise_field(scale):
    small = np.random.rand(MASK_H // scale + 2, MASK_W // scale + 2).astype(np.float32)
    big = np.kron(small, np.ones((scale, scale), np.float32))[:MASK_H, :MASK_W]
    return blur(big, scale)


def rect_mask(x0, x1, y0, y1, soft=6):
    a = np.zeros((MASK_H, MASK_W), np.float32)
    u0, v0 = world_to_mask(x0, y0)
    u1, v1 = world_to_mask(x1, y1)
    a[int(max(0, v0)):int(min(MASK_H, v1)), int(max(0, u0)):int(min(MASK_W, u1))] = 1
    return blur(a, soft)


def build_masks():
    n1 = noise_field(16)
    n2 = noise_field(5)
    edge = (n1 - 0.5) * 0.9 + (n2 - 0.5) * 0.5

    def organic(a):
        return np.clip((a + edge * 0.6 - 0.5) * 6 + 0.5, 0, 1)

    yard = np.maximum(rect_mask(-10.5, 23.5, -5.0, 13.4, 14), rect_mask(-25.5, 25.5, -23.0, -5.0, 14))
    yard = np.maximum(yard, rect_mask(-12.5, -6.5, 9.0, 14.5, 10))
    road = np.maximum(rect_mask(-40, 40, 14.4, 19.2, 8), rect_mask(18.5, 23.5, 12.5, 15.0, 8))
    crop = rect_mask(-31.0, -14.0, -1.4, 11.4, 8)
    tracks = np.maximum(rect_mask(-40, 40, 15.55, 16.15, 5), rect_mask(-40, 40, 17.45, 18.05, 5)) * (0.5 + n2)
    rgba = np.zeros((MASK_H, MASK_W, 4), np.float32)
    rgba[..., 0] = organic(yard)
    rgba[..., 1] = organic(road)
    rgba[..., 2] = organic(crop)
    rgba[..., 3] = np.clip(tracks, 0, 1)
    im = bpy.data.images.new('mascara_solo', MASK_W, MASK_H, alpha=True)
    im.colorspace_settings.name = 'Non-Color'
    im.pixels = rgba.ravel().tolist()
    im.pack()
    grass = np.clip(1 - rgba[..., 0] - rgba[..., 1] - rgba[..., 2], 0, 1)
    return im, grass


def build_ground(mask_img):
    c = coll('terreno')
    top = obj_from('solo', [(-BX, -BY, 0), (BX, -BY, 0), (BX, BY, 0), (-BX, BY, 0)], [(0, 1, 2, 3)], ground_material(mask_img), c)
    uv = top.data.uv_layers.new(name='UV')
    for loop, co in zip(top.data.loops, [(0, 0), (1, 0), (1, 1), (0, 1)]):
        uv.data[loop.index].uv = co
    # bloco de terra em corte, com a borda de cima levemente arredondada
    side = box('corte', (2 * BX, 2 * BY, BLOCK_T), (0, 0, -BLOCK_T / 2 - 0.004), M['soil_side'], bevel=0.0, c=c)
    add_bevel(side, 0.16, 3)
    return top


# ----------------------------------------------------------------------------
# edificações
# ----------------------------------------------------------------------------
def gable_wall(name, x, y0, y1, eave, ridge_z, thick, mat, c, band=None):
    """Parede de oitão (pentágono) no plano X = x."""
    ym = (y0 + y1) / 2
    prof = [(y0, 0), (y1, 0), (y1, eave), (ym, ridge_z), (y0, eave)]
    v = [(x - thick / 2, y, z) for y, z in prof] + [(x + thick / 2, y, z) for y, z in prof]
    f = [(0, 1, 2, 3, 4), (9, 8, 7, 6, 5)] + [(i, (i + 1) % 5, 5 + (i + 1) % 5, 5 + i) for i in range(5)]
    ob = obj_from(name, v, f, mat, c)
    add_bevel(ob, 0.008)
    if band:
        box(name + '_barrado', (thick + 0.012, y1 - y0 + 0.012, band), (x, ym, band / 2), M['plaster_green'], bevel=0.004, c=c)
    return ob


def roof(name, b, mat, c, over_eave=0.7, over_gable=0.5, thick=0.045):
    """Telhado de duas águas com cumeeira ao longo de X. Devolve dados das águas."""
    yr = (b['y0'] + b['y1']) / 2
    half = (b['y1'] - b['y0']) / 2
    p = b['pitch']
    zr = b['eave'] + half * math.tan(p)
    W = half / math.cos(p) + over_eave
    Lx = b['x1'] - b['x0'] + 2 * over_gable
    cx = (b['x0'] + b['x1']) / 2
    slopes = {}
    for side, sgn in (('norte', 1), ('sul', -1)):
        cy = yr + sgn * (W / 2) * math.cos(p)
        cz = zr - (W / 2) * math.sin(p) + thick
        ob = box('%s_%s' % (name, side), (Lx, W, thick), (cx, cy, cz), mat, rot=(-sgn * p, 0, 0), bevel=0.004, c=c)
        slopes[side] = dict(ridge=Vector((cx, yr, zr + thick * 1.5)), down=Vector((0, sgn * math.cos(p), -math.sin(p))), W=W, Lx=Lx, x0=b['x0'] - over_gable)
        # terças sob a telha
        for k in range(1, 5):
            t = k / 5
            box('%s_terca_%s%d' % (name, side, k), (Lx - 0.1, 0.06, 0.12), (cx, yr + sgn * W * t * math.cos(p), zr - W * t * math.sin(p) - 0.075), M['steel'], rot=(-sgn * p, 0, 0), bevel=0.004, c=c)
    # cumeeira
    cap = box(name + '_cumeeira', (Lx, 0.5, 0.03), (cx, yr, zr + thick + 0.035), mat, bevel=0.01, c=c)
    return slopes, zr, yr


def truss(name, x, b, zr, c):
    """Tesoura metálica simples."""
    y0, y1, e = b['y0'], b['y1'], b['eave']
    ym = (y0 + y1) / 2
    t = 0.07
    box(name + '_banzo_inf', (t, y1 - y0, t), (x, ym, e - 0.08), M['steel'], bevel=0.004, c=c)
    half = (y1 - y0) / 2
    L = half / math.cos(b['pitch'])
    for sgn in (1, -1):
        box(name + '_banzo_sup%d' % sgn, (t, L, t), (x, ym + sgn * half / 2, (e + zr) / 2 - 0.12), M['steel'], rot=(-sgn * b['pitch'], 0, 0), bevel=0.004, c=c)
        for k in (0.33, 0.66):
            yy = ym + sgn * half * k
            zt = zr - half * k * math.tan(b['pitch']) - 0.14
            box(name + '_mont%d%.0f' % (sgn, k * 100), (t * 0.8, t * 0.8, zt - e + 0.08), (x, yy, (zt + e - 0.08) / 2), M['steel'], bevel=0.003, c=c)
    box(name + '_pendural', (t * 0.8, t * 0.8, zr - e - 0.1), (x, ym, (zr + e) / 2 - 0.1), M['steel'], bevel=0.003, c=c)


def build_shed():
    c = coll('galpao')
    b = SHED
    x0, x1, y0, y1, e = b['x0'], b['x1'], b['y0'], b['y1'], b['eave']
    cx, ym = (x0 + x1) / 2, (y0 + y1) / 2
    # piso com calçada na frente aberta
    box('piso', (x1 - x0 + 0.6, y1 - y0 + 1.6, 0.14), (cx, ym + 0.5, 0.07), M['floor'], bevel=0.02, c=c)
    slopes, zr, yr = roof('telhado_galpao', b, M['roof'], c)
    # parede dos fundos (sul) e oitões
    box('parede_sul', (x1 - x0, 0.2, e), (cx, y0 + 0.1, e / 2), M['plaster'], bevel=0.008, c=c)
    box('parede_sul_barrado', (x1 - x0 + 0.01, 0.212, 1.0), (cx, y0 + 0.1, 0.5), M['plaster_green'], bevel=0.004, c=c)
    gable_wall('oitao_oeste', x0 + 0.1, y0, y1, e, zr - 0.03, 0.2, M['plaster'], c, band=1.0)
    gable_wall('oitao_leste', x1 - 0.1, y0, y1, e, zr - 0.03, 0.2, M['plaster'], c, band=1.0)
    # pilares de concreto na frente aberta e tesouras
    n = 6
    for i in range(n + 1):
        x = x0 + 0.15 + (x1 - x0 - 0.3) * i / n
        if 0 < i < n:
            box('pilar_%d' % i, (0.22, 0.28, e - 0.05), (x, y1 - 0.14, (e - 0.05) / 2), M['concrete'], bevel=0.015, c=c)
            truss('tesoura_%d' % i, x, b, zr, c)
    # viga de borda na frente aberta e calha
    box('viga_frente', (x1 - x0, 0.16, 0.3), (cx, y1 - 0.1, e - 0.15), M['concrete'], bevel=0.012, c=c)
    gy = y1 + 0.62
    gz = e - 0.7 * math.tan(b['pitch']) - 0.07
    tube('calha_frente', [(x0 - 0.5, gy, gz), (x1 + 0.5, gy, gz)], 0.075, M['galv'], c)
    tube('condutor_calha', [(x1 + 0.42, gy, gz), (x1 + 0.42, gy - 0.5, gz - 0.4), (x1 + 0.42, y1 - 0.02, gz - 0.9), (x1 + 0.42, y1 - 0.02, 0.2)], 0.05, M['galv'], c)
    return slopes, zr, yr, c


def build_aviary():
    c = coll('aviario')
    b = AVI
    x0, x1, y0, y1, e = b['x0'], b['x1'], b['y0'], b['y1'], b['eave']
    cx, ym = (x0 + x1) / 2, (y0 + y1) / 2
    box('piso_aviario', (x1 - x0 + 1.2, y1 - y0 + 1.2, 0.1), (cx, ym, 0.05), M['floor'], bevel=0.02, c=c)
    slopes, zr, yr = roof('telhado_aviario', b, M['roof_old'], c, over_eave=0.9)
    gable_wall('av_oitao_oeste', x0 + 0.09, y0, y1, e, zr - 0.03, 0.18, M['plaster'], c, band=0.8)
    gable_wall('av_oitao_leste', x1 - 0.09, y0, y1, e, zr - 0.03, 0.18, M['plaster'], c, band=0.8)
    for sgn, y in ((1, y1), (-1, y0)):
        yy = y - sgn * 0.09
        box('av_mureta_%d' % sgn, (x1 - x0, 0.18, 0.5), (cx, yy, 0.25), M['block'], bevel=0.008, c=c)
        box('av_viga_%d' % sgn, (x1 - x0, 0.14, 0.18), (cx, yy, e - 0.09), M['concrete'], bevel=0.01, c=c)
        nposts = 15
        for i in range(nposts + 1):
            x = x0 + 0.1 + (x1 - x0 - 0.2) * i / nposts
            box('av_pilar_%d_%d' % (sgn, i), (0.15, 0.16, e - 0.5), (x, yy, 0.5 + (e - 0.5) / 2), M['concrete'], bevel=0.01, c=c)
        # cortina azul (lona), levemente ondulada, recolhida deixando uma faixa de tela em cima
        me = bpy.data.meshes.new('cortina')
        bm = bmesh.new()
        nx, nz = 180, 6
        zc0, zc1 = 0.5, e - 0.75
        grid = [[bm.verts.new((x0 + 0.2 + (x1 - x0 - 0.4) * i / nx, yy + sgn * (0.06 + 0.035 * math.sin(i * 0.9) * math.sin(j * 1.3 + i * 0.21)), zc0 + (zc1 - zc0) * j / nz)) for j in range(nz + 1)] for i in range(nx + 1)]
        for i in range(nx):
            for j in range(nz):
                bm.faces.new((grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]))
        bm.to_mesh(me)
        bm.free()
        ob = bpy.data.objects.new('av_cortina_%d' % sgn, me)
        c.objects.link(ob)
        me.materials.append(M['tarp'])
        for p in me.polygons:
            p.use_smooth = True
        # rolo da cortina recolhida
        tube('av_rolo_%d' % sgn, [(x0 + 0.2, yy + sgn * 0.1, zc1 + 0.06), (x1 - 0.2, yy + sgn * 0.1, zc1 + 0.06)], 0.07, M['tarp'], c)
    # exaustores no oitão leste
    for k in range(4):
        y = y0 + 1.9 + k * (y1 - y0 - 3.8) / 3
        box('exaustor_caixa_%d' % k, (0.5, 1.5, 1.5), (x1 + 0.2, y, 1.35), M['fan'], bevel=0.02, c=c)
        cyl('exaustor_aro_%d' % k, 0.66, 0.72, 0.16, (x1 + 0.5, y, 1.35), M['fan'], rot=(0, math.pi / 2, 0), c=c)
        cyl('exaustor_fundo_%d' % k, 0.64, 0.64, 0.02, (x1 + 0.44, y, 1.35), M['inv_dark'], rot=(0, math.pi / 2, 0), c=c)
        for j in range(6):
            a = j * math.pi / 3 + k
            box('exaustor_pa_%d_%d' % (k, j), (0.02, 0.24, 0.6), (x1 + 0.5, y + 0.3 * math.sin(a), 1.35 + 0.3 * math.cos(a)), M['galv'], rot=(-a, 0, 0.35), bevel=0.004, c=c)
    # painéis evaporativos e portão no oitão oeste
    for sgn in (1, -1):
        box('painel_evap_%d' % sgn, (0.16, 3.6, 1.7), (x0 - 0.1, ym + sgn * 4.3, 1.45), M['pad'], bevel=0.01, c=c)
    box('av_portao', (0.08, 3.0, 2.5), (x0 - 0.06, ym, 1.25), M['door'], bevel=0.01, c=c)
    return slopes, zr, yr, c


def build_silo():
    c = coll('silo')
    x, y = -27.2, -3.6
    r, hleg, hcyl = 1.45, 2.0, 3.6
    cyl('silo_corpo', r, r, hcyl, (x, y, hleg + 1.3 + hcyl / 2), M['galv'], seg=48, c=c)
    cyl('silo_teto', r + 0.04, 0.2, 0.9, (x, y, hleg + 1.3 + hcyl + 0.45), M['galv'], seg=48, c=c)
    cyl('silo_funil', 0.22, r, 1.3, (x, y, hleg + 0.65), M['galv'], seg=48, c=c)
    for k in range(5):
        cyl('silo_cinta_%d' % k, r + 0.02, r + 0.02, 0.05, (x, y, hleg + 1.5 + k * 0.8), M['galv'], seg=48, c=c)
    for a in (45, 135, 225, 315):
        ax, ay = math.cos(math.radians(a)), math.sin(math.radians(a))
        box('silo_perna_%d' % a, (0.1, 0.1, hleg + 1.5), (x + ax * (r - 0.05), y + ay * (r - 0.05), (hleg + 1.5) / 2), M['galv'], bevel=0.006, c=c)
    box('silo_base', (3.6, 3.6, 0.12), (x, y, 0.06), M['concrete'], bevel=0.02, c=c)
    # rosca de descarga até o aviário
    tube('silo_rosca', [(x, y, hleg + 0.1), (x + 1.5, y - 1.2, 1.9), (x + 4.4, y - 3.2, 2.6)], 0.09, M['pvc_white'], c)


def build_water_tank():
    c = coll('caixa_dagua')
    x, y = 21.6, 2.4
    h = 3.4
    for dx in (-0.75, 0.75):
        for dy in (-0.75, 0.75):
            box('torre_perna_%s%s' % (dx, dy), (0.12, 0.12, h), (x + dx, y + dy, h / 2), M['wood'], bevel=0.008, c=c)
    for z in (1.1, 2.3):
        for dx in (-0.75, 0.75):
            box('torre_trav_x%s%s' % (dx, z), (0.06, 1.6, 0.1), (x + dx, y, z), M['wood'], bevel=0.005, c=c)
        for dy in (-0.75, 0.75):
            box('torre_trav_y%s%s' % (dy, z), (1.6, 0.06, 0.1), (x, y + dy, z), M['wood'], bevel=0.005, c=c)
    box('torre_deck', (1.9, 1.9, 0.08), (x, y, h + 0.04), M['wood'], bevel=0.008, c=c)
    cyl('caixa', 0.72, 0.9, 1.15, (x, y, h + 0.08 + 0.575), M['tank_blue'], seg=40, c=c)
    cyl('caixa_tampa', 0.93, 0.6, 0.16, (x, y, h + 0.08 + 1.15 + 0.08), M['tank_blue'], seg=40, c=c)
    # bomba e tubulação do kit autolimpante até a cumeeira
    box('bomba_base', (0.5, 0.35, 0.08), (x - 1.6, y + 0.2, 0.04), M['concrete'], bevel=0.01, c=c)
    cyl('bomba_motor', 0.13, 0.13, 0.36, (x - 1.6, y + 0.2, 0.24), M['door'], rot=(0, math.pi / 2, 0), seg=24, c=c)
    cyl('bomba_voluta', 0.15, 0.15, 0.12, (x - 1.86, y + 0.2, 0.24), M['inv_dark'], rot=(0, math.pi / 2, 0), seg=24, c=c)
    return c, (x, y, h)


def build_modules(shed_slopes, avi_slopes):
    """Módulos na água norte do galpão (2 fileiras) e do aviário (3 fileiras), na ordem de preenchimento."""
    c = coll('modulos')
    glass = module_material()
    frame_t = 0.035
    gap = 0.022

    def place(slope, rows, margin_x, start_x, ncols, tag):
        down = slope['down']
        right = Vector((1, 0, 0))
        normal = right.cross(down).normalized()
        if normal.z < 0:
            normal = -normal
        top_margin = 0.35
        for col in range(ncols):
            for row in range(rows):
                u = start_x + margin_x + col * (MOD_W + gap) + MOD_W / 2
                v = top_margin + row * (MOD_H + gap) + MOD_H / 2
                center = Vector((u, slope['ridge'].y, slope['ridge'].z)) + down * v + normal * 0.075
                rot = Matrix((right, down, normal)).transposed().to_4x4()
                name = 'mod_%s_%03d' % (tag, len(MODULES))
                fr = box(name + '_quadro', (MOD_W, MOD_H, frame_t), (0, 0, 0), M['alu'], bevel=0.003, c=c)
                fr.matrix_world = Matrix.Translation(center) @ rot
                gl = obj_from(name + '_vidro', [(-MOD_W / 2 + 0.012, -MOD_H / 2 + 0.012, 0), (MOD_W / 2 - 0.012, -MOD_H / 2 + 0.012, 0), (MOD_W / 2 - 0.012, MOD_H / 2 - 0.012, 0), (-MOD_W / 2 + 0.012, MOD_H / 2 - 0.012, 0)], [(0, 1, 2, 3)], glass, c)
                uv = gl.data.uv_layers.new(name='UV')
                for loop, co in zip(gl.data.loops, [(0, 0), (1, 0), (1, 1), (0, 1)]):
                    uv.data[loop.index].uv = co
                gl.matrix_world = Matrix.Translation(center + normal * (frame_t / 2 + 0.0015)) @ rot
                fr['mod_index'] = len(MODULES)
                gl['mod_index'] = len(MODULES)
                for off in (-0.24, 0.24):
                    rl = box(name + '_trilho%.0f' % (off * 100), (MOD_W + gap, 0.04, 0.045), (0, 0, 0), M['alu'], bevel=0.003, c=c)
                    rl.matrix_world = Matrix.Translation(center + down * (MOD_H * off) - normal * 0.04) @ rot
                    rl['mod_index'] = len(MODULES)
                corners = [center + normal * 0.03 + right * sx * MOD_W / 2 + down * sy * MOD_H / 2 for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
                MODULES.append([list(p) for p in corners])
    sn = shed_slopes['norte']
    ncols = int((SHED['x1'] - SHED['x0'] - 0.4) // (MOD_W + gap))
    place(sn, 2, 0.2 + ((SHED['x1'] - SHED['x0'] - 0.4) - ncols * (MOD_W + gap)) / 2, SHED['x0'], ncols, 'g')
    an = avi_slopes['norte']
    ncols_a = int((AVI['x1'] - AVI['x0'] - 0.6) // (MOD_W + gap))
    place(an, 3, 0.3 + ((AVI['x1'] - AVI['x0'] - 0.6) - ncols_a * (MOD_W + gap)) / 2, AVI['x0'], ncols_a, 'a')
    ANCHORS['roof'] = list(sn['ridge'] + sn['down'] * 2.6 + Vector((6.0, 0, 0.4)))
    ANCHORS['panels'] = ANCHORS['roof']
    return c, ncols * 2


# ----------------------------------------------------------------------------
# biblioteca de modelos (Poly Haven)
# ----------------------------------------------------------------------------
LIB = {}


def import_asset(aid):
    """Importa um glTF para uma coleção fora da cena; devolve {nome_do_objeto: objeto}."""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(ASSETS, 'models', aid, aid + '.gltf'))
    bpy.context.view_layer.update()
    new = [o for o in bpy.data.objects if o not in before]
    for o in new:
        o.matrix_world = o.matrix_world.copy()
    for o in new:
        for cc in list(o.users_collection):
            cc.objects.unlink(o)
    LIB[aid] = {o.name: o for o in new if o.type == 'MESH'}
    return LIB[aid]


def instance(objs, name, loc, rot_z=0.0, scale=1.0, c=None, rot=None, origin=None):
    """Coloca na cena cópias ligadas (mesma malha) de objetos da biblioteca, sem objeto-pai."""
    from mathutils import Euler
    if not isinstance(objs, (list, tuple)):
        objs = [objs]
    base = Matrix.LocRotScale(Vector(loc), Euler(rot if rot else (0, 0, rot_z)), Vector((scale, scale, scale)))
    if origin:
        base = base @ Matrix.Translation(-Vector(origin))
    out = []
    for o in objs:
        if o.type != 'MESH':
            continue
        d = bpy.data.objects.new(name + '_' + o.name, o.data)
        (c or ROOT).objects.link(d)
        d.matrix_world = base @ o.matrix_world
        out.append(d)
    return out


def lib_center(o):
    pts = [o.matrix_world @ Vector(cn) for cn in o.bound_box]
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return lo, hi


def label(text, size, loc, rot, mat, c):
    cu = bpy.data.curves.new('txt', 'FONT')
    cu.body = text
    cu.size = size
    cu.extrude = 0.0004
    cu.align_x = 'CENTER'
    cu.align_y = 'CENTER'
    ob = bpy.data.objects.new('txt_' + text[:10], cu)
    c.objects.link(ob)
    ob.location = loc
    ob.rotation_euler = rot
    cu.materials.append(mat)
    return ob


def leafy_materials():
    for m in bpy.data.materials:
        n = m.name.lower()
        if not m.use_nodes or not any(k in n for k in ('leaves', 'grass', 'weed', 'searsia_lucida', 'twigs')):
            continue
        N, L = m.node_tree.nodes, m.node_tree.links
        out = next((x for x in N if x.type == 'OUTPUT_MATERIAL'), None)
        bsdf = next((x for x in N if x.type == 'BSDF_PRINCIPLED'), None)
        if not out or not bsdf or not out.inputs['Surface'].links:
            continue
        tr = N.new('ShaderNodeBsdfTranslucent')
        if bsdf.inputs['Base Color'].links:
            L.new(bsdf.inputs['Base Color'].links[0].from_socket, tr.inputs['Color'])
        mix = N.new('ShaderNodeMixShader')
        mix.inputs[0].default_value = 0.32
        L.new(bsdf.outputs[0], mix.inputs[1])
        L.new(tr.outputs[0], mix.inputs[2])
        # mantém o recorte das folhas: a transparência continua vindo do alfa do material
        if bsdf.inputs['Alpha'].links:
            tp = N.new('ShaderNodeBsdfTransparent')
            mix2 = N.new('ShaderNodeMixShader')
            L.new(bsdf.inputs['Alpha'].links[0].from_socket, mix2.inputs[0])
            L.new(tp.outputs[0], mix2.inputs[1])
            L.new(mix.outputs[0], mix2.inputs[2])
            L.new(mix2.outputs[0], out.inputs['Surface'])
        else:
            L.new(mix.outputs[0], out.inputs['Surface'])


def build_spray(nozzles, slope):
    """Jato do kit autolimpante: gotas em arco saindo de cada bico. Duas fases, para alternar."""
    water = bpy.data.materials.new('agua_jato')
    water.use_nodes = True
    b = water.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (0.9, 0.96, 1.0, 1)
    b.inputs['Roughness'].default_value = 0.08
    b.inputs['Emission Color'].default_value = (0.85, 0.94, 1.0, 1)
    b.inputs['Emission Strength'].default_value = 1.4
    b.inputs['Alpha'].default_value = 0.75
    down = slope['down']
    for phase in ('a', 'b'):
        c = coll('jato_' + phase)
        me = bpy.data.meshes.new('jato_' + phase)
        bm = bmesh.new()
        for nz in nozzles:
            p0 = Vector(nz)
            for k in range(70):
                az = math.radians(random.uniform(-48, 48))
                elv = math.radians(random.uniform(4, 34))
                v0 = random.uniform(3.2, 6.0)
                d = Vector((math.sin(az) * math.cos(elv), math.cos(az) * math.cos(elv), math.sin(elv)))
                t = random.uniform(0.03, 1.0) ** 0.8
                tt = t * (0.45 + v0 * 0.13)
                pos = p0 + d * v0 * tt + Vector((0, 0, -4.9 * tt * tt))
                # não passa abaixo do plano do telhado
                rel = pos - slope['ridge']
                nrm = Vector((1, 0, 0)).cross(down).normalized()
                if rel.dot(nrm) < 0.1:
                    continue
                vel = d * v0 + Vector((0, 0, -9.8 * tt))
                L_ = random.uniform(0.05, 0.16)
                mat = Matrix.Translation(pos) @ vel.to_track_quat('Z', 'Y').to_matrix().to_4x4()
                bmesh.ops.create_cone(bm, cap_ends=True, segments=5, radius1=0.006, radius2=0.004, depth=L_, matrix=mat)
        bm.to_mesh(me)
        bm.free()
        ob = bpy.data.objects.new('jato_' + phase, me)
        c.objects.link(ob)
        me.materials.append(water)
        ob.hide_render = True
        ob['spray'] = phase


# ----------------------------------------------------------------------------
# interior do galpão: parede técnica, cargas e luminárias
# ----------------------------------------------------------------------------
def build_interior(c, zr):
    b = SHED
    xw = b['x0'] + 0.2  # face interna do oitão oeste
    # --- string box CC ---
    sy, sz = 6.3, 1.55
    box('stringbox', (0.14, 0.38, 0.5), (xw + 0.07, sy, sz), M['box_grey'], bevel=0.012, c=c)
    box('stringbox_tampa', (0.02, 0.32, 0.44), (xw + 0.15, sy, sz), M['inv_body'], bevel=0.008, c=c)
    cyl('stringbox_chave', 0.045, 0.045, 0.03, (xw + 0.175, sy - 0.05, sz - 0.06), M['yellow'], rot=(0, math.pi / 2, 0), seg=24, c=c)
    box('stringbox_manopla', (0.03, 0.02, 0.08), (xw + 0.2, sy - 0.05, sz - 0.06), M['red'], bevel=0.004, c=c)
    box('stringbox_etiqueta', (0.004, 0.16, 0.05), (xw + 0.162, sy + 0.02, sz + 0.14), M['label'], bevel=0, c=c)
    FX = (math.pi / 2, 0, math.pi / 2)  # texto em pé, de frente para +X
    label('STRING BOX CC', 0.026, (xw + 0.1645, sy + 0.02, sz + 0.14), FX, M['inv_dark'], c)
    label('1000 V CC  -  DPS  -  SECCIONADORA', 0.011, (xw + 0.1612, sy, sz - 0.16), FX, M['inv_dark'], c)
    box('stringbox_aviso', (0.004, 0.09, 0.06), (xw + 0.161, sy + 0.09, sz - 0.05), M['yellow'], bevel=0, c=c)
    label('!', 0.045, (xw + 0.1636, sy + 0.09, sz - 0.05), FX, M['inv_dark'], c)
    ANCHORS['stringbox'] = [xw + 0.2, sy, sz + 0.1]
    # --- inversor ---
    iy, iz = 4.7, 1.6
    box('inversor_costas', (0.1, 0.5, 0.62), (xw + 0.05, iy, iz + 0.04), M['inv_dark'], bevel=0.006, c=c)
    for k in range(12):
        box('inversor_aleta_%d' % k, (0.09, 0.012, 0.6), (xw + 0.05, iy - 0.23 + k * 0.042, iz + 0.04), M['alu'], bevel=0, c=c)
    box('inversor', (0.2, 0.56, 0.5), (xw + 0.2, iy, iz + 0.12), M['inv_body'], bevel=0.03, c=c)
    box('inversor_base', (0.19, 0.56, 0.22), (xw + 0.195, iy, iz - 0.24), M['inv_dark'], bevel=0.02, c=c)
    box('inversor_visor', (0.006, 0.13, 0.075), (xw + 0.301, iy + 0.1, iz + 0.2), M['screen'], bevel=0, c=c)
    for k, mat in enumerate(('led_green', 'led_green', 'yellow')):
        cyl('inversor_led_%d' % k, 0.008, 0.008, 0.006, (xw + 0.301, iy - 0.16 + k * 0.035, iz + 0.2), M[mat], rot=(0, math.pi / 2, 0), seg=12, c=c)
    cyl('inversor_chave_cc', 0.04, 0.04, 0.03, (xw + 0.3, iy - 0.17, iz - 0.24), M['inv_body'], rot=(0, math.pi / 2, 0), seg=24, c=c)
    box('inversor_chave_manopla', (0.025, 0.018, 0.07), (xw + 0.325, iy - 0.17, iz - 0.24), M['red'], bevel=0.004, c=c)
    for k in range(4):
        cyl('inversor_prensa_%d' % k, 0.018, 0.018, 0.05, (xw + 0.2, iy - 0.18 + k * 0.12, iz - 0.375), M['rubber'], seg=16, c=c)
    label('INVERSOR ON-GRID', 0.02, (xw + 0.2915, iy - 0.02, iz - 0.2), FX, M['box_grey'], c)
    label('15 kW', 0.03, (xw + 0.3015, iy - 0.12, iz + 0.05), FX, M['box_grey'], c)
    for k in range(7):
        box('inversor_friso_%d' % k, (0.004, 0.3, 0.006), (xw + 0.3, iy + 0.04, iz - 0.02 - k * 0.018), M['box_grey'], bevel=0, c=c)
    ANCHORS['inverter'] = [xw + 0.3, iy, iz + 0.12]
    # --- quadro de distribuição (modelo real, porta aberta) ---
    pb = LIB['power_box_01']
    qy, qz = 2.9, 1.6
    q = instance(list(pb.values()), 'qdc', (xw + 0.06, qy, qz), rot_z=math.pi / 2, scale=1.5, c=c)
    ANCHORS['qdc'] = [xw + 0.25, qy, qz + 0.1]
    # --- eletrodutos e cabos ---
    cc_path = [(xw + 0.07, sy, zr - 1.25), (xw + 0.07, sy, sz + 0.25)]
    tube('eletroduto_cc', cc_path, 0.02, M['pvc'], c)
    for k, mat in enumerate(('cable', 'cable_red')):
        tube('cabo_cc_%d' % k, [(xw + 0.12, sy - 0.05 + k * 0.025, sz - 0.25), (xw + 0.12, sy - 0.05 + k * 0.025, sz - 0.42), (xw + 0.14, iy - 0.18 + k * 0.12, sz - 0.42), (xw + 0.2, iy - 0.18 + k * 0.12, iz - 0.4)], 0.007, M[mat], c)
    tube('eletroduto_ca', [(xw + 0.2, iy + 0.18, iz - 0.4), (xw + 0.06, iy + 0.18, iz - 0.62), (xw + 0.06, qy + 0.2, iz - 0.62), (xw + 0.06, qy + 0.1, qz - 0.37)], 0.02, M['pvc'], c)
    tube('eletroduto_saida', [(xw + 0.06, qy - 0.12, qz - 0.37), (xw + 0.06, qy - 0.12, 0.16)], 0.025, M['pvc'], c)
    for z in (sz + 0.6, zr - 1.4):
        box('abracadeira_%.0f' % (z * 10), (0.012, 0.07, 0.02), (xw + 0.085, sy, z), M['galv'], bevel=0, c=c)
    # --- cargas: tanque de resfriamento de leite ---
    tx, ty = 2.5, 3.2
    cyl('tanque_leite', 0.78, 0.78, 2.3, (tx, ty, 1.05), M['inox'], rot=(0, math.pi / 2, 0), seg=48, c=c)
    for sx in (-1, 1):
        cyl('tanque_tampo_%d' % sx, 0.78, 0.5, 0.14, (tx + sx * 1.22, ty, 1.05), M['inox'], rot=(0, sx * math.pi / 2, 0), seg=48, c=c)
        for dy in (-0.45, 0.45):
            box('tanque_perna_%d%.0f' % (sx, dy * 10), (0.07, 0.07, 0.42), (tx + sx * 0.8, ty + dy, 0.33), M['inox'], bevel=0.005, c=c)
    cyl('tanque_boca', 0.24, 0.24, 0.1, (tx - 0.3, ty, 1.86), M['inox'], seg=32, c=c)
    box('tanque_painel', (0.26, 0.1, 0.34), (tx + 1.36, ty - 0.3, 1.25), M['box_grey'], bevel=0.01, c=c)
    box('tanque_painel_visor', (0.1, 0.006, 0.05), (tx + 1.36, ty - 0.353, 1.33), M['screen'], bevel=0, c=c)
    box('tanque_compressor', (0.6, 0.5, 0.55), (tx + 2.1, ty + 0.4, 0.42), M['box_grey'], bevel=0.02, c=c)
    ANCHORS['loads'] = [tx, ty, 1.9]
    # eletroduto do quadro até o tanque, rente ao piso/parede dos fundos
    load_path = [(xw + 0.06, qy - 0.2, qz - 0.37), (xw + 0.06, qy - 0.2, 0.3), (xw + 0.06, b['y0'] + 0.26, 0.3), (tx + 1.36, b['y0'] + 0.26, 0.3), (tx + 1.36, ty - 0.3, 0.3), (tx + 1.36, ty - 0.3, 1.08)]
    tube('eletroduto_cargas', load_path, 0.016, M['pvc'], c)
    # --- objetos de galpão ---
    sh = LIB['steel_frame_shelves_01']
    instance(list(sh.values()), 'estante', (9.5, b['y0'] + 0.5, 0.14), scale=0.088, c=c)
    instance(list(LIB['Barrel_01'].values()), 'tambor', (11.3, b['y0'] + 0.75, 0.14), rot_z=0.6, c=c)
    instance(list(LIB['plastic_crate_01'].values()), 'caixa_a', (12.4, b['y0'] + 0.7, 0.14), rot_z=0.2, scale=1.5, c=c)
    instance(list(LIB['plastic_crate_01'].values()), 'caixa_b', (12.45, b['y0'] + 0.72, 0.53), rot_z=-0.15, scale=1.5, c=c)
    instance(list(LIB['metal_tool_chest'].values()), 'ferramentas', (14.6, b['y0'] + 0.6, 0.14), rot_z=math.pi, scale=1.2, c=c)
    instance(list(LIB['hand_truck'].values()), 'carrinho', (16.9, 1.6, 0.14), rot_z=-1.2, c=c)
    instance(list(LIB['industrial_pastic_container'].values()), 'container', (7.2, b['y0'] + 0.7, 0.14), rot_z=1.5, scale=1.4, c=c)
    instance(list(LIB['wooden_ladder'].values()), 'escada', (-4.6, 0.3, 0.14), rot_z=1.0, scale=1.5, c=c)
    # --- luminárias pendentes (acendem à noite) ---
    lamp = list(LIB['hanging_industrial_lamp'].values())
    ym = (b['y0'] + b['y1']) / 2
    lamps = coll('luzes_noite')
    for k, x in enumerate((-2.0, 4.0, 10.0, 15.0)):
        instance(lamp, 'pendente_%d' % k, (x, ym, b['eave'] - 0.1), c=c)
        li = bpy.data.lights.new('luz_pendente_%d' % k, 'POINT')
        li.color = (1.0, 0.72, 0.45)
        li.energy = 0.0
        li.shadow_soft_size = 0.16
        li['night_energy'] = 520.0
        lo = bpy.data.objects.new('luz_pendente_%d' % k, li)
        lamps.objects.link(lo)
        lo.location = (x, ym, b['eave'] - 1.5)
    return xw, (sy, sz), (iy, iz), (qy, qz)


# ----------------------------------------------------------------------------
# rede elétrica: poste com transformador, padrão de entrada e cabos
# ----------------------------------------------------------------------------
def build_power(c_shed, xw, sb, inv, qdc, zr):
    c = coll('rede')
    lib = LIB['modular_electricity_poles']
    S = 1.45
    px, py = -13.2, 21.6
    p1 = [o for n, o in lib.items() if n.startswith('preset_01_')]
    instance(p1, 'poste_trafo', (px, py, 0), rot_z=math.pi / 2, scale=S, c=c, origin=(-2.5, 0, 0))
    p2 = [o for n, o in lib.items() if n.startswith('preset_02_')]
    for k, x in enumerate((22.0,)):
        instance(p2, 'poste_linha_%d' % k, (x, py, 0), rot_z=math.pi / 2, scale=S, c=c, origin=(-4.5, 0, 0))
    # rede primária: três fios ao longo da estrada, cortados na borda do bloco
    ztop = 5.72 * S
    for k, dy in enumerate((-0.5 * S, 0.0, 0.5 * S)):
        pts = sag((-BX - 0.02, py + dy, ztop - 0.25), (px, py + dy, ztop), 0.12, 6) + sag((px, py + dy, ztop), (22.0, py + dy, ztop), 0.75, 20)[1:] + sag((22.0, py + dy, ztop), (BX + 0.02, py + dy, ztop - 0.2), 0.1, 6)[1:]
        tube('fio_rede_%d' % k, pts, 0.011, M['cable'], c)
        if k == 1:
            PATHS['rede'] = [list(p) for p in dense(pts, 0.5)]
    ANCHORS['grid'] = [px, py, 4.0 * S]
    tube('braco_luminaria', [(px, py - 0.1, 6.6), (px, py - 1.0, 7.0), (px, py - 1.5, 6.95)], 0.025, M['galv'], c)
    box('luminaria_patio', (0.22, 0.5, 0.1), (px, py - 1.6, 6.9), M['galv'], bevel=0.02, c=c)
    box('luminaria_patio_lente', (0.16, 0.36, 0.02), (px, py - 1.6, 6.845), M['lamp_emit'], bevel=0, c=c)
    lamps = bpy.data.collections.get('luzes_noite')
    for nm, loc, energy, color, size in (
        ('luz_patio', (px, py - 1.6, 6.7), 3400.0, (1.0, 0.86, 0.66), 0.25),
        ('luz_fachada', (19.5, 9.6, 3.2), 900.0, (1.0, 0.8, 0.55), 0.2),
        ('luz_aviario_a', (-12.0, -14.0, 2.2), 1200.0, (1.0, 0.62, 0.3), 1.5),
        ('luz_aviario_b', (0.0, -14.0, 2.2), 1200.0, (1.0, 0.62, 0.3), 1.5),
        ('luz_aviario_c', (12.0, -14.0, 2.2), 1200.0, (1.0, 0.62, 0.3), 1.5),
    ):
        li = bpy.data.lights.new(nm, 'POINT')
        li.color = color
        li.energy = 0.0
        li.shadow_soft_size = size
        li['night_energy'] = energy
        lo = bpy.data.objects.new(nm, li)
        lamps.objects.link(lo)
        lo.location = loc
    # padrão de entrada: mureta com caixa do medidor e mastro
    mx, my = -8.9, 10.9
    box('mureta_padrao', (1.25, 0.22, 1.9), (mx, my, 0.95), M['plaster'], bevel=0.012, c=c)
    box('mureta_capa', (1.35, 0.3, 0.06), (mx, my, 1.93), M['concrete'], bevel=0.01, c=c)
    box('medidor_caixa', (0.42, 0.16, 0.56), (mx - 0.2, my + 0.17, 1.3), M['box_grey'], bevel=0.012, c=c)
    box('medidor_visor_moldura', (0.2, 0.012, 0.2), (mx - 0.2, my + 0.252, 1.4), M['inv_dark'], bevel=0.004, c=c)
    box('medidor_visor', (0.12, 0.006, 0.05), (mx - 0.2, my + 0.26, 1.43), M['screen'], bevel=0, c=c)
    box('disjuntor_caixa', (0.26, 0.12, 0.3), (mx + 0.32, my + 0.16, 1.25), M['box_grey'], bevel=0.01, c=c)
    mast_top = (mx - 0.2, my + 0.02, 5.2)
    tube('mastro', [(mx - 0.2, my + 0.02, 1.58), mast_top], 0.03, M['galv'], c)
    tube('mastro_cabeca', [mast_top, (mx - 0.2, my + 0.14, 5.32), (mx - 0.2, my + 0.26, 5.24)], 0.03, M['galv'], c)
    label('kWh', 0.03, (mx - 0.2, my + 0.2515, 1.36), (math.pi / 2, 0, math.pi), M['inv_dark'], c)
    label('MEDIDOR BIDIRECIONAL', 0.018, (mx - 0.2, my + 0.2515, 1.1), (math.pi / 2, 0, math.pi), M['inv_dark'], c)
    ANCHORS['meter'] = [mx - 0.2, my + 0.26, 1.5]
    # ramal de ligação: do transformador ao mastro
    tr_out = (px + 0.1, py - 0.35, 3.75 * S)
    drop = sag(tr_out, (mx - 0.2, my + 0.26, 5.22), 0.55, 16)
    for k in range(3):
        tube('ramal_%d' % k, [p + Vector((0.035 * (k - 1), 0, 0.02 * abs(k - 1))) for p in drop], 0.008, M['cable'], c)
    # eletroduto enterrado do padrão ao quadro (aparece descendo e subindo)
    tube('eletroduto_padrao', [(mx + 0.32, my + 0.16, 1.1), (mx + 0.32, my + 0.16, 0.02)], 0.022, M['pvc'], c)
    qy, qz = qdc
    b = SHED
    # --- caminhos para os pulsos de energia ---
    sy, sz = sb
    iy, iz = inv
    roof_down = [(SHED['x0'] + 1.2, 6.8, zr - 0.55), (xw + 0.07, sy, zr - 1.25), (xw + 0.07, sy, sz + 0.25)]
    PATHS['cc'] = [list(p) for p in dense([(8.0, 6.6, zr - 0.6), (SHED['x0'] + 1.2, 6.8, zr - 0.55)] + roof_down[1:] + [(xw + 0.12, sy, sz - 0.42), (xw + 0.14, iy - 0.12, sz - 0.42), (xw + 0.2, iy - 0.12, iz - 0.4)], 0.2)]
    tube('cabo_cc_telhado', [(8.0, 6.6, zr - 0.62), (SHED['x0'] + 1.2, 6.8, zr - 0.57), (xw + 0.07, sy, zr - 1.25)], 0.012, M['cable'], c_shed)
    PATHS['ca'] = [list(p) for p in dense([(xw + 0.2, iy + 0.18, iz - 0.4), (xw + 0.06, iy + 0.18, iz - 0.62), (xw + 0.06, qy + 0.2, iz - 0.62), (xw + 0.06, qy + 0.1, qz - 0.37)], 0.12)]
    PATHS['cargas'] = [list(p) for p in dense([(xw + 0.06, qy - 0.2, qz - 0.37), (xw + 0.06, qy - 0.2, 0.3), (xw + 0.06, b['y0'] + 0.26, 0.3), (3.86, b['y0'] + 0.26, 0.3), (3.86, 2.9, 0.3), (3.86, 2.9, 1.08)], 0.25)]
    out = [(xw + 0.06, qy - 0.12, qz - 0.37), (xw + 0.06, qy - 0.12, 0.16), (xw + 0.06, b['y1'] + 0.9, 0.05), (mx + 0.32, my - 0.4, 0.05), (mx + 0.32, my + 0.16, 0.05), (mx + 0.32, my + 0.16, 1.1), (mx - 0.2, my + 0.2, 1.5), (mx - 0.2, my + 0.02, 1.6), (mx - 0.2, my + 0.02, 5.2)]
    PATHS['saida'] = [list(p) for p in dense(out + [list(p) for p in drop[::-1]], 0.3)]
    return c


def build_cleaning(c, shed_slopes, tank):
    """Kit autolimpante: tubo na cumeeira com bicos aspersores, alimentado pela caixa d'água."""
    sn = shed_slopes['norte']
    x0, x1 = SHED['x0'] + 0.4, SHED['x1'] - 0.4
    zc = sn['ridge'].z + 0.16
    yc = sn['ridge'].y + 0.2
    tube('kit_tubo', [(x0, yc, zc), (x1, yc, zc)], 0.021, M['pvc_white'], c)
    nozzles = []
    n = 12
    for k in range(n):
        x = x0 + 0.6 + (x1 - x0 - 1.2) * k / (n - 1)
        cyl('kit_bico_%d' % k, 0.014, 0.01, 0.06, (x, yc + 0.03, zc - 0.03), M['inv_dark'], rot=(math.radians(-55), 0, 0), seg=12, c=c)
        nozzles.append([x, yc + 0.06, zc - 0.05])
    tx, ty, th = tank
    riser = [(tx - 1.6, ty + 0.2, 0.42), (tx - 1.6, ty + 0.2, 0.9), (SHED['x1'] + 0.16, ty + 0.2, 0.9), (SHED['x1'] + 0.16, yc, 0.9), (SHED['x1'] + 0.16, yc, zc), (x1, yc, zc)]
    tube('kit_subida', riser, 0.021, M['pvc_white'], c)
    tube('kit_succao', [(tx - 0.2, ty, th + 0.3), (tx - 0.9, ty + 0.2, th - 0.2), (tx - 0.9, ty + 0.2, 0.24), (tx - 1.86, ty + 0.2, 0.24)], 0.021, M['pvc_white'], c)
    ANCHORS['cleaning'] = [9.0, yc, zc + 0.05]
    PATHS['bicos'] = nozzles
    return nozzles


# ----------------------------------------------------------------------------
# cercas e vegetação
# ----------------------------------------------------------------------------
def build_fences():
    c = coll('cercas')

    def fence(a, b, spacing=2.4):
        a, b = Vector(a), Vector(b)
        n = max(1, round((b - a).length / spacing))
        for i in range(n + 1):
            p = a.lerp(b, i / n)
            ob = cyl('mourao', 0.055 + random.random() * 0.012, 0.05, 1.5, (p.x, p.y, 0.72), M['wood'], seg=10, c=c)
            ob.rotation_euler = ((random.random() - 0.5) * 0.06, (random.random() - 0.5) * 0.06, random.random() * 3)
        for z in (0.35, 0.65, 0.95, 1.25):
            tube('arame', [(a.x, a.y, z), (b.x, b.y, z)], 0.004, M['galv'], c)

    fence((-BX + 0.4, 13.7, 0), (-13.4, 13.7, 0))
    fence((-13.4, 13.7, 0), (-13.4, -3.2, 0))
    fence((-BX + 0.4, 20.2, 0), (-16.5, 20.2, 0))
    fence((-9.5, 20.2, 0), (BX - 0.4, 20.2, 0))
    fence((24.6, 13.2, 0), (BX - 0.4, 13.2, 0))
    return c


def scatter_vegetation(grass_mask):
    c = coll('vegetacao')
    # cafezal: arbustos densos em linhas
    se = LIB['searsia_lucida']
    bushes = [se[n] for n in sorted(se) if len(n) > 15 and n[15] in 'abcd']
    k = 0
    for y in (0.6, 3.6, 6.6, 9.6):
        x = -30.2
        while x < -14.6:
            o = random.choice(bushes)
            lo, hi = lib_center(o)
            s = (1.75 + random.random() * 0.35) / (hi.z - lo.z)
            instance(o, 'cafe_%d' % k, (x, y + (random.random() - 0.5) * 0.25, -0.02), rot_z=random.random() * 6.28, scale=s, c=c, origin=((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, 0))
            x += 1.25 + random.random() * 0.3
            k += 1
    # arbustos soltos
    small = [se[n] for n in sorted(se) if len(n) > 15 and n[15] in 'cdefg']
    for (x, y, s) in ((27.5, 21.8, 1.3), (29.6, 22.6, 1.0), (-18.0, 22.2, 1.2), (26.2, -5.6, 1.1), (29.8, 9.4, 1.4), (-30.4, -6.2, 1.2), (-29.6, 14.6, 0.9), (10.5, 22.6, 1.0), (28.9, -22.2, 1.3), (-30.6, -22.4, 1.1)):
        o = random.choice(small)
        lo, hi = lib_center(o)
        instance(o, 'arbusto', (x, y, -0.02), rot_z=random.random() * 6.28, scale=s, c=c, origin=((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, 0))
    # árvores
    it = list(LIB['island_tree_02'].values())[0]
    lo, hi = lib_center(it)
    org = ((lo.x + hi.x) / 2 + 0.3, (lo.y + hi.y) / 2 + 0.5, 0)
    for (x, y, s, r) in ((28.0, -2.4, 2.2, 0.4), (-26.5, 21.9, 2.4, 2.2), (28.2, 22.0, 1.9, 4.0), (-17.5, -4.2, 1.7, 5.1)):
        instance(it, 'arvore', (x, y, -0.03), rot_z=r, scale=s, c=c, origin=org)
    if 'jacaranda_tree' in LIB:
        jt = list(LIB['jacaranda_tree'].values())[0]
        instance(jt, 'jacaranda', (-28.6, -17.5, -0.05), rot_z=1.1, scale=0.42, c=c)
    # capim: touceiras espalhadas onde a máscara indica grama
    gm = LIB['grass_medium_01']
    tufts = []
    for n, o in gm.items():
        lo, hi = lib_center(o)
        w = 2.4 if ('large' in n or 'mid' in n) else 1.2 if 'tall' in n else 0.6
        tufts.append((o, ((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, 0), w))
    weights = [t[2] for t in tufts]
    count = 3200 if FAST else 9000
    placed = 0
    tries = 0
    gc = coll('capim', c)
    while placed < count and tries < count * 30:
        tries += 1
        x = random.uniform(-BX + 0.25, BX - 0.25)
        y = random.uniform(-BY + 0.25, BY - 0.25)
        u, v = world_to_mask(x, y)
        g = grass_mask[min(MASK_H - 1, int(v)), min(MASK_W - 1, int(u))]
        if random.random() > g ** 1.5:
            continue
        o, org, _ = random.choices(tufts, weights)[0]
        s = 2.6 + random.random() * 2.6
        instance(o, 'capim', (x, y, -0.01), rot_z=random.random() * 6.28, scale=s, c=gc, origin=org)
        placed += 1
    print('CAPIM', placed)
    return c


# ----------------------------------------------------------------------------
# montagem
# ----------------------------------------------------------------------------
make_materials()
mask_img, grass_mask = build_masks()
build_ground(mask_img)

for aid in ('power_box_01', 'modular_electricity_poles', 'hanging_industrial_lamp', 'steel_frame_shelves_01', 'Barrel_01', 'plastic_crate_01', 'metal_tool_chest', 'hand_truck', 'industrial_pastic_container', 'wooden_ladder', 'searsia_lucida', 'island_tree_02', 'grass_medium_01'):
    import_asset(aid)
if not FAST:
    import_asset('jacaranda_tree')

shed_slopes, shed_zr, shed_yr, c_shed = build_shed()
avi_slopes, avi_zr, avi_yr, c_avi = build_aviary()
build_silo()
c_tank, tank = build_water_tank()
c_mod, shed_capacity = build_modules(shed_slopes, avi_slopes)
xw, sb, inv, qdc = build_interior(c_shed, shed_zr)
build_power(c_shed, xw, sb, inv, qdc, shed_zr)
nozzles = build_cleaning(c_shed, shed_slopes, tank)
PATHS['bicos_fim'] = [list(Vector(n) + shed_slopes['norte']['down'] * 4.7) for n in nozzles]
build_fences()
scatter_vegetation(grass_mask)
leafy_materials()
# cortina translúcida
tb = M['tarp'].node_tree
trn = tb.nodes.new('ShaderNodeBsdfTranslucent')
trn.inputs['Color'].default_value = (0.1, 0.35, 0.8, 1)
mxs = tb.nodes.new('ShaderNodeMixShader')
mxs.inputs[0].default_value = 0.45
pb_ = tb.nodes['Principled BSDF']
outn = next(x for x in tb.nodes if x.type == 'OUTPUT_MATERIAL')
tb.links.new(pb_.outputs[0], mxs.inputs[1])
tb.links.new(trn.outputs[0], mxs.inputs[2])
tb.links.new(mxs.outputs[0], outn.inputs['Surface'])
# objetos soltos no pátio
for (aid, loc, rz, sc) in (('Barrel_01', (19.3, -0.2, 0.0), 0.3, 1.0), ('Barrel_01', (19.95, 0.35, 0.0), 1.9, 1.0), ('plastic_crate_01', (-7.2, -2.1, 0.0), 0.8, 1.5)):
    instance(list(LIB[aid].values()), 'patio_' + aid, loc, rot_z=rz, scale=sc)

ANCHORS['center'] = [6.0, 4.0, 2.0]
ANCHORS['night'] = [6.0, 4.0, 3.0]

meta = dict(anchors=ANCHORS, paths=PATHS, modules=MODULES, shed_capacity=shed_capacity, block=[BX, BY, BLOCK_T], shed=SHED, avi=AVI, shed_ridge=shed_zr, avi_ridge=avi_zr)
with open(os.path.splitext(OUT_BLEND)[0] + '.json', 'w') as f:
    json.dump(meta, f)
bpy.ops.wm.save_as_mainfile(filepath=OUT_BLEND)
print('BUILD_OK modules=%d shed_capacity=%d objects=%d' % (len(MODULES), shed_capacity, len(bpy.data.objects)))
