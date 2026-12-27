"""Generate compact, vertex-coloured GLBs from the two decoded museum scans."""
import ctypes
import io
import json
from pathlib import Path
import struct
import sys

ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / "static" / "models"
sys.path.insert(0, str(ROOT / "build" / "qa" / "geometry"))

import meshoptimizer as opt
import numpy as np
from PIL import Image


def read_scan(path):
    raw = path.read_bytes()
    end = 20 + struct.unpack_from("<I", raw, 12)[0]
    doc = json.loads(raw[20:end])
    buf = memoryview(raw)[end + 8:]

    def lookup(slot):
        accessor = doc["accessors"][slot]
        view = doc["bufferViews"][accessor["bufferView"]]
        dtype = {5123: "<u2", 5125: "<u4", 5126: "<f4"}[accessor["componentType"]]
        width = {"VEC3": 3, "VEC2": 2, "SCALAR": 1}[accessor["type"]]
        size = np.dtype(dtype).itemsize
        return np.ndarray(
            (accessor["count"], width), dtype, buffer=buf,
            offset=view.get("byteOffset", 0) + accessor.get("byteOffset", 0),
            strides=(view.get("byteStride", size * width), size),
        )

    primitive = doc["meshes"][0]["primitives"][0]
    attrs = primitive["attributes"]
    pos, normals, uv = (lookup(attrs[key]) for key in ["POSITION", "NORMAL", "TEXCOORD_0"])
    indices = lookup(primitive["indices"])
    material = doc["materials"][primitive["material"]]["pbrMetallicRoughness"]
    texture = doc["textures"][material["baseColorTexture"]["index"]]
    view = doc["bufferViews"][doc["images"][texture["source"]]["bufferView"]]
    start = view.get("byteOffset", 0)
    with Image.open(io.BytesIO(buf[start:start + view["byteLength"]])) as image:
        img = np.asarray(image)
    xy = (uv * np.array([img.shape[1] - 1, img.shape[0] - 1])).round().astype(np.int32)
    rgb = (img[xy[:, 1], xy[:, 0], :3].astype(np.float32) / 255) ** 2.2
    return pos, normals, rgb, indices


def compact_mesh(path, triangles):
    pos, normals, rgb, indices = read_scan(path)
    # Weld split UV seams after sampling the albedo at the vertices.
    points, mapping = np.unique(pos, axis=0, return_inverse=True)
    mapping = mapping.ravel()
    weights = np.bincount(mapping)[:, None]

    def average(values):
        total = np.zeros((len(points), values.shape[1]), dtype=np.float32)
        np.add.at(total, mapping, values)
        return total / weights

    colours = average(rgb)
    normals = average(normals)
    normals /= np.maximum(1e-9, np.linalg.norm(normals, axis=1, keepdims=True))
    idx = np.ascontiguousarray(mapping[indices.ravel()], np.uint32)
    out = np.empty_like(idx)
    attrs = np.ascontiguousarray(np.concatenate([normals, colours], 1), np.float32)
    count = opt.simplify_with_attributes(
        out, idx, np.ascontiguousarray(points, np.float32), attrs,
        np.array([.085, .085, .085, .012, .012, .012], np.float32),
        target_index_count=triangles * 3, target_error=ctypes.c_float(.025),
    )
    keep, faces = np.unique(out[:count], return_inverse=True)
    if not 0 < len(keep) <= 65535:
        raise ValueError(f"Invalid vertex count for 16-bit indices in {path.name}")
    print(path.name, len(indices) // 3, "triangles reduced to", count // 3)
    return points[keep], normals[keep], colours[keep], faces.ravel()


def write_glb(name, positions, normals, colours, indices):
    geometry = bytearray()
    accessors = []
    views = []

    def store(values, kind, dtype, component, **extra):
        data = np.ascontiguousarray(values, dtype=dtype).tobytes()
        views.append(dict(buffer=0, byteOffset=len(geometry), byteLength=len(data)))
        geometry.extend(data)
        geometry.extend(b"\x00" * (-len(geometry) % 4))
        accessors.append(dict(
            bufferView=len(views) - 1, type=kind, componentType=component,
            count=len(values), **extra,
        ))

    store(positions, "VEC3", "<f4", 5126,
          min=positions.min(0).tolist(), max=positions.max(0).tolist())
    store(normals, "VEC3", "<f4", 5126)
    rgba = np.concatenate([(colours * 255).round(), np.full((len(positions), 1), 255)], 1)
    store(rgba, "VEC4", "u1", 5121, normalized=True)
    store(indices, "SCALAR", "<u2", 5123)
    attrs = dict(POSITION=0, NORMAL=1, COLOR_0=2)
    doc = dict(
        asset={"version": "2.0", "generator": "Moresic low-detail mesh",
               "copyright": "CC0, Cleveland Museum of Art"},
        scene=0, scenes=[dict(nodes=[0])], nodes=[dict(mesh=0, name=name)],
        materials=[dict(pbrMetallicRoughness=dict(metallicFactor=0, roughnessFactor=.77))],
        meshes=[dict(primitives=[dict(attributes=attrs, indices=3, material=0)])],
        buffers=[dict(byteLength=len(geometry))], accessors=accessors, bufferViews=views,
    )
    metadata = json.dumps(doc, separators=(",", ":")).encode()
    metadata += b" " * (-len(metadata) % 4)
    size = 28 + len(metadata) + len(geometry)
    data = (b"glTF" + struct.pack("<III", 2, size, len(metadata)) + b"JSON" + metadata
            + struct.pack("<I", len(geometry)) + b"BIN\x00" + geometry)
    (MODELS / f"{name}-lite.glb").write_bytes(data)


if __name__ == "__main__":
    for model, target in [("muse", 16500), ("apollo", 13500)]:
        write_glb(model, *compact_mesh(MODELS / f"{model}.glb", target))
