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


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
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

    def win_list_descendants(root_pid):
        """Enumerate all descendant PIDs of root_pid (bottom-up) via Toolhelp32 (~1ms, zero black window)."""
        if not root_pid or root_pid <= 0:
            return []
        snap = _WIN_KERNEL32.CreateToolhelp32Snapshot(_TH32CS_SNAPPROCESS, 0)
        if not snap or snap == _INVALID_HANDLE_VALUE:
            return []
        children_map = {}
        try:
            entry = _PROCESSENTRY32W()
            entry.dwSize = ctypes.sizeof(_PROCESSENTRY32W)
            ok = _WIN_KERNEL32.Process32FirstW(snap, ctypes.byref(entry))
            while ok:
                pid = int(entry.th32ProcessID)
                ppid = int(entry.th32ParentProcessID)
                exe = str(entry.szExeFile or "").lower()
                if pid > 0 and pid != ppid:
                    children_map.setdefault(ppid, []).append((pid, exe))
                ok = _WIN_KERNEL32.Process32NextW(snap, ctypes.byref(entry))
        finally:
            _WIN_KERNEL32.CloseHandle(snap)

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

        def worker():
            try:
                desc = win_list_descendants(shell_pid)
                if not desc:
                    send_ctrl_c_fn()
                    emit({"type": "interrupted", "reqId": req_id, "hadChildren": False, "forced": False, "killed": 0})
                    return

                if not force:
                    send_ctrl_c_fn()
                    for _ in range(6):
                        time.sleep(0.05)
                        if state_box["gen"] != my_gen:
                            return
                        if not win_list_descendants(shell_pid):
                            emit({"type": "interrupted", "reqId": req_id, "hadChildren": True, "forced": False, "killed": len(desc)})
                            return

                if state_box["gen"] != my_gen:
                    return
                remaining = win_list_descendants(shell_pid)
                killed = win_kill_pids(remaining)
                # Brief sweep for any worker child spawned mid-termination
                for _ in range(3):
                    time.sleep(0.05)
                    if state_box["gen"] != my_gen:
                        return
                    leftover = win_list_descendants(shell_pid)
                    if not leftover:
                        break
                    killed += win_kill_pids(leftover)
                emit({"type": "interrupted", "reqId": req_id, "hadChildren": True, "forced": True, "killed": max(killed, len(desc))})
            except Exception:
                emit({"type": "interrupted", "reqId": req_id, "hadChildren": False, "forced": bool(force), "killed": 0})

        threading.Thread(target=worker, daemon=True).start()
else:
    def unix_list_descendants(root_pid):
        """Return (descendants_bottom_up, pgid_map) for root_pid via a single fast ps call."""
        if not root_pid or root_pid <= 0:
            return [], {}
        try:
            out = subprocess.check_output(
                ["ps", "-eo", "pid=,ppid=,pgid="],
                stderr=subprocess.DEVNULL,
                timeout=1.5,
            ).decode("utf-8", errors="ignore")
        except Exception:
            return [], {}
        children_map = {}
        pgid_map = {}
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
            pgid_map[pid] = pgid
            if pid != ppid:
                children_map.setdefault(ppid, []).append(pid)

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

    def unix_signal_targets(fg_pgid, shell_pgid, pids, pgid_map, sig):
        pgids = set()
        if fg_pgid and fg_pgid != shell_pgid:
            pgids.add(fg_pgid)
        for pid in pids:
            pg = pgid_map.get(pid)
            if pg and pg != shell_pgid:
                pgids.add(pg)
        for pg in pgids:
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

        def worker():
            try:
                try:
                    shell_pgid = os.getpgid(shell_pid)
                except Exception:
                    shell_pgid = shell_pid
                fg_pgid = unix_get_fg_pgid(master_fd, shell_pgid)
                desc, pgid_map = unix_list_descendants(shell_pid)
                if not desc and not fg_pgid:
                    try:
                        os.write(master_fd, b"\x03")
                    except Exception:
                        pass
                    emit({"type": "interrupted", "reqId": req_id, "hadChildren": False, "forced": False, "killed": 0})
                    return

                initial_count = max(len(desc), 1)
                if not force:
                    try:
                        os.write(master_fd, b"\x03")
                    except Exception:
                        pass
                    unix_signal_targets(fg_pgid, shell_pgid, desc, pgid_map, signal.SIGINT)
                    for _ in range(6):
                        time.sleep(0.05)
                        if state_box["gen"] != my_gen:
                            return
                        cur_desc, _ = unix_list_descendants(shell_pid)
                        cur_fg = unix_get_fg_pgid(master_fd, shell_pgid)
                        if not cur_desc and not cur_fg:
                            emit({"type": "interrupted", "reqId": req_id, "hadChildren": True, "forced": False, "killed": initial_count})
                            return

                    # Escalate to SIGTERM after 300ms
                    if state_box["gen"] != my_gen:
                        return
                    desc, pgid_map = unix_list_descendants(shell_pid)
                    fg_pgid = unix_get_fg_pgid(master_fd, shell_pgid)
                    unix_signal_targets(fg_pgid, shell_pgid, desc, pgid_map, signal.SIGTERM)
                    for _ in range(7):
                        time.sleep(0.05)
                        if state_box["gen"] != my_gen:
                            return
                        cur_desc, _ = unix_list_descendants(shell_pid)
                        cur_fg = unix_get_fg_pgid(master_fd, shell_pgid)
                        if not cur_desc and not cur_fg:
                            emit({"type": "interrupted", "reqId": req_id, "hadChildren": True, "forced": True, "killed": initial_count})
                            return

                # Final escalation: SIGKILL (at ~650ms, or 0ms when force=True)
                if state_box["gen"] != my_gen:
                    return
                desc, pgid_map = unix_list_descendants(shell_pid)
                fg_pgid = unix_get_fg_pgid(master_fd, shell_pgid)
                unix_signal_targets(fg_pgid, shell_pgid, desc, pgid_map, signal.SIGKILL)
                for _ in range(3):
                    time.sleep(0.05)
                    if state_box["gen"] != my_gen:
                        return
                    leftover, l_pgid_map = unix_list_descendants(shell_pid)
                    l_fg = unix_get_fg_pgid(master_fd, shell_pgid)
                    if not leftover and not l_fg:
                        break
                    unix_signal_targets(l_fg, shell_pgid, leftover, l_pgid_map, signal.SIGKILL)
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
                unix_signal_targets(unix_get_fg_pgid(master_fd, sh_pgid), sh_pgid, desc, pgid_map, signal.SIGTERM)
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
                unix_signal_targets(None, sh_pgid, desc, pgid_map, signal.SIGTERM)
                proc.terminate()
                code = proc.wait(timeout=0.3)
            except Exception:
                try:
                    desc, pgid_map = unix_list_descendants(proc.pid)
                    unix_signal_targets(None, sh_pgid, desc, pgid_map, signal.SIGKILL)
                    os.killpg(sh_pgid, signal.SIGKILL)
                except Exception:
                    pass
                code = -1
        emit({"type": "exit", "code": code})


if __name__ == "__main__":
    main()
