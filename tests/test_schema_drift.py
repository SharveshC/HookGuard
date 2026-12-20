import pytest

from app.services.schema_drift import (
    MAX_SCHEMA_DEPTH,
    compute_drift_fingerprint,
    detect_schema_drift,
    validate_schema_definition,
)


def _sample_schema() -> dict:
    return {
        "type": "object",
        "required": ["event", "amount"],
        "properties": {
            "event": {"type": "string", "enum": ["payment.succeeded", "payment.failed"]},
            "amount": {"type": "integer"},
            "paid": {"type": "boolean"},
            "customer": {
                "type": "object",
                "required": ["email"],
                "properties": {"email": {"type": "string"}},
            },
            "items": {
                "type": "array",
                "items": {
                    "type": "object",
                    "required": ["qty"],
                    "properties": {"qty": {"type": "integer"}},
                },
            },
        },
    }


def test_empty_schema_is_pass_through() -> None:
    assert detect_schema_drift({"any": "shape", "nested": {"x": True}}, {}) == []


def test_valid_payload_produces_no_findings() -> None:
    payload = {
        "event": "payment.succeeded",
        "amount": 1200,
        "paid": True,
        "customer": {"email": "dev@example.com"},
        "items": [{"qty": 2}],
    }
    assert detect_schema_drift(payload, _sample_schema()) == []


def test_bool_is_never_integer_or_number() -> None:
    findings = detect_schema_drift({"event": "payment.succeeded", "amount": True}, _sample_schema())
    assert len(findings) == 1
    assert findings[0]["kind"] == "type_mismatch"
    assert findings[0]["expected_type"] == "integer"
    assert findings[0]["actual_type"] == "boolean"

    num_schema = {"type": "object", "properties": {"score": {"type": "number"}}}
    num_findings = detect_schema_drift({"score": False}, num_schema)
    assert num_findings[0]["kind"] == "type_mismatch"
    assert num_findings[0]["actual_type"] == "boolean"


def test_enum_strict_bool_vs_int() -> None:
    enum_schema = {"type": "object", "properties": {"code": {"enum": [0, 1]}}}
    assert detect_schema_drift({"code": 1}, enum_schema) == []
    findings = detect_schema_drift({"code": True}, enum_schema)
    assert len(findings) == 1
    assert findings[0]["kind"] == "enum_violation"


def test_unexpected_field_reported_unless_additional_properties_true() -> None:
    schema = _sample_schema()
    payload = {"event": "payment.succeeded", "amount": 50, "extra_field": "x"}
    findings = detect_schema_drift(payload, schema)
    assert len(findings) == 1
    assert findings[0]["kind"] == "unexpected_field"
    assert findings[0]["path"] == "extra_field"

    permissive = {**schema, "additionalProperties": True}
    assert detect_schema_drift(payload, permissive) == []


def test_nested_path_drift_and_array_items() -> None:
    payload = {
        "event": "payment.succeeded",
        "amount": 50,
        "customer": {"email_addr": "a@b.com"},
        "items": [{"qty": 1}, {"qty": "3"}],
    }
    findings = detect_schema_drift(payload, _sample_schema())
    by_path = {(f["kind"], f["path"]) for f in findings}
    assert ("missing_required", "customer.email") in by_path
    assert ("unexpected_field", "customer.email_addr") in by_path
    assert ("type_mismatch", "items[1].qty") in by_path


def test_fingerprint_ignores_volatile_values_and_array_indices() -> None:
    schema = _sample_schema()
    f1 = detect_schema_drift({"event": "payment.succeeded", "order_amount": "1200"}, schema)
    f2 = detect_schema_drift({"event": "payment.failed", "order_amount": "99999"}, schema)
    assert compute_drift_fingerprint(f1) == compute_drift_fingerprint(f2)

    a1 = [{"kind": "type_mismatch", "path": "items[0].qty", "expected_type": "integer", "actual_type": "string"}]
    a2 = [{"kind": "type_mismatch", "path": "items[7].qty", "expected_type": "integer", "actual_type": "string"}]
    assert compute_drift_fingerprint(a1) == compute_drift_fingerprint(a2)


def test_max_nesting_depth_rejected() -> None:
    deep_payload: dict = {"leaf": 1}
    deep_schema: dict = {"type": "object", "properties": {"leaf": {"type": "integer"}}}
    for _ in range(MAX_SCHEMA_DEPTH + 2):
        deep_payload = {"child": deep_payload}
        deep_schema = {"type": "object", "properties": {"child": deep_schema}}

    with pytest.raises(ValueError, match="maximum nesting depth"):
        validate_schema_definition(deep_schema)

    findings = detect_schema_drift(deep_payload, deep_schema)
    assert any(f["kind"] == "max_depth_exceeded" for f in findings)


def test_invalid_schema_definition_raises() -> None:
    with pytest.raises(ValueError, match="Unsupported JSON Schema type"):
        validate_schema_definition({"type": "decimal"})
    with pytest.raises(ValueError, match="boolean"):
        validate_schema_definition({"additionalProperties": "yes"})
