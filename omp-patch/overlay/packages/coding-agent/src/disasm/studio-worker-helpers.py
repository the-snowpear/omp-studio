"""Shared Studio operations, prepended to each staged disassembler worker."""

import os
import shutil
import uuid


def _studio_view_page(params, offset, limit, delegate, backend, list_view=None):
    if type(offset) is not int or offset < 0 or type(limit) is not int or not 1 <= limit <= 100:
        raise ValueError(f"Invalid {backend} page")
    if list_view is not None and params.get("kind") in ("functions", "imports", "exports", "strings"):
        page, total = list_view(params["kind"], offset, limit)
    else:
        lines = delegate(params)["text"].splitlines()
        total = len(lines)
        page = lines[offset:offset + limit]
    if offset > total:
        raise ValueError(f"{backend} page is out of range")
    result = {
        "text": "\n".join(line[:2048] for line in page),
        "total": total,
        "offset": offset,
        "truncated": any(len(line) > 2048 for line in page),
    }
    if offset + len(page) < total:
        result["nextOffset"] = offset + len(page)
    return result


def _studio_checkpoint_path(database, suffix=".backup"):
    return os.path.abspath(database) + ".studio-" + uuid.uuid4().hex + suffix


def _studio_copy_checkpoint(database, checkpoint):
    with open(database, "rb") as source, open(checkpoint, "xb") as target:
        shutil.copyfileobj(source, target)


def _studio_before_save(database, checkpoint):
    if not checkpoint:
        return
    if not isinstance(checkpoint, str) or not os.path.isabs(checkpoint):
        raise ValueError("Studio checkpoint must be an absolute file path")
    if database and os.path.realpath(checkpoint) == os.path.realpath(database):
        raise ValueError("Studio checkpoint cannot replace the database")
    # Preserve the previous disk version before flushing in-memory changes.
    if database and os.path.isfile(database):
        _studio_copy_checkpoint(database, checkpoint + ".before-flush")


def _studio_after_save(database, checkpoint):
    if not checkpoint:
        return
    if not database or not os.path.isfile(database):
        raise RuntimeError(f"cannot read saved database {database}")
    _studio_copy_checkpoint(database, checkpoint)
