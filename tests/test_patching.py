import copy

import pytest

from app.services.patching import (
    apply_patch_operations,
    coerce_value,
    evaluate_patch_on_payload,
    order_operations,
    propose_patch,
)
from app.services.schema_drift import detect_schema_drift


def _schema() -> dict:
    return {
        "type": "object",
        "required": ["event", "amount"],
        "properties": {
            "event": {"type": "string"},
            "amount": {"type": "integer"},
        },
    }


@pytest.mark.parametrize(
    ("raw", "target", "expected"),
    [
        ("1200", "integer", 1200),
        ("-42", "integer", -42),
        ("12.50", "number", 12.5),
        (10, "number", 10.0),
        ("true", "boolean", True),
        ("FALSE", "boolean", False),
        (99, "string", "99"),
        (True, "string", "true"),
        (3.5, "string", "3.5"),
    ],
)
def test_lossless_coercions(raw: object, target: str, expected: object) -> None:
    ok, converted = coerce_value(raw, target)
    assert ok is True
    assert converted == expected
    assert type(converted) is type(expected)


@pytest.mark.parametrize(
    ("raw", "target"),
    [
        ("12.5", "integer"),
        ("abc", "integer"),
        ("", "integer"),
        (True, "integer"),
        (False, "number"),
        ("", "number"),
        ("NaN", "number"),
        ("Infinity", "number"),
        (float("nan"), "number"),
        (float("inf"), "number"),
        (float("-inf"), "number"),
        (float("nan"), "string"),
        ("1", "boolean"),
        (0, "boolean"),
        ("yes", "boolean"),
        ({"a": 1}, "string"),
        (None, "string"),
    ],
)
def test_lossy_and_non_finite_coercions_rejected(raw: object, target: str) -> None:
    ok, _ = coerce_value(raw, target)
    assert ok is False


def test_operation_ordering_and_post_rename_coerce() -> None:
    schema = _schema()
    raw = {"event": "payment.succeeded", "order_amount": "1200"}
    raw_snapshot = copy.deepcopy(raw)
    findings = detect_schema_drift(raw, schema)

    ops, is_safe = propose_patch(raw, schema, findings)
    assert is_safe is True
    assert ops == [
        {"op": "rename", "source_path": "order_amount", "target_path": "amount"},
        {"op": "coerce_type", "path": "amount", "target_type": "integer"},
    ]

    patched, valid, apply_errors, val_errors = evaluate_patch_on_payload(raw, ops, schema)
    assert valid is True
    assert not apply_errors and not val_errors
    assert patched == {"event": "payment.succeeded", "amount": 1200}
    assert raw == raw_snapshot  # raw_payload immutability


def test_explicit_order_operations() -> None:
    unordered = [
        {"op": "remove_field", "path": "extra"},
        {"op": "set_default", "path": "currency", "value": "USD"},
        {"op": "coerce_type", "path": "amount", "target_type": "integer"},
        {"op": "rename", "source_path": "order_amount", "target_path": "amount"},
    ]
    ordered = order_operations(unordered)
    assert [o["op"] for o in ordered] == ["rename", "coerce_type", "set_default", "remove_field"]


def test_set_default_skips_existing_key_including_none() -> None:
    out, errs = apply_patch_operations(
        {"currency": None, "status": "ok"},
        [
            {"op": "set_default", "path": "currency", "value": "USD"},
            {"op": "set_default", "path": "country", "value": "IN"},
        ],
    )
    assert errs == []
    assert out == {"currency": None, "status": "ok", "country": "IN"}


def test_ambiguous_rename_refuses_auto_apply() -> None:
    schema = _schema()
    payload = {"event": "payment.succeeded", "order_amount": 100, "tax_amount": 20}
    findings = detect_schema_drift(payload, schema)
    _, is_safe = propose_patch(payload, schema, findings)
    assert is_safe is False


def test_unconvertible_value_refuses_auto_apply_and_fails_revalidation() -> None:
    schema = _schema()
    payload = {"event": "payment.succeeded", "order_amount": "abc"}
    findings = detect_schema_drift(payload, schema)
    _, is_safe = propose_patch(payload, schema, findings)
    assert is_safe is False

    _, valid, _, val_errors = evaluate_patch_on_payload(
        payload,
        [{"op": "rename", "source_path": "order_amount", "target_path": "amount"}],
        schema,
    )
    assert valid is False
    assert val_errors
