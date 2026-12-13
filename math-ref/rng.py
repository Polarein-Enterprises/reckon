"""Seeded PRNG shared bit-for-bit with the TypeScript engine (MATH_SPEC.md section 2.3).

seed string --UTF-8--> cyrb128 --> four uint32 --> sfc32, first 12 outputs discarded.
All arithmetic is on unsigned 32-bit integers; `imul` mirrors JavaScript Math.imul.
"""

M32 = 0xFFFFFFFF


def imul(a: int, b: int) -> int:
    """Low 32 bits of a*b, as an unsigned int (JS: Math.imul(a, b) >>> 0)."""
    return ((a & M32) * (b & M32)) & M32


def cyrb128(seed: str) -> tuple[int, int, int, int]:
    h1, h2, h3, h4 = 1779033703, 3144134277, 1013904242, 2773480762
    for k in seed.encode("utf-8"):
        h1 = h2 ^ imul(h1 ^ k, 597399067)
        h2 = h3 ^ imul(h2 ^ k, 2869860233)
        h3 = h4 ^ imul(h3 ^ k, 951274213)
        h4 = h1 ^ imul(h4 ^ k, 2716044179)
    h1 = imul(h3 ^ (h1 >> 18), 597399067)
    h2 = imul(h4 ^ (h2 >> 22), 2869860233)
    h3 = imul(h1 ^ (h3 >> 17), 951274213)
    h4 = imul(h2 ^ (h4 >> 19), 2716044179)
    h1 ^= h2 ^ h3 ^ h4
    h2 ^= h1
    h3 ^= h1
    h4 ^= h1
    return h1 & M32, h2 & M32, h3 & M32, h4 & M32


class Sfc32:
    WARMUP = 12

    def __init__(self, seed: str):
        self.a, self.b, self.c, self.d = cyrb128(seed)
        for _ in range(self.WARMUP):
            self.next_u32()

    def next_u32(self) -> int:
        a, b, c, d = self.a, self.b, self.c, self.d
        t = (((a + b) & M32) + d) & M32
        d = (d + 1) & M32
        a = b ^ (b >> 9)
        b = (c + ((c << 3) & M32)) & M32
        c = ((c << 21) & M32) | (c >> 11)
        c = (c + t) & M32
        self.a, self.b, self.c, self.d = a, b, c, d
        return t

    def index(self, n: int) -> int:
        """Integer in [0, n): floor(u32 * n / 2^32). JS: Math.floor(u * n / 4294967296)."""
        if n <= 0 or n > 1 << 21:
            raise ValueError("n out of range")
        return (self.next_u32() * n) >> 32
