"""Presentation of model-written relationship explanations."""

import re

_MODEL_KEYS = re.compile(r"(?<![A-Za-z0-9_$\\])`?([st])\d{1,4}`?(?![A-Za-z0-9_$])")


def clean_model_relation_reason(
    value: str, *, source_label: str = "来源小节", target_label: str = "目标小节",
) -> str:
    """Replace temporary candidate IDs in explanations from earlier models."""
    return _MODEL_KEYS.sub(lambda match: source_label if match[1] == "s" else target_label, value).strip()
