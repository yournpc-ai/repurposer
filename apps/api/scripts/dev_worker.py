"""Development-only file watcher for the background worker.

Watches only worker-relevant Python source files (ignoring prompts, HTTP routers,
non-Python assets, and bytecode caches) and requests a graceful SIGUSR1 drain so
in-flight 60fps `/prepare-export` renders finish cleanly instead of aborting mid-run.
"""

import signal
import subprocess
import sys
from pathlib import Path
from threading import Event

from watchfiles import Change, DefaultFilter, watch

API_ROOT = Path(__file__).resolve().parent.parent
APP_ROOT = API_ROOT / "app"

# Subtrees owned exclusively by HTTP/prompt surfaces that do not affect background
# export/media worker execution; editing them must never interrupt a long 60fps render.
_IGNORED_APP_SUBDIRS = ("prompts", "routers", "skills")


class WorkerPythonFilter(DefaultFilter):
    """Watch only `.py` files under worker-relevant `apps/api/app` packages."""

    def __call__(self, change: Change, path: str) -> bool:
        if not super().__call__(change, path):
            return False
        p = Path(path)
        if p.suffix != ".py":
            return False
        try:
            rel = p.relative_to(APP_ROOT)
        except ValueError:
            return False
        if rel.parts and rel.parts[0] in _IGNORED_APP_SUBDIRS:
            return False
        return True


def start_worker() -> subprocess.Popen:
    return subprocess.Popen([sys.executable, "-m", "app.worker"], cwd=API_ROOT)


def stop_worker(worker: subprocess.Popen, *, graceful_drain: bool = False) -> None:
    if worker.poll() is not None:
        return
    if graceful_drain and hasattr(signal, "SIGUSR1"):
        # Ask the worker to stop claiming new jobs and wait for active 60fps exports to drain.
        worker.send_signal(signal.SIGUSR1)
        try:
            worker.wait()
            return
        except KeyboardInterrupt:
            pass
    worker.send_signal(signal.SIGINT)
    try:
        worker.wait(timeout=5)
    except subprocess.TimeoutExpired:
        worker.kill()
        worker.wait()


def main() -> int:
    stopping = Event()

    def request_stop(signum, frame):
        stopping.set()

    signal.signal(signal.SIGTERM, request_stop)
    signal.signal(signal.SIGINT, request_stop)
    worker = start_worker()
    worker_filter = WorkerPythonFilter()
    try:
        for changes in watch(
            APP_ROOT,
            watch_filter=worker_filter,
            stop_event=stopping,
            rust_timeout=500,
            yield_on_timeout=True,
        ):
            status = worker.poll()
            if status is not None:
                return status
            if changes and not stopping.is_set():
                changed_rel = sorted(
                    {
                        str(Path(p).relative_to(API_ROOT))
                        for _, p in changes
                    }
                )
                print(
                    f"[worker reload] worker files changed ({', '.join(changed_rel[:5])}); "
                    "draining active jobs before restart",
                    flush=True,
                )
                stop_worker(worker, graceful_drain=True)
                if not stopping.is_set():
                    worker = start_worker()
    finally:
        stop_worker(worker, graceful_drain=False)
    return 0


if __name__ == "__main__":
    sys.exit(main())
