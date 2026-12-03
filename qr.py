"""Tiny QR code generator (byte mode, error correction M, versions 1-10) producing an SVG. No dependencies."""

# version -> (ec codewords per block, [(block count, data codewords per block), ...])  for level M
_BLOCKS = {1: (10, [(1, 16)]), 2: (16, [(1, 28)]), 3: (26, [(1, 44)]), 4: (18, [(2, 32)]), 5: (24, [(2, 43)]),
           6: (16, [(4, 27)]), 7: (18, [(4, 31)]), 8: (22, [(2, 38), (2, 39)]), 9: (22, [(3, 36), (2, 37)]),
           10: (26, [(4, 43), (1, 44)])}
_ALIGN = {1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42],
          9: [6, 26, 46], 10: [6, 28, 50]}

_EXP, _LOG = [0] * 512, [0] * 256
_x = 1
for _i in range(255):
    _EXP[_i], _LOG[_x] = _x, _i
    _x <<= 1
    if _x & 0x100:
        _x ^= 0x11D
for _i in range(255, 512):
    _EXP[_i] = _EXP[_i - 255]


def _mul(a, b):
    return 0 if a == 0 or b == 0 else _EXP[_LOG[a] + _LOG[b]]


def _rs_remainder(data, ndeg):
    gen = [1]
    for i in range(ndeg):
        nxt = [0] * (len(gen) + 1)
        for j, c in enumerate(gen):
            nxt[j] ^= c
            nxt[j + 1] ^= _mul(c, _EXP[i])
        gen = nxt
    rem = [0] * ndeg
    for b in data:
        f = b ^ rem[0]
        rem = rem[1:] + [0]
        for i in range(ndeg):
            rem[i] ^= _mul(gen[i + 1], f)
    return rem


def _codewords(data, ver):
    ec, groups = _BLOCKS[ver]
    cap = sum(n * d for n, d in groups)
    bits = "0100" + format(len(data), "08b" if ver < 10 else "016b") + "".join(format(b, "08b") for b in data)
    if len(bits) > cap * 8:
        return None
    bits += "0" * min(4, cap * 8 - len(bits))
    bits += "0" * (-len(bits) % 8)
    cw = [int(bits[i:i + 8], 2) for i in range(0, len(bits), 8)]
    pad = [0xEC, 0x11]
    while len(cw) < cap:
        cw.append(pad[(len(cw) - len(bits) // 8) % 2])
    blocks, pos = [], 0
    for n, d in groups:
        for _ in range(n):
            blocks.append(cw[pos:pos + d])
            pos += d
    ecs = [_rs_remainder(b, ec) for b in blocks]
    out = []
    for i in range(max(len(b) for b in blocks)):
        out += [b[i] for b in blocks if i < len(b)]
    for i in range(ec):
        out += [e[i] for e in ecs]
    return out


def _bch(value, poly, nbits):
    v = value << nbits
    top = poly.bit_length() - 1
    for i in range(v.bit_length() - 1, top - 1, -1):
        if v >> i & 1:
            v ^= poly << (i - top)
    return v


_MASKS = [lambda r, c: (r + c) % 2 == 0, lambda r, c: r % 2 == 0, lambda r, c: c % 3 == 0,
          lambda r, c: (r + c) % 3 == 0, lambda r, c: (r // 2 + c // 3) % 2 == 0,
          lambda r, c: (r * c) % 2 + (r * c) % 3 == 0, lambda r, c: ((r * c) % 2 + (r * c) % 3) % 2 == 0,
          lambda r, c: ((r + c) % 2 + (r * c) % 3) % 2 == 0]


def _build(cw, ver, mask):
    n = 17 + 4 * ver
    m = [[False] * n for _ in range(n)]
    fn = [[False] * n for _ in range(n)]

    def put(r, c, v):
        m[r][c] = v
        fn[r][c] = True

    for r in range(n):  # timing
        put(r, 6, r % 2 == 0)
        put(6, r, r % 2 == 0)
    for (r0, c0) in ((0, 0), (0, n - 7), (n - 7, 0)):  # finders with separators
        for dr in range(-1, 8):
            for dc in range(-1, 8):
                r, c = r0 + dr, c0 + dc
                if 0 <= r < n and 0 <= c < n:
                    dist = max(abs(dr - 3), abs(dc - 3))
                    put(r, c, dist not in (2, 4))
    pos = _ALIGN[ver]
    for r in pos:
        for c in pos:
            if (r, c) in ((pos[0], pos[0]), (pos[0], pos[-1]), (pos[-1], pos[0])):
                continue
            for dr in range(-2, 3):
                for dc in range(-2, 3):
                    put(r + dr, c + dc, max(abs(dr), abs(dc)) != 1)
    # format bits (error correction level M = 00), two copies
    fmt = (_bch(mask, 0x537, 10) | mask << 10) ^ 0x5412
    bit = lambda i: bool(fmt >> i & 1)
    for i in range(6):
        put(i, 8, bit(i))
    put(7, 8, bit(6)); put(8, 8, bit(7)); put(8, 7, bit(8))
    for i in range(9, 15):
        put(8, 14 - i, bit(i))
    for i in range(8):
        put(8, n - 1 - i, bit(i))
    for i in range(8, 15):
        put(n - 15 + i, 8, bit(i))
    put(n - 8, 8, True)
    if ver >= 7:
        vi = ver << 12 | _bch(ver, 0x1F25, 12)
        for i in range(18):
            b = bool(vi >> i & 1)
            a, c = i // 3, i % 3 + n - 11
            put(a, c, b)
            put(c, a, b)
    # data
    bits = [(byte >> k) & 1 for byte in cw for k in range(7, -1, -1)]
    i, up = 0, True
    for right in range(n - 1, 0, -2):
        if right == 6:
            right = 5
        for v in range(n):
            r = n - 1 - v if up else v
            for c in (right, right - 1):
                if not fn[r][c]:
                    val = bool(bits[i]) if i < len(bits) else False
                    i += 1
                    m[r][c] = val != _MASKS[mask](r, c)
        up = not up
    return m


def _penalty(m):
    n = len(m)
    score = 0
    for grid in (m, [list(col) for col in zip(*m)]):
        for row in grid:
            run, prev = 1, row[0]
            for v in row[1:]:
                if v == prev:
                    run += 1
                else:
                    score += run - 2 if run >= 5 else 0
                    run, prev = 1, v
            score += run - 2 if run >= 5 else 0
            s = "".join("1" if v else "0" for v in row)
            for pat in ("10111010000", "00001011101"):
                score += 40 * sum(1 for k in range(len(s) - 10) if s[k:k + 11] == pat)
    for r in range(n - 1):
        for c in range(n - 1):
            if m[r][c] == m[r][c + 1] == m[r + 1][c] == m[r + 1][c + 1]:
                score += 3
    dark = sum(sum(r) for r in m) * 100 // (n * n)
    return score + abs(dark - 50) // 5 * 10


def make(text):
    data = text.encode("utf-8")
    for ver in range(1, 11):
        cw = _codewords(data, ver)
        if cw:
            best = min((_build(cw, ver, k) for k in range(8)), key=_penalty)
            return best
    raise ValueError("text too long for QR label")


def svg_qr(text, border=3):
    m = make(text)
    n = len(m) + 2 * border
    rects = "".join(f'<rect x="{c + border}" y="{r + border}" width="1" height="1"/>'
                    for r, row in enumerate(m) for c, v in enumerate(row) if v)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {n} {n}" shape-rendering="crispEdges">'
            f'<rect width="{n}" height="{n}" fill="#fff"/><g fill="#000">{rects}</g></svg>')
