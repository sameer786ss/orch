package com.orch.app.protocol

sealed class DictationEvent {
    data class Partial(val text: String) : DictationEvent()
    data class Final(val text: String) : DictationEvent()
    data object Stopped : DictationEvent()
    data class Error(val message: String) : DictationEvent()
}
