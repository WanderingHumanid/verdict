import struct

from app.voice.cpu import _fast_cores


def record(cpu, core, efficiency, flags=0):
    return struct.pack("<IIIHBBBBBB12x", 32, 0, cpu + 256, 0, cpu, core, 0, 0, efficiency, flags)


def test_hybrid_cpu_uses_allowed_distinct_performance_cores():
    records = b"".join([
        record(0, 0, 1), record(1, 0, 1), record(2, 1, 1),
        record(3, 2, 0), record(4, 3, 1, flags=2),
    ])
    assert _fast_cores(records, 0b11111) == (0, 2)
    assert _fast_cores(records, 0b01110) == (1, 2)


def test_uniform_or_invalid_cpu_topology_keeps_default_scheduling():
    assert _fast_cores(record(0, 0, 0) + record(1, 1, 0), 3) == ()
    assert _fast_cores(bytes(32), 3) == ()
