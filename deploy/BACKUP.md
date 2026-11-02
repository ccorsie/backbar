# Back Bar backup and isolated recovery

## Scope and prerequisites

These scripts are **for a backend you own**, not the managed Lovable Cloud
preview. Managed exports use More → Database → Manage → Settings → Export data.
No managed database dump has been attempted by these scripts.

Required: Bash, Python 3.12+, PostgreSQL client tools compatible with your server,
`age`, disk space for a temporary unencrypted archive, and (for recovery drills)
Docker with permission to run a disposable `postgres:17-bookworm` container.
Use encrypted disks for staging. Backups contain private business data, contact
emails and customer-menu tokens, even though login credentials are excluded.

Provide PGHOST/PGPORT/PGUSER/PGDATABASE and **PGPASSFILE** externally. The password
file must have permissions 600 and live outside the backup destination. Never
place credentials in arguments, the archive, a repository or logs. Do not use
PGPASSWORD. The backup role needs read access to public/drizzle, auth UUIDs and
the whitelisted storage metadata. Do not grant it auth password-hash access.

`--image-root` must be an up-to-date **logical-path mirror** of the private
cocktail-images bucket (`ROOT/cocktails/<id>.webp`). A raw storage volume can have
tenant/version prefixes and is NOT necessarily a logical mirror. Export the
actual bucket objects to that mirror through your own storage administrator.
The script fails if any registered file or recipe image is missing. It exports
all registered cocktail images, including objects not currently used in recipes.
It does not yet download remote managed objects; that requires a separately
authorised storage export mechanism, not a service key bundled with this app.

## Create an encrypted backup

Pause application and storage writes for the entire operation (including every
admin browser and background writer). SQL schema/data share one pg_dump snapshot;
storage/files are separately read, so the quiescence requirement matters.
Create an age identity externally and keep its private key off the backup host.
Supply only the **public recipient** here:

```bash
export BACKUP_SELF_HOSTED=1 BACKUP_WRITES_PAUSED=1
export PGPASSFILE=/secure/backbar.pgpass
export PGHOST=YOUR_OWN_DATABASE_HOST PGUSER=YOUR_BACKUP_USER PGDATABASE=postgres
export BACKUP_AGE_RECIPIENT=YOUR_AGE_PUBLIC_RECIPIENT
bash deploy/backup.sh --destination /encrypted-volume/backbar --image-root /secure/cocktail-images-mirror
```

Output: timestamp + random suffix `.tar.gz.age`, plus an encrypted-file SHA-256
sidecar. No overwrite or retention deletion occurs. Any failure returns nonzero;
no old backup is removed. Temporary plaintext is cleaned on ordinary exit;
power loss or SIGKILL may leave staging data, hence the encrypted-disk requirement.
Copy both files off-host. Encryption verification requires the private identity:

```bash
sha256sum -c backbar-TIMESTAMP.tar.gz.age.sha256
age -d -i /secure/offline-age-identity -o /encrypted-volume/recovery.tar.gz backbar-TIMESTAMP.tar.gz.age
bash deploy/backup.sh --verify /encrypted-volume/recovery.tar.gz
```

The utility validates pg_restore listing and every plaintext archive checksum
before encryption, but calls the result **packaged, not recovery-verified**.

## Contents and exclusions

- public schema + data and drizzle migration ledger in custom-format database.dump.
- All public records, including archived venues and historical request snapshots.
- Auth UUIDs only, to explain foreign-key relationships; **no recovered passwords**.
- Private image bytes at original logical paths; whitelisted bucket/object metadata,
  MIME type, size, cache control, object ID/version/timestamps and SHA-256.
- Manifest: row/catalogue counts, PostgreSQL version/encoding/timezone/extensions,
  consistency assertion and integrity checksums. Database ACLs/owners are omitted;
  reapply reviewed function/table grants from the authoritative migrations.
- Excludes auth schema/password hashes, auth identities/sessions, roles/passwords,
  SMTP/JWT/service keys, .env and signed image links. Extension definitions and
  managed auth/storage/realtime configuration need independent secure provisioning.

## Disposable PostgreSQL / image restoration drill

```bash
bash deploy/restore-test.sh /encrypted-volume/recovery.tar.gz
```

The drill launches a uniquely named Docker PostgreSQL instance with **no network
and no published port**, restores SQL with stop-on-error, validates record counts,
recipes/ingredients/menus, restored constraints, and copies/checksums images in a
temporary isolated filesystem bucket. The container/volume is removed on exit.
Only use trusted backups: database dumps can contain executable SQL.

This is deliberately **not** a complete backend recovery. Plain PostgreSQL lacks
managed auth/storage services. UUID-only auth placeholders are not real accounts.
Storage service API access, bucket policies, uploads, signed URLs, login/invites,
and full RLS behavior require a separately provisioned isolated compatible backend,
fresh auth accounts or an independently verified auth restoration method, ID mapping,
private bucket creation and image uploads. Reapply migrations' grants and storage
policies there, import data in FK order, then exercise the app with both admin and
venue accounts. Never run the drill against production or pass a production target.

**Full recovery remains unverified until that complete isolated test succeeds.**
Docker is unavailable in this sandbox; the drill is supplied but has not run here.