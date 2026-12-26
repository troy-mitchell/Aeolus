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
BEGIN_UPDATE = b"\x1b[?2026h"
END_UPDATE = b"\x1b[?2026l"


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


def response(fd, keys):
    # A single write can arrive in several PTY reads. Require exactly one
    # complete update, including any margin changes and attribute resets.
    start = now()
    os.write(fd, keys)
    frame = bytearray()
    reads = 0
    while not frame.endswith(END_UPDATE):
        remaining = start + 2 - now()
        assert remaining > 0 and select.select([fd], [], [], remaining)[0], (
            keys, "incomplete synchronized frame", frame[-40:])
        frame.extend(os.read(fd, 65536))
        reads += 1
        if reads == 1:
            first = now()
    end = now()
    assert frame.startswith(BEGIN_UPDATE), (keys, "unframed output", frame[:40])
    assert frame.count(BEGIN_UPDATE) == frame.count(END_UPDATE) == 1, (keys, "extra update")
    return bytes(frame), 1000 * (first - start), 1000 * (end - start), reads


def painted(fd, marker, keys=b""):
    """Send keys and read until the frame with the marker is complete."""
    os.write(fd, keys)
    output = bytearray()
    deadline = now() + 5
    while True:
        # A change of color can stand between the words of the marker.
        if marker in re.sub(rb"\x1b\[[0-9;]*m", b"", output):
            assert BEGIN_UPDATE in output, "report rendered without synchronized updates"
            if output.endswith(END_UPDATE):
                return bytes(output)
        remaining = deadline - now()
        assert remaining > 0 and select.select([fd], [], [], remaining)[0], (
            keys, marker, "never painted", output[-200:])
        output.extend(os.read(fd, 65536))


def settle(fd, keys):
    """Send keys and return all that they paint. The pending g is drawn after
    them. It provides a barrier without relying on the speed of the host."""
    output = painted(fd, b"g Reader", keys + b"g")
    response(fd, b"\x1b")
    return output


def measure_sidebar(fd):
    # Start at the last mixed reply. The large sidebar repaint includes
    # both the heading near the top and the shortcut hints on the last row.
    painted(fd, b"Entry 23")
    response(fd, b"\x0b")
    # A standalone Space must show the menu. Warm both widths before timing.
    assert "╭ Space ".encode() in response(fd, b" ")[0]
    # An invalid key leaves the menu open and the unchanged frame silent.
    assert b"Subjects" in response(fd, b"ze")[0]
    assert b"Console" in response(fd, b" e")[0]
    samples = []
    for i in range(20):
        frame, _, elapsed, reads = response(fd, b" e")
        title, hint = (b"Subjects", b"q close") if i % 2 == 0 else (b"Console", b"quit")
        assert title in frame and hint in frame, (i, "incomplete sidebar toggle")
        assert not re.search(rb"\x1b\[[0-9;]*[rSTK]", frame), "unexpected region move"
        samples.append((elapsed, len(frame), reads))
    times, sizes, reads = zip(*samples)
    print(f"mixed Space e: frame {statistics.median(times):.1f} ms, "
          f"p95 {sorted(times)[18]:.1f} ms, median frame {statistics.median(sizes):.0f} bytes, "
          f"{statistics.median(reads):g} PTY reads")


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

    output = settle(fd, {"console": b"\x0b", "preview": b"\r", "pinned": b"p"}[label])
    if label == "preview":
        assert b"Preview" in output or b"Esc close" in output
    # Move the cursor to the viewport edge before taking samples. Cursor
    # changes within a stationary view do not measure scrolling cost.
    settle(fd, b"G" + b"k" * 48)
    samples, frames = [], []
    sizes = []
    for i in range(20):
        frame, first, elapsed, _ = response(fd, b"k" if i % 2 == 0 else b"\x1b[A")
        samples.append(first)
        frames.append(elapsed)
        sizes.append(len(frame))
        check_motion(frame, b"T")
    # Exercise downward motion at the opposite edge, then return to the top.
    settle(fd, b"j" * 40)
    check_motion(response(fd, b"\x1b[B")[0], b"S")
    settle(fd, b"k" * 42)
    start = now()
    for i in range(30):
        drain(max(0, start + i / 60 - now()))
        os.write(fd, b"k")
    sent = last = now()
    while last == sent or now() - last < .35:
        assert now() - sent < 12, "unbounded key backlog"
        if select.select([fd], [], [], .05)[0]:
            os.read(fd, 65536)
            last = now()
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
        termios.tcsetwinsize(slave, (52, 213) if case == "sidebar" else (42, 183))
        proc = subprocess.Popen([Path(sys.argv[1]).resolve()], stdin=slave, stdout=slave,
                                stderr=slave, env=dict(HOME=home, TERM="xterm-256color",
                                                       LANG="C.UTF-8", AEOLUS_SOCKET=path))
        try:
            if case == "sidebar":
                return measure_sidebar(master)
            painted(master, b"Entry 23" if case == "mixed" else b"notes")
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
    run("sidebar", long_report())
    if shutil.which("tmux"):
        reference = pane_frames("vt100")
        assert pane_frames("tmux-256color") == reference, "screen differs after region scroll"
        print(f"tmux: {len(reference)} styled frames match the ordinary diff")
    run("ordinary", ordinary())
    run("mixed", long_report())
