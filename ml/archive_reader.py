"""Stream documents out of the Public Jira Dataset zip without unzipping to disk or running mongod.

zip entry (deflate) -> gzip -> mongodump --archive stream:
  magic 0x8199e26d | prelude BSON docs ... 0xFFFFFFFF | { namespace-header BSON, body BSON docs ..., 0xFFFFFFFF }*
Works on a partially downloaded zip too (stops at the end of available bytes).
"""
from __future__ import annotations

import struct
import zlib

ENTRY = b"ThePublicJiraDataset/3. DataDump/mongodump-JiraReposAnon.archive"
MAGIC = 0x8199E26D
TERM = 0xFFFFFFFF


def _entry_offset(f, name=ENTRY):
    pos = 0
    while True:
        f.seek(pos)
        h = f.read(30)
        if h[:4] != b"PK\x03\x04":
            raise ValueError("entry not found")
        _, flag, meth, _, _, _, cs, us, nl, el = struct.unpack("<HHHHHIIIHH", h[4:])
        nm = f.read(nl)
        ex = f.read(el)
        j = 0
        while j < len(ex):
            hid, sz = struct.unpack("<HH", ex[j:j + 4])
            if hid == 1:
                vals = list(struct.unpack("<" + "Q" * (sz // 8), ex[j + 4:j + 4 + sz]))
                if us == 0xFFFFFFFF:
                    us = vals.pop(0)
                if cs == 0xFFFFFFFF:
                    cs = vals.pop(0)
            j += 4 + sz
        if nm == name:
            return pos + 30 + nl + el, cs
        pos += 30 + nl + el + cs


class _Stream:
    def __init__(self, path, start_comp=None, chunk=1 << 22):
        self.f = open(path, "rb")
        off, self.cs = _entry_offset(self.f)
        self.f.seek(off)
        self.left = self.cs
        self.inflate = zlib.decompressobj(-15)
        self.gunzip = zlib.decompressobj(31)
        self.buf = bytearray()
        self.chunk = chunk
        self.eof = False
        self.consumed = 0

    def _fill(self, n):
        while len(self.buf) < n and not self.eof:
            data = self.f.read(min(self.chunk, self.left))
            if not data:
                self.eof = True
                break
            self.left -= len(data)
            self.consumed += len(data)
            out = self.gunzip.decompress(self.inflate.decompress(data))
            self.buf += out
        return len(self.buf) >= n

    def read(self, n):
        if not self._fill(n):
            raise EOFError
        out = bytes(self.buf[:n])
        del self.buf[:n]
        return out

    @property
    def progress(self):
        return self.consumed / self.cs


def iter_docs(path, want=None):
    """Yield (collection, raw_bson_bytes). `want(collection)` filters cheaply before decoding."""
    import bson

    s = _Stream(path)
    if struct.unpack("<I", s.read(4))[0] != MAGIC:
        raise ValueError("not a mongodump archive")
    # prelude
    while True:
        n = struct.unpack("<I", s.read(4))[0]
        if n == TERM:
            break
        s.read(n - 4)
    ns = None
    try:
        while True:
            n = struct.unpack("<I", s.read(4))[0]
            if n == TERM:
                ns = None
                continue
            body = s.read(n - 4)
            if ns is None:
                hdr = bson.decode(struct.pack("<I", n) + body)
                ns = hdr.get("collection")
                if hdr.get("EOF"):
                    pass
                continue
            if want is None or want(ns):
                yield ns, struct.pack("<I", n) + body, s.progress
    except EOFError:
        return


def prelude(path):
    import bson

    s = _Stream(path)
    s.read(4)
    out = []
    while True:
        n = struct.unpack("<I", s.read(4))[0]
        if n == TERM:
            break
        out.append(bson.decode(struct.pack("<I", n) + s.read(n - 4)))
    return out
