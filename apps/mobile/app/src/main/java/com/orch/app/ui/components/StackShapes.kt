package com.orch.app.ui.components

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.unit.Dp
import com.orch.app.ui.theme.OrchShapes

enum class StackPosition { Single, Top, Middle, Bottom }

fun stackShape(position: StackPosition, outer: Dp = OrchShapes.SegmentOuter, inner: Dp = OrchShapes.SegmentInner): Shape = when (position) {
    StackPosition.Single -> RoundedCornerShape(outer)
    StackPosition.Top -> RoundedCornerShape(topStart = outer, topEnd = outer, bottomStart = inner, bottomEnd = inner)
    StackPosition.Middle -> RoundedCornerShape(inner)
    StackPosition.Bottom -> RoundedCornerShape(topStart = inner, topEnd = inner, bottomStart = outer, bottomEnd = outer)
}

fun stackPosition(index: Int, count: Int): StackPosition = when {
    count <= 1 -> StackPosition.Single
    index == 0 -> StackPosition.Top
    index == count - 1 -> StackPosition.Bottom
    else -> StackPosition.Middle
}
