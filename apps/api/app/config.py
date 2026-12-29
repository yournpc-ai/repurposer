"""Application configuration."""

import os
from pathlib import Path
from typing import Literal

from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings, SettingsConfigDict

_REPO_ROOT = Path(__file__).resolve().parents[3]


MINIMAX_FLASH_MODEL = "MiniMax-M3.1-Flash"
DEFAULT_CHAT_MODEL = "DeepSeek-Flash"


class Settings(BaseSettings):
    """Application settings."""

    model_config = SettingsConfigDict(
        env_file=_REPO_ROOT / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    modnet_model_path: Path = Path.home() / ".cache/rookie/models/modnet.onnx"
    object_matting_model_path: Path = Path.home() / ".cache/rookie/models/isnet-general-use.onnx"

    # Text/code LLM provider. Media generation stays with its own providers.
    llm_provider: Literal["minimax", "deepseek", "gemini", "openai", "anthropic"] = "minimax"

    # Minimax
    minimax_api_key: str = Field(default="", repr=False)  # Chat, vision and structured reasoning.
    minimax_generation_api_key: str = Field(default="", repr=False)  # Pay-as-you-go media.
    # Default music synthesis backend for generate_music(provider="auto"):
    # "auto" prefers self-hosted ACE-Step 1.5 when MUSIC_GEN_LOCAL_URL or the
    # production fallback (ROOKIE_PROD_MUSIC_URL + ROOKIE_PROD_API_KEY) is set,
    # and falls back to zero-credit local synthesis otherwise.
    music_generation_provider: Literal["auto", "ace_step", "programmatic", "minimax"] = "auto"
    # Self-hosted RTX 4090 ACE-Step 1.5 + HDemucs sidecar (e.g. http://music-gen:8001).
    music_gen_local_url: str = ""
    # Self-hosted RTX 4090 Qwen3-TTS 1.7B + Qwen3-ForcedAligner sidecar (e.g. http://voice-gen:8002).
    voice_gen_local_url: str = ""
    # Local dev fallback: when local GPU sidecars are absent/unreachable, call the
    # real production /api/v1/music/render & /api/v1/voices/render endpoints using a rookie_... API key.
    rookie_prod_music_url: str = "https://rookie.neuronworks.co.uk"
    rookie_prod_api_key: str = Field(default="", repr=False)
    music_gen_timeout_seconds: float = Field(default=120.0, gt=5.0, le=600.0)
    voice_gen_timeout_seconds: float = Field(default=180.0, gt=5.0, le=600.0)
    minimax_video_model: Literal["MiniMax-H3", "MiniMax-H3-Highspeed", "MiniMax-H3-Lite"] = "MiniMax-H3"
    minimax_cny_per_usd: float = Field(default=7.2, gt=0)
    minimax_model: str = DEFAULT_CHAT_MODEL
    # Fallback MiniMax model for independent video review when the active chat
    # model cannot watch video natively (or explicit override via review_video_provider).
    # Empty disables the MiniMax fallback and keeps the active chat model.
    review_video_model: str = "MiniMax-M4"
    review_video_provider: str = ""  # Optional override: "bai", "gemini", or "minimax"
    review_audio_provider: str = ""  # Optional: "gemini" for lightweight parallel audio-only critic
    review_audio_model: str = "gemini-2.5-flash"
    minimax_reasoning_effort: Literal["low", "medium", "high", "xhigh", "max"] = "xhigh"
    minimax_base_url: str = "https://api.minimax.io/v1"
    minimax_base_gen_url: str = "https://api.minimax.chat/v1"
    # Unified credit markup multiplier applied to all USD provider costs
    # (Chat LLM tokens, TTS, music, image, video, export):
    #   credits = round(cost_usd * CREDITS_COST_MULTIPLIER * 100)
    # 1.5 -> 1.5x cost (~33.3% gross margin, 150 credits per $1 cost).
    # 0.0 disables credit deduction (meter-only).
    credits_cost_multiplier: float = Field(default=1.5, ge=0.0)
    # Startup prefix-cache warmup (批3): one throwaway call per chat agent at
    # API boot seeds the passive prefix cache on one backend pod (forensics
    # 2026-09-27). Fire-and-forget, never blocks startup.
    minimax_warmup_enabled: bool = True
    # Local, opt-in full request/response capture for every text/code provider.
    # Empty = off. The old MINIMAX_JOURNEY_TRACE environment name remains an alias.
    llm_trace_path: str = Field(
        default="",
        validation_alias=AliasChoices("LLM_TRACE_PATH", "MINIMAX_JOURNEY_TRACE"),
    )
    # Unified structured logging (app/observability.py) and lightweight
    # production per-turn trace archiving to private object storage.
    log_format: Literal["auto", "json", "console"] = "auto"
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"
    turn_trace_storage_enabled: bool = True
    turn_trace_storage_prefix: str = "_traces/turns"

    # Operator-managed Skill releases. Each path points to the installed
    # package directory. Keep release directories immutable after activation.
    managed_skill_root: Path | None = None
    managed_skill_versions: dict[str, str] = Field(default_factory=dict)

    # DeepSeek text/code generation. Tool loops are non-thinking until the
    # harness can replay DeepSeek's required historical reasoning_content.
    deepseek_api_key: str = ""

    # Opt-in Gemini native audio-video multimodal adapter for controlled
    # side-by-side comparison. Empty key never affects the default provider.
    gemini_api_key: str = Field(default="", repr=False)
    gemini_model: str = "gemini-2.5-pro"
    gemini_base_url: str = "https://generativelanguage.googleapis.com/v1beta/openai"
    gemini_max_output_tokens: int = Field(default=32768, ge=1, le=65536)

    # OpenAI text/vision/tool client (cloud or Desktop BYOK).
    openai_api_key: str = Field(default="", repr=False)
    openai_model: str = "gpt-4.1"
    openai_base_url: str = "https://api.openai.com/v1"
    openai_max_output_tokens: int = Field(default=32768, ge=1, le=128000)

    # Anthropic (Claude) native Messages API client (cloud or Desktop BYOK).
    anthropic_api_key: str = Field(default="", repr=False)
    anthropic_model: str = "claude-sonnet-4-6"
    anthropic_base_url: str = "https://api.anthropic.com/v1"
    anthropic_max_output_tokens: int = Field(default=16384, ge=1, le=64000)

    # Unified b.ai multi-model gateway (Chat + Image + Video).
    # Empty key keeps b.ai models hidden and disables b.ai routing.
    bai_api_key: str = Field(default="", repr=False)
    bai_base_url: str = "https://api.b.ai/v1"
    bai_image_model: str = "minimax-h3-image"
    bai_image_models: tuple[str, ...] = ("minimax-h3-image", "gpt-image-2")
    bai_video_model: str = "seedance-2.0"
    bai_video_models: tuple[str, ...] = ("seedance-2.6", "seedance-2.0", "seedance-2.0-mini")
    bai_chat_models: tuple[str, ...] = (
        "deepseek-v4.1-flash",
        "gpt-6.3-astra",
        "gpt-6.2-astra",
        "gpt-6.2-sol",
        "claude-opus-5.5",
        "claude-sonnet-5.5",
    )
    deepseek_model: str = "deepseek-flash"
    deepseek_base_url: str = "https://api.deepseek.com"
    deepseek_reasoning_effort: Literal["low", "high", "max"] = "high"
    # Explicit cap: DeepSeek otherwise defaults non-thinking responses to 8K,
    # which truncates large Composition tool arguments before JSON parsing.
    deepseek_max_output_tokens: int = Field(default=32768, ge=1, le=393216)
    # Comma-separated YYYY-MM-DD public holidays treated as off-peak.
    deepseek_offpeak_dates: str = ""
    # Accounting conversion for DeepSeek's CNY price list; override with the
    # deployment's contract/accounting rate when it differs.
    deepseek_cny_per_usd: float = Field(default=7.2, gt=0)

    # Database
    database_url: str = "postgresql+asyncpg://postgres:postgres@localhost:5432/rookie"

    # S3-compatible object storage (Volcengine TOS, AWS S3, MinIO, etc.)
    s3_endpoint_url: str
    s3_bucket_name: str
    s3_access_key_id: str
    s3_secret_access_key: str
    # Optional HTTP(S) proxy for DOWNLOADS only (dev machines behind a
    # throttled direct route: TOS direct ~119KB/s vs proxy ~13MB/s). Empty =
    # direct everywhere (prod default — never set this on the Docker deploy
    # unless the host needs it). Uploads NEVER ride this: the local proxy
    # swallows large-PUT responses (the upload-stall trap), so writes stay
    # on the direct client by construction.
    storage_get_proxy: str = ""
    s3_region: str = "ap-southeast-1"
    s3_public_url: str  # public read base URL, e.g. https://bucket.tos-region.volces.com
    s3_force_path_style: bool = False  # MUST be False for Volcengine TOS
    s3_presign_upload_ttl: int = 900  # presigned PUT URL TTL in seconds

    # API
    api_host: str = "0.0.0.0"
    api_port: int = 8000
    cors_origins: str = os.environ.get(
        "CORS_ORIGINS",
        "http://localhost:3000,http://127.0.0.1:3000,"
        "http://localhost:5173,http://127.0.0.1:5173,"
        "http://localhost:8000,http://127.0.0.1:8000,"
        "https://rookie.neuronworks.co.uk",
    )

    @property
    def cors_origin_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

    # Background worker
    worker_poll_interval: float = 2.0
    # Direction interrupt expiry (期 4): a parked interrupt is auto-answered
    # with its default option after this long — the review tier degrades to
    # best-judgment completion, never a bail and never a permanent park.
    interrupt_expiry_seconds: int = 1800

    # Poison-pill caps (R1 B4a): claims of a queue row beyond the cap flip it
    # to its FAILED terminal instead of re-entering the crash loop. Boundary:
    # attempt == cap is still claimable, attempt > cap is terminal (total
    # executions = cap + 1). Same magnitude as the node-level budgets
    # (NodeBase.retries 0–2). The tick cadence is the backoff — no retry
    # schedule is invented here.
    asset_max_attempts: int = 3
    asset_concurrency: int = Field(default=4, ge=1, le=16)
    render_max_attempts: int = 3
    # Render execution knobs (MG D4 — engineering parameters, deployment-shaped,
    # so env Settings, NOT the configs table; boundary rule = platform/configs.py
    # header §3). render_concurrency caps simultaneous renders per worker process
    # (the contended resource is headless Chrome in the render service; 2 keeps
    # one Chrome crash from stalling the queue while bounding memory).
    # render_timeout_seconds fences one render-service POST (both full-film
    # review renders warming scene-cache and formal worker exports). High-craft
    # 60fps WebGPU path-traced / 3D renders can legitimately run for hours, so
    # the default ceiling is 8 hours (28800s); live disconnect AbortControllers
    # and worker heartbeats govern real health instead of an artificial 30m cut.
    render_concurrency: int = 3
    export_max_running_per_user: int = 2
    export_max_queued_per_user: int = 12
    export_max_queued_global: int = 48
    render_timeout_seconds: int = 28800


    # ASR (faster-whisper, self-hosted — EU/GDPR; CTranslate2, no torch)
    asr_model: str = "base"  # tiny/base/small/medium/large-v3
    asr_device: str = "cpu"  # cpu | cuda
    asr_compute_type: str = "int8"  # int8 (cpu) | float16 (gpu)

    # Web page capture (tools/research/capture.py — URL → web_page asset).
    # chrome_path empty = platform candidates + PATH lookup (resolve_chrome_path
    # is the ONE seat — spike/render/worker never re-derive it). no_sandbox for
    # container workers without user namespaces; keep False on real hosts.
    chrome_path: str = ""
    chrome_no_sandbox: bool = False
    # Capture caps (SSRF browser-level policy): the whole browser session's
    # wall clock, and the policy proxy's per-capture request/byte budgets.
    # ADR-121 B1 re-estimate: the playwright session scroll-preloads (lazy
    # loads fire) and shoots fold + ≤5 sections — heavy animated landing pages
    # (WebGL/video/long scroll) need up to 120s with soft-deadline partial return.
    web_capture_timeout_seconds: float = 120.0
    web_capture_max_requests: int = 500
    web_capture_max_bytes: int = 60 * 1024 * 1024
    # HTML fetch half's body cap (the grounding manifest's source).
    web_capture_html_max_bytes: int = 2 * 1024 * 1024
    # Bounded multi-page website exploration: depth 0 is the entry page(s);
    # depth 1..web_capture_max_depth are model-selected same-origin subpages.
    # Background regex auto-spawning stays off by default so the model picks
    # routes explicitly from the entry page's structured `site_routes` table.
    web_capture_max_depth: int = Field(default=1, ge=0, le=3)
    web_capture_max_subpages_per_origin: int = Field(default=4, ge=0, le=20)
    web_capture_auto_discover: bool = False

    # Video render service (HTML + CDP, apps/render: spec -> MP4)
    render_url: str = "http://localhost:3001/render"
    # Public base of this API, used to absolutize source URLs the render service
    # fetches (video-spec stores relative stream URLs via the storage seam).
    api_public_url: str = "http://localhost:8000"
    # Public base of the web app — OAuth callbacks redirect the browser back here.
    web_public_url: str = "http://localhost:3000"

    # Payments — hosted Stripe Checkout; amounts and credits stay server-side.
    stripe_secret_key: str = ""
    stripe_webhook_secret: str = ""
    # Comma-separated operations recipients. Only the worker needs this value;
    # webhook requests persist the alert outbox without calling Resend inline.
    payment_alert_recipients: str = ""

    @property
    def payment_alert_recipient_list(self) -> list[str]:
        return [
            recipient.strip()
            for recipient in self.payment_alert_recipients.split(",")
            if recipient.strip()
        ]

    # Auth / email
    resend_api_key: str = ""
    from_email: str = "Rookie <no-reply@repurposer.local>"
    jwt_secret_key: str = "dev-secret-change-in-production"
    jwt_expire_days: int = 1
    # Google OAuth Login (toggle + credentials; disabled or empty = button hidden in LoginDialog)
    google_login_enabled: bool = False
    google_client_id: str = ""
    google_client_secret: str = ""
    # GitHub OAuth Login
    github_login_enabled: bool = False
    github_client_id: str = ""
    github_client_secret: str = ""

    # Distribution — channel OAuth (presence-gating: empty = channel hidden in
    # UI, docs/DISTRIBUTION.md §4.1; no feature flags)
    linkedin_client_id: str = ""
    linkedin_client_secret: str = ""
    tiktok_client_key: str = ""
    tiktok_client_secret: str = ""
    # Fernet key for channel token encryption (ADR-031). Empty = plaintext
    # storage with a warning (local dev only); prod must set this.
    channel_credentials_key: str = ""

    def ensure_dirs(self) -> None:
        """No local media directories are used; all persistence is object storage."""


settings = Settings()
