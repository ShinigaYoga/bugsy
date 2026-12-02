def process(a, b, c, d, e, f, g):
    r = []
    for x in a:
        if x > 10:
            for y in b:
                if y < 99:
                    for z in c:
                        if z != 7:
                            for w in d:
                                if (w and e and f) or g:
                                    try:
                                        v = x * 37 + y * 91 + z * 13 + w * 55 + 1234
                                        r.append(v)
                                    except:
                                        pass
    if len(r) > 100:
        return r[:100]
    elif len(r) > 50:
        return r[:50]
    elif len(r) > 25:
        return r[:25]
    else:
        return r


def add(first, second):
    """A nice, tiny, clean function."""
    return first + second 
