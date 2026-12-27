"""Quarry: makes the seamless marble textures in static/stone. Run once: python tools/assets/stone.py

Veins are ridged noise bent by more noise, which is roughly how real veins form: cracks, folded, then filled.
Every noise layer repeats exactly, so the pictures tile without a seam.
"""

from pathlib import Path

import numpy as np
from PIL import Image

OUT = Path(__file__).resolve().parents[2] / "static" / "stone"
N = 1024
Y, X = np.mgrid[0:N, 0:N] / N


def noise(x, y, cells, seed):
    """Gradient noise that repeats every whole unit of x and y."""
    angles = np.random.default_rng(seed).random((cells, cells)) * 2 * np.pi
    gx, gy = np.cos(angles), np.sin(angles)
    x, y = x * cells, y * cells
    x0, y0 = np.floor(x).astype(int), np.floor(y).astype(int)
    fx, fy = x - x0, y - y0
    u, v = (t * t * t * (t * (t * 6 - 15) + 10) for t in (fx, fy))

    def corner(i, j):
        a, b = (x0 + i) % cells, (y0 + j) % cells
        return gx[b, a] * (fx - i) + gy[b, a] * (fy - j)

    top = corner(0, 0) * (1 - u) + corner(1, 0) * u
    low = corner(0, 1) * (1 - u) + corner(1, 1) * u
    return (top * (1 - v) + low * v) * 1.5


def clouds(x, y, cells, seed, octaves=5, fall=0.5):
    total, size = 0, 1.0
    for o in range(octaves):
        total = total + noise(x, y, cells * 2**o, seed + o) * size
        size *= fall
    return total


def veins(cells, bend, sharp, seed, slant=1):
    """Thin dark lines where bent noise crosses zero. 1 on the vein, 0 away from it."""
    wx = X + bend * clouds(X, Y, 3, seed + 50)
    wy = Y + bend * clouds(X, Y, 3, seed + 90)
    field = clouds((wx + slant * wy) % 1, wy % 1, cells, seed, 4, 0.55)
    return np.exp(-np.abs(field) * sharp)


def mix(a, b, t):
    return np.asarray(a, float) * (1 - t[..., None]) + np.asarray(b, float) * t[..., None]


def save(name, pixels, quality=86):
    grain = np.random.default_rng(9).normal(0, 0.9, (N, N, 1))  # crystals; also hides banding
    Image.fromarray(np.clip(pixels + grain, 0, 255).astype("uint8")).save(OUT / name, quality=quality, method=6)
    print(name, (OUT / name).stat().st_size // 1024, "KB")


OUT.mkdir(parents=True, exist_ok=True)
fog = np.clip(clouds(X, Y, 2, 1) * 0.6 + 0.5, 0, 1)
patch = np.clip(clouds(X, Y, 3, 21) * 1.4 + 0.45, 0, 1)  # veins fade in and out, never an even net

main, fine, hair = veins(2, 0.16, 26, 3), veins(3, 0.20, 40, 11), veins(5, 0.12, 60, 31)
strength = np.clip(main * 0.75 * patch + fine * 0.45 * (1 - patch) + hair * 0.22, 0, 1)

# Carrara: cool white, blue-grey clouds and veins
light = mix((240, 240, 238), (221, 224, 227), fog)
save("carrara.webp", mix(light, (150, 157, 166), strength * 0.62))

# Nero Marquina: blue-black with sparse white veins and a breath of gold
dark = mix((23, 24, 29), (31, 33, 40), fog)
dark = mix(dark, (128, 128, 132), np.clip(main * patch, 0, 1) ** 1.6 * 0.55)
save("nero.webp", mix(dark, (168, 130, 70), np.clip(hair * (1 - patch), 0, 1) ** 2 * 0.34))

# Neutral relief: laid over a flat colour with "hard-light", it turns that colour into stone
grey = 128 + (fog - 0.5) * 46 + strength * 62 - np.clip(veins(4, 0.24, 30, 71) * patch, 0, 1) * 44
save("slab.webp", np.repeat(grey[..., None], 3, 2), 84)
