"""Stripe payment adapter — hosted Checkout → exactly-once credit purchase.

Long-term contract: docs/PAYMENTS.md. Stripe owns fiat payment facts,
``payment_orders`` owns the internal purchase snapshot, and the credits ledger
remains the only writer of wallet movements.
"""

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit
from uuid import UUID

import stripe
import structlog
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.tables import PaymentOrder, User, now_utc
from app.platform import payment_webhooks
from app.platform.billing import purchase_credits

logger = structlog.get_logger()


class PaymentError(Exception):
    """Base payment error with a stable wire/log code."""

    code = "payments.error"


class PaymentConfigurationError(PaymentError):
    code = "payments.not_configured"


class PaymentPackageNotFound(PaymentError):
    code = "payments.package_not_found"


class PaymentAmountInvalid(PaymentError):
    code = "payments.amount_invalid"


class PaymentProviderError(PaymentError):
    code = "payments.checkout_failed"


class InvalidStripeSignature(PaymentError):
    code = "payments.invalid_signature"


@dataclass(frozen=True)
class CreditPackage:
    key: str
    amount_minor: int
    currency: str
    credits: int


@dataclass(frozen=True)
class _PackageSpec:
    amount_minor: int
    currency: str
    credits: int


@dataclass(frozen=True)
class CustomTopupPolicy:
    currency: str
    min_amount_minor: int
    max_amount_minor: int
    credits_per_major: int


# Server-defined presets and custom amounts share the same inline-price path.
# Values are minor units and credits; no Stripe Product/Price config exists.
PACKAGE_REGISTRY = {
    "starter": _PackageSpec(amount_minor=1000, currency="usd", credits=1000),
    "topup_20": _PackageSpec(amount_minor=2000, currency="usd", credits=2000),
    "topup_50": _PackageSpec(amount_minor=5000, currency="usd", credits=5000),
}

CUSTOM_TOPUP_KEY = "custom"
CUSTOM_TOPUP_CREDITS_PER_MINOR = 1
CUSTOM_TOPUP_POLICY = CustomTopupPolicy(
    currency="usd",
    min_amount_minor=100,
    max_amount_minor=100000,
    credits_per_major=CUSTOM_TOPUP_CREDITS_PER_MINOR * 100,
)
ALLOWED_PAYMENT_METHOD_TYPES: tuple[str, ...] = (
    "card",
    "link",
    "alipay",
    "paypal",
)

DEFAULT_RETURN_PATH = "/home"
_ALLOWED_RETURN_PREFIXES = (
    "/home",
    "/projects",
    "/assets",
    "/personas",
    "/presets",
    "/brand-template",
    "/settings",
)


def _normalize_return_path(
    return_path: str | None,
) -> tuple[str, list[tuple[str, str]]]:
    """Restrict Checkout return destinations to safe, app-internal relative routes."""
    if not return_path:
        return DEFAULT_RETURN_PATH, []
    raw = return_path.strip()
    if not raw or "\\" in raw or any(ord(ch) < 32 or ord(ch) == 127 for ch in raw):
        return DEFAULT_RETURN_PATH, []
    parsed = urlsplit(raw)
    if (
        parsed.scheme
        or parsed.netloc
        or not parsed.path.startswith("/")
        or parsed.path.startswith("//")
        or ".." in parsed.path.split("/")
    ):
        return DEFAULT_RETURN_PATH, []
    path = parsed.path
    if not any(
        path == prefix or path.startswith(f"{prefix}/")
        for prefix in _ALLOWED_RETURN_PREFIXES
    ):
        return DEFAULT_RETURN_PATH, []
    query = [
        (key, value)
        for key, value in parse_qsl(parsed.query, keep_blank_values=False)
        if key not in {"checkout", "order_id"}
    ]
    return path, query


def _checkout_return_url(
    base: str,
    return_path: str | None,
    *,
    outcome: str,
    order_id: UUID,
) -> str:
    path, query = _normalize_return_path(return_path)
    full_query = [*query, ("checkout", outcome), ("order_id", str(order_id))]
    return f"{base.rstrip('/')}{path}?{urlencode(full_query)}"


def _custom_package(amount_minor: int) -> CreditPackage:
    policy = CUSTOM_TOPUP_POLICY
    if not policy.min_amount_minor <= amount_minor <= policy.max_amount_minor:
        raise PaymentAmountInvalid()
    return CreditPackage(
        key=CUSTOM_TOPUP_KEY,
        amount_minor=amount_minor,
        currency=policy.currency,
        credits=amount_minor * CUSTOM_TOPUP_CREDITS_PER_MINOR,
    )


def _checkout_line_items(package: CreditPackage) -> list[dict[str, Any]]:
    return [
        {
            "price_data": {
                "currency": package.currency,
                "unit_amount": package.amount_minor,
                "product_data": {"name": f"{package.credits} credits"},
            },
            "quantity": 1,
        }
    ]


def list_credit_packages() -> list[CreditPackage]:
    """Server-defined presets; the frontend never receives a second price list."""
    return [
        CreditPackage(
            key=key,
            amount_minor=spec.amount_minor,
            currency=spec.currency,
            credits=spec.credits,
        )
        for key, spec in PACKAGE_REGISTRY.items()
    ]


def _package(package_key: str) -> CreditPackage:
    for package in list_credit_packages():
        if package.key == package_key:
            return package
    raise PaymentPackageNotFound()


def _order_log_fields(order: PaymentOrder) -> dict[str, Any]:
    """Non-sensitive order facts shared by every payment lifecycle log."""
    return {
        "order_id": str(order.id),
        "user_id": str(order.user_id),
        "package_key": order.package_key,
        "order_status": order.status,
        "livemode": order.livemode,
        "amount_minor": int(order.amount_minor),
        "currency": order.currency,
        "credits": int(order.credits),
        "checkout_session_id": order.provider_checkout_session_id,
    }


def _configured_livemode() -> bool:
    key = settings.stripe_secret_key.strip()
    if key.startswith(("sk_test_", "rk_test_")):
        return False
    if key.startswith(("sk_live_", "rk_live_")):
        return True
    logger.error("stripe_environment_invalid", secret_key_present=bool(key))
    raise PaymentConfigurationError()


async def create_checkout_session(
    db: AsyncSession,
    *,
    user: User,
    package_key: str | None = None,
    amount_minor: int | None = None,
    return_path: str | None = None,
) -> tuple[PaymentOrder, str]:
    """Persist the order before exposing a payable Checkout Session."""
    if (package_key is None) == (amount_minor is None):
        raise PaymentAmountInvalid()
    if amount_minor is not None:
        package = _custom_package(amount_minor)
    else:
        assert package_key is not None
        package = _package(package_key)
    livemode = _configured_livemode()
    stripe.api_key = settings.stripe_secret_key.strip()

    order = PaymentOrder(
        user_id=user.id,
        package_key=package.key,
        provider="stripe",
        livemode=livemode,
        amount_minor=package.amount_minor,
        currency=package.currency,
        credits=package.credits,
        status="pending",
    )
    db.add(order)
    await db.commit()
    logger.info("stripe_order_pending", **_order_log_fields(order))

    base = settings.web_public_url.rstrip("/")
    metadata = {"order_id": str(order.id), "package_key": package.key}
    provider_session_id: str | None = None
    try:
        session = await stripe.checkout.Session.create_async(
            mode="payment",
            allowed_payment_method_types=list(ALLOWED_PAYMENT_METHOD_TYPES),
            line_items=_checkout_line_items(package),
            client_reference_id=str(user.id),
            customer_email=user.email,
            metadata=metadata,
            payment_intent_data={"metadata": metadata},
            success_url=_checkout_return_url(
                base, return_path, outcome="success", order_id=order.id
            ),
            cancel_url=_checkout_return_url(
                base, return_path, outcome="cancelled", order_id=order.id
            ),
            idempotency_key=f"checkout:{order.id}",
        )
        provider_session_id = session.id
        if not session.url:
            raise PaymentProviderError()
    except stripe.error.StripeError as e:
        order.status = "failed"
        await db.commit()
        logger.warning(
            "stripe_checkout_failed",
            **_order_log_fields(order),
            provider_request_id=getattr(e, "request_id", None),
            provider_http_status=getattr(e, "http_status", None),
            error_type=type(e).__name__,
            error_code=e.code,
            error_param=e.param,
            error_message=str(e)[:500],
        )
        raise PaymentProviderError() from e
    except PaymentProviderError:
        order.status = "failed"
        await db.commit()
        logger.warning(
            "stripe_checkout_failed",
            **_order_log_fields(order),
            provider_session_id=provider_session_id,
            error_type="MissingCheckoutURL",
            error_code="missing_checkout_url",
        )
        raise

    order.provider_checkout_session_id = session.id
    await db.commit()
    logger.info("stripe_checkout_created", **_order_log_fields(order))
    return order, session.url


async def get_order_for_user(
    db: AsyncSession, *, order_id: UUID, user_id: UUID
) -> PaymentOrder | None:
    """Owner-scoped order read; never a payment or credit trigger."""
    return (
        await db.execute(
            select(PaymentOrder).where(
                PaymentOrder.id == order_id,
                PaymentOrder.user_id == user_id,
            )
        )
    ).scalar_one_or_none()


def session_mismatch(
    order: PaymentOrder,
    session: dict[str, Any],
    *,
    event_livemode: bool | None,
    configured_livemode: bool,
) -> str | None:
    """Pure cross-check between a signed Stripe Session and its internal order."""
    metadata = session.get("metadata") or {}
    if event_livemode != configured_livemode or order.livemode != event_livemode:
        return "livemode_mismatch"
    if order.provider != "stripe" or session.get("object") != "checkout.session":
        return "provider_mismatch"
    if session.get("id") != order.provider_checkout_session_id:
        return "checkout_session_mismatch"
    if metadata.get("order_id") != str(order.id):
        return "order_metadata_mismatch"
    if metadata.get("package_key") != order.package_key:
        return "package_mismatch"
    if session.get("client_reference_id") != str(order.user_id):
        return "user_mismatch"
    if session.get("amount_total") != order.amount_minor:
        return "amount_mismatch"
    if str(session.get("currency") or "").lower() != order.currency:
        return "currency_mismatch"
    return None


def _ignored(reason: str, **log_fields: Any) -> dict[str, Any]:
    logger.info("stripe_webhook_ignored", reason=reason, **log_fields)
    return {"received": True, "ignored": reason}


async def _record_rejected_delivery(
    db: AsyncSession,
    *,
    payload: bytes,
    signature_valid: bool,
    reason_code: str,
    response_status: int,
) -> None:
    """Rejection audit is best-effort; it never hides the security response."""
    try:
        await payment_webhooks.record_rejected_delivery(
            db,
            payload=payload,
            signature_valid=signature_valid,
            reason_code=reason_code,
            response_status=response_status,
        )
    except Exception:  # noqa: BLE001 — preserve the original auth/config result
        await db.rollback()
        logger.exception("payment_webhook_rejection_audit_failed", reason_code=reason_code)


async def process_stripe_webhook(
    db: AsyncSession, *, payload: bytes, signature: str | None
) -> dict[str, Any]:
    """Verify, durably audit and apply one Stripe event exactly once."""
    secret = settings.stripe_webhook_secret.strip()
    if not signature:
        logger.warning("stripe_webhook_signature_missing", payload_bytes=len(payload))
        raise InvalidStripeSignature()
    if not secret:
        logger.error("stripe_webhook_not_configured", payload_bytes=len(payload))
        await _record_rejected_delivery(
            db,
            payload=payload,
            signature_valid=False,
            reason_code="webhook_not_configured",
            response_status=503,
        )
        raise PaymentConfigurationError()
    try:
        event = stripe.Webhook.construct_event(payload, signature, secret)
    except stripe.error.SignatureVerificationError as e:
        logger.warning("stripe_webhook_signature_invalid", payload_bytes=len(payload))
        await _record_rejected_delivery(
            db,
            payload=payload,
            signature_valid=False,
            reason_code="invalid_signature",
            response_status=400,
        )
        raise InvalidStripeSignature() from e
    except ValueError as e:
        logger.warning("stripe_webhook_payload_invalid", payload_bytes=len(payload))
        await _record_rejected_delivery(
            db,
            payload=payload,
            signature_valid=False,
            reason_code="payload_invalid",
            response_status=400,
        )
        raise InvalidStripeSignature() from e

    data = event.to_dict()
    event_id = str(data.get("id") or "")
    event_type = str(data.get("type") or "")
    if not event_id:
        logger.warning("stripe_webhook_event_invalid", reason="missing_event_id")
        await _record_rejected_delivery(
            db,
            payload=payload,
            signature_valid=True,
            reason_code="missing_event_id",
            response_status=400,
        )
        raise InvalidStripeSignature()

    session = (data.get("data") or {}).get("object") or {}
    if isinstance(session, dict):
        metadata = session.get("metadata") or {}
        checkout_session_id = session.get("id")
    else:
        metadata = {}
        checkout_session_id = None
    if not isinstance(metadata, dict):
        metadata = {}
    try:
        audit_order_id = UUID(str(metadata.get("order_id") or ""))
    except ValueError:
        audit_order_id = None
    logger.info(
        "stripe_webhook_received",
        event_id=event_id,
        event_type=event_type,
        event_livemode=data.get("livemode"),
    )
    payload_matches = await payment_webhooks.begin_verified_event(
        db,
        event_id=event_id,
        event_type=event_type,
        event_livemode=(
            data.get("livemode") if isinstance(data.get("livemode"), bool) else None
        ),
        payload=payload,
        order_id=audit_order_id,
        checkout_session_id=(
            checkout_session_id if isinstance(checkout_session_id, str) else None
        ),
    )
    if not payload_matches:
        result = _ignored(
            "event_payload_mismatch", event_id=event_id, event_type=event_type
        )
        await payment_webhooks.finish_verified_event(
            db,
            event_id=event_id,
            status="ignored",
            reason_code="event_payload_mismatch",
            response_status=200,
        )
        return result

    try:
        result = await _process_verified_stripe_event(
            db, data=data, event_id=event_id, event_type=event_type
        )
        reason_code = result.get("ignored") or (
            "duplicate" if result.get("duplicate") else None
        )
        await payment_webhooks.finish_verified_event(
            db,
            event_id=event_id,
            status="ignored" if reason_code else "processed",
            reason_code=reason_code,
            response_status=200,
        )
        return result
    except Exception as exc:
        await db.rollback()
        reason_code = exc.code if isinstance(exc, PaymentError) else "internal_error"
        try:
            await payment_webhooks.finish_verified_event(
                db,
                event_id=event_id,
                status="failed",
                reason_code=reason_code,
                response_status=(
                    503 if isinstance(exc, PaymentConfigurationError) else 500
                ),
            )
        except Exception:  # noqa: BLE001 — retain the original processing failure
            await db.rollback()
            logger.exception("payment_webhook_failure_audit_failed", event_id=event_id)
        raise


async def _process_verified_stripe_event(
    db: AsyncSession, *, data: dict[str, Any], event_id: str, event_type: str
) -> dict[str, Any]:
    """Apply a verified event; its caller owns receipt finalization."""
    if event_type not in {"checkout.session.completed", "checkout.session.expired"}:
        return _ignored("unsupported_event", event_id=event_id, event_type=event_type)

    session = (data.get("data") or {}).get("object") or {}
    if not isinstance(session, dict):
        return _ignored("invalid_session", event_id=event_id)
    metadata = session.get("metadata") or {}
    try:
        order_id = UUID(str(metadata.get("order_id") or ""))
    except ValueError:
        return _ignored("order_not_found", event_id=event_id)

    order = (
        await db.execute(
            select(PaymentOrder).where(PaymentOrder.id == order_id).with_for_update()
        )
    ).scalar_one_or_none()
    if order is None:
        return _ignored("order_not_found", event_id=event_id, order_id=str(order_id))

    mismatch = session_mismatch(
        order,
        session,
        event_livemode=data.get("livemode"),
        configured_livemode=_configured_livemode(),
    )
    if mismatch:
        logger.warning(
            "stripe_webhook_validation_failed",
            **_order_log_fields(order),
            event_id=event_id,
            reason=mismatch,
            provider_session_id=session.get("id"),
            provider_amount_total=session.get("amount_total"),
            provider_currency=session.get("currency"),
            provider_payment_status=session.get("payment_status"),
        )
        return {"received": True, "ignored": mismatch}

    if event_type == "checkout.session.expired":
        if order.status == "pending":
            order.status = "expired"
            await db.commit()
            logger.info("stripe_order_expired", **_order_log_fields(order), event_id=event_id)
        else:
            _ignored(
                "expired_order_not_pending",
                **_order_log_fields(order),
                event_id=event_id,
            )
        return {"received": True, "status": order.status}

    if session.get("payment_status") != "paid":
        return _ignored(
            "payment_not_paid",
            **_order_log_fields(order),
            event_id=event_id,
            provider_payment_status=session.get("payment_status"),
        )
    if order.status == "paid":
        if order.credit_transaction_id is None:
            logger.error(
                "stripe_order_invariant_failed",
                **_order_log_fields(order),
                event_id=event_id,
                invariant="paid_without_credit_transaction",
            )
            raise RuntimeError(f"paid payment order {order.id} has no credit transaction")
        logger.info(
            "stripe_webhook_duplicate",
            **_order_log_fields(order),
            event_id=event_id,
            credit_transaction_id=str(order.credit_transaction_id),
        )
        return {"received": True, "status": "paid", "duplicate": True}
    if order.credit_transaction_id is not None:
        logger.error(
            "stripe_order_invariant_failed",
            **_order_log_fields(order),
            event_id=event_id,
            invariant="unpaid_with_credit_transaction",
            credit_transaction_id=str(order.credit_transaction_id),
        )
        raise RuntimeError(f"unpaid payment order {order.id} already has a credit transaction")
    # An expired marker may win an out-of-order delivery race; a verified paid
    # Session is the stronger fact. The reverse transition remains forbidden.
    if order.status not in {"pending", "expired"}:
        return _ignored(
            "invalid_order_state", **_order_log_fields(order), event_id=event_id
        )

    credit_fields = _order_log_fields(order)
    logger.info("stripe_order_crediting", **credit_fields, event_id=event_id)
    try:
        transaction = await purchase_credits(
            db,
            user_id=order.user_id,
            order_id=order.id,
            provider_event_id=event_id,
            amount=int(order.credits),
        )
        created = data.get("created")
        order.paid_at = (
            datetime.fromtimestamp(int(created), UTC)
            if isinstance(created, int | float)
            else now_utc()
        )
        order.credited_at = now_utc()
        order.status = "paid"
        order.credit_transaction_id = transaction.id
        payment_intent = session.get("payment_intent")
        if isinstance(payment_intent, dict):
            payment_intent = payment_intent.get("id")
        order.provider_payment_intent_id = (
            payment_intent if isinstance(payment_intent, str) else None
        )
        await db.commit()
    except Exception:
        logger.exception("stripe_order_credit_failed", **credit_fields, event_id=event_id)
        raise
    logger.info(
        "stripe_order_paid",
        **_order_log_fields(order),
        event_id=event_id,
        credit_transaction_id=str(transaction.id),
        payment_intent_id=order.provider_payment_intent_id,
    )
    return {"received": True, "status": "paid"}
