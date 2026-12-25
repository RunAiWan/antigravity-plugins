#!/usr/bin/env python3
import base64
import json
import os
import shutil
import signal
import subprocess
import sys
import threading
import time

if os.name != "nt":
    import fcntl
    import pty
    import select
    import struct
    import termios
else:
    import ctypes
    from ctypes import wintypes


def set_winsize(fd, rows, cols):
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    except Exception:
        pass


_EMIT_LOCK = threading.Lock()


def emit(obj):
    line = json.dumps(obj, ensure_ascii=False) + "\n"
    with _EMIT_LOCK:
        sys.stdout.write(line)
        sys.stdout.flush()


class BufferedEmitter:
    """Coalesces bursty PTY output chunks (16ms or 32KB) to reduce IPC/UI overhead."""

    def __init__(self, interval=0.016, max_bytes=32768):
        self.interval = interval
        self.max_bytes = max_bytes
        self._buf = bytearray()
        self._lock = threading.Lock()
        self._timer = None
        self._closed = False

    def _cancel_timer(self):
        if self._timer is not None:
            self._timer.cancel()
            self._timer = None

    def flush(self):
        with self._lock:
            self._cancel_timer()
            if not self._buf:
                return
            payload = bytes(self._buf)
            self._buf.clear()
        emit({"type": "out", "data": base64.b64encode(payload).decode("ascii")})

    def push(self, data):
        if not data:
            return
        should_flush = False
        with self._lock:
            if self._closed:
                return
            self._buf.extend(data)
            if len(self._buf) >= self.max_bytes:
                should_flush = True
            elif self._timer is None:
                self._timer = threading.Timer(self.interval, self.flush)
                self._timer.daemon = True
                self._timer.start()
        if should_flush:
            self.flush()

    def close(self):
        with self._lock:
            self._closed = True
        self.flush()


def pick_windows_shell():
    for name in ("pwsh.exe", "powershell.exe"):
        found = shutil.which(name)
        if found:
            return found
    return os.environ.get("COMSPEC") or "cmd.exe"


if os.name == "nt":
    _WIN_KERNEL32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _TH32CS_SNAPPROCESS = 0x00000002
    _PROCESS_TERMINATE = 0x0001
    _INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value
    _CREATE_NO_WINDOW = 0x08000000

    class _PROCESSENTRY32W(ctypes.Structure):
        _fields_ = [
            ("dwSize", wintypes.DWORD),
            ("cntUsage", wintypes.DWORD),
            ("th32ProcessID", wintypes.DWORD),
            ("th32DefaultHeapID", ctypes.c_size_t),
            ("th32ModuleID", wintypes.DWORD),
            ("cntThreads", wintypes.DWORD),
            ("th32ParentProcessID", wintypes.DWORD),
            ("pcPriClassBase", wintypes.LONG),
            ("dwFlags", wintypes.DWORD),
            ("szExeFile", wintypes.WCHAR * 260),
        ]

    _WIN_KERNEL32.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    _WIN_KERNEL32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    _WIN_KERNEL32.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(_PROCESSENTRY32W)]
    _WIN_KERNEL32.Process32FirstW.restype = wintypes.BOOL
    _WIN_KERNEL32.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(_PROCESSENTRY32W)]
    _WIN_KERNEL32.Process32NextW.restype = wintypes.BOOL
    _WIN_KERNEL32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    _WIN_KERNEL32.OpenProcess.restype = wintypes.HANDLE
    _WIN_KERNEL32.TerminateProcess.argtypes = [wintypes.HANDLE, ctypes.c_uint]
    _WIN_KERNEL32.TerminateProcess.restype = wintypes.BOOL
    _WIN_KERNEL32.CloseHandle.argtypes = [wintypes.HANDLE]
    _WIN_KERNEL32.CloseHandle.restype = wintypes.BOOL

    _WIN_SKIP_EXES = frozenset(("conhost.exe", "openconsole.exe"))

    def win_snapshot_children():
        """Return children_map {ppid: [(pid, exe), ...]} and live_pids via Toolhelp32 (~1ms)."""
        snap = _WIN_KERNEL32.CreateToolhelp32Snapshot(_TH32CS_SNAPPROCESS, 0)
        if not snap or snap == _INVALID_HANDLE_VALUE:
            return {}, set()
        children_map = {}
        live_pids = set()
        try:
            entry = _PROCESSENTRY32W()
            entry.dwSize = ctypes.sizeof(_PROCESSENTRY32W)
            ok = _WIN_KERNEL32.Process32FirstW(snap, ctypes.byref(entry))
            while ok:
                pid = int(entry.th32ProcessID)
                ppid = int(entry.th32ParentProcessID)
                exe = str(entry.szExeFile or "").lower()
                if pid > 0:
                    live_pids.add(pid)
                    if pid != ppid:
                        children_map.setdefault(ppid, []).append((pid, exe))
                ok = _WIN_KERNEL32.Process32NextW(snap, ctypes.byref(entry))
        finally:
            _WIN_KERNEL32.CloseHandle(snap)
        return children_map, live_pids

    def win_list_descendants(root_pid):
        """Enumerate all descendant PIDs of root_pid (bottom-up) via Toolhelp32 (~1ms, zero black window)."""
        if not root_pid or root_pid <= 0:
            return []
        children_map, _ = win_snapshot_children()
        order = []
        visited = {int(root_pid)}
        queue = [int(root_pid)]
        idx = 0
        while idx < len(queue):
            cur = queue[idx]
            idx += 1
            for child_pid, exe in children_map.get(cur, ()):
                if child_pid in visited:
                    continue
                visited.add(child_pid)
                if exe in _WIN_SKIP_EXES:
                    continue
                order.append(child_pid)
                queue.append(child_pid)
        order.reverse()
        return order

    def win_list_remaining(target_roots):
        """Enumerate live PIDs in target_roots plus their descendants (never new prompt children of shell)."""
        if not target_roots:
            return []
        children_map, live_pids = win_snapshot_children()
        order = []
        visited = set()
        queue = []
        for pid in target_roots:
            if pid in live_pids and pid not in visited:
                visited.add(pid)
                order.append(pid)
                queue.append(pid)
        idx = 0
        while idx < len(queue):
            cur = queue[idx]
            idx += 1
            for child_pid, exe in children_map.get(cur, ()):
                if child_pid in visited:
                    continue
                visited.add(child_pid)
                if exe in _WIN_SKIP_EXES:
                    continue
                order.append(child_pid)
                queue.append(child_pid)
        order.reverse()
        return order

    def win_kill_pids(pids):
        killed = 0
        fallback = []
        for pid in pids:
            h = _WIN_KERNEL32.OpenProcess(_PROCESS_TERMINATE, False, int(pid))
            if h:
                try:
                    if _WIN_KERNEL32.TerminateProcess(h, 1):
                        killed += 1
                    else:
                        fallback.append(pid)
                finally:
                    _WIN_KERNEL32.CloseHandle(h)
            else:
                fallback.append(pid)
        for pid in fallback:
            try:
                res = subprocess.run(
                    ["taskkill", "/F", "/T", "/PID", str(pid)],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=2,
                    creationflags=_CREATE_NO_WINDOW,
                )
                if res.returncode == 0:
                    killed += 1
            except Exception:
                pass
        return killed

    def win_spawn_interrupt(shell_pid, send_ctrl_c_fn, state_box, force=False, req_id=None):
        with state_box["lock"]:
            state_box["gen"] += 1
            my_gen = state_box["gen"]

        def emit_superseded():
            emit({"type": "interrupted", "reqId": req_id, "superseded": True, "hadChildren": False, "forced": bool(force), "killed": 0})

        def worker():
            try:
                desc = win_list_descendants(shell_pid)
                if not desc:
                    send_ctrl_c_fn()
                    emit({"type": "interrupted", "reqId": req_id, "hadChildren": False, "forced": False, "killed": 0})
                    return

                target_roots = set(desc)
                initial_count = len(desc)

                if not force:
                    send_ctrl_c_fn()
                    deadline = time.monotonic() + 0.30
                    while time.monotonic() < deadline:
                        time.sleep(0.04)
                        if state_box["gen"] != my_gen:
                            emit_superseded()
                            return
                        rem = win_list_remaining(target_roots)
                        if not rem:
                            emit({"type": "interrupted", "reqId": req_id, "hadChildren": True, "forced": False, "killed": initial_count})
                            return
                        target_roots.update(rem)

                if state_box["gen"] != my_gen:
                    emit_superseded()
                    return
                remaining = win_list_remaining(target_roots)
                target_roots.update(remaining)
                killed = win_kill_pids(remaining)
                # Brief sweep ONLY for descendants of target_roots (never newly spawned prompt children of shell)
                sweep_deadline = time.monotonic() + 0.15
                while time.monotonic() < sweep_deadline:
                    time.sleep(0.04)
                    if state_box["gen"] != my_gen:
                        emit_superseded()
                        return
                    leftover = win_list_remaining(target_roots)
                    if not leftover:
                        break
                    target_roots.update(leftover)
                    killed += win_kill_pids(leftover)
                emit({"type": "interrupted", "reqId": req_id, "hadChildren": True, "forced": True, "killed": max(killed, initial_count)})
            except Exception:
                emit({"type": "interrupted", "reqId": req_id, "hadChildren": False, "forced": bool(force), "killed": 0})

        threading.Thread(target=worker, daemon=True).start()
else:
    def unix_snapshot_procs():
        """Return (children_map, pgid_map, live_pids) via a single fast ps call."""
        try:
            out = subprocess.check_output(
                ["ps", "-eo", "pid=,ppid=,pgid="],
                stderr=subprocess.DEVNULL,
                timeout=1.5,
            ).decode("utf-8", errors="ignore")
        except Exception:
            return {}, {}, set()
        children_map = {}
        pgid_map = {}
        live_pids = set()
        for line in out.splitlines():
            parts = line.split()
            if len(parts) < 3:
                continue
            try:
                pid = int(parts[0])
                ppid = int(parts[1])
                pgid = int(parts[2])
            except ValueError:
                continue
            live_pids.add(pid)
            pgid_map[pid] = pgid
            if pid != ppid:
                children_map.setdefault(ppid, []).append(pid)
        return children_map, pgid_map, live_pids

    def unix_list_descendants(root_pid):
        """Return (descendants_bottom_up, pgid_map) for root_pid via a single fast ps call."""
        if not root_pid or root_pid <= 0:
            return [], {}
        children_map, pgid_map, _ = unix_snapshot_procs()
        order = []
        visited = {int(root_pid)}
        queue = [int(root_pid)]
        idx = 0
        while idx < len(queue):
            cur = queue[idx]
            idx += 1
            for child_pid in children_map.get(cur, ()):
                if child_pid in visited:
                    continue
                visited.add(child_pid)
                order.append(child_pid)
                queue.append(child_pid)
        order.reverse()
        return order, pgid_map

    def unix_get_fg_pgid(master_fd, shell_pgid):
        try:
            fg = os.tcgetpgrp(master_fd)
            if fg > 0 and fg != shell_pgid:
                return fg
        except Exception:
            pass
        return None

    def unix_is_tty_isig(master_fd):
        try:
            attrs = termios.tcgetattr(master_fd)
            return bool(attrs[3] & termios.ISIG)
        except Exception:
            return False

    def unix_collect_job_targets(target_roots, target_pgids, shell_pid, shell_pgid):
        """Collect remaining live PIDs & non-shell PGIDs belonging strictly to the interrupted job.
        Never matches new shell prompt/precmd subprocesses (e.g. starship, git, zoxide) running in shell_pgid.
        """
        children_map, pgid_map, live_pids = unix_snapshot_procs()
        order = []
        visited = {int(shell_pid)}
        queue = []

        # Seed from live processes in target_pgids (catches processes reparented to PID 1)
        for pid, pg in pgid_map.items():
            if pid in visited:
                continue
            if pg in target_pgids and pg != shell_pgid:
                visited.add(pid)
                order.append(pid)
                queue.append(pid)

        # Seed from live PIDs previously identified as part of this job (catches setsid/setpgid children)
        for pid in target_roots:
            if pid in visited or pid not in live_pids:
                continue
            visited.add(pid)
            order.append(pid)
            queue.append(pid)

        # Walk descendants of all matched job processes
        idx = 0
        while idx < len(queue):
            cur = queue[idx]
            idx += 1
            for child_pid in children_map.get(cur, ()):
                if child_pid in visited:
                    continue
                visited.add(child_pid)
                order.append(child_pid)
                queue.append(child_pid)

        order.reverse()
        active_pgids = set()
        for pid in order:
            pg = pgid_map.get(pid)
            if pg and pg != shell_pgid:
                active_pgids.add(pg)
        return order, active_pgids

    def unix_signal_job(pgids, pids, shell_pgid, sig):
        for pg in pgids:
            if pg and pg != shell_pgid:
                try:
                    os.killpg(pg, sig)
                except Exception:
                    pass
        for pid in pids:
            try:
                os.kill(pid, sig)
            except Exception:
                pass

    def unix_spawn_interrupt(shell_pid, master_fd, state_box, force=False, req_id=None):
        with state_box["lock"]:
            state_box["gen"] += 1
            my_gen = state_box["gen"]

        def emit_superseded():
            emit({"type": "interrupted", "reqId": req_id, "superseded": True, "hadChildren": False, "forced": bool(force), "killed": 0})

        def worker():
            try:
                try:
                    shell_pgid = os.getpgid(shell_pid)
                except Exception:
                    shell_pgid = shell_pid

                # Identify the active foreground job; when shell owns the TTY (fg_pgid is None),
                # never kill shell_pgid children (like starship/precmd) — just send Ctrl+C.
                fg_pgid = unix_get_fg_pgid(master_fd, shell_pgid)
                if not fg_pgid:
                    try:
                        os.write(master_fd, b"\x03")
                    except Exception:
                        pass
                    emit({"type": "interrupted", "reqId": req_id, "hadChildren": False, "forced": False, "killed": 0})
                    return

                target_pgids = {fg_pgid}
                target_roots = set()
                remaining, active_pgids = unix_collect_job_targets(target_roots, target_pgids, shell_pid, shell_pgid)
                target_roots.update(remaining)
                target_pgids.update(active_pgids)
                initial_count = max(len(remaining), 1)

                if not force:
                    isig_on = unix_is_tty_isig(master_fd)
                    try:
                        os.write(master_fd, b"\x03")
                    except Exception:
                        pass
                    # If TTY ISIG is on, writing \x03 already delivered SIGINT to fg_pgid;
                    # signal any extra detached pgids/pids (or all if TTY was in raw/-isig mode).
                    if isig_on:
                        extra_pgids = {pg for pg in active_pgids if pg != fg_pgid}
                        if extra_pgids:
                            unix_signal_job(extra_pgids, [], shell_pgid, signal.SIGINT)
                    else:
                        unix_signal_job(active_pgids | {fg_pgid}, remaining, shell_pgid, signal.SIGINT)

                    deadline = time.monotonic() + 0.30
                    while time.monotonic() < deadline:
                        time.sleep(0.04)
                        if state_box["gen"] != my_gen:
                            emit_superseded()
                            return
                        remaining, active_pgids = unix_collect_job_targets(target_roots, target_pgids, shell_pid, shell_pgid)
                        cur_fg = unix_get_fg_pgid(master_fd, shell_pgid)
                        if not remaining and cur_fg not in target_pgids:
                            emit({"type": "interrupted", "reqId": req_id, "hadChildren": True, "forced": False, "killed": initial_count})
                            return
                        target_roots.update(remaining)
                        target_pgids.update(active_pgids)

                    # Escalate to SIGTERM after ~300ms (scoped strictly to the interrupted job)
                    if state_box["gen"] != my_gen:
                        emit_superseded()
                        return
                    remaining, active_pgids = unix_collect_job_targets(target_roots, target_pgids, shell_pid, shell_pgid)
                    cur_fg = unix_get_fg_pgid(master_fd, shell_pgid)
                    if not remaining and cur_fg not in target_pgids:
                        emit({"type": "interrupted", "reqId": req_id, "hadChildren": True, "forced": False, "killed": initial_count})
                        return
                    target_roots.update(remaining)
                    target_pgids.update(active_pgids)
                    unix_signal_job(active_pgids | ({cur_fg} if cur_fg in target_pgids else set()), remaining, shell_pgid, signal.SIGTERM)

                    deadline = time.monotonic() + 0.35
                    while time.monotonic() < deadline:
                        time.sleep(0.04)
                        if state_box["gen"] != my_gen:
                            emit_superseded()
                            return
                        remaining, active_pgids = unix_collect_job_targets(target_roots, target_pgids, shell_pid, shell_pgid)
                        cur_fg = unix_get_fg_pgid(master_fd, shell_pgid)
                        if not remaining and cur_fg not in target_pgids:
                            emit({"type": "interrupted", "reqId": req_id, "hadChildren": True, "forced": True, "killed": initial_count})
                            return
                        target_roots.update(remaining)
                        target_pgids.update(active_pgids)

                # Final escalation: SIGKILL (at ~650ms, or 0ms when force=True), scoped strictly to target job
                if state_box["gen"] != my_gen:
                    emit_superseded()
                    return
                remaining, active_pgids = unix_collect_job_targets(target_roots, target_pgids, shell_pid, shell_pgid)
                cur_fg = unix_get_fg_pgid(master_fd, shell_pgid)
                if remaining or cur_fg in target_pgids:
                    target_roots.update(remaining)
                    target_pgids.update(active_pgids)
                    unix_signal_job(active_pgids | ({cur_fg} if cur_fg in target_pgids else set()), remaining, shell_pgid, signal.SIGKILL)

                    sweep_deadline = time.monotonic() + 0.15
                    while time.monotonic() < sweep_deadline:
                        time.sleep(0.04)
                        if state_box["gen"] != my_gen:
                            emit_superseded()
                            return
                        leftover, l_pgids = unix_collect_job_targets(target_roots, target_pgids, shell_pid, shell_pgid)
                        l_fg = unix_get_fg_pgid(master_fd, shell_pgid)
                        if not leftover and l_fg not in target_pgids:
                            break
                        target_roots.update(leftover)
                        target_pgids.update(l_pgids)
                        unix_signal_job(l_pgids | ({l_fg} if l_fg in target_pgids else set()), leftover, shell_pgid, signal.SIGKILL)

                try:
                    termios.tcflow(master_fd, termios.TCOON)
                except Exception:
                    pass
                emit({"type": "interrupted", "reqId": req_id, "hadChildren": True, "forced": True, "killed": initial_count})
            except Exception:
                emit({"type": "interrupted", "reqId": req_id, "hadChildren": False, "forced": bool(force), "killed": 0})

        threading.Thread(target=worker, daemon=True).start()


class ConPTYInitError(OSError):
    pass


def run_windows_conpty(cwd, cols, rows):
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    HPCON = ctypes.c_void_p
    HANDLE = wintypes.HANDLE
    DWORD = wintypes.DWORD
    BOOL = wintypes.BOOL
    SIZE_T = ctypes.c_size_t
    LPVOID = ctypes.c_void_p
    LPCWSTR = wintypes.LPCWSTR
    LPWSTR = wintypes.LPWSTR

    class COORD(ctypes.Structure):
        _fields_ = [("X", ctypes.c_short), ("Y", ctypes.c_short)]

    class STARTUPINFOW(ctypes.Structure):
        _fields_ = [
            ("cb", DWORD),
            ("lpReserved", LPWSTR),
            ("lpDesktop", LPWSTR),
            ("lpTitle", LPWSTR),
            ("dwX", DWORD),
            ("dwY", DWORD),
            ("dwXSize", DWORD),
            ("dwYSize", DWORD),
            ("dwXCountChars", DWORD),
            ("dwYCountChars", DWORD),
            ("dwFillAttribute", DWORD),
            ("dwFlags", DWORD),
            ("wShowWindow", wintypes.WORD),
            ("cbReserved2", wintypes.WORD),
            ("lpReserved2", ctypes.POINTER(ctypes.c_byte)),
            ("hStdInput", HANDLE),
            ("hStdOutput", HANDLE),
            ("hStdError", HANDLE),
        ]

    class STARTUPINFOEXW(ctypes.Structure):
        _fields_ = [
            ("StartupInfo", STARTUPINFOW),
            ("lpAttributeList", LPVOID),
        ]

    class PROCESS_INFORMATION(ctypes.Structure):
        _fields_ = [
            ("hProcess", HANDLE),
            ("hThread", HANDLE),
            ("dwProcessId", DWORD),
            ("dwThreadId", DWORD),
        ]

    PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE = 0x00020016
    EXTENDED_STARTUPINFO_PRESENT = 0x00080000
    CREATE_UNICODE_ENVIRONMENT = 0x00000400
    STARTF_USESTDHANDLES = 0x00000100
    STILL_ACTIVE = 259

    kernel32.CreatePipe.argtypes = [ctypes.POINTER(HANDLE), ctypes.POINTER(HANDLE), LPVOID, DWORD]
    kernel32.CreatePipe.restype = BOOL
    kernel32.CloseHandle.argtypes = [HANDLE]
    kernel32.CloseHandle.restype = BOOL
    kernel32.ReadFile.argtypes = [HANDLE, LPVOID, DWORD, ctypes.POINTER(DWORD), LPVOID]
    kernel32.ReadFile.restype = BOOL
    kernel32.WriteFile.argtypes = [HANDLE, LPVOID, DWORD, ctypes.POINTER(DWORD), LPVOID]
    kernel32.WriteFile.restype = BOOL
    kernel32.CreatePseudoConsole.argtypes = [COORD, HANDLE, HANDLE, DWORD, ctypes.POINTER(HPCON)]
    kernel32.CreatePseudoConsole.restype = ctypes.c_long
    kernel32.ResizePseudoConsole.argtypes = [HPCON, COORD]
    kernel32.ResizePseudoConsole.restype = ctypes.c_long
    kernel32.ClosePseudoConsole.argtypes = [HPCON]
    kernel32.ClosePseudoConsole.restype = None
    kernel32.InitializeProcThreadAttributeList.argtypes = [LPVOID, DWORD, DWORD, ctypes.POINTER(SIZE_T)]
    kernel32.InitializeProcThreadAttributeList.restype = BOOL
    kernel32.UpdateProcThreadAttribute.argtypes = [LPVOID, DWORD, ctypes.c_size_t, LPVOID, SIZE_T, LPVOID, LPVOID]
    kernel32.UpdateProcThreadAttribute.restype = BOOL
    kernel32.DeleteProcThreadAttributeList.argtypes = [LPVOID]
    kernel32.DeleteProcThreadAttributeList.restype = None
    kernel32.CreateProcessW.argtypes = [
        LPCWSTR, LPWSTR, LPVOID, LPVOID, BOOL, DWORD, LPVOID, LPCWSTR, LPVOID, ctypes.POINTER(PROCESS_INFORMATION)
    ]
    kernel32.CreateProcessW.restype = BOOL
    kernel32.GetExitCodeProcess.argtypes = [HANDLE, ctypes.POINTER(DWORD)]
    kernel32.GetExitCodeProcess.restype = BOOL
    kernel32.WaitForSingleObject.argtypes = [HANDLE, DWORD]
    kernel32.WaitForSingleObject.restype = DWORD
    kernel32.TerminateProcess.argtypes = [HANDLE, ctypes.c_uint]
    kernel32.TerminateProcess.restype = BOOL

    in_read, in_write = HANDLE(), HANDLE()
    out_read, out_write = HANDLE(), HANDLE()
    if not kernel32.CreatePipe(ctypes.byref(in_read), ctypes.byref(in_write), None, 0):
        raise ConPTYInitError("CreatePipe(in) failed")
    if not kernel32.CreatePipe(ctypes.byref(out_read), ctypes.byref(out_write), None, 0):
        kernel32.CloseHandle(in_read)
        kernel32.CloseHandle(in_write)
        raise ConPTYInitError("CreatePipe(out) failed")

    h_pc = HPCON()
    hr = kernel32.CreatePseudoConsole(COORD(cols, rows), in_read, out_write, 0, ctypes.byref(h_pc))
    kernel32.CloseHandle(in_read)
    kernel32.CloseHandle(out_write)
    if hr != 0:
        kernel32.CloseHandle(in_write)
        kernel32.CloseHandle(out_read)
        raise ConPTYInitError(f"CreatePseudoConsole failed: 0x{hr & 0xffffffff:08x}")

    attr_size = SIZE_T(0)
    kernel32.InitializeProcThreadAttributeList(None, 1, 0, ctypes.byref(attr_size))
    attr_buf = ctypes.create_string_buffer(attr_size.value)
    if not kernel32.InitializeProcThreadAttributeList(attr_buf, 1, 0, ctypes.byref(attr_size)):
        kernel32.ClosePseudoConsole(h_pc)
        kernel32.CloseHandle(in_write)
        kernel32.CloseHandle(out_read)
        raise ConPTYInitError("InitializeProcThreadAttributeList failed")

    if not kernel32.UpdateProcThreadAttribute(
        attr_buf,
        0,
        PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
        h_pc,
        ctypes.sizeof(HPCON),
        None,
        None,
    ):
        kernel32.DeleteProcThreadAttributeList(attr_buf)
        kernel32.ClosePseudoConsole(h_pc)
        kernel32.CloseHandle(in_write)
        kernel32.CloseHandle(out_read)
        raise ConPTYInitError("UpdateProcThreadAttribute failed")

    si = STARTUPINFOEXW()
    si.StartupInfo.cb = ctypes.sizeof(STARTUPINFOEXW)
    si.StartupInfo.dwFlags = STARTF_USESTDHANDLES
    si.StartupInfo.hStdInput = None
    si.StartupInfo.hStdOutput = None
    si.StartupInfo.hStdError = None
    si.lpAttributeList = ctypes.cast(attr_buf, LPVOID)
    pi = PROCESS_INFORMATION()

    shell = pick_windows_shell()
    shell_lower = shell.lower()
    if "powershell" in shell_lower or "pwsh" in shell_lower:
        init_cmd = (
            "[Console]::InputEncoding=[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false);"
            "$OutputEncoding=[System.Text.UTF8Encoding]::new($false);"
            "chcp 65001 > $null;"
            "Import-Module PSReadLine -ErrorAction SilentlyContinue"
        )
        cmd_str = f'"{shell}" -NoLogo -NoExit -Command "{init_cmd}"'
    else:
        cmd_str = f'"{shell}" /K chcp 65001 >nul'
    cmd_buf = ctypes.create_unicode_buffer(cmd_str)
    ok = kernel32.CreateProcessW(
        None,
        cmd_buf,
        None,
        None,
        False,
        EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
        None,
        cwd,
        ctypes.byref(si),
        ctypes.byref(pi),
    )
    kernel32.DeleteProcThreadAttributeList(attr_buf)
    if not ok:
        err = ctypes.get_last_error()
        kernel32.ClosePseudoConsole(h_pc)
        kernel32.CloseHandle(in_write)
        kernel32.CloseHandle(out_read)
        raise ConPTYInitError(f"CreateProcessW failed: {err}")

    kernel32.CloseHandle(pi.hThread)
    stop_event = threading.Event()
    write_lock = threading.Lock()
    interrupt_state = {"lock": threading.Lock(), "gen": 0}

    def write_all(raw_bytes):
        if not raw_bytes:
            return
        with write_lock:
            mv = memoryview(raw_bytes)
            total = len(raw_bytes)
            offset = 0
            while offset < total:
                chunk = bytes(mv[offset:])
                buf = ctypes.create_string_buffer(chunk, len(chunk))
                written = DWORD(0)
                ok_w = kernel32.WriteFile(in_write, buf, len(chunk), ctypes.byref(written), None)
                if not ok_w or written.value == 0:
                    break
                offset += written.value

    def stdin_reader():
        try:
            for line in sys.stdin:
                line = line.strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                except Exception:
                    continue
                mtype = msg.get("type")
                if mtype == "in":
                    raw = base64.b64decode(msg.get("data", ""))
                    write_all(raw)
                elif mtype == "resize":
                    r = max(2, int(msg.get("rows", 24)))
                    c = max(10, int(msg.get("cols", 80)))
                    kernel32.ResizePseudoConsole(h_pc, COORD(c, r))
                elif mtype == "interrupt":
                    win_spawn_interrupt(
                        pi.dwProcessId,
                        lambda: write_all(b"\x03"),
                        interrupt_state,
                        force=bool(msg.get("force")),
                        req_id=msg.get("reqId"),
                    )
                elif mtype == "check_busy":
                    busy = len(win_list_descendants(pi.dwProcessId)) > 0
                    emit({"type": "busy_result", "reqId": msg.get("reqId"), "busy": busy})
                elif mtype == "kill":
                    break
        except Exception:
            pass
        finally:
            stop_event.set()
            try:
                win_kill_pids(win_list_descendants(pi.dwProcessId))
            except Exception:
                pass
            try:
                kernel32.TerminateProcess(pi.hProcess, 1)
            except Exception:
                pass

    t = threading.Thread(target=stdin_reader, daemon=True)
    t.start()

    emitter = BufferedEmitter()
    try:
        buf = ctypes.create_string_buffer(16384)
        bytes_read = DWORD(0)
        while not stop_event.is_set():
            ok_read = kernel32.ReadFile(out_read, buf, 16384, ctypes.byref(bytes_read), None)
            if not ok_read or bytes_read.value == 0:
                break
            emitter.push(buf.raw[: bytes_read.value])
    finally:
        emitter.close()
        stop_event.set()
        try:
            kernel32.ClosePseudoConsole(h_pc)
        except Exception:
            pass
        try:
            kernel32.CloseHandle(in_write)
            kernel32.CloseHandle(out_read)
        except Exception:
            pass
        kernel32.WaitForSingleObject(pi.hProcess, 300)
        exit_code = DWORD(0)
        if kernel32.GetExitCodeProcess(pi.hProcess, ctypes.byref(exit_code)) and exit_code.value != STILL_ACTIVE:
            code = int(exit_code.value)
        else:
            try:
                kernel32.TerminateProcess(pi.hProcess, 1)
            except Exception:
                pass
            code = -1
        kernel32.CloseHandle(pi.hProcess)
        emit({"type": "exit", "code": code})


def run_windows_pipe_fallback(cwd):
    shell = pick_windows_shell()
    shell_lower = shell.lower()
    if "powershell" in shell_lower or "pwsh" in shell_lower:
        init_cmd = (
            "[Console]::InputEncoding=[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false);"
            "$OutputEncoding=[System.Text.UTF8Encoding]::new($false);"
            "chcp 65001 > $null"
        )
        args = [shell, "-NoLogo", "-NoExit", "-Command", init_cmd]
    else:
        args = [shell, "/K", "chcp 65001 >nul"]
    proc = subprocess.Popen(
        args,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        cwd=cwd,
    )
    stop_event = threading.Event()
    interrupt_state = {"lock": threading.Lock(), "gen": 0}

    def send_pipe_ctrl_c():
        if proc.stdin:
            try:
                proc.stdin.write(b"\x03")
                proc.stdin.flush()
            except Exception:
                pass

    def stdin_reader():
        try:
            for line in sys.stdin:
                line = line.strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                except Exception:
                    continue
                mtype = msg.get("type")
                if mtype == "in" and proc.stdin:
                    raw = base64.b64decode(msg.get("data", ""))
                    if raw:
                        proc.stdin.write(raw)
                        proc.stdin.flush()
                elif mtype == "interrupt":
                    win_spawn_interrupt(
                        proc.pid,
                        send_pipe_ctrl_c,
                        interrupt_state,
                        force=bool(msg.get("force")),
                        req_id=msg.get("reqId"),
                    )
                elif mtype == "check_busy":
                    busy = len(win_list_descendants(proc.pid)) > 0
                    emit({"type": "busy_result", "reqId": msg.get("reqId"), "busy": busy})
                elif mtype == "kill":
                    break
        except Exception:
            pass
        finally:
            stop_event.set()
            try:
                win_kill_pids(win_list_descendants(proc.pid))
            except Exception:
                pass
            try:
                proc.terminate()
            except Exception:
                pass

    threading.Thread(target=stdin_reader, daemon=True).start()
    try:
        while not stop_event.is_set() and proc.stdout:
            data = proc.stdout.read1(16384) if hasattr(proc.stdout, "read1") else proc.stdout.read(1024)
            if not data:
                break
            emit({"type": "out", "data": base64.b64encode(data).decode("ascii")})
    finally:
        try:
            proc.terminate()
            code = proc.wait(timeout=0.3)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
            code = -1
        emit({"type": "exit", "code": code})


def main():
    if os.name == "nt":
        for stream in (sys.stdin, sys.stdout, sys.stderr):
            try:
                if hasattr(stream, "reconfigure"):
                    stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass
    cwd = sys.argv[1] if len(sys.argv) > 1 and os.path.isdir(sys.argv[1]) else os.path.expanduser("~")
    cols = int(sys.argv[2]) if len(sys.argv) > 2 else 80
    rows = int(sys.argv[3]) if len(sys.argv) > 3 else 24

    if os.name == "nt":
        try:
            run_windows_conpty(cwd, cols, rows)
        except ConPTYInitError as exc:
            warn = f"\r\n[ghostty-terminal] ConPTY init failed ({exc}), falling back to pipe mode\r\n".encode("utf-8", errors="replace")
            emit({"type": "out", "data": base64.b64encode(warn).decode("ascii")})
            run_windows_pipe_fallback(cwd)
        return

    shell = os.environ.get("SHELL") or "/bin/zsh"

    master_fd, slave_fd = pty.openpty()
    set_winsize(master_fd, rows, cols)

    env = os.environ.copy()
    env.pop("__CFBundleIdentifier", None)
    env.pop("STARSHIP_CONFIG", None)
    starship_cfg = os.path.expanduser("~/.config/starship.toml")
    if os.path.isfile(starship_cfg):
        env["STARSHIP_CONFIG"] = starship_cfg
    env["TERM_PROGRAM"] = "ghostty"
    env["TERM"] = "xterm-256color"
    env["COLORTERM"] = "truecolor"
    env.setdefault("LANG", "zh_CN.UTF-8")
    env.setdefault("LC_ALL", "zh_CN.UTF-8")

    def preexec():
        os.setsid()
        fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)

    proc = subprocess.Popen(
        [shell, "-l"],
        stdin=slave_fd,
        stdout=slave_fd,
        stderr=slave_fd,
        cwd=cwd,
        env=env,
        preexec_fn=preexec,
        close_fds=True,
    )
    os.close(slave_fd)

    stop_event = threading.Event()
    interrupt_state = {"lock": threading.Lock(), "gen": 0}

    def stdin_reader():
        try:
            for line in sys.stdin:
                line = line.strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                except Exception:
                    continue
                mtype = msg.get("type")
                if mtype == "in":
                    raw = base64.b64decode(msg.get("data", ""))
                    if raw:
                        os.write(master_fd, raw)
                elif mtype == "resize":
                    r = max(2, int(msg.get("rows", 24)))
                    c = max(10, int(msg.get("cols", 80)))
                    set_winsize(master_fd, r, c)
                elif mtype == "interrupt":
                    unix_spawn_interrupt(
                        proc.pid,
                        master_fd,
                        interrupt_state,
                        force=bool(msg.get("force")),
                        req_id=msg.get("reqId"),
                    )
                elif mtype == "check_busy":
                    try:
                        sh_pgid = os.getpgid(proc.pid)
                    except Exception:
                        sh_pgid = proc.pid
                    desc, _ = unix_list_descendants(proc.pid)
                    busy = bool(desc or unix_get_fg_pgid(master_fd, sh_pgid))
                    emit({"type": "busy_result", "reqId": msg.get("reqId"), "busy": busy})
                elif mtype == "kill":
                    break
        except Exception:
            pass
        finally:
            stop_event.set()
            try:
                sh_pgid = os.getpgid(proc.pid)
                desc, pgid_map = unix_list_descendants(proc.pid)
                pgids = {pg for pg in (pgid_map.get(p) for p in desc) if pg and pg != sh_pgid}
                fg = unix_get_fg_pgid(master_fd, sh_pgid)
                if fg:
                    pgids.add(fg)
                unix_signal_job(pgids, desc, sh_pgid, signal.SIGTERM)
                os.killpg(sh_pgid, signal.SIGTERM)
            except Exception:
                pass

    t = threading.Thread(target=stdin_reader, daemon=True)
    t.start()

    emitter = BufferedEmitter()
    try:
        while not stop_event.is_set():
            rlist, _, _ = select.select([master_fd], [], [], 0.1)
            if master_fd in rlist:
                try:
                    data = os.read(master_fd, 16384)
                except OSError:
                    break
                if not data:
                    break
                emitter.push(data)
            if proc.poll() is not None:
                # drain remaining output
                while True:
                    rlist, _, _ = select.select([master_fd], [], [], 0.02)
                    if master_fd not in rlist:
                        break
                    try:
                        data = os.read(master_fd, 16384)
                        if not data:
                            break
                        emitter.push(data)
                    except OSError:
                        break
                break
    finally:
        emitter.close()
        try:
            os.close(master_fd)
        except Exception:
            pass
        code = proc.poll()
        if code is None:
            try:
                sh_pgid = os.getpgid(proc.pid)
            except Exception:
                sh_pgid = proc.pid
            try:
                desc, pgid_map = unix_list_descendants(proc.pid)
                pgids = {pg for pg in (pgid_map.get(p) for p in desc) if pg and pg != sh_pgid}
                unix_signal_job(pgids, desc, sh_pgid, signal.SIGTERM)
                proc.terminate()
                code = proc.wait(timeout=0.3)
            except Exception:
                try:
                    desc, pgid_map = unix_list_descendants(proc.pid)
                    pgids = {pg for pg in (pgid_map.get(p) for p in desc) if pg and pg != sh_pgid}
                    unix_signal_job(pgids, desc, sh_pgid, signal.SIGKILL)
                    os.killpg(sh_pgid, signal.SIGKILL)
                except Exception:
                    pass
                code = -1
        emit({"type": "exit", "code": code})


if __name__ == "__main__":
    main()
