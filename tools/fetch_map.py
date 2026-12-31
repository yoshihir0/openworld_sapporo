"""Download and bake real-world data for one 2 km map.

Sources (attribution is shown in-game and in the README):
  - OpenStreetMap via the Overpass API  (c) OpenStreetMap contributors, ODbL
  - GSI Japan tiles (cyberjapandata.gsi.go.jp): seamless aerial photo, 5 m elevation (dem5a)

Outputs into public/maps/<id>/ (see cells.py):
  map.json    roads (graph), buildings, parks, water, piers, rails, trees  (local metres, x = east, z = south)
  dem.bin     uint16 little-endian height grid in centimetres above the lowest point
  ground.jpg  aerial photo of the playable area
  far.jpg     low-resolution aerial photo of the surroundings

Run:  python tools/fetch_map.py <map id>   (see cells.py; raw downloads are cached in tools/.cache)
"""
import io, json, math, os, sys, time, hashlib, random
import numpy as np
import requests
from PIL import Image

from cells import S, W, N, E, OUT  # the cell named by the first argument

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, 'tools', '.cache')
os.makedirs(OUT, exist_ok=True)
os.makedirs(CACHE, exist_ok=True)
UA = {'User-Agent': 'open-world-map-baker/1.0'}

# playable area: one 2 km cell of the grid, chosen by the first argument (see cells.py)
LAT0, LON0 = (S + N) / 2, (W + E) / 2
M_LAT = 110920.0
M_LON = 111320.0 * math.cos(math.radians(LAT0))
HX = (E - W) / 2 * M_LON  # half extents in metres
HZ = (N - S) / 2 * M_LAT
CELL = 4.0  # DEM grid spacing


def to_local(lat, lon):
    return (lon - LON0) * M_LON, -(lat - LAT0) * M_LAT


def cached(name, fetch):
    p = os.path.join(CACHE, name)
    if os.path.exists(p):
        return open(p, 'rb').read()
    data = fetch()
    open(p, 'wb').write(data)
    return data


def http(url, **kw):
    for attempt in range(4):
        r = requests.get(url, headers=UA, timeout=120, **kw)
        if r.status_code == 200:
            return r.content
        if r.status_code == 404:
            return b''
        time.sleep(3 + attempt * 4)
    raise RuntimeError(f'{url} -> {r.status_code}')


def log(text):
    print(text, flush=True)  # shown as it happens in the dev server's console


# ---------------------------------------------------------------- tiles
def px(lat, lon, z):
    n = 256 * 2 ** z
    return (lon + 180) / 360 * n, (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n


def mosaic(layer, ext, z, s, w, n, e, mode):
    """Stitch tiles covering the box and crop exactly to it."""
    x0, y0 = px(n, w, z)
    x1, y1 = px(s, e, z)
    tx0, ty0, tx1, ty1 = int(x0 // 256), int(y0 // 256), int(x1 // 256), int(y1 // 256)
    img = Image.new(mode, ((tx1 - tx0 + 1) * 256, (ty1 - ty0 + 1) * 256))
    total, done = (tx1 - tx0 + 1) * (ty1 - ty0 + 1), 0
    for tx in range(tx0, tx1 + 1):
        for ty in range(ty0, ty1 + 1):
            done += 1
            if done == total or done % max(1, total // 5) == 0:
                log(f'  {layer} z{z}: タイル {done}/{total}')
            url = f'https://cyberjapandata.gsi.go.jp/xyz/{layer}/{z}/{tx}/{ty}.{ext}'
            data = cached(f'{layer}_{z}_{tx}_{ty}.{ext}', lambda: http(url))
            if data:
                img.paste(Image.open(io.BytesIO(data)).convert(mode), ((tx - tx0) * 256, (ty - ty0) * 256))
    return img.crop((round(x0 - tx0 * 256), round(y0 - ty0 * 256), round(x1 - tx0 * 256), round(y1 - ty0 * 256)))


def bake_photos():
    g = mosaic('seamlessphoto', 'jpg', 18, S, W, N, E, 'RGB')
    scale = min(1.0, 4096 / max(g.size))
    if scale < 1:
        g = g.resize((round(g.width * scale), round(g.height * scale)), Image.LANCZOS)
    g.save(os.path.join(OUT, 'ground.jpg'), quality=84)
    # surroundings: 3x the playable extent in every direction
    k = 3.0
    f = mosaic('seamlessphoto', 'jpg', 15, LAT0 - (N - S) / 2 * k, LON0 - (E - W) / 2 * k, LAT0 + (N - S) / 2 * k, LON0 + (E - W) / 2 * k, 'RGB')
    f.save(os.path.join(OUT, 'far.jpg'), quality=80)
    print('photos', g.size, f.size)
    return k


def bake_dem():
    """GSI elevation PNG: h = (R*65536 + G*256 + B) * 0.01 m, (128,0,0) = no data."""
    z = 15
    m = 0.0006  # margin so bilinear sampling at the edge has data
    img = mosaic('dem5a_png', 'png', z, S - m, W - m, N + m, E + m, 'RGB')
    a = np.asarray(img).astype(np.int64)
    v = a[..., 0] * 65536 + a[..., 1] * 256 + a[..., 2]
    h = np.where(v < 2 ** 23, v, v - 2 ** 24) * 0.01
    nodata = (v == 2 ** 23) | (v == 0)  # marked as no data, or no tile at all (black)
    h[nodata] = np.nan
    if nodata.any():
        # the 5 m survey does not cover all of Japan (mountains, islands): take those parts from the 10 m one
        coarse = np.asarray(mosaic('dem_png', 'png', 14, S - m, W - m, N + m, E + m, 'RGB')).astype(np.int64)
        cv = coarse[..., 0] * 65536 + coarse[..., 1] * 256 + coarse[..., 2]
        ch = np.where(cv < 2 ** 23, cv, cv - 2 ** 24) * 0.01
        ch[(cv == 2 ** 23) | (cv == 0)] = 0  # the sea
        ch = np.asarray(Image.fromarray(ch.astype(np.float32), 'F').resize((h.shape[1], h.shape[0]), Image.BILINEAR))
        h = np.where(nodata, ch, h)
    # fill gaps (water, missing survey) from neighbours
    for _ in range(60):
        if not np.isnan(h).any():
            break
        pad = np.pad(h, 1, mode='edge')
        stack = np.stack([pad[1:-1, :-2], pad[1:-1, 2:], pad[:-2, 1:-1], pad[2:, 1:-1]])
        mean = np.nanmean(stack, axis=0)
        h = np.where(np.isnan(h), mean, h)
    h = np.nan_to_num(h, nan=float(np.nanmin(h)))
    # resample to a regular local grid
    nx, nz = int(2 * HX / CELL) + 1, int(2 * HZ / CELL) + 1
    lat_top, lat_bot, lon_l, lon_r = N + m, S - m, W - m, E + m
    xs = np.linspace(-HX, HX, nx)
    zs = np.linspace(-HZ, HZ, nz)
    lon = LON0 + xs / M_LON
    lat = LAT0 - zs / M_LAT
    u = (lon - lon_l) / (lon_r - lon_l) * (h.shape[1] - 1)
    w_ = (lat_top - lat) / (lat_top - lat_bot) * (h.shape[0] - 1)
    u0 = np.clip(np.floor(u).astype(int), 0, h.shape[1] - 2)
    w0 = np.clip(np.floor(w_).astype(int), 0, h.shape[0] - 2)
    fu, fw = (u - u0)[None, :], (w_ - w0)[:, None]
    grid = (h[np.ix_(w0, u0)] * (1 - fu) * (1 - fw) + h[np.ix_(w0, u0 + 1)] * fu * (1 - fw)
            + h[np.ix_(w0 + 1, u0)] * (1 - fu) * fw + h[np.ix_(w0 + 1, u0 + 1)] * fu * fw)
    # light smoothing: the survey is noisy at 5 m
    for _ in range(2):
        p = np.pad(grid, 1, mode='edge')
        grid = (p[1:-1, 1:-1] * 4 + p[1:-1, :-2] + p[1:-1, 2:] + p[:-2, 1:-1] + p[2:, 1:-1]) / 8
    return grid, nx, nz


# ---------------------------------------------------------------- OSM
def fetch_osm():
    q = f"""[out:json][timeout:120];
(
  way["highway"]({S},{W},{N},{E});
  way["building"]({S},{W},{N},{E});
  nwr["attraction"="big_wheel"]({S},{W},{N},{E});
  relation["building"]["type"="multipolygon"]({S},{W},{N},{E});
  way["leisure"~"^(park|garden|pitch|playground)$"]({S},{W},{N},{E});
  way["landuse"~"^(grass|forest|cemetery|religious|recreation_ground)$"]({S},{W},{N},{E});
  way["natural"~"^(water|wood|scrub)$"]({S},{W},{N},{E});
  relation["natural"="water"]({S},{W},{N},{E});
  way["natural"="coastline"]({S},{W},{N},{E});
  way["man_made"~"^(pier|breakwater|quay|groyne)$"]({S},{W},{N},{E});
  way["railway"~"^(rail|subway|tram|light_rail)$"]({S},{W},{N},{E});
  node["natural"="tree"]({S},{W},{N},{E});
);
out body; >; out skel qt;"""

    def get():
        for host in ['https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter']:
            try:
                r = requests.post(host, data={'data': q}, headers=UA, timeout=180)
                if r.status_code == 200 and r.content[:1] == b'{':
                    return r.content
                print('overpass', host, r.status_code)
            except Exception as ex:  # noqa
                print('overpass', host, ex)
            time.sleep(5)
        raise RuntimeError('Overpass unavailable')

    return json.loads(cached('osm_' + hashlib.md5(q.encode()).hexdigest()[:8] + '.json', get).decode('utf-8', 'replace'))


ROAD_CLASS = {  # class id, default width (m), cars allowed, AI traffic allowed
    'motorway': (7, 10, 1, 1), 'motorway_link': (7, 7, 1, 1),  # expressways (the game treats class 7 as arterials without walkers)
    'trunk': (0, 9, 1, 1), 'primary': (0, 9, 1, 1), 'secondary': (1, 8, 1, 1), 'tertiary': (2, 6.5, 1, 1),
    'trunk_link': (2, 5, 1, 1), 'primary_link': (2, 5, 1, 1), 'secondary_link': (2, 5, 1, 1), 'tertiary_link': (2, 5, 1, 1),
    'unclassified': (3, 5, 1, 0), 'residential': (3, 4.5, 1, 0), 'living_street': (3, 4.5, 1, 0), 'service': (4, 3, 1, 0),
    'pedestrian': (5, 5, 0, 0), 'footway': (6, 1.8, 0, 0), 'path': (6, 1.6, 0, 0), 'steps': (6, 1.8, 0, 0), 'cycleway': (6, 1.8, 0, 0),
}


def area2(p):
    return sum(p[i][0] * p[(i + 1) % len(p)][1] - p[(i + 1) % len(p)][0] * p[i][1] for i in range(len(p)))


def clean_ring(pts):
    out = []
    for q in pts:
        if not out or math.hypot(q[0] - out[-1][0], q[1] - out[-1][1]) > 0.3:
            out.append(q)
    if len(out) > 1 and math.hypot(out[0][0] - out[-1][0], out[0][1] - out[-1][1]) < 0.3:
        out.pop()
    if len(out) < 3:
        return None
    if area2(out) < 0:
        out.reverse()
    return out


def inside(p):
    return abs(p[0]) <= HX and abs(p[1]) <= HZ


def pip(x, z, ring):
    c = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, zi = ring[i]
        xj, zj = ring[j]
        if (zi > z) != (zj > z) and x < (xj - xi) * (z - zi) / (zj - zi) + xi:
            c = not c
        j = i
    return c


def relation_rings(rel, role, ways, nodes):
    """The closed rings of one role of a multipolygon; a ring is often split into several ways."""
    parts = [ways[m['ref']]['nodes'] for m in rel['members']
             if m['type'] == 'way' and m.get('role') == role and m['ref'] in ways]
    out = []
    while parts:
        chain = list(parts.pop())
        while chain[0] != chain[-1]:
            k = next((k for k, p in enumerate(parts) if chain[-1] in (p[0], p[-1])), None)
            if k is None:
                break
            p = parts.pop(k)
            chain += (p if p[0] == chain[-1] else p[::-1])[1:]
        if chain[0] == chain[-1]:
            ring = clean_ring([nodes[n] for n in chain if n in nodes])
            if ring:
                out.append(ring)
    return out


def with_islands(outers, inners):
    """Hang each island on the outline around it by a cut of no width: the game fills outlines by even-odd."""
    for isle in inners:
        for ring in outers:
            if pip(*isle[0], ring):
                i, j = min(((i, j) for i in range(len(ring)) for j in range(len(isle))),
                           key=lambda k: math.dist(ring[k[0]], isle[k[1]]))
                ring[i + 1:i + 1] = isle[j:] + isle[:j + 1] + [ring[i]]
                break
    return outers


def sea_rings(ways, nodes):
    """The sea as outlines. OpenStreetMap only draws the coastline, with the water on its right."""
    coast = [w['nodes'] for w in ways.values() if w.get('tags', {}).get('natural') == 'coastline']
    starts = {w[0]: w for w in coast}
    ends = {w[-1] for w in coast}
    used, chains = set(), []
    for first in [w for w in coast if w[0] not in ends] + coast:  # open chains first, then the closed ones
        if first[0] in used:
            continue
        used.add(first[0])
        chain = list(first)
        while chain[-1] in starts and chain[-1] not in used:
            used.add(chain[-1])
            chain += starts[chain[-1]][1:]
        chains.append(chain)

    def cut(a, b):
        """The part of segment ab inside the square, and whether it was cut at either end; None if outside."""
        t0, t1 = 0.0, 1.0
        for p, q in ((a[0] - b[0], a[0] + HX), (b[0] - a[0], HX - a[0]), (a[1] - b[1], a[1] + HZ), (b[1] - a[1], HZ - a[1])):
            if p == 0:
                if q < 0:
                    return None
            elif p < 0:
                t0 = max(t0, q / p)
            else:
                t1 = min(t1, q / p)
        if t0 >= t1:
            return None
        at = lambda t: (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
        return at(t0), at(t1), t1 < 1

    pieces, islands = [], []  # pieces cross the square from border to border
    for c in chains:
        pts = [nodes[n] for n in c if n in nodes]
        if c[0] == c[-1] and all(inside(p) for p in pts):
            islands.append(pts[:-1])
            continue
        cur = None
        for a, b in zip(pts, pts[1:]):
            part = cut(a, b)
            if not part:
                continue
            cur = cur or [part[0]]
            cur.append(part[1])
            if part[2]:  # gone out of the square
                pieces.append(cur)
                cur = None
        if cur:
            pieces.append(cur)

    def along(p):
        """Distance clockwise (seen with north up) round the border from the north-west corner."""
        x, z = p
        side = min((abs(z + HZ), 0), (abs(x - HX), 1), (abs(z - HZ), 2), (abs(x + HX), 3))[1]
        return [x + HX, 2 * HX + z + HZ, 2 * HX + 2 * HZ + (HX - x), 4 * HX + 2 * HZ + (HZ - z)][side]

    total = 4 * HX + 4 * HZ
    corners = [(0, (-HX, -HZ)), (2 * HX, (HX, -HZ)), (2 * HX + 2 * HZ, (HX, HZ)), (4 * HX + 2 * HZ, (-HX, HZ))]
    on_border = lambda p: abs(abs(p[0]) - HX) <= 1 or abs(abs(p[1]) - HZ) <= 1
    todo = [p for p in pieces if on_border(p[0]) and on_border(p[-1])]  # a broken coastline is left out
    rings = []
    while todo:
        first = todo.pop()
        ring = list(first)
        while True:  # from where a piece leaves, along the border to where the next one comes in
            t = along(ring[-1])
            ahead = lambda q: (along(q) - t) % total
            nxt = min(todo + [first], key=lambda p: ahead(p[0]))
            gap = ahead(nxt[0])
            ring += [c for d0, c in sorted(corners, key=lambda c: (c[0] - t) % total) if 0 < (d0 - t) % total < gap]
            if nxt is first:
                break
            todo.remove(nxt)
            ring += nxt
        rings.append(ring)
    islands = [i for i in islands if len(i) >= 3 and abs(area2(i)) / 2 > 500]  # not worth a hole: bridge piers and the like
    if islands and not pieces:  # islands alone: everything round them is sea
        rings = [[c for _, c in corners]]
    rings = [r for r in (clean_ring(r) for r in rings) if r]
    return with_islands(rings, islands)


def pier_rings(ways, nodes):
    """Piers and breakwaters: land that stands in the sea and is not part of the coastline."""
    out = []
    for w in ways.values():
        t = w.get('tags', {})
        if t.get('man_made') not in ('pier', 'breakwater', 'quay', 'groyne'):
            continue
        pts = [nodes[n] for n in w['nodes'] if n in nodes]
        if len(pts) > 3 and w['nodes'][0] == w['nodes'][-1]:
            rings = [pts[:-1]]
        else:  # drawn as a line: a strip of its width along each stretch
            try:
                half = float(t.get('width', '4').split()[0]) / 2
            except ValueError:
                half = 2.0
            rings = []
            for (ax, az), (bx, bz) in zip(pts, pts[1:]):
                d = math.hypot(bx - ax, bz - az)
                if d < 0.1:
                    continue
                ux, uz = (bx - ax) / d * half, (bz - az) / d * half
                ax, az, bx, bz = ax - ux, az - uz, bx + ux, bz + uz
                rings.append([(ax - uz, az + ux), (bx - uz, bz + ux), (bx + uz, bz - ux), (ax + uz, az - ux)])
        out += [[(max(-HX, min(HX, x)), max(-HZ, min(HZ, z))) for x, z in r] for r in rings if any(inside(p) for p in r)]
    return out


def read_roads(ways, nodes):
    """The ways that are roads, and how often each node is used (more than once: split there)."""
    use = {}
    road_ways = []
    for w in ways.values():
        t = w.get('tags', {})
        hw = t.get('highway')
        if hw not in ROAD_CLASS or t.get('tunnel') in ('yes', 'building_passage') and hw in ('footway', 'steps'):
            continue
        if t.get('tunnel') == 'yes' or str(t.get('layer', '0')).startswith('-') or t.get('indoor') == 'yes' or t.get('area') == 'yes':
            continue
        if t.get('access') in ('private', 'no') and hw == 'service':
            continue
        cls, width, car, ai = ROAD_CLASS[hw]
        try:
            lanes = int(str(t.get('lanes', '0')).split(';')[0])
        except ValueError:
            lanes = 0
        if cls == 7:
            if lanes:
                width = max(width if lanes >= 2 else 4, lanes * 3.1 + 1.2)
        elif lanes and car:
            width = lanes * 3.0 + 0.6  # as mapped
        elif car and hw in ('trunk', 'primary', 'secondary', 'tertiary') and t.get('oneway') in ('yes', '-1', '1'):
            width = {0: 7, 1: 6.5, 2: 6}[cls]  # one carriageway of a divided road
        ids = [n for n in w['nodes'] if n in nodes]
        ow = t.get('oneway')
        if ow == '-1':
            ids.reverse()
        oneway = 1 if ow in ('yes', '-1', '1') or t.get('junction') == 'roundabout' else 0
        if cls == 7 and ow != 'no':
            oneway = 1  # implied on expressways
        # elevated carriageways keep their OSM layer (the game works out their height); footbridges stay on the ground
        bridge = 0
        if car and t.get('bridge') and t.get('bridge') != 'no':
            try:
                bridge = max(1, min(5, int(t.get('layer', 1))))
            except ValueError:
                bridge = 1
        road_ways.append((ids, cls, round(width, 1), car, ai, oneway, bridge, t.get('name', '')))
        for k, n in enumerate(ids):
            use[n] = use.get(n, 0) + (2 if k in (0, len(ids) - 1) else 1)
    return road_ways, use


def split(ids, use):
    """A way cut into the stretches between its junctions."""
    start = 0
    for k in range(1, len(ids)):
        if use[ids[k]] > 1 or k == len(ids) - 1:
            yield ids[start:k + 1]
            start = k


def clip(pts):
    """The parts of a line inside the map, cut exactly at its edge so that the next map's roads meet them.

    Each part is a list of (index into pts, or None for a point made on the edge, and the point)."""
    parts, part = [], []
    for i in range(len(pts) - 1):
        (x0, z0), (x1, z1) = pts[i], pts[i + 1]
        t0, t1 = 0.0, 1.0
        for p, q in ((x0 - x1, x0 + HX), (x1 - x0, HX - x0), (z0 - z1, z0 + HZ), (z1 - z0, HZ - z0)):
            if p == 0:
                if q < 0:
                    t1 = -1.0
            elif p < 0:
                t0 = max(t0, q / p)
            else:
                t1 = min(t1, q / p)
        if t0 >= t1:
            continue
        at = lambda t: (x0 + (x1 - x0) * t, z0 + (z1 - z0) * t)
        if not part:
            part = [(i, pts[i]) if t0 == 0 else (None, at(t0))]
        part.append((i + 1, pts[i + 1]) if t1 == 1 else (None, at(t1)))
        if t1 < 1:
            parts.append(part)
            part = []
    if part:
        parts.append(part)
    return [p for p in parts if sum(math.dist(a[1], b[1]) for a, b in zip(p, p[1:])) >= 1]


def find_wheel(ways, nodes, elements):
    """The largest ferris wheel as [x, z, dir, height or None] for landmarks.json, or None.

    The wheel stands in the plane of the long side of its outline, so a rider faces across it; of the two ways across,
    the western one is taken. A wheel mapped as a point gets 270 and can be turned in the editor.
    """
    best, size = None, -1.0
    for e in elements:
        if e.get('tags', {}).get('attraction') != 'big_wheel':
            continue
        if e['type'] == 'node':
            pts = [nodes[e['id']]]
        elif e['type'] == 'way':
            pts = [nodes[n] for n in e['nodes'] if n in nodes]
            if len(pts) > 2 and pts[0] == pts[-1]:
                pts = pts[:-1]
        else:
            continue
        if not pts:
            continue
        x0, x1 = min(p[0] for p in pts), max(p[0] for p in pts)
        z0, z1 = min(p[1] for p in pts), max(p[1] for p in pts)
        x, z = (x0 + x1) / 2, (z0 + z1) / 2
        if not inside((x, z)) or math.hypot(x1 - x0, z1 - z0) <= size:
            continue
        size = math.hypot(x1 - x0, z1 - z0)
        dir = 270
        if len(pts) > 1:
            # the principal axis of the outline, sampled along its edges so that crowded corners do not pull it
            walk = [(a[0] + (b[0] - a[0]) * k / 16, a[1] + (b[1] - a[1]) * k / 16) for a, b in zip(pts, pts[1:] + pts[:1]) for k in range(16)]
            mx, mz = sum(p[0] for p in walk) / len(walk), sum(p[1] for p in walk) / len(walk)
            xx = sum((p[0] - mx) ** 2 for p in walk)
            zz = sum((p[1] - mz) ** 2 for p in walk)
            xz = sum((p[0] - mx) * (p[1] - mz) for p in walk)
            a = math.atan2(2 * xz, xx - zz) / 2  # from east towards south
            dir = round(math.degrees(a)) % 180  # facing across the axis, clockwise from north
            dir += 180 if dir < 135 else 0
        try:
            height = float(str(e['tags'].get('height', '')).replace('m', '').strip())
        except ValueError:
            height = None
        best = [round(x, 1), round(z, 1), dir % 360, height]
    return best


def main():
    log('1/4 道路と建物を取得中（OpenStreetMap）')
    osm = fetch_osm()
    nodes = {e['id']: to_local(e['lat'], e['lon']) for e in osm['elements'] if e['type'] == 'node'}
    ways = {e['id']: e for e in osm['elements'] if e['type'] == 'way'}
    rels = [e for e in osm['elements'] if e['type'] == 'relation']
    rng = random.Random(7)

    log('2/4 標高を取得中（国土地理院）')
    grid, nx, nz = bake_dem()

    def height(x, z):
        u = min(max((x + HX) / CELL, 0), nx - 1.001)
        w_ = min(max((z + HZ) / CELL, 0), nz - 1.001)
        i, j = int(u), int(w_)
        fu, fw = u - i, w_ - j
        return (grid[j, i] * (1 - fu) * (1 - fw) + grid[j, i + 1] * fu * (1 - fw) + grid[j + 1, i] * (1 - fu) * fw + grid[j + 1, i + 1] * fu * fw)

    # ---- buildings
    buildings = []

    def add_building(ring, tags, osm_id):
        ring = clean_ring(ring)
        # a big wheel is mapped as a building as tall as itself: as a box it would be a tower (the game has its own)
        if not ring or tags.get('attraction') == 'big_wheel':
            return
        a = area2(ring) / 2
        cx = sum(p[0] for p in ring) / len(ring)
        cz = sum(p[1] for p in ring) / len(ring)
        if a < 12 or not inside((cx, cz)):
            return
        if tags.get('building') in ('roof', 'carport') or tags.get('location') == 'underground' or str(tags.get('layer', '0')).startswith('-'):
            return
        h = None
        try:
            if 'height' in tags:
                h = float(str(tags['height']).replace('m', '').strip())
            elif 'building:levels' in tags:
                h = float(tags['building:levels']) * 3.3 + 1.5
        except ValueError:
            h = None
        if h is None:
            r = random.Random(osm_id)
            # unmapped heights: most are two to five storeys
            if a < 70: h = r.uniform(5.5, 8)
            elif a < 160: h = r.uniform(6.5, 10)
            elif a < 400: h = r.uniform(8, 15)
            elif a < 1500: h = r.uniform(10, 22)
            else: h = r.uniform(12, 26)
        buildings.append({'h': round(min(h, 320), 1), 'p': ring, 'a': a, 'name': tags.get('name', ''), 'c': (cx, cz)})

    for w in ways.values():
        t = w.get('tags', {})
        if 'building' in t and len(w['nodes']) >= 4 and w['nodes'][0] == w['nodes'][-1]:
            add_building([nodes[n] for n in w['nodes'] if n in nodes], t, w['id'])
    for r in rels:
        t = r.get('tags', {})
        if 'building' in t:
            for m in r['members']:
                w = ways.get(m['ref']) if m['type'] == 'way' and m.get('role') in ('outer', '') else None
                if w and len(w['nodes']) >= 4 and w['nodes'][0] == w['nodes'][-1]:
                    add_building([nodes[n] for n in w['nodes'] if n in nodes], t, r['id'] * 1000 + m['ref'] % 1000)

    # ---- roads: split ways into graph edges at shared nodes
    road_ways, use = read_roads(ways, nodes)

    node_index, node_list, edges = {}, [], []

    def nid(n):
        if n not in node_index:
            node_index[n] = len(node_list)
            node_list.append(nodes[n])
        return node_index[n]

    def new_node(q):
        node_list.append(q)
        return len(node_list) - 1

    for ids, cls, width, car, ai, oneway, bridge, name in road_ways:
        for seg in split(ids, use):
            for part in clip([nodes[n] for n in seg]):
                pts = [q for _, q in part]
                ends = [nid(seg[i]) if i is not None else new_node(q) for i, q in (part[0], part[-1])]
                edges.append({'a': ends[0], 'b': ends[1], 'k': cls, 'w': width, 'car': car, 'ai': ai, 'o': oneway, 'br': bridge, 'p': pts})

    if not any(e['car'] and e['k'] != 7 for e in edges):
        sys.exit('NOROADS')  # the game needs a road to start on

    # ---- drop buildings that sit on a carriageway (station decks, mapping offsets)
    cell = 24.0
    index = {}
    for bi, b in enumerate(buildings):
        xs = [q[0] for q in b['p']]
        zs = [q[1] for q in b['p']]
        b['bb'] = (min(xs), min(zs), max(xs), max(zs))
        for cx in range(int(b['bb'][0] // cell), int(b['bb'][2] // cell) + 1):
            for cz in range(int(b['bb'][1] // cell), int(b['bb'][3] // cell) + 1):
                index.setdefault((cx, cz), []).append(bi)
    dropped = set()
    for e in edges:
        if not e['car']:
            continue
        half = e['w'] / 2 * (0.8 if e['ai'] else 0.45)
        p = e['p']
        for i in range(len(p) - 1):
            dx, dz = p[i + 1][0] - p[i][0], p[i + 1][1] - p[i][1]
            seg = math.hypot(dx, dz)
            if seg < 0.01:
                continue
            nxn, nzn = -dz / seg, dx / seg
            for s in range(int(seg / 2.5) + 1):
                f = min(1.0, s * 2.5 / seg)
                for off in (-half, 0, half):
                    x, z = p[i][0] + dx * f + nxn * off, p[i][1] + dz * f + nzn * off
                    for bi in index.get((int(x // cell), int(z // cell)), []):
                        b = buildings[bi]
                        if bi not in dropped and b['bb'][0] <= x <= b['bb'][2] and b['bb'][1] <= z <= b['bb'][3] and pip(x, z, b['p']):
                            dropped.add(bi)
    kept = [b for i, b in enumerate(buildings) if i not in dropped]

    # ---- areas, rails, trees
    def rings(pred):
        out = []
        for w in ways.values():
            t = w.get('tags', {})
            if pred(t) and len(w['nodes']) >= 4 and w['nodes'][0] == w['nodes'][-1]:
                r = clean_ring([nodes[n] for n in w['nodes'] if n in nodes])
                if r and any(inside(q) for q in r):
                    out.append(r)
        return out

    green = rings(lambda t: t.get('leisure') in ('park', 'garden', 'pitch', 'playground') or t.get('landuse') in ('grass', 'forest', 'cemetery', 'religious', 'recreation_ground') or t.get('natural') in ('wood', 'scrub'))
    water = rings(lambda t: t.get('natural') == 'water')
    for r in rels:
        if r.get('tags', {}).get('natural') == 'water':
            water += with_islands(*(relation_rings(r, role, ways, nodes) for role in ('outer', 'inner')))
    water += sea_rings(ways, nodes)
    bare = pier_rings(ways, nodes)
    rails = []
    for w in ways.values():
        t = w.get('tags', {})
        if t.get('railway') in ('rail', 'subway', 'tram', 'light_rail') and t.get('tunnel') != 'yes' and not str(t.get('layer', '0')).startswith('-'):
            # cut at the edge: a long straight piece often has only one point inside the map
            rails += [[q for _, q in part] for part in clip([nodes[n] for n in w['nodes'] if n in nodes])]
    trees = [to_local(e['lat'], e['lon']) for e in osm['elements'] if e['type'] == 'node' and e.get('tags', {}).get('natural') == 'tree']
    trees = [t for t in trees if inside(t)]

    # ---- write
    log('3/4 航空写真を取得中（国土地理院）')
    base = float(grid.min())
    dem = np.clip(np.round((grid - base) * 100), 0, 65535).astype('<u2')
    dem.tofile(os.path.join(OUT, 'dem.bin'))
    far_k = bake_photos()

    def flat(pts):
        return [round(v * 10) for q in pts for v in q]  # decimetres

    log('4/4 地図データを書き出し中')
    data = {
        'hx': round(HX, 1), 'hz': round(HZ, 1), 'cell': CELL, 'nx': nx, 'nz': nz, 'base': round(base, 2), 'farScale': far_k,
        'origin': [LAT0, LON0], 'mLat': M_LAT, 'mLon': round(M_LON, 2),
        'nodes': flat(node_list),
        'edges': [[e['a'], e['b'], e['k'], round(e['w'] * 10), e['car'], e['ai'], e['o'], flat(e['p']), e['br']] for e in edges],
        'buildings': [[round(b['h'] * 10), flat(b['p'])] for b in kept],
        'named': [[b['name'], round(b['c'][0]), round(b['c'][1]), b['h'], round(b['a'])] for b in kept if b['name'] and b['a'] > 600],
        'green': [flat(r) for r in green], 'water': [flat(r) for r in water], 'bare': [flat(r) for r in bare], 'rails': [flat(r) for r in rails], 'trees': flat(trees),
    }
    if not os.path.exists(os.path.join(OUT, 'stores.json')):
        open(os.path.join(OUT, 'stores.json'), 'w').write('[]')
    with open(os.path.join(OUT, 'map.json'), 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
    wheel = find_wheel(ways, nodes, osm['elements'])
    marks = os.path.join(OUT, 'landmarks.json')
    # not over one placed in the editor, nor on Minato Mirai, whose wheel the game places itself (src/world/landmarks.ts)
    if wheel and not os.path.exists(marks) and os.path.basename(OUT) != 'p3546287_13964143':
        with open(marks, 'w', encoding='utf-8') as f:
            json.dump([{'kind': 'wheel', 'x': wheel[0], 'z': wheel[1], 'dir': wheel[2], **({'height': wheel[3]} if wheel[3] else {})}], f)
        log(f'観覧車を見つけました（x {wheel[0]}, z {wheel[1]}, 向き {wheel[2]}, 高さ {wheel[3] or "不明"}）')
    print(f'extent {2 * HX:.0f} x {2 * HZ:.0f} m, dem {nx}x{nz}, height range {grid.min():.1f}..{grid.max():.1f} m')
    print(f'nodes {len(node_list)}, edges {len(edges)} (ai {sum(e["ai"] for e in edges)}, car {sum(e["car"] for e in edges)}), '
          f'buildings {len(kept)} (dropped {len(dropped)}), green {len(green)}, water {len(water)}, piers {len(bare)}, rails {len(rails)}, trees {len(trees)}')
    for n in sorted(data['named'], key=lambda q: -q[3])[:25]:
        print('  ', n)
    print('map.json', os.path.getsize(os.path.join(OUT, 'map.json')) // 1024, 'KB')


if __name__ == '__main__':
    main()
