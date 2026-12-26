"""Unpacks a public Docker Hub image into a folder, so its program can run without Docker.

Usage: image.py supabase/realtime:v2.190.20 <folder>
"""
import hashlib, json, pathlib, platform, shutil, subprocess, sys, tempfile, urllib.request
from concurrent.futures import ThreadPoolExecutor

name, tag = sys.argv[1].split(":")
root = pathlib.Path(sys.argv[2])
done = root.with_suffix(".image")  # written last; its presence is also what allows this script to replace the folder
if done.exists() and done.read_text() == sys.argv[1]:
    sys.exit()
arch = {"x86_64": "amd64", "aarch64": "arm64"}[platform.machine()]
token = json.load(urllib.request.urlopen(f"https://auth.docker.io/token?service=registry.docker.io&scope=repository:{name}:pull"))["token"]


def get(kind, ref):
    accept = ",".join(f"application/vnd.{t}+json" for t in ("oci.image.index.v1", "docker.distribution.manifest.list.v2", "oci.image.manifest.v1", "docker.distribution.manifest.v2"))
    return urllib.request.urlopen(urllib.request.Request(f"https://registry-1.docker.io/v2/{name}/{kind}/{ref}", headers={"Authorization": f"Bearer {token}", "Accept": accept}))


m = json.load(get("manifests", tag))
if "manifests" in m:
    m = json.load(get("manifests", next(x["digest"] for x in m["manifests"] if x["platform"]["architecture"] == arch and x["platform"]["os"] == "linux")))
config = json.load(get("blobs", m["config"]["digest"]))["config"]
print(f"{name}:{tag}, {sum(x['size'] for x in m['layers']) >> 20} MB", flush=True)
if root.exists():
    if not done.exists():
        raise SystemExit(f"{root} already exists and was not made by this script; move it away first")
    shutil.rmtree(root)
root.mkdir(parents=True)
done.write_text("unfinished")

with tempfile.TemporaryDirectory(dir=root.parent) as tmp:
    def fetch(layer):
        path, h = pathlib.Path(tmp) / layer["digest"][7:], hashlib.sha256()
        with get("blobs", layer["digest"]) as r, open(path, "wb") as f:
            while part := r.read(1 << 20):
                h.update(part)
                f.write(part)
        if h.hexdigest() != layer["digest"][7:]:
            raise SystemExit("A downloaded layer is damaged; run this again")
        return path
    with ThreadPoolExecutor(4) as pool:
        for path in pool.map(fetch, m["layers"]):
            names = subprocess.run(["tar", "tf", path], check=True, capture_output=True, text=True).stdout.split("\n")
            for n in names:  # a ".wh." entry deletes a file that an earlier layer added
                p = pathlib.PurePosixPath(n)
                if p.name.startswith(".wh.") and ".." not in p.parts:
                    old = root / p.parent / p.name[4:]
                    shutil.rmtree(old) if old.is_dir() and not old.is_symlink() else old.unlink(missing_ok=True)
            subprocess.run(["tar", "xf", path, "-C", root, "--no-same-owner", "--exclude", ".wh.*", "--exclude", "dev/*"], check=True)
(root.with_suffix(".json")).write_text(json.dumps(config))
done.write_text(sys.argv[1])
