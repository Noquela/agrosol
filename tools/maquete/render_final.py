# Renderiza as sequências da página (abertura, seção 04 e chamada final) e exporta o manifesto.
# Uso: blender -b farm.blend --python render_final.py -- <saida> <largura> <amostras> [filtro]
#   filtro: prefixo(s) de nome de quadro separados por vírgula (ex.: "h/,s/s3"); vazio = tudo
import bpy, math, json, os, sys, time
from mathutils import Vector
from bpy_extras.object_utils import world_to_camera_view

ARGS = sys.argv[sys.argv.index('--') + 1:]
OUT, WIDTH, SAMPLES = ARGS[0], int(ARGS[1]), int(ARGS[2])
FILTER = [f for f in (ARGS[3].split(',') if len(ARGS) > 3 else []) if f]
os.makedirs(OUT, exist_ok=True)

scene = bpy.context.scene
LAT = math.radians(-22.9056)
META = json.load(open(os.path.splitext(bpy.data.filepath)[0] + '.json'))


def setup_render():
    scene.render.engine = 'CYCLES'
    prefs = bpy.context.preferences.addons['cycles'].preferences
    prefs.compute_device_type = 'OPTIX'
    prefs.get_devices()
    for d in prefs.devices:
        d.use = d.type == 'OPTIX'
    cy = scene.cycles
    cy.device = 'GPU'
    cy.samples = SAMPLES
    cy.use_adaptive_sampling = True
    cy.adaptive_threshold = 0.02
    cy.use_denoising = True
    cy.denoiser = 'OPENIMAGEDENOISE'
    cy.max_bounces = 6
    cy.diffuse_bounces = 3
    cy.glossy_bounces = 3
    cy.transparent_max_bounces = 16
    cy.transmission_bounces = 4
    cy.sample_clamp_indirect = 8.0
    r = scene.render
    r.resolution_x = WIDTH
    r.resolution_y = int(WIDTH * 2 / 3)
    r.resolution_percentage = 100
    r.film_transparent = True
    r.image_settings.file_format = 'PNG'
    r.image_settings.color_mode = 'RGBA'
    r.image_settings.compression = 20
    scene.view_settings.view_transform = 'AgX'
    scene.view_settings.look = 'AgX - Medium High Contrast'
    r.use_persistent_data = True


W = {}


def setup_world():
    world = bpy.data.worlds.new('ceu')
    scene.world = world
    world.use_nodes = True
    N, L = world.node_tree.nodes, world.node_tree.links
    out = N['World Output']
    bg = N['Background']
    sky = N.new('ShaderNodeTexSky')
    sky.sky_type = 'NISHITA'
    sky.sun_disc = True
    sky.sun_size = math.radians(1.2)
    sky.air_density = 1.0
    sky.dust_density = 1.2
    sky.ozone_density = 1.0
    sky.altitude = 680
    L.new(sky.outputs[0], bg.inputs[0])
    night = N.new('ShaderNodeBackground')
    night.inputs[0].default_value = (0.02, 0.045, 0.12, 1)
    night.inputs[1].default_value = 0.02
    mix = N.new('ShaderNodeMixShader')
    L.new(bg.outputs[0], mix.inputs[1])
    L.new(night.outputs[0], mix.inputs[2])
    L.new(mix.outputs[0], out.inputs[0])
    W.update(sky=sky, bg=bg, mix=mix)
    moon = bpy.data.lights.new('luar', 'SUN')
    moon.color = (0.55, 0.68, 1.0)
    moon.angle = math.radians(3)
    mo = bpy.data.objects.new('luar', moon)
    scene.collection.objects.link(mo)
    mo.rotation_euler = (math.radians(52), 0, math.radians(-35))
    W['moon'] = moon


def smooth(a, b, x):
    t = max(0.0, min(1.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def sun_dir(day):
    H = math.radians((day * 24 - 12) * 15)
    return Vector((-math.sin(H), -math.sin(LAT) * math.cos(H), math.cos(LAT) * math.cos(H))).normalized()


def set_time(day, exp=0.0, lamps=0.0, nexp=0.0):
    d = sun_dir(day)
    el = math.degrees(math.asin(d.z))
    W['sky'].sun_elevation = math.radians(max(el, -1.5))
    W['sky'].sun_rotation = math.atan2(d.x, d.y)
    nightf = 1 - smooth(-7.0, 0.5, el)
    W['mix'].inputs[0].default_value = nightf
    W['bg'].inputs[1].default_value = 0.16
    W['moon'].energy = 0.035 * nightf
    low = 1 - smooth(0.0, 26.0, el)
    tw = math.sin(math.pi * nightf)  # 0 de dia e à noite, 1 no meio do crepúsculo
    last = (1 - smooth(0.0, 4.5, el)) * 1.3 * (1 - nightf)  # últimos minutos de sol: um pouco mais de exposição
    scene.view_settings.exposure = -0.55 + low * 2.1 * (1 - nightf) + last + nightf * 3.2 + tw * 3.6 + exp + nexp * nightf
    lampf = max(lamps, smooth(0.04, 0.5, nightf))
    for li in bpy.data.lights:
        if 'night_energy' in li:
            li.energy = li['night_energy'] * lampf
    for m in bpy.data.materials:
        if m.name == 'lampada':
            m.node_tree.nodes['Principled BSDF'].inputs['Emission Strength'].default_value = 30.0 * lampf
    return dict(day=round(day, 4), el=round(el, 2), night=round(nightf, 3), sun=d)


cam_data = bpy.data.cameras.new('cam')
cam = bpy.data.objects.new('cam', cam_data)
scene.collection.objects.link(cam)
scene.camera = cam
cam_data.sensor_width = 36
cam_data.clip_start = 0.05
cam_data.clip_end = 3000


def look(pos, target, lens=50, fstop=None):
    pos, target = Vector(pos), Vector(target)
    cam.location = pos
    cam.rotation_euler = (target - pos).to_track_quat('-Z', 'Y').to_euler()
    cam_data.lens = lens
    cam_data.dof.use_dof = fstop is not None
    if fstop is not None:
        cam_data.dof.focus_distance = (target - pos).length
        cam_data.dof.aperture_fstop = fstop
    bpy.context.view_layer.update()


def orbit(target, az_deg, el_deg, dist):
    az, el = math.radians(az_deg), math.radians(el_deg)
    return Vector(target) + Vector((math.sin(az) * math.cos(el), math.cos(az) * math.cos(el), math.sin(el))) * dist


def K(pos, target, lens=55, day=0.40, exp=0.0, lamps=0.0, fstop=None, nexp=0.0):
    return dict(pos=Vector(pos), target=Vector(target), lens=lens, day=day, exp=exp, lamps=lamps, fstop=fstop, nexp=nexp)


def catmull(p0, p1, p2, p3, t):
    t2, t3 = t * t, t * t * t
    return 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3)


def sample(keys, u):
    """Interpola uma lista de chaves de câmera; u em 0..1 ao longo de todas as chaves."""
    n = len(keys) - 1
    x = max(0.0, min(1.0, u)) * n
    i = min(n - 1, int(x))
    t = x - i
    k0, k1, k2, k3 = keys[max(0, i - 1)], keys[i], keys[i + 1], keys[min(n, i + 2)]
    out = dict(pos=catmull(k0['pos'], k1['pos'], k2['pos'], k3['pos'], t), target=catmull(k0['target'], k1['target'], k2['target'], k3['target'], t))
    for f in ('lens', 'day', 'exp', 'lamps', 'nexp'):
        out[f] = k1[f] + (k2[f] - k1[f]) * t
    out['fstop'] = k1['fstop'] if k1['fstop'] and k2['fstop'] else None
    return out


def ease(t):
    return t * t * (3 - 2 * t)


# ----------------------------------------------------------------------------
# planos
# ----------------------------------------------------------------------------
C = Vector((2.0, 0.0, 0.0))
ROOF = K(orbit((6, 3.2, 3), 24, 34, 51), (6, 3.2, 3), 55, 0.40)
WIDE = K(orbit(C, 36, 31, 140), C + Vector((0, 0, -1.5)), 55, 0.37)

HERO = [
    K(orbit(C, 72, 9, 110), C + Vector((0, 0, 1.5)), 55, 0.270),
    K(orbit(C, 58, 15, 112), C + Vector((0, 0, 1.0)), 55, 0.30),
    K(orbit(C, 45, 23, 126), C + Vector((0, 0, -0.5)), 55, 0.335),
    WIDE,
    K(orbit((5, 2.4, 2.2), 30, 33, 88), (5, 2.4, 2.2), 55, 0.388),
    ROOF,
]
CTA = [
    K(orbit(C, -64, 11, 106), C + Vector((0, 0, 1.5)), 55, 0.70),
    K(orbit(C, -56, 15, 114), C + Vector((0, 0, 1.0)), 55, 0.741),
    K(orbit(C, -46, 20, 126), C, 55, 0.764),
    K(orbit(C, -36, 26, 138), C + Vector((0, 0, -1.5)), 55, 0.87),
]
INT = dict(exp=1.9, lamps=0.55, nexp=-3.3)
STEPS = [
    ('panels', ROOF),
    ('cleaning', K((16.8, 9.6, 7.0), (7.0, 5.4, 4.5), 32, 0.40)),
    ('stringbox', K((-3.5, 7.7, 1.8), (-5.75, 6.3, 1.56), 35, 0.40, fstop=3.2, **INT)),
    ('inverter', K((-3.3, 5.7, 1.8), (-5.7, 4.7, 1.62), 35, 0.40, fstop=3.2, **INT)),
    ('qdc', K((-3.4, 2.0, 1.8), (-5.72, 2.9, 1.62), 35, 0.40, fstop=3.2, **INT)),
    ('meter', K((-6.9, 14.9, 1.9), (-9.1, 11.2, 1.5), 35, 0.40, fstop=5.6)),
    ('grid', K((-3.6, 12.6, 2.2), (-12.4, 20.6, 6.4), 28, 0.40)),
    ('night', K(orbit(C, 32, 26, 140), C + Vector((0, 0, -1.5)), 55, 0.86)),
]
VIA = {  # pontos de passagem entre etapas (para a câmera não atravessar paredes)
    (1, 2): [K((7.0, 17.0, 5.2), (-1.0, 6.5, 2.6), 34, 0.40, exp=0.6), K((-1.2, 11.0, 2.3), (-5.4, 6.5, 1.7), 35, 0.40, exp=1.8, lamps=0.4)],
    (4, 5): [K((-3.4, 9.2, 1.9), (-8.0, 10.2, 1.6), 35, 0.40, exp=1.0, lamps=0.3)],
    (6, 7): [K(orbit(C, 8, 13, 74), (0, 6, 3), 40, 0.74)],
}
TRANS_FRAMES = 5
HERO_N, CTA_N = 40, 28


def frames():
    """Lista de (nome, parâmetros de câmera, opções)."""
    out = []
    for i in range(HERO_N):
        out.append(('h/%02d' % i, sample(HERO, i / (HERO_N - 1)), {}))
    out.append(('h/all', dict(ROOF), dict(modules=999)))
    out.append(('h/none', dict(ROOF), dict(modules=0)))
    for i, (key, k) in enumerate(STEPS):
        out.append(('s/s%d' % i, dict(k), dict(still=key)))
        if key != 'night':
            kn = dict(k)
            kn['day'] = 0.86
            out.append(('s/s%dn' % i, kn, dict(still=key + '_n')))
    for i in range(len(STEPS) - 1):
        keys = [STEPS[i][1]] + VIA.get((i, i + 1), []) + [STEPS[i + 1][1]]
        for j in range(1, TRANS_FRAMES + 1):
            out.append(('s/t%d_%d' % (i, j - 1), sample(keys, ease(j / (TRANS_FRAMES + 1))), {}))
    for i in range(CTA_N):
        out.append(('c/%02d' % i, sample(CTA, i / (CTA_N - 1)), {}))
    return out


# ----------------------------------------------------------------------------
# exportação de pontos na tela
# ----------------------------------------------------------------------------
def project(p):
    v = world_to_camera_view(scene, cam, Vector(p))
    return v.x, 1 - v.y, v.z


def visible(p, deps):
    p = Vector(p)
    o = cam.matrix_world.translation
    d = p - o
    dist = d.length
    hit, loc, *_ = scene.ray_cast(deps, o, d.normalized(), distance=max(0.0, dist - 0.12))
    return not hit


def export_frame(info, opts):
    deps = bpy.context.evaluated_depsgraph_get()
    rec = dict(day=info['day'], night=info['night'])
    sx, sy, sz = project(cam.matrix_world.translation + info['sun'] * 2000)
    rec['sun'] = [round(sx, 4), round(sy, 4), 1 if (sz > 0 and info['el'] > -1.0) else 0]
    anchors = {}
    for key, p in META['anchors'].items():
        x, y, z = project(p)
        ok = z > 0 and -0.05 < x < 1.05 and -0.05 < y < 1.05
        anchors[key] = [round(x, 4), round(y, 4), 1 if ok else 0]
    rec['a'] = anchors
    if opts.get('still'):
        paths = {}
        for name, pts in META['paths'].items():
            if name.startswith('bicos'):
                paths[name] = [[round(v, 4) for v in project(p)[:2]] for p in pts]
                continue
            step = max(1, len(pts) // 56)
            sel = pts[::step] + ([pts[-1]] if (len(pts) - 1) % step else [])
            row = []
            for p in sel:
                x, y, z = project(p)
                vis = z > 0 and visible(p, deps)
                row.append([round(x, 4), round(y, 4), 1 if vis else 0])
            paths[name] = row
        rec['p'] = paths
    if opts.get('modules') is not None:
        quads = []
        for q in META['modules']:
            flat = []
            for p in q:
                x, y, z = project(p)
                flat += [round(x, 4), round(y, 4)]
            quads.append(flat)
        rec['quads'] = quads
    return rec


def set_modules(n):
    for o in bpy.data.objects:
        if 'mod_index' in o:
            o.hide_render = o['mod_index'] >= n


def set_spray(phase):
    for o in bpy.data.objects:
        if 'spray' in o:
            o.hide_render = o['spray'] != phase


# ----------------------------------------------------------------------------
setup_render()
setup_world()
manifest_path = os.path.join(OUT, 'frames.json')
manifest = json.load(open(manifest_path)) if os.path.exists(manifest_path) else {}
t_all = time.time()
count = 0
for name, k, opts in frames():
    if FILTER and not any(name.startswith(f) for f in FILTER):
        continue
    os.makedirs(os.path.join(OUT, os.path.dirname(name)), exist_ok=True)
    set_modules(opts.get('modules', 32))
    set_spray(opts.get('spray'))
    info = set_time(k['day'], k.get('exp', 0.0), k.get('lamps', 0.0), k.get('nexp', 0.0))
    look(k['pos'], k['target'], k['lens'], k.get('fstop'))
    scene.render.filepath = os.path.join(OUT, name + '.png')
    t = time.time()
    bpy.ops.render.render(write_still=True)
    manifest[name] = export_frame(info, opts)
    count += 1
    print('RENDERED %s %.1fs day=%.3f exp=%.2f' % (name, time.time() - t, k['day'], scene.view_settings.exposure), flush=True)
    with open(manifest_path, 'w') as f:
        json.dump(manifest, f)
print('DONE %d quadros em %.0fs' % (count, time.time() - t_all))
