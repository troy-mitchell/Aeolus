"""Offline Linux PTY navigation timings. Pass a built TUI executable."""
import json
import os
from pathlib import Path
import pty
import select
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
    return "\n\n".join(paragraphs) + "\n\n" + "".join(
        f"{i} {word[i % len(word):]}{word[:i % len(word)]} " for i in range(450))


def snapshot():
    entries = []
    for subject, count in [("main", 35), ("s", 75)]:
        for i in range(count):
            body = ("**Result** for `module` with wide text 表格\n\n"
                    "| Part | Result |\n| --- | --- |\n| A | Ready |\n\n"
                    + "Short paragraph. " * 18 + "\n\n```rs\nfn main() {}\n```\n")
            entries.append(dict(subject=subject, id=f"{subject}{i}", role="Architect",
                                architect="Example", run="r",
                                text=long_report() if i == count - 1 else body * 3))
    return json.dumps(dict(throughSeq=1, entries=entries, inbox=[], inputs=[],
                           subjects=[dict(id="s", title="Synthetic")],
                           exchanges=[dict(id="x", text="Inspect", status="done",
                                           subject="s", kind="dispatch")],
                           runs=[dict(id="r", subject="s", status="completed")])).encode()


def serve(server):
    with server.accept()[0] as client:
        assert client.recv(4096).startswith(b"GET /v1/snapshot ")
        client.sendall(b"HTTP/1.0 200 OK\r\n\r\n" + snapshot())
    with server.accept()[0] as stream:
        assert stream.recv(4096).startswith(b"GET /v1/events/stream ")
        stream.recv(1)


def measure(fd, label):
    def drain(seconds):
        end = now() + seconds
        data = bytearray()
        while select.select([fd], [], [], max(0, end - now()))[0]:
            data.extend(os.read(fd, 65536))
            if now() >= end:
                break
        return bytes(data)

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
    samples = []
    sizes = []
    for _ in range(20):
        start = now()
        os.write(fd, b"k")
        assert select.select([fd], [], [], 2)[0], "missing cursor response"
        first = os.read(fd, 65536)
        samples.append(1000 * (now() - start))
        sizes.append(len(first) + len(drain(.012)))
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
    print(f"{label}: median {statistics.median(samples):.1f} ms, "
          f"p95 {sorted(samples)[18]:.1f} ms, tail {(last-sent)*1000:.1f} ms, "
          f"median frame {statistics.median(sizes):.0f} bytes")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as home, socket.socket(socket.AF_UNIX) as sock:
        path = home + "/demo.sock"
        sock.bind(path)
        sock.listen()
        worker = threading.Thread(target=serve, args=(sock,), daemon=True)
        worker.start()
        master, slave = pty.openpty()
        termios.tcsetwinsize(slave, (42, 183))
        proc = subprocess.Popen([Path(sys.argv[1]).resolve()], stdin=slave, stdout=slave,
                                stderr=slave, env=dict(HOME=home, TERM="xterm-256color",
                                                       LANG="C.UTF-8", AEOLUS_SOCKET=path))
        try:
            time.sleep(.3)
            for mode in ("console", "preview", "pinned"):
                measure(master, mode)
        finally:
            proc.kill()
            proc.wait()
            os.close(master)
            os.close(slave)
            worker.join(timeout=1)
