#!/usr/bin/env python3
"""Disposable PostgreSQL + filesystem recovery drill, not full Auth/Storage recovery."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import uuid
from backup import verify_archive, digest

def run(args, **kwargs):
    return subprocess.run(args, check=True, capture_output=True, text=True, **kwargs).stdout.strip()

def main(archive):
    manifest = verify_archive(archive)
    name = "backbar-restore-" + uuid.uuid4().hex
    started = False
    try:
        with tempfile.TemporaryDirectory(prefix="backbar-restore-") as tmp:
            root = Path(tmp)
            with tarfile.open(archive, "r:gz") as source:
                source.extractall(root, filter="data")
            # No external port, no production connection string, no production network.
            run(["docker", "run", "-d", "--name", name, "--network", "none", "--label", "backbar.disposable=true",
                 "-e", "POSTGRES_HOST_AUTH_METHOD=trust", "postgres:17-bookworm"])
            started = True
            for _ in range(60):
                if subprocess.run(["docker", "exec", name, "pg_isready", "-U", "postgres"], capture_output=True).returncode == 0:
                    break
                time.sleep(1)
            else:
                raise ValueError("Disposable PostgreSQL did not start")
            # ID-only placeholders satisfy legacy FKs. These are NOT recovered login accounts.
            sql = "create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;"
            for user_id in json.loads((root / "auth-user-ids.json").read_text()):
                sql += f"insert into auth.users values ('{uuid.UUID(user_id)}');"
            run(["docker", "exec", "-i", name, "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1"], input=sql)
            run(["docker", "cp", str(root / "database.dump"), f"{name}:/tmp/database.dump"])
            run(["docker", "exec", name, "pg_restore", "-U", "postgres", "-d", "postgres", "--exit-on-error", "--no-owner", "--no-acl", "/tmp/database.dump"])
            for table, expected in manifest["counts"].items():
                if table not in ("bar_state", "user_roles", "venues", "venue_members", "venue_requests"):
                    raise ValueError("Unexpected table")
                actual = int(run(["docker", "exec", name, "psql", "-U", "postgres", "-Atc", f"select count(*) from public.{table}"]))
                if actual != expected:
                    raise ValueError("Restored record count mismatch")
            for key, expected in manifest["domain_counts"].items():
                if key not in ("cocktails", "ingredients", "sections"):
                    raise ValueError("Unexpected state key")
                actual = int(run(["docker", "exec", name, "psql", "-U", "postgres", "-Atc", f"select coalesce(sum(jsonb_array_length(data->'{key}')),0) from public.bar_state"]))
                if actual != expected:
                    raise ValueError("Restored catalogue mismatch")
            constraints = run(["docker", "exec", name, "psql", "-U", "postgres", "-Atc", "select count(*) from pg_constraint c join pg_namespace n on c.connamespace=n.oid where n.nspname='public' and not c.convalidated"])
            if constraints != "0":
                raise ValueError("Unvalidated public constraints")
            objects = json.loads((root / "storage.json").read_text())["objects"]
            target = root / "isolated-storage" / "cocktail-images"
            for obj in objects:
                source = root / "images" / obj["name"]
                path = target / obj["name"]
                path.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, path)
                if digest(path) != obj["sha256"]:
                    raise ValueError("Restored image checksum mismatch")
            print(json.dumps({"postgres_restore": "passed", "row_counts": manifest["counts"], "catalogue": manifest["domain_counts"],
                              "filesystem_images": len(objects), "constraints": "validated", "auth": "UNSUPPORTED: UUID placeholders only",
                              "storage_service": "UNVERIFIED: filesystem target only", "full_recovery": False}, indent=2))
    finally:
        if started:
            subprocess.run(["docker", "rm", "-f", "-v", name], capture_output=True)

if __name__ == "__main__":
    try:
        if len(sys.argv) != 2:
            raise ValueError("Supply a decrypted archive")
        main(Path(sys.argv[1]))
    except (ValueError, OSError, subprocess.SubprocessError, tarfile.TarError, KeyError):
        print("Isolated restore failed; no production target was used.", file=sys.stderr)
        sys.exit(1)