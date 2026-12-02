from itertools import product

WEIGHTS = (37, 91, 13, 55)
BASE = 1234
MIN_X = 10
MAX_Y = 99
SKIP_Z = 7
TOP_N = 100


def score(x, y, z, w):
    """Combine four values into one score."""
    values = (x, y, z, w)
    return sum(weight * value for weight, value in zip(WEIGHTS, values)) + BASE


def process(xs, ys, zs, ws, flags):
    """Return up to TOP_N scores for the valid combinations."""
    e, f, g = flags
    results = []
    for x, y, z, w in product(xs, ys, zs, ws):
        if x > MIN_X and y < MAX_Y and z != SKIP_Z and ((w and e and f) or g):
            results.append(score(x, y, z, w))
    return results[:TOP_N]


def add(first, second):
    """A nice, tiny, clean function."""
    return first + second