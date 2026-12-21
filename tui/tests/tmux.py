"""Real pane navigation and session discovery. Build the debug binary first."""
import contextlib
import json
import os
from pathlib import Path
import pty
import re
import select
import shlex
import shutil
import socket
import subprocess
import sys
import tempfile
import termios
import threading
import time
import uuid

ROOT = Path(__file__).resolve().parents[2]
BIN = ROOT / "tui/target/debug/aeolus-tui"


def test_handoff():
    with tempfile.TemporaryDirectory(prefix="aeolus-nav-", dir="/tmp") as tmp:
        env = dict(HOME=tmp, PATH=os.environ["PATH"], TERM="xterm-256color",
                   SHELL="/bin/sh", LC_ALL="C.UTF-8", AEOLUS_HOME=tmp,
                   AEOLUS_SOCKET=tmp + "/offline.sock")
        tmux = ["tmux", "-S", tmp + "/tmux.sock"]

        def run(*args):
            return subprocess.check_output(tmux + list(args), env=env, text=True).strip()

        master, slave = pty.openpty()
        termios.tcsetwinsize(slave, (30, 200))
        center = run("-f", "/dev/null", "new-session", "-d", "-P", "-F", "#{pane_id}",
                     "-x", "200", "-y", "30", shlex.quote(str(BIN)))
        client = None
        try:
            def split(side):
                return run("split-window", "-d", "-h", *side, "-l", "30", "-P",
                           "-F", "#{pane_id}", "-t", center, "sleep 60")

            left = split(["-b"])
            right = split([])
            # Simulate a navigator that forwards both keys to Aeolus.
            for key in ("C-h", "C-l"):
                run("bind-key", "-n", key, "send-keys", key)
            client = subprocess.Popen(tmux + ["attach-session"], env=env,
                                      stdin=slave, stdout=slave, stderr=slave)

            def check(keys, target, label):
                os.write(master, keys)
                deadline = time.monotonic() + 4
                while time.monotonic() < deadline:
                    if select.select([master], [], [], 0.03)[0]:
                        os.read(master, 65536)
                    active = run("display-message", "-p", "#{pane_id}")
                    status = (run("capture-pane", "-p", "-t", center).splitlines() or [""])[-1]
                    if active == target and label in status and run("list-clients"):
                        return
                raise AssertionError((keys, target, label, active, status))

            check(b"", center, "NORMAL  Draft")
            check(b"\x08", left, "Draft")
            run("select-pane", "-t", center)
            check(b" e", center, "Subjects")
            check(b"\x08", left, "Subjects")
            run("select-pane", "-t", center)
            check(b"\x0c", center, "Reader")
            check(b"\x0c", right, "Reader")
            run("select-pane", "-t", center)
            check(b" f", center, "Activity")
            check(b"\x0c", right, "Activity")
            run("select-pane", "-t", center)
            check(b"\x08", center, "Reader")
            check(b" e\x08", left, "Reader")
            run("select-pane", "-t", center)
            check(b" f\x0c", right, "Reader")
        finally:
            run("kill-server")
            if client:
                client.kill()
                client.wait(timeout=5)
            os.close(slave)
            os.close(master)



def test_attention():
    # The two clients share only disposable state. Keep tmux focus events
    # disabled so a hidden window must establish its own visibility.
    with tempfile.TemporaryDirectory(prefix="aeolus-attention-", dir="/tmp") as tmp:
        home = Path(tmp)
        node = shutil.which("node")
        config = home / "config.json"
        (home / "tmux").symlink_to(shutil.which("tmux"))
        tmux = ["tmux", "-S", tmp + "/tmux.sock"]
        env = dict(HOME=tmp, PATH=tmp, SHELL="/bin/sh", LC_ALL="C.UTF-8",
                   TERM="xterm-256color", AEOLUS_HOME=tmp + "/state",
                   AEOLUS_SOCKET=tmp + "/state/aeolusd.sock", AEOLUS_CONFIG=str(config))

        def run(*args):
            return subprocess.check_output(tmux + list(args), env=env, timeout=5, text=True).strip()

        def api(text=None):
            data = json.dumps(dict(text=text, requestId=str(uuid.uuid4()))).encode() if text else b""
            command = "POST /v1/mainstage/send" if text else "GET /v1/snapshot"
            with socket.socket(socket.AF_UNIX) as conn:
                conn.settimeout(4)
                conn.connect(env["AEOLUS_SOCKET"])
                conn.sendall(f"{command} HTTP/1.0\r\nContent-Length: {len(data)}\r\n\r\n".encode() + data)
                with conn.makefile("rb") as response:
                    reply = json.loads(response.read().split(b"\r\n\r\n", 1)[1])
                assert "error" not in reply, reply
                return reply

        master, slave = pty.openpty()
        termios.tcsetwinsize(slave, (32, 120))

        def expect(pane, *labels):
            deadline = time.monotonic() + 8
            while time.monotonic() < deadline:
                if select.select([master], [], [], 0.04)[0]:
                    os.read(master, 65536)
                screen = run("capture-pane", "-p", "-t", pane)
                if all(label in screen for label in labels):
                    return
            raise AssertionError((labels, screen))

        router = subprocess.Popen([node, ROOT / "tests/router-fixture.ts"], env=env,
                                  stdout=subprocess.PIPE)
        daemon = client = None
        try:
            config.write_text(json.dumps(dict(models=json.loads(router.stdout.readline()),
                                             modules={"quota": {"enabled": False}})))
            daemon = subprocess.Popen([node, ROOT / "src/daemon.ts"], env=env)
            cmd = "exec " + shlex.quote(str(BIN))
            first = run("-f", "/dev/null", "new-session", "-d", "-s", "inbox", "-P",
                        "-F", "#{pane_id}", "-x", "120", "-y", "32", cmd)
            run("set-option", "-s", "focus-events", "off")
            second = run("new-window", "-d", "-P", "-F", "#{pane_id}", cmd)
            for pane in [first, second]:
                expect(pane, "Needs you 0", "Unread 0", "●")
            run("send-keys", "-t", first, "Space", "n")
            expect(first, "No pending items")
            api("Local reply one")
            api("Local reply two")
            expect(second, "Console response one", "Console response two", "Unread 2")
            expect(first, "Inbox", "Unread 2")
            assert len(api()["inbox"]) == 2
            client = subprocess.Popen(tmux + ["attach-session"], env=env,
                                      stdin=slave, stdout=slave, stderr=slave)
            expect(first, "Inbox", "Unread 2")
            api("Local reply three")
            expect(second, "Console response three", "Unread 3")
            expect(first, "Inbox", "Unread 3")
            assert len(api()["inbox"]) == 3
            run("send-keys", "-t", first, "Escape")
            for pane in [first, second]:
                expect(pane, "Unread 0", "Console response three")
            assert not api()["inbox"]
            # A short viewport makes the newest and oldest replies disjoint.
            run("resize-window", "-t", first, "-x", "120", "-y", "12")
            run("send-keys", "-t", first, "C-k", "g", "g")
            expect(first, "Reader", "Local reply one")
            run("send-keys", "-t", first, "C-j")
            expect(first, "Draft", "Local reply one")
            assert "Console response three" not in run("capture-pane", "-p", "-t", first)
            run("send-keys", "-t", first, "C-k", "G")
            expect(first, "Reader", "Console response three")
            run("send-keys", "-t", first, "C-j")
            run("resize-window", "-t", first, "-x", "120", "-y", "32")
            api("Offer targets")
            expect(first, "Needs you 1", "Which targets?")
            run("send-keys", "-t", first, "Space", "n")
            expect(first, "Question", "i ignore")
            run("send-keys", "-t", first, "i")
            expect(first, "Reminder ignored", "Needs you 0")
            expect(second, "Needs you 0")
            muted = api()["inbox"]
            assert len(muted) == 1 and muted[0]["muted"]
            daemon.terminate()
            daemon.wait(timeout=5)
            for pane in [first, second]:
                expect(pane, "Offline")
            daemon = subprocess.Popen([node, ROOT / "src/daemon.ts"], env=env)
            run("select-window", "-t", second)
            expect(second, "Needs you 0", "●")
            assert api()["inbox"] == muted
            run("send-keys", "-t", second, "Space", "n", "g")
            expect(second, "Ignored", "i restore", "Which targets?")
            run("send-keys", "-t", second, "i")
            expect(second, "Needs you 1", "Reminder restored")
            expect(first, "Needs you 1")
            restored = api()
            assert restored["inbox"][0]["id"] == muted[0]["id"]
            assert "muted" not in restored["inbox"][0]
            assert not restored["runs"] and not restored["inputs"]
        finally:
            subprocess.run(tmux + ["kill-server"], env=env, capture_output=True, timeout=5)
            for process in [client, daemon, router]:
                if process and process.poll() is None:
                    process.terminate()
                    process.wait(timeout=5)
            os.close(master)
            os.close(slave)


def test_open_session(mode="manual"):
    # A real terminal and pane with a scripted client and loopback router.
    node = shutil.which("node")
    with tempfile.TemporaryDirectory(prefix="aeolus-discover-", dir="/tmp") as tmp:
        home = Path(tmp)
        project = home / "sample_project"
        project.mkdir()
        config = home / ".config/aeolus/config.json"
        config.parent.mkdir(parents=True)
        socket = tmp + "/tmux.sock"
        env = dict(HOME=tmp, PATH=tmp, SHELL="/bin/sh", LC_ALL="C.UTF-8",
                   TERM="xterm-256color", AEOLUS_HOME=tmp + "/state",
                   AEOLUS_SOCKET=tmp + "/state/aeolusd.sock",
                   AEOLUS_CONFIG=str(config))
        (home / "tmux").symlink_to(shutil.which("tmux"))

        def run(*args):
            return subprocess.check_output(["tmux", "-S", socket, *args], env=env,
                                           timeout=5, text=True).strip()

        native = str(uuid.uuid4())
        history = home / ".claude/projects" / re.sub(r"[^a-zA-Z0-9]", "-", str(project))
        history.mkdir(parents=True)
        transcript = history / (native + ".jsonl")
        transcript.write_text(json.dumps(dict(
            sessionId=native, cwd=str(project), type="user",
            message=dict(role="user", content="Earlier task"))))
        listing = home / "agents.json"
        stub = home / "claude"
        calls = home / "calls"
        stub.write_text(f"""#!{sys.executable}
import json, sys
if sys.argv[1] == 'agents':
    assert sys.argv[1:] == ['agents','--json','--cwd',{str(project)!r}]
    print(open({str(listing)!r}).read())
else:
    msg = json.loads(sys.stdin.readline())
    with open({str(calls)!r}, 'a') as output:
        print(json.dumps([sys.argv, msg]), file=output)
    uid = msg["uuid"]
    print(json.dumps(dict(type="result", result="Details checked", user_message_uuids=[uid])))
    print(json.dumps(dict(type="command_lifecycle", state="completed", command_uuid=uid)))
""")
        stub.chmod(0o700)
        pid = run("-f", "/dev/null", "new-session", "-d", "-s", "sample",
                  "-c", str(project), "-x", "100", "-y", "32", "-P", "-F",
                  "#{pane_pid}", "exec /bin/sleep 90")
        router = daemon = None
        try:
            listing.write_text(json.dumps([dict(sessionId=native, pid=int(pid), cwd=str(project),
                                                kind="interactive", name="Sample task", status="busy")]))
            router = subprocess.Popen([node, ROOT / "tests/router-fixture.ts"],
                                      env=env, stdout=subprocess.PIPE)
            config.write_text(json.dumps(dict(
                models=json.loads(router.stdout.readline()), modules={"quota": {"enabled": False}},
                architect={"adapter": "claude", "enabled": ["claude"]})))
            daemon = subprocess.Popen([node, ROOT / "src/daemon.ts"],
                                      env={**env, "TMUX": socket + ",0,0"})
            ui = run("new-window", "-P", "-F", "#{pane_id}", "exec " + shlex.quote(str(BIN)))

            def expect(*parts):
                deadline = time.monotonic() + 12
                while time.monotonic() < deadline:
                    text = run("capture-pane", "-p", "-t", ui)
                    if all(part in text for part in parts):
                        return
                    time.sleep(0.05)
                raise AssertionError((parts, text))

            expect("Press i to type", "●")
            def send(text):
                run("send-keys", "-t", ui, "-l", "i" + text)
                run("send-keys", "-t", ui, "Enter")

            lookup = "Find a Claude session in " + str(project)
            send(lookup)
            expect("Adopt this session?", "Busy", "sample:0.0", native)
            if mode == "mixed":
                send(lookup)
                expect("selected in Space n", "Close the other client first")
                request = "How far along is the import?"
                reply = request + " The other client has closed."
            elif mode == "saved":
                request = "Yes, that one. Check why the details do not expand."
                send(request)
                expect("Your request is saved", "sample:0.0", "Tell me when")
                reply = "I have closed the other terminal."
            else:
                run("send-keys", "-t", ui, "Space", "n", "Enter")
                expect("Y approve", "Busy", "sample:0.0", native)
            assert not calls.exists()
            run("kill-window", "-t", "sample:0")
            with transcript.open("a") as stream:
                stream.write("\n" + json.dumps(dict(
                    type="custom-title", sessionId=native, customTitle="Final title")))
            listing.write_text("[]")
            if mode != "manual":
                send(reply)
                expect("Details checked", "Request · " + request)
                [line] = calls.read_text().splitlines()
                args, msg = json.loads(line)
                assert args[args.index("--resume") + 1] == native
                assert msg["message"]["content"] == request
                return
            run("send-keys", "-t", ui, "Y")
            expect("Session changed", "Final title")
            run("send-keys", "-t", ui, "Space", "n", "Enter")
            expect("Y approve", "Final title", native)
            run("send-keys", "-t", ui, "Y")
            expect("Adopted", "Final title")
            send(lookup)
            expect("Already managed", "Final title", "Ctrl+K then Enter")
            run("send-keys", "-t", ui, "C-k", "Enter")
            expect("Earlier task", "To Final title")
            assert not calls.exists()
        finally:
            run("kill-server")
            for process in (daemon, router):
                if process and process.poll() is None:
                    process.terminate()
                    process.wait(timeout=5)


@contextlib.contextmanager
def loopback_pane(prefix, snapshot):
    """Run the built terminal in a private tmux server against a disposable
    socket that serves `snapshot` and records every POST as (path, body)."""
    with tempfile.TemporaryDirectory(prefix=prefix, dir="/tmp") as tmp:
        path = tmp + "/fixture.sock"
        env = dict(HOME=tmp, PATH=os.environ["PATH"], TERM="xterm-256color",
                   SHELL="/bin/sh", LC_ALL="C.UTF-8", AEOLUS_HOME=tmp + "/state",
                   AEOLUS_SOCKET=path)
        snapshot = json.dumps(snapshot).encode()
        writes = []
        stop = threading.Event()
        server = socket.socket(socket.AF_UNIX)
        server.bind(path)
        server.listen(8)
        server.settimeout(0.1)

        def handle(conn):
            with conn:
                conn.settimeout(2)
                request = b""
                while b"\r\n\r\n" not in request:
                    part = conn.recv(4096)
                    if not part:
                        return
                    request += part
                head, body = request.split(b"\r\n\r\n", 1)
                first = head.split(b"\r\n", 1)[0].decode()
                if "/v1/events/stream" in first:
                    conn.sendall(b"HTTP/1.1 200 OK\r\n\r\n: connected\n\n")
                    stop.wait()
                    return
                length = int(re.search(rb"Content-Length: (\d+)", head).group(1)) \
                    if b"Content-Length" in head else 0
                while len(body) < length:
                    body += conn.recv(4096)
                answer = snapshot if "GET /v1/snapshot" in first else b'{"ok":true}'
                if first.startswith("POST"):
                    writes.append((first.split()[1], json.loads(body or b"null")))
                conn.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n" % len(answer)
                             + answer)

        def serve():
            while not stop.is_set():
                try:
                    conn, _ = server.accept()
                except socket.timeout:
                    continue
                threading.Thread(target=handle, args=(conn,), daemon=True).start()

        threading.Thread(target=serve, daemon=True).start()
        tmux = ["tmux", "-S", tmp + "/tmux.sock"]

        def run(*args):
            return subprocess.check_output(tmux + list(args), env=env, timeout=5, text=True).strip()

        pane = run("-f", "/dev/null", "new-session", "-d", "-P", "-F", "#{pane_id}",
                   "-x", "120", "-y", "30", "exec " + shlex.quote(str(BIN)))

        def screen(*labels, keys=(), last=False, absent=()):
            if keys:
                run("send-keys", "-t", pane, *keys)
            deadline = time.monotonic() + 5
            text = ""
            while time.monotonic() < deadline:
                text = run("capture-pane", "-p", "-t", pane)
                if last:
                    text = (text.splitlines() or [""])[-1]
                if all(label in text for label in labels) \
                        and not any(label in text for label in absent):
                    return text
                time.sleep(0.03)
            raise AssertionError((labels, text))

        try:
            yield screen, writes
        finally:
            subprocess.run(tmux + ["kill-server"], env=env, capture_output=True, timeout=5)
            stop.set()
            server.close()


def test_stop_hints():
    # A disposable socket serves one running subject and records writes.
    # The bottom row must follow focus, and x must arm before it stops.
    snapshot = {
        "throughSeq": 1, "quotaEnabled": False, "mainstage": True, "inbox": [],
        "exchanges": [], "inputs": [], "entries": [], "features": {"send": ["queue"]},
        "subjects": [{"id": "s1", "title": "Build", "adapter": "codex"}],
        "runs": [{"id": "r1", "subject": "s1", "status": "running", "attempt": "a1"}],
    }
    with loopback_pane("aeolus-stop-", snapshot) as (screen, writes):
        def bottom(*labels, keys=()):
            return screen(*labels, keys=keys, last=True)

        bottom("NORMAL  Draft", "●", "i insert · Space menu")
        bottom("Reader", "i insert · Space menu · q quit", keys=["C-k"])
        print(bottom("Subjects", "Enter open · x stop · q close · Space menu",
                     keys=["Space", "e"]))
        print(bottom("Press x again to stop Build", "x again to stop · Esc cancel",
                     keys=["x"]))
        bottom("Subjects", "Enter open · x stop", keys=["Escape"])
        assert "Press x" not in bottom("Subjects")
        assert writes == [], writes
        bottom("Reader", "X stop · i insert · Enter details · p pin · Esc close",
               keys=["Enter"])
        bottom("Draft", "Ctrl+X stop · i insert", keys=["C-j"])
        bottom("Stopping · Build", keys=["C-x"])
        assert [w[0] for w in writes] == ["/v1/runs/r1/cancel"], writes


def test_settings_hints():
    # The daemon offers conversation settings and explicit creation. The
    # bottom row lists c and n; the overlay ignores other keys and one
    # Space sends exactly one configure request.
    snapshot = {
        "throughSeq": 1, "quotaEnabled": False, "mainstage": True, "inbox": [],
        "exchanges": [], "inputs": [], "entries": [],
        "features": {"subjects": ["configure"]}, "delegationAvailable": True,
        "profiles": [{"adapter": "codex", "levels": []}],
        "subjects": [{"id": "s1", "title": "Build", "adapter": "codex", "cwd": "/work/build"}],
        "runs": [],
    }
    with loopback_pane("aeolus-settings-", snapshot) as (screen, writes):
        row = screen("Subjects", "Enter open · c settings · n new here · q close",
                     keys=["Space", "e"], last=True)
        print(row)
        overlay = screen("Conversation settings", "Delegation   On",
                         "Space toggle · Esc close", keys=["c"])
        print("\n".join(l for l in overlay.splitlines() if "│" in l and "Delegation" in l))
        screen("Conversation settings", keys=["x", "j", "z"])
        assert writes == [], writes
        overlay = screen("Delegation   Saving…", keys=["Space"])
        assert len(writes) == 1, writes
        path, body = writes[0]
        assert path == "/v1/subjects/s1/configure", writes
        assert body["delegation"] == "off" and set(body) == {"requestId", "delegation"}, body
        uuid.UUID(body["requestId"])
        screen("Subjects", keys=["Escape"], absent=("Conversation settings",))
        assert len(writes) == 1, writes
        # n pins the console draft to the selected directory.
        screen("New conversation in /work/build", "INSERT", keys=["n"])
        assert len(writes) == 1, writes


if __name__ == "__main__":
    test_stop_hints()
    test_settings_hints()
    test_handoff()
    test_attention()
    test_open_session()
    test_open_session("saved")
    test_open_session("mixed")
