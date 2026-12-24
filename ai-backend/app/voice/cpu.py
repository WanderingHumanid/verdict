"""Keep interactive speech off efficiency cores on hybrid Windows CPUs."""

import ctypes
import os
import struct
from contextlib import contextmanager
from functools import cache


def _fast_cores(data: bytes, allowed: int) -> tuple[int, ...]:
    # SYSTEM_CPU_SET_INFORMATION has variable-size records. Use one logical
    # processor per physical core, and respect the process's allowed CPUs.
    offset = 0
    cores: dict[int, dict[int, int]] = {}
    while offset + 20 <= len(data):
        size, kind, _, group, cpu, core, _, _, efficiency, flags = struct.unpack_from(
            "<IIIHBBBBBB", data, offset
        )
        if size < 20 or offset + size > len(data):
            return ()
        if kind == 0 and group == 0 and allowed & (1 << cpu) and not flags & 2:
            cores.setdefault(efficiency, {}).setdefault(core, cpu)
        offset += size
    if len(cores) < 2:
        return ()
    return tuple(cores[max(cores)].values())


@cache
def performance_cores() -> tuple[int, ...]:
    if os.name != "nt":
        return ()
    try:
        kernel = ctypes.windll.kernel32
        allowed, system = ctypes.c_size_t(), ctypes.c_size_t()
        if not kernel.GetProcessAffinityMask(
            ctypes.c_void_p(-1), ctypes.byref(allowed), ctypes.byref(system)
        ):
            return ()
        data = ctypes.create_string_buffer(65536)
        length = ctypes.c_uint32()
        if kernel.GetSystemCpuSetInformation(data, len(data), ctypes.byref(length), None, 0):
            return _fast_cores(data.raw[:length.value], allowed.value)
    except (AttributeError, OSError):
        pass
    return ()


@contextmanager
def speech_worker():
    """Restore the pool thread's previous affinity even on interruption."""
    cores = performance_cores()
    if len(cores) < 2:
        yield
        return
    set_mask = ctypes.windll.kernel32.SetThreadAffinityMask
    set_mask.restype = ctypes.c_size_t
    thread = ctypes.c_void_p(-2)
    previous = set_mask(thread, ctypes.c_size_t(sum(1 << cpu for cpu in cores)))
    try:
        yield
    finally:
        if previous:
            set_mask(thread, ctypes.c_size_t(previous))
