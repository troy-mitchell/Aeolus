"""Linux PTY smoke test. Run after cargo build --locked --offline."""

import base64
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import pty
import re
import select
import shutil
import signal
import socket
import sqlite3
import uuid
import subprocess
import sys
import tempfile
import termios
import threading
import time

ROOT = Path(__file__).resolve().parents[2]
NODE = shutil.which("node")
ANSI = re.compile(rb"\x1b\[[0-9;?]* ?[a-zA-Z]")
BIN = ROOT / "tui/target/debug/aeolus-tui"

# One receipt and result from a local CLI stub. No network or user config.
STUB = """
import json, sys
msg = json.loads(sys.stdin.readline())
if "request" in msg:
    for _ in range(2):
        limits = dict(five_hour=dict(utilization=58), seven_day=dict(utilization=46),
                      extra_usage=dict(is_enabled=False, credits_can_pay="no"))
        print(json.dumps(dict(type="control_response", response=dict(
            request_id=msg["request_id"], subtype="success",
            response=dict(rate_limits_available=True, rate_limits=limits)))), flush=True)
        if msg["request"]["subtype"] == "get_usage":
            sys.exit(0)
        msg = json.loads(sys.stdin.readline())
uid = msg["uuid"]
print(json.dumps(dict(type="result", result="**fixture-result**", user_message_uuids=[uid])))
print(json.dumps(dict(type="command_lifecycle", state="completed", command_uuid=uid)))
"""


CODEX = (ROOT / "tests/fixtures/codex.cjs").read_text()


def disconnected(home):
    # Direct invocation without a daemon must still allow a clean exit.
    env = dict(HOME=str(home), PATH=str(home), TERM="xterm-256color")
    master, slave = pty.openpty()
    termios.tcsetwinsize(slave, (24, 80))
    ui = subprocess.Popen([BIN], env=env, stdin=slave, stdout=slave, stderr=slave)
    try:
        output = b""
        deadline = time.monotonic() + 5
        while b"Offline" not in ANSI.sub(b"", output):
            assert time.monotonic() < deadline
            if select.select([master], [], [], 0.1)[0]:
                output += os.read(master, 65536)
        os.write(master, b"\x03")
        assert ui.wait(timeout=4) == 0
    finally:
        if ui.poll() is None:
            ui.kill()
            ui.wait(timeout=4)
        os.close(master)
        os.close(slave)


def output_disconnect(home):
    # Keep input open so the next redraw observes the lost terminal.
    env = dict(HOME=str(home), PATH=str(home), TERM="xterm-256color")
    keys, stdin = pty.openpty()
    display, stdout = pty.openpty()
    for fd in (stdin, stdout):
        termios.tcsetwinsize(fd, (24, 80))
    ui = subprocess.Popen([BIN], env=env, stdin=stdin, stdout=stdout, stderr=subprocess.PIPE)
    try:
        output = b""
        deadline = time.monotonic() + 5
        while b"Offline" not in ANSI.sub(b"", output):
            assert time.monotonic() < deadline
            if select.select([display], [], [], 0.1)[0]:
                output += os.read(display, 65536)
        os.close(display)
        display = None
        os.write(keys, b"i")
        assert ui.wait(timeout=4) == 1
        assert b"Error:" in ui.stderr.read()
    finally:
        if ui.poll() is None:
            ui.kill()
            ui.wait(timeout=4)
        ui.stderr.close()
        for fd in (keys, stdin, display, stdout):
            if fd is not None:
                os.close(fd)


def caret(home, term, leave):
    """INSERT shows the terminal's own cursor as a bar. Every other mode hides
    it, and leaving returns it in the shape the user had."""
    env = dict(HOME=str(home), PATH=str(home), TERM=term)
    master, slave = pty.openpty()
    termios.tcsetwinsize(slave, (24, 80))
    ui = subprocess.Popen([BIN], env=env, stdin=slave, stdout=slave, stderr=slave)
    output = b""

    def read(timeout):
        nonlocal output
        ready = select.select([master], [], [], timeout)[0]
        if ready:
            output += os.read(master, 65536)
        return bool(ready)

    def visible():
        # The last switch wins, as in a terminal.
        return re.findall(rb"\x1b\[\?25([hl])", output)[-1:] == [b"h"]

    def shapes():
        return re.findall(rb"\x1b\[(\d) q", output)

    def press(keys, ready):
        nonlocal output
        output = b""
        os.write(master, keys)
        deadline = time.monotonic() + 5
        while not ready():
            assert time.monotonic() < deadline, (keys, output[-600:])
            read(0.1)
        # Take the rest of the frame before judging its last switch.
        while read(0.2):
            pass

    try:
        press(b"", lambda: b"Offline" in ANSI.sub(b"", output))
        assert not visible() and b"\x1b[?25l" in output and not shapes(), output
        press(b"i", lambda: b"\x1b[?25h" in output)
        # The draft is the third row from the bottom, next to the left border.
        assert re.search(rb"\x1b\[6 q\x1b\[22;2H\x1b\[\?25h", output), output
        assert visible() and shapes() == [b"6"], output
        press("a\u754c".encode(), lambda: b"\x1b[22;5H\x1b[?25h" in output)
        assert visible() and not shapes(), output
        press(b"\x1b[D", lambda: b"\x1b[?25h" in output)
        # Only the caret moved, so no cell is painted again.
        assert output.replace(b"\x1b[?2026h", b"").replace(b"\x1b[?2026l", b"") \
            == b"\x1b[22;3H\x1b[?25h", output
        press(b"\x1b", lambda: b"\x1b[?25l" in output)
        assert not visible() and not shapes(), output
        if leave == b"\x03":
            press(b"i", lambda: b"\x1b[?25h" in output)
            assert visible() and shapes() == [b"6"], output
        output = b""
        os.write(master, leave)
        assert ui.wait(timeout=4) == 0
        while read(0.2):
            pass
        assert b"\x1b[?1049l" in output, output
        assert visible() and shapes() == [b"0"], output
    finally:
        if ui.poll() is None:
            ui.kill()
            ui.wait(timeout=4)
        os.close(master)
        os.close(slave)


class AccountSite(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path == "/api/status":
            data = {"quota_display_type": "CNY", "quota_per_unit": 500000, "usd_exchange_rate": 7}
        elif self.headers.get("Authorization") != "Bearer fixture-only":
            return self.send_error(403)
        elif self.path == "/api/user/self":
            data = {"id": 1, "quota": 696429}
        elif self.path == "/api/subscription/self":
            data = dict(billing_preference="subscription_only", subscriptions=[
                dict(id=24, status="active", amount_used=142857, amount_total=357143,
                     next_reset_time=int(time.time()) + 3600, end_time=int(time.time()) + 172800),
                dict(id=25, status="active", amount_used=500000, amount_total=0),
                dict(id=28, status="active", amount_used=0, amount_total=0),
                # Integer quotas can convert to just below a whole display unit.
                dict(id=26, status="active", amount_used=0, amount_total=21428571),
                dict(id=27, status="active", amount_used=214285713, amount_total=214285714),
            ])
        else:
            return self.send_error(404)
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps(dict(success=True, data=data)).encode())


def smoke(home, tmux=False, codex=False, handoff=False, quota_wait=False, site=None):
    state = home / "state"
    project = home / "project A"
    project.mkdir()
    stub = home / ("codex" if codex else "claude")
    stub.write_text(f"#!{NODE if codex else sys.executable}\n" + (CODEX if codex else STUB))
    router = subprocess.Popen([NODE, ROOT / "tests/router-fixture.ts", "Local reply covered"],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    models = json.loads(router.stdout.readline())
    config = home / ".config/aeolus/config.json"
    config.parent.mkdir(parents=True, mode=0o700)
    architect = {"adapter": "codex" if codex else "claude", "autoHandoff": handoff}
    grouped = not (codex or handoff or tmux)
    if grouped:
        architect["enabled"] = ["claude", "codex", "agy"]
        reader = home / "codex"
        reader.write_text(f"#!{NODE}\n" + CODEX)
        reader.chmod(0o700)
        agy = home / "agy"
        agy.write_text(f"#!{sys.executable}\n" + """
import json, sys
assert sys.argv[1:] == ["usage", "--json"]
def group(prefix, short, weekly):
    return dict(buckets=[dict(id=prefix+"-"+w, window=w, remaining_fraction=n)
                         for w, n in [("5h", short), ("weekly", weekly)]])
groups = [group("gemini", .875, .77), group("3p", 0, .65)]
print(json.dumps(dict(status="SUCCESS", num_turns=0,
    command=dict(name="usage", data=dict(groups=groups)))))
""")
        agy.chmod(0o700)
    config.write_text(json.dumps({"models": models, "architect": architect}))
    if handoff:
        stub.write_text(f"#!{sys.executable}\n" + STUB.replace(
            'print(json.dumps(dict(type="result", result="**fixture-result**",',
            'print(json.dumps(dict(type="rate_limit_event", rate_limit_info=dict(status="rejected", errorCode="credits_required"))))\n'
            'print(json.dumps(dict(type="result", is_error=True, result="quota exhausted",'))
        target = home / "codex"
        target_code = CODEX.replace("ordinaryUsageAllowed: true", "ordinaryUsageAllowed: false") if quota_wait else CODEX
        target.write_text(f"#!{NODE}\n" + target_code)
        target.chmod(0o700)
    stub.chmod(0o700)
    env = dict(HOME=str(home), PATH=str(home), TERM="xterm-256color",
               AEOLUS_HOME=str(state), AEOLUS_SOCKET=str(state / "aeolusd.sock"))
    if codex:
        checker = config.parent / "balance"
        checker.write_text(f"#!{sys.executable}\n" + """
import json
from pathlib import Path
remaining = 7.24993 if Path.home().joinpath("fresh").exists() else 51.2468
print(json.dumps(dict(version=1, items=[
    dict(id="funds", name="Balance", type="balance", unit="USD", remaining=remaining),
    *[dict(id=f"line{i}", name="FINISH" if i == 34 else f"Row-{i}", type="credits", unit="calls", remaining=i) for i in range(35)]
])))
""")
        checker.chmod(0o700)
        credentials = config.parent / "credentials"
        credentials.mkdir(mode=0o700)
        token = credentials / "site.token"
        token.write_text("fixture-only")
        token.chmod(0o600)
        config.with_name("delegation.yaml").write_text(json.dumps({"accounts": {
            "plans": dict(provider="newapi", baseUrl=site, credential="site", userId=1),
            "sample": {"command": "./balance"}
        }, "budgets": {"daily": dict(account="sample", item="funds", strategy="fixed", limit=100)}}))
        stub.write_text(stub.read_text().replace(
            "usedPercent: 16", 'usedPercent: fs.existsSync("updated") ? 63 : 16'))
    if tmux:
        env["TMUX"] = "isolated"
        env["TMUX_PANE"] = "%42"
        # Exercise the subprocess boundary without touching a live tmux server.
        fake = home / "tmux"
        fake.write_text(f"#!{sys.executable}\n" + """
import os, sys
from pathlib import Path
if sys.argv[1:] == ["select-pane", "-t", "%42", "-R"]:
    sys.exit(0)
if sys.argv[1:] == ["select-pane", "-t", "%42", "-L"]:
    sys.exit("no neighbor")
assert sys.argv[1:] == ["load-buffer", "-w", "-"]
dest = Path(os.environ["HOME"]) / "copy"
if dest.exists():
    sys.exit(1)
dest.write_bytes(sys.stdin.buffer.read())
""")
        fake.chmod(0o700)
    master, slave = pty.openpty()
    termios.tcsetwinsize(slave, (28, 80))
    daemon = subprocess.Popen([NODE, ROOT / "src/daemon.ts"], env=env)
    ui = subprocess.Popen([BIN], env=env, stdin=slave, stdout=slave, stderr=slave)
    os.close(slave)

    def expect(text, *also, after=None):
        deadline = time.monotonic() + 10
        output = b""
        while True:
            frame = ANSI.sub(b"", output)
            if after:
                frame = frame.partition(after.encode())[2]
            if all(marker.encode() in frame for marker in (text, *also)):
                return frame
            if time.monotonic() > deadline:
                raise AssertionError((text, ANSI.sub(b"", output).decode(errors="replace")[-500:]))
            if select.select([master], [], [], 0.1)[0]:
                output += os.read(master, 65536)

    def send(keys):
        os.write(master, keys.encode())

    def expect_whole(*markers):
        """Expect words on a screen that is painted as a whole. Usually only the
        cells that change are painted, and a word lacks each letter that stood
        in its place before. Another height paints all cells but the blank ones."""
        deadline = time.monotonic() + 10
        while True:
            rows, columns = termios.tcgetwinsize(master)
            termios.tcsetwinsize(master, (57 - rows, columns))  # 28 or 29
            send("\x1b[I")  # A quiet terminal looks at its size after an event.
            output, end = b"", time.monotonic() + 1
            while time.monotonic() < end:
                if select.select([master], [], [], 0.1)[0]:
                    output += os.read(master, 65536)
                    frame = b"".join(ANSI.sub(b"", output).split())
                    if all(b"".join(m.encode().split()) in frame for m in markers):
                        return
            assert time.monotonic() < deadline, (markers, ANSI.sub(b"", output)[-500:])

    try:
        expect("Press i to type", "●")
        if not tmux:
            send("\x1b[200~crash-draft\x1b[201~")
            expect("crash-draft")
            ui.kill()
            ui.wait(timeout=4)
            os.close(master)
            master, slave = pty.openpty()
            termios.tcsetwinsize(slave, (28, 80))
            ui = subprocess.Popen([BIN], env=env, stdin=slave, stdout=slave, stderr=slave)
            os.close(slave)
            expect("crash-draft", "●")
            send("dd")
        send("\x0c")
        if tmux:
            send("\x08")
            expect("no neighbor")
            send("\x1b[200~saved-draft\x1b[201~")
            expect("saved-draft")
            send("\x0byy")
            expect("Sent to clipboard")
            assert (home / "copy").read_text() == "Press i to type or Space for shortcuts."
            send("yy")
            expect("Clipboard write failed")
            send("\x0a\x0a!")
            expect("!")
            send("\x03")
            assert ui.wait(timeout=4) == 0
            return
        send("\x0b")  # Ctrl+K from NORMAL
        expect("der")  # The terminal may reuse the a in Draft.
        send("yy")
        payload = base64.b64encode("Press i to type or Space for shortcuts.".encode()).decode()
        expect(f"\x1b]52;c;{payload}\x07")
        send("v")
        expect("VISU")  # NORMAL and VISUAL share the unchanged AL suffix.
        send("lly")
        expect("\x1b]52;c;" + base64.b64encode("Pre".encode()).decode() + "\x07")
        send("jj\x1b[Byy")  # Repeated j and Down keep the same line selected.
        expect(f"\x1b]52;c;{payload}\x07")
        send("\x0a")  # Ctrl+J, distinct from Enter (CR).
        expect("ft")
        if not codex and not handoff:
            send("iOffer targets\r")
            expect("Which targets?")
            send(" n\r")
            expect("Space toggle")
            send(" j \r")
            expect("No matching subjects")
            snap = json.loads(subprocess.check_output(
                [NODE, ROOT / "bin/aeolus", "status"], env=env))
            assert not snap["inbox"]
            assert snap["exchanges"][-1]["text"] == "Core\nTerminal"
            # A real focus event can arrive while the terminal still draws
            # new messages. Check the durable ID before returning focus.
            send("\x1b[OiLocal reply covered\r")
            expect("Thinking")
            router.stdin.write(b"release\n")
            router.stdin.flush()
            expect("Console response covered")
            def console_status():
                return json.loads(subprocess.check_output(
                    [NODE, ROOT / "bin/aeolus", "status"], env=env))
            covered = console_status()
            assert len(covered["inbox"]) == 1
            item = covered["inbox"][0]
            assert item["kind"] == "unread"
            assert item["source"] == covered["exchanges"][-1]["id"]
            send("\x1b[I")
            deadline = time.monotonic() + 5
            while console_status()["inbox"]:
                assert time.monotonic() < deadline, "foreground reply stayed unread"
        request = 'Review "~/project A" using https://review.example/c/sample/+/41/2'
        # The reply has to stay unread until the Inbox shows it. In a focused
        # terminal it counts as read once it was in view for 300 ms.
        send("\x1b[Oi" + request + "\r")
        if quota_wait:
            expect("Waiting for architect quota")
            send("\x0b\r")
            expect("Waiting for quota")
            send("\r")
            expect("Next quota check")
            send("ikeep-me\r")
            expect("Draft kept")
            send("\x1b")
            expect("NORMAL")
            send("X")
            expect("Stopping")
            snap = json.loads(subprocess.check_output(
                [NODE, ROOT / "bin/aeolus", "status"], env=env))
            assert snap["runs"][0]["status"] == "cancelled"
            assert not snap["inputs"]
            send("\x03")
            assert ui.wait(timeout=4) == 0
            return
        expect("fixture-result")
        # A sent message must not come back into the draft.
        send("u")
        expect("Nothing to undo")
        send(" n")
        expect("Unread", "fixture-result")
        snap = json.loads(subprocess.check_output(
            [NODE, ROOT / "bin/aeolus", "status"], env=env))
        assert len(snap["inbox"]) == 1
        send("\x1b[I\r")
        expect("Directory")
        for _ in range(30):
            snap = json.loads(subprocess.check_output(
                [NODE, ROOT / "bin/aeolus", "status"], env=env))
            if not snap["inbox"]:
                break
            time.sleep(0.05)
        assert not snap["inbox"]
        # A key that arrives together with Esc would read as Alt. The heading
        # of the console shows that the preview has closed.
        send("\x1b")
        expect("Inspect project · Architect")
        send("\x0b\r")
        expect("Directory")
        if grouped:
            send(" u")
            expect("Claude", "Usage credits", "disabled", "Codex", "84%", "Gemini", "87.5%", "77%", "GPT", "exhausted", "65%", "42%", "54%")
            send("\x1b")
            expect("Enter to expand")
        if codex:
            termios.tcsetwinsize(master, (34, 80))
            send(" u")
            usage = expect("Architects", "84%", "Executor accounts", "Subscriptions only",
                           "Subscription #24", "9.75 CNY", "3/5 CNY", "expires in", "Unlimited",
                           "7 used", "display only", "300/300 CNY", "0/3000 CNY", "51.25 USD",
                           "Budget daily", "51.25/100 USD", "51.2%", "j/k select")
            accounts = usage.split(b"Executor accounts", 1)[1]
            assert b"Subscription #28" not in accounts
            assert not re.search(rb"(plans|sample)\s+current\b", accounts)
            send("G")
            expect("sample", "FINISH")
            termios.tcsetwinsize(master, (29, 47))
            send("g")
            expect("51.25")
            termios.tcsetwinsize(master, (34, 80))
            (home / "fresh").touch()
            (state / "updated").touch()
            send("\x1b")
            expect("Preview")
            send(" u")
            expect("84%", "51.25 USD", "Esc close")
            send("jr")  # Select Codex. The executor account stays cached.
            # A number alone can match the preceding redraw. Wait for the
            # manual refresh and the return of the enabled footer as well.
            # "Refreshing" replaces an age such as "5s ago", which has letters
            # in common with its beginning. They are not painted again.
            expect("37", "selected", after="hing")
            send("R")
            expect("7.25")
            termios.tcsetwinsize(master, (28, 80))
            send("\x1b")
            expect("Preview")
        daemon.terminate()
        daemon.wait(timeout=4)
        expect("Offline")
        send("ioffline-draft\r")
        expect("kept")
        daemon = subprocess.Popen([NODE, ROOT / "src/daemon.ts"], env=env)
        expect("●")
        send("\r")
        expect("fixture-result")
        snap = json.loads(subprocess.check_output(
            [NODE, ROOT / "bin/aeolus", "status"], env=env))
        assert snap["subjects"][0]["adapter"] == ("codex" if codex or handoff else "claude")
        if handoff:
            assert snap["runs"][0]["handoff"]["from"] == "claude"
            assert snap["runs"][0]["handoff"]["to"] == "codex"
            assert "handoff" not in snap["runs"][1]
        assert [s["cwd"] for s in snap["subjects"]] == [str(project)]
        assert [r["text"] for r in snap["runs"]] == [request, "offline-draft"]
        # The reply comes before the end of the turn. Until then j would go on
        # into the rows of its card.
        expect_whole(snap["runs"][1]["id"][:8] + " · Completed")
        send("\x0b")  # Ctrl+K, reader
        expect("der")  # The terminal may reuse the a in Draft.
        reply = base64.b64encode(b"fixture-result").decode()
        send("jj\x1b[Byy")
        expect(f"\x1b]52;c;{reply}\x07")
        send("p")
        expect("Directory")
        send("H")
        expect("Console")
        send(" ")
        expect("Space")
        time.sleep(1.3)  # Longer than the former one-second timeout.
        send("?f")
        expect("All")
        send("L")
        expect("fixture-result")
        send("jj\x1b[Byy")
        expect(f"\x1b]52;c;{reply}\x07")
        send("\x0a\x0a")  # Ctrl+J twice, draft then INSERT
        expect("INSERT")
        send("\x1b[200~draft-only\x1b[201~")
        expect("draft-only")
        send("\x1b")
        expect("NORMAL")
        send(" b")
        expect("current")
        send("d")
        expect("Console")
        send("\x0c\r")  # Reopen the task from the activity column.
        expect("draft-only")
        send("yy")
        expect(f"\x1b]52;c;{reply}\x07")
        if not codex and not handoff:
            subject = snap["subjects"][0]["id"]
            draft = state / "drafts" / f"draft-{subject}.json"
            assert draft.exists()
            send("pH f")
            expect("Console")

            def status(ready):
                deadline = time.monotonic() + 10
                output = bytearray()
                while True:
                    # Keep reading the PTY while polling durable state. A full
                    # output buffer otherwise stops the terminal reading keys.
                    if select.select([master], [], [], 0.05)[0]:
                        output.extend(os.read(master, 65536))
                    with socket.socket(socket.AF_UNIX) as client:
                        client.settimeout(4)
                        client.connect(env["AEOLUS_SOCKET"])
                        client.sendall(b"GET /v1/snapshot HTTP/1.0\r\n\r\n")
                        with client.makefile("rb") as body:
                            current = json.loads(body.read().split(b"\r\n\r\n", 1)[1])
                    if ready(current):
                        return current
                    assert time.monotonic() < deadline, (
                        current["exchanges"][-1], ANSI.sub(b"", output)[-500:])

            def ask(text):
                before = status(lambda _: True)["exchanges"][-1]["id"]
                send("\x0b\x0ai" + text + "\r")
                return status(lambda s: s["exchanges"][-1]["id"] != before
                              and s["exchanges"][-1]["text"] == text
                              and s["exchanges"][-1]["status"] == "done")

            def decision(text, key, workspace=False, exercise_ignore=False):
                pending = ask(text)
                notice = pending["inbox"][-1]
                if workspace:
                    assert notice["kind"] == "question"
                    assert notice["form"]["choices"] == [str(project)]
                    assert pending["exchanges"][-1]["clarify"] == "project"
                else:
                    assert notice["kind"] == "confirmation"
                # Decisions sort ahead of unread replies. Move only within
                # their section and verify the addressed revision in the daemon.
                decisions = [i for i in pending["inbox"] if not i.get("muted")
                             and (i["kind"] in ("question", "confirmation")
                                  or i.get("requiresResolution"))]
                assert decisions == [notice], decisions
                # The daemon can settle before the terminal sees the new
                # notice. A previous "Confirm restore" in the transcript
                # also contains the header. Wait for this decision's text.
                preview = " ".join(notice["text"].split())[:16]
                send(" n")
                expect_whole("Inbox", "Question" if workspace else "Confirm", preview)
                # Reopen from the observed snapshot. A new decision must not
                # steal focus from an unread row that was already selected.
                send("q n")
                expect_whole("Inbox", "Question" if workspace else "Confirm", preview)
                send("\x0a\x0b")  # Ctrl+J then Ctrl+K return to the decision.
                if exercise_ignore:
                    send("i")
                    expect("Reminder ignored")
                    ignored = status(lambda s: any(n["id"] == notice["id"] and n.get("muted")
                                                   for n in s["inbox"]))
                    assert ignored["runs"] == pending["runs"]
                    assert ignored["subjects"] == pending["subjects"]
                    assert ignored["inputs"] == pending["inputs"]
                    assert ignored["entries"] == pending["entries"]
                    send("g")
                    expect("restore")
                    send("i")
                    expect("Reminder restored")
                    status(lambda s: notice in s["inbox"])
                    send("g")
                    expect("Question" if workspace else "Confirm")
                send("\r")
                expect("N decline" if workspace else "Y approve")
                if workspace and key == "\r":
                    send("\r")
                    expect("Choose with")
                    assert notice in status(lambda _: True)["inbox"]
                    send(" ")
                send(key)
                expect("Response accepted")

            # A path the router did not classify must offer the existing
            # workspace, including when its name contains a space.
            message = "Inspect /tmp/trace.log"
            count = len(status(lambda _: True)["runs"])
            decision(message, "N", workspace=True, exercise_ignore=True)
            declined = status(lambda s: not any(n["kind"] == "question" for n in s["inbox"]))
            assert len(declined["runs"]) == count
            decision(message, "\r", workspace=True)
            completed = status(lambda s: len(s["runs"]) > count
                               and s["runs"][-1]["status"] == "completed")
            assert len(completed["runs"]) == count + 1
            assert completed["runs"][-1]["subject"] == subject
            assert completed["runs"][-1]["text"] == message
            assert completed["exchanges"][-1]["kind"] == "dispatch"

            renamed = ask("Rename Inspect project to Compiler review")
            assert renamed["subjects"][0]["title"] == "Compiler review"
            assert renamed["subjects"][0]["id"] == subject
            decision("Archive Compiler review", "Y")
            status(lambda s: not s["subjects"])
            assert draft.exists()
            decision("Restore Compiler review", "Y")
            status(lambda s: s["subjects"] and s["subjects"][0]["id"] == subject)
            assert draft.exists()
            decision("Delete Compiler review", "N", exercise_ignore=True)
            assert len(status(lambda s: not any(n["kind"] == "confirmation"
                       for n in s["inbox"]))["subjects"]) == 1
            decision("Delete Compiler review", "Y")
            status(lambda s: not s["subjects"] and not s["runs"])
            assert not draft.exists()
        send("\x03")
        assert ui.wait(timeout=4) == 0
    finally:
        for p in (ui, daemon, router):
            if p.poll() is None:
                p.terminate()
                p.wait(timeout=4)
        os.close(master)


def send_modes(home, closed=False, proven=True):
    # Real terminal, daemon and detached worker with a local protocol fixture.
    adapter = "claude" if closed else "codex"
    prompt = "drain after receipt" if closed else "hold step"
    if not proven:
        prompt = "work after EOF"
    state = home / "state"
    project = home / "project"
    project.mkdir()
    config = home / "config/config.json"
    config.parent.mkdir(mode=0o700)
    config.write_text(json.dumps({
        "architect": {"adapter": adapter}, "timeoutMs": 40000,
        "models": {"fast": {"baseUrl": "http://127.0.0.1:1/v1", "model": "fixture"}},
    }))
    client = home / adapter
    fixture = "background.cjs" if closed else "interrupt.cjs"
    client.write_bytes((ROOT / "tests/fixtures" / fixture).read_bytes())
    client.chmod(0o700)
    path = str(state / "aeolusd.sock")
    env = dict(HOME=str(home), TERM="xterm-256color", AEOLUS_CONFIG=str(config),
               PATH=str(home) + ":" + os.environ["PATH"], AEOLUS_HOME=str(state), AEOLUS_SOCKET=path)
    daemon = subprocess.Popen([NODE, ROOT / "src/daemon.ts"], env=env)
    ui = master = None

    def api(route="snapshot", **data):
        body = json.dumps(dict(data, requestId=str(uuid.uuid4()))).encode() if data else b""
        method = "POST" if body else "GET"
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
            conn.settimeout(3)
            conn.connect(path)
            conn.sendall((f"{method} /v1/{route} HTTP/1.0\r\n"
                          f"Content-Length: {len(body)}\r\n\r\n").encode() + body)
            reply = conn.makefile("rb").read()
            result = json.loads(reply.split(b"\r\n\r\n", 1)[1])
            assert "error" not in result, result
            return result

    def until(check):
        current = {}
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            try:
                current = api()
                if check(current):
                    return current
            except (FileNotFoundError, ConnectionRefusedError):
                pass
            time.sleep(0.05)
        raise AssertionError(("Missing delivery transition", current.get("runs"), current.get("inputs")))

    def expect(*words, refusal=None):
        """Whether the words come, rather than the refusal."""
        deadline = time.monotonic() + 8
        output = b""
        while not all(w.encode() in ANSI.sub(b"", output) for w in words):
            if refusal and refusal.encode() in ANSI.sub(b"", output):
                return False
            assert time.monotonic() < deadline, (words, ANSI.sub(b"", output)[-900:])
            if select.select([master], [], [], 0.1)[0]:
                output += os.read(master, 65536)
        return True

    def open_project(check_console=False):
        nonlocal ui, master
        master, slave = pty.openpty()
        termios.tcsetwinsize(slave, (32, 112))
        ui = subprocess.Popen([BIN], env=env, stdin=slave, stdout=slave, stderr=slave)
        os.close(slave)
        expect("●")
        if check_console:
            os.write(master, b"iAC\x1b[D\x05\x18B")
            expect("INSERT")
            draft = state / "drafts/draft-main.json"
            until(lambda s: draft.exists() and json.loads(draft.read_text())["text"] == ["ABC"])
            os.write(master, b"\x1b")
            expect("NORMAL")
            # Every command updates the stored draft. One typing session
            # is one undo step.
            for keys, text in [(b"0x", "BC"), (b"ADE\x1b", "BCDE"), (b"0y$$x", "BCD"),
                               (b"uu", "BC"), (b"\x12", "BCDE"), (b"uu", "ABC")]:
                os.write(master, keys)
                until(lambda s: draft.exists() and json.loads(draft.read_text())["text"] == [text])
            # A project-only request is already on the console. The first
            # fold expands inline without opening a project or sending text.
            os.write(master, b"\x0b")
            expect("z fold/expand")
            os.write(master, b"ggz")
            expect("Last progress")
            os.write(master, b"z")
            expect("▸")
            assert not api()["inputs"]
        os.write(master, b" e")
        expect("Project")
        os.write(master, b"\r")
        # A project that changes under the selection asks for a new selection.
        # j keeps the last row selected.
        while not expect("Preview", prompt, refusal="Subject changed"):
            os.write(master, b"j\r")

    def quit_ui():
        nonlocal master
        os.write(master, b"\x03")
        assert ui.wait(timeout=4) == 0
        os.close(master)
        master = None

    try:
        until(lambda s: s["throughSeq"] == 0)
        subject = dict(id="example", title="Project", cwd=str(project), key=str(project),
                       adapter=adapter, session=str(uuid.uuid4()), turns=0, resume=False)
        db = sqlite3.connect(state / "state.sqlite")
        try:
            with db:
                db.execute("INSERT INTO subjects VALUES(?, ?)", ("example", json.dumps(subject)))
        finally:
            db.close()
        api("subjects/example/send", text=prompt)
        if not proven:
            # Work after EOF revoked the stop proof. Release the held message
            # from an empty draft with two presses.
            until(lambda s: s["runs"][0].get("canEndAndSend")
                  and not s["runs"][0].get("canStopAndSend"))
            open_project()
            live = until(lambda s: s["runs"][0].get("interimReply", {}).get("read"))
            address = live["runs"][0]["interimReply"]["readId"]
            assert not live["inbox"]
            os.write(master, b"icorrect this")
            expect("end turn & send")
            os.write(master, b"\x05")
            until(lambda s: s["inputs"] and s["inputs"][0]["status"] == "held")
            # The write receipt can precede the snapshot. Wait for the held
            # message's hint rather than the old draft's "& send" hint.
            os.write(master, b"i")
            expect("held")
            os.write(master, b"\x18")
            expect("Press Ctrl+X")
            assert not api()["runs"][0].get("endingForInput")
            os.write(master, b"\x18")
            end = until(lambda s: len(s["runs"]) == 2 and s["runs"][1]["status"] == "completed")
            assert [r["status"] for r in end["runs"]] == ["cancelled", "completed"]
            assert end["runs"][0]["issue"] == "interrupted"
            # A confirmed reply survives the ended turn exactly once.
            assert [e["text"] for e in end["entries"]].count("Started one more check") == 1
            assert any(e["id"] == address and e["text"] == "Started one more check"
                       for e in end["entries"])
            assert all(i["id"] != address for i in end["inbox"])
            frames = [json.loads(line) for line in (project / "frames").read_text().splitlines()]
            assert [e["text"].rpartition("\nCurrent request:\n")[2] for e in frames] == [
                prompt, "correct this"]
            assert len({e["session_id"] for e in frames}) == 1
            assert "--resume" in frames[1]["args"]
            quit_ui()
            return
        if closed:
            # The real client writer has closed. Verify both key paths and
            # ordering across the stop, original session resume and queue.
            until(lambda s: s["runs"][0].get("canStopAndSend"))
            open_project()
            os.write(master, b"iafter correction")
            expect("stop & send")
            os.write(master, b"\x05")
            until(lambda s: s["inputs"] and s["inputs"][0]["status"] == "held")
            os.write(master, b"icorrect this\x18")
            end = until(lambda s: len(s["runs"]) == 3 and s["runs"][2]["status"] == "completed")
            assert end["runs"][0]["issue"] == "interrupted"
            frames = [json.loads(line) for line in (project / "frames").read_text().splitlines()]
            assert [r["text"] for r in end["runs"]] == [prompt, "correct this", "after correction"]
            # A resume can prepend an interruption record if the daemon has
            # already recorded the stop. Check the exact request separately.
            assert [e["text"].rpartition("\nCurrent request:\n")[2] for e in frames] == [
                prompt, "correct this", "after correction"]
            assert len({e["session_id"] for e in frames}) == 1
            assert all("--resume" in e["args"] for e in frames[1:])
            quit_ui()
            return
        until(lambda s: s["runs"][0].get("activity", {}).get("current"))
        open_project(check_console=True)
        # A modal must consume both keys. Typing "p" should still be
        # captured by Help instead of pinning the preview.
        os.write(master, b" h")
        expect("Help", "Ctrl+X", "Ctrl+E")
        os.write(master, b"\x18\x05p")
        expect("Preview", prompt)
        assert not api()["inputs"]
        os.write(master, b"imake it short")
        expect("Ctrl+X", "Ctrl+E")
        os.write(master, b"\r")
        until(lambda s: s["inputs"] and s["inputs"][0]["status"] == "queued")
        expect("read after the current step")
        os.write(master, b"inext turn\x05")
        until(lambda s: len(s["inputs"]) == 2 and s["inputs"][1]["status"] == "held")
        quit_ui()
        assert len(api()["runs"]) == 1
        open_project()
        # The first client is gone. A second client can still interrupt this
        # step without dropping either the earlier append or the held turn.
        os.write(master, b"pireview now\x18")
        end = until(lambda s: len(s["runs"]) == 2 and s["runs"][1]["status"] == "completed")
        assert [i["mode"] for i in end["inputs"]] == ["step", "queue", "interrupt"]
        assert [i["status"] for i in end["inputs"]] == ["completed", "released", "completed"]
        frames = [json.loads(line) for line in (project / "frames").read_text().splitlines()]
        assert [e["text"] for e in frames if "text" in e] == [
            "hold step", "make it short\n\nreview now", "next turn"]
        quit_ui()
    finally:
        if ui and ui.poll() is None:
            ui.kill()
            ui.wait(timeout=4)
        if master is not None:
            os.close(master)
        try:
            for r in api()["runs"]:
                if r["status"] == "running":
                    api("runs/" + r["id"] + "/cancel", confirm=True)
            until(lambda s: all(r["status"] != "running" for r in s["runs"]))
        finally:
            daemon.terminate()
            daemon.wait(timeout=6)


def delegation_cards(home, quiet=False):
    # Drive the built TUI against a disposable Unix socket serving delegated
    # provenance and activity details across narrow and wide PTY widths.
    sock_path = home / ("quiet.sock" if quiet else "cards.sock")
    now_ms = int(time.time() * 1000)
    snapshot = {
        "throughSeq": 3,
        "quotaEnabled": False,
        "mainstage": True,
        "inbox": [],
        "exchanges": [],
        "inputs": [],
        "subjects": [{"id": "s1", "title": "Device check", "adapter": "claude", "cwd": str(home)}],
        "runs": [
            {"id": "older", "subject": "s1", "status": "completed", "started": now_ms - 1_500_000, "ended": now_ms - 500_000},
            {"id": "past", "subject": "s1", "parent": "older", "status": "failed", "executor": "old-builder",
             "started": now_ms - 1_450_000, "ended": now_ms - 550_000, "earlierVersion": True, "issue": "timeout"},
            {"id": "p1", "subject": "s1", "status": "completed", "attempt": "pa", "started": now_ms - 120_000, "ended": now_ms - 10_000,
             "activity": {"subagents": {"items": [
                 {"slot": 1, "role": "explore", "title": "Check ordering", "status": "completed", "tokens": 1407, "resumed": True},
                 {"slot": 2, "status": "unknown"},
                 {"slot": 3, "status": "unknown", "previousSession": True, "title": "Check inputs"},
             ]}}},
            {
                "id": "c1", "subject": "s1", "parent": "p1", "status": "completed", "attempt": "a1",
                "executor": "pi", "category": "verification",
                "executorTarget": {"platform": "primary", "model": "code", "modelId": "code-v1"},
                "started": now_ms - 110_000, "ended": now_ms - 20_000,
                "activity": {"completed": 2, "failed": 1, "retry": "recovered"},
                "supervision": {
                    "attempt": "a1",
                    "last": {"at": 1_893_459_600_000, "decision": "defer", "reason": "Waiting for sample"},
                },
                "result": "line\n" * 30 + "REPORT_MARKER",
            },
        ],
        "entries": [
            {"id": "old", "subject": "s1", "role": "You", "text": "Check earlier build", "run": "older", "at": now_ms - 1_500_000},
            {"id": "e1", "subject": "s1", "role": "You", "text": "Run device check", "run": "p1", "at": now_ms - 120_000},
            {"id": "e2", "subject": "s1", "role": "Delegated task", "kind": "assignment",
             "text": "task\n" * 30 + "ASSIGNMENT_MARKER", "run": "c1", "at": now_ms - 110_000},
            {"id": "e3", "subject": "s1", "role": "Execution result", "kind": "job_result",
             "text": "line\n" * 30 + "REPORT_MARKER", "run": "c1", "at": now_ms - 20_000},
            {"id": "e4", "subject": "s1", "role": "Architect", "text": "Summary complete.", "run": "p1", "at": now_ms - 10_000},
        ],
        "events": [],
    }
    if quiet:
        warning = {"id": "reminder", "subject": "s1", "attempt": "active",
                   "at": now_ms, "text": "Check for background work"}
        snapshot["runs"] = [{"id": "current", "subject": "s1", "status": "running",
                             "attempt": "active", "started": now_ms - 620_000,
                             "inputClosed": True, "quietReview": warning,
                             "activity": {"backgroundCommands": 1, "lastProgressAt": now_ms - 5_000}}]
        snapshot["entries"] = [{**warning, "kind": "status", "role": "Supervision", "run": "current"}]
    activity_payload = {
        "run": "c1",
        "attempt": "a1",
        "summary": {"completed": 2, "failed": 1, "retry": "recovered"},
        "retries": 1,
        "tail": [
            {"seq": 1, "at": now_ms - 90_000, "kind": "tool.ended", "label": "Editing file", "outcome": "succeeded"},
            {"seq": 2, "at": now_ms - 50_000, "kind": "tool.ended", "label": "Running command", "outcome": "failed"},
        ],
    }
    activity_hits = []
    viewed = threading.Event()
    refresh = threading.Event()
    fetched = threading.Event()
    stop = threading.Event()
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    srv.bind(str(sock_path))
    srv.listen(8)
    srv.settimeout(0.2)

    def serve():
        while not stop.is_set():
            try:
                conn, _ = srv.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            threading.Thread(target=handle, args=(conn,), daemon=True).start()

    def handle(conn):
        with conn:
            conn.settimeout(2)
            try:
                req = conn.recv(4096).decode("utf8", "ignore")
            except OSError:
                return
            first = req.splitlines()[0] if req else ""
            if "GET /v1/events/stream" in first:
                try:
                    conn.sendall(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n: connected\n\n")
                    while not stop.is_set():
                        if refresh.wait(0.1):
                            refresh.clear()
                            conn.sendall(b"id: 4\n\n")
                except OSError:
                    return
            elif "GET /v1/snapshot" in first:
                body = json.dumps(snapshot).encode()
                if snapshot["throughSeq"] == 4:
                    fetched.set()
                conn.sendall(f"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {len(body)}\r\nConnection: close\r\n\r\n".encode() + body)
            elif "POST /v1/inbox/reminder/read " in first:
                viewed.set()
                conn.sendall(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}")
            elif "GET /v1/runs/p1/activity" in first:
                body = json.dumps({"run": "p1", "attempt": "pa", "tail": [], "notes": [
                    {"seq": 1, "at": now_ms - 14_000, "kind": "child", "slot": 1, "status": "completed"},
                    {"seq": 2, "at": now_ms - 13_000, "kind": "summary", "text": "Review passed"},
                ]}).encode()
                conn.sendall(f"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {len(body)}\r\nConnection: close\r\n\r\n".encode() + body)
            elif "GET /v1/runs/c1/activity" in first:
                activity_hits.append(1)
                body = json.dumps(activity_payload).encode()
                conn.sendall(f"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {len(body)}\r\nConnection: close\r\n\r\n".encode() + body)
            else:
                body = b'{"error":"not found"}'
                conn.sendall(f"HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: {len(body)}\r\nConnection: close\r\n\r\n".encode() + body)

    server_thread = threading.Thread(target=serve, daemon=True)
    server_thread.start()
    env = dict(HOME=str(home), PATH=os.environ["PATH"], TERM="xterm-256color",
               AEOLUS_SOCKET=str(sock_path))
    master, slave = pty.openpty()
    termios.tcsetwinsize(slave, (28, 100))
    ui = subprocess.Popen([BIN], env=env, stdin=slave, stdout=slave, stderr=slave)
    os.close(slave)
    try:
        buf = bytearray()

        def expect(*words):
            deadline = time.monotonic() + 6
            while True:
                plain = ANSI.sub(b"", bytes(buf))
                if all(w.encode() in plain for w in words):
                    return plain
                assert time.monotonic() < deadline, (words, plain.decode(errors="replace")[-1600:])
                if select.select([master], [], [], 0.05)[0]:
                    buf.extend(os.read(master, 65536))

        def send(keys):
            buf.clear()
            os.write(master, keys.encode())

        expect("●")
        if quiet:
            send(" n")
            expect("Running 1", "Quiet · Background work", "Device check")
            assert not viewed.is_set()
            send("\r")
            expect("Check for background work", "Input closed", "Background commands 1")
            assert viewed.wait(timeout=3)
            send("GV")
            expect("VISU")
            # Capture the selected logical line and let the clock cross a second.
            buf.clear()
            termios.tcsetwinsize(master, (29, 102))
            ui.send_signal(signal.SIGWINCH)
            frame = expect("VISUAL LINE", "Last progress")
            selected = re.search(rb"Last progress \d+s ago", frame).group()
            snapshot["throughSeq"] = 4
            snapshot["runs"][0]["activity"]["latest"] = {
                "at": now_ms, "seq": 4, "kind": "progress", "text": "Fresh evidence"}
            refresh.set()
            assert fetched.wait(timeout=3)
            assert not select.select([master], [], [], 1.4)[0], "redraw during selection"
            send("0$")
            expect("o")
            buf.clear()
            termios.tcsetwinsize(master, (25, 94))
            ui.send_signal(signal.SIGWINCH)
            frame = expect("VISUAL LINE", selected.decode())
            assert b"Fresh evidence" not in frame
            send("y")
            frame = expect("Fresh evidence", "Sent to clipboard")
            copied = re.search(rb"\x1b]52;c;([^\x07]+)\x07", frame)
            assert copied and base64.b64decode(copied.group(1)).strip() == selected, frame
            # A real terminal sends Ctrl+V as one control character.
            send("gg0\x16")
            expect("VISU", "BLOCK")
            send("jlly")
            frame = expect("Sent to clipboard")
            copied = re.search(rb"\x1b]52;c;([^\x07]+)\x07", frame)
            assert copied and base64.b64decode(copied.group(1)) == b"Sup\nChe", frame
            send("\x03")
            assert ui.wait(timeout=4) == 0
            return
        send(" e")
        expect("Device check")
        send("\r")  # The newly opened tree already has focus.
        compact = expect("pi · primary/code · verification", "Summary complete.",
                         "Subagents 2", "Resumed", "Check ordering", "1407 tokens", "— tokens",
                         "Previous session · 1 unfinished", "#3 ○ Not resumed · Check inputs")
        assert b"ASSIGNMENT_MARKER" not in compact
        assert b"REPORT_MARKER" not in compact
        # Narrow preview keeps card readable.
        buf.clear()
        termios.tcsetwinsize(master, (24, 48))
        # openpty does not make the subprocess the foreground process group.
        ui.send_signal(signal.SIGWINCH)
        narrow = expect("Device check", "Completed", "Summary complete.", "Subagents 2",
                        "1407 tokens", "Previous session", "Not resumed")
        assert b"ASSIGNMENT_MARKER" not in narrow and b"REPORT_MARKER" not in narrow
        buf.clear()
        termios.tcsetwinsize(master, (28, 100))
        ui.send_signal(signal.SIGWINCH)
        expect("Device check", "Summary complete.")
        send("p")  # Pin tab
        send("G\r")
        details = expect("Subagent #1", "Reasoning summary", "Review passed")
        assert details.index(b"Subagent #1") < details.index(b"Review passed")
        send("\r")
        send(" f")  # Open Activity panel -> triggers GET /v1/runs/c1/activity
        expect("Activity", "Running command (failed)")
        assert activity_hits, "expected activity detail fetch"
        send(" f")  # Close Activity panel
        send("GKK\r")  # Pass the multi-line parent card and final reply to the job.
        expect("REPORT_MARKER", "Last inspection: defer")
        send("ggJ\r")  # Switch directly to the earlier job.
        expect("Executor old-builder")
        # The navigation keys produce several incremental frames. Check
        # order in a single repaint after the earlier job is expanded.
        buf.clear()
        termios.tcsetwinsize(master, (32, 104))
        ui.send_signal(signal.SIGWINCH)
        previous = expect("Check earlier build", "Executor old-builder",
                          "Recorded by an earlier version", "15-minute limit no longer applies", "Run device check")
        assert previous.index(b"Check earlier build") < previous.index(b"Executor old-builder")
        assert previous.index(b"15-minute limit no longer applies") < previous.index(b"Run device check")
        send("\x03")
        assert ui.wait(timeout=4) == 0
    finally:
        stop.set()
        srv.close()
        if ui.poll() is None:
            ui.kill()
            ui.wait(timeout=4)
        os.close(master)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="aeolus-send-", dir="/tmp") as temp:
        send_modes(Path(temp))
    with tempfile.TemporaryDirectory(prefix="aeolus-drain-", dir="/tmp") as temp:
        send_modes(Path(temp), closed=True)
    with tempfile.TemporaryDirectory(prefix="aeolus-end-", dir="/tmp") as temp:
        send_modes(Path(temp), closed=True, proven=False)
    with tempfile.TemporaryDirectory(prefix="aeolus-pty-", dir="/tmp") as temp:
        disconnected(Path(temp))
        output_disconnect(Path(temp))
        # vt100 takes the path without synchronized updates.
        for term in ("xterm-256color", "vt100"):
            for leave in (b"\x03", b"q"):  # From INSERT and from NORMAL.
                caret(Path(temp), term, leave)
        delegation_cards(Path(temp))
        delegation_cards(Path(temp), quiet=True)
        smoke(Path(temp))
    with tempfile.TemporaryDirectory(prefix="aeolus-pty-tmux-", dir="/tmp") as temp:
        smoke(Path(temp), tmux=True)
    with tempfile.TemporaryDirectory(prefix="aeolus-pty-codex-", dir="/tmp") as temp:
        with ThreadingHTTPServer(("127.0.0.1", 0), AccountSite) as site:
            thread = threading.Thread(target=site.serve_forever, daemon=True)
            thread.start()
            try:
                smoke(Path(temp), codex=True, site=f"http://127.0.0.1:{site.server_port}")
            finally:
                site.shutdown()
                thread.join(timeout=4)
    with tempfile.TemporaryDirectory(prefix="aeolus-pty-handoff-", dir="/tmp") as temp:
        smoke(Path(temp), handoff=True)
    with tempfile.TemporaryDirectory(prefix="aeolus-pty-quota-", dir="/tmp") as temp:
        smoke(Path(temp), handoff=True, quota_wait=True)
