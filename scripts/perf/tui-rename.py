"""Start an empty interactive claude in argv[1] with --session-id argv[2],
type `/rename argv[3]` once it is drawn, then quit. Prints only timings."""
import fcntl, os, pty, select, signal, struct, sys, termios, time
cwd, sid, name = sys.argv[1:4]
env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "AMUX_"))}
pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd)
    os.execvpe("claude", ["claude", "--model", "haiku", "--session-id", sid], env)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 50, 160, 0, 0))
start = time.time(); typed = False
while time.time() - start < 20:
    r, _, _ = select.select([fd], [], [], 0.3)
    if r:
        try: chunk = os.read(fd, 65536)
        except OSError: break
        if not chunk: break
        if b"\x1b[6n" in chunk: os.write(fd, b"\x1b[1;1R")
    if not typed and time.time() - start > 7:
        os.write(fd, f"/rename {name}".encode()); time.sleep(0.8); os.write(fd, b"\r"); typed = True
for _ in range(2):
    try: os.write(fd, b"\x03")
    except OSError: pass
    time.sleep(0.7)
try: os.kill(pid, signal.SIGTERM)
except ProcessLookupError: pass
try: os.waitpid(pid, 0)
except ChildProcessError: pass
print(f"ran {time.time()-start:.0f}s typed={typed}")
