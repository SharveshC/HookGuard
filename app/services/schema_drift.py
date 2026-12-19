import hashlib
import json
import math
import re
from typing import Any

MAX_SCHEMA_DEPTH = 20
VALID_JSON_TYPES = frozenset(
    {"object", "array", "string", "integer", "number", "boolean", "null"}
)
_ARRAY_INDEX_RE = re.compile(r"\[\d+\]")


def json_type_name(value: Any) -> str:
    """Return the JSON Schema type name for a Python value (bool != int)."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, int):
        return "integer"
    if isinstance(value, float):
        return "number" if math.isfinite(value) else "invalid_number"
    if isinstance(value, str):
        return "string"
    if isinstance(value, list):
        return "array"
    if isinstance(value, dict):
        return "object"
    return type(value).__name__


def _matches_type(value: Any, expected_type: str) -> bool:
    if expected_type == "null":
        return value is None
    if expected_type == "boolean":
        return isinstance(value, bool)
    if expected_type == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if expected_type == "number":
        if isinstance(value, bool):
            return False
        if isinstance(value, int):
            return True
        return isinstance(value, float) and math.isfinite(value)
    if expected_type == "string":
        return isinstance(value, str)
    if expected_type == "array":
        return isinstance(value, list)
    if expected_type == "object":
        return isinstance(value, dict)
    return False


def validate_schema_definition(schema: Any, _depth: int = 0) -> None:
    """Validate that an endpoint's expected_schema uses supported JSON Schema subset."""
    if _depth > MAX_SCHEMA_DEPTH:
        raise ValueError(f"expected_schema exceeds maximum nesting depth ({MAX_SCHEMA_DEPTH}).")
    if not isinstance(schema, dict):
        raise ValueError("expected_schema must be a JSON object.")
    if not schema:
        return

    if "type" in schema:
        schema_type = schema["type"]
        if isinstance(schema_type, str):
            if schema_type not in VALID_JSON_TYPES:
                raise ValueError(f"Unsupported JSON Schema type: {schema_type!r}.")
        elif isinstance(schema_type, list) and schema_type:
            for item in schema_type:
                if not isinstance(item, str) or item not in VALID_JSON_TYPES:
                    raise ValueError(f"Unsupported JSON Schema type entry: {item!r}.")
        else:
            raise ValueError("Schema 'type' must be a valid type string or non-empty list.")

    if "required" in schema:
        req = schema["required"]
        if not isinstance(req, list) or not all(isinstance(k, str) and k for k in req):
            raise ValueError("Schema 'required' must be a list of non-empty strings.")

    if "properties" in schema:
        props = schema["properties"]
        if not isinstance(props, dict):
            raise ValueError("Schema 'properties' must be an object.")
        for key, sub_schema in props.items():
            if not isinstance(key, str) or not key:
                raise ValueError("Property names in 'properties' must be non-empty strings.")
            validate_schema_definition(sub_schema, _depth + 1)

    if "items" in schema:
        validate_schema_definition(schema["items"], _depth + 1)

    if "enum" in schema:
        enum_vals = schema["enum"]
        if not isinstance(enum_vals, list) or not enum_vals:
            raise ValueError("Schema 'enum' must be a non-empty list.")

    if "additionalProperties" in schema and not isinstance(schema["additionalProperties"], bool):
        raise ValueError("Schema 'additionalProperties' must be a boolean.")


def _join_path(parent: str, key: str) -> str:
    return f"{parent}.{key}" if parent else key


def _values_equal_strict(left: Any, right: Any) -> bool:
    """Compare JSON values strictly so True != 1 and False != 0."""
    if isinstance(left, bool) != isinstance(right, bool):
        return False
    return left == right


def _validate_node(
    value: Any,
    schema: dict[str, Any],
    path: str,
    findings: list[dict[str, Any]],
    depth: int,
) -> None:
    if depth > MAX_SCHEMA_DEPTH:
        findings.append(
            {
                "kind": "max_depth_exceeded",
                "path": path or "$",
                "message": f"Payload nesting exceeds maximum depth ({MAX_SCHEMA_DEPTH}).",
            }
        )
        return

    # 1. Type validation (bool is strictly boolean, never integer/number).
    if "type" in schema:
        declared = schema["type"]
        allowed_types = [declared] if isinstance(declared, str) else declared
        if not any(_matches_type(value, t) for t in allowed_types):
            expected_label = allowed_types[0] if len(allowed_types) == 1 else allowed_types
            findings.append(
                {
                    "kind": "type_mismatch",
                    "path": path or "$",
                    "expected_type": expected_label,
                    "actual_type": json_type_name(value),
                    "message": f"Expected type {expected_label!r}, got {json_type_name(value)!r}.",
                }
            )
            return

    # 2. Enum validation (strict bool vs int equality).
    if "enum" in schema:
        allowed_values = schema["enum"]
        if not any(_values_equal_strict(value, option) for option in allowed_values):
            findings.append(
                {
                    "kind": "enum_violation",
                    "path": path or "$",
                    "actual_type": json_type_name(value),
                    "message": "Value is not in the allowed enum set.",
                }
            )

    # 3. Object validation.
    if isinstance(value, dict):
        required_keys = schema.get("required", [])
        for req_key in required_keys:
            if req_key not in value:
                findings.append(
                    {
                        "kind": "missing_required",
                        "path": _join_path(path, req_key),
                        "parent_path": path,
                        "field": req_key,
                        "message": f"Missing required field '{req_key}'.",
                    }
                )

        properties = schema.get("properties")
        has_properties = isinstance(properties, dict)
        additional_allowed = schema.get("additionalProperties")

        if has_properties:
            for key, prop_schema in properties.items():
                if key in value:
                    _validate_node(
                        value[key],
                        prop_schema,
                        _join_path(path, key),
                        findings,
                        depth + 1,
                    )

            # Report undeclared keys unless additionalProperties: true is explicitly set.
            if additional_allowed is not True:
                for key in sorted(value.keys()):
                    if key not in properties:
                        findings.append(
                            {
                                "kind": "unexpected_field",
                                "path": _join_path(path, key),
                                "parent_path": path,
                                "field": key,
                                "actual_type": json_type_name(value[key]),
                                "message": f"Unexpected field '{key}' not declared in schema.",
                            }
                        )
        elif additional_allowed is False:
            for key in sorted(value.keys()):
                findings.append(
                    {
                        "kind": "unexpected_field",
                        "path": _join_path(path, key),
                        "parent_path": path,
                        "field": key,
                        "actual_type": json_type_name(value[key]),
                        "message": f"Unexpected field '{key}' not permitted by schema.",
                    }
                )

    # 4. Array validation.
    elif isinstance(value, list) and "items" in schema:
        item_schema = schema["items"]
        for idx, item in enumerate(value):
            item_path = f"{path}[{idx}]" if path else f"[{idx}]"
            _validate_node(item, item_schema, item_path, findings, depth + 1)


def detect_schema_drift(
    payload: dict[str, Any],
    expected_schema: dict[str, Any] | None,
) -> list[dict[str, Any]]:
    """Validate payload against expected_schema; empty {} schema is pass-through."""
    if not expected_schema:
        return []

    findings: list[dict[str, Any]] = []
    _validate_node(payload, expected_schema, "", findings, depth=0)
    return findings


def compute_drift_fingerprint(findings: list[dict[str, Any]]) -> str:
    """Compute a deterministic SHA-256 fingerprint ignoring volatile runtime values."""
    normalized = sorted(
        {
            (
                str(f.get("kind", "")),
                _ARRAY_INDEX_RE.sub("[*]", str(f.get("path", ""))),
                json.dumps(f.get("expected_type"), sort_keys=True),
                str(f.get("actual_type", "")),
            )
            for f in findings
        }
    )
    canonical = json.dumps(normalized, separators=(",", ":"), ensure_ascii=True).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()
