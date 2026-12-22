"""Offline Linux PTY navigation timings. Pass a built TUI executable."""
import json
import os
from pathlib import Path
import pty
import re
import select
import shlex
import shutil
import socket
import statistics
import subprocess
import sys
import tempfile
import termios
import threading
import time

now = time.monotonic


def long_report():
    # Exercise long wrapped rows, escaped cell separators, wide glyphs and
    # style changes. Vary adjacent lines so the terminal has to repaint.
    table = ("| Part | Mask | Result |\n| --- | --- | --- |\n"
             "| Input | `READY \\| START` | 正常 |\n\n")
    word = "逐行阅读长段落需要保留光标位置与表格样式"
    paragraphs = [
        f"### Section {i}\n\n" + table +
        "".join(f"**{j}** {word[j:]}{word[:j]} {i} " for j in range(len(word)))
        for i in range(12)
    ]
    wrapped = "".join(
        f"{i} {word[i % len(word):]}{word[:i % len(word)]} " for i in range(450))
    mixed = [
        f"**Entry {i}** {word[i % len(word):]} {word[:i % len(word)]} "
        f"with {i} samples and `flag_{i}`\n\n" + table for i in range(24)
    ]
    return "\n\n".join(paragraphs + [wrapped] + mixed)


def ordinary():
    words = ("Open the file", "Check the result", "Keep the draft",
             "Compare entries", "Read the notes", "Show the next reply")
    return "\n\n".join(f"{i} {words[i % len(words)]} and "
                       f"{words[(i + 1) % len(words)].lower()}." for i in range(124))


def snapshot(report):
    entries = []
    for subject, count in [("main", 35), ("s", 75)]:
        for i in range(count):
            body = ("**Result** for `module` with wide text 表格\n\n"
                    "| Part | Result |\n| --- | --- |\n| A | Ready |\n\n"
                    + "Short paragraph. " * 18 + "\n\n```rs\nfn main() {}\n```\n")
            entries.append(dict(subject=subject, id=f"{subject}{i}", role="Architect",
                                architect="Example", run="r",
                                text=report if i == count - 1 else body * 3))
    return json.dumps(dict(throughSeq=1, quotaEnabled=False, entries=entries, inbox=[], inputs=[],
                           subjects=[dict(id="s", title="Synthetic")],
                           exchanges=[dict(id="x", text="Inspect", status="done",
                                           subject="s", kind="dispatch")],
                           runs=[dict(id="r", subject="s", status="completed")])).encode()


def read_request(peer, path):
    # The client may write the event cursor separately. An unread header
    # fragment must not look like the end of the event stream.
    request = bytearray()
    while b"\r\n\r\n" not in request:
        chunk = peer.recv(4096)
        assert chunk, "incomplete request headers"
        request.extend(chunk)
    assert request.startswith(b"GET /v1/" + path + b" ")


def serve(server, report):
    with server.accept()[0] as client:
        read_request(client, b"snapshot")
        client.sendall(b"HTTP/1.0 200 OK\r\n\r\n" + snapshot(report))
    with server.accept()[0] as stream:
        read_request(stream, b"events/stream")
        stream.recv(1)


def measure(fd, label, case):
    def drain(seconds):
        end = now() + seconds
        data = bytearray()
        while select.select([fd], [], [], max(0, end - now()))[0]:
            data.extend(os.read(fd, 65536))
            if now() >= end:
                break
        return bytes(data)

    def check_motion(frame, direction):
        # A final screenshot cannot detect a whole-row scroll followed by
        # repairs to the exposed console. Inspect the intervening commands.
        if label == "preview":
            assert not re.search(rb"\x1b\[[0-9;]*[rSTK]", frame), (case, label, direction)
            assert re.search(rb"\x1b\[\d+;\d+H", frame), (case, label, "missing repaint")
        else:
            move = rb"\x1b\[\d+;\d+r\x1b\[1" + direction + rb"\x1b\[r"
            assert re.search(move, frame), (case, label, direction)

    os.write(fd, {"console": b"\x0b", "preview": b"\r", "pinned": b"p"}[label])
    output = drain(.55)
    if label == "preview":
        assert b"Preview" in output or b"Esc close" in output
    os.write(fd, b"G")
    drain(.25)
    # Move the cursor to the viewport edge before taking samples. Cursor
    # changes within a stationary view do not measure scrolling cost.
    os.write(fd, b"k" * 48)
    drain(.3)
    samples, frames = [], []
    sizes = []
    for i in range(20):
        start = now()
        os.write(fd, b"k" if i % 2 == 0 else b"\x1b[A")
        assert select.select([fd], [], [], 2)[0], "missing cursor response"
        frame = os.read(fd, 65536)
        samples.append(1000 * (now() - start))
        # The terminal resets drawing attributes after the last cell.
        # A large repaint can be split across several PTY reads.
        while not frame.endswith(b"\x1b[0m"):
            assert now() - start < 2 and select.select([fd], [], [], 2)[0], "incomplete frame"
            frame += os.read(fd, 65536)
        frames.append(1000 * (now() - start))
        sizes.append(len(frame))
        check_motion(frame, b"T")
    # Exercise downward motion at the opposite edge, then return to the top.
    os.write(fd, b"j" * 40)
    drain(.3)
    os.write(fd, b"\x1b[B")
    check_motion(drain(.25), b"S")
    os.write(fd, b"k" * 42)
    drain(.3)
    start = now()
    for i in range(30):
        drain(max(0, start + i / 60 - now()))
        os.write(fd, b"k")
    sent = last = now()
    while now() - last < .35:
        assert now() - sent < 12, "unbounded key backlog"
        if select.select([fd], [], [], .05)[0]:
            os.read(fd, 65536)
            last = now()
    assert last > sent
    print(f"{case} {label}: first {statistics.median(samples):.1f} ms, "
          f"frame {statistics.median(frames):.1f} ms, "
          f"p95 {sorted(frames)[18]:.1f} ms, tail {(last-sent)*1000:.1f} ms, "
          f"median frame {statistics.median(sizes):.0f} bytes")


def run(case, report):
    with tempfile.TemporaryDirectory() as home, socket.socket(socket.AF_UNIX) as sock:
        path = home + "/demo.sock"
        sock.bind(path)
        sock.listen()
        worker = threading.Thread(target=serve, args=(sock, report), daemon=True)
        worker.start()
        master, slave = pty.openpty()
        termios.tcsetwinsize(slave, (42, 183))
        proc = subprocess.Popen([Path(sys.argv[1]).resolve()], stdin=slave, stdout=slave,
                                stderr=slave, env=dict(HOME=home, TERM="xterm-256color",
                                                       LANG="C.UTF-8", AEOLUS_SOCKET=path))
        try:
            time.sleep(.3)
            for mode in ("console", "preview", "pinned"):
                measure(master, mode, case)
        finally:
            proc.kill()
            proc.wait()
            os.close(master)
            os.close(slave)
            worker.join(timeout=1)


def pane_frames(term):
    # Compare tmux's final styled cells to the ordinary diff on identical input.
    with tempfile.TemporaryDirectory(dir="/tmp") as home, socket.socket(socket.AF_UNIX) as sock:
        path = home + "/demo.sock"
        sock.bind(path)
        sock.listen()
        worker = threading.Thread(target=serve, args=(sock, long_report()), daemon=True)
        worker.start()
        env = dict(HOME=home, SHELL="/bin/sh", PATH=os.environ["PATH"], LANG="C.UTF-8",
                   LC_ALL="C.UTF-8", TERM="xterm-256color", AEOLUS_SOCKET=path)

        def run_tmux(*args):
            return subprocess.check_output(["tmux", "-S", home + "/tmux.sock", *args],
                                           env=env, text=True)

        def wait_for(marker):
            deadline = now() + 6
            while now() < deadline:
                pane = run_tmux("capture-pane", "-p")
                if marker in pane and "Offline" not in pane.splitlines()[-1]:
                    return run_tmux("capture-pane", "-ep")
                time.sleep(.02)
            raise AssertionError((term, marker))

        command = f"env TERM={term} " + shlex.quote(str(Path(sys.argv[1]).resolve()))
        run_tmux("-f", "/dev/null", "new-session", "-d", "-x", "147", "-y", "35", command)
        frames = []
        try:
            wait_for("Entry 23")
            for keys in [
                ("C-k", "G", "k" * 38), ("Up",), ("k" * 4,), ("j" * 39,),
                ("Space", "e", "C-l", "k" * 43), ("k",),
                ("Space", "e", "G", "Enter", "k" * 37), ("k",), ("j" * 33,),
                ("p", "G", "k" * 42), ("k",), ("j" * 38,),
            ]:
                # The pending g is drawn after motion. It provides a barrier
                # without relying on the speed of the host or its tmux server.
                run_tmux("send-keys", *keys, "g")
                frames.append(wait_for("NORMAL g Reader"))
                run_tmux("send-keys", "Escape")
                wait_for("NORMAL  Reader")
        finally:
            run_tmux("kill-server")
            worker.join(timeout=1)
        return frames


if __name__ == "__main__":
    if shutil.which("tmux"):
        reference = pane_frames("vt100")
        assert pane_frames("tmux-256color") == reference, "screen differs after region scroll"
        print(f"tmux: {len(reference)} styled frames match the ordinary diff")
    run("ordinary", ordinary())
    run("mixed", long_report())
