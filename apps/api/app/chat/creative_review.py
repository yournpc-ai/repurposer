"""Creative receipts on existing Chat messages and immutable composition versions."""

from __future__ import annotations

import re
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field
from sqlalchemy import select

from app.editing.sources import snapshot_accessible_in_project
from app.models.schemas import (
    CreativeCommitments,
    CreativeDecision,
    CreativeState,
    ProposalRef,
    canonical_json_hash,
    seal_creative_state,
)
from app.models.tables import (
    Composition,
    CompositionVersion,
    Conversation,
    Message,
    Output,
    Project,
    SourceSnapshot,
)


class Review(BaseModel):
    basis: CreativeCommitments
    composition_id: UUID | None = None
    version_id: UUID | None = None
    pending: ProposalRef | None = None
    revision_source: ProposalRef | None = None
    unresolved: list[str] = Field(default_factory=list)
    decision: CreativeDecision | None = None
    status: Literal[
        "discussion",
        "pending",
        "style",
        "approved",
        "direct",
        "edit",
        "stale",
        "ambiguous",
        "duplicate",
    ] = "discussion"
    goal: dict = Field(default_factory=dict)
    file_request: UUID | None = None

    @property
    def can_make(self):
        return (
            self.status in {"approved", "edit", "direct"}
            and self.basis.limit != "script"
            and not self.unresolved
        )

    @property
    def single_operation(self) -> str | None:
        if self.decision and self.decision.kind == "operation":
            return self.decision.operation
        return None

    def stamp(self, row):
        row.intent = {**(row.intent or {}), "creative_review": self.model_dump(mode="json")}


def from_message(row):
    raw = (row.intent or {}).get("creative_review") if row else None
    return Review.model_validate(raw) if raw else None


def _proposal(row, ref, basis):
    proposal = (row.intent or {}).get("proposal") if row else None
    block = (
        next(
            (
                b
                for b in row.blocks or []
                if b.get("kind") == "director_script" and b.get("id") == ref.document_id
            ),
            None,
        )
        if row
        else None
    )
    if not (
        row
        and row.role == "assistant"
        and row.conversation_id == ref.conversation_id
        and row.id == ref.message_id
        and proposal
        and block
        and proposal["work_id"] == str(basis.work_id)
        and proposal["project_id"] == str(basis.project_id)
        and proposal["scope"] == ref.scope
        and proposal["base_version_id"]
        == (str(ref.base_version_id) if ref.base_version_id else None)
        and canonical_json_hash({"proposal": proposal, "block": block, "prose": row.content})
        == ref.digest
    ):
        raise ValueError("The original creative proposal is unavailable or changed.")
    return {"message_id": str(row.id), "document": block, "invitation": row.content, **proposal}


async def _source(db, project, sid):
    snap = await db.get(SourceSnapshot, sid)
    if not snapshot_accessible_in_project(snap, owner_id=project.user_id, project_id=project.id):
        raise ValueError("Select a fixed source from this project or the owner's library.")
    return snap


class FrameQuoteMismatch(ValueError):
    """Only the attachment's shot citation needs correction."""


async def proposal_material(db, project, opening_id, review, args):
    """Verify the drawing, receipt and bytes before attaching a proposal."""
    from app.chat.style_frames import check_base, check_receipt
    from app.tools.video.style_frames import png_bytes

    if args.frame_ids:
        await check_base(db, project, review)
    if args.frame_quotes and (
        len(args.frame_quotes) != len(set(args.frame_ids))
        or any(not q.strip() or len(q) > 500 or q not in args.document.content.strip() for q in args.frame_quotes)
    ):
        raise FrameQuoteMismatch(
            "Use one short exact quote from the document per frame. Correct frame_quotes only. "
            "Repeat the full proposal and user-facing invitation. Internal retries are invisible to the user."
        )
    frames = []
    ids = set(args.evidence_ids)
    for sid in dict.fromkeys(args.frame_ids):
        snap = await _source(db, project, sid)
        meta = (snap.meta or {}).get("proposal_frame") or {}
        if not (
            snap.kind == "image"
            and snap.origin_project_id == project.id
            and meta.get("opening_id") == str(opening_id)
            and meta.get("work_id") == str(review.basis.work_id)
            and meta.get("base_version_id")
            == (str(review.version_id) if review.version_id else None)
        ):
            raise ValueError("Use a frame prepared for this proposal and version.")
        frame, _ = await check_receipt(db, project, snap)
        await png_bytes(snap)
        if any(item["digest"] == frame.digest for item in frames):
            raise ValueError("These pictures are identical. Show the shot once.")
        ids.update(frame.sources)
        frames.append(frame.model_dump(mode="json"))
    if args.review_scope == "style" and not frames:
        raise ValueError("Style approval requires a presented proposal frame.")
    evidence = {}
    for sid in sorted(ids):
        snap = await _source(db, project, sid)
        evidence[str(sid)] = snap.digest
    return {"frames": frames, "evidence": evidence}


def present(review, row, args, material):
    block = row.blocks[0]
    if material["frames"]:
        block = {**block, "review_scope": args.review_scope, "frames": material["frames"]}
        if args.frame_quotes:
            block["frame_quotes"] = args.frame_quotes
        row.blocks = [block]
    proposal = {
        "project_id": str(review.basis.project_id),
        "work_id": str(review.basis.work_id),
        "base_version_id": str(review.version_id) if review.version_id else None,
        "scope": args.review_scope,
        **material,
    }
    row.intent = {**(row.intent or {}), "proposal": proposal}
    ref = ProposalRef(
        conversation_id=row.conversation_id,
        message_id=row.id,
        document_id=block["id"],
        scope=args.review_scope,
        base_version_id=review.version_id,
        digest=canonical_json_hash({"proposal": proposal, "block": block, "prose": row.content}),
    )
    replacing = review.pending is not None
    review.pending = ref if args.awaiting_approval else None
    review.revision_source = None if review.pending else ref
    review.unresolved = args.unresolved
    review.status = "pending" if review.pending else "discussion"
    if not args.awaiting_approval:
        review.basis.limit = "script"
    # New presentation supersedes the old invitation, never the old version.
    review.basis.approved = review.basis.approved_by = None
    review.basis.exception = review.basis.exception_by = None
    if (
        replacing
        or material["frames"]
        or args.review_scope == "style"
        or (review.decision and review.decision.kind == "revise")
    ):
        review.basis.style = review.basis.style_by = None
    review.stamp(row)


def decide(review, decision, opening):
    """Validate the model's interpretation against the current opening, never tool prose."""
    words = opening.content or ""
    if any(
        not part or part not in words for part in [decision.quote, *decision.keep, *decision.change]
    ):
        raise ValueError("Cite the user's exact words from this opening.")
    ref = review.pending
    if decision.document_id and (not ref or ref.document_id != decision.document_id):
        raise ValueError("This is not the current proposal.")
    basis = review.basis
    if decision.kind in {"partial", "revise", "clarify"}:
        if decision.kind == "revise":
            review.revision_source = review.pending or review.revision_source
            review.pending = None
            basis.style = basis.style_by = None
        review.status = "pending" if review.pending else "discussion"
    else:
        if (
            review.status in {"ambiguous", "stale", "duplicate"}
            or decision.change
            or review.unresolved
            or (opening.intent or {}).get("answered_question_id")
        ):
            raise ValueError("Resolve outstanding questions or present a current draft first.")
        if decision.quote != words.strip():
            raise ValueError("Use the complete user reply, including qualifications.")
        if decision.kind == "approve":
            if (
                not ref
                or decision.document_id != ref.document_id
                or ref.base_version_id != review.version_id
            ):
                raise ValueError("Approval requires the exact current invitation and version.")
            if ref.scope == "style":
                basis.style, basis.style_by = ref, opening.id
                review.status = "style"
            else:
                basis.approved, basis.approved_by = ref, opening.id
                review.status = "approved"
            review.pending = None
        elif decision.kind == "operation":
            if not decision.operation:
                raise ValueError("Name the single user-requested operation.")
        else:
            if decision.kind == "final_script" and not (
                decision.picture
                and decision.sound
                and decision.picture != decision.sound
                and decision.picture in words
                and decision.sound in words
            ):
                raise ValueError("Cite the user's actual picture and sound design.")
            if decision.kind == "skip_review" and len(decision.quote) < 4:
                raise ValueError("Cite an explicit delegation, not an acknowledgement.")
            basis.exception, basis.exception_by = decision.kind, opening.id
            review.pending, review.status = None, "direct"
    if decision.limit:
        if decision.limit == "delivery" and _limit(words, basis.limit) != "delivery":
            raise ValueError("An explicit export request is required.")
        if decision.limit != "script" and _limit(words, None) == "script":
            raise ValueError("The user requested only the script.")
        basis.limit = decision.limit
    review.decision = decision


def _limit(words, previous):
    from app.chat.video_turn_seats import asks_for_export, draft_only_request

    if re.search(
        r"只(?:看|要|写).{0,12}(?:脚本|文案|编导稿)|\b(?:script only|only (?:the |a )?script)\b",
        words,
        re.I,
    ):
        return "script"
    if draft_only_request(words):
        return "preview" if previous != "script" else previous
    if asks_for_export(words):
        return "delivery"
    return previous or "preview"


async def begin_review(db, project, opening, history, hint, *, question=False):
    """Bind before dispatch. Historical links, compacted prose and billing never select a draft."""
    from app.chat.style_frames import ready_for_approval
    from app.chat.video_turn_seats import approves_review, is_continuation_utterance

    words = opening.content or ""
    history = [
        m for m in history
        if m.seq is not None and m.seq < opening.seq and m.turn_state not in {"refused", "retracted"}
    ]
    prior = next((m for m in reversed(history) if m.role == "user"), None)
    visible = next(
        (m for m in reversed(history) if m.role == "assistant" and (m.content or m.question)), None
    )
    last = from_message(prior)
    works = (
        await db.scalars(
            select(Composition).where(
                Composition.origin_project_id == project.id,
                Composition.owner_id == project.user_id,
            )
        )
    ).all()
    hint = hint or {}
    target = hint.get("composition_id")
    if not hint:
        named = [w for w in works if str(w.id) in words or (w.name and w.name in words)]
        if len(named) == 1:
            target = str(named[0].id)
        elif len(works) == 1:
            target = str(works[0].id)
        elif (
            not named
            and last
            and (
                question
                or approves_review(words)
                or is_continuation_utterance(words)
                or (visible and (visible.intent or {}).get("proposal"))
            )
        ):
            target = str(last.composition_id)
    work = next((w for w in works if str(w.id) == target), None)
    version = await db.get(CompositionVersion, work.current_version_id) if work else None
    saved = (version.creative_state or {}).get("commitments") if version else None
    # A project with no initialized timeline has a single provisional work.
    key = UUID(saved["work_id"]) if saved else work.id if work else project.id
    previous = next(
        (
            from_message(m)
            for m in reversed(history)
            if ((m.intent or {}).get("creative_review") or {}).get("status") != "ambiguous"
            and ((m.intent or {}).get("creative_review") or {}).get("basis", {}).get("work_id")
            == str(key)
        ),
        None,
    )
    basis = (
        previous.basis.model_copy(deep=True)
        if previous
        else (
            CreativeCommitments.model_validate(saved)
            if saved
            else CreativeCommitments(
                project_id=project.id, conversation_id=opening.conversation_id, work_id=key
            )
        )
    )
    review = Review(
        basis=basis,
        composition_id=work.id if work else None,
        version_id=version.id if version else None,
    )
    if saved and (
        saved.get("composition_id") != str(work.id) or saved.get("project_id") != str(project.id)
    ):
        raise ValueError("Unrelated creative record.")
    basis.conversation_id = opening.conversation_id
    basis.composition_id = review.composition_id
    if (
        hint.get("unavailable")
        or (not work and (works or hint))
        or (hint.get("version_id") and str(review.version_id) != hint["version_id"])
    ):
        review.status = "ambiguous"
        return review
    basis.limit = _limit(words, basis.limit if previous or saved else None)
    if previous:
        review.pending, review.unresolved = previous.pending, previous.unresolved
        review.goal = previous.goal
        if basis.limit == "delivery":
            review.file_request = previous.file_request
        review.revision_source = previous.revision_source
    has_clips = version and any(t.get("clips") for t in version.timeline.get("tracks", []))
    if review.pending:
        ref = review.pending
        row = next((m for m in history if m.id == ref.message_id), None)
        try:
            proposal = _proposal(row, ref, basis)
            if proposal["frames"]:
                opening.intent = {**(opening.intent or {}), "frame_feedback": {
                    "message_id": str(row.id), "at": opening.created_at.isoformat(),
                    "frame_ids": [f["snapshot_id"] for f in proposal["frames"]],
                }}
            review.status = "pending" if ref.base_version_id == review.version_id else "stale"
        except ValueError:
            review.status = "stale"
        if (
            review.status == "pending"
            and not question
            and not review.unresolved
            and visible is row
            and prior
            and row.turn_id == prior.id
            and prior.turn_state == "settled"
            and not (opening.mentions or opening.attachments or hint)
            and approves_review(words)
            and await ready_for_approval(db, project, proposal)
        ):
            decide(
                review,
                CreativeDecision(kind="approve", document_id=ref.document_id, quote=words),
                opening,
            )
    elif has_clips and (
        not previous
        or previous.status not in {"stale", "style"}
        and not (previous.decision and previous.decision.kind == "revise")
    ):
        review.status = "edit"
    elif (
        previous and previous.status in {"direct", "approved"} and is_continuation_utterance(words)
    ):
        review.status = previous.status
    elif previous and previous.status == "style":
        review.status = "style"
    if (
        not review.decision
        and last
        and last.basis.work_id == key
        and last.decision
        and prior.content == words
        and not review.pending
        and not opening.mentions
        and last.decision.kind in {"approve", "skip_review", "final_script"}
    ):
        review.status = "duplicate"
    if not question and review.status == "discussion" and not previous:
        # Unambiguous legacy time-coded, silent user final. Other scripts use the semantic tool.
        silent = re.search(r"静音|\bsilent\b", words, re.I)
        shots = re.findall(
            r"\d+\s*[-–—]\s*\d+\s*(?:秒|s)\s*[^。；.\n]*?(?:底|画面|镜头|切|白字|黑字|shot|background)",
            words,
            re.I,
        )
        if silent and len(shots) >= 2 and re.match(r"按定稿|use (?:the )?final", words, re.I):
            decide(
                review,
                CreativeDecision(
                    kind="final_script", quote=words, picture=shots[0], sound=silent[0]
                ),
                opening,
            )
    if review.status == "edit" and not hint:
        from app.chat.video_turn_seats import asks_for_new_video

        if asks_for_new_video(words):
            review.status = "discussion"
    if review.status == "edit" and approves_review(words) and not hint:
        # No visible invitation. A short assent alone cannot commission new work.
        if not (opening.intent or {}).get("video_confirmation") and not is_continuation_utterance(
            words
        ):
            review.status = "discussion"
    if review.status != "duplicate":
        basis.user_messages.append(opening.id)
    return review


async def resolve_basis(db, project, basis, pending=None):
    """Hydrate original messages independently of the model's compacted history."""
    conversation = await db.get(Conversation, basis.conversation_id)
    if not (
        conversation
        and conversation.user_id == project.user_id
        and conversation.project_id == project.id == basis.project_id
    ):
        raise ValueError("Wrong creative record owner or project.")
    ids = set(basis.user_messages) | set(basis.inline_questions)
    ids.update(r.message_id for r in (basis.approved, basis.style, pending) if r)
    rows = {
        m.id: m
        for m in await db.scalars(
            select(Message)
            .join(Conversation, Conversation.id == Message.conversation_id)
            .where(
                Conversation.project_id == project.id,
                Conversation.user_id == project.user_id,
                Message.id.in_(ids),
            )
            .execution_options(populate_existing=True)
        )
    }
    result = {"work_id": str(basis.work_id), "limit": basis.limit, "user_history": []}
    for mid in basis.user_messages:
        row = rows.get(mid)
        stamped = from_message(row)
        if (
            not stamped
            or row.role != "user"
            or stamped.basis.work_id != basis.work_id
            or stamped.basis.project_id != project.id
            or stamped.basis.conversation_id != row.conversation_id
        ):
            raise ValueError("Missing or unrelated user decision.")
        result["user_history"].append(
            {
                "id": str(mid),
                "text": row.content,
                "qa": (row.intent or {}).get("qa", []),
                "decision": stamped.decision.model_dump(exclude_none=True)
                if stamped.decision
                else None,
            }
        )
    # Preserve quoted requirements through compression, without promoting the
    # rest of the dialogue, skipped questions or director choices to constraints.
    result["user_instructions"] = [
        {"message_id": item["id"], "keep": d["keep"], "change": d["change"]}
        for item in result["user_history"]
        if (d := item["decision"]) and (d["keep"] or d["change"])
    ]
    if basis.inline_questions:
        from app.chat.turn_projection import question_pairs

        entries = {entry["id"]: entry for entry in result["user_history"]}
        for qid in basis.inline_questions:
            row = rows.get(qid)
            if not (
                row
                and row.question
                and row.answer
                and (row.intent or {}).get("inline")
                and not row.intent.get("media_permission")
                and str(row.turn_id) in entries
                and rows[row.turn_id].conversation_id == row.conversation_id
            ):
                raise ValueError("Missing or unrelated creative question.")
            entry = entries[str(row.turn_id)]
            entry["qa"] = [*entry["qa"], *question_pairs(row.question, row.answer)]
    for key, ref, by in (
        ("approved", basis.approved, basis.approved_by),
        ("style", basis.style, basis.style_by),
        ("pending", pending, None),
    ):
        if not ref:
            continue
        if key != "pending":
            decision = from_message(rows.get(by))
            if (
                by not in basis.user_messages
                or not decision
                or getattr(decision.basis, key) != ref
                or getattr(decision.basis, key + "_by") != by
            ):
                raise ValueError("The user's approval does not match this proposal.")
        result[key] = {
            **_proposal(rows.get(ref.message_id), ref, basis),
            "approved_by": str(by) if by else None,
        }
    if basis.exception:
        delegation = from_message(rows.get(basis.exception_by))
        if (
            not delegation
            or delegation.basis.exception_by != basis.exception_by
            or delegation.basis.exception != basis.exception
        ):
            raise ValueError("Delegation is missing.")
        result["delegation"] = {"kind": basis.exception, "message_id": str(basis.exception_by)}
    return result


async def read_review_basis(db, *, owner_id, project_id, version_id=None, output_id=None):
    """E: exactly one immutable target. No current project brief or assistant work notes."""
    if bool(version_id) == bool(output_id):
        raise ValueError("Select exactly one version or Output.")
    project = await db.get(Project, project_id)
    if not project or project.user_id != owner_id:
        raise ValueError("Project unavailable.")
    if output_id:
        output = await db.get(Output, output_id)
        if not output or output.project_id != project_id or not output.composition_version_id:
            raise ValueError("Output unavailable.")
        version_id = output.composition_version_id
    version = await db.get(CompositionVersion, version_id)
    work = await db.get(Composition, version.composition_id) if version else None
    if not (
        work
        and work.owner_id == owner_id
        and work.origin_project_id == project_id
        and (not output_id or output.composition_id == work.id)
    ):
        raise ValueError("Version unavailable.")
    result = {
        "project_id": str(project.id),
        "composition_id": str(work.id),
        "version_id": str(version.id),
        "content_digest": version.content_digest,
        "sources": version.sources,
        "commitments": None,
    }
    state = CreativeState.model_validate(version.creative_state or {})
    basis = state.commitments
    if basis:
        if basis.composition_id != work.id or basis.work_id not in {work.id, project.id}:
            raise ValueError("Wrong creative record for this work.")
        result["commitments"] = await resolve_basis(db, project, basis)
        result["director_choices"] = (
            state.director_ledger.model_dump() if state.director_ledger else None
        )
    return result


def scoped_state(review, current, saved=None):
    """Share project research. Never transplant another film's ledger or decisions."""
    if not review:
        return current
    if not (
        review.basis.approved
        or review.basis.exception
        or review.basis.style
        or review.status == "edit"
        or review.decision
        or (saved and saved.commitments)
    ):
        if not current or not current.commitments:
            return current
    state = current or saved or CreativeState()
    ledger = None
    for source in (current, saved):
        prev = source and source.commitments
        if (
            prev
            and prev.work_id == review.basis.work_id
            and prev.approved == review.basis.approved
            and prev.exception_by == review.basis.exception_by
            and source.director_ledger
        ):
            ledger = source.director_ledger
            break
    if current and current.commitments and current.commitments.work_id != review.basis.work_id:
        state = saved or CreativeState(
            brand_profile=current.brand_profile, source_refs=current.source_refs
        )
    return seal_creative_state(
        state.model_copy(update={"commitments": review.basis, "director_ledger": ledger})
    )


async def ensure_current_opening(db, opening, *, call_identity=None):
    """Don't spend or commit on a superseded invitation, including delayed quotes."""
    review = from_message(opening)
    if not review:
        return
    later = await db.scalar(
        select(Message.id)
        .where(
            Message.conversation_id == opening.conversation_id,
            Message.role == "user",
            Message.seq > opening.seq,
            Message.turn_state.is_distinct_from("refused"),
            Message.intent["creative_review"]["basis"]["work_id"].astext
            == str(review.basis.work_id),
        )
        .limit(1)
    )
    if later:
        raise ValueError("A later request supersedes this creative opening.")
    # Under the opening row lock, consume the one-shot grant in the same
    # transaction as the write. A failed transaction consumes nothing.
    if call_identity is not None and review.single_operation:
        old = opening.intent.get("creative_call_id")
        if old and old != str(call_identity):
            raise ValueError("The requested operation was already executed.")
        opening.intent = {**opening.intent, "creative_call_id": str(call_identity)}


async def require_file_request(db, project, opening, composition_id):
    """Recheck the immutable user source, including on deferred authorization."""
    from app.chat.video_turn_seats import asks_for_export

    review = from_message(opening)
    if not (
        review and review.file_request and review.file_request in review.basis.user_messages
        and review.can_make and review.basis.limit == "delivery"
        and review.basis.project_id == project.id
        and review.basis.conversation_id == opening.conversation_id
        and (not review.composition_id or str(review.composition_id) == str(composition_id))
    ):
        raise ValueError("Formal export is outside this request.")
    source = await db.get(Message, review.file_request)
    origin = from_message(source)
    if not (
        source and source.role == "user" and source.conversation_id == opening.conversation_id
        and source.seq <= opening.seq and source.turn_state not in {"refused", "retracted"}
        and not (source.intent or {}).get("answered_question_id")
        and origin and origin.file_request == source.id and origin.basis.work_id == review.basis.work_id
        and origin.basis.project_id == project.id and asks_for_export(source.content or "")
    ):
        raise ValueError("Request a file explicitly for this work before exporting.")
    await ensure_current_opening(db, opening)
    return str(source.id)


async def recover_legacy_review(turn, hint):
    """Older interrupted openings have no recorded invitation. Never infer approval on resume."""
    from app.chat.service import _lock_turn_for_transcript_write, list_conversation_messages
    from app.models.database import AsyncSessionLocal

    async with AsyncSessionLocal() as db:
        opening = await _lock_turn_for_transcript_write(db, turn.turn_id)
        if review := from_message(opening):
            return review
        history = await list_conversation_messages(db, turn.conversation_id)
        review = await begin_review(db, turn.project, opening, history, hint, question=True)
        review.stamp(opening)
        await db.commit()
        return review


async def review_facts(db, project, review):
    facts = await resolve_basis(db, project, review.basis, review.pending if review.status != "stale" else None)
    if ref := review.revision_source:
        facts["revision_source"] = _proposal(await db.get(Message, ref.message_id), ref, review.basis)
    return facts


async def record_decision(turn, decision):
    from app.chat.service import _lock_turn_for_transcript_write
    from app.models.database import AsyncSessionLocal

    async with AsyncSessionLocal() as db:
        opening = await _lock_turn_for_transcript_write(db, turn.turn_id, require_in_flight=True)
        review = from_message(opening)
        if not review or opening.conversation_id != turn.conversation_id:
            raise ValueError("Creative opening unavailable.")
        if review.decision:
            if review.decision != decision:
                raise ValueError("This opening already has a creative decision.")
            return
        from app.chat.video_turn_seats import approves_review

        if review.pending and review.unresolved and decision.kind == "approve":
            raise ValueError(
                "This invitation still has blocking questions. Ask for the missing decision or, "
                "if resolved by this reply, present the updated proposal before seeking approval."
            )
        if approves_review(opening.content or ""):
            raise ValueError(
                "A short acknowledgement requires an immediately preceding invitation."
            )
        if (turn.pending_q or turn.creative_question) and decision.kind not in {
            "partial",
            "revise",
            "clarify",
        }:
            raise ValueError("A question or fee confirmation cannot authorize production.")
        await ensure_current_opening(db, opening)
        if decision.kind == "approve" and review.pending:
            from app.chat.style_frames import ready_for_approval
            row = await db.get(Message, review.pending.message_id)
            if not await ready_for_approval(db, turn.project, _proposal(row, review.pending, review.basis)):
                raise ValueError("The attached frame has not displayed or is unavailable. Reopen it before approval.")
        decide(review, decision, opening)
        review.stamp(opening)
        await db.commit()
    turn.creative_review = review
    turn.creative_facts = await review_facts(turn.db, turn.project, review)


def production_error(turn, name, args):
    from app.chat.editor import EDITOR_NAMES
    from app.chat.editor_media import media_scope_error

    review = turn.creative_review
    if name not in EDITOR_NAMES | {"freeze_director_ledger", "review_video"}:
        return
    if name in {"search_stickers", "inspect_source_frames", "track_motion", "extract_frame"}:
        return
    if name == "review_video" and args.output_id:
        return
    if name in {"inspect_clip", "inspect_timeline"}:
        if not turn._video_base_ref:
            return "The timeline is empty. No composition selected."
        return
    if error := media_scope_error(name, turn.text, turn.guard_statements):
        return error
    if review.status in {"ambiguous", "stale", "duplicate"}:
        return "No current creative authorization. Check the selected work and version."
    base = turn._video_base_ref or {}
    from app.agents.tool_progress import current_group_id

    batch = getattr(turn, "_batch_commit", None)
    if batch and batch[0] == current_group_id():
        base = batch[1]
    recent = getattr(turn, "_editor_recent", None) or {}
    # Editor, template, SFX and resume all publish the last attributable commit here.
    expected = recent.get("version_id") or (str(review.version_id) if review.version_id else None)
    if expected and expected != base.get("composition_version_id"):
        return "The approved version changed. Recheck the current work."
    if (
        not expected
        and base
        and base.get("composition_id") != getattr(turn, "_initialized_work", None)
    ):
        return "The project work changed. Select it before continuing."
    if review.composition_id and str(review.composition_id) != base.get("composition_id"):
        return "Select the authorized work first."
    if turn.pending_q:
        return "Resolve the open question before production."
    if name == "export_video" and (
        review.basis.limit != "delivery"
        or not review.file_request
        or not turn.working["active_goal"].get("wants_delivery")
    ):
        return "Formal export is not authorized for this request."
    if name == "generate_voice":
        approved = turn.creative_facts.get("approved") or {}
        script = (approved.get("document") or {}).get("content", "")
        notes = re.findall(r"[（(]([^（）()\n]{4,})[）)]", script)
        if any(note in args.text for note in notes):
            return "Read only the spoken lines. Omit translations and picture or sound directions."
    if (
        review.decision
        and review.decision.kind == "operation"
        and name != review.decision.operation
    ):
        return "Only the requested operation is authorized."
    if review.can_make:
        return
    if review.basis.limit != "script":
        d = review.decision
        if d and d.kind == "operation" and d.operation == name and name != "freeze_director_ledger":
            return
    return (
        "The timeline is empty or production is not authorized. Present the complete script "
        "with answer and wait. For an explicit exception or a specific user operation use "
        "record_creative_decision."
    )
