package com.orch.app.data

import com.orch.app.protocol.ActiveTurnView
import com.orch.app.protocol.ApplyOutcome
import com.orch.app.protocol.AttachmentView
import com.orch.app.protocol.ChatMessageView
import com.orch.app.protocol.MessageItemView
import com.orch.app.protocol.MessageRole
import com.orch.app.protocol.SessionPatch
import com.orch.app.protocol.SessionRecordPage
import com.orch.app.protocol.SessionStreamEvent
import com.orch.app.protocol.TurnUsage

class SessionReducer {
    private val lock = Any()

    private var sessionId: String = ""
    private var committedMessages: MutableList<ChatMessageView> = mutableListOf()
    private var optimisticUser: ChatMessageView? = null
    private var live: ActiveTurnView? = null
    private var lastSeq: Long = 0L
    private var earliestSeq: Long? = null
    private var hasMore: Boolean = false
    private var usage: TurnUsage? = null

    fun reset(): SessionPatch = synchronized(lock) {
        sessionId = ""
        committedMessages.clear()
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
        sessionId = id
        committedMessages = page.messages.toMutableList()
        optimisticUser = null
        live = null
        lastSeq = page.lastSeq
        earliestSeq = page.earliestSeq
        hasMore = page.hasMore
        resetPatchLocked()
    }

    fun prependPage(page: SessionRecordPage): SessionPatch = synchronized(lock) {
        val existingIds = committedMessages.asSequence().map { it.id }.toHashSet()
        val older = page.messages.filter { it.id !in existingIds }
        if (older.isNotEmpty()) {
            val merged = ArrayList<ChatMessageView>(older.size + committedMessages.size)
            merged.addAll(older)
            merged.addAll(committedMessages)
            committedMessages = merged
        }
        earliestSeq = page.earliestSeq ?: earliestSeq
        hasMore = page.hasMore
        SessionPatch.HistoryPrepended(
            messages = older,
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
        val turn = ActiveTurnView(
            runId = runId,
            rev = 0uL,
            baseSeq = lastSeq,
            message = ChatMessageView(
                id = "live-$runId",
                role = MessageRole.ASSISTANT,
                text = null,
                items = emptyList(),
                attachments = emptyList(),
                streaming = true,
                error = null,
                notice = null
            ),
            usage = null
        )
        live = turn
        listOf(
            SessionPatch.OptimisticUserSet(message = opt),
            SessionPatch.ActiveTurnUpdated(turn = turn)
        )
    }

    fun abortOptimisticTurn(): List<SessionPatch> = synchronized(lock) {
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
        applyStreamEventLocked(event)
    }

    private fun resetPatchLocked() = SessionPatch.SessionReset(
        sessionId = sessionId,
        messages = committedMessages.toList(),
        hasMore = hasMore,
        earliestSeq = earliestSeq,
        lastSeq = lastSeq,
        activeTurn = live,
        usage = usage
    )

    private fun pushCommittedLocked(incoming: List<ChatMessageView>): List<ChatMessageView> {
        if (incoming.isEmpty()) return emptyList()
        val seen = committedMessages.asSequence().map { it.id }.toHashSet()
        val fresh = incoming.filter { it.id !in seen }
        if (fresh.isNotEmpty()) {
            committedMessages.addAll(fresh)
        }
        return fresh
    }

    private fun applyStreamEventLocked(event: SessionStreamEvent): ApplyOutcome {
        val patches = mutableListOf<SessionPatch>()
        var needsResync = false

        when (event) {
            is SessionStreamEvent.Heartbeat -> Unit

            is SessionStreamEvent.Committed -> {
                if (event.seq <= lastSeq) {
                    return ApplyOutcome(emptyList(), needsResync = false)
                }
                lastSeq = event.seq
                if (earliestSeq == null) earliestSeq = event.seq
                event.usage?.let { usage = it }
                val fresh = pushCommittedLocked(event.messages)
                if (optimisticUser != null && fresh.any { it.role == MessageRole.USER }) {
                    optimisticUser = null
                }
                patches.add(
                    SessionPatch.TurnCommitted(
                        runId = null,
                        messages = fresh,
                        lastSeq = lastSeq,
                        usage = usage,
                        stillStreaming = live != null
                    )
                )
            }

            is SessionStreamEvent.ActiveTurn -> {
                event.turn.usage?.let { usage = it }
                live = event.turn
                patches.add(SessionPatch.ActiveTurnUpdated(turn = event.turn))
            }

            is SessionStreamEvent.Append -> {
                val current = live
                if (current == null || current.runId != event.runId) {
                    return ApplyOutcome(emptyList(), needsResync = true)
                }
                if (event.rev > 0uL && event.rev <= current.rev) {
                    return ApplyOutcome(emptyList(), needsResync = false)
                }
                if (current.rev > 0uL && event.rev > current.rev + 1uL) {
                    needsResync = true
                }
                val nextRev = maxOf(current.rev, event.rev)
                val nextBaseSeq = maxOf(current.baseSeq, event.baseSeq)
                val items = current.message.items.toMutableList()
                val idx = items.indexOfFirst { it.id == event.itemId }
                if (idx >= 0) {
                    val prev = items[idx]
                    items[idx] = when (prev) {
                        is MessageItemView.Text -> prev.copy(text = prev.text + event.delta)
                        is MessageItemView.Reasoning -> prev.copy(text = prev.text + event.delta)
                        else -> prev
                    }
                } else if (event.isReasoning) {
                    items.add(
                        MessageItemView.Reasoning(
                            id = event.itemId,
                            text = event.delta,
                            active = true,
                            durationSeconds = null
                        )
                    )
                } else {
                    items.add(
                        MessageItemView.Text(
                            id = event.itemId,
                            text = event.delta,
                            active = true
                        )
                    )
                }
                live = current.copy(
                    rev = nextRev,
                    baseSeq = nextBaseSeq,
                    message = current.message.copy(items = items)
                )
                patches.add(
                    SessionPatch.ActiveTextAppended(
                        runId = event.runId,
                        rev = nextRev,
                        itemId = event.itemId,
                        isReasoning = event.isReasoning,
                        delta = event.delta
                    )
                )
            }

            is SessionStreamEvent.FileInvalidated -> {
                patches.add(SessionPatch.FileInvalidated(path = event.path))
            }

            is SessionStreamEvent.TurnCommitted -> {
                lastSeq = maxOf(lastSeq, event.lastSeq)
                event.usage?.let { usage = it }
                val fresh = pushCommittedLocked(event.messages)
                optimisticUser = null
                if (live?.runId == event.runId) {
                    live = null
                }
                patches.add(
                    SessionPatch.TurnCommitted(
                        runId = event.runId,
                        messages = fresh,
                        lastSeq = lastSeq,
                        usage = usage,
                        stillStreaming = live != null
                    )
                )
            }

            is SessionStreamEvent.Done -> {
                lastSeq = maxOf(lastSeq, event.lastSeq)
                var preserved = emptyList<ChatMessageView>()
                val current = live
                if (!event.running && current != null) {
                    val err = event.error
                    if (err != null) {
                        val toKeep = buildList {
                            optimisticUser?.let { add(it) }
                            if (current.message.items.isNotEmpty()) {
                                add(current.message.copy(streaming = false, error = err))
                            }
                        }
                        if (toKeep.isNotEmpty()) {
                            preserved = pushCommittedLocked(toKeep)
                        }
                    }
                    optimisticUser = null
                    live = null
                }
                event.error?.let {
                    patches.add(SessionPatch.SessionError(message = it))
                }
                if (!event.running || preserved.isNotEmpty()) {
                    patches.add(
                        SessionPatch.TurnCommitted(
                            runId = null,
                            messages = preserved,
                            lastSeq = lastSeq,
                            usage = usage,
                            stillStreaming = event.running
                        )
                    )
                }
            }
        }

        return ApplyOutcome(patches = patches, needsResync = needsResync)
    }
}

private val MessageItemView.id: String
    get() = when (this) {
        is MessageItemView.Work -> id
        is MessageItemView.Reasoning -> id
        is MessageItemView.ToolCall -> id
        is MessageItemView.Text -> id
        is MessageItemView.Compacted -> id
    }
