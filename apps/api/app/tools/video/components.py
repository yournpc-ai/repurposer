"""Validate immutable component sources and collect the private renderer envelope."""
from __future__ import annotations

import json
import time

import httpx

from app.config import settings
from app.editing.schemas import COMPONENT_DEPENDENCIES, Clip, CompositionContent, GeneratorObject
from app.providers.llm.turn_trace import record_component_validation


class ComponentError(ValueError):
    """A bounded component diagnostic safe to return to Chat."""

    def __init__(
        self,
        message: str,
        *,
        source_repairable: bool = False,
        clip_id: str | None = None,
        program_digest: str | None = None,
    ) -> None:
        super().__init__(message)
        self.source_repairable = source_repairable
        self.clip_id = clip_id
        self.program_digest = program_digest

    def at_clip(self, clip: Clip, obj: GeneratorObject) -> ComponentError:
        if self.clip_id is not None:
            return self
        return ComponentError(
            f"clip {clip.clip_id}: {self}",
            source_repairable=self.source_repairable,
            clip_id=clip.clip_id,
            program_digest=obj.program_digest(),
        )


def component_bake_supported() -> bool:
    """Advertise the controlled component editor to Chat."""
    return True


def assert_component_bake_enabled() -> None:
    """Check the public component editing capability."""
    if not component_bake_supported():
        raise ComponentError(
            "remotion-project is disabled because this deployment has no "
            "verified isolated component runner"
        )


async def assert_component_bake_available() -> None:
    """Require both API opt-in and the render runner's measured isolation."""
    assert_component_bake_enabled()
    health_url = settings.render_url.removesuffix("/render") + "/health"
    try:
        async with httpx.AsyncClient(timeout=5.0, trust_env=False) as client:
            response = await client.get(health_url)
        payload = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise ComponentError(
            f"remotion-project runner health could not be verified: {exc}"
        ) from exc
    capability = payload.get("component_bake") if isinstance(payload, dict) else None
    if (
        response.status_code != 200
        or not isinstance(capability, dict)
        or capability.get("enabled") is not True
        or capability.get("isolation") not in (
            "macos-seatbelt-loopback-and-workdir", "linux-sidecar-no-net", "linux-container-no-net", "linux-bwrap-no-net",
        )
    ):
        raise ComponentError(
            "remotion-project is unavailable: the render service reports no active isolated component runner"
        )


def _source_bundle(obj):
    props = obj.project.props if obj.project else obj.parameters
    return {
        "producer": obj.producer, "program_digest": obj.program_digest(),
        "dependencies": COMPONENT_DEPENDENCIES, "output": obj.output.model_dump(mode="json"),
        **({"project": obj.project.model_dump(mode="json")} if obj.project else
           {"code": obj.code, "parameters": obj.parameters}),
        # Preserve Python's numeric spelling (1.0, 1e-07) in historical digests.
        "props_json": json.dumps(props, ensure_ascii=False, sort_keys=True, separators=(",", ":")),
    }


def collect_component_sources(content: CompositionContent) -> dict:
    bundles = {}
    for track in content.timeline.tracks:
        for clip in track.clips:
            obj = clip.object
            if isinstance(obj, GeneratorObject) and obj.producer == "remotion-project":
                digest = obj.program_digest()
                if digest not in bundles:
                    bundles[digest] = _source_bundle(obj)
    return bundles


def has_custom_components(spec):
    return any(c["object"]["kind"] == "custom_component"
               for t in spec.get("tracks", []) for c in t["clips"])


async def validate_component_project(clip: Clip, *, snapshots):
    obj = clip.object
    bundle = _source_bundle(obj)
    started = time.monotonic()
    error = None
    try:
        assert_component_bake_enabled()
        resources = []
        for resource in obj.project.resources if obj.project else []:
            facts = snapshots.get(resource.snapshot_id, {})
            if facts.get("digest") != resource.snapshot_digest or facts.get("kind") != "image":
                raise ComponentError(f"Unresolved fixed resource {resource.path}")
            resources.append({"path":resource.path, "digest":resource.snapshot_digest, "content_type":resource.content_type})
        if obj.project:
            bundle["project"].pop("resources")
            bundle["project"].pop("dependencies")
        bundle["resources"] = resources
        async with httpx.AsyncClient(timeout=10, trust_env=False) as client:
            response = await client.post(settings.render_url.removesuffix("/render") + "/component-validate", json=bundle)
        payload = response.json()
        if not isinstance(payload, dict):
            raise ComponentError("Malformed component validation response")
        if response.status_code != 200:
            raise ComponentError(str(payload.get("error", "Component validation failed"))[:4000],
                                 source_repairable=response.status_code in (400, 422) and payload.get("source_repairable") is True)
        if (payload.get("ok") is not True or payload.get("program_digest") != bundle["program_digest"]
                or payload.get("dependencies") != COMPONENT_DEPENDENCIES):
            raise ComponentError("Component validation response has the wrong identity")
    except (ValueError, httpx.HTTPError) as exc:
        error = exc if isinstance(exc, ComponentError) else ComponentError(f"Component validation failed: {exc}")
        raise error.at_clip(clip, obj) from exc
    finally:
        record_component_validation(clip_id=clip.clip_id, program_digest=bundle["program_digest"],
                                    duration_ms=round((time.monotonic() - started) * 1000), ok=error is None,
                                    source_repairable=bool(error and error.source_repairable), error=str(error) if error else None)
