package com.orch.app.data

import com.orch.app.protocol.ActiveTurnSnapshot
import com.orch.app.protocol.ActiveTurnView
import com.orch.app.protocol.ApplyOutcome
import com.orch.app.protocol.AttachmentView
import com.orch.app.protocol.ChatEvent
import com.orch.app.protocol.ChatMessageView
import com.orch.app.protocol.HistoryUserPart
import com.orch.app.protocol.LiveTurnItem
import com.orch.app.protocol.MessageItemView
import com.orch.app.protocol.MessageRole
import com.orch.app.protocol.SessionPatch
import com.orch.app.protocol.SessionRecord
import com.orch.app.protocol.SessionRecordPage
import com.orch.app.protocol.SessionStreamEvent
import com.orch.app.protocol.ToolStatus
import com.orch.app.protocol.TurnUsage
import com.orch.app.protocol.encodeJsonElement

class SessionReducer {
    private val lock = Any()
    private val coalescer = PendingDelta()

    private var sessionId: String = ""
    private var committedMessages: MutableList<ChatMessageView> = mutableListOf()
    private var pendingAssistantRecords: MutableList<SessionRecord> = mutableListOf()
    private var optimisticUser: ChatMessageView? = null
    private var live: ActiveTurnSnapshot? = null
    private var lastSeq: Long = 0L
    private var earliestSeq: Long? = null
    private var hasMore: Boolean = false
    private var usage: TurnUsage? = null

    fun reset(): SessionPatch = synchronized(lock) {
        coalescer.takePatch()
        sessionId = ""
        committedMessages.clear()
        pendingAssistantRecords.clear()
        optimisticUser = null
        live = null
        lastSeq = 0L
        earliestSeq = null
        hasMore = false
        usage = null
        resetPatchLocked()
    }

    fun lastSeq(): Long = synchronized(lock) { lastSeq }

    fun earliestSeq(): Long? = synchronized(lock) { earliestSeq }

    fun loadPage(id: String, page: SessionRecordPage): SessionPatch = synchronized(lock) {
        coalescer.takePatch()
        val records = dedupSorted(page.records)
        sessionId = id
        lastSeq = records.lastOrNull()?.seq ?: 0L
        earliestSeq = page.earliestSeq ?: records.firstOrNull()?.seq
        hasMore = page.hasMore
        committedMessages = reduceRecords(records).toMutableList()
        pendingAssistantRecords.clear()
        optimisticUser = null
        live = null
        resetPatchLocked()
    }

    fun prependPage(page: SessionRecordPage): SessionPatch = synchronized(lock) {
        coalescer.takePatch()
        val curEarliest = earliestSeq
        val older = dedupSorted(page.records).let { list ->
            if (curEarliest != null) list.filter { it.seq < curEarliest } else list
        }
        val prepended = reduceRecords(older)
        if (prepended.isNotEmpty()) {
            val merged = ArrayList<ChatMessageView>(prepended.size + committedMessages.size)
            merged.addAll(prepended)
            merged.addAll(committedMessages)
            committedMessages = merged
        }
        earliestSeq = page.earliestSeq ?: older.firstOrNull()?.seq ?: curEarliest
        hasMore = page.hasMore
        SessionPatch.HistoryPrepended(
            messages = prepended,
            hasMore = hasMore,
            earliestSeq = earliestSeq
        )
    }

    fun beginOptimisticTurn(
        runId: String,
        text: String,
        attachments: List<AttachmentView>
    ): List<SessionPatch> = synchronized(lock) {
        val trimmed = text.trim()
        val opt = if (trimmed.isNotEmpty() || attachments.isNotEmpty()) {
            ChatMessageView(
                id = "opt-$runId",
                role = MessageRole.USER,
                text = trimmed,
                items = emptyList(),
                attachments = attachments,
                streaming = false,
                error = null,
                notice = null
            )
        } else {
            null
        }
        optimisticUser = opt
        val snap = ActiveTurnSnapshot(
            runId = runId,
            rev = 0uL,
            baseSeq = lastSeq,
            items = emptyList(),
            notice = null,
            error = null,
            usage = null
        )
        live = snap
        listOf(
            SessionPatch.OptimisticUserSet(message = opt),
            SessionPatch.ActiveTurnUpdated(turn = snapshotToActiveTurn(snap))
        )
    }

    fun abortOptimisticTurn(): List<SessionPatch> = synchronized(lock) {
        coalescer.takePatch()
        optimisticUser = null
        live = null
        listOf(
            SessionPatch.OptimisticUserSet(message = null),
            SessionPatch.TurnCommitted(
                runId = null,
                messages = emptyList(),
                lastSeq = lastSeq,
                usage = usage,
                stillStreaming = false
            )
        )
    }

    fun applyStreamEvent(event: SessionStreamEvent): ApplyOutcome = synchronized(lock) {
        val raw = applyStreamEventLocked(event)
        val patches = ArrayList<SessionPatch>(raw.patches.size + 1)
        for (patch in raw.patches) {
            coalescer.coalesce(patch, patches)
        }
        if (raw.needsResync) {
            coalescer.takePatch()?.let { patches.add(it) }
        }
        ApplyOutcome(patches = patches, needsResync = raw.needsResync)
    }

    fun flushPending(): List<SessionPatch> = synchronized(lock) {
        listOfNotNull(coalescer.takePatch())
    }

    private fun resetPatchLocked() = SessionPatch.SessionReset(
        sessionId = sessionId,
        messages = committedMessages.toList(),
        hasMore = hasMore,
        earliestSeq = earliestSeq,
        lastSeq = lastSeq,
        activeTurn = live?.let(::snapshotToActiveTurn),
        usage = usage
    )

    private fun flushPendingAssistantLocked(): List<ChatMessageView> {
        if (pendingAssistantRecords.isEmpty()) return emptyList()
        val batch = pendingAssistantRecords.toList()
        pendingAssistantRecords.clear()
        val views = reduceRecords(batch)
        committedMessages.addAll(views)
        return views
    }

    private fun applyStreamEventLocked(event: SessionStreamEvent): ApplyOutcome {
        val patches = mutableListOf<SessionPatch>()
        var needsResync = false

        when (event) {
            is SessionStreamEvent.Heartbeat -> Unit

            is SessionStreamEvent.Entry -> {
                val rec = event.record
                if (rec.seq <= lastSeq) {
                    return ApplyOutcome(emptyList(), needsResync = false)
                }
                lastSeq = rec.seq
                if (earliestSeq == null) earliestSeq = rec.seq

                if (rec.event is ChatEvent.User) {
                    val committed = flushPendingAssistantLocked().toMutableList()
                    val userViews = reduceRecords(listOf(rec))
                    committedMessages.addAll(userViews)
                    committed.addAll(userViews)
                    if (optimisticUser != null) {
                        optimisticUser = null
                        patches.add(SessionPatch.OptimisticUserSet(message = null))
                    }
                    patches.add(
                        SessionPatch.TurnCommitted(
                            runId = null,
                            messages = committed,
                            lastSeq = lastSeq,
                            usage = usage,
                            stillStreaming = live != null
                        )
                    )
                } else {
                    pendingAssistantRecords.add(rec)
                }
            }

            is SessionStreamEvent.LiveSnapshot -> {
                val snap = event.snapshot
                val flushed = flushPendingAssistantLocked()
                if (flushed.isNotEmpty()) {
                    patches.add(
                        SessionPatch.TurnCommitted(
                            runId = null,
                            messages = flushed,
                            lastSeq = lastSeq,
                            usage = usage,
                            stillStreaming = true
                        )
                    )
                }
                lastSeq = maxOf(lastSeq, snap.baseSeq)
                snap.usage?.let { usage = it }
                live = snap
                patches.add(SessionPatch.ActiveTurnUpdated(turn = snapshotToActiveTurn(snap)))
            }

            is SessionStreamEvent.Delta -> {
                val ev = event.event
                if (ev is ChatEvent.FileWritten) {
                    patches.add(SessionPatch.FileInvalidated(path = ev.path))
                }
                if (ev is ChatEvent.Usage) {
                    usage = ev.toTurnUsage()
                }
                lastSeq = maxOf(lastSeq, event.baseSeq)

                val existing = live
                if (existing != null && existing.runId == event.runId) {
                    if (event.rev > 0uL && event.rev <= existing.rev) {
                        return ApplyOutcome(patches, needsResync = false)
                    }
                    if (existing.rev > 0uL && event.rev > existing.rev + 1uL) {
                        needsResync = true
                    }
                }

                val current = if (existing != null && existing.runId == event.runId) {
                    existing
                } else {
                    ActiveTurnSnapshot(
                        runId = event.runId,
                        rev = 0uL,
                        baseSeq = event.baseSeq,
                        items = emptyList(),
                        notice = null,
                        error = null,
                        usage = usage
                    )
                }

                val fastAppend = when {
                    ev is ChatEvent.TextDelta && ev.text.isNotEmpty() -> {
                        val lastItem = current.items.lastOrNull()
                        if (lastItem is LiveTurnItem.Text && lastItem.active) {
                            Triple(false, current.items.lastIndex, ev.text)
                        } else {
                            null
                        }
                    }
                    ev is ChatEvent.ReasoningDelta && ev.text.isNotEmpty() -> {
                        val lastItem = current.items.lastOrNull()
                        if (lastItem is LiveTurnItem.Reasoning && lastItem.active) {
                            Triple(true, current.items.lastIndex, ev.text)
                        } else {
                            null
                        }
                    }
                    else -> null
                }

                val updated = applyEventToSnapshot(current, ev).let {
                    it.copy(
                        rev = maxOf(it.rev, event.rev),
                        baseSeq = maxOf(it.baseSeq, event.baseSeq)
                    )
                }
                live = updated

                if (fastAppend != null) {
                    val (isReasoning, idx, deltaText) = fastAppend
                    patches.add(
                        SessionPatch.ActiveTextAppended(
                            runId = updated.runId,
                            rev = updated.rev,
                            itemId = "${updated.runId}-$idx",
                            isReasoning = isReasoning,
                            delta = deltaText
                        )
                    )
                } else {
                    patches.add(SessionPatch.ActiveTurnUpdated(turn = snapshotToActiveTurn(updated)))
                }
            }

            is SessionStreamEvent.TurnCommitted -> {
                lastSeq = maxOf(lastSeq, event.lastSeq)
                val committed = flushPendingAssistantLocked()
                val clearedOpt = optimisticUser != null
                optimisticUser = null
                live = null
                if (clearedOpt) {
                    patches.add(SessionPatch.OptimisticUserSet(message = null))
                }
                patches.add(
                    SessionPatch.TurnCommitted(
                        runId = event.runId,
                        messages = committed,
                        lastSeq = lastSeq,
                        usage = usage,
                        stillStreaming = false
                    )
                )
            }

            is SessionStreamEvent.Done -> {
                lastSeq = maxOf(lastSeq, event.lastSeq)
                val committed = flushPendingAssistantLocked()
                val err = if (!event.running) {
                    val e = live?.error
                    live = null
                    e
                } else {
                    null
                }
                if (committed.isNotEmpty() || !event.running) {
                    patches.add(
                        SessionPatch.TurnCommitted(
                            runId = null,
                            messages = committed,
                            lastSeq = lastSeq,
                            usage = usage,
                            stillStreaming = event.running
                        )
                    )
                }
                if (err != null) {
                    patches.add(SessionPatch.SessionError(message = err))
                }
            }
        }

        return ApplyOutcome(patches = patches, needsResync = needsResync)
    }

    private class PendingDelta {
        private var runId: String = ""
        private var rev: ULong = 0uL
        private var itemId: String = ""
        private var isReasoning: Boolean = false
        private val delta = StringBuilder()
        private var firstAtNs: Long? = null

        fun takePatch(): SessionPatch? {
            firstAtNs ?: return null
            firstAtNs = null
            val patch = SessionPatch.ActiveTextAppended(
                runId = runId,
                rev = rev,
                itemId = itemId,
                isReasoning = isReasoning,
                delta = delta.toString()
            )
            runId = ""
            itemId = ""
            delta.setLength(0)
            return patch
        }

        fun coalesce(patch: SessionPatch, out: MutableList<SessionPatch>) {
            if (patch !is SessionPatch.ActiveTextAppended) {
                takePatch()?.let(out::add)
                out.add(patch)
                return
            }

            val canMerge = firstAtNs != null &&
                runId == patch.runId &&
                itemId == patch.itemId &&
                isReasoning == patch.isReasoning

            if (canMerge) {
                rev = patch.rev
                delta.append(patch.delta)
                val elapsedMs = (System.nanoTime() - (firstAtNs ?: 0L)) / 1_000_000L
                if (elapsedMs >= TEXT_DELTA_COALESCE_WINDOW_MS) {
                    takePatch()?.let(out::add)
                }
            } else {
                takePatch()?.let(out::add)
                runId = patch.runId
                rev = patch.rev
                itemId = patch.itemId
                isReasoning = patch.isReasoning
                delta.setLength(0)
                delta.append(patch.delta)
                firstAtNs = System.nanoTime()
            }
        }
    }

    private companion object {
        const val TEXT_DELTA_COALESCE_WINDOW_MS = 24L

        fun dedupSorted(records: List<SessionRecord>): List<SessionRecord> {
            val sorted = records.sortedBy { it.seq }
            val out = ArrayList<SessionRecord>(sorted.size)
            var prevSeq: Long? = null
            for (rec in sorted) {
                if (rec.seq != prevSeq) {
                    out.add(rec)
                    prevSeq = rec.seq
                }
            }
            return out
        }

        fun liveItemToView(prefix: String, idx: Int, item: LiveTurnItem): MessageItemView {
            val id = "$prefix-$idx"
            return when (item) {
                is LiveTurnItem.Work -> MessageItemView.Work(
                    id = id,
                    active = item.active,
                    durationSeconds = item.durationSeconds,
                    stopped = item.stopped
                )
                is LiveTurnItem.Reasoning -> MessageItemView.Reasoning(
                    id = id,
                    text = item.text,
                    active = item.active,
                    durationSeconds = item.durationSeconds
                )
                is LiveTurnItem.ToolCall -> MessageItemView.ToolCall(
                    id = item.id,
                    name = item.name,
                    argumentsJson = encodeJsonElement(item.arguments),
                    display = item.display,
                    output = item.output,
                    status = item.status
                )
                is LiveTurnItem.Text -> MessageItemView.Text(
                    id = id,
                    text = item.text,
                    active = item.active
                )
                is LiveTurnItem.Compacted -> MessageItemView.Compacted(
                    id = item.id,
                    originalMessageCount = item.originalMessageCount,
                    ts = item.ts
                )
            }
        }

        fun snapshotToActiveTurn(snap: ActiveTurnSnapshot): ActiveTurnView = ActiveTurnView(
            runId = snap.runId,
            rev = snap.rev,
            baseSeq = snap.baseSeq,
            message = ChatMessageView(
                id = "live-${snap.runId}",
                role = MessageRole.ASSISTANT,
                text = null,
                items = snap.items.mapIndexed { idx, item -> liveItemToView(snap.runId, idx, item) },
                attachments = emptyList(),
                streaming = true,
                error = snap.error,
                notice = snap.notice
            ),
            usage = snap.usage
        )

        fun finalizeSnapshotItems(items: MutableList<LiveTurnItem>, interrupted: Boolean) {
            for (i in items.indices) {
                items[i] = when (val item = items[i]) {
                    is LiveTurnItem.Work -> if (item.active) {
                        item.copy(active = false, stopped = if (interrupted) true else item.stopped)
                    } else {
                        item
                    }
                    is LiveTurnItem.Reasoning -> if (item.active) item.copy(active = false) else item
                    is LiveTurnItem.Text -> if (item.active) item.copy(active = false) else item
                    is LiveTurnItem.ToolCall -> if (item.status == ToolStatus.RUNNING) {
                        item.copy(status = if (interrupted) ToolStatus.ERROR else ToolStatus.DONE)
                    } else {
                        item
                    }
                    else -> item
                }
            }
        }

        fun applyEventToSnapshot(snapshot: ActiveTurnSnapshot, event: ChatEvent): ActiveTurnSnapshot {
            val items = snapshot.items.toMutableList()
            var notice = snapshot.notice
            var error = snapshot.error
            var usage = snapshot.usage

            when (event) {
                is ChatEvent.WorkStart -> {
                    val last = items.lastOrNull()
                    if (last !is LiveTurnItem.Work || !last.active) {
                        items.add(LiveTurnItem.Work(active = true, durationSeconds = null, stopped = false))
                    }
                }
                is ChatEvent.WorkStop -> {
                    val idx = items.indexOfLast { it is LiveTurnItem.Work && it.active }
                    if (idx >= 0) {
                        items[idx] = (items[idx] as LiveTurnItem.Work).copy(
                            active = false,
                            durationSeconds = event.durationSeconds,
                            stopped = event.stopped
                        )
                    }
                }
                is ChatEvent.ReasoningStart -> {
                    val last = items.lastOrNull()
                    if (last !is LiveTurnItem.Reasoning || !last.active) {
                        items.add(LiveTurnItem.Reasoning(text = "", active = true, durationSeconds = null))
                    }
                }
                is ChatEvent.ReasoningDelta -> {
                    val last = items.lastOrNull()
                    if (last is LiveTurnItem.Reasoning && last.active) {
                        items[items.lastIndex] = last.copy(text = last.text + event.text)
                    } else {
                        items.add(LiveTurnItem.Reasoning(text = event.text, active = true, durationSeconds = null))
                    }
                }
                is ChatEvent.ReasoningStop -> {
                    val idx = items.indexOfLast { it is LiveTurnItem.Reasoning && it.active }
                    val finalText = event.text?.takeIf { it.isNotEmpty() }
                    if (idx >= 0) {
                        val prev = items[idx] as LiveTurnItem.Reasoning
                        items[idx] = prev.copy(
                            text = finalText ?: prev.text,
                            active = false,
                            durationSeconds = event.durationSeconds
                        )
                    } else if (finalText != null) {
                        items.add(
                            LiveTurnItem.Reasoning(
                                text = finalText,
                                active = false,
                                durationSeconds = event.durationSeconds
                            )
                        )
                    }
                }
                is ChatEvent.TextDelta -> {
                    val last = items.lastOrNull()
                    if (last is LiveTurnItem.Text && last.active) {
                        items[items.lastIndex] = last.copy(text = last.text + event.text)
                    } else {
                        items.add(LiveTurnItem.Text(text = event.text, active = true))
                    }
                }
                is ChatEvent.TextStop -> {
                    val idx = items.indexOfLast { it is LiveTurnItem.Text && it.active }
                    val finalText = event.text?.takeIf { it.isNotEmpty() }
                    if (idx >= 0) {
                        val prev = items[idx] as LiveTurnItem.Text
                        items[idx] = prev.copy(text = finalText ?: prev.text, active = false)
                    } else if (finalText != null) {
                        items.add(LiveTurnItem.Text(text = finalText, active = false))
                    }
                }
                is ChatEvent.ToolStart -> {
                    items.add(
                        LiveTurnItem.ToolCall(
                            id = event.id,
                            name = event.name,
                            arguments = event.arguments,
                            display = event.display,
                            output = null,
                            status = ToolStatus.RUNNING
                        )
                    )
                }
                is ChatEvent.ToolResult -> {
                    val idx = items.indexOfLast { it is LiveTurnItem.ToolCall && it.id == event.callId }
                    if (idx >= 0) {
                        val prev = items[idx] as LiveTurnItem.ToolCall
                        items[idx] = prev.copy(
                            output = event.output,
                            status = if (event.isError) ToolStatus.ERROR else ToolStatus.DONE
                        )
                    }
                }
                is ChatEvent.ToolCall -> {
                    items.add(
                        LiveTurnItem.ToolCall(
                            id = event.id,
                            name = event.name,
                            arguments = event.arguments,
                            display = event.display,
                            output = event.output,
                            status = if (event.isError) ToolStatus.ERROR else ToolStatus.DONE
                        )
                    )
                }
                is ChatEvent.Compacted -> {
                    items.add(
                        LiveTurnItem.Compacted(
                            id = event.id,
                            originalMessageCount = event.originalMessageCount,
                            ts = event.ts
                        )
                    )
                }
                is ChatEvent.Usage -> usage = event.toTurnUsage()
                is ChatEvent.Notice -> notice = event.message.takeIf { it.isNotEmpty() }
                is ChatEvent.Error -> {
                    error = event.message
                    finalizeSnapshotItems(items, interrupted = true)
                }
                is ChatEvent.Cancelled -> finalizeSnapshotItems(items, interrupted = true)
                is ChatEvent.Done -> finalizeSnapshotItems(items, interrupted = false)
                is ChatEvent.User, is ChatEvent.FileWritten -> Unit
            }

            return snapshot.copy(items = items, notice = notice, error = error, usage = usage)
        }

        private class MutableAssistantMsg(val id: String) {
            val items = mutableListOf<MessageItemView>()
            var error: String? = null
            var notice: String? = null

            fun toViewOrNull(): ChatMessageView? {
                if (items.isEmpty() && error == null && notice == null) return null
                return ChatMessageView(
                    id = id,
                    role = MessageRole.ASSISTANT,
                    text = null,
                    items = items.map {
                        if (it is MessageItemView.Work) it.copy(active = false) else it
                    },
                    attachments = emptyList(),
                    streaming = false,
                    error = error,
                    notice = notice
                )
            }
        }

        fun reduceRecords(records: List<SessionRecord>): List<ChatMessageView> {
            val messages = mutableListOf<ChatMessageView>()
            var currentAssistant: MutableAssistantMsg? = null

            fun flush() {
                currentAssistant?.toViewOrNull()?.let(messages::add)
                currentAssistant = null
            }

            for (rec in records) {
                when (val ev = rec.event) {
                    is ChatEvent.User -> {
                        flush()
                        val textParts = mutableListOf<String>()
                        val attachments = mutableListOf<AttachmentView>()
                        for (part in ev.content) {
                            when (part) {
                                is HistoryUserPart.Text -> if (part.text.isNotEmpty()) textParts.add(part.text)
                                is HistoryUserPart.Note -> if (part.text.isNotEmpty()) textParts.add(part.text)
                                is HistoryUserPart.Image -> attachments.add(
                                    AttachmentView(
                                        name = part.name,
                                        path = null,
                                        blobId = part.blobId,
                                        mimeType = part.mimeType,
                                        sizeBytes = part.sizeBytes,
                                        width = part.width,
                                        height = part.height,
                                        lineRange = null,
                                        isImage = true
                                    )
                                )
                                is HistoryUserPart.Document -> attachments.add(
                                    AttachmentView(
                                        name = part.name,
                                        path = part.path,
                                        blobId = part.blobId,
                                        mimeType = part.mimeType,
                                        sizeBytes = part.sizeBytes,
                                        width = null,
                                        height = null,
                                        lineRange = null,
                                        isImage = false
                                    )
                                )
                                is HistoryUserPart.WorkspaceFile -> if (!part.isMention) {
                                    attachments.add(
                                        AttachmentView(
                                            name = part.name,
                                            path = part.path,
                                            blobId = null,
                                            mimeType = null,
                                            sizeBytes = null,
                                            width = null,
                                            height = null,
                                            lineRange = part.lineRange,
                                            isImage = false
                                        )
                                    )
                                }
                            }
                        }
                        messages.add(
                            ChatMessageView(
                                id = "seq-${rec.seq}",
                                role = MessageRole.USER,
                                text = textParts.joinToString("\n"),
                                items = emptyList(),
                                attachments = attachments,
                                streaming = false,
                                error = null,
                                notice = null
                            )
                        )
                    }
                    else -> {
                        val assistant = currentAssistant ?: MutableAssistantMsg("seq-${rec.seq}").also {
                            currentAssistant = it
                        }
                        when (ev) {
                            is ChatEvent.WorkStart -> assistant.items.add(
                                MessageItemView.Work(
                                    id = "seq-${rec.seq}-work",
                                    active = true,
                                    durationSeconds = null,
                                    stopped = false
                                )
                            )
                            is ChatEvent.WorkStop -> {
                                val idx = assistant.items.indexOfLast { it is MessageItemView.Work && it.active }
                                if (idx >= 0) {
                                    assistant.items[idx] = (assistant.items[idx] as MessageItemView.Work).copy(
                                        active = false,
                                        durationSeconds = ev.durationSeconds,
                                        stopped = ev.stopped
                                    )
                                } else {
                                    assistant.items.add(
                                        MessageItemView.Work(
                                            id = "seq-${rec.seq}-work",
                                            active = false,
                                            durationSeconds = ev.durationSeconds,
                                            stopped = ev.stopped
                                        )
                                    )
                                }
                            }
                            is ChatEvent.ReasoningStop -> {
                                val t = ev.text?.takeIf { it.isNotBlank() }
                                if (t != null) {
                                    assistant.items.add(
                                        MessageItemView.Reasoning(
                                            id = "seq-${rec.seq}-reason",
                                            text = t,
                                            active = false,
                                            durationSeconds = ev.durationSeconds
                                        )
                                    )
                                }
                            }
                            is ChatEvent.TextStop -> {
                                val t = ev.text?.takeIf { it.isNotEmpty() }
                                if (t != null) {
                                    assistant.items.add(
                                        MessageItemView.Text(
                                            id = "seq-${rec.seq}-text",
                                            text = t,
                                            active = false
                                        )
                                    )
                                }
                            }
                            is ChatEvent.ToolCall -> assistant.items.add(
                                MessageItemView.ToolCall(
                                    id = ev.id,
                                    name = ev.name,
                                    argumentsJson = encodeJsonElement(ev.arguments),
                                    display = ev.display,
                                    output = ev.output,
                                    status = if (ev.isError) ToolStatus.ERROR else ToolStatus.DONE
                                )
                            )
                            is ChatEvent.Compacted -> assistant.items.add(
                                MessageItemView.Compacted(
                                    id = ev.id,
                                    originalMessageCount = ev.originalMessageCount,
                                    ts = ev.ts
                                )
                            )
                            is ChatEvent.Notice -> assistant.notice = ev.message.takeIf { it.isNotEmpty() }
                            is ChatEvent.Error -> assistant.error = ev.message
                            else -> Unit
                        }
                    }
                }
            }

            flush()
            return messages
        }
    }
}
