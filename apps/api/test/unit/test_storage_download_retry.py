"""Unit tests for storage.py download retry and proxy-to-direct fallback."""

from __future__ import annotations

import io
from unittest.mock import MagicMock

import pytest
from botocore.exceptions import ClientError, ReadTimeoutError

from app.providers import storage


class _FailingBody:
    def __init__(self, exc: Exception):
        self._exc = exc
        self.closed = False

    def read(self) -> bytes:
        raise self._exc

    def close(self) -> None:
        self.closed = True


class _OkBody(io.BytesIO):
    def __init__(self, data: bytes):
        super().__init__(data)
        self.closed_flag = False

    def close(self) -> None:
        self.closed_flag = True
        super().close()


@pytest.mark.asyncio
async def test_read_falls_back_from_proxy_to_direct_on_stream_timeout(monkeypatch):
    monkeypatch.setattr(storage, "is_local_storage", lambda: False)
    monkeypatch.setattr(storage.settings, "s3_bucket_name", "test-bucket")
    monkeypatch.setattr(storage.settings, "storage_get_proxy", "http://127.0.0.1:6152")

    failing_body = _FailingBody(ReadTimeoutError(endpoint_url=None, error="Read timed out."))
    ok_body = _OkBody(b"hello-tos")

    proxy_client = MagicMock()
    proxy_client.get_object.return_value = {"Body": failing_body}
    direct_client = MagicMock()
    direct_client.get_object.return_value = {"Body": ok_body}

    monkeypatch.setattr(storage, "_get_s3_download_client", lambda: proxy_client)
    monkeypatch.setattr(storage, "_get_s3_client", lambda: direct_client)

    data = await storage.read("user/sample.png")
    assert data == b"hello-tos"
    assert proxy_client.get_object.call_count == 1
    assert direct_client.get_object.call_count == 1
    assert failing_body.closed is True
    assert ok_body.closed_flag is True


@pytest.mark.asyncio
async def test_read_does_not_retry_on_404_client_error(monkeypatch):
    monkeypatch.setattr(storage, "is_local_storage", lambda: False)
    monkeypatch.setattr(storage.settings, "s3_bucket_name", "test-bucket")
    monkeypatch.setattr(storage.settings, "storage_get_proxy", "http://127.0.0.1:6152")

    not_found = ClientError(
        {"Error": {"Code": "NoSuchKey", "Message": "Missing"}, "ResponseMetadata": {"HTTPStatusCode": 404}},
        "GetObject",
    )
    proxy_client = MagicMock()
    proxy_client.get_object.side_effect = not_found
    direct_client = MagicMock()

    monkeypatch.setattr(storage, "_get_s3_download_client", lambda: proxy_client)
    monkeypatch.setattr(storage, "_get_s3_client", lambda: direct_client)

    with pytest.raises(ClientError):
        await storage.read("user/missing.png")
    assert proxy_client.get_object.call_count == 1
    assert direct_client.get_object.call_count == 0


@pytest.mark.asyncio
async def test_download_to_temp_falls_back_to_direct_on_proxy_timeout(monkeypatch):
    monkeypatch.setattr(storage, "is_local_storage", lambda: False)
    monkeypatch.setattr(storage.settings, "s3_bucket_name", "test-bucket")
    monkeypatch.setattr(storage.settings, "storage_get_proxy", "http://127.0.0.1:6152")

    proxy_client = MagicMock()
    proxy_client.download_file.side_effect = ReadTimeoutError(endpoint_url=None, error="Read timed out.")

    def _write_direct(bucket, key, dest):
        with open(dest, "wb") as f:
            f.write(b"video-bytes")

    direct_client = MagicMock()
    direct_client.download_file.side_effect = _write_direct

    monkeypatch.setattr(storage, "_get_s3_download_client", lambda: proxy_client)
    monkeypatch.setattr(storage, "_get_s3_client", lambda: direct_client)

    path = await storage.download_to_temp("user/clip.mp4")
    try:
        assert path is not None
        assert path.read_bytes() == b"video-bytes"
        assert proxy_client.download_file.call_count == 1
        assert direct_client.download_file.call_count == 1
    finally:
        if path is not None:
            path.unlink(missing_ok=True)
