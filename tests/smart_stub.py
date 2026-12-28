"""Deterministic, stateless OpenAI-compatible responses for synthetic test materials."""

from __future__ import annotations

import json


def answer(value=None, *refs, score=0.99):
    return {"value": value, "source_block_ids": list(refs), "confidence": score}


def copy_row(group):
    fields = {}
    for key, blocks in group["cells"].items():
        text = " ".join(b["text"] for b in blocks)
        fields[key] = answer(text or None, *(b["id"] for b in blocks))
    return {"fields": fields}


def order_draft():
    names = ["订单号", "下单时间", "数量", "金额"]
    return {
        "name": "订单明细",
        "name_en": "Orders",
        "structure": "records",
        "schema": [],
        "row_schema": [
            {"key": key, "label": label, "type": kind, "desc": "按原列读取"}
            for key, label, kind in zip(
                ["order_no", "placed_at", "qty", "amount"], names, ["String", "String", "Number", "Number"]
            )
        ],
        "reasons": ["表头下每笔订单独立成行"],
        "sample_rows": [],
    }


def reply(data):
    if data["task"] == "design":
        return order_draft()
    return dict(
        fields={k["key"]: answer() for k in data["schema"]}, rows=[copy_row(row) for row in data["rows"]]
    )


def envelope(result, reason="stop"):
    return {
        "id": "local-test",
        "object": "chat.completion",
        "model": "citegrid-test",
        "created": 1,
        "choices": [
            {
                "index": 0,
                "finish_reason": reason,
                "message": {
                    "role": "assistant",
                    "content": result
                    if isinstance(result, str)
                    else json.dumps(result, ensure_ascii=False, allow_nan=False),
                },
            }
        ],
    }
