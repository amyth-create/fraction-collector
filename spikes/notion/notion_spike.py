"""M0 spike C: Notion queue query and PDF upload.

Standard library only. Reads the token from .env beside this file and the
column names from mapping.json. Nothing here prints the token.

Commands:
  whoami        Token works; show the workspace and its per-file upload limit.
  schema        Every mapped column exists in Papers with the expected type.
  queue         Read the reading queue and print it in app order.
  upload-test   Upload generated PDFs of several sizes WITHOUT attaching them
                to any page. Unattached uploads expire on Notion's side.
  attach        Upload a real PDF and attach it to one paper's PDF property.
                This changes the hub; it asks for confirmation first.

Examples:
  python notion_spike.py whoami
  python notion_spike.py queue
  python notion_spike.py upload-test --sizes 1 12 25
  python notion_spike.py attach --paper "part of the title" --pdf "C:\\path\\paper.pdf"
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "tools"))

API = "https://api.notion.com/v1"
NOTION_VERSION = "2025-09-03"
SINGLE_PART_MAX = 20 * 1000 * 1000      # docs: single-part uploads up to 20 MB
PART_SIZE = 10 * 1024 * 1024            # docs: parts of 5-20 MiB, last may be smaller


class ApiError(Exception):
    def __init__(self, status: int, body: str):
        super().__init__(f"HTTP {status}: {body[:600]}")
        self.status = status
        self.body = body


# ---------------------------------------------------------------- plumbing

def load_token() -> str:
    token = os.environ.get("NOTION_TOKEN", "").strip()
    env_path = os.path.join(HERE, ".env")
    if not token and os.path.exists(env_path):
        with open(env_path, encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if line.startswith("NOTION_TOKEN="):
                    token = line.split("=", 1)[1].strip().strip('"').strip("'")
    if not token:
        sys.exit(
            "No token. Paste your integration token into spikes/notion/.env "
            "after 'NOTION_TOKEN=' and run again."
        )
    return token


def load_mapping() -> dict:
    with open(os.path.join(HERE, "mapping.json"), encoding="utf-8") as fh:
        return json.load(fh)


def call(method: str, path: str, token: str, body: dict | None = None,
         raw: bytes | None = None, content_type: str | None = None) -> dict:
    url = path if path.startswith("http") else API + path
    headers = {"Authorization": f"Bearer {token}", "Notion-Version": NOTION_VERSION}
    data = None
    if raw is not None:
        data, headers["Content-Type"] = raw, content_type or "application/octet-stream"
    elif body is not None:
        data, headers["Content-Type"] = json.dumps(body).encode("utf-8"), "application/json"
    for attempt in range(5):
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=300) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            text = err.read().decode("utf-8", "replace")
            if err.code == 429 and attempt < 4:
                time.sleep(float(err.headers.get("Retry-After", "1")))
                continue
            raise ApiError(err.code, text) from None
    raise ApiError(429, "rate limited after retries")


def multipart(fields: dict[str, str], filename: str, content_type: str, blob: bytes) -> tuple[bytes, str]:
    boundary = "----m0spike" + uuid.uuid4().hex
    parts = []
    for key, value in fields.items():
        parts.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n{value}\r\n'.encode()
        )
    safe_name = filename.replace('"', "'")
    parts.append(
        (
            f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{safe_name}"\r\n'
            f"Content-Type: {content_type}\r\n\r\n"
        ).encode("utf-8")
        + blob
        + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode())
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def plain(rich: list | None) -> str:
    return "".join(part.get("plain_text", "") for part in (rich or []))


def result(ok: bool, label: str, detail: str = "") -> bool:
    print(f"  [{'PASS' if ok else 'FAIL'}] {label}" + (f" - {detail}" if detail else ""))
    return ok


# ---------------------------------------------------------------- upload

def upload(token: str, filename: str, blob: bytes) -> tuple[str, str, float]:
    """Upload bytes as a Notion file upload. Returns (id, mode, seconds)."""
    started = time.time()
    if len(blob) <= SINGLE_PART_MAX:
        created = call("POST", "/file_uploads", token,
                       {"filename": filename, "content_type": "application/pdf"})
        body, ctype = multipart({}, filename, "application/pdf", blob)
        sent = call("POST", f"/file_uploads/{created['id']}/send", token, raw=body, content_type=ctype)
        mode = "single-part"
    else:
        chunks = [blob[i:i + PART_SIZE] for i in range(0, len(blob), PART_SIZE)]
        created = call("POST", "/file_uploads", token, {
            "mode": "multi_part", "number_of_parts": len(chunks),
            "filename": filename, "content_type": "application/pdf",
        })
        for number, chunk in enumerate(chunks, 1):
            body, ctype = multipart({"part_number": str(number)}, filename, "application/pdf", chunk)
            call("POST", f"/file_uploads/{created['id']}/send", token, raw=body, content_type=ctype)
        sent = call("POST", f"/file_uploads/{created['id']}/complete", token, {})
        mode = f"multi-part x{len(chunks)}"
    if sent.get("status") != "uploaded":
        raise ApiError(0, f"upload finished with status {sent.get('status')!r}: {json.dumps(sent)[:300]}")
    return created["id"], mode, time.time() - started


def workspace_limit(token: str) -> tuple[dict, int | None]:
    me = call("GET", "/users/me", token)
    bot = me.get("bot") or {}
    limit = (bot.get("workspace_limits") or {}).get("max_file_upload_size_in_bytes")
    return me, limit


# ---------------------------------------------------------------- commands

def cmd_whoami(token: str, mapping: dict, args) -> bool:
    me, limit = workspace_limit(token)
    bot = me.get("bot") or {}
    result(True, "token accepted", f"integration '{me.get('name')}', workspace '{bot.get('workspace_name')}'")
    if limit is None:
        return result(False, "upload limit", "workspace_limits not present in the response")
    mib = limit / 1024 / 1024
    note = "free-plan limit: most paper PDFs will NOT fit" if mib <= 5 else "paid-plan limit"
    return result(True, "per-file upload limit", f"{mib:,.0f} MiB ({note})")


def cmd_schema(token: str, mapping: dict, args) -> bool:
    ds = call("GET", f"/data_sources/{mapping['data_source_id']}", token)
    props = ds.get("properties", {})
    ok = True
    for role, col in mapping["columns"].items():
        found = props.get(col["name"])
        if not found:
            ok = result(False, f"{role} -> '{col['name']}'", "column missing") and ok
        elif found["type"] != col["type"]:
            ok = result(False, f"{role} -> '{col['name']}'", f"type is {found['type']}, mapping says {col['type']}") and ok
        else:
            result(True, f"{role} -> '{col['name']}'", found["type"])
            if "order" in col:
                names = [o["name"] for o in found[found["type"]].get("options", [])]
                missing = [v for v in col["order"] if v not in names]
                extra = [v for v in names if v not in col["order"]]
                if missing or extra:
                    ok = result(False, f"{role} options", f"missing {missing}, unmapped {extra}") and ok
    return ok


def fetch_queue(token: str, mapping: dict) -> list[dict]:
    cols = mapping["columns"]
    body = {"filter": {"property": cols["queue_flag"]["name"], "checkbox": {"equals": True}}, "page_size": 100}
    rows, cursor = [], None
    while True:
        if cursor:
            body["start_cursor"] = cursor
        page = call("POST", f"/data_sources/{mapping['data_source_id']}/query", token, body)
        rows += page.get("results", [])
        if not page.get("has_more"):
            return rows
        cursor = page.get("next_cursor")


def row_view(row: dict, mapping: dict) -> dict:
    cols, props = mapping["columns"], row["properties"]

    def sel(role):
        value = props.get(cols[role]["name"], {}).get("select")
        return value["name"] if value else None

    added = (props.get(cols["added"]["name"], {}).get("date") or {}).get("start")
    return {
        "id": row["id"],
        "title": plain(props.get(cols["title"]["name"], {}).get("title")),
        "priority": sel("priority"),
        "relevance": sel("relevance"),
        "status": sel("status"),
        "summary_source": sel("summary_source"),
        "doi": plain(props.get(cols["doi"]["name"], {}).get("rich_text")),
        "link": props.get(cols["link"]["name"], {}).get("url"),
        "pdf_count": len(props.get(cols["pdf"]["name"], {}).get("files", [])),
        "added": added or row.get("created_time", ""),
        "authors": len(props.get(cols["authors"]["name"], {}).get("relation", [])),
        "concepts": len(props.get(cols["concepts"]["name"], {}).get("relation", [])),
    }


def sort_queue(views: list[dict], mapping: dict) -> list[dict]:
    """Plan section 5.1: Priority, then Relevance, then date added (oldest first)."""
    cols = mapping["columns"]

    def rank(order, value):
        return order.index(value) if value in order else len(order)

    return sorted(views, key=lambda v: (
        rank(cols["priority"]["order"], v["priority"]),
        rank(cols["relevance"]["order"], v["relevance"]),
        v["added"] or "9999",
    ))


def cmd_queue(token: str, mapping: dict, args) -> bool:
    started = time.time()
    rows = fetch_queue(token, mapping)
    took = time.time() - started
    views = sort_queue([row_view(r, mapping) for r in rows], mapping)
    result(True, "queue query", f"{len(views)} papers in {took:.1f} s")
    print()
    print(f"  {'#':>2}  {'Priority':8} {'Relevance':9} {'Status':8} {'PDF':3} {'Added':10}  Title")
    for i, v in enumerate(views, 1):
        print(
            f"  {i:>2}  {v['priority'] or '-':8} {v['relevance'] or '-':9} {v['status'] or '-':8} "
            f"{v['pdf_count']:>3} {(v['added'] or '')[:10]:10}  {v['title'][:70]}"
        )
    print()
    no_doi = sum(1 for v in views if not v["doi"])
    no_pdf = sum(1 for v in views if v["pdf_count"] == 0)
    print(f"  {no_pdf} of {len(views)} have no PDF attached; {no_doi} have no DOI (open-access lookup impossible).")
    print("  Authors and Concepts come back as page IDs only; names need one extra request per related page.")
    return True


def cmd_upload_test(token: str, mapping: dict, args) -> bool:
    from make_pdf import padded_pdf

    _, limit = workspace_limit(token)
    print(f"  workspace per-file limit: {limit / 1024 / 1024:,.0f} MiB" if limit else "  workspace limit unknown")
    ok = True
    for mb in args.sizes:
        size = int(mb * 1024 * 1024)
        label = f"{mb:g} MiB upload"
        if limit and size > limit:
            result(True, label, "skipped, above the workspace limit (expected to be rejected)")
            if args.try_over_limit:
                try:
                    upload(token, f"m0-upload-test-{mb:g}mb.pdf", padded_pdf(size))
                    ok = result(False, label + " over limit", "was accepted, limit not enforced?") and ok
                except ApiError as err:
                    result(True, label + " over limit", f"rejected as expected: {err}")
            continue
        try:
            upload_id, mode, took = upload(token, f"m0-upload-test-{mb:g}mb.pdf", padded_pdf(size))
            result(True, label, f"{mode}, {took:.1f} s, id {upload_id[:8]}... (not attached, will expire)")
        except ApiError as err:
            ok = result(False, label, str(err)) and ok
    return ok


def find_paper(token: str, mapping: dict, needle: str) -> dict:
    match = re.search(r"[0-9a-fA-F]{32}", needle.replace("-", ""))
    if match and ("notion" in needle or len(needle.replace("-", "")) == 32):
        return call("GET", f"/pages/{match.group(0)}", token)
    title_col = mapping["columns"]["title"]["name"]
    page = call("POST", f"/data_sources/{mapping['data_source_id']}/query", token,
                {"filter": {"property": title_col, "title": {"contains": needle}}, "page_size": 10})
    hits = page.get("results", [])
    if len(hits) == 1:
        return hits[0]
    if not hits:
        sys.exit(f"No paper whose title contains '{needle}'.")
    print("Several papers match. Run again with a longer piece of the title or the page URL:")
    for hit in hits:
        print("  -", row_view(hit, mapping)["title"])
    sys.exit(1)


def cmd_attach(token: str, mapping: dict, args) -> bool:
    cols = mapping["columns"]
    pdf_col = cols["pdf"]["name"]
    if not os.path.isfile(args.pdf):
        sys.exit(f"File not found: {args.pdf}")
    with open(args.pdf, "rb") as fh:
        blob = fh.read()
    if not blob.startswith(b"%PDF"):
        sys.exit("That file does not start with %PDF. Refusing to attach it.")
    page = find_paper(token, mapping, args.paper)
    view = row_view(page, mapping)
    existing = page["properties"].get(pdf_col, {}).get("files", [])
    _, limit = workspace_limit(token)

    print(f"  paper : {view['title']}")
    print(f"  file  : {os.path.basename(args.pdf)} ({len(blob) / 1024 / 1024:.2f} MiB)")
    print(f"  column: {pdf_col} (currently {len(existing)} file(s))")
    if limit and len(blob) > limit:
        return result(False, "size check", f"file is larger than the workspace limit of {limit / 1024 / 1024:.0f} MiB")
    if existing and not args.replace:
        return result(False, "safety check", "the PDF column already has a file; pass --replace to overwrite it")
    if not args.yes:
        print("  The weekly agent will re-capture this paper from the attached PDF on its next run.")
        if input("  Type 'yes' to attach: ").strip().lower() != "yes":
            print("  Cancelled. Nothing was changed.")
            return False

    filename = os.path.basename(args.pdf)
    upload_id, mode, took = upload(token, filename, blob)
    result(True, "upload", f"{mode}, {took:.1f} s")
    call("PATCH", f"/pages/{page['id']}", token, {
        "properties": {pdf_col: {"files": [
            {"type": "file_upload", "file_upload": {"id": upload_id}, "name": filename}
        ]}}
    })
    after = call("GET", f"/pages/{page['id']}", token)
    files = after["properties"].get(pdf_col, {}).get("files", [])
    ok = result(len(files) == 1 and files[0].get("type") == "file", "file is on the page",
                files[0].get("name", "") if files else "no file listed")
    if ok:
        with urllib.request.urlopen(files[0]["file"]["url"], timeout=300) as resp:
            back = resp.read()
        ok = result(hashlib.sha256(back).digest() == hashlib.sha256(blob).digest(),
                    "download matches upload", f"{len(back):,} bytes")
    stamp = time.strftime("%Y-%m-%dT%H:%M:%S")
    old = ", ".join(f.get("name", "?") for f in existing) or "(empty)"
    print(f"\n  write-log line (plan 7.5):\n  {stamp} | {view['title'][:60]} | {pdf_col} | {old} -> {filename}")
    return ok


def main() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="command", required=True)
    sub.add_parser("whoami")
    sub.add_parser("schema")
    sub.add_parser("queue")
    up = sub.add_parser("upload-test")
    up.add_argument("--sizes", type=float, nargs="+", default=[1, 12, 25], help="sizes in MiB")
    up.add_argument("--try-over-limit", action="store_true", help="also try sizes above the limit")
    at = sub.add_parser("attach")
    at.add_argument("--paper", required=True, help="part of the title, or the page URL")
    at.add_argument("--pdf", required=True, help="path to the paper's real PDF")
    at.add_argument("--replace", action="store_true", help="overwrite a file already in the PDF column")
    at.add_argument("--yes", action="store_true", help="skip the confirmation prompt")
    args = ap.parse_args()

    mapping = load_mapping()
    token = load_token()
    handler = {
        "whoami": cmd_whoami, "schema": cmd_schema, "queue": cmd_queue,
        "upload-test": cmd_upload_test, "attach": cmd_attach,
    }[args.command]
    print(f"== {args.command} ==")
    try:
        ok = handler(token, mapping, args)
    except ApiError as err:
        hint = ""
        if err.status == 401:
            hint = " (token rejected: check the value in .env)"
        elif err.status == 404:
            hint = " (not found: connect the Research Hub page to the integration in Notion)"
        print(f"  [FAIL] Notion API error{hint}: {err}")
        ok = False
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
