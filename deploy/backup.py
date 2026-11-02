#!/usr/bin/env python3
"""Self-hosted application-data backup. Never exports auth credentials."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
from datetime import datetime, timezone
import uuid

TABLES = ("bar_state", "user_roles", "venues", "venue_members", "venue_requests")

def digest(path):
    h = hashlib.sha256()
    with open(path, "rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()

def query(sql):
    # Do not print subprocess stderr: infrastructure addresses may be sensitive.
    result = subprocess.run(["psql", "-X", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", sql],
                            check=True, capture_output=True, text=True)
    return json.loads(result.stdout)

def safe_object_path(root, name):
    relative = Path(name)
    if relative.is_absolute() or ".." in relative.parts or not relative.parts:
        raise ValueError("Unsafe image path")
    path = root / relative
    # Forbid symlinks at every level, including directories.
    if any(p.is_symlink() for p in [path, *path.parents]):
        raise ValueError("Symlinked image path")
    if not path.is_file() or not path.resolve().is_relative_to(root.resolve()):
        raise ValueError("Missing image object")
    return path

def verify_directory(root):
    manifest = json.loads((root / "manifest.json").read_text())
    if manifest.get("format") != 1 or not manifest.get("files"):
        raise ValueError("Unsupported or empty backup manifest")
    for name, expected in manifest["files"].items():
        path = safe_object_path(root, name)
        if digest(path) != expected:
            raise ValueError("Backup checksum mismatch")
    actual = {str(p.relative_to(root)) for p in root.rglob("*") if p.is_file()}
    if actual != set(manifest["files"]) | {"manifest.json"}:
        raise ValueError("Unexpected or missing archive files")
    return manifest

def verify_archive(archive):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        with tarfile.open(archive, "r:gz") as source:
            members = source.getmembers()
            names = [m.name for m in members]
            if len(names) != len(set(names)):
                raise ValueError("Duplicate archive entries")
            for m in members:
                if Path(m.name).is_absolute() or ".." in Path(m.name).parts or not (m.isfile() or m.isdir()):
                    raise ValueError("Unsafe archive entry")
            source.extractall(root, filter="data")
        return verify_directory(root)

def backup(destination, image_root, recipient):
    if os.environ.get("BACKUP_SELF_HOSTED") != "1" or os.environ.get("BACKUP_WRITES_PAUSED") != "1":
        raise ValueError("Requires BACKUP_SELF_HOSTED=1 and BACKUP_WRITES_PAUSED=1; never use on the managed preview")
    password_file = Path(os.environ.get("PGPASSFILE", ""))
    if not password_file.is_file() or password_file.stat().st_mode & 0o077:
        raise ValueError("Requires an external private PGPASSFILE (chmod 600)")
    if os.environ.get("PGPASSWORD"):
        raise ValueError("Use PGPASSFILE, not PGPASSWORD")
    for command in ("pg_dump", "pg_restore", "psql", "age"):
        if not shutil.which(command):
            raise ValueError(f"Missing required tool: {command}")
    if not recipient.startswith("age1"):
        raise ValueError("Requires an age public recipient key")
    destination.mkdir(parents=True, exist_ok=True)
    image_root = image_root.resolve()
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-" + uuid.uuid4().hex[:12]
    final = destination / f"backbar-{stamp}.tar.gz.age"
    with tempfile.TemporaryDirectory(prefix="backbar-", dir=destination) as work:
        work = Path(work)
        payload = work / "payload"
        payload.mkdir(mode=0o700)
        dump = payload / "database.dump"
        subprocess.run(["pg_dump", "--format=custom", "--no-owner", "--no-acl", "--schema=public", "--schema=drizzle", "--file", str(dump)],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        subprocess.run(["pg_restore", "--list", str(dump)], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        counts = {table: query(f"select count(*) from public.{table}") for table in TABLES}
        state = query("select coalesce(jsonb_agg(data),'[]'::jsonb) from public.bar_state")
        domain_counts = {key: sum(len(s.get(key, [])) for s in state) for key in ("cocktails", "ingredients", "sections")}
        identities = query("select coalesce(jsonb_agg(id),'[]'::jsonb) from auth.users")
        objects = query("select coalesce(jsonb_agg(jsonb_build_object('name',name,'id',id,'version',version,'created_at',created_at,'updated_at',updated_at,'metadata',jsonb_build_object('mimetype',metadata->>'mimetype','size',metadata->>'size','cacheControl',metadata->>'cacheControl'))),'[]'::jsonb) from storage.objects where bucket_id='cocktail-images'")
        bucket = query("select jsonb_build_object('id',id,'name',name,'public',public,'file_size_limit',file_size_limit,'allowed_mime_types',allowed_mime_types) from storage.buckets where id='cocktail-images'")
        image_paths = {c["image"] for s in state for c in s.get("cocktails", []) if c.get("image")}
        if not image_paths.issubset({o["name"] for o in objects}):
            raise ValueError("Recipe references a missing storage object")
        for obj in objects:
            original = safe_object_path(image_root, obj["name"])
            target = payload / "images" / obj["name"]
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(original, target)
            obj["sha256"] = digest(target)
        (payload / "auth-user-ids.json").write_text(json.dumps(identities))
        (payload / "storage.json").write_text(json.dumps({"bucket": bucket, "objects": objects}, indent=2))
        config = query("select jsonb_build_object('postgres_version',current_setting('server_version'),'encoding',current_setting('server_encoding'),'timezone',current_setting('TimeZone'),'extensions',(select jsonb_agg(jsonb_build_object('name',extname,'version',extversion)) from pg_extension))")
        manifest = {"format": 1, "created_at": stamp, "counts": counts, "domain_counts": domain_counts,
                    "configuration": config, "auth_recovery": "IDs only; passwords, identities and auth configuration are NOT backed up",
                    "consistency": "Operator asserted writes paused", "files": {str(p.relative_to(payload)): digest(p) for p in payload.rglob("*") if p.is_file()}}
        (payload / "manifest.json").write_text(json.dumps(manifest, indent=2))
        archive = work / "backup.tar.gz"
        with tarfile.open(archive, "w:gz") as output:
            for path in sorted(payload.rglob("*")):
                output.add(path, arcname=str(path.relative_to(payload)), recursive=False)
        verify_archive(archive)
        encrypted = work / "encrypted.age"
        subprocess.run(["age", "-r", recipient, "-o", str(encrypted), str(archive)], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        # Exclusive create prevents accidental overwriting, even with a name collision.
        with final.open("xb") as target, encrypted.open("rb") as source:
            shutil.copyfileobj(source, target)
        checksum = final.with_suffix(final.suffix + ".sha256")
        checksum.write_text(f"{digest(final)}  {final.name}\n")
    print("Encrypted application backup packaged and checksummed; NOT recovery-verified until isolated restoration passes.")
    print(final)
    return final

def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--destination", type=Path, default=Path("/var/backups/backbar"))
    parser.add_argument("--image-root", type=Path, help="Logical cocktail-images mirror: root/cocktails/path.webp")
    parser.add_argument("--recipient", default=os.environ.get("BACKUP_AGE_RECIPIENT", ""))
    parser.add_argument("--verify", type=Path, help="Verify a decrypted tar.gz without database access")
    args = parser.parse_args()
    try:
        if args.verify:
            verify_archive(args.verify)
            print("Archive integrity verified; restoration is a separate check.")
        else:
            if not args.image_root:
                raise ValueError("--image-root is required")
            backup(args.destination, args.image_root, args.recipient)
    except (ValueError, OSError, subprocess.SubprocessError, tarfile.TarError, json.JSONDecodeError):
        print("Backup failed: check prerequisites, credentials, image mirror and integrity. No previous backup was removed.", file=sys.stderr)
        return 1
    return 0

if __name__ == "__main__":
    sys.exit(main())