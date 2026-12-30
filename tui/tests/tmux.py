"""Real pane navigation and session discovery. Build the debug binary first."""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import pty
import re
import select
import shlex
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
import termios
import threading
import time
from urllib.parse import unquote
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
            check(b"\x0a", center, "NORMAL  Draft")
            check(b"\x0b", center, "Subjects")
            check(b"\x08", left, "Subjects")
            run("select-pane", "-t", center)
            check(b"\x0c", center, "Reader")
            check(b"\x0c", right, "Reader")
            run("select-pane", "-t", center)
            check(b" f", center, "Activity")
            check(b"\x0a", center, "NORMAL  Draft")
            check(b"\x0a", center, "INSERT  Draft")
            check(b"\x0b", center, "Activity")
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
        # Console-only replies require an installed architect, but must
        # never launch it or dispatch a project.
        architect = home / "claude"
        architect.write_text('#!/bin/sh\n: > "$HOME/unexpected-launch"\nexit 1\n')
        architect.chmod(0o700)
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

        router = subprocess.Popen([node, ROOT / "tests/router-fixture.ts",
                                   "Local reply held", "Step # goes on. "], env=env,
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE)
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
            run("copy-mode", "-t", first)
            # Allow the live Inbox clock to sample pane_in_mode. capture-pane
            # without -M reads the underlying application screen.
            time.sleep(1.6)
            api("Local reply three")
            expect(second, "Console response three", "Unread 3")
            time.sleep(0.4)
            assert "Unread 2" in run("capture-pane", "-p", "-t", first)
            run("send-keys", "-t", first, "-X", "cancel")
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
            # The sign of a console turn moves with every draw. A reply beside
            # it still counts as read.
            run("send-keys", "-t", second, "Escape")
            api("Local reply held")
            expect(second, "Console · Thinking", "Step ")
            api("Local reply beside")
            expect(second, "Console response beside", "Console · Thinking", "Unread 0")
            assert [i["id"] for i in api()["inbox"]] == [muted[0]["id"]]
            router.stdin.write(b"\n")
            router.stdin.flush()
            expect(second, "Console response held", "Unread 0")
            assert not (home / "unexpected-launch").exists()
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


def pane_screen(run, pane):
    """Wait until the captured pane (or its last row) shows every label."""
    def screen(*labels, keys=(), last=False, absent=(), timeout=5):
        if keys:
            run("send-keys", "-t", pane, *keys)
        deadline = time.monotonic() + timeout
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
    return screen


@contextlib.contextmanager
def loopback_pane(prefix, snapshot, answers=lambda path, body: None, attach=False):
    """Run the built terminal in a private tmux server against a disposable
    socket that serves `snapshot` and records every POST as (path, body).
    `answers` may give another reply than {"ok": true}. An attached client
    makes the pane visible, as a reply is read only then."""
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
                path = first.split()[1]
                body = json.loads(body or b"null")
                if first.startswith("POST"):
                    writes.append((path, body))
                answer = snapshot if path == "/v1/snapshot" else \
                    json.dumps(answers(path, body) or {"ok": True}).encode()
                conn.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n" % len(answer)
                             + answer)

        def serve():
            while not stop.is_set():
                try:
                    conn, _ = server.accept()
                except socket.timeout:
                    continue
                threading.Thread(target=handle, args=(conn,), daemon=True).start()

        listener = threading.Thread(target=serve, daemon=True)
        listener.start()
        tmux = ["tmux", "-S", tmp + "/tmux.sock"]

        def run(*args):
            return subprocess.check_output(tmux + list(args), env=env, timeout=5, text=True).strip()

        master, slave = pty.openpty() if attach else (None, None)
        client = None
        try:
            pane = run("-f", "/dev/null", "new-session", "-d", "-P", "-F", "#{pane_id}",
                       "-x", "120", "-y", "30", "exec " + shlex.quote(str(BIN)))
            if attach:
                termios.tcsetwinsize(slave, (30, 120))
                client = subprocess.Popen(tmux + ["attach-session"], env=env,
                                          stdin=slave, stdout=slave, stderr=slave)
                # Drain what the client draws, or it stops.
                threading.Thread(target=lambda: drain(master, stop), daemon=True).start()
            yield pane_screen(run, pane), writes
        finally:
            try:
                subprocess.run(tmux + ["kill-server"], env=env, capture_output=True, timeout=5)
                if client:
                    client.kill()
                    client.wait(timeout=5)
            finally:
                # Let the bounded accept finish before closing its descriptor.
                stop.set()
                listener.join()
                server.close()
                for fd in (master, slave):
                    if fd is not None:
                        os.close(fd)


def drain(fd, stop):
    while not stop.is_set():
        try:
            if select.select([fd], [], [], 0.05)[0]:
                os.read(fd, 65536)
        except OSError:
            return


def projects():
    """Three conversations in two projects and General, as a daemon with
    projects lists them."""
    now = int(time.time() * 1000)
    return dict(
        throughSeq=5, inbox=[dict(id="q", subject="ready", kind="unread", text="Which port?")],
        entries=[], exchanges=[], subjects=[
            dict(id="notes", title="Shopping list", cwd="/data/general/one", key="/data/general/one",
                 general=True, last=dict(at=now - 90_000, text="Three things are left.")),
            dict(id="idle", title="Pause and stop", cwd="/work/parser/src", key="/work/parser",
                 naming="manual",
                 last=dict(at=now - 7_300_000, text="The parser stops at the end.")),
            dict(id="ready", title="Check the server", cwd="/work/server", key="/work/server",
                 last=dict(at=now - 90_000_000))],
        runs=[dict(id="r1", subject="ready", status="running", attempt="a1")],
        delegationAvailable=True,
        features=dict(send=[], inbox=["ignore", "restore"], projects=["general", "directories"],
                      subjects=["configure", "delete", "archive", "restore", "rename"]),
        profiles=[dict(adapter="claude", model=None, reasoning=None,
                       defaultLevel="economy", levels=[])])


def test_rename():
    """Rename a conversation. A refused name stays in its line."""
    refused = []

    def answer(path, body):
        if path.endswith("/rename") and not refused:
            refused.append(body)
            return dict(error="A conversation has this title.")

    with loopback_pane("aeolus-rename-", projects(), answer) as (screen, writes):
        shown = screen("Shopping list", keys=["Space", "e"])
        rows = [" ".join(row.split("││")[0].strip("│").split()) for row in shown.splitlines()[2:12]]
        assert rows == [
            "Unread 1 Running 1",
            "▾ parser 1", "Pause and stop 2h", "The parser st… Can delegate",
            "▾ server 1", "Check the server 1 unread ●", "Running Can delegate",
            "▾ General 1", "Shopping list 1m", "Three things … Can delegate"], shown
        shown = screen("Use an automatic name", "Enter save", keys=["r"])
        assert "│ Pause and stop  " in shown, shown
        screen("Use an automatic name", keys=["BSpace"] * 4 + ["r", "e", "s", "t"])
        screen("│ Pause and rest", "A conversation has this title.", keys=["Enter"])
        screen("Renamed · Pause and rest", keys=["Enter"], absent=("Use an automatic name",))
        screen("Use an automatic name", keys=["r"])
        screen("Aeolus names this conversation again.", keys=["Tab", "Enter"],
               absent=("Use an automatic name",))
    assert [path for path, _ in writes] == ["/v1/subjects/idle/rename"] * 3, writes
    ids = [body.pop("requestId") for _, body in writes]
    assert len(set(ids)) == 3, ids
    assert [body for _, body in writes] == [
        dict(title="Pause and rest"), dict(title="Pause and rest"), dict(automatic=True)], writes


def test_places():
    """Start conversations somewhere else: in General and in a typed path,
    which the folders of the daemon complete."""
    folders = {"/": ["data", "work"], "/work": ["parser", "parser old", "server"],
               "/work/parser old": ["src"]}

    def answer(path, body):
        if path.startswith("/v1/directories?path="):
            asked = unquote(path.split("=", 1)[1])
            if asked not in folders:
                return dict(error="This directory does not exist.")
            return dict(path=asked, folders=folders[asked])
        if path == "/v1/projects/create":
            return dict(subjectId="idle", throughSeq=5)

    with loopback_pane("aeolus-places-", projects(), answer) as (screen, writes):
        screen("N new elsewhere", keys=["Space", "e"], last=True)
        shown = screen("New conversation", "Search a project or type a path", keys=["N"])
        rows = [" ".join(row.split()) for row in shown.splitlines()]
        listed = [next(row for row in rows if f"│ {name}" in row and "/work" in row + "/work")
                  for name in ("General", "parser", "server")]
        assert "/work/parser" in listed[1] and "/work/server" in listed[2], shown
        show("places: General and the known projects", shown)
        screen("New conversation in General", keys=["Enter"], absent=("Search a project",))
        screen("Pause and stop", keys=[*"Plan", "Enter"], absent=("New conversation in",))

        screen("Subjects", keys=["Escape"], absent=("Preview",))
        screen("N new elsewhere", keys=["C-h"], last=True)
        screen("Search a project", keys=["N"])
        screen("parser old", "server", keys=["/", "w", "Tab"])
        shown = screen("/work/parser old/", "src", keys=["p", "Tab", "Down", "Down", "Tab"])
        show("places: completed path", shown)
        screen("This directory does not exist.", keys=["x", "Enter"])
        screen("New conversation in /work/parser old", keys=["BSpace", "Enter"],
               absent=("This directory does not exist.",))
        screen("Pause and stop", keys=[*"Next", "Enter"], absent=("New conversation in",))
    assert [path for path, _ in writes] == ["/v1/projects/create"] * 2, writes
    ids = {body.pop("requestId") for _, body in writes}
    assert len(ids) == 2, writes
    assert [body for _, body in writes] == [
        dict(text="Plan", general=True), dict(text="Next", cwd="/work/parser old")], writes


def test_menu():
    """The menu of a row runs the actions of the keys, with their questions."""
    with loopback_pane("aeolus-menu-", projects()) as (screen, writes):
        screen("Enter open · m menu · / search · r rename", keys=["Space", "e"], last=True)
        shown = screen("Delegation on/off", "Enter choose · Esc close", keys=["m"])
        show("menu: a conversation at rest", shown)
        rows = shown.splitlines()
        top = next(i for i, row in enumerate(rows) if "╭ Pause and stop ─" in row)
        left = rows[top].index("╭ Pause")
        entries = [" ".join(row[left + 1:left + 43].split()) for row in rows[top + 1:top + 8]]
        assert entries == [
            "Open Enter", "Rename r", "Delegation on/off On", "Conversation settings c",
            "New conversation in this project n", "Archive a", "Delete d"], shown
        # Moving away and Esc change nothing. A key of the menu acts at once.
        screen("m menu", keys=["j", "j", "Down", "k", "Escape"], last=True)
        screen("Use an automatic name", keys=["m", "r"])
        screen("m menu", keys=["Escape"], last=True)
        # Stop asks for a second x, as without the menu.
        screen("Mark as read", "Stop", keys=["j", "j", "m"])
        screen("Press x again to stop", keys=["x"], absent=("Mark as read",))
        assert writes == [], writes
        screen("Stopping", keys=["x"])
        screen("Unread 1", keys=["j", "m"], absent=("Mark as read",))
        screen("▸ General 1", keys=["z"], absent=("Shopping list",))
        screen("▾ General 1", "Shopping list", keys=["Space", "m", "j", "Enter"])
        # The switch opens the settings, which show what became of it.
        screen("Conversation settings", "Saving…", keys=["j", "m", "j", "j", "Enter"])
    assert [path for path, _ in writes] == \
        ["/v1/runs/r1/cancel", "/v1/subjects/notes/configure"], writes
    assert writes[1][1]["delegation"] == "off", writes


def test_inbox_visit():
    """A reply longer than the screen, opened from the inbox while the sign of
    a console turn moves, is read by that visit alone."""
    now = int(time.time() * 1000)
    long = "\n\n".join(f"Step {i} of the field notes." for i in range(1, 61))
    snapshot = dict(
        throughSeq=5, features=dict(send=[], inbox=["ignore", "restore"]),
        subjects=[dict(id="notes", title="Field notes", cwd="/work/notes")],
        exchanges=[dict(id="x", kind="direct", status="running", text="Compare the reports",
                        at=now)],
        entries=[dict(id="ask", subject="main", run="x", role="You", text="Compare the reports",
                      at=now),
                 dict(id="long", subject="notes", run="r1", role="Architect", text=long, at=now)],
        runs=[dict(id="r1", subject="notes", status="completed", attempt="a1")],
        inbox=[dict(id="long", subject="notes", source="r1", kind="unread", text="Step 1")])
    with loopback_pane("aeolus-visit-", snapshot, attach=True) as (screen, writes):
        screen("Unread 1", "Console · ")
        screen("Unread 1", "Field notes", keys=["Space", "n"])
        shown = screen("Preview", "Step 1 of the field notes", keys=["Enter"])
        show("visit: a long reply beside a working console", shown)
        deadline = time.monotonic() + 5
        while not writes and time.monotonic() < deadline:
            time.sleep(0.05)
        assert "Step 60 " not in screen("Preview"), "the end was never shown"
    assert [path for path, _ in writes] == ["/v1/inbox/long/read"], writes


def claude_fixture():
    """The scripted Claude architect of tests/fixture.ts, as an executable.
    Its one interpolation is the path of the assignment submitter."""
    source = (ROOT / "tests/fixture.ts").read_text()
    body = source.split("const fixture = String.raw`", 1)[1].split("\n`;\n", 1)[0]
    body = re.sub(r"\$\{JSON\.stringify\(fileURLToPath\(new URL\(\"\./fixtures/submit\.ts\", "
                  r"import\.meta\.url\)\)\)\}",
                  lambda _: json.dumps(str(ROOT / "tests/fixtures/submit.ts")), body)
    assert "${" not in body, "unexpected interpolation in tests/fixture.ts"
    return body


@contextlib.contextmanager
def daemon_pane(prefix, client, script, config, thinks=None):
    """Run the built terminal in a private tmux server against the real daemon
    in a disposable home. `script` becomes the architect client `client`.
    `config` is the daemon configuration or a function of the home.
    `thinks` returns a request for the home and the words that the console's
    model repeats as its reasoning until `answer` lets the answer through.
    The router fixture answers console turns, so any console routing would
    leave an exchange in the snapshot."""
    node = shutil.which("node")
    with tempfile.TemporaryDirectory(prefix=prefix, dir="/tmp") as tmp:
        home = Path(tmp)
        project = home / "project"
        project.mkdir()
        tools = home / "bin"
        tools.mkdir()
        # Only fixtures and the tools they need are reachable. No installed
        # model client can be found on this PATH.
        for name in ("node", "git", "tmux"):
            if shutil.which(name):
                (tools / name).symlink_to(shutil.which(name))
        (home / client).write_text(script)
        (home / client).chmod(0o700)
        state = home / "state"
        config_path = home / "config/config.json"
        config_path.parent.mkdir(mode=0o700)
        env = dict(HOME=tmp, PATH=f"{tmp}:{tools}", SHELL="/bin/sh", LC_ALL="C.UTF-8",
                   TERM="xterm-256color", AEOLUS_HOME=str(state),
                   AEOLUS_SOCKET=str(state / "aeolusd.sock"), AEOLUS_CONFIG=str(config_path))
        tmux = ["tmux", "-S", tmp + "/tmux.sock"]

        def run(*args):
            return subprocess.check_output(tmux + list(args), env=env, timeout=5, text=True).strip()

        def api(route="snapshot", **data):
            body = json.dumps(dict(data, requestId=str(uuid.uuid4()))).encode() if data else b""
            method = "POST" if data else "GET"
            with socket.socket(socket.AF_UNIX) as conn:
                conn.settimeout(4)
                conn.connect(env["AEOLUS_SOCKET"])
                conn.sendall(f"{method} /v1/{route} HTTP/1.0\r\n"
                             f"Content-Length: {len(body)}\r\n\r\n".encode() + body)
                with conn.makefile("rb") as response:
                    reply = json.loads(response.read().split(b"\r\n\r\n", 1)[1])
            assert "error" not in reply, (route, data, reply)
            return reply

        def until(check, what, timeout=10):
            deadline = time.monotonic() + timeout
            current = {}
            while time.monotonic() < deadline:
                try:
                    current = api()
                    if check(current):
                        return current
                except (FileNotFoundError, ConnectionRefusedError):
                    pass
                time.sleep(0.05)
            raise AssertionError((what, current.get("subjects"), current.get("runs"),
                                  current.get("inputs"), current.get("inbox")))

        router = subprocess.Popen([node, ROOT / "tests/router-fixture.ts",
                                   *(thinks(home) if thinks else ())], env=env,
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        daemon = None

        def answer():
            router.stdin.write(b"\n")
            router.stdin.flush()

        try:
            config_path.write_text(json.dumps(dict(
                config(home) if callable(config) else config, models=json.loads(router.stdout.readline()),
                modules={"quota": {"enabled": False}})))
            daemon = subprocess.Popen([node, ROOT / "src/daemon.ts"], env=env, cwd=tmp)
            until(lambda s: "throughSeq" in s, "daemon start")
            pane = run("-f", "/dev/null", "new-session", "-d", "-P", "-F", "#{pane_id}",
                       "-x", "120", "-y", "30", "exec " + shlex.quote(str(BIN)))
            screen = pane_screen(run, pane)

            def select(key, *labels, last=False, absent=()):
                # A notice that changes under the selection asks for a new
                # selection first. j keeps the last row selected and clears
                # that state; a snapshot can still land between j and the key.
                for _ in range(3):
                    try:
                        return screen(*labels, keys=["j", key], last=last, absent=absent)
                    except AssertionError as e:
                        if "Subject changed" not in str(e):
                            raise
                raise AssertionError(("selection kept changing", key, labels))

            yield dict(home=home, project=project, api=api, until=until,
                       screen=screen, select=select, run=run, pane=pane, answer=answer)
        finally:
            settled = ("completed", "failed", "cancelled")
            try:
                subprocess.run(tmux + ["kill-server"], env=env, capture_output=True, timeout=5)
                for r in api()["runs"]:
                    if r["status"] not in settled and not r.get("parent"):
                        api("runs/" + r["id"] + "/cancel")
                until(lambda s: all(r["status"] in settled for r in s["runs"]), "runs settled")
            except (OSError, AssertionError, ValueError, subprocess.SubprocessError):
                pass
            for process in (daemon, router):
                if process and process.poll() is None:
                    process.terminate()
                    process.wait(timeout=6)
            # Detached workers outlive the daemon by design. Stop any that
            # still run from this disposable home before it is removed.
            for proc in Path("/proc").iterdir():
                try:
                    if proc.name.isdigit() and tmp.encode() in (proc / "cmdline").read_bytes():
                        os.kill(int(proc.name), signal.SIGKILL)
                except OSError:
                    pass


def show(label, text):
    print(f"--- {label}\n{text.rstrip()}\n---")


def test_daemon_routes():
    """The built terminal against the real daemon for the routes the terminal
    adds: conversation settings, stop keys and new conversation here."""
    delegation = "assignments:\n  code: {scope: Modify source files, executor: a}\n"
    executor = {"command": shutil.which("node"), "args": ["-e", "process.stdin.on('data',d=>console.log('evidence '+d))"]}
    # After a cancelled step the daemon prefixes the next turn with a history
    # delta, so the held request is matched at the end of the turn text.
    script = (ROOT / "tests/fixtures/interrupt.cjs").read_text()
    assert script.count('text.startsWith("hold ")') == 2, "interrupt.cjs changed"
    script = script.replace('text.startsWith("hold ")', '/(^|\\nCurrent request:\\n)hold /.test(text)')
    with daemon_pane("aeolus-routes-", "codex", script,
                     {"architect": {"adapter": "codex"}, "timeoutMs": 40000,
                      "executors": {"a": executor}}) as d:
        api, until, screen, project = d["api"], d["until"], d["screen"], d["project"]
        select = d["select"]

        def bottom(*labels, keys=(), absent=()):
            return screen(*labels, keys=keys, last=True, absent=absent)

        def run_of(subject):
            return [r for r in api()["runs"] if r["subject"] == subject and not r.get("parent")][-1]

        def settled(subject, status):
            return until(lambda s: [r for r in s["runs"] if r["subject"] == subject][-1]["status"] == status,
                         f"run of {subject} {status}")

        def hold(subject, text):
            api(f"subjects/{subject}/send", text=text)
            return until(lambda s: (r := [r for r in s["runs"] if r["subject"] == subject][-1])
                         ["text"] == text and r.get("activity", {}).get("current"), "held " + text)

        def type_text(text):
            d["run"]("send-keys", "-t", d["pane"], "-l", text)

        first = api("projects/create", text="hello", cwd=str(project))
        subject = first["subjectId"]
        settled(subject, "completed")
        screen("NORMAL  Draft", "●")

        # a. The hint row follows focus.
        tree = bottom("Enter open · m menu · / search", "c settings · n new here · N new elsewhere",
                      keys=["Space", "e"])
        show("a: Subjects panel hint row", tree)
        # The generated title may arrive here.
        reader = select("Enter", "Enter details", last=True, absent=("c settings",))
        show("a: conversation view hint row", reader)
        insert = bottom("Esc normal · Alt+Enter newline", keys=["C-j", "i"])
        show("a: INSERT hint row", insert)
        bottom("i insert", keys=["Escape"], absent=("Esc normal",))
        bottom("c settings", keys=["Escape"])

        # b. Without assignments the switch is shown as unavailable.
        assert api()["delegationAvailable"] is False
        overlay = select("c", "Conversation settings", "Delegation   Not configured", " Esc close ")
        assert "Space toggle" not in overlay
        show("b: overlay without assignments", overlay)
        screen("Delegation   Not configured", keys=["Space"])
        time.sleep(0.3)
        assert "delegation" not in api()["subjects"][0]
        bottom("c settings", keys=["Escape"])
        (d["home"] / "config/delegation.yaml").write_text(delegation)
        assert api()["delegationAvailable"] is True
        # Any daemon event refreshes the terminal's snapshot.
        api(f"subjects/{subject}/send", text="refresh")
        settled(subject, "completed")
        overlay = select("c", "Conversation settings", "Delegation   On", "Space toggle · Esc close")
        show("b: overlay on", overlay)
        overlay = screen("Delegation   Off", keys=["Space"])
        until(lambda s: s["subjects"][0].get("delegation") == "off", "delegation off")
        show("b: overlay off", overlay)
        tree = screen("No delegation", keys=["Escape"], absent=("Conversation settings", "Delegation off"))
        show("b: Subjects panel after Esc", tree)
        select("c", "Delegation   Off")
        overlay = screen("Delegation   On", keys=["Space"])
        until(lambda s: "delegation" not in s["subjects"][0], "delegation inherit")
        show("b: overlay back on", overlay)
        screen("Can delegate", keys=["Escape"], absent=("Conversation settings", "No delegation"))

        # c. Stop from the Subjects panel, the Inbox and Ctrl+X on an empty draft.
        # The router fixture has named the conversation by now.
        title = api()["subjects"][0]["title"]
        hold(subject, "hold tree")
        bottom("x stop")
        confirm = select("x", f"Press x again to stop {title}", "x again to stop · Esc cancel")
        show("c: Subjects panel confirmation", confirm)
        assert run_of(subject)["status"] == "running"
        screen(f"Stopping · {title}", keys=["x"])
        settled(subject, "cancelled")

        hold(subject, "hold inbox")
        screen("Inbox", "Running 1", keys=["Space", "n"])
        # Unread replies sort first. Ctrl+J moves group by group to the running row.
        for _ in range(3):
            try:
                inbox = screen("Inbox", "x stop", keys=["C-j"], timeout=1)
                break
            except AssertionError:
                pass
        else:
            raise AssertionError("no running row offers x stop")
        show("c: Inbox", inbox)
        confirm = screen("x again to stop · Esc cancel", keys=["x"])
        show("c: Inbox confirmation", confirm)
        assert run_of(subject)["status"] == "running"
        screen(f"Stopping · {title}", keys=["x"])
        settled(subject, "cancelled")
        bottom("c settings", keys=["Escape"])

        hold(subject, "hold draft")
        select("Enter", "X stop", "Enter details", last=True)
        draft = bottom("Ctrl+X stop · i insert", keys=["C-j"])
        show("c: empty draft hint row", draft)
        screen(f"Stopping · {title}", keys=["C-x"])
        settled(subject, "cancelled")

        # With text, Ctrl+X keeps interrupting the step and sending the text.
        hold(subject, "hold send")
        screen("INSERT", keys=["p", "i"])
        type_text("review now")
        screen("review now")
        d["run"]("send-keys", "-t", d["pane"], "C-x")
        until(lambda s: any(i.get("mode") == "interrupt" and i["status"] == "completed"
                            for i in s["inputs"]), "interrupt-and-send delivered")
        # The receipt of the input comes first. The run settles after its worker has ended.
        end = settled(subject, "completed")
        held = [r for r in end["runs"] if r["subject"] == subject and r["text"] == "hold send"]
        assert held and all(r["status"] == "completed" for r in held), held
        frames = [json.loads(line) for line in (project / "frames").read_text().splitlines()]
        texts = [e["text"].rpartition("Current request:\n")[2] for e in frames if "text" in e]
        assert texts[-2:] == ["hold send", "review now"], frames
        assert "interrupt" in frames[-2], frames
        bottom("i insert", keys=["Escape"])

        # d. n starts a conversation in the selected directory, not a console turn.
        bottom("c settings", keys=["C-h"])
        editor = select("n", f"New conversation in {project}", "INSERT")
        show("d: editor", editor)
        type_text("second synthetic line")
        d["run"]("send-keys", "-t", d["pane"], "Enter")
        created = until(lambda s: len([x for x in s["subjects"] if x.get("cwd") == str(project)]) == 2,
                        "second conversation")
        assert not any("second synthetic line" in x.get("text", "") for x in created["exchanges"]), \
            created["exchanges"]
        # The client has to start first, which is no matter of the terminal.
        until(lambda s: any(r["text"] == "second synthetic line" and r["status"] == "completed"
                            for r in s["runs"]), "answer to the second conversation")
        opened = screen("second synthetic line", "received")
        show("d: opened conversation", opened)

    # e. Turning delegation off while a delegated job runs. The executor holds
    # its job until the test releases it, like the held job of
    # tests/conversation-delegation.test.ts.
    def held_executor(home):
        release = json.dumps(str(home / "release"))
        hold = ("process.stdin.on('data',d=>{const go=()=>require('node:fs').existsSync(" + release
                + ")?console.log('evidence '+d):setTimeout(go,50);go()})")
        return {"architect": {"adapter": "claude"},
                "executors": {"a": {"command": shutil.which("node"), "args": ["-e", hold]}}}

    with daemon_pane("aeolus-switch-", "claude", claude_fixture(), held_executor) as d:
        api, until, screen, select = d["api"], d["until"], d["screen"], d["select"]
        (d["home"] / "config/delegation.yaml").write_text(delegation)
        # The scripted architect stages this job through the assignment tool.
        # Its review then has nothing more to propose.
        task = 'fixture-graph {"category":"code","task":"held fixture job"}'
        created = api("projects/create", text=task, cwd=str(d["project"]))
        subject = created["subjectId"]
        parent = until(lambda s: any(r.get("parent") and r["status"] == "running" for r in s["runs"]),
                       "delegated job running")
        parent = next(r for r in parent["runs"] if not r.get("parent"))
        assert parent["status"] == "delegated", parent
        screen("Subjects", "Running 1", "x stop", keys=["Space", "e"])
        select("c", "Conversation settings", "Delegation   On")
        overlay = screen("Delegation   Off", "Running jobs finish first", keys=["Space"])
        until(lambda s: s["subjects"][0].get("delegation") == "off", "delegation off")
        show("e: overlay off with a running job", overlay)
        # The list has a short label. The adjacent console and preview
        # report the remaining work on the live card.
        receipt = "Delegation turned off. 1 job was in progress."
        finishing = "Delegation off · Finishing executor jobs 1"
        tree = screen("Finishing jobs", finishing, keys=["Escape"], absent=("Conversation settings",))
        subjects = "\n".join(line.split("││", 1)[0] for line in tree.splitlines() if "││" in line)
        assert "Finishing jobs" in subjects and "Delegation off" not in subjects, subjects
        show("e: Subjects panel while the job finishes", tree)
        transcript = screen(receipt, finishing, keys=["Enter"])
        show("e: conversation transcript", transcript)
        (d["home"] / "release").touch()
        done = until(lambda s: next(r for r in s["runs"] if r["id"] == parent["id"])["status"]
                     not in ("delegated", "running"), "parent settled", timeout=30)
        runs = {r["id"]: r for r in done["runs"]}
        assert runs[parent["id"]]["status"] == "completed", runs[parent["id"]]
        assert [r["status"] for r in done["runs"] if r.get("parent") == parent["id"]] == ["completed"], runs
        assert len(done["runs"]) == 2, runs
        assert not [n for n in done["inbox"] if n["kind"] in ("question", "confirmation")], done["inbox"]
        assert done["subjects"][0]["delegation"] == "off"
        reviewed = screen("Running 0", receipt, absent=("Reviewing", "Delegating", finishing))
        assert reviewed.count(receipt) == 1, reviewed
        show("e: transcript after the review", reviewed)
        tree = screen("No delegation", keys=["Escape"], absent=("Finishing jobs", "Preview", "Delegation off"))
        show("e: Subjects panel after the review", tree)

def answered(d, subject):
    """Wait until the fixture architect has finished the turn."""
    return d["until"](lambda s: any(r["subject"] == subject and r["status"] == "completed"
                                    for r in s["runs"]), f"answer of {subject}")


def test_daemon_rename():
    """Rename a conversation with the built terminal and the real daemon."""
    script = (ROOT / "tests/fixtures/interrupt.cjs").read_text()
    with daemon_pane("aeolus-rename-", "codex", script, {"architect": {"adapter": "codex"}}) as d:
        api, until, screen, select = d["api"], d["until"], d["screen"], d["select"]
        assert "rename" in api()["features"]["subjects"]
        subject = api("projects/create", text="hello", cwd=str(d["project"]))["subjectId"]
        answered(d, subject)

        def title():
            return api()["subjects"][0]["title"]

        def type_name(name):
            d["run"]("send-keys", "-t", d["pane"], "-N", "80", "BSpace")
            d["run"]("send-keys", "-t", d["pane"], "-l", name)

        screen("r rename", keys=["Space", "e"], last=True)
        # Aeolus chose the first name, so there is no way back to offer.
        select("r", "Enter save · Esc close", absent=("Use an automatic name",))
        type_name("Parser work")
        screen("Renamed · Parser work", keys=["Enter"], absent=("Enter save",))
        until(lambda s: s["subjects"][0]["title"] == "Parser work", "new name")
        screen("  Parser work ")
        # The daemon refuses a name that is too long. The dialog keeps it.
        select("r", "Use an automatic name")
        type_name("n" * 81)
        shown = screen("Use a name of 1 to 80 characters", keys=["Enter"])
        show("rename: refused by the daemon", shown)
        assert title() == "Parser work"
        screen("Renamed · " + "n" * 80, keys=["BSpace", "Enter"])
        until(lambda s: s["subjects"][0]["title"] == "n" * 80, "longest name")
        select("r", "Use an automatic name")
        screen("Aeolus names this conversation again.", keys=["Tab", "Enter"])
        # The console names it as soon as it can, which ends the manual name.
        until(lambda s: s["subjects"][0]["title"] != "n" * 80, "automatic name")


def test_daemon_places():
    """Create conversations in General and in a completed path with the built
    terminal and the real daemon."""
    script = (ROOT / "tests/fixtures/interrupt.cjs").read_text()
    with daemon_pane("aeolus-places-", "codex", script, {"architect": {"adapter": "codex"}}) as d:
        api, until, screen, home = d["api"], d["until"], d["screen"], d["home"]
        assert api()["features"]["projects"] == ["general", "directories"]
        for name in ("places/one/src", "places/one more"):
            (home / name).mkdir(parents=True)

        def created(count):
            return until(lambda s: len(s["subjects"]) == count, f"{count} conversations")["subjects"][-1]

        def back():
            screen("Subjects", keys=["Escape"], absent=("Preview",))
            screen("m menu", keys=["C-h"], last=True)

        screen("N new elsewhere", keys=["Space", "e"], last=True)
        screen("General", "Search a project or type a path", keys=["N"])
        screen("New conversation in General", keys=["Enter"], absent=("Search a project",))
        screen("Preview", keys=[*"hello", "Enter"])
        first = created(1)
        answered(d, first["id"])
        assert first["general"] is True and Path(first["cwd"]).is_dir(), first
        back()
        # n on it asks for General again. Both have a folder of their own.
        d["select"]("n", "New conversation in General")
        screen("Preview", keys=[*"hello", "Enter"])
        second = created(2)
        answered(d, second["id"])
        assert second["general"] is True and second["cwd"] != first["cwd"], second
        back()
        screen("▾ General 2")

        screen("Search a project", keys=["N"])
        # Tab completes from the folders that have arrived.
        screen("~/pl", "places", keys=[*"~/pl"])
        screen("one", "one more", keys=["Tab"])
        shown = screen("~/places/one/", "src", keys=["Down", "Tab"])
        show("places: completed by the daemon", shown)
        screen("This directory does not exist", keys=["x", "Enter"])
        place = str(home / "places/one")
        screen("New conversation in " + place, keys=["BSpace", "Enter"])
        screen("Preview", keys=[*"hello", "Enter"])
        third = created(3)
        answered(d, third["id"])
        assert third["cwd"] == place and not third.get("general"), third
        back()
        shown = screen("▾ one 1", "▾ General 2")
        show("places: the projects afterwards", shown)
        assert shown.index("▾ one 1") < shown.index("▾ General 2")
        assert api()["exchanges"] == []


def test_deletion():
    """Delete conversations with the built terminal and the real daemon. The
    client's files are synthetic and lie in the disposable home."""
    client = f"#!{sys.executable}\nprint('[]')\n"  # No session is open.
    with daemon_pane("aeolus-delete-", "claude", client, {"architect": {"adapter": "claude"}}) as d:
        api, until, screen, project = d["api"], d["until"], d["screen"], d["project"]
        history = d["home"] / ".claude/projects" / re.sub(r"[^a-zA-Z0-9]", "-", str(project))
        history.mkdir(parents=True)
        profile = hashlib.sha256(str(d["home"] / ".claude").encode()).hexdigest()

        def seed(*statements):
            db = sqlite3.connect(d["home"] / "state/state.sqlite", timeout=5)
            try:
                with db:
                    for sql, *values in statements:
                        db.execute(sql, [v if isinstance(v, (str, int)) else json.dumps(v)
                                         for v in values])
            finally:
                db.close()

        def session():
            ident = str(uuid.uuid4())
            path = history / (ident + ".jsonl")
            path.write_text(json.dumps(dict(type="user", sessionId=ident, cwd=str(project),
                                            message=dict(role="user", content="Synthetic"))) + "\n")
            path.chmod(0o600)
            return ident, path

        def conversation(name, external=False):
            """One created session, and an earlier one from outside Aeolus."""
            own, file = session()
            bind = dict(adapter="claude", profile=profile, resume=True,
                        generation=name + "-own", session=own)
            seed(("INSERT INTO subjects VALUES(?,?)", name.lower(),
                  dict(bind, id=name.lower(), title=name, cwd=str(project), key=str(project), turns=1)))
            if not external:
                return file, None
            other, imported = session()
            seed(("INSERT INTO sessions VALUES(?,?)", other,
                  dict(bind, subject=name.lower(), generation=name + "-in", session=other)),
                 ("INSERT INTO work VALUES(?,0,'adoption:0',?)", name.lower(), dict(owner=name + "-in")))
            return file, imported

        def note(subject, text):
            seed(("INSERT INTO entries VALUES(?)",
                  dict(id=str(uuid.uuid4()), subject=subject, role="Architect", text=text, at=1)))

        def names():
            return {s["title"] for s in api()["subjects"]}

        def press(keys):
            d["run"]("send-keys", "-t", d["pane"], "-l", keys)

        parser, parser_in = conversation("Parser", external=True)
        notes, notes_in = conversation("Notes", external=True)
        kept, _ = conversation("Kept")
        conversation("Broken")
        seed(("INSERT INTO runs VALUES(?,?)", "lost-run",
              dict(id="lost-run", subject="broken", status="uncertain", issue="worker_lost",
                   attempt="lost", text="Synthetic", cwd=str(project))))
        # Any event makes the terminal read the snapshot with the new rows.
        api("subjects/kept/configure", delegation="off")
        screen("Broken", "Parser", "Notes", "Kept", keys=["Space", "e"])

        def choose(title):
            """Open the dialog of one row after another, from the top."""
            press("k" * 8 + "jd")  # The heading of the project is the first row.
            for _ in range(8):
                shown = screen("Delete conversation", "Will stay")
                rows = shown.splitlines()
                head = next(i for i, row in enumerate(rows) if "Delete conversation" in row)
                edge = rows[head].index("╭ Delete conversation")
                if rows[head + 1][edge:].startswith(f"│ {title} "):
                    return shown
                screen("NORMAL  Subjects", keys=["Escape"], absent=("Delete conversation",))
                press("jd")
            raise AssertionError(("no row", title, shown))

        # a. Nothing but Y confirms, however often another key comes.
        shown = choose("Parser")
        for text in ("Y delete", "Native sessions · Claude 1", "Sessions opened outside Aeolus · Claude 1",
                     "Project directory and Git history", "a [ ]", "This cannot be undone."):
            assert text in shown, shown
        show("deletion: preview at 120 columns", shown)
        press("ddddd")
        press("yyy")
        for key in ("Enter", "Enter", "Space", "x"):
            d["run"]("send-keys", "-t", d["pane"], key)
        time.sleep(0.5)
        screen("Delete conversation", "Y delete")
        assert names() == {"Parser", "Notes", "Kept", "Broken"}
        for key in ("N", "Escape", "q"):
            screen("m menu", keys=[key], last=True)
            screen("Y delete", keys=["d"])

        # b. A change after the preview deletes nothing and shows the new state.
        # A held Y never confirms what the user has not seen.
        note("parser", "One more reply")
        press("YYYYYYYY")
        shown = screen("The conversation changed. Nothing was deleted. Review it again.", "Y delete")
        show("deletion: after a change", shown)
        press("YYYY")
        time.sleep(0.3)
        assert "Parser" in names()
        time.sleep(1.1)
        screen("Deleted · Parser", keys=["Y"], absent=("Delete conversation",))
        until(lambda s: all(x["title"] != "Parser" for x in s["subjects"]), "Parser deleted")
        assert [x["id"] for x in api()["deleted"]] == ["parser"]
        wait = time.monotonic() + 10
        while parser.exists() and time.monotonic() < wait:
            time.sleep(0.05)
        assert not parser.exists() and parser_in.exists(), api()["entries"]
        # The next row moved up. It needs a selection of its own.
        press("ddd")
        screen("Subject changed. Select the item again.", absent=("Delete conversation",))
        assert names() == {"Notes", "Kept", "Broken"}

        # c. The outcome of the last work is unknown.
        shown = choose("Broken")
        assert "The outcome of the last work is unknown." in shown and "r check again" in shown, shown
        assert "Y delete" not in shown, shown
        show("deletion: blocked", shown)
        press("Y")
        time.sleep(0.3)
        screen("r check again", keys=[])
        assert "Broken" in names()
        screen("m menu", keys=["Escape"], last=True)

        # d. The other session goes only after its own key, also in 80 columns.
        d["run"]("resize-window", "-t", d["pane"], "-x", "80", "-y", "24")
        shown = choose("Notes")
        assert "a [ ]" in shown, shown
        show("deletion: preview at 80 columns", shown)
        shown = screen("a [x]", keys=["a"])
        show("deletion: with the other sessions", shown)
        screen("Deleted · Notes", keys=["Y"], absent=("Delete conversation",))
        wait = time.monotonic() + 10
        while (notes.exists() or notes_in.exists()) and time.monotonic() < wait:
            time.sleep(0.05)
        assert not notes.exists() and not notes_in.exists()
        assert kept.exists() and parser_in.exists()
        assert names() == {"Kept", "Broken"}


def test_archive():
    """Archive, find and restore conversations with the built terminal and the
    real daemon."""
    client = f"#!{sys.executable}\nprint('[]')\n"
    with daemon_pane("aeolus-archive-", "claude", client, {"architect": {"adapter": "claude"}}) as d:
        api, until, screen, project = d["api"], d["until"], d["screen"], d["project"]
        day = 24 * 60 * 60 * 1000
        now = int(time.time() * 1000)
        long_title = "Parser rewrite with a title that is much longer than the list is wide"
        db = sqlite3.connect(d["home"] / "state/state.sqlite", timeout=5)
        with db:
            for name, title, quiet, extra in (
                    ("kept", "Kept", 1, {}), ("notes", "Notes", 3, {}), ("broken", "Broken", 2, {}),
                    ("aged", long_title, 36, dict(detached=True, archived=dict(at=now - 6 * day, reason="age"))),
                    # Hidden by a version that had no archive.
                    ("hidden", "Hidden earlier", 80, dict(detached=True))):
                db.execute("INSERT INTO subjects VALUES(?,?)", (name, json.dumps(dict(
                    extra, id=name, title=title, cwd=str(project), key=str(project), adapter="claude", turns=1))))
                db.execute("INSERT INTO entries VALUES(?)", (json.dumps(dict(
                    id=name + "-entry", subject=name, role="Architect", text="Reply of " + name,
                    at=now - quiet * day)),))
            db.execute("INSERT INTO runs VALUES(?,?)", ("lost-run", json.dumps(dict(
                id="lost-run", subject="broken", status="uncertain", issue="worker_lost", attempt="lost",
                text="Synthetic", cwd=str(project)))))
            db.execute("INSERT INTO inbox VALUES(?,?,?)", ("kept-entry", "kept-run", json.dumps(dict(
                id="kept-entry", source="kept-run", subject="kept", kind="unread", text="Reply of kept", at=now))))
        db.close()

        def press(keys):
            d["run"]("send-keys", "-t", d["pane"], "-l", keys)

        def listed(which="subjects"):
            return {s["id"] for s in api()[which]}

        def choose(title):
            """Move the highlight in the list to a row, one step at a time."""
            before = None
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline:
                styled = d["run"]("capture-pane", "-e", "-p", "-t", d["pane"])
                cells = [(r.split("│") + [""])[1] for r in styled.splitlines()]
                marked = [i for i, c in enumerate(cells) if "\x1b[48;" in c]
                wanted = [i for i, c in enumerate(cells) if title in c]
                if len(marked) != 1 or not wanted:
                    continue
                if marked == wanted[:1]:
                    return
                if marked != before:  # The last step has arrived.
                    press("j" if marked[0] < wanted[0] else "k")
                    before = marked
                time.sleep(0.03)
            raise AssertionError(("no row", title, styled))

        api("subjects/kept/configure", delegation="off")
        folded = screen("Kept", "Notes", "Broken", "▸ Archived 2", keys=["Space", "e"],
                        absent=("Hidden earlier", "Parser rewrite"))
        show("archive: folded group at 120 columns", folded)
        # The search looks into the folded group. Esc shows all rows again.
        press("/EARL")
        found = screen("│ / EARL", "▾ Archived 1", "Hidden earlier", "Enter done", absent=("▾ project",))
        show("archive: search", found)
        screen("▾ project 3", "▸ Archived 2", keys=["Escape"], absent=("Hidden earlier", "EARL"))
        # The header counts no reply of a conversation while it is archived.
        screen("Unread 1", "Kept")
        api("subjects/kept/archive", requestId=None)
        screen("Unread 0", "▸ Archived 3")
        api("subjects/kept/restore", requestId=None)
        screen("Unread 1", "▸ Archived 2")

        # a. A draft stays with a conversation that is archived and restored.
        choose("Notes")
        screen("Reply of notes", keys=["Enter"])
        screen("INSERT", keys=["p", "i"])
        press("unsent words")
        screen("unsent words")
        screen("NORMAL", keys=["Escape"], last=True)
        screen("▸ Archived 2", keys=["C-h"])
        choose("Notes")
        shown = screen("Archived. To undo, press a in the Archived group", "▸ Archived 3", keys=["a"],
                       absent=("Reply of notes", "unsent words"))
        show("archive: after a", shown)
        assert listed() == {"kept", "broken"} and "notes" in listed("archived")
        # The row that moved up needs a selection of its own.
        press("aaa")
        screen("Subject changed. Select the item again.")
        assert listed() == {"kept", "broken"}

        # b. The daemon says why it refuses.
        choose("Broken")
        shown = screen("Not archived", "The outcome of the last work is unknown.", "Esc close", keys=["a"])
        show("archive: refused", shown)
        assert listed() == {"kept", "broken"}
        screen("Archived 3", keys=["Escape"], absent=("Not archived",))

        # c. The group and the panel in two sizes.
        choose("▸ Archived")
        shown = screen("▾ Archived 3", "Hidden earlier", "Parser rewrite", "36d · ", "80d · ", keys=["Enter"])
        order = [shown.index(t) for t in ("▾ Archived 3", "Notes", "Parser rewrite", "Hidden earlier")]
        assert order == sorted(order), shown
        show("archive: open group at 120 columns", shown)
        choose("Parser rewrite")
        facts = ("Archived conversation", "Last activity · 20", " · 36d ago", "Archived after 30 days without activity",
                 "a restore and open · d delete · Esc close")
        show("archive: panel at 120 columns", screen(*facts, keys=["Enter"]))
        d["run"]("resize-window", "-t", d["pane"], "-x", "80", "-y", "24")
        show("archive: panel at 80 columns", screen(*facts))
        shown = screen("▾ Archived 3", keys=["Escape"], absent=("Archived conversation",))
        show("archive: open group at 80 columns", shown)

        # d. The panel restores and opens. A conversation without a reason says nothing about one.
        choose("Hidden earlier")
        shown = screen("Archived conversation", " · 80d ago", keys=["Enter"], absent=("Archived after", "Archived by"))
        screen("Reply of hidden", "Restored · Hidden earlier", keys=["a"], absent=("Archived conversation",))
        assert "hidden" in listed()

        # e. a in the group restores, and the draft is there again.
        d["run"]("resize-window", "-t", d["pane"], "-x", "120", "-y", "30")
        screen("NORMAL  Subjects", "m menu", keys=["Escape"], last=True)
        choose("Notes")
        screen("Restored · Notes", "▾ Archived 1", keys=["a"])
        assert "notes" in listed()
        choose("Notes")
        screen("Reply of notes", "unsent words", keys=["Enter"])
        screen("NORMAL  Subjects", "m menu", keys=["Escape"], last=True)

        # f. The panel leads to the same deletion as everywhere.
        choose("Parser rewrite")
        screen("Archived conversation", keys=["Enter"])
        shown = screen("Delete conversation", "Will be deleted", "Y delete", keys=["d"],
                       absent=("Archived conversation",))
        show("archive: deletion", shown)
        screen("Deleted · Parser rewrite", keys=["Y"], absent=("Delete conversation", "Archived 1"))
        until(lambda s: not s["archived"], "the archive is empty")
        assert [x["id"] for x in api()["deleted"]] == ["aged"]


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
        print(bottom("Subjects", "Enter open · x stop · m menu · / search · q close · Space menu",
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
        assert writes[0][1]["expectedAttempt"] == "a1", writes
        assert writes[0][1]["expectedStatus"] == "running", writes


def test_caret():
    """tmux tracks the cursor like a real terminal. It is visible at the draft
    in INSERT only, and the shell gets its own cursor back afterwards."""
    with tempfile.TemporaryDirectory(prefix="aeolus-caret-", dir="/tmp") as tmp:
        env = dict(HOME=tmp, PATH=os.environ["PATH"], TERM="xterm-256color",
                   SHELL="/bin/sh", LC_ALL="C.UTF-8", AEOLUS_HOME=tmp,
                   AEOLUS_SOCKET=tmp + "/offline.sock")
        tmux = ["tmux", "-S", tmp + "/tmux.sock"]

        def run(*args):
            return subprocess.check_output(tmux + list(args), env=env, timeout=5, text=True).strip()

        pane = run("-f", "/dev/null", "new-session", "-d", "-P", "-F", "#{pane_id}",
                   "-x", "80", "-y", "24",
                   f"read start; {shlex.quote(str(BIN))}; echo left $?; exec sleep 60")
        screen = pane_screen(run, pane)

        def state():
            # Older tmux versions leave the shape empty.
            flag, x, y, shape = run(
                "display-message", "-p", "-t", pane,
                "#{cursor_flag} #{cursor_x} #{cursor_y} [#{cursor_shape}]").split()
            return flag == "1", (int(x), int(y)), shape.strip("[]")

        def cursor(visible, at=None, *, keys=()):
            if keys:
                run("send-keys", "-t", pane, *keys)
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                got = state()
                if got[0] == visible and at in (None, got[1]):
                    return got[2]
                time.sleep(0.03)
            raise AssertionError((keys, visible, at, got))

        try:
            shell = cursor(True)
            screen("NORMAL  Draft", "Offline", keys=["Enter"])
            cursor(False)
            # The draft is the third row from the bottom, inside the border.
            assert cursor(True, (1, 21), keys=["i"]) in ("", "bar")
            screen("INSERT  Draft")
            cursor(True, (4, 21), keys=["a", "界"])
            cursor(True, (2, 21), keys=["Left"])
            # The box grows upward, so its last line keeps the row.
            cursor(True, (1, 21), keys=["End", "M-Enter"])
            cursor(False, keys=["Escape"])
            screen("NORMAL  Draft", "a界")
            screen("Reader", keys=["C-k"])
            cursor(False)
            assert cursor(True, keys=["i"]) in ("", "bar")
            # Repaint everything around an unmoved caret.
            run("resize-window", "-t", pane, "-x", "90", "-y", "26")
            cursor(True, (1, 23))
            screen("left 0", keys=["C-c"])
            assert cursor(True) == shell
        finally:
            subprocess.run(tmux + ["kill-server"], env=env, capture_output=True, timeout=5)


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
        row = screen("Subjects", "Enter open · m menu · / search · c settings · n new here · N new elsewhere · q close",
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


def test_console_turn():
    """The block of a running console turn against the real daemon and a model
    that reports its reasoning slowly: it moves, its text rolls, the card of
    the turn follows in the same rows, and the terminal is quiet afterwards."""
    script = (ROOT / "tests/fixtures/interrupt.cjs").read_text()
    script = script.replace('text.startsWith("hold ")', '/(^|\\nCurrent request:\\n)hold /.test(text)')
    request = lambda home: f"hold the reports in {home}/project"
    thinks = lambda home: (request(home), "Step # compares both reports of the import. ")
    with daemon_pane("aeolus-work-", "codex", script,
                     {"architect": {"adapter": "codex"}, "timeoutMs": 40000}, thinks=thinks) as d:
        run, pane, screen, until = d["run"], d["pane"], d["screen"], d["until"]
        pid = run("display-message", "-p", "-t", pane, "#{pane_pid}")
        written = d["home"] / "written"

        def used():
            # Processor time of the main loop in milliseconds. It is far more
            # exact than clock ticks, and the load of the computer hardly counts.
            return int(Path(f"/proc/{pid}/schedstat").read_text().split()[0]) / 1e6

        def quiet(label, seconds=1.5):
            size, before = written.stat().st_size, used()
            time.sleep(seconds)
            assert written.stat().st_size == size, "drawn " + label
            cost = (used() - before) / seconds
            print(f"{label}: {cost:.1f} ms of processor time per second")
            return cost

        def frames(done, timeout=8):
            seen = []
            deadline = time.monotonic() + timeout
            while not (seen and done(seen)):
                assert time.monotonic() < deadline, seen[-1]
                text = run("capture-pane", "-p", "-t", pane).splitlines()
                if not seen or seen[-1] != text:
                    seen.append(text)
                time.sleep(0.01)
            return seen

        def head(frame):
            rows = [i for i, row in enumerate(frame)
                    if re.search("Console · [A-Z]|Architect-Codex .* · ", row)]
            assert len(rows) == 1, frame
            return rows[0]

        screen("Press i to type", "●")
        run("pipe-pane", "-t", pane, "-o", "exec cat >" + shlex.quote(str(written)))
        time.sleep(0.5)
        before = quiet("before a request")
        run("send-keys", "-t", pane, "-l", "i" + request(d["home"]))
        run("send-keys", "-t", pane, "Enter")
        # The first request loads the model client, which is no matter of the terminal.
        until(lambda _: any("Step " in turn.get("text", "") for turn in d["api"]("live")["turns"]),
              "reasoning of the model")
        screen("Console · ", "Step ")
        run("send-keys", "-t", pane, "Escape")
        screen("NORMAL")
        signs, steps = set(), set()
        for width in ("120", "80"):
            run("resize-window", "-x", width)
            # The terminal clears the pane for its new size. Begin with the
            # first whole frame, whose lines reach the new edge.
            frames(lambda seen: len(seen[-1]) == 30 and "Step " in "\n".join(seen[-1])
                   and seen[-1][1].endswith("╮") and len(seen[-1][1]) == int(width))
            spent, began = used(), time.monotonic()
            thinking = frames(lambda seen: time.monotonic() > began + 2.5)
            busy = (used() - spent) / (time.monotonic() - began)
            print(f"{width} columns: {busy:.1f} ms of processor time per second")
            [row] = {head(frame) for frame in thinking}
            for frame in thinking:
                assert "Console · Thinking" in frame[row] and re.search(r"\d+s │$", frame[row]), frame
                signs.add(frame[row].strip("│▎ ")[0])
                steps.update(map(int, re.findall(r"Step (\d+)", "".join(frame[row + 1:row + 3]))))
                # Nothing but the block moves. The status line can still
                # change after the request.
                assert frame[:row] + frame[row + 3:-1] == \
                    thinking[0][:row] + thinking[0][row + 3:-1], frame
            show(f"a console turn at {width} columns", "\n".join(thinking[-1]))
        assert len(signs) >= 6 and len(steps) >= 6, (signs, steps)
        assert signs <= set("⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"), signs

        d["answer"]()
        rest = frames(lambda seen: "Architect-Codex" in "\n".join(seen[-1]))
        until(lambda s: s["runs"] and s["runs"][0].get("activity", {}).get("current"), "held run")
        rest += frames(lambda seen: "git fetch" in "\n".join(seen[-1]))
        for frame in rest:
            assert head(frame) == row, frame
            assert not re.search("Dispatched|Step.*Architect-Codex", "\n".join(frame)), frame
            # The header counts the running project and the keys follow it.
            assert frame[1:row] + frame[row + 3:-1] == \
                thinking[0][1:row] + thinking[0][row + 3:-1], frame
        show("the card of the turn", "\n".join(rest[-1]))
        d["api"]("runs/" + d["api"]()["runs"][0]["id"] + "/cancel", confirm=True)
        until(lambda s: s["runs"][0]["status"] == "cancelled", "cancelled run")
        screen("Cancelled")
        time.sleep(0.6)
        after = quiet("after the turn")
        # A frame without a change writes nothing, but it still costs time.
        assert max(before, after) < busy / 3, (before, busy, after)


if __name__ == "__main__":
    test_inbox_visit()
    test_console_turn()
    test_stop_hints()
    test_settings_hints()
    test_rename()
    test_places()
    test_menu()
    test_caret()
    test_deletion()
    test_archive()
    test_daemon_routes()
    test_daemon_rename()
    test_daemon_places()
    test_handoff()
    test_attention()
    test_open_session()
    test_open_session("saved")
    test_open_session("mixed")
