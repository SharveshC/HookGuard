import copy
import math
import re
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import SchemaPatch, SchemaPatchStatus
from app.services.schema_drift import detect_schema_drift

_INT_STR_RE = re.compile(r"^[+-]?\d+$")
_DECIMAL_STR_RE = re.compile(r"^[+-]?(?:\d+\.?\d*|\.\d+)$")
_CAMEL_BOUNDARY_RE = re.compile(r"([a-z0-9])([A-Z])")
_TOKEN_SPLIT_RE = re.compile(r"[^a-z0-9]+")
_FORBIDDEN_SEGMENTS = frozenset({"__proto__", "constructor", "prototype"})
_OP_ORDER = {"rename": 0, "coerce_type": 1, "set_default": 2, "remove_field": 3}


def split_dot_path(path: str) -> list[str]:
    """Split and validate a dot-separated object path."""
    if not path or any(ord(ch) < 32 or ord(ch) == 127 for ch in path):
        raise ValueError("Path must be a non-empty string without control characters.")
    if path.startswith(".") or path.endswith(".") or ".." in path:
        raise ValueError(f"Invalid dot path: {path!r}.")
    segments = path.split(".")
    for seg in segments:
        if not seg or seg in _FORBIDDEN_SEGMENTS:
            raise ValueError(f"Invalid path segment: {seg!r}.")
    return segments


def _normalize_tokens(name: str) -> list[str]:
    spaced = _CAMEL_BOUNDARY_RE.sub(r"\1_\2", name).lower()
    return [tok for tok in _TOKEN_SPLIT_RE.split(spaced) if tok]


def _normalize_compact(name: str) -> str:
    return "".join(_normalize_tokens(name))


def _is_suffix_or_prefix_match(source_name: str, target_name: str) -> bool:
    src_tokens = _normalize_tokens(source_name)
    tgt_tokens = _normalize_tokens(target_name)
    if not src_tokens or not tgt_tokens or len(src_tokens) <= len(tgt_tokens):
        return False
    n = len(tgt_tokens)
    return src_tokens[-n:] == tgt_tokens or src_tokens[:n] == tgt_tokens


def _get_parent_and_key(root: dict[str, Any], path: str) -> tuple[dict[str, Any] | None, str]:
    segments = split_dot_path(path)
    curr: Any = root
    for seg in segments[:-1]:
        if not isinstance(curr, dict) or seg not in curr:
            return None, segments[-1]
        curr = curr[seg]
    if not isinstance(curr, dict):
        return None, segments[-1]
    return curr, segments[-1]


def _get_value_at_path(root: dict[str, Any], path: str) -> tuple[bool, Any]:
    parent, key = _get_parent_and_key(root, path)
    if parent is None or key not in parent:
        return False, None
    return True, parent[key]


def coerce_value(value: Any, target_type: str) -> tuple[bool, Any]:
    """Perform strictly lossless, non-ambiguous JSON type coercion."""
    if target_type == "integer":
        if isinstance(value, bool):
            return False, None
        if isinstance(value, int):
            return True, value
        if isinstance(value, str):
            stripped = value.strip()
            if _INT_STR_RE.match(stripped):
                return True, int(stripped)
        return False, None

    if target_type == "number":
        if isinstance(value, bool):
            return False, None
        if isinstance(value, int):
            result = float(value)
            return (True, result) if math.isfinite(result) else (False, None)
        if isinstance(value, float):
            return (True, value) if math.isfinite(value) else (False, None)
        if isinstance(value, str):
            stripped = value.strip()
            if _DECIMAL_STR_RE.match(stripped):
                result = float(stripped)
                return (True, result) if math.isfinite(result) else (False, None)
        return False, None

    if target_type == "boolean":
        if isinstance(value, bool):
            return True, value
        if isinstance(value, str):
            lowered = value.strip().lower()
            if lowered == "true":
                return True, True
            if lowered == "false":
                return True, False
        return False, None

    if target_type == "string":
        if isinstance(value, bool):
            return True, "true" if value else "false"
        if isinstance(value, int):
            return True, str(value)
        if isinstance(value, float):
            if not math.isfinite(value):
                return False, None
            return True, str(value)
        if isinstance(value, str):
            return True, value
        return False, None

    return False, None


def order_operations(operations: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Order operations deterministically: rename -> coerce_type -> set_default -> remove_field."""
    return sorted(
        operations,
        key=lambda op: (
            _OP_ORDER.get(op["op"], 99),
            op.get("target_path") or op.get("path") or "",
            op.get("source_path") or "",
        ),
    )


def build_field_mapping_summary(operations: list[dict[str, Any]]) -> dict[str, str]:
    """Build backwards-compatible {source_path: target_path} dict for rename ops."""
    return {
        op["source_path"]: op["target_path"]
        for op in operations
        if op.get("op") == "rename" and "source_path" in op and "target_path" in op
    }


def apply_patch_operations(
    raw_payload: dict[str, Any],
    operations: list[dict[str, Any]],
) -> tuple[dict[str, Any], list[str]]:
    """Apply declarative patch operations to a deep copy (never mutates raw_payload)."""
    patched = copy.deepcopy(raw_payload)
    errors: list[str] = []

    for op in order_operations(operations):
        kind = op.get("op")
        try:
            if kind == "rename":
                src = op["source_path"]
                tgt = op["target_path"]
                src_parent, src_key = _get_parent_and_key(patched, src)
                tgt_parent, tgt_key = _get_parent_and_key(patched, tgt)
                if src_parent is None or src_key not in src_parent:
                    errors.append(f"rename failed: source '{src}' not found.")
                    continue
                if tgt_parent is None:
                    errors.append(f"rename failed: target parent for '{tgt}' not found.")
                    continue
                if tgt_key in tgt_parent:
                    errors.append(f"rename failed: target '{tgt}' already exists.")
                    continue
                tgt_parent[tgt_key] = src_parent.pop(src_key)

            elif kind == "coerce_type":
                path = op["path"]
                target_type = op["target_type"]
                parent, key = _get_parent_and_key(patched, path)
                if parent is None or key not in parent:
                    errors.append(f"coerce_type failed: path '{path}' not found.")
                    continue
                ok, converted = coerce_value(parent[key], target_type)
                if not ok:
                    errors.append(
                        f"coerce_type failed: cannot losslessly convert '{path}' to {target_type}."
                    )
                    continue
                parent[key] = converted

            elif kind == "set_default":
                path = op["path"]
                parent, key = _get_parent_and_key(patched, path)
                if parent is None:
                    errors.append(f"set_default failed: parent for '{path}' not found.")
                    continue
                # Never overwrite an existing key (even if value is null).
                if key not in parent:
                    parent[key] = copy.deepcopy(op["value"])

            elif kind == "remove_field":
                path = op["path"]
                parent, key = _get_parent_and_key(patched, path)
                if parent is not None and key in parent:
                    del parent[key]

            else:
                errors.append(f"Unsupported patch operation: {kind!r}.")
        except (KeyError, ValueError) as exc:
            errors.append(f"Patch operation '{kind}' invalid: {exc}")

    return patched, errors


def propose_patch(
    raw_payload: dict[str, Any],
    expected_schema: dict[str, Any],
    findings: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], bool]:
    """Deterministically propose rename/coerce ops and compute is_safe_auto_apply."""
    missing_by_parent: dict[str, list[dict[str, Any]]] = {}
    unexpected_by_parent: dict[str, list[dict[str, Any]]] = {}
    has_ambiguous_or_unsafe = False

    for finding in findings:
        kind = finding.get("kind")
        if kind == "missing_required":
            parent = str(finding.get("parent_path", ""))
            missing_by_parent.setdefault(parent, []).append(finding)
        elif kind == "unexpected_field":
            parent = str(finding.get("parent_path", ""))
            unexpected_by_parent.setdefault(parent, []).append(finding)
        elif kind in ("enum_violation", "max_depth_exceeded"):
            has_ambiguous_or_unsafe = True

    rename_ops: list[dict[str, Any]] = []
    for parent_path, missing_list in missing_by_parent.items():
        unexpected_list = list(unexpected_by_parent.get(parent_path, []))
        if not unexpected_list:
            has_ambiguous_or_unsafe = True
            continue

        # Pass 1: exact normalized match (snake_case <-> camelCase / case-insensitive).
        exact_pairs: dict[str, list[str]] = {}
        reverse_exact: dict[str, list[str]] = {}
        for m in missing_list:
            m_field = m["field"]
            m_norm = _normalize_compact(m_field)
            for u in unexpected_list:
                u_field = u["field"]
                if _normalize_compact(u_field) == m_norm:
                    exact_pairs.setdefault(m_field, []).append(u_field)
                    reverse_exact.setdefault(u_field, []).append(m_field)

        matched_missing: set[str] = set()
        matched_unexpected: set[str] = set()
        for m_field, candidates in exact_pairs.items():
            if len(candidates) == 1 and len(reverse_exact[candidates[0]]) == 1:
                u_field = candidates[0]
                src_path = f"{parent_path}.{u_field}" if parent_path else u_field
                tgt_path = f"{parent_path}.{m_field}" if parent_path else m_field
                rename_ops.append({"op": "rename", "source_path": src_path, "target_path": tgt_path})
                matched_missing.add(m_field)
                matched_unexpected.add(u_field)
            elif len(candidates) > 1 or any(len(reverse_exact[c]) > 1 for c in candidates):
                has_ambiguous_or_unsafe = True

        # Pass 2: unambiguous suffix/prefix token match on remaining keys in same parent.
        rem_missing = [m["field"] for m in missing_list if m["field"] not in matched_missing]
        rem_unexpected = [u["field"] for u in unexpected_list if u["field"] not in matched_unexpected]

        token_pairs: dict[str, list[str]] = {}
        reverse_token: dict[str, list[str]] = {}
        for m_field in rem_missing:
            for u_field in rem_unexpected:
                if _is_suffix_or_prefix_match(u_field, m_field):
                    token_pairs.setdefault(m_field, []).append(u_field)
                    reverse_token.setdefault(u_field, []).append(m_field)

        for m_field, candidates in token_pairs.items():
            if len(candidates) == 1 and len(reverse_token[candidates[0]]) == 1:
                u_field = candidates[0]
                src_path = f"{parent_path}.{u_field}" if parent_path else u_field
                tgt_path = f"{parent_path}.{m_field}" if parent_path else m_field
                rename_ops.append({"op": "rename", "source_path": src_path, "target_path": tgt_path})
                matched_missing.add(m_field)
                matched_unexpected.add(u_field)
            else:
                has_ambiguous_or_unsafe = True

        if any(m["field"] not in matched_missing for m in missing_list):
            has_ambiguous_or_unsafe = True

    # Apply proposed renames on a working copy so coerce_type targets post-rename paths.
    renamed_payload, rename_errors = apply_patch_operations(raw_payload, rename_ops)
    if rename_errors:
        has_ambiguous_or_unsafe = True

    post_rename_findings = detect_schema_drift(renamed_payload, expected_schema)
    coerce_ops: list[dict[str, Any]] = []
    seen_coerce_paths: set[str] = set()

    for finding in post_rename_findings:
        if finding.get("kind") != "type_mismatch":
            continue
        path = finding.get("path", "")
        if not path or path == "$" or "[" in path or path in seen_coerce_paths:
            has_ambiguous_or_unsafe = True
            continue
        expected_type = finding.get("expected_type")
        if not isinstance(expected_type, str):
            has_ambiguous_or_unsafe = True
            continue

        exists, value = _get_value_at_path(renamed_payload, path)
        if not exists:
            has_ambiguous_or_unsafe = True
            continue

        ok, _ = coerce_value(value, expected_type)
        if ok:
            coerce_ops.append({"op": "coerce_type", "path": path, "target_type": expected_type})
            seen_coerce_paths.add(path)
        else:
            has_ambiguous_or_unsafe = True

    # If a renamed value had a compatible type mismatch in the original payload schema check
    # (already covered above via post_rename_findings), ordering keeps rename -> coerce_type.
    proposed_ops = order_operations(rename_ops + coerce_ops)

    # Mandatory post-patch re-validation before marking safe for AUTO_APPLY.
    candidate_payload, apply_errors = apply_patch_operations(raw_payload, proposed_ops)
    remaining_findings = detect_schema_drift(candidate_payload, expected_schema)

    is_safe = (
        bool(proposed_ops)
        and not has_ambiguous_or_unsafe
        and not apply_errors
        and len(remaining_findings) == 0
    )
    return proposed_ops, is_safe


def evaluate_patch_on_payload(
    raw_payload: dict[str, Any],
    operations: list[dict[str, Any]],
    expected_schema: dict[str, Any],
) -> tuple[dict[str, Any], bool, list[str], list[dict[str, Any]]]:
    """Apply operations to raw_payload copy and re-validate against expected_schema."""
    patched_payload, apply_errors = apply_patch_operations(raw_payload, operations)
    validation_errors = detect_schema_drift(patched_payload, expected_schema)
    valid = not apply_errors and not validation_errors
    return patched_payload, valid, apply_errors, validation_errors


async def get_or_create_schema_patch(
    db: AsyncSession,
    *,
    endpoint_id: uuid.UUID,
    schema_fingerprint: str,
    drift_report: list[dict[str, Any]],
    operations: list[dict[str, Any]],
    is_safe_auto_apply: bool,
) -> SchemaPatch:
    """Fetch existing patch by (endpoint_id, fingerprint) or create atomically."""
    stmt = select(SchemaPatch).where(
        SchemaPatch.endpoint_id == endpoint_id,
        SchemaPatch.schema_fingerprint == schema_fingerprint,
    )
    existing = (await db.execute(stmt)).scalar_one_or_none()
    if existing is not None:
        return existing

    # Use a savepoint so a concurrent insert race won't abort the outer transaction.
    patch = SchemaPatch(
        endpoint_id=endpoint_id,
        schema_fingerprint=schema_fingerprint,
        field_mapping=build_field_mapping_summary(operations),
        drift_report=drift_report,
        operations=operations,
        is_safe_auto_apply=is_safe_auto_apply,
        status=SchemaPatchStatus.PENDING_REVIEW,
        approved=False,
    )
    try:
        async with db.begin_nested():
            db.add(patch)
            await db.flush()
        return patch
    except IntegrityError:
        existing = (await db.execute(stmt)).scalar_one()
        return existing
