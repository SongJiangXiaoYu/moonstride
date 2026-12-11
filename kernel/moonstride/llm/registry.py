"""Provider registry: preset OpenAI-compatible endpoints + mock + anthropic stub.

A provider is "configured" when an API key is present in ``config.json``
(``providers.<id>.api_key`` or ``model.api_key``) or in the matching environment
variable.
"""

from __future__ import annotations

import os
from typing import Optional

from moonstride.llm.base import Provider
from moonstride.llm.mock import MockProvider
from moonstride.llm.openai_compat import OpenAICompatProvider

# id -> {label, base_url, env_key}
PROVIDERS: dict[str, dict] = {
    "mock": {"label": "Mock (deterministic)", "base_url": None, "env_key": None},
    "openai": {
        "label": "OpenAI",
        "base_url": "https://api.openai.com/v1",
        "env_key": "OPENAI_API_KEY",
    },
    "deepseek": {
        "label": "DeepSeek",
        "base_url": "https://api.deepseek.com/v1",
        "env_key": "DEEPSEEK_API_KEY",
    },
    "qwen-dashscope": {
        "label": "Qwen (DashScope)",
        "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "env_key": "DASHSCOPE_API_KEY",
    },
    "zhipu": {
        "label": "Zhipu (GLM)",
        "base_url": "https://open.bigmodel.cn/api/paas/v4",
        "env_key": "ZHIPU_API_KEY",
    },
    "moonshot-kimi": {
        "label": "Moonshot Kimi",
        "base_url": "https://api.moonshot.cn/v1",
        "env_key": "MOONSHOT_API_KEY",
    },
    "minimax": {
        "label": "MiniMax",
        "base_url": "https://api.minimax.chat/v1",
        "env_key": "MINIMAX_API_KEY",
    },
    "siliconflow": {
        "label": "SiliconFlow",
        "base_url": "https://api.siliconflow.cn/v1",
        "env_key": "SILICONFLOW_API_KEY",
    },
    "custom": {
        "label": "Custom (OpenAI compatible)",
        "base_url": "",
        "env_key": "MOONSTRIDE_API_KEY",
    },
    "xiaomi": {
        "label": "小米 MiMo (Token Plan)",
        "base_url": "https://token-plan-cn.xiaomimimo.com/v1",
        "env_key": "XIAOMI_API_KEY",
    },
    "stepfun": {
        "label": "阶跃星辰 (StepFun)",
        "base_url": "https://api.stepfun.com/v1",
        "env_key": "STEPFUN_API_KEY",
    },
    "doubao": {
        "label": "豆包 (火山方舟)",
        "base_url": "https://ark.cn-beijing.volces.com/api/v3",
        "env_key": "DOUBAO_API_KEY",
    },
    "baichuan": {
        "label": "百川 (Baichuan)",
        "base_url": "https://api.baichuan-ai.com/v1",
        "env_key": "BAICHUAN_API_KEY",
    },
    "01ai": {
        "label": "零一万物 (01.AI)",
        "base_url": "https://api.01.ai/v1",
        "env_key": "YI_API_KEY",
    },
    "tencent": {
        "label": "腾讯混元 (Hunyuan)",
        "base_url": "https://api.hunyuan.cloud.tencent.com/v1",
        "env_key": "HUNYUAN_API_KEY",
    },
    "iflytek": {
        "label": "讯飞星火 (iFlytek Spark)",
        "base_url": "https://spark-api-open.xf-yun.com/v1",
        "env_key": "IFLYTEK_API_KEY",
    },
    "ollama": {
        "label": "Ollama (本地)",
        "base_url": "http://localhost:11434/v1",
        "env_key": "OLLAMA_API_KEY",
    },
    "anthropic": {"label": "Anthropic (stub)", "base_url": None, "env_key": "ANTHROPIC_API_KEY"},
}

# (provider, model id, label)
MODELS: list[tuple[str, str, str]] = [
    ("mock", "mock-1", "Mock Deterministic"),
    ("openai", "gpt-4o", "GPT-4o"),
    ("openai", "gpt-4o-mini", "GPT-4o mini"),
    ("deepseek", "deepseek-chat", "DeepSeek Chat"),
    ("deepseek", "deepseek-reasoner", "DeepSeek Reasoner"),
    ("qwen-dashscope", "qwen-max", "Qwen Max"),
    ("qwen-dashscope", "qwen-plus", "Qwen Plus"),
    ("zhipu", "glm-4-plus", "GLM-4 Plus"),
    ("moonshot-kimi", "moonshot-v1-8k", "Moonshot v1 8K"),
    ("minimax", "MiniMax-Text-01", "MiniMax Text 01"),
    ("siliconflow", "deepseek-ai/DeepSeek-V3", "DeepSeek V3 (SiliconFlow)"),
    ("xiaomi", "mimo-v2.6-pro", "MiMo v2.6 Pro"),
    ("xiaomi", "mimo-v2.6-flash", "MiMo v2.6 Flash"),
    ("stepfun", "step-5", "阶跃星辰 Step-5"),
    ("stepfun", "step-3.7-flash", "阶跃星辰 Step-3.7 Flash"),
    ("stepfun", "step-3.5-flash", "阶跃星辰 Step-3.5 Flash"),
    ("custom", "custom-model", "Custom Model"),
]

# model id -> (input USD per token, output USD per token); unknown models cost 0
PRICES: dict[str, tuple[float, float]] = {
    "mock-1": (0.0, 0.0),
    "gpt-4o": (2.50 / 1_000_000, 10.00 / 1_000_000),
    "gpt-4o-mini": (0.15 / 1_000_000, 0.60 / 1_000_000),
    "deepseek-chat": (0.27 / 1_000_000, 1.10 / 1_000_000),
    "deepseek-reasoner": (0.55 / 1_000_000, 2.19 / 1_000_000),
    "qwen-max": (1.60 / 1_000_000, 6.40 / 1_000_000),
    "qwen-plus": (0.80 / 1_000_000, 2.00 / 1_000_000),
    "glm-4-plus": (0.50 / 1_000_000, 0.50 / 1_000_000),
    "moonshot-v1-8k": (1.00 / 1_000_000, 1.00 / 1_000_000),
    "MiniMax-Text-01": (0.30 / 1_000_000, 1.20 / 1_000_000),
}


class AnthropicProvider(Provider):
    """Adapter stub for the Anthropic Messages API (reserved for M2)."""

    id = "anthropic"
    label = "Anthropic (stub)"
    model = "claude-sonnet"

    def chat(self, messages, tools=None, on_delta=None):
        raise NotImplementedError(
            "anthropic adapter is a v0.1 interface stub — not implemented in v0.1"
        )


def api_key_for(provider_id: str, config) -> Optional[str]:
    """API key from config (providers.<id>.api_key or model.api_key) or env."""
    key = config.get("providers", provider_id, "api_key")
    if isinstance(key, str) and key:
        return key
    model_provider = config.get("model", "provider")
    if model_provider == provider_id:
        key = config.get("model", "api_key")
        if isinstance(key, str) and key:
            return key
    env_key = PROVIDERS.get(provider_id, {}).get("env_key")
    if env_key:
        value = os.environ.get(env_key)
        if value:
            return value
    return None


def is_configured(provider_id: str, config) -> bool:
    return api_key_for(provider_id, config) is not None


def list_providers(config) -> list[dict]:
    return [
        {
            "id": pid,
            "label": spec["label"],
            "configured": bool(pid == "mock" or is_configured(pid, config)),
        }
        for pid, spec in PROVIDERS.items()
    ]


def list_models() -> list[dict]:
    return [{"provider": p, "id": m, "label": label} for p, m, label in MODELS]


def get_provider(config) -> Provider:
    provider_id = config.get("model", "provider", default="mock")
    model_id = config.get("model", "id", default="")

    if provider_id == "mock":
        return MockProvider()
    if provider_id == "anthropic":
        return AnthropicProvider()
    spec = PROVIDERS.get(provider_id)
    if spec is None:
        raise ValueError(f"unknown provider: {provider_id}")

    base_url = config.get("providers", provider_id, "base_url") or spec["base_url"] or ""
    if not base_url:
        raise ValueError(f"provider {provider_id} has no base_url configured")
    api_key = api_key_for(provider_id, config) or ""
    model = model_id or ""
    if not model:
        raise ValueError(f"provider {provider_id} needs config model.id")
    return OpenAICompatProvider(
        base_url=base_url,
        api_key=api_key,
        model=model,
        reasoning_effort=str(config.get("model", "reasoning_effort", default="") or ""),
        context_window=int(config.get("model", "context_window", default=0) or 0),
    )


def provider_id_for_model(model_id: str) -> str | None:
    """Map an explicit model id to its provider preset id (MODELS table)."""
    if not model_id:
        return None
    if model_id.startswith("mock"):
        return "mock"
    for provider, model, _label in MODELS:
        if model == model_id:
            return provider
    return None


def get_model_provider(config, model_id: str, provider_id: str | None = None) -> Provider | None:
    """Build a provider for an explicit model id (advisor / failover / memory_model).

    ``provider_id`` may pin the provider preset (e.g. failover.backup_provider);
    otherwise the model id is resolved through the MODELS table. Returns None
    when the model/provider cannot be resolved or has no API key — callers must
    treat None as "not configured" and degrade honestly (never fake success).
    """
    if not model_id and not provider_id:
        return None
    pid = provider_id or provider_id_for_model(model_id)
    if pid is None:
        return None
    if pid == "mock":
        return MockProvider()
    if pid == "anthropic":
        return AnthropicProvider()
    spec = PROVIDERS.get(pid)
    if spec is None:
        return None
    if not is_configured(pid, config):
        return None
    base_url = config.get("providers", pid, "base_url") or spec["base_url"] or ""
    if not base_url:
        return None
    api_key = api_key_for(pid, config) or ""
    try:
        return OpenAICompatProvider(
            base_url=base_url, api_key=api_key, model=model_id or config.get("model", "id", default="")
        )
    except Exception:  # noqa: BLE001
        return None
