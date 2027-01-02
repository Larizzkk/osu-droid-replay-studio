#!/usr/bin/env python3
"""Auto-update DroidRender (Shenac10/Droid-Render) for the render hub and bots.

Runs on the render hub VM through the droid-render-update.timer systemd timer
(and can be started by hand as opc):

  1. Checks the latest commit on Shenac10/Droid-Render main.
  2. When it changed, downloads the source tarball, runs npm ci and npm run build.
  3. Swaps /home/opc/droid-render/dist (served to local bots by droid-render-web
     on 127.0.0.1:3100), keeping the previous build as a backup.
  4. Rebuilds /home/opc/render-hub/bundle/droid-dist.tar.gz and
     worker-bundle.tar.gz. Workers download that bundle from the hub, so every
     new worker (InstaBox and GitHub Actions) starts with the fresh DroidRender.
  5. Pushes the new bundle to the InstaBox DC worker when the hub is idle and
     restarts its render-worker service.

The script keeps the current dist and bundles untouched when the build fails.
Environment overrides: DROID_RENDER_DIR, RENDER_HUB_DIR, RENDER_HUB_URL,
INSTABOX_KEY_FILE, INSTABOX_MACHINE, NODE_BIN_DIR, DROID_RENDER_REPO,
DROID_RENDER_BRANCH, GITHUB_TOKEN.
"""

from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tarfile
import time
import urllib.error
import urllib.request
import uuid
import warnings
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

REPO = os.environ.get("DROID_RENDER_REPO", "Shenac10/Droid-Render")
BRANCH = os.environ.get("DROID_RENDER_BRANCH", "main")

DROID_DIR = Path(os.environ.get("DROID_RENDER_DIR", "/home/opc/droid-render"))
DIST_DIR = DROID_DIR / "dist"
BUILD_DIR = DROID_DIR / "build"
STATE_FILE = DROID_DIR / "state.json"
LOCK_FILE = DROID_DIR / ".update.lock"

HUB_DIR = Path(os.environ.get("RENDER_HUB_DIR", "/home/opc/render-hub"))
BUNDLE_DIR = HUB_DIR / "bundle"
WORKER_PY = HUB_DIR / "worker.py"
HUB_URL = os.environ.get("RENDER_HUB_URL", "https://replay.148.116.66.138.nip.io/render-hub").rstrip("/")

INSTABOX_API = "https://api.instabox.sh"
INSTABOX_KEY_FILE = Path(os.environ.get("INSTABOX_KEY_FILE", str(HUB_DIR / "instabox.key")))
INSTABOX_MACHINE = os.environ.get("INSTABOX_MACHINE", "m_agrm4nrc26buuwjkd4lbfqgtue")
REMOTE_DIR = "/data/home/render-worker"

NODE_BIN_DIR = os.environ.get("NODE_BIN_DIR", "/home/opc/node/bin")
GITHUB_TOKEN = os.environ.get("GITHUB_TOKEN", "").strip()

USER_AGENT = "osu-droid-replay-studio-droidrender-updater/1.0"
KEEP_DIST_BACKUPS = 2


def log(message: str) -> None:
    print(time.strftime("%Y-%m-%d %H:%M:%S", time.gmtime()), message, flush=True)


def run(
    cmd: List[str],
    cwd: Optional[Path] = None,
    env: Optional[Dict[str, str]] = None,
    timeout: int = 600,
) -> subprocess.CompletedProcess:
    return subprocess.run(
        cmd,
        cwd=str(cwd) if cwd else None,
        env=env,
        capture_output=True,
        text=True,
        timeout=timeout,
    )


def http_json(url: str, headers: Optional[Dict[str, str]] = None, timeout: int = 30) -> Any:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, **(headers or {})})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read().decode("utf-8", "replace"))


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_state() -> Dict[str, Any]:
    try:
        data = json.loads(STATE_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_state(state: Dict[str, Any]) -> None:
    tmp = STATE_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(state, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    os.replace(str(tmp), str(STATE_FILE))


def latest_commit() -> Tuple[str, str]:
    headers = {"Accept": "application/vnd.github+json"}
    if GITHUB_TOKEN:
        headers["Authorization"] = "Bearer " + GITHUB_TOKEN
    data = http_json(
        "https://api.github.com/repos/{}/commits/{}".format(REPO, BRANCH),
        headers=headers,
    )
    sha = str(data.get("sha") or "").strip()
    if not sha:
        raise RuntimeError("GitHub API returned no commit sha")
    message = str((data.get("commit") or {}).get("message") or "").splitlines()[0].strip()
    return sha, message


def download_tarball(sha: str, dest: Path) -> None:
    url = "https://codeload.github.com/{}/tar.gz/{}".format(REPO, sha)
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=180) as response, dest.open("wb") as handle:
        shutil.copyfileobj(response, handle, length=1024 * 1024)


def extract_tarball(archive: Path, dest: Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    root = dest.resolve()
    with tarfile.open(str(archive), "r:gz") as tar:
        members = []
        for member in tar.getmembers():
            parts = member.name.split("/", 1)
            if len(parts) < 2 or not parts[1]:
                continue
            rel = parts[1]
            if rel.startswith("/") or ".." in rel.split("/"):
                continue
            member.name = rel
            members.append(member)
        # Members are already stripped of the top folder and path traversal.
        with warnings.catch_warnings():
            warnings.filterwarnings("ignore", message=".*tarfile extraction.*", category=RuntimeWarning)
            tar.extractall(path=str(root), members=members)


def build_droidrender(sha: str) -> Tuple[Path, str]:
    """Downloads and builds the commit; returns (dist dir, package version)."""
    if BUILD_DIR.exists():
        shutil.rmtree(str(BUILD_DIR), ignore_errors=True)
    BUILD_DIR.mkdir(parents=True, exist_ok=True)
    archive = BUILD_DIR / "source.tar.gz"
    src_dir = BUILD_DIR / "src"

    log("downloading {}@{}".format(REPO, sha[:12]))
    download_tarball(sha, archive)
    extract_tarball(archive, src_dir)
    archive.unlink(missing_ok=True)

    package_json = src_dir / "package.json"
    if not package_json.is_file():
        raise RuntimeError("package.json not found in DroidRender tarball")
    version = str(json.loads(package_json.read_text(encoding="utf-8")).get("version") or "unknown")

    env = dict(os.environ)
    env["PATH"] = "{}:/usr/local/bin:/usr/bin:/bin".format(NODE_BIN_DIR)
    env.setdefault("HOME", str(Path.home()))
    env["npm_config_update_notifier"] = "false"
    env["npm_config_fund"] = "false"
    env["npm_config_audit"] = "false"

    started = time.time()
    steps = [
        (["npm", "ci", "--no-audit", "--no-fund"], "npm ci", 900),
        (["npm", "run", "build"], "npm run build", 900),
    ]
    for cmd, label, timeout in steps:
        log("running {} (v{})".format(label, version))
        result = run(cmd, cwd=src_dir, env=env, timeout=timeout)
        if result.returncode != 0:
            tail = ((result.stdout or "") + "\n" + (result.stderr or "")).strip().splitlines()[-25:]
            raise RuntimeError("{} failed (exit {}):\n{}".format(label, result.returncode, "\n".join(tail)))
    log("build finished in {:.1f}s".format(time.time() - started))

    dist = src_dir / "dist"
    if not (dist / "index.html").is_file() or (dist / "index.html").stat().st_size < 1000:
        raise RuntimeError("DroidRender build produced no usable dist/index.html")
    assets = dist / "assets"
    if not assets.is_dir() or not any(p.suffix == ".js" for p in assets.iterdir()):
        raise RuntimeError("DroidRender build produced no dist/assets/*.js")
    return dist, version


def stage_bundles(dist_dir: Path, out_dir: Path) -> None:
    """Creates worker-bundle.tar.gz and droid-dist.tar.gz next to each other."""
    if not WORKER_PY.is_file():
        raise RuntimeError("worker.py not found at {}".format(WORKER_PY))
    stage = out_dir / "bundle-stage"
    if stage.exists():
        shutil.rmtree(str(stage), ignore_errors=True)
    stage.mkdir(parents=True)

    shutil.copy2(str(WORKER_PY), str(stage / "worker.py"))
    try:
        shutil.copytree(str(dist_dir), str(stage / "droid-dist"), copy_function=os.link)
    except OSError:
        if (stage / "droid-dist").exists():
            shutil.rmtree(str(stage / "droid-dist"), ignore_errors=True)
        shutil.copytree(str(dist_dir), str(stage / "droid-dist"))

    worker_bundle = out_dir / "worker-bundle.tar.gz"
    droid_bundle = out_dir / "droid-dist.tar.gz"
    for archive in (worker_bundle, droid_bundle):
        archive.unlink(missing_ok=True)

    result = run(["tar", "-czf", str(worker_bundle), "-C", str(stage), "."], timeout=300)
    if result.returncode != 0:
        raise RuntimeError("failed to create worker bundle: {}".format(result.stderr[:300]))
    result = run(["tar", "-czf", str(droid_bundle), "-C", str(dist_dir), "."], timeout=300)
    if result.returncode != 0:
        raise RuntimeError("failed to create droid-dist bundle: {}".format(result.stderr[:300]))

    with tarfile.open(str(worker_bundle), "r:gz") as tar:
        names = set(tar.getnames())
    for required in ("./worker.py", "./droid-dist/index.html"):
        if required not in names:
            raise RuntimeError("worker bundle is missing {}".format(required))
    with tarfile.open(str(droid_bundle), "r:gz") as tar:
        names = set(tar.getnames())
    if "./index.html" not in names:
        raise RuntimeError("droid-dist bundle is missing ./index.html")


def prune_backups(keep: int = KEEP_DIST_BACKUPS) -> None:
    backups = sorted(DROID_DIR.glob("dist.bak-*"), key=lambda p: p.stat().st_mtime, reverse=True)
    for old in backups[keep:]:
        shutil.rmtree(str(old), ignore_errors=True)
        log("removed old backup {}".format(old.name))


def publish(staged_dir: Path) -> str:
    """Swaps dist and bundles atomically enough: old files stay on any failure."""
    bundle_stage = staged_dir / "publish-bundles"
    if bundle_stage.exists():
        shutil.rmtree(str(bundle_stage), ignore_errors=True)
    bundle_stage.mkdir(parents=True)
    stage_bundles(staged_dir / "dist", bundle_stage)

    BUNDLE_DIR.mkdir(parents=True, exist_ok=True)
    backup = DROID_DIR / ("dist.bak-" + time.strftime("%Y%m%d-%H%M%S", time.gmtime()))
    if DIST_DIR.exists():
        if backup.exists():
            shutil.rmtree(str(backup), ignore_errors=True)
        shutil.move(str(DIST_DIR), str(backup))
    try:
        if DIST_DIR.exists():
            shutil.rmtree(str(DIST_DIR))
        shutil.copytree(
            str(staged_dir / "dist"),
            str(DIST_DIR),
            copy_function=os.link,
        )
    except OSError:
        if DIST_DIR.exists():
            shutil.rmtree(str(DIST_DIR), ignore_errors=True)
        shutil.copytree(str(staged_dir / "dist"), str(DIST_DIR))
    except Exception:
        if not DIST_DIR.exists() and backup.exists():
            shutil.move(str(backup), str(DIST_DIR))
        raise

    os.replace(str(bundle_stage / "worker-bundle.tar.gz"), str(BUNDLE_DIR / "worker-bundle.tar.gz"))
    os.replace(str(bundle_stage / "droid-dist.tar.gz"), str(BUNDLE_DIR / "droid-dist.tar.gz"))
    tmp_worker = BUNDLE_DIR / "worker.py.tmp"
    shutil.copy2(str(WORKER_PY), str(tmp_worker))
    os.replace(str(tmp_worker), str(BUNDLE_DIR / "worker.py"))
    prune_backups()
    shutil.rmtree(str(bundle_stage), ignore_errors=True)
    log("published new dist and hub bundles (backup: {})".format(backup.name if backup.exists() else "none"))
    return backup.name if backup.exists() else ""


def rebuild_bundles_only() -> None:
    """Rebuilds hub bundles from the current dist (for example after worker.py changed)."""
    if not (DIST_DIR / "index.html").is_file():
        raise RuntimeError("no existing dist to bundle")
    tmp = BUILD_DIR / "bundles-only"
    if tmp.exists():
        shutil.rmtree(str(tmp), ignore_errors=True)
    tmp.mkdir(parents=True)
    stage_bundles(DIST_DIR, tmp)
    BUNDLE_DIR.mkdir(parents=True, exist_ok=True)
    for name in ("worker-bundle.tar.gz", "droid-dist.tar.gz"):
        os.replace(str(tmp / name), str(BUNDLE_DIR / name))
    tmp_worker = BUNDLE_DIR / "worker.py.tmp"
    shutil.copy2(str(WORKER_PY), str(tmp_worker))
    os.replace(str(tmp_worker), str(BUNDLE_DIR / "worker.py"))
    shutil.rmtree(str(tmp), ignore_errors=True)
    log("rebuilt hub bundles from the current dist")


def hub_busy() -> bool:
    try:
        health = http_json(HUB_URL + "/health", timeout=15)
    except Exception as exc:
        log("hub health check failed: {}".format(exc))
        return True
    jobs = health.get("jobs") or {}
    if isinstance(jobs, dict):
        for value in jobs.values():
            if isinstance(value, (int, float)) and value > 0:
                return True
            if isinstance(value, list) and value:
                return True
    elif isinstance(jobs, (int, float)) and jobs > 0:
        return True
    return False


def hub_workers() -> List[str]:
    try:
        health = http_json(HUB_URL + "/health", timeout=15)
    except Exception:
        return []
    workers = health.get("workers") or {}
    return sorted(workers.keys()) if isinstance(workers, dict) else []


def instabox_exec(cmd: str, timeout: int = 60) -> Tuple[str, str]:
    key = INSTABOX_KEY_FILE.read_text(encoding="utf-8").strip()
    payload = json.dumps({"cmd": cmd, "timeoutSeconds": timeout}).encode("utf-8")
    request = urllib.request.Request(
        "{}/v1/machines/{}/exec".format(INSTABOX_API, INSTABOX_MACHINE),
        data=payload,
        headers={
            "X-API-Key": key,
            "Content-Type": "application/json",
            "Idempotency-Key": str(uuid.uuid4()),
        },
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=timeout + 30) as response:
        data = json.loads(response.read().decode("utf-8", "replace"))
    stdout = str(data.get("stdout") or "")
    stderr = str(data.get("stderr") or "")
    for key_name in ("exitCode", "exit_code", "code"):
        if key_name in data and data[key_name] not in (None, 0):
            raise RuntimeError("instabox exec failed ({}): {}".format(data[key_name], (stderr or stdout)[:300]))
    return stdout, stderr


def remote_bundle_sha() -> str:
    stdout, _ = instabox_exec("cat {}/.bundle-sha 2>/dev/null || true".format(REMOTE_DIR), timeout=30)
    return stdout.strip()


REMOTE_UPDATE_CMD = r"""set -e
cd {remote_dir}
/usr/bin/python3 - <<'PY'
import hashlib, json, urllib.request
cfg = json.load(open("config.json"))
url = str(cfg["hub_url"]).rstrip("/") + "/bundle/worker-bundle.tar.gz"
req = urllib.request.Request(url, headers={{"Authorization": "Bearer " + str(cfg["hub_token"])}})
data = urllib.request.urlopen(req, timeout=240).read()
open("/tmp/worker-bundle.tar.gz", "wb").write(data)
open("/tmp/worker-bundle.sha", "w").write(hashlib.sha256(data).hexdigest())
print("downloaded", len(data), hashlib.sha256(data).hexdigest()[:12])
PY
rm -rf /tmp/render-worker-new
mkdir -p /tmp/render-worker-new
tar -xzf /tmp/worker-bundle.tar.gz -C /tmp/render-worker-new
test -f /tmp/render-worker-new/worker.py
test -d /tmp/render-worker-new/droid-dist
rm -rf droid-dist.bak-auto
if [ -d droid-dist ]; then mv droid-dist droid-dist.bak-auto; fi
cp -a /tmp/render-worker-new/droid-dist ./droid-dist
cp /tmp/render-worker-new/worker.py ./worker.py
cp /tmp/worker-bundle.sha ./.bundle-sha
rm -rf /tmp/render-worker-new /tmp/worker-bundle.tar.gz /tmp/worker-bundle.sha
sudo -n systemctl restart render-worker
sleep 2
systemctl is-active render-worker
""".format(remote_dir=REMOTE_DIR)


def sync_instabox(state: Dict[str, Any]) -> bool:
    """Pushes the current hub bundle to the InstaBox DC worker when it changed.

    The remote check is an exec call, and every InstaBox command counts as use
    on the free plan (it extends the run and blocks the idle pause). Remember
    the synced hash in state.json so repeated timer runs do not touch InstaBox
    at all unless a new bundle was published.
    """
    bundle = BUNDLE_DIR / "worker-bundle.tar.gz"
    if not bundle.is_file():
        log("no worker bundle to sync")
        return False
    local_sha = sha256_file(bundle)
    if state.get("instabox_bundle_sha256") == local_sha:
        log("InstaBox worker already has bundle {} (recorded)".format(local_sha[:12]))
        return True
    if hub_busy():
        log("hub has running jobs, InstaBox worker update postponed")
        return False
    try:
        current = remote_bundle_sha()
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            payload = json.loads(exc.read().decode("utf-8", "replace"))
            err = payload.get("error") if isinstance(payload, dict) else None
            if isinstance(err, dict):
                detail = "{} (retry at {})".format(err.get("code") or exc.code, err.get("retryAt") or "?")
        except Exception:
            pass
        if exc.code == 409:
            log("InstaBox worker is resting, bundle sync postponed: {}".format(detail or "machine cooldown"))
            return False
        log("cannot read InstaBox worker bundle marker: HTTP {} {}".format(exc.code, detail))
        return False
    except Exception as exc:
        log("cannot read InstaBox worker bundle marker: {}".format(exc))
        return False
    if current == local_sha:
        state["instabox_bundle_sha256"] = local_sha
        save_state(state)
        log("InstaBox worker already has bundle {}".format(local_sha[:12]))
        return True
    log("updating InstaBox worker bundle {} -> {}".format(current[:12] or "none", local_sha[:12]))
    try:
        stdout, stderr = instabox_exec(REMOTE_UPDATE_CMD, timeout=360)
    except Exception as exc:
        log("InstaBox worker update failed: {}".format(exc))
        return False
    state["instabox_bundle_sha256"] = local_sha
    save_state(state)
    for line in (stdout or "").strip().splitlines()[-5:]:
        log("instabox: {}".format(line.strip()))
    if stderr and stderr.strip():
        log("instabox stderr: {}".format(stderr.strip()[:300]))
    deadline = time.time() + 45
    while time.time() < deadline:
        workers = [name for name in hub_workers() if name.startswith("instabox-dc")]
        if workers:
            log("InstaBox workers online: {}".format(", ".join(workers)))
            return True
        time.sleep(3)
    log("InstaBox worker restart requested but it has not reconnected yet")
    return False


def main() -> int:
    parser = argparse.ArgumentParser(description="Auto-update DroidRender for the render hub and bots")
    parser.add_argument("--check", action="store_true", help="print the latest upstream commit and exit")
    parser.add_argument("--force", action="store_true", help="rebuild even when the commit did not change")
    parser.add_argument("--skip-workers", action="store_true", help="do not sync the InstaBox DC worker")
    args = parser.parse_args()

    if args.check:
        sha, message = latest_commit()
        print("{} {} {}".format(sha, message, load_state().get("commit") == sha and "(current)" or ""))
        return 0

    DROID_DIR.mkdir(parents=True, exist_ok=True)
    lock_handle = LOCK_FILE.open("w")
    try:
        fcntl.flock(lock_handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        log("another update is already running")
        return 0

    try:
        state = load_state()
        sha, message = latest_commit()
        log("upstream {}@{}: {}".format(REPO, sha[:12], message))

        dist_ok = (DIST_DIR / "index.html").is_file()
        bundles_ok = all(
            (BUNDLE_DIR / name).is_file() for name in ("worker-bundle.tar.gz", "droid-dist.tar.gz")
        )
        worker_sha = sha256_file(WORKER_PY) if WORKER_PY.is_file() else ""
        need_build = args.force or state.get("commit") != sha or not dist_ok or not bundles_ok
        need_bundles = need_build or state.get("worker_py_sha256") != worker_sha

        if need_build:
            fresh_dist, version = build_droidrender(sha)
            staged = BUILD_DIR / "publish"
            if staged.exists():
                shutil.rmtree(str(staged), ignore_errors=True)
            staged.mkdir(parents=True)
            shutil.copytree(str(fresh_dist), str(staged / "dist"))
            backup_name = publish(staged)
            state = {
                "commit": sha,
                "version": version,
                "message": message,
                "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "backup": backup_name,
                "worker_py_sha256": worker_sha,
            }
            state["dist_sha256"] = sha256_file(BUNDLE_DIR / "droid-dist.tar.gz")
            state["bundle_sha256"] = sha256_file(BUNDLE_DIR / "worker-bundle.tar.gz")
            save_state(state)
            log("DroidRender updated to v{} ({})".format(version, sha[:12]))
        elif need_bundles:
            rebuild_bundles_only()
            state["worker_py_sha256"] = worker_sha
            state["bundle_sha256"] = sha256_file(BUNDLE_DIR / "worker-bundle.tar.gz")
            save_state(state)
        else:
            log("DroidRender already up to date (v{})".format(state.get("version", "?")))

        if not args.skip_workers:
            sync_instabox(state)
        return 0
    except Exception as exc:
        log("update failed: {}".format(exc))
        return 1
    finally:
        shutil.rmtree(str(BUILD_DIR), ignore_errors=True)
        try:
            fcntl.flock(lock_handle.fileno(), fcntl.LOCK_UN)
        finally:
            lock_handle.close()


if __name__ == "__main__":
    sys.exit(main())
