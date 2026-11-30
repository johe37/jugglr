"""A stand-in for ssh in tests: the "host" is this machine.

It knows what jugglr-remote uses: a master (-M -N) on a control socket (-S), -O check, -O exit,
-O forward -L port:socket, and commands through the master. The master writes its pid next to
the control socket, so a test can kill it like a dropped connection.
"""

import os
import socket
import subprocess
import sys
import threading


def parse(argv):
    opts = {"M": False, "S": None, "O": None, "L": None}
    i = 0
    while i < len(argv):
        a = argv[i]
        if a in ("-M", "-N"):
            opts[a[1]] = True
        elif a in ("-S", "-O", "-L", "-o"):
            opts[a[1]] = argv[i + 1]
            i += 1
        else:
            return opts, argv[i], argv[i + 1:]
        i += 1
    sys.exit("fake ssh: no host")


def pipe(a, b):
    try:
        while data := a.recv(65536):
            b.sendall(data)
    except OSError:
        pass
    for s in (a, b):
        try:
            s.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass


def forward(port, path):
    srv = socket.create_server(("127.0.0.1", port))

    def accept():
        while True:
            conn, _ = srv.accept()
            up = socket.socket(socket.AF_UNIX)
            up.connect(path)
            threading.Thread(target=pipe, args=(conn, up), daemon=True).start()
            threading.Thread(target=pipe, args=(up, conn), daemon=True).start()

    threading.Thread(target=accept, daemon=True).start()


def master(control):
    srv = socket.socket(socket.AF_UNIX)
    srv.bind(control)
    srv.listen()
    with open(control + ".pid", "w") as f:
        f.write(str(os.getpid()))
    while True:
        conn, _ = srv.accept()
        cmd = conn.makefile().readline().split()
        reply = "ok"
        if cmd[0] == "forward":
            try:
                forward(int(cmd[1]), cmd[2])
            except OSError as e:
                reply = f"forward: {e}"
        conn.sendall((reply + "\n").encode())
        conn.close()
        if cmd[0] == "exit":
            os.unlink(control)
            os._exit(0)


def ask(control, line):
    try:
        s = socket.socket(socket.AF_UNIX)
        s.connect(control)
        s.sendall((line + "\n").encode())
        return s.makefile().readline().strip()
    except OSError as e:
        return f"Control socket connect({control}): {e}"


def main():
    opts, host, command = parse(sys.argv[1:])
    control = opts["S"]
    if opts["M"]:
        master(control)
    if opts["O"]:
        line = opts["O"]
        if line == "forward":
            port, path = opts["L"].split(":", 1)[1].split(":", 1)
            line = f"forward {port} {path}"
        reply = ask(control, line)
        if reply != "ok":
            sys.exit(reply)
        return
    if ask(control, "check") != "ok":
        sys.exit("fake ssh: no master")
    sys.exit(subprocess.call(" ".join(command), shell=True, executable=os.environ.get("SHELL", "/bin/sh")))


main()
