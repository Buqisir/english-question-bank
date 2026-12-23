#!/usr/bin/env python3
"""Read-only Google Drive inbox for cloud imports (service account, drive.readonly).

  drive-inbox.py ls   [<folderId>] [--depth N]     tree: path, id, bytes
  drive-inbox.py find <name substring>             files and folders shared with the account
  drive-inbox.py get  <folderId> <dest-dir>        download a paper folder's files (md5 checked)

The key is EQB_DRIVE_SA_JSON_B64 (raw service-account JSON or its base64): the variable, or the file
.agents/hide-env.sh moved it to in a cloud session.
The default folder is EQB_DRIVE_INBOX_FOLDER, else the Owner's 导题 inbox.
Never prints the key or the access token.
"""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import sys

import requests
from google.auth.transport.requests import Request
from google.oauth2 import service_account

API = "https://www.googleapis.com/drive/v3/files"
FOLDER = "application/vnd.google-apps.folder"
INBOX = os.environ.get("EQB_DRIVE_INBOX_FOLDER") or "1iWrq0FRLsMo31AAeZ5shjEFd9pvvCOrJ"


def session():
    hidden = Path.home() / ".config/eqb-secrets/EQB_DRIVE_SA_JSON_B64"
    raw = (os.environ.get("EQB_DRIVE_SA_JSON_B64") or (hidden.read_text() if hidden.exists() else "")).strip()
    if not raw:
        sys.exit("EQB_DRIVE_SA_JSON_B64 is not set")
    try:
        info = json.loads(raw)
    except ValueError:
        info = json.loads(base64.b64decode(raw))
    credentials = service_account.Credentials.from_service_account_info(
        info, scopes=["https://www.googleapis.com/auth/drive.readonly"])
    credentials.refresh(Request())
    s = requests.Session()
    s.headers["Authorization"] = "Bearer " + credentials.token
    return s


def listing(s, q):
    files, token = [], None
    while True:
        r = s.get(API, params={"q": q + " and trashed=false", "pageSize": 1000, "pageToken": token,
                               "fields": "nextPageToken,files(id,name,mimeType,size,md5Checksum)",
                               "supportsAllDrives": True, "includeItemsFromAllDrives": True}, timeout=60)
        r.raise_for_status()
        body = r.json()
        files += body["files"]
        token = body.get("nextPageToken")
        if not token:
            return sorted(files, key=lambda f: f["name"])


def tree(s, folder, depth, prefix=""):
    for f in listing(s, f"'{folder}' in parents"):
        print(f"{prefix}{f['name']}\t{f['id']}\t{f.get('size', '')}")
        if f["mimeType"] == FOLDER and depth > 1:
            tree(s, f["id"], depth - 1, prefix + f["name"] + "/")


def download(s, f, dest):
    digest = hashlib.md5()
    temporary = dest.with_suffix(dest.suffix + ".part")
    with s.get(f"{API}/{f['id']}", params={"alt": "media", "supportsAllDrives": True}, stream=True, timeout=300) as r:
        r.raise_for_status()
        with temporary.open("wb") as out:
            for block in r.iter_content(1 << 20):
                out.write(block)
                digest.update(block)
    if f.get("md5Checksum") and digest.hexdigest() != f["md5Checksum"]:
        temporary.unlink()
        sys.exit(f"md5 mismatch: {f['name']}")
    temporary.replace(dest)
    print(json.dumps({"file": str(dest), "bytes": dest.stat().st_size, "md5": digest.hexdigest()}, ensure_ascii=False))


def local_name(name):
    # Drive names are free text: refuse any that would leave the destination folder.
    if not name or name in (".", "..") or "/" in name or "\\" in name or "\0" in name:
        sys.exit(f"Refusing unsafe Drive file name: {name!r}")
    return name


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    ls = sub.add_parser("ls")
    ls.add_argument("folder", nargs="?", default=INBOX)
    ls.add_argument("--depth", type=int, default=2)
    find = sub.add_parser("find")
    find.add_argument("name")
    get = sub.add_parser("get")
    get.add_argument("folder")
    get.add_argument("dest", type=Path)
    args = parser.parse_args()
    s = session()
    if args.command == "ls":
        tree(s, args.folder, args.depth)
    elif args.command == "find":
        name = args.name.replace("\\", "\\\\").replace("'", "\\'")
        for f in listing(s, f"name contains '{name}'"):
            print(f"{f['name']}\t{f['id']}\t{f.get('size', '')}\t{'folder' if f['mimeType'] == FOLDER else ''}")
    else:
        args.dest.mkdir(parents=True, exist_ok=True)
        files = [f for f in listing(s, f"'{args.folder}' in parents")
                 if f["mimeType"] != FOLDER and not f["mimeType"].startswith("application/vnd.google-apps.")]
        targets = {}
        for f in files:
            targets.setdefault(local_name(f["name"]), []).append(f["id"])
        clashes = {name: ids for name, ids in targets.items() if len(ids) > 1}
        if clashes:
            sys.exit(f"Drive folder holds several files with the same name: {sorted(clashes)}")
        for f in files:
            download(s, f, args.dest / local_name(f["name"]))


if __name__ == "__main__":
    main()
